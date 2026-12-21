"""Main FastAPI application with middleware and exception handlers."""

import logging
import os
from contextlib import asynccontextmanager
from typing import AsyncGenerator

from pathlib import Path
import mimetypes
import re
from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import http_exception_handler
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import settings
from app.core.database import init_db, close_db, engine
from app.core.scheduler import start_scheduler, shutdown_scheduler
from app.api.v1.router import api_router
from app.services.error_log_service import log_request_error
from app.core.friendly_errors import GENERIC, friendly_from_text, is_technical
from app.middleware.tenant import TenantMiddleware
from app.admin.auth import AdminAuth
from app.admin.views import ALL_VIEWS
from app.webhooks.whatsapp import router as whatsapp_router
from app.webhooks.whatsapp_cloud import router as whatsapp_cloud_router
from sqladmin import Admin
from starlette.middleware.sessions import SessionMiddleware

# Configure logging
logging.basicConfig(
    level=getattr(logging, settings.LOG_LEVEL),
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s"
)
logger = logging.getLogger(__name__)

# Silenciar loggers ruidosos
logging.getLogger("sqlalchemy.engine").setLevel(logging.WARNING)
logging.getLogger("sqlalchemy.pool").setLevel(logging.WARNING)
logging.getLogger("apscheduler").setLevel(logging.WARNING)
logging.getLogger("app.core.scheduler").setLevel(logging.WARNING)
logging.getLogger("app.services.web_push_service").setLevel(logging.INFO)   # cada envio de push fica no log


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """
    Application lifespan manager.

    Handles startup and shutdown events.
    """
    # Startup
    logger.info("Starting up application...")
    # Vários workers: só o líder prepara o banco e roda o agendador (o entrypoint já aplicou as migrations)
    from app.core.scheduler import acquire_leader_lock
    leader = await acquire_leader_lock()
    if leader:
        await init_db()
        logger.info("Database initialized")

        # Start background scheduler
        start_scheduler()
        logger.warning("Worker %s: líder, agendador iniciado", os.getpid())
    else:
        logger.warning("Worker %s: seguidor (o agendador roda em outro worker)", os.getpid())

    # Só em desenvolvimento: tira do DEBUG_LOG.txt os erros já sanados (sem rodar testes; ver scripts/limpar_debug_log.py)
    if settings.ENVIRONMENT == "development":
        try:
            import subprocess
            import sys as _sys

            _script = Path(__file__).resolve().parent.parent / "scripts" / "limpar_debug_log.py"
            if _script.exists():
                subprocess.Popen(
                    [_sys.executable, str(_script), "limpar", "--auto"],
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                )
        except Exception as exc:  # a limpeza do trace nunca atrapalha o start
            logger.warning("Limpeza do DEBUG_LOG ignorada: %s", exc)

    yield

    # Shutdown
    logger.info("Shutting down application...")
    shutdown_scheduler()
    logger.info("Background scheduler stopped")
    await close_db()
    logger.info("Database connections closed")


# Create FastAPI application
app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    description="API REST para gerenciamento de loja fitness",
    # Documentação da API só fora de produção (em produção revela todas as rotas a qualquer pessoa)
    docs_url=None if settings.ENVIRONMENT == "production" else "/docs",
    redoc_url=None if settings.ENVIRONMENT == "production" else "/redoc",
    openapi_url=None if settings.ENVIRONMENT == "production" else "/openapi.json",
    lifespan=lifespan,
)


# CORS Middleware
# A vitrine pública (loja.provadorfit.com.br) busca o produto nesta API: a origem dela entra sempre, mesmo que o
# CORS_ORIGINS do servidor não a liste (sem isso a página mostrava "Failed to fetch").
def _with_store_origin(origins: list) -> list:
    from urllib.parse import urlparse
    u = urlparse(settings.PUBLIC_STORE_URL or "")
    store = f"{u.scheme}://{u.netloc}" if u.scheme and u.netloc else None
    return origins + [store] if store and store not in origins and "*" not in origins else origins


app.add_middleware(
    CORSMiddleware,
    allow_origins=_with_store_origin(settings.cors_origins),
    allow_credentials=settings.CORS_ALLOW_CREDENTIALS,
    allow_methods=settings.cors_allow_methods,
    allow_headers=settings.cors_allow_headers,
    expose_headers=["X-Total-Count", "X-Page", "X-Page-Size"],
)

# Session middleware (necessário para o painel Admin)
# Cookie só trafega por HTTPS em produção (em dev local o painel roda em http).
app.add_middleware(
    SessionMiddleware,
    secret_key=settings.SECRET_KEY,
    session_cookie="admin_session",
    max_age=3600,
    same_site="strict",
    https_only=settings.ENVIRONMENT == "production",
)


@app.middleware("http")
async def security_headers(request, call_next):
    """Cabeçalhos de segurança em toda resposta da API."""
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    # HSTS só quando a requisição chegou por HTTPS (nginx informa em X-Forwarded-Proto)
    if request.headers.get("x-forwarded-proto") == "https" or request.url.scheme == "https":
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    return response

# Tenant Middleware (resolve tenant_id por requisição)
app.add_middleware(TenantMiddleware)

# ============================================================================
# PAINEL ADMINISTRATIVO (SQLAdmin) - acesso em /admin
# ============================================================================
authentication_backend = AdminAuth(secret_key=settings.SECRET_KEY)
admin = Admin(
    app,
    engine=engine,
    authentication_backend=authentication_backend,
    title="Fitness Store Admin",
    base_url="/admin",
)

for view in ALL_VIEWS:
    admin.add_view(view)


# ============================================================================
# INCLUDE API ROUTERS
# ============================================================================

# Include all API v1 endpoints
app.include_router(api_router)

# Matriz de permissões por papel (caixa, vendedor, gerente, admin): app/core/permissions.py
from app.core.permissions import apply_permission_matrix
apply_permission_matrix(app)

# Webhook WhatsApp (fora do prefixo /api/v1)
app.include_router(whatsapp_router)
# WhatsApp oficial (Cloud API da Meta), também fora do prefixo
app.include_router(whatsapp_cloud_router)


# ============================================================================
# STATIC FILES (uploads)
# ============================================================================

# Criar pasta de uploads se não existir
uploads_path = Path(settings.UPLOAD_DIR)
uploads_path.mkdir(parents=True, exist_ok=True)

mimetypes.add_type("image/webp", ".webp")  # sem isso o Python pode servir .webp como text/plain


class UploadsStaticFiles(StaticFiles):
    """Fotos enviadas. Logos têm nome UUID novo a cada upload, então o navegador pode guardá-los por muito tempo.

    Só entrega extensão de imagem: arquivo .html/.svg/.js que tenha subido antes da conferência de conteúdo
    (app/core/image_guard.py) nunca é servido como página. CSP "sandbox" e nosniff impedem o navegador de
    executar qualquer coisa vinda daqui.
    """

    IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
    # Miniaturas sob demanda: GET /uploads/products/12.jpg?w=160. Só estes tamanhos existem (o pedido vira o menor
    # que o comporta), para ninguém encher o disco pedindo w=101, w=102...
    THUMB_WIDTHS = (96, 160, 240, 400, 800, 1200)   # 1200: foto do catálogo da Meta (feed)
    THUMB_EXTS = {".jpg", ".jpeg", ".png", ".webp"}
    # Nome com 10 hex únicos (product_media: product_5_ab12cd34ef_media.jpg) nunca é regravado: cache de 1 ano
    UNIQUE_NAME = re.compile(r"_[0-9a-f]{10}_")

    @classmethod
    def _thumb_width(cls, scope):
        from urllib.parse import parse_qs
        raw = parse_qs((scope.get("query_string") or b"").decode("latin-1")).get("w", [""])[0]
        if not raw.isdigit():
            return None
        want = int(raw)
        if want < 1:
            return None
        return next((w for w in cls.THUMB_WIDTHS if w >= want), cls.THUMB_WIDTHS[-1])

    def _ensure_thumb(self, path: str, width: int):
        """Devolve o caminho relativo da miniatura (criando ou refazendo se a foto original mudou); None = servir o original."""
        base = Path(self.directory).resolve()
        src = (base / path).resolve()
        try:
            src.relative_to(base)
        except ValueError:
            return None
        if not src.is_file():
            return None
        rel = f"_thumbs/{width}/{Path(path).as_posix()}.jpg"
        dst = base / rel
        try:
            if dst.is_file() and dst.stat().st_mtime >= src.stat().st_mtime:
                return rel
            from PIL import Image, ImageOps
            with Image.open(src) as im:
                im = ImageOps.exif_transpose(im)
                if im.mode in ("RGBA", "LA", "P"):
                    im = im.convert("RGBA")
                    fundo = Image.new("RGB", im.size, (255, 255, 255))
                    fundo.paste(im, mask=im.split()[-1])
                    im = fundo
                else:
                    im = im.convert("RGB")
                im.thumbnail((width, width))
                dst.parent.mkdir(parents=True, exist_ok=True)
                tmp = dst.with_name(dst.name + ".tmp")
                im.save(tmp, format="JPEG", quality=78, optimize=True, progressive=True)
            os.replace(tmp, dst)
            return rel
        except Exception:  # noqa: BLE001  imagem estranha: serve o original em vez de falhar
            return None

    async def get_response(self, path, scope):
        from starlette.concurrency import run_in_threadpool
        from starlette.exceptions import HTTPException as StarletteHTTPException
        # "" = fotos antigas da galeria, gravadas sem extensão: só saem se o conteúdo for imagem (file_response)
        suffix = Path(path).suffix.lower()
        if suffix not in self.IMAGE_EXTS | {""}:
            raise StarletteHTTPException(status_code=404)
        width = self._thumb_width(scope)
        if width and suffix in self.THUMB_EXTS and not path.startswith("_thumbs/"):
            thumb = await run_in_threadpool(self._ensure_thumb, path, width)
            if thumb:
                path = thumb
        return await super().get_response(path, scope)

    def file_response(self, full_path, stat_result, scope, status_code=200):
        from starlette.responses import Response
        from app.core.image_guard import sniff_image_type
        sniffed = None
        if not Path(full_path).suffix:
            with open(full_path, "rb") as fh:
                sniffed = sniff_image_type(fh.read(16))
            if not sniffed:
                return Response(status_code=404)
        response = super().file_response(full_path, stat_result, scope, status_code)
        if sniffed:
            response.headers["Content-Type"] = sniffed
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"
        parts = Path(full_path).parts
        if "logos" in parts or "product_media" in parts or self.UNIQUE_NAME.search(Path(full_path).name):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        else:
            # products/12.jpg e variants/variant_3.jpg são regravados com o mesmo nome: confere (ETag) antes de reusar
            response.headers["Cache-Control"] = "no-cache"
        return response


# Montar pasta de uploads como arquivos estáticos
# Acesso via: GET /uploads/{folder}/{filename}
app.mount("/uploads", UploadsStaticFiles(directory=settings.UPLOAD_DIR), name="uploads")


# ============================================================================
# MIDDLEWARE
# ============================================================================

# Trusted Host Middleware (security)
if not settings.DEBUG:
    app.add_middleware(
        TrustedHostMiddleware,
        allowed_hosts=["*"]  # Configure properly in production
    )


# Medição de tempo por rota (em memória, sem arquivo): GET /api/v1/perf
from app.core.perf_trace import PerfMiddleware, attach_db_timing
attach_db_timing()
app.add_middleware(PerfMiddleware)

# Custo, lucro e margem escondidos das respostas para caixa e vendedor (item 2.2)
from app.core.cost_mask import CostMaskMiddleware
app.add_middleware(CostMaskMiddleware)


# Request Logging Middleware
@app.middleware("http")
async def log_requests(request: Request, call_next):
    """Log all incoming requests."""
    logger.info(f"{request.method} {request.url.path}")
    response = await call_next(request)
    logger.info(f"Status: {response.status_code}")
    return response


# Exception Handlers
def _validation_sentence(err: dict, own_sentence: bool = False) -> str:
    """
    Uma frase clara para um erro de validação do Pydantic (ex.: 'Material: no máximo 100 letras').
    own_sentence: devolve a frase que o próprio validador escreveu (só no cadastro, onde todas estão em português).
    """
    from app.core.friendly_errors import field_label
    loc = [str(p) for p in (err.get("loc") or []) if p not in ("body", "query", "path")]
    campo = field_label(loc[-1]) if loc else "Campo"
    kind, ctx = err.get("type", ""), err.get("ctx") or {}
    if own_sentence and kind == "value_error" and isinstance(ctx.get("error"), str) and ctx["error"].strip():
        return ctx["error"].strip()
    if kind == "string_too_long":
        return f"{campo}: no máximo {ctx.get('max_length')} letras"
    if kind == "string_too_short" or kind == "missing":
        return f"{campo}: preencha este campo"
    if kind in ("greater_than", "greater_than_equal"):
        return f"{campo}: valor menor que o permitido"
    if kind in ("less_than", "less_than_equal"):
        return f"{campo}: valor maior que o permitido"
    return f"{campo}: valor inválido"


def _validation_message(request: Request, errors: list) -> str:
    """Texto que o app mostra. No cadastro, o erro de regra (celular, e-mail, senha) usa a frase do próprio validador."""
    no_cadastro = request.url.path.rstrip("/").endswith("/auth/signup")
    frases = [_validation_sentence(e, own_sentence=no_cadastro) for e in errors[:3]]
    if no_cadastro and any(e.get("type") == "value_error" for e in errors[:3]):
        return "; ".join(frases)
    return "Confira os campos: " + "; ".join(frases)


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(
    request: Request,
    exc: RequestValidationError
):
    """Handle validation errors."""
    import json
    from decimal import Decimal

    def make_json_safe(obj):
        """Converter recursivamente objetos para formato JSON-safe."""
        if isinstance(obj, dict):
            return {k: make_json_safe(v) for k, v in obj.items()}
        elif isinstance(obj, (list, tuple)):
            return [make_json_safe(item) for item in obj]
        elif isinstance(obj, (Decimal, ValueError, Exception)):
            return str(obj)
        elif isinstance(obj, (str, int, float, bool, type(None))):
            return obj
        else:
            # Para qualquer outro tipo, converter para string
            return str(obj)

    # Converter erros para formato JSON-safe
    errors = exc.errors()
    errors = make_json_safe(errors)

    logger.error(f"Validation error: {errors}")
    await log_request_error(request, 422, message="Dados inválidos", extra={"errors": errors})
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={
            "detail": errors,
            "message": _validation_message(request, errors)
        }
    )


@app.exception_handler(StarletteHTTPException)
async def http_exception_logging_handler(request: Request, exc: StarletteHTTPException):
    """Mantém a resposta padrão e registra no error_logs os erros que importam (5xx e 4xx de gravação)."""
    await log_request_error(request, exc.status_code, exc=exc, message=str(exc.detail))
    # Erro técnico (SQL, driver) nunca vai para a tela da lojista: o original fica no registro de erros
    if exc.status_code >= 500 or (isinstance(exc.detail, str) and is_technical(exc.detail)):
        exc = StarletteHTTPException(
            status_code=exc.status_code,
            detail=friendly_from_text(str(exc.detail)),
            headers=getattr(exc, "headers", None),
        )
    return await http_exception_handler(request, exc)


@app.exception_handler(SQLAlchemyError)
async def sqlalchemy_exception_handler(
    request: Request,
    exc: SQLAlchemyError
):
    """Erro de banco: o detalhe técnico vai para o registro de erros; a lojista recebe uma frase clara."""
    logger.error(f"Database error: {str(exc)}", exc_info=True)
    # Dado repetido = 409 e valor fora do limite do campo = 422 (o app mostra a frase); só o resto é erro do servidor
    text_ = str(exc).lower()
    if "duplicate key" in text_ or "uniqueviolation" in text_ or "unique constraint failed" in text_:
        code = status.HTTP_409_CONFLICT
    elif "numeric field overflow" in text_ or "out of range" in text_ or "too long for type" in text_ or "datafielderror" in text_:
        code = status.HTTP_422_UNPROCESSABLE_ENTITY
    else:
        code = status.HTTP_500_INTERNAL_SERVER_ERROR
    await log_request_error(request, code, exc=exc)
    friendly = friendly_from_text(str(exc))
    return JSONResponse(
        status_code=code,
        content={
            "detail": friendly,
            "message": str(exc) if settings.DEBUG else friendly,
        }
    )


@app.exception_handler(Exception)
async def general_exception_handler(
    request: Request,
    exc: Exception
):
    """Handle general exceptions."""
    logger.error(f"Unexpected error: {str(exc)}", exc_info=True)
    await log_request_error(request, 500, exc=exc)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            "detail": GENERIC,
            "message": str(exc) if settings.DEBUG else GENERIC,
        }
    )


# Health Check Endpoint (só diz se está de pé: sem nome, versão nem ambiente)
@app.get("/health", tags=["Health"])
async def health_check():
    """Check API health status."""
    return {"status": "healthy"}


# Root Endpoint (sem nome do sistema nem versão)
@app.get("/", tags=["Root"], include_in_schema=False)
async def root():
    """API root endpoint."""
    return {"status": "ok"}


if __name__ == "__main__":
    import uvicorn
    
    uvicorn.run(
        "app.main:app",
        host=settings.HOST,
        port=settings.PORT,
        reload=settings.RELOAD,
        log_level=settings.LOG_LEVEL.lower()
    )

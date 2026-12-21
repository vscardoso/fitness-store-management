"""Fase 1 de segurança: registro fechado, limite de login, cabeçalhos e CORS."""
import pytest

from app.core import rate_limit
from app.core.security import create_access_token

pytestmark = pytest.mark.asyncio

NEW_USER = {
    "email": "novo.vendedor@example.com",
    "full_name": "Novo Vendedor",
    "password": "Senha1234",
    "role": "seller",
}


@pytest.fixture(autouse=True)
def _reset_limiter():
    rate_limit.reset_all()
    yield
    rate_limit.reset_all()


async def test_register_sem_login_e_recusado(test_client):
    r = await test_client.post("/api/v1/auth/register", json={**NEW_USER, "role": "admin"})
    assert r.status_code in (401, 403)


async def test_register_com_papel_nao_admin_e_recusado(test_client, async_session, test_user):
    from app.models.user import User, UserRole
    from app.core.security import get_password_hash

    seller = User(email="vend@example.com", full_name="Vendedor Teste", hashed_password=get_password_hash("Senha1234"),
                  role=UserRole.SELLER, is_active=True, tenant_id=test_user.tenant_id)
    async_session.add(seller)
    await async_session.commit()
    await async_session.refresh(seller)
    token = create_access_token(data={"sub": str(seller.id)})
    r = await test_client.post("/api/v1/auth/register", json=NEW_USER, headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 403


async def test_register_admin_cria_na_propria_loja(test_client, async_session):
    from datetime import datetime, timedelta, timezone
    from sqlalchemy import select
    from app.models.store import Store
    from app.models.subscription import Subscription
    from app.models.user import User, UserRole
    from app.core.security import get_password_hash

    # Loja própria no plano enterprise (a loja 1 compartilhada fica cheia com os usuários de outros testes)
    store = Store(name="Loja Registro", slug="loja-registro-teste", subdomain="registro-teste", plan="enterprise",
                  is_default=False, is_active=True)
    async_session.add(store)
    await async_session.flush()
    async_session.add(Subscription(tenant_id=store.id, plan="enterprise", status="active", is_trial=False,
                                   current_period_start=datetime.now(timezone.utc),
                                   current_period_end=datetime.now(timezone.utc) + timedelta(days=30),
                                   max_products=1, max_users=1, is_active=True))
    admin = User(email="dono.registro@example.com", full_name="Dono Registro",
                 hashed_password=get_password_hash("Senha1234"), role=UserRole.ADMIN, is_active=True,
                 tenant_id=store.id)
    async_session.add(admin)
    await async_session.commit()
    await async_session.refresh(admin)

    token = create_access_token(data={"sub": str(admin.id)})
    r = await test_client.post(
        "/api/v1/auth/register",
        json={**NEW_USER, "tenant_id": 999},  # tenant do corpo deve ser ignorado
        headers={"Authorization": f"Bearer {token}"},
    )
    assert r.status_code == 201, r.text
    u = (await async_session.execute(select(User).where(User.email == NEW_USER["email"]))).scalar_one()
    assert u.tenant_id == store.id
    assert u.role.value == "seller"


async def test_login_bloqueia_apos_5_falhas_e_nao_vaza(test_client):
    body = {"email": "alguem@example.com", "password": "errada"}
    codes = [(await test_client.post("/api/v1/auth/login", json=body)).status_code for _ in range(6)]
    assert codes[:5] == [401] * 5
    assert codes[5] == 429
    r = await test_client.post("/api/v1/auth/login", json=body)
    assert r.status_code == 429 and int(r.headers["retry-after"]) > 0


async def test_login_certo_zera_contador(test_client, async_session, test_user):
    from app.models.user import User, UserRole
    from app.core.security import get_password_hash

    async_session.add(User(email="conhecido@example.com", full_name="Usuario Conhecido",
                           hashed_password=get_password_hash("Senha1234"), role=UserRole.SELLER,
                           is_active=True, tenant_id=test_user.tenant_id))
    await async_session.commit()
    bad = {"email": "conhecido@example.com", "password": "errada"}
    for _ in range(3):
        assert (await test_client.post("/api/v1/auth/login", json=bad)).status_code == 401
    ok = await test_client.post("/api/v1/auth/login", json={"email": "conhecido@example.com", "password": "Senha1234"})
    assert ok.status_code == 200, ok.text
    assert rate_limit.retry_after("testclient", "conhecido@example.com") is None
    assert rate_limit.retry_after("x", "conhecido@example.com") is None


async def test_headers_de_seguranca(test_client):
    r = await test_client.get("/health", headers={"X-Forwarded-Proto": "https"})
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["x-frame-options"] == "DENY"
    assert r.headers["referrer-policy"] == "no-referrer"
    assert "max-age=31536000" in r.headers["strict-transport-security"]


async def test_cors_preflight_headers_do_app_e_negacao():
    """Valida os PADRÕES do código (sem o .env local, que pode ter curinga)."""
    from fastapi import FastAPI
    from fastapi.middleware.cors import CORSMiddleware
    from httpx import ASGITransport, AsyncClient
    from app.core.config import Settings

    cfg = Settings(_env_file=None, SECRET_KEY="x" * 40, DATABASE_URL="sqlite+aiosqlite://")
    mini = FastAPI()
    mini.add_middleware(CORSMiddleware, allow_origins=["http://localhost:3000"], allow_credentials=True,
                        allow_methods=cfg.cors_allow_methods, allow_headers=cfg.cors_allow_headers)

    @mini.post("/x")
    async def _x():
        return {}

    origin = "http://localhost:3000"
    async with AsyncClient(transport=ASGITransport(app=mini), base_url="http://t") as c:
        ok = await c.options("/x", headers={
            "Origin": origin, "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type,x-tenant-id,x-skip-loading,x-skip-auth,x-loading-message,cache-control,pragma,expires",
        })
        assert ok.status_code == 200, ok.text
        bad = await c.options("/x", headers={"Origin": origin, "Access-Control-Request-Method": "POST",
                                             "Access-Control-Request-Headers": "x-qualquer-coisa"})
        assert bad.status_code == 400
        bad_m = await c.options("/x", headers={"Origin": origin, "Access-Control-Request-Method": "TRACE"})
        assert bad_m.status_code == 400


async def test_signup_ignora_plano_pago_do_cliente(test_client, async_session):
    from sqlalchemy import select
    from app.core.legal import LEGAL_VERSION
    from app.models.store import Store
    from app.models.user import User

    r = await test_client.post("/api/v1/auth/signup", json={
        "full_name": "Dona da Loja", "email": "dona.plano@example.com", "password": "Senha1234", "phone": "(34) 99999-0000",
        "store_name": "Loja Plano Teste", "plan": "enterprise",
        "accept_terms": True, "terms_version": LEGAL_VERSION,
    })
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["subscription"]["plan"] == "trial" if "subscription" in body else True
    user = (await async_session.execute(select(User).where(User.email == "dona.plano@example.com"))).scalar_one()
    store = (await async_session.execute(select(Store).where(Store.id == user.tenant_id))).scalar_one()
    assert store.plan == "trial"


async def test_reset_de_senha_derruba_sessoes_do_membro(test_client, async_session, test_user):
    from sqlalchemy import select
    from app.models.refresh_token import RefreshToken
    from app.models.user import User, UserRole
    from app.core.security import get_password_hash

    member = User(email="membro.sessao@example.com", full_name="Membro Sessao",
                  hashed_password=get_password_hash("Senha1234"), role=UserRole.SELLER,
                  is_active=True, tenant_id=test_user.tenant_id)
    async_session.add(member)
    await async_session.commit()
    await async_session.refresh(member)

    login = await test_client.post("/api/v1/auth/login", json={"email": member.email, "password": "Senha1234"})
    assert login.status_code == 200, login.text
    refresh = login.json()["refresh_token"]

    admin_token = create_access_token(data={"sub": str(test_user.id)})
    r = await test_client.patch(f"/api/v1/team/{member.id}/reset-password",
                                json={"new_password": "NovaSenha123"},
                                headers={"Authorization": f"Bearer {admin_token}"})
    assert r.status_code == 200, r.text

    again = await test_client.post("/api/v1/auth/refresh", json={"refresh_token": refresh})
    assert again.status_code == 401, again.text
    live = (await async_session.execute(select(RefreshToken).where(
        RefreshToken.user_id == member.id, RefreshToken.revoked == False))).scalars().all()  # noqa: E712
    assert live == []


def test_cabecalhos_que_o_app_envia_estao_liberados_no_cors():
    """Regressão do login quebrado: todo cabeçalho customizado citado no código do app precisa estar no CORS."""
    import re
    from pathlib import Path
    from app.core.config import Settings

    mobile = Path(__file__).resolve().parents[2] / "mobile"
    if not mobile.exists():
        pytest.skip("pasta mobile não encontrada")
    permitidos = {h.lower() for h in Settings(_env_file=None, SECRET_KEY="x" * 40,
                                              DATABASE_URL="sqlite+aiosqlite://").cors_allow_headers}
    usados = set()
    for pasta in ("services", "utils", "store", "hooks"):
        for f in (mobile / pasta).rglob("*.ts*"):
            txt = f.read_text(encoding="utf-8", errors="ignore")
            usados |= {m.lower() for m in re.findall(r"['\"](X-[A-Za-z-]+|bypass-tunnel-reminder)['\"]\s*:", txt)}
            usados |= {m.lower() for m in re.findall(r"headers\??\.?\[['\"]([A-Za-z-]+)['\"]\]", txt)}
    usados.discard("authorization")
    faltando = sorted(usados - permitidos)
    assert faltando == [], f"cabeçalhos usados pelo app e não liberados no CORS: {faltando}"

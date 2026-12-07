"""Database configuration and session management usando SQLAlchemy 2.0.

Driver de produção: asyncpg com Python ssl.SSLContext.
  - asyncpg aceita connect_args={"ssl": ssl.SSLContext} diretamente
  - Usa implementação Python/ssl (não libpq), compatível com proxies do Render
  - psycopg3/psycopg2 usam libpq para SSL — incompatível com o proxy do Render

Driver de dev/testes: aiosqlite (SQLite).

Alembic (migrations): usa psycopg2 síncrono — veja alembic/env.py.
  Startup: alembic upgrade head é executado automaticamente (não-test).
  Fallback: create_all garante tabelas novas ainda sem migration.
"""

import asyncio
import logging
import os
import ssl
from pathlib import Path
from typing import AsyncGenerator

from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    create_async_engine,
    async_sessionmaker,
)
from sqlalchemy.pool import NullPool, StaticPool

from app.core.config import settings
from app.models.base import BaseModel

# Importar todos os modelos para garantir que estejam no metadata do create_all
import app.models.refresh_token  # noqa: F401 — estende Base diretamente
import app.models.audit_log       # noqa: F401 — estende Base diretamente
import app.services.short_code_service  # noqa: F401  (registra o número da etiqueta em variação nova)
import app.services.stock_ledger  # noqa: F401  (livro de movimentos por lote: registra toda mudança de estoque)

logger = logging.getLogger(__name__)

# ── Normalização da DATABASE_URL ─────────────────────────────────────
database_url = os.getenv("DATABASE_URL", settings.DATABASE_URL)

# Render/Heroku fornecem "postgres://" — normaliza para "postgresql://"
if database_url.startswith("postgres://"):
    database_url = database_url.replace("postgres://", "postgresql://", 1)

# Remove variantes de driver para ficar com a URL canônica "postgresql://"
for _driver in ("+asyncpg", "+psycopg2", "+psycopg"):
    if f"postgresql{_driver}://" in database_url:
        database_url = database_url.replace(f"postgresql{_driver}://", "postgresql://", 1)
        break

_is_postgres = database_url.startswith("postgresql")
_is_sqlite = database_url.startswith("sqlite")

# Log sanitizado (oculta senha)
_safe = database_url
if "@" in _safe:
    _safe = _safe.split("@")[0].rsplit(":", 1)[0] + ":***@" + _safe.split("@")[1]
logger.info("Database URL normalizada: %s", _safe)

# ── Construção do engine ───────────────────────────────────────────────
if _is_postgres:
    _ssl_env = os.getenv("DATABASE_SSL", "").lower().strip()

    # URL sem query params (SSL gerenciado via connect_args)
    _base = database_url.split("?")[0]
    ASYNC_DATABASE_URL = _base.replace("postgresql://", "postgresql+asyncpg://", 1)

    if _ssl_env == "disable":
        # Banco local (docker, sem SSL): conexões reaproveitadas. Com NullPool cada sessão abria uma conexão nova
        # (autenticação SCRAM a cada vez, várias por pedido) e todo pedido gastava ~250 ms só nisso.
        # O RLS usa set_config local da transação, então nada vaza entre pedidos numa conexão reaproveitada.
        engine = create_async_engine(
            ASYNC_DATABASE_URL,
            echo=settings.DEBUG,
            pool_size=10,
            max_overflow=10,
            pool_pre_ping=True,
            pool_recycle=1800,
        )
        logger.info("PostgreSQL driver: asyncpg, SSL: DISABLED, pool 10+10")
    else:
        # Python ssl.SSLContext — asyncpg usa ssl nativo Python (não libpq).
        # Isso é necessário porque sslmode=require via libpq falha com o proxy
        # do Render ("SSL connection has been closed unexpectedly").
        _ssl_ctx = ssl.create_default_context()
        _ssl_ctx.check_hostname = False
        _ssl_ctx.verify_mode = ssl.CERT_NONE

        engine = create_async_engine(
            ASYNC_DATABASE_URL,
            echo=settings.DEBUG,
            poolclass=NullPool,
            connect_args={"ssl": _ssl_ctx},
        )
        logger.info("PostgreSQL driver: asyncpg, SSL: Python SSLContext (CERT_NONE)")

elif _is_sqlite and settings.ENVIRONMENT == "test":
    ASYNC_DATABASE_URL = database_url.replace("sqlite:///", "sqlite+aiosqlite:///")
    engine = create_async_engine(
        ASYNC_DATABASE_URL,
        echo=False,  # SQLite test: sem spam de PRAGMA no output
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )

else:
    # SQLite dev local
    # Evita duplo "+aiosqlite" caso DATABASE_URL já inclua o driver
    if "+aiosqlite" not in database_url:
        ASYNC_DATABASE_URL = database_url.replace("sqlite:///", "sqlite+aiosqlite:///")
    else:
        ASYNC_DATABASE_URL = database_url
    engine = create_async_engine(
        ASYNC_DATABASE_URL,
        echo=False,  # SQLite dev: sem spam de PRAGMA no output
        connect_args={"check_same_thread": False},
    )

# ── Session factory ───────────────────────────────────────────────────
async_session_maker = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False,
)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """Dependency para obter sessão async do banco."""
    async with async_session_maker() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()


async def get_db_unscoped() -> AsyncGenerator[AsyncSession, None]:
    """
    Sessão para rotas SEM usuário logado (login, cadastro, webhooks, catálogo público).
    Com RLS ligado ela ignora o filtro de loja; o código dessas rotas continua filtrando por conta própria.
    """
    from app.core.rls import bypass_on

    async with async_session_maker() as session:
        try:
            await bypass_on(session)
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()


def _run_alembic_upgrade() -> None:
    """Executa 'alembic upgrade head' sincronamente (chamado via asyncio.to_thread).

    Aplica todas as migrations pendentes na cadeia, incluindo retroativas.
    Roda em thread para não bloquear o event loop.
    """
    import logging as _logging
    from alembic.config import Config as AlembicConfig
    from alembic import command as alembic_command

    # Silenciar logs verbosos do alembic durante startup
    _logging.getLogger("alembic.runtime.migration").setLevel(_logging.WARNING)
    _logging.getLogger("alembic.env").setLevel(_logging.WARNING)

    # backend/alembic.ini — 3 dirs acima de backend/app/core/database.py
    alembic_ini = Path(__file__).parent.parent.parent / "alembic.ini"
    if not alembic_ini.exists():
        logger.warning("alembic.ini não encontrado em %s — pulando auto-migrate", alembic_ini)
        return

    cfg = AlembicConfig(str(alembic_ini))
    alembic_command.upgrade(cfg, "head")
    logger.info("Alembic: migrations aplicadas com sucesso")


# Colunas adicionadas depois da criação das tabelas (SQLite dev). Postgres usa Alembic.
_SQLITE_EXTRA_COLUMNS = {
    "sale_items": [("sale_discount_share", "NUMERIC(10,2)")],
    "users": [("finance_approver", "BOOLEAN NOT NULL DEFAULT 1")],
    "sales": [("idempotency_key", "VARCHAR(80)"), ("idempotency_hash", "VARCHAR(64)")],
    "stock_entries": [("supplier_id", "INTEGER"), ("discount_amount", "NUMERIC(10,2) NOT NULL DEFAULT 0"),
                      ("paid_account_id", "INTEGER"), ("paid_outside", "BOOLEAN NOT NULL DEFAULT 0"), ("paid_cash_amount", "NUMERIC(10,2)")],
    "entry_items": [("supplier_id", "INTEGER"), ("list_unit_cost", "NUMERIC(10,2)"), ("extra_unit_cost", "NUMERIC(10,2) NOT NULL DEFAULT 0")],
    "expenses": [("stock_entry_id", "INTEGER"), ("account_id", "INTEGER"), ("payable_id", "INTEGER"), ("created_by_name", "VARCHAR(120)")],
    "payables": [("counts_as_expense", "BOOLEAN NOT NULL DEFAULT 0"), ("expense_category_id", "INTEGER"),
                 ("canceled_at", "DATETIME"), ("canceled_by_name", "VARCHAR(120)"), ("cancel_reason", "VARCHAR(200)")],
    "stock_count_items": [("counted_by_name", "VARCHAR(120)")],
    "stock_counts": [("entry_id", "INTEGER"), ("recent_batches", "JSON")],
    "account_transfers": [("is_auto", "BOOLEAN NOT NULL DEFAULT 0"), ("card_day", "DATE")],
    "stores": [
        ("return_window_days", "INTEGER NOT NULL DEFAULT 7"), ("allow_money_refund", "BOOLEAN NOT NULL DEFAULT 1"),
        ("allow_stock_writeoff", "BOOLEAN NOT NULL DEFAULT 0"), ("loyalty_enabled", "BOOLEAN NOT NULL DEFAULT 0"), ("loyalty_spend_per_point", "NUMERIC(10,2) NOT NULL DEFAULT 10"), ("loyalty_point_value", "NUMERIC(10,4) NOT NULL DEFAULT 0.10"), ("loyalty_min_redeem", "NUMERIC(10,2) NOT NULL DEFAULT 0"), ("loyalty_expiry_days", "INTEGER"), ("catalog_feed_token", "VARCHAR(64)"),
        ("finance_start_date", "DATE"),
        ("card_auto_settlement", "BOOLEAN NOT NULL DEFAULT 0"), ("card_auto_account_id", "INTEGER"), ("card_auto_through", "DATE"),
    ],
    "sale_returns": [("exchange_sale_id", "INTEGER"), ("net_amount", "NUMERIC(10,2)"), ("settlement_method", "VARCHAR(20)"),
                     ("receivable_abated", "NUMERIC(10,2) NOT NULL DEFAULT 0"), ("is_correction", "BOOLEAN NOT NULL DEFAULT 0")],
    "return_items": [("restock", "BOOLEAN NOT NULL DEFAULT 1"), ("replacement_variant_id", "INTEGER")],
    "app_notifications": [("push_sent", "BOOLEAN NOT NULL DEFAULT 0")],
    "cash_movements": [("transfer_id", "INTEGER")],
    "product_variants": [("short_code", "INTEGER"), ("product_code", "INTEGER"), ("variant_number", "INTEGER")],
    "products": [("code_number", "INTEGER")],
    "catalog_counters": [("next_product_code", "INTEGER NOT NULL DEFAULT 1")],
    "customers": [("anonymized_at", "DATETIME")],
    "whatsapp_cloud_numbers": [
        ("greeting_enabled", "BOOLEAN NOT NULL DEFAULT 0"), ("greeting_text", "TEXT"),
        ("away_enabled", "BOOLEAN NOT NULL DEFAULT 0"), ("away_text", "TEXT"), ("business_hours", "TEXT"),
        ("is_coexistence", "BOOLEAN NOT NULL DEFAULT 0"), ("business_id", "VARCHAR(64)"),
        ("access_token_encrypted", "TEXT"), ("connected_at", "DATETIME"), ("token_expires_at", "DATETIME"), ("connection_status", "VARCHAR(20)"),
        ("connection_event", "VARCHAR(60)"), ("connection_event_at", "DATETIME"), ("connection_detail", "TEXT"),
        ("contacts_sync_requested_at", "DATETIME"), ("history_sync_requested_at", "DATETIME"),
        ("history_sync_status", "VARCHAR(20)"), ("history_sync_progress", "INTEGER"), ("history_sync_phase", "INTEGER"),
    ],
    "whatsapp_conversations": [("last_greeting_at", "DATETIME"), ("last_away_at", "DATETIME"), ("contact_name", "VARCHAR(255)")],
    "whatsapp_messages": [
        ("pricing_billable", "BOOLEAN"), ("pricing_category", "VARCHAR(40)"), ("pricing_type", "VARCHAR(40)"),
        ("pricing_model", "VARCHAR(16)"), ("pricing_raw", "TEXT"), ("source", "VARCHAR(12)"),
    ],
}


def _ensure_sqlite_columns(sync_conn) -> None:
    from sqlalchemy import inspect

    inspector = inspect(sync_conn)
    existing_tables = set(inspector.get_table_names())
    for table, columns in _SQLITE_EXTRA_COLUMNS.items():
        if table not in existing_tables:
            continue
        have = {c["name"] for c in inspector.get_columns(table)}
        for name, ddl in columns:
            if name not in have:
                sync_conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))
                logger.info("SQLite: coluna %s.%s adicionada", table, name)


async def init_db() -> None:
    """Aplica migrations e verifica conectividade com o banco.

    Estratégia:
      1. alembic upgrade head  — aplica migrations pendentes (não-test)
      2. create_all (checkfirst) — cria tabelas de modelos novos sem migration
      3. Falha com retry        — aguarda banco ficar disponível (PostgreSQL)
    """
    # ── Passo 1: executar migrations alembic (prod/postgres apenas) ──
    # SQLite dev: create_all abaixo garante o schema sem precisar de alembic
    if settings.ENVIRONMENT != "test" and not _is_sqlite:
        try:
            await asyncio.wait_for(
                asyncio.to_thread(_run_alembic_upgrade),
                timeout=30,
            )
        except asyncio.TimeoutError:
            logger.warning("Alembic upgrade head excedeu 30s — continuando com create_all")
        except Exception as exc:
            logger.warning("Alembic upgrade head falhou: %s — continuando com create_all", exc)

    # ── Passo 2: create_all como rede de segurança + verificar conectividade ──
    max_retries = 5
    for attempt in range(1, max_retries + 1):
        try:
            async with engine.connect() as conn:
                if _is_sqlite:
                    # Cria tabelas que ainda não existem (novos modelos sem migration)
                    await conn.run_sync(BaseModel.metadata.create_all)
                    # create_all não altera tabelas existentes: adiciona colunas novas à mão
                    await conn.run_sync(_ensure_sqlite_columns)
                    await conn.commit()
                else:
                    await conn.execute(text("SELECT 1"))

            logger.info("Database initialized successfully")
            return

        except Exception as exc:
            if attempt == max_retries:
                raise
            wait = attempt * 3
            logger.warning(
                "DB init tentativa %d/%d falhou: %s. Tentando novamente em %ds...",
                attempt, max_retries, exc, wait,
            )
            await asyncio.sleep(wait)


async def close_db() -> None:
    """Fecha conexões do banco."""
    await engine.dispose()

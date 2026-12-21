"""Aviso do sistema (manutenção programada), PÚBLICO: o app lê antes e depois do login, de qualquer papel e loja.

Só devolve o que a tela precisa para avisar (hora marcada, duração prevista, texto próprio). Não expõe loja,
usuário, versão nem ambiente. Quem cria o aviso é a operação, por `scripts/agendar_manutencao.py`.
"""
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_unscoped
from app.models.system_notice import SystemNotice

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/system", tags=["Aviso do sistema"])

# Hora em que ESTE processo do servidor subiu. Aviso cuja hora marcada já passou antes disso não vale mais: se o servidor
# reiniciou depois da hora marcada (reinício do VPS, publicação), a manutenção já aconteceu e a faixa não pode continuar
# dizendo "Manutenção começando" para quem recarrega a página depois (visto no teste de 21/12/2026).
_PROCESS_STARTED_AT = datetime.now(timezone.utc)


class SystemNoticeOut(BaseModel):
    id: int
    kind: str
    message: str | None = None
    scheduled_at: datetime
    expected_minutes: int
    ends_at: datetime


class SystemNoticeResponse(BaseModel):
    notice: SystemNoticeOut | None = None


def _utc(value: datetime) -> datetime:
    """O SQLite devolve horário sem fuso; tudo que está gravado é UTC."""
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


@router.get("/notice", response_model=SystemNoticeResponse)
async def current_notice(response: Response, db: AsyncSession = Depends(get_db_unscoped)):
    """Aviso que vale agora (o de hora marcada mais próxima), ou `{"notice": null}`."""
    response.headers["Cache-Control"] = "no-store"
    now = datetime.now(timezone.utc)
    try:
        row = (await db.execute(
            select(SystemNotice)
            .where(
                SystemNotice.is_active == True,  # noqa: E712
                SystemNotice.starts_at <= now,
                SystemNotice.ends_at > now,
                SystemNotice.scheduled_at > _PROCESS_STARTED_AT,  # o servidor ainda não reiniciou depois da hora marcada
            )
            .order_by(SystemNotice.scheduled_at.asc(), SystemNotice.id.asc())
            .limit(1)
        )).scalar_one_or_none()
    except Exception:
        # o app consulta isto a cada minuto: um tropeço do banco não pode virar erro 500 na cara de ninguém
        logger.warning("system/notice: falha ao ler o aviso", exc_info=True)
        return SystemNoticeResponse(notice=None)
    if row is None:
        return SystemNoticeResponse(notice=None)
    return SystemNoticeResponse(notice=SystemNoticeOut(
        id=row.id,
        kind=row.kind,
        message=row.message or None,
        scheduled_at=_utc(row.scheduled_at),
        expected_minutes=row.expected_minutes,
        ends_at=_utc(row.ends_at),
    ))

"""Aviso do sistema para TODOS os usuários, de todas as lojas (hoje: manutenção programada).

Não tem `tenant_id` de propósito: o aviso é da plataforma, não de uma loja, e quem cria é a operação
(`scripts/agendar_manutencao.py`), nunca o admin de uma loja. Sem `tenant_id` o RLS não se aplica e a
rota pública (`GET /system/notice`) lê sem login.

Horários sempre em UTC. O app converte para o horário do aparelho.
"""
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class SystemNotice(Base):
    __tablename__ = "system_notices"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="maintenance", comment="hoje só 'maintenance'")
    message: Mapped[str | None] = mapped_column(String(300), nullable=True, comment="texto próprio; vazio usa o texto padrão do app")
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, comment="o aviso aparece a partir daqui (UTC)")
    scheduled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, comment="hora marcada da manutenção (UTC)")
    expected_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=2, comment="quanto tempo o sistema deve ficar fora do ar")
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, comment="o aviso some depois daqui (UTC)")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, comment="false cancela o aviso")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)

    __table_args__ = (
        Index("ix_system_notices_active_ends", "is_active", "ends_at"),
    )

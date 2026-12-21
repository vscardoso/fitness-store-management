"""Aviso do sistema para todos os usuários (system_notices): manutenção programada.

Revision ID: 20261221_system_notices
Revises: 20261217_voucher_payment

Aditiva: uma tabela nova, sem mexer em nada existente. Sem tenant_id de propósito (aviso da plataforma).
"""
import sqlalchemy as sa
from alembic import op

revision = "20261221_system_notices"
down_revision = "20261217_voucher_payment"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "system_notices",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("message", sa.String(300), nullable=True),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("scheduled_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expected_minutes", sa.Integer(), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_system_notices_active_ends", "system_notices", ["is_active", "ends_at"])


def downgrade() -> None:
    op.drop_index("ix_system_notices_active_ends", table_name="system_notices")
    op.drop_table("system_notices")

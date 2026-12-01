"""Tamanhos criados pela loja (custom_sizes): o "Outro tamanho" do cadastro passa a ficar guardado na hora.

Revision ID: 20261211_custom_sizes
Revises: 20261210_expense_created_by

Aditiva: uma tabela nova, sem mexer em nada existente.
"""
import sqlalchemy as sa
from alembic import op

revision = "20261211_custom_sizes"
down_revision = "20261210_expense_created_by"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "custom_sizes",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True)),
        sa.Column("updated_at", sa.DateTime(timezone=True)),
        sa.Column("is_active", sa.Boolean()),
        sa.Column("tenant_id", sa.Integer(), sa.ForeignKey("stores.id"), nullable=False, index=True),
        sa.Column("name", sa.String(30), nullable=False),
        sa.UniqueConstraint("tenant_id", "name", name="uq_custom_size_tenant_name"),
    )


def downgrade() -> None:
    op.drop_table("custom_sizes")

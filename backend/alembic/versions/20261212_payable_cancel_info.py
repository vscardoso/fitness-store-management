"""Despesa a pagar cancelada: guarda quem cancelou, quando e por quê (payables.canceled_*, cancel_reason).

Revision ID: 20261212_payable_cancel_info
Revises: 20261211_custom_sizes

Aditiva: 3 colunas novas, todas opcionais. As contas que JÁ estão canceladas ganham "quem" e "quando" a partir do histórico
de alterações (audit_logs, ação PAYABLE_CANCELLED); o motivo nunca foi gravado e fica vazio.
"""
import sqlalchemy as sa
from alembic import op

revision = "20261212_payable_cancel_info"
down_revision = "20261211_custom_sizes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("payables", sa.Column("canceled_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("payables", sa.Column("canceled_by_name", sa.String(120), nullable=True))
    op.add_column("payables", sa.Column("cancel_reason", sa.String(200), nullable=True))

    bind = op.get_bind()
    rows = bind.execute(sa.text(
        "SELECT p.id, a.created_at, a.user_id, a.user_email FROM payables p "
        "JOIN audit_logs a ON a.entity = 'payable' AND a.entity_id = p.id AND a.tenant_id = p.tenant_id "
        "AND a.action = 'PAYABLE_CANCELLED' WHERE p.status = 'canceled' ORDER BY a.created_at, a.id"
    )).fetchall()
    if not rows:
        return
    ultimo = {r[0]: r for r in rows}  # se uma conta tem mais de um registro, vale o último
    user_ids = sorted({r[2] for r in ultimo.values() if r[2] is not None})
    nomes = {}
    if user_ids:
        q = sa.text("SELECT id, full_name FROM users WHERE id IN :ids").bindparams(sa.bindparam("ids", expanding=True))
        nomes = {uid: nome for uid, nome in bind.execute(q, {"ids": user_ids}).fetchall()}
    for pid, (_, quando, uid, email) in ultimo.items():
        quem = (nomes.get(uid) or email or "")[:120] or None
        bind.execute(
            sa.text("UPDATE payables SET canceled_at = :quando, canceled_by_name = :quem WHERE id = :id"),
            {"quando": quando, "quem": quem, "id": pid},
        )


def downgrade() -> None:
    op.drop_column("payables", "cancel_reason")
    op.drop_column("payables", "canceled_by_name")
    op.drop_column("payables", "canceled_at")

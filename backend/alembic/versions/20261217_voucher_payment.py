"""Vale-compras: nova forma de pagamento da venda (prêmio dado pela loja, não entra dinheiro).

Só acrescenta um valor ao tipo `paymentmethod` (aditivo, sem tabela nova). No SQLite a coluna é texto e não precisa de nada.

Revision ID: 20261217_voucher_payment
Revises: 20261212_payable_cancel_info
"""
from alembic import op

revision = "20261217_voucher_payment"
down_revision = "20261212_payable_cancel_info"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        # valor novo de enum não pode ser usado na mesma transação em que nasce: sobe fora dela
        with op.get_context().autocommit_block():
            op.execute("ALTER TYPE paymentmethod ADD VALUE IF NOT EXISTS 'VOUCHER'")


def downgrade() -> None:
    # Postgres não remove valor de enum; sem uso, o valor 'VOUCHER' não atrapalha (mesmo caminho do ON_ACCOUNT)
    pass

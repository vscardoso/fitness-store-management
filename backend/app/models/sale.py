"""
Modelo de vendas com itens e pagamentos.
"""
from sqlalchemy import String, ForeignKey, Numeric, Enum as SQLEnum, Text, JSON, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship
from enum import Enum
from decimal import Decimal
from typing import List, Dict, Any, TYPE_CHECKING
from .base import BaseModel

if TYPE_CHECKING:
    from .customer import Customer
    from .user import User
    from .product import Product
    from .product_variant import ProductVariant
    from .sale_return import SaleReturn, ReturnItem


class SaleStatus(str, Enum):
    """Sale status options."""
    PENDING = "pending"
    COMPLETED = "completed"
    CANCELLED = "cancelled"
    PARTIALLY_REFUNDED = "partially_refunded"
    REFUNDED = "refunded"


class PaymentMethod(str, Enum):
    """Payment method options."""
    CASH = "cash"
    CREDIT_CARD = "credit_card"
    DEBIT_CARD = "debit_card"
    PIX = "pix"
    BANK_TRANSFER = "bank_transfer"
    INSTALLMENTS = "installments"
    LOYALTY_POINTS = "loyalty_points"
    ON_ACCOUNT = "on_account"   # crediário: a cliente paga depois (parcelas em receivables)
    VOUCHER = "voucher"         # Vale-compras (prêmio dado pela loja): não entra dinheiro e o valor vira custo no Resultado do Mês


class Sale(BaseModel):
    """
    Sale transaction model with items and payments.
    
    Represents complete sales transactions with customer and payment information.
    """
    __tablename__ = "sales"
    __table_args__ = (
        UniqueConstraint('tenant_id', 'sale_number', name='uq_sales_tenant_number'),
        UniqueConstraint('tenant_id', 'idempotency_key', name='uq_sales_tenant_idem_key'),
    )
    
    # Informações da venda
    sale_number: Mapped[str] = mapped_column(
        String(50),
        index=True,
        nullable=False,
        comment="Unique sale number per tenant"
    )
    
    idempotency_key: Mapped[str | None] = mapped_column(
        String(80),
        nullable=True,
        comment="Chave de idempotência enviada pelo app (única por loja; nula = sem chave)"
    )

    idempotency_hash: Mapped[str | None] = mapped_column(
        String(64),
        nullable=True,
        comment="Resumo (sha256) do conteúdo da venda que usou a chave: mesma chave com conteúdo diferente = 409"
    )

    status: Mapped[SaleStatus] = mapped_column(
        SQLEnum(SaleStatus),
        default=SaleStatus.PENDING,
        comment="Sale status"
    )
    
    # Valores
    subtotal: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        nullable=False,
        comment="Subtotal before discounts and taxes"
    )
    
    discount_amount: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        default=Decimal(0),
        comment="Total discount applied"
    )
    
    tax_amount: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        default=Decimal(0),
        comment="Total tax amount"
    )
    
    total_amount: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        nullable=False,
        comment="Final total amount"
    )
    
    # Pagamento
    payment_method: Mapped[PaymentMethod] = mapped_column(
        SQLEnum(PaymentMethod),
        nullable=False,
        comment="Payment method used"
    )
    
    payment_reference: Mapped[str | None] = mapped_column(
        String(100),
        comment="Payment reference (transaction ID, check number, etc.)"
    )
    
    loyalty_points_used: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        default=Decimal(0),
        comment="Loyalty points used in this sale"
    )
    
    loyalty_points_earned: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        default=Decimal(0),
        comment="Loyalty points earned from this sale"
    )
    
    # Observações
    notes: Mapped[str | None] = mapped_column(
        Text,
        comment="Sale notes or comments"
    )
    
    # Chaves estrangeiras
    customer_id: Mapped[int | None] = mapped_column(
        ForeignKey("customers.id", ondelete="SET NULL"),
        comment="Customer ID (optional for walk-in sales)"
    )
    
    seller_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"),
        comment="Seller/User ID who made the sale"
    )
    
    # Relacionamentos
    customer: Mapped["Customer | None"] = relationship(
        "Customer",
        back_populates="sales"
    )
    
    seller: Mapped["User"] = relationship(
        "User",
        back_populates="sales",
        foreign_keys=[seller_id]
    )
    
    items: Mapped[List["SaleItem"]] = relationship(
        "SaleItem",
        back_populates="sale",
        cascade="all, delete-orphan"
    )
    
    def __repr__(self) -> str:
        return f"<Sale(id={self.id}, number='{self.sale_number}', total={self.total_amount})>"
    
    def calculate_totals(self) -> None:
        """
        Calculate sale totals based on items.
        """
        self.subtotal = sum(item.subtotal for item in self.items)
        self.total_amount = self.subtotal - self.discount_amount + self.tax_amount
    
    def add_item(self, product: "Product", quantity: int, unit_price: Decimal | None = None) -> "SaleItem":
        """
        Add an item to the sale.
        
        Args:
            product: Product to add
            quantity: Quantity to sell
            unit_price: Override price (uses product price if None)
            
        Returns:
            Created SaleItem
        """
        if unit_price is None:
            unit_price = product.price
            
        item = SaleItem(
            sale=self,
            product=product,
            quantity=quantity,
            unit_price=unit_price,
            subtotal=quantity * unit_price
        )
        
        self.items.append(item)
        self.calculate_totals()
        return item
    
    def apply_customer_discount(self) -> None:
        """
        Apply customer-specific discount.
        """
        if self.customer:
            discount_percentage = self.customer.calculate_discount_percentage()
            if discount_percentage > 0:
                self.discount_amount = (self.subtotal * discount_percentage / 100).quantize(Decimal('0.01'))
                self.calculate_totals()
    
    def get_item_count(self) -> int:
        """
        Get total number of items in sale.
        
        Returns:
            Total quantity of all items
        """
        return sum(item.quantity for item in self.items)

    # Propriedades auxiliares para serialização no schema
    @property
    def customer_name(self) -> str | None:
        return self.customer.full_name if hasattr(self, "customer") and self.customer else None

    @property
    def seller_name(self) -> str | None:
        return self.seller.full_name if hasattr(self, "seller") and self.seller else None

    @property
    def refunded_amount(self) -> float:
        """Quanto já foi devolvido/estornado desta venda (soma das devoluções concluídas). Nunca dispara consulta:
        só vale quando `returns` veio carregada (as listas e o detalhe carregam)."""
        from sqlalchemy import inspect as _inspect
        if "returns" in _inspect(self).unloaded:
            return 0.0
        return round(sum(float(r.total_refund or 0) for r in self.returns
                         if r.is_active and str(getattr(r.status, "value", r.status)).lower() == "completed"), 2)


class SaleItem(BaseModel):
    """
    Sale item model representing individual product variants in a sale.
    
    Links product variants to sales with quantities and pricing.
    
    Após migração: cada SaleItem está vinculado a uma ProductVariant (tamanho/cor).
    """
    __tablename__ = "sale_items"
    
    quantity: Mapped[int] = mapped_column(
        nullable=False,
        comment="Quantity sold"
    )
    
    unit_price: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        nullable=False,
        comment="Unit price at time of sale"
    )
    
    unit_cost: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        nullable=False,
        server_default="0",
        comment="Unit cost at time of sale (for CMV calculation)"
    )
    
    subtotal: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        nullable=False,
        comment="Item subtotal (quantity * unit_price)"
    )
    
    discount_amount: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        default=Decimal(0),
        comment="Discount applied to this item"
    )

    # Parte do desconto GERAL da venda que ficou nesta linha (regra "mesmo lucro em todas", 23/11/2026). Nula em vendas
    # antigas: nelas a parte é dividida pelo valor da linha (`general_discount_share`).
    sale_discount_share: Mapped[Decimal | None] = mapped_column(
        Numeric(10, 2), nullable=True, comment="Parte do desconto geral da venda nesta linha (R$)"
    )
    
    # FIFO Tracking - Rastreabilidade de origem (de quais entradas saiu)
    sale_sources: Mapped[Dict[str, Any] | None] = mapped_column(
        JSON,
        nullable=True,
        comment="JSON with FIFO sources: [{entry_id, entry_item_id, quantity_taken, unit_cost, total_cost, entry_code, entry_date}]"
    )
    
    # Chaves estrangeiras
    sale_id: Mapped[int] = mapped_column(
        ForeignKey("sales.id", ondelete="CASCADE"),
        comment="Sale ID"
    )
    
    # NOVO: FK para variante (substitui product_id)
    variant_id: Mapped[int | None] = mapped_column(
        ForeignKey("product_variants.id", ondelete="RESTRICT"),
        nullable=True,  # NULL durante migração, depois será NOT NULL
        index=True,
        comment="ID da variante do produto (tamanho/cor)"
    )
    
    # LEGADO: Mantido para compatibilidade durante migração
    product_id: Mapped[int | None] = mapped_column(
        ForeignKey("products.id", ondelete="RESTRICT"),
        nullable=True,  # Agora opcional após migração
        comment="Product ID (legado - usar variant_id)"
    )
    
    # Relacionamentos
    sale: Mapped["Sale"] = relationship(
        "Sale",
        back_populates="items"
    )
    
    # LEGADO: relacionamento com Product (via product_id)
    product: Mapped["Product"] = relationship(
        "Product",
        back_populates="sale_items"
    )
    
    # NOVO: relacionamento com ProductVariant (via variant_id)
    variant: Mapped["ProductVariant"] = relationship(
        "ProductVariant",
        back_populates="sale_items"
    )

    @property
    def variant_label(self) -> str | None:
        """"Preto · M" a partir das variações do produto já carregadas (nunca dispara consulta)."""
        from sqlalchemy import inspect as _inspect
        if self.variant_id is None or "product" in _inspect(self).unloaded:
            return None
        product = self.product
        if product is None or "variants" in _inspect(product).unloaded:
            return None
        for v in product.variants:
            if v.id == self.variant_id:
                return " · ".join(x for x in (v.color, v.size) if x) or None
        return None
    
    @property
    def variant_code(self) -> str | None:
        """Código da etiqueta da peça (#101-1), só para controle na tela (não vai no comprovante). Nunca dispara consulta."""
        from sqlalchemy import inspect as _inspect
        if self.variant_id is None or "product" in _inspect(self).unloaded:
            return None
        product = self.product
        if product is None or "variants" in _inspect(product).unloaded:
            return None
        for v in product.variants:
            if v.id == self.variant_id:
                return v.display_code
        return None

    def __repr__(self) -> str:
        return f"<SaleItem(id={self.id}, product_id={self.product_id}, quantity={self.quantity})>"
    
    def calculate_subtotal(self) -> None:
        """
        Calculate item subtotal.
        """
        self.subtotal = (self.quantity * self.unit_price) - self.discount_amount


# Classe Payment separada para pagamentos
class Payment(BaseModel):
    """
    Payment model for tracking sale payments.
    
    Supports multiple payments per sale (installments, partial payments).
    """
    __tablename__ = "payments"
    
    amount: Mapped[Decimal] = mapped_column(
        Numeric(10, 2),
        nullable=False,
        comment="Payment amount"
    )
    
    payment_method: Mapped[PaymentMethod] = mapped_column(
        SQLEnum(PaymentMethod),
        nullable=False,
        comment="Payment method"
    )
    
    payment_reference: Mapped[str | None] = mapped_column(
        String(100),
        comment="Payment reference"
    )
    
    status: Mapped[str] = mapped_column(
        String(20),
        default="confirmed",
        comment="Payment status"
    )
    
    installments: Mapped[int] = mapped_column(
        default=1,
        comment="Number of installments for credit card (1 = à vista)"
    )

    notes: Mapped[str | None] = mapped_column(
        Text,
        comment="Payment notes"
    )

    # Chave estrangeira
    sale_id: Mapped[int] = mapped_column(
        ForeignKey("sales.id", ondelete="CASCADE"),
        comment="Sale ID"
    )
    
    # Relacionamentos
    sale: Mapped["Sale"] = relationship(
        "Sale",
        back_populates="payments"
    )
    
    def __repr__(self) -> str:
        return f"<Payment(id={self.id}, sale_id={self.sale_id}, amount={self.amount})>"


# Adicionar relacionamento de volta no Sale
Sale.payments = relationship(
    "Payment",
    back_populates="sale",
    cascade="all, delete-orphan"
)

# Relacionamento com devoluções
Sale.returns = relationship(
    "SaleReturn",
    back_populates="sale",
    cascade="all, delete-orphan",
    foreign_keys="SaleReturn.sale_id"
)

# Relacionamento com itens de devolução
SaleItem.return_items = relationship(
    "ReturnItem",
    back_populates="sale_item"
)

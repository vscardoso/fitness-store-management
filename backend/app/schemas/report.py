"""
Schemas Pydantic para relatórios.
"""
from pydantic import BaseModel, Field
from typing import List, Optional
from datetime import datetime
from decimal import Decimal


class FiadoSituation(BaseModel):
    """Situação, hoje, do crediário vendido no período. O relatório conta a VENDA no crediário (total da linha); a tela Crediário conta o que
    FALTA receber de tudo (inclusive crediário anterior ao app). Total da linha = recebido + devolvido + falta receber."""
    received: float = Field(0, description="Já recebido das parcelas dessas vendas")
    returned: float = Field(0, description="Abatido por devolução")
    open: float = Field(0, description="Ainda falta receber dessas vendas")


class PaymentMethodBreakdown(BaseModel):
    """Breakdown por forma de pagamento"""
    method: str = Field(..., description="Forma de pagamento")
    total: float = Field(..., description="Total em R$")
    count: int = Field(..., description="Quantidade de vendas")
    percentage: float = Field(..., description="Percentual do total")
    fiado: Optional[FiadoSituation] = Field(None, description="Só na linha do crediário: o que já foi recebido, devolvido e o que falta")


class TopProduct(BaseModel):
    """Produto mais vendido"""
    product_id: int
    product_name: str
    variant_id: int | None = None
    variant_sku: str | None = None
    variant_size: str | None = None
    variant_color: str | None = None
    variant_label: str | None = None
    variant_short_code: int | None = None
    variant_display_code: str | None = None
    quantity_sold: int
    revenue: float
    profit: float
    margin: float


class PeriodComparison(BaseModel):
    """Comparação com período anterior"""
    current_total: float
    previous_total: float
    difference: float
    percentage_change: float
    is_growth: bool
    previous_sales: int = 0
    previous_profit: float = 0
    previous_start: Optional[datetime] = None
    previous_end: Optional[datetime] = None


class DaySales(BaseModel):
    """Vendas de um dia"""
    date: str
    revenue: float
    sales: int
    profit: float


class WeekdaySales(BaseModel):
    """Vendas somadas por dia da semana (0 = segunda)"""
    weekday: int
    revenue: float
    sales: int


class CategoryItemSales(BaseModel):
    """Uma variação (modelo, cor e tamanho) vendida dentro de uma categoria, líquida do que voltou."""
    product_id: int
    product_name: str
    variant_id: Optional[int] = None
    variant: str = ""
    pieces: int
    revenue: float
    profit: float


class CategoryItemsResponse(BaseModel):
    category: str
    pieces: int
    revenue: float
    profit: float
    models: int
    items: List[CategoryItemSales]


class CategorySales(BaseModel):
    category: str
    pieces: int
    revenue: float
    profit: float
    percentage: float


class SellerSales(BaseModel):
    seller_id: int
    seller_name: str
    sales: int
    exchanges: int = 0  # vendas de troca (peças novas que o cliente levou): somam na receita, não contam como venda
    revenue: float
    average_ticket: float
    percentage: float


class SalesReportResponse(BaseModel):
    """Relatório de vendas por período"""
    # Período
    period: str = Field(..., description="Período selecionado")
    start_date: datetime
    end_date: datetime

    # Métricas principais
    total_revenue: float = Field(..., description="Total de vendas")
    total_sales: int = Field(..., description="Quantidade de vendas")
    average_ticket: float = Field(..., description="Ticket médio")
    total_cost: float = Field(..., description="CMV total (FIFO)")
    total_profit: float = Field(..., description="Lucro total")
    profit_margin: float = Field(..., description="Margem de lucro %")

    # Breakdown
    payment_breakdown: List[PaymentMethodBreakdown]
    top_products: List[TopProduct]

    # Comparação
    comparison: Optional[PeriodComparison] = None

    # Detalhes (todos opcionais: o app antigo ignora)
    pieces_sold: int = 0
    discount_total: float = 0
    sales_with_customer: int = 0
    sales_without_customer: int = 0
    returns_count: int = 0
    returns_total: float = 0
    cancelled_count: int = 0
    cancelled_total: float = 0
    daily: List[DaySales] = Field(default_factory=list)
    by_weekday: List[WeekdaySales] = Field(default_factory=list)
    by_category: List[CategorySales] = Field(default_factory=list)
    by_seller: List[SellerSales] = Field(default_factory=list)

    model_config = {"from_attributes": True}


class CashFlowReportResponse(BaseModel):
    """Relatório de fluxo de caixa"""
    period: str
    start_date: datetime
    end_date: datetime

    total: float
    breakdown: List[PaymentMethodBreakdown]

    model_config = {"from_attributes": True}


class TopCustomer(BaseModel):
    """Cliente top"""
    customer_id: int
    customer_name: str
    total_purchases: float
    purchase_count: int
    average_purchase: float
    customer_type: str


class CustomersReportResponse(BaseModel):
    """Relatório de clientes"""
    period: str
    start_date: datetime
    end_date: datetime

    total_customers: int
    new_customers: int
    top_customers: List[TopCustomer]
    average_ticket: float

    model_config = {"from_attributes": True}

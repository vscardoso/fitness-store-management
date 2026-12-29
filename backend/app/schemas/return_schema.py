"""Schemas para devolução de vendas."""

from typing import List, Literal, Optional
from decimal import Decimal
from pydantic import BaseModel, Field, ConfigDict
from datetime import datetime


class ReturnItemCreate(BaseModel):
    """Schema para item de devolução."""
    sale_item_id: int = Field(..., description="ID do item da venda original")
    quantity: int = Field(..., gt=0, description="Quantidade a devolver")
    restock: bool = Field(True, description="False = peça com defeito, não volta ao estoque")
    replacement_variant_id: Optional[int] = Field(
        None, description="Troca: variação que o cliente leva no lugar (mesma quantidade)"
    )
    replacement_unit_price: Optional[Decimal] = Field(
        None, gt=0, description="Troca: preço de venda da peça nova (padrão: preço atual da variação)"
    )


class ExtraPieceCreate(BaseModel):
    """Troca: peça a mais que o cliente leva para completar o valor (a devolvida valia mais que a primeira escolhida)."""
    variant_id: int
    quantity: int = Field(1, gt=0)
    unit_price: Optional[Decimal] = Field(None, gt=0, description="Padrão: preço atual da variação")


class SaleReturnCreate(BaseModel):
    """Schema para criar uma devolução."""
    extra_pieces: List[ExtraPieceCreate] = Field(default_factory=list, max_length=20)
    items: List[ReturnItemCreate] = Field(..., min_length=1, description="Itens a devolver")
    reason: str = Field(..., min_length=3, max_length=500, description="Motivo da devolução")
    refund_method: Optional[str] = Field(
        default="original", 
        description="Método de reembolso: 'original' (mesmo da venda), 'store_credit', 'cash'"
    )
    settlement_method: Literal["cash", "pix", "debit_card", "credit_card", "on_account"] = Field(
        "cash", description="Troca: como o cliente paga a diferença, ou como a loja devolve se a peça nova for mais barata; on_account = crediário (vira parcela a receber da cliente)"
    )
    is_correction: bool = Field(
        False,
        description="Estorno por erro de lançamento (só admin): vale fora do prazo de troca e devolve o dinheiro mesmo "
                    "em loja que só troca peça. A peça volta ao estoque e o motivo fica marcado como estorno.",
    )


class ReturnItemResponse(BaseModel):
    """Schema para resposta de item devolvido."""
    sale_item_id: int
    product_id: int
    product_name: Optional[str] = None
    quantity_returned: int
    unit_price: Decimal
    unit_cost: Optional[Decimal] = Decimal('0')
    refund_amount: Decimal
    restock: bool = True
    replacement_variant_id: Optional[int] = None

    model_config = ConfigDict(from_attributes=True)


class SaleReturnResponse(BaseModel):
    """Schema para resposta de devolução."""
    id: int
    sale_id: int
    sale_number: str
    return_number: str
    status: str
    reason: str
    total_refund: Decimal
    exchange_sale_id: Optional[int] = None
    exchange_sale_number: Optional[str] = None
    net_amount: Optional[Decimal] = None
    settlement_method: Optional[str] = None
    receivable_abated: Optional[Decimal] = None   # quanto do valor devolvido abateu as parcelas em aberto da venda (crediário)
    items: List[ReturnItemResponse] = []
    created_at: datetime
    processed_by_id: int
    processed_by_name: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class ReturnEligibilityResponse(BaseModel):
    """Schema para verificar elegibilidade de devolução."""
    sale_id: int
    sale_number: str
    sale_date: datetime
    days_since_sale: int
    is_eligible: bool
    reason: Optional[str] = None
    max_return_days: int = 7
    allow_money_refund: bool = True
    receivable_outstanding: Decimal = Decimal('0')   # falta receber desta venda no crediário (teto do abatimento ao devolver/trocar)
    # como a venda foi paga (sem o crediário) e o total dela: a tela separa o que volta em dinheiro do que era vale ou pontos
    paid_parts: List["PaidPart"] = []
    sale_total: Decimal = Decimal('0')
    items: List["ReturnableItemResponse"] = []


class PaidPart(BaseModel):
    method: str
    amount: Decimal


class ReturnableItemResponse(BaseModel):
    """Schema para item que pode ser devolvido."""
    sale_item_id: int
    product_id: int
    product_name: Optional[str] = None
    variant_id: Optional[int] = None
    variant_label: Optional[str] = None
    quantity_purchased: int
    quantity_already_returned: int
    quantity_available_for_return: int
    unit_price: Decimal
    max_refund_amount: Decimal


# Atualizar forward reference
ReturnEligibilityResponse.model_rebuild()
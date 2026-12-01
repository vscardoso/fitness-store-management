"""Tamanho criado pela loja ("Outro tamanho" do cadastro: 300 ML, 44, G3...). Fica guardado NA HORA, antes de qualquer compra, e vira
opção em todos os aparelhos. Os tamanhos que já têm peça cadastrada aparecem sozinhos (vêm das variações); esta tabela guarda os
que a loja criou e ainda não usou."""
from sqlalchemy import Column, ForeignKey, Integer, String, UniqueConstraint

from app.models.base import BaseModel


class CustomSize(BaseModel):
    __tablename__ = "custom_sizes"
    __table_args__ = (UniqueConstraint("tenant_id", "name", name="uq_custom_size_tenant_name"),)

    tenant_id = Column(Integer, ForeignKey("stores.id"), nullable=False, index=True)
    name = Column(String(30), nullable=False)

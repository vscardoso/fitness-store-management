"""
Serviço de gerenciamento de entradas de estoque (StockEntry).
"""
from typing import List, Optional, Dict, Any
from decimal import Decimal
from datetime import datetime
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.stock_ledger import with_stock_reason
from app.core.timezone import now_brazil, today_brazil
from app.models.stock_entry import StockEntry, EntryType
from app.models.entry_item import EntryItem
from app.models.entry_supplier_discount import EntrySupplierDiscount
from app.services import lot_cost_service, sku_service
from app.repositories.stock_entry_repository import StockEntryRepository
from app.repositories.entry_item_repository import EntryItemRepository
from app.repositories.product_repository import ProductRepository
from app.repositories.inventory_repository import InventoryRepository
from app.schemas.stock_entry import StockEntryCreate, StockEntryUpdate
from app.schemas.entry_item import EntryItemCreate
from app.services.inventory_service import InventoryService


# Texto reservado de uma compra com vários fornecedores (cada item tem o seu); nunca vira cadastro de fornecedor
MULTI_SUPPLIER_LABEL = "Vários fornecedores"

class InvalidEntryData(ValueError):
    """Dado da entrada recusado (vira 400 na API, diferente de entrada não encontrada)."""


class StockEntryService:
    """Serviço para operações de negócio com entradas de estoque."""
    
    def __init__(self, db: AsyncSession):
        """
        Inicializa o serviço de entradas.
        
        Args:
            db: Sessão assíncrona do banco de dados
        """
        self.db = db
        self.entry_repo = StockEntryRepository()
        self.item_repo = EntryItemRepository()
        self.product_repo = ProductRepository(db)
        self.inventory_repo = InventoryRepository(db)

    async def _generate_unique_entry_code(self, base_code: str, tenant_id: int) -> str:
        """
        Gera um código único para entrada, adicionando sufixo se necessário.

        Args:
            base_code: Código base fornecido
            tenant_id: ID do tenant

        Returns:
            str: Código único
        """
        await self._lock_catalog(tenant_id)
        # Verificar se código base já existe
        existing = await self.entry_repo.get_by_code(self.db, base_code, tenant_id=tenant_id)
        if not existing:
            return base_code

        # Adicionar sufixo numérico até encontrar código único
        counter = 1
        while True:
            new_code = f"{base_code}-{counter}"
            existing = await self.entry_repo.get_by_code(self.db, new_code, tenant_id=tenant_id)
            if not existing:
                return new_code
            counter += 1

            # Limite de segurança
            if counter > 1000:
                # Usar timestamp se falhar após 1000 tentativas
                timestamp = now_brazil().strftime("%Y%m%d%H%M%S")
                return f"{base_code}-{timestamp}"

    @staticmethod
    def _require_cost(cost, label: str, entry_type=None):
        """Custo é obrigatório: sem ele o lucro/FIFO fica errado. Zero só vale em entrada de doação."""
        from decimal import Decimal, InvalidOperation

        kind = str(getattr(entry_type, "value", entry_type) or "").lower()
        try:
            value = Decimal(str(cost)) if cost is not None else None
        except InvalidOperation:
            value = None
        if value is None or value < 0 or (value == 0 and kind != "donation"):
            raise ValueError(
                f"Informe o custo de {label}. Sem o custo, o lucro (FIFO) fica incorreto."
            )
        return value

    @staticmethod
    def _norm_text(value) -> str:
        """Nome normalizado para comparar fornecedores: sem acento, minúsculo, espaços únicos."""
        import re
        import unicodedata

        text_ = unicodedata.normalize("NFD", str(value or ""))
        text_ = "".join(ch for ch in text_ if unicodedata.category(ch) != "Mn")
        return re.sub(r"\s+", " ", text_).strip().casefold()

    async def _resolve_supplier(
        self,
        supplier_id,
        name,
        cnpj,
        contact,
        tenant_id: int,
    ):
        """Acha (ou cria) o fornecedor da loja.

        - `supplier_id` informado: precisa existir na loja e estar ativo.
        - só `name`: acha pelo nome normalizado (ou CNPJ); se não existe, cria o cadastro.
        Não faz commit (entra na transação da entrada).
        """
        import re
        from sqlalchemy import select
        from app.models.supplier import Supplier

        if supplier_id:
            supplier = (await self.db.execute(
                select(Supplier).where(
                    Supplier.id == supplier_id,
                    Supplier.tenant_id == tenant_id,
                    Supplier.is_active == True,
                )
            )).scalar_one_or_none()
            if not supplier:
                raise ValueError(f"Fornecedor {supplier_id} não encontrado")
            return supplier

        clean = re.sub(r"\s+", " ", (name or "")).strip()
        if not clean:
            return None

        wanted = self._norm_text(clean)
        digits = re.sub(r"\D", "", cnpj or "")
        rows = (await self.db.execute(
            select(Supplier).where(Supplier.tenant_id == tenant_id)
        )).scalars().all()
        for sup in rows:
            same_name = self._norm_text(sup.name) == wanted
            same_cnpj = bool(digits) and re.sub(r"\D", "", sup.cnpj or "") == digits
            if same_name or same_cnpj:
                if not sup.is_active:
                    sup.is_active = True  # reativa fornecedor arquivado
                return sup

        supplier = Supplier(
            name=clean,
            cnpj=(cnpj or None),
            phone=(contact or None),
            tenant_id=tenant_id,
        )
        self.db.add(supplier)
        await self.db.flush()
        return supplier

    async def _link_supplier_product(
        self,
        supplier_id: int,
        product_id: int,
        unit_cost,
        purchase_date,
        tenant_id: int,
    ) -> None:
        """Cria/atualiza o vínculo fornecedor x produto (último custo, nº de compras, data).
        Não faz commit."""
        from datetime import date as _date
        from sqlalchemy import select
        from app.models.supplier_product import SupplierProduct

        when = purchase_date or today_brazil()
        if isinstance(when, datetime):
            when = when.date()
        existing = (await self.db.execute(
            select(SupplierProduct).where(
                SupplierProduct.supplier_id == supplier_id,
                SupplierProduct.product_id == product_id,
                SupplierProduct.tenant_id == tenant_id,
            )
        )).scalar_one_or_none()
        if existing is None:
            self.db.add(SupplierProduct(
                supplier_id=supplier_id,
                product_id=product_id,
                last_unit_cost=unit_cost,
                purchase_count=1,
                last_purchase_date=when,
                tenant_id=tenant_id,
            ))
        else:
            existing.purchase_count += 1
            if not isinstance(existing.last_purchase_date, _date) or when >= existing.last_purchase_date:
                existing.last_unit_cost = unit_cost
                existing.last_purchase_date = when
            existing.is_active = True
        await self.db.flush()

    async def _apply_supplier_links(self, acc: dict, purchase_date, tenant_id: int) -> None:
        """Grava 1 vínculo por (fornecedor, produto) da entrada: conta UMA compra mesmo que o produto
        tenha várias variações, com custo médio ponderado pela quantidade."""
        for (supplier_id, product_id), (qty, total) in acc.items():
            avg = (total / qty) if qty else Decimal('0')
            await self._link_supplier_product(
                supplier_id, product_id, avg.quantize(Decimal('0.01')), purchase_date, tenant_id
            )

    @staticmethod
    def _variant_label(size, color, sku) -> str:
        parts = " / ".join(p for p in (size, color) if p) or "variação única"
        return f"{parts} (SKU {sku})" if sku else parts

    async def _refuse_item_without_variant(self, product_id: int, product_name: str, tenant_id: int) -> None:
        """Produto que JÁ TEVE variações mas ficou sem nenhuma ativa (cores e tamanhos excluídos) não recebe item sem variação:
        a peça entraria no estoque do produto, mas sem cor, tamanho nem código #086-x, e ficaria invisível na busca e na etiqueta
        (caso real: #086 Agasalho Com Dedinho, loja 2, 10/11/2026)."""
        from sqlalchemy import func, select as _select
        from app.models.product_variant import ProductVariant

        total = (await self.db.execute(
            _select(func.count(ProductVariant.id)).where(ProductVariant.product_id == product_id, ProductVariant.tenant_id == tenant_id)
        )).scalar() or 0
        if total > 0:
            raise InvalidEntryData(
                f"{product_name} ficou sem variação ativa (as cores e tamanhos dele foram excluídos). "
                "Crie a variação antes de dar entrada: use “Nova cor ou tamanho”."
            )

    async def _lock_catalog(self, tenant_id: int) -> None:
        await sku_service.lock_catalog(self.db, tenant_id)

    _bump_sku = staticmethod(sku_service.bump_sku)

    async def _resolve_free_skus(self, skus, tenant_id: int) -> list:
        return await sku_service.resolve_free_skus(self.db, skus, tenant_id)

    async def _ensure_skus_free(self, skus, tenant_id: int) -> None:
        """Recusa SKU já usado por outra variante ativa da loja (sem diferenciar maiúsculas)."""
        from sqlalchemy import select, func
        from app.models.product_variant import ProductVariant

        wanted = {str(s).strip().upper() for s in skus if s and str(s).strip()}
        if not wanted:
            return
        result = await self.db.execute(
            select(ProductVariant.sku).where(
                ProductVariant.tenant_id == tenant_id,
                ProductVariant.is_active == True,
                func.upper(ProductVariant.sku).in_(wanted),
            )
        )
        used = sorted({row[0] for row in result.all() if row[0]})
        if used:
            raise ValueError(f"SKU já existe em outro produto: {', '.join(used)}")

    async def _validate_variant_of_product(self, variant_id: int, product_id: int, tenant_id: int):
        """A variação do item tem que existir, estar ativa e pertencer ao produto do item."""
        from sqlalchemy import select as _select
        from app.models.product_variant import ProductVariant
        variant = (await self.db.execute(
            _select(ProductVariant).where(
                ProductVariant.id == variant_id,
                ProductVariant.tenant_id == tenant_id,
                ProductVariant.is_active == True,
            )
        )).scalar_one_or_none()
        if variant is None:
            raise ValueError(f"Variação {variant_id} não encontrada")
        if variant.product_id != product_id:
            raise ValueError(f"A variação {variant_id} não pertence ao produto {product_id}")
        return variant

    async def _check_entry_payment(self, *, account_id, outside, entry_type, entry_date, discount, base: Decimal,
                                   tenant_id: int, with_cash: bool = False) -> Dict[str, Any]:
        """De onde sai o dinheiro da compra, conferido ANTES de gravar a entrada (o repositório faz commit ao criar, então
        um erro depois deixaria a entrada gravada sem o pagamento). `base` = peças x custo; o desconto abate. Devolve os
        campos a gravar. Compra de antes de o app começar a contar não tira de conta (já está no saldo de partida)."""
        if outside or not account_id:
            return {"paid_account_id": None, "paid_outside": bool(outside), "paid_cash_amount": None}
        from app.services.finance_service import FinanceService
        kind = getattr(entry_type, "value", entry_type) or "local"
        if kind not in (EntryType.ONLINE.value, EntryType.LOCAL.value):
            raise ValueError("Só compra de mercadoria tira dinheiro de uma conta (estoque inicial, ajuste, devolução e "
                             "doação não).")
        goods = max(Decimal("0"), Decimal(str(base or 0)) - Decimal(str(discount or 0)))
        day = entry_date or today_brazil()
        effective, cash_part = await FinanceService(self.db).check_purchase_payment(
            tenant_id, account_id, day, goods, with_cash=bool(with_cash))
        return {"paid_account_id": effective, "paid_outside": False, "paid_cash_amount": cash_part}

    async def check_code_exists(self, entry_code: str, tenant_id: int) -> bool:
        """
        Verifica se um código de entrada já existe para o tenant.

        Args:
            entry_code: Código da entrada a verificar
            tenant_id: ID do tenant

        Returns:
            bool: True se código já existe, False caso contrário
        """
        existing = await self.entry_repo.get_by_code(self.db, entry_code, tenant_id=tenant_id)
        return existing is not None

    async def create_entry(
        self, 
        entry_data: StockEntryCreate,
        items: List[EntryItemCreate],
        user_id: int,
        *,
        tenant_id: int,
    ) -> StockEntry:
        """
        Cria uma nova entrada de estoque com seus itens em transação única.
        
        Args:
            entry_data: Dados da entrada
            items: Lista de itens da entrada
            user_id: ID do usuário que está criando
            tenant_id: ID do tenant
            
        Returns:
            StockEntry: Entrada criada com itens
            
        Raises:
            ValueError: Se entry_code já existe ou dados inválidos
        """
        try:
            # Gerar código único se necessário
            unique_code = await self._generate_unique_entry_code(entry_data.entry_code, tenant_id=tenant_id)
            entry_data.entry_code = unique_code
            
            # Fornecedor padrão da entrada (cadastro): achado pelo id ou pelo nome, ou criado
            # Compra com vários fornecedores: o app manda o texto reservado "Vários fornecedores" (sem id) e cada item leva o seu
            # fornecedor. Esse texto NUNCA vira cadastro de fornecedor.
            is_multi = (not entry_data.supplier_id) and (
                self._norm_text(entry_data.supplier_name) == self._norm_text(MULTI_SUPPLIER_LABEL))
            default_supplier = None if is_multi else await self._resolve_supplier(
                entry_data.supplier_id, entry_data.supplier_name,
                entry_data.supplier_cnpj, entry_data.supplier_contact, tenant_id,
            )
            if default_supplier is None and not is_multi:
                raise ValueError("Informe o fornecedor da entrada")

            # VALIDA TUDO ANTES de criar a entrada: o repositório faz commit ao criar, então um erro
            # depois disso deixaria uma entrada vazia gravada. Aqui nada é persistido ainda.
            prepared_items = []
            for item_data in items or []:
                item_dict = item_data.model_dump(exclude_unset=True)

                product = await self.product_repo.get(self.db, item_dict['product_id'], tenant_id=tenant_id)
                if not product:
                    raise ValueError(f"Product {item_dict['product_id']} não encontrado")

                # `is_catalog` é só "publicado no site" (decisão da lojista): receber estoque não mexe nele.

                # Custo obrigatório (zero só em doação): sem ele o lucro/FIFO fica incorreto
                self._require_cost(item_dict.get('unit_cost'), product.name, entry_data.entry_type)

                # Garantir que quantity_remaining = quantity_received
                if 'quantity_remaining' not in item_dict:
                    item_dict['quantity_remaining'] = item_dict['quantity_received']

                # Variação nova (cor/tamanho que ainda não existe) pedida junto com a entrada
                new_variant = item_dict.pop('new_variant', None)
                if new_variant and not item_dict.get('variant_id'):
                    from app.utils.variant_grid import normalize_color, normalize_size
                    variant, _created = await self._get_or_create_variant(
                        product, normalize_color(new_variant.get('color')) or None,
                        normalize_size(new_variant.get('size')) or None,
                        price=new_variant.get('price'), cost=item_dict.get('unit_cost'),
                        sku=new_variant.get('sku'), tenant_id=tenant_id,
                    )
                    item_dict['variant_id'] = variant.id

                # Se variant_id não veio no payload, auto-vincula quando o
                # produto tem exatamente 1 variante ativa (senão o estoque
                # fica órfão: invisível na soma por variante usada em
                # current_stock e nos alertas de estoque baixo).
                if item_dict.get('variant_id'):
                    await self._validate_variant_of_product(item_dict['variant_id'], item_dict['product_id'], tenant_id)
                if not item_dict.get('variant_id'):
                    from app.models.product_variant import ProductVariant
                    from sqlalchemy import select as _select
                    active_variants = (await self.db.execute(
                        _select(ProductVariant).where(
                            ProductVariant.product_id == item_dict['product_id'],
                            ProductVariant.tenant_id == tenant_id,
                            ProductVariant.is_active == True,
                        )
                    )).scalars().all()
                    if len(active_variants) == 1:
                        item_dict['variant_id'] = active_variants[0].id
                    elif not active_variants:
                        await self._refuse_item_without_variant(item_dict['product_id'], getattr(product, 'name', None) or f"Produto {item_dict['product_id']}", tenant_id)
                    elif len(active_variants) > 1:
                        # Sem a variação, o estoque ficaria órfão (conta no produto, mas em
                        # nenhuma variação). Exige que o item diga qual variação está entrando.
                        raise ValueError(
                            f"O produto {item_dict['product_id']} tem {len(active_variants)} variações: "
                            "informe a variação (variant_id) de cada item da entrada."
                        )

                if item_dict.get('list_unit_cost') is not None:
                    self._check_list_price(item_dict['list_unit_cost'], item_dict.get('unit_cost'))
                    if Decimal(str(item_dict['list_unit_cost'])) == Decimal(str(item_dict.get('unit_cost') or 0)):
                        item_dict['list_unit_cost'] = None  # tabela igual ao pago: sem desconto no item
                # Fornecedor do item: o informado (validado) ou o padrão da entrada
                if item_dict.get('supplier_id'):
                    item_supplier = await self._resolve_supplier(item_dict['supplier_id'], None, None, None, tenant_id)
                    item_dict['supplier_id'] = item_supplier.id
                elif default_supplier is not None:
                    item_dict['supplier_id'] = default_supplier.id
                else:
                    raise ValueError("Escolha o fornecedor de cada produto: esta compra tem vários fornecedores")

                prepared_items.append(item_dict)

            # Criar entrada (o fornecedor do cadastro é a fonte do nome exibido)
            entry_dict = entry_data.model_dump(exclude_unset=True)
            extra_costs = entry_dict.pop('extra_costs', None) or []
            entry_dict.pop('paid_with_cash', None)    # só vale para calcular a parte da gaveta; não é coluna da entrada
            entry_dict['supplier_id'] = default_supplier.id if default_supplier else None
            entry_dict['supplier_name'] = default_supplier.name if default_supplier else MULTI_SUPPLIER_LABEL
            entry_dict['total_cost'] = Decimal('0.00')  # Será calculado depois
            entry_dict.update(await self._check_entry_payment(
                account_id=entry_data.paid_account_id, outside=entry_data.paid_outside, entry_type=entry_data.entry_type,
                entry_date=entry_data.entry_date, discount=entry_data.discount_amount, tenant_id=tenant_id,
                with_cash=getattr(entry_data, 'paid_with_cash', False),
                base=sum((Decimal(str(i['quantity_received'])) * Decimal(str(i.get('unit_cost') or 0)) for i in prepared_items),
                         Decimal("0")),
            ))

            entry = await self.entry_repo.create(self.db, entry_dict, tenant_id=tenant_id)

            # Criar itens
            total_cost = Decimal('0.00')
            created_items = []
            supplier_acc: dict = {}

            for item_dict in prepared_items:
                item_dict['entry_id'] = entry.id

                # Extrair selling_price se fornecido (não é campo do EntryItem, é do Product)
                selling_price = item_dict.pop('selling_price', None)
                
                # EntryItem não tem tenant_id próprio, herda da StockEntry
                item_dict['tenant_id'] = tenant_id
                item = await self.item_repo.create(self.db, item_dict)
                created_items.append(item)

                # Acumula para o vinculo fornecedor x produto (gravado 1x por entrada, abaixo)
                _k = (item.supplier_id, item.product_id)
                _q, _t = supplier_acc.get(_k, (0, Decimal('0')))
                supplier_acc[_k] = (_q + item.quantity_received, _t + item.quantity_received * item.unit_cost)
                
                # Calcular custo total
                total_cost += item.quantity_received * item.unit_cost
                
                # Atualizar produto com selling_price e cost_price se fornecidos
                product = await self.product_repo.get(self.db, item.product_id, tenant_id=tenant_id)
                if product:
                    if selling_price is not None and selling_price > 0:
                        product.base_price = selling_price
                    # Commit será feito ao final
                
                # Atualizar estoque do produto
                await self._update_product_inventory(
                    item.product_id, 
                    item.quantity_received,
                    operation='add',
                    tenant_id=tenant_id,
                )
            
            # Vinculo fornecedor x produto (alimenta o card "Fornecedores" do produto)
            await self._apply_supplier_links(supplier_acc, entry.entry_date, tenant_id)

            # Atualizar total_cost da entrada
            entry.total_cost = total_cost
            await self.db.flush()
            await self._add_entry_costs(entry, extra_costs, tenant_id)
            await lot_cost_service.recompute_entries(self.db, [entry.id], tenant_id=tenant_id)
            await self.db.commit()
            await self.db.refresh(entry)
            
            # Recarregar com itens
            entry = await self.entry_repo.get_by_id(self.db, entry.id, include_items=True, tenant_id=tenant_id)

            # Rebuild incremental para cada produto inserido (garante inventário derivado do FIFO)
            inv_sync = InventoryService(self.db)
            product_ids = {it.product_id for it in created_items}
            for pid in product_ids:
                try:
                    delta = await inv_sync.rebuild_product_from_fifo(pid, tenant_id=tenant_id)
                    print(f"  [Inventory Sync ENTRY] Produto {pid}: fifo={delta['fifo_sum']} inv={delta['inventory_quantity']} created={delta['created']} updated={delta['updated']}")
                except Exception as sync_err:
                    print(f"  [Inventory Sync ENTRY] Falha sync produto {pid}: {sync_err}")
            
            return entry
            
        except Exception as e:
            await self.db.rollback()
            raise e
    
    async def _update_product_inventory(
        self,
        product_id: int,
        quantity: int,
        operation: str = 'add',
        *,
        tenant_id: int | None = None,
    ):
        """
        Atualiza o inventário de um produto.
        
        Args:
            product_id: ID do produto
            quantity: Quantidade a adicionar/remover
            operation: 'add' ou 'remove'
            tenant_id: ID do tenant
        """
        inventory = await self.inventory_repo.get_by_product(product_id, tenant_id=tenant_id)
        
        if not inventory:
            # Criar inventário se não existe
            inventory_data = {
                'product_id': product_id,
                'quantity': quantity if operation == 'add' else 0,
                'min_stock': 5,
                'is_active': True
            }
            await self.inventory_repo.create(self.db, inventory_data, tenant_id=tenant_id)
        else:
            # Atualizar quantidade
            if operation == 'add':
                inventory.quantity += quantity
            elif operation == 'remove':
                inventory.quantity = max(0, inventory.quantity - quantity)
            
            await self.db.commit()
    
    async def get_entry_details(
        self, 
        entry_id: int,
        *,
        tenant_id: int,
    ) -> Dict[str, Any]:
        """
        Obtém detalhes completos de uma entrada.
        
        Args:
            entry_id: ID da entrada
            tenant_id: ID do tenant
            
        Returns:
            Dict com detalhes da entrada
            
        Raises:
            ValueError: Se entrada não encontrada
        """
        entry = await self.entry_repo.get_by_id(self.db, entry_id, include_items=True, tenant_id=tenant_id)
        if not entry:
            raise ValueError(f"Entry {entry_id} não encontrada")
        from app.services.stock_flow_service import attach_flows
        await attach_flows(self.db, tenant_id, entry)   # vendido = venda real
        
        # Informações dos itens
        items = []
        for item in entry.entry_items:
            items.append({
                "id": item.id,
                "product_id": item.product_id,
                "product_name": item.product.name if item.product else None,
                "product_sku": item.product.sku if item.product else None,
                "product_price": float(item.product.price) if item.product else None,
                "quantity_received": item.quantity_received,
                "quantity_remaining": item.quantity_remaining,
                "quantity_sold": item.quantity_sold,
                "unit_cost": float(item.unit_cost),
                "total_cost": float(item.total_cost),
                "depletion_percentage": item.depletion_percentage,
                "is_depleted": item.is_depleted,
                "notes": item.notes,
            })
        
        return {
            "id": entry.id,
            "entry_code": entry.entry_code,
            "entry_date": entry.entry_date,
            "entry_type": entry.entry_type,
            "supplier_name": entry.supplier_name,
            "supplier_cnpj": entry.supplier_cnpj,
            "supplier_contact": entry.supplier_contact,
            "invoice_number": entry.invoice_number,
            "payment_method": entry.payment_method,
            "total_cost": float(entry.total_cost),
            "notes": entry.notes,
            "is_active": entry.is_active,
            "created_at": entry.created_at,
            "updated_at": entry.updated_at,
            "items": items,
            "total_items": len(items),
            "total_quantity": entry.total_quantity,
        }
    
    async def get_entry_analytics(
        self, 
        entry_id: int,
        *,
        tenant_id: int,
    ) -> Dict[str, Any]:
        """
        Obtém análises e métricas de uma entrada.
        
        Args:
            entry_id: ID da entrada
            tenant_id: ID do tenant
            
        Returns:
            Dict com análises da entrada
            
        Raises:
            ValueError: Se entrada não encontrada
        """
        entry = await self.entry_repo.get_by_id(self.db, entry_id, include_items=True, tenant_id=tenant_id)
        if not entry:
            raise ValueError(f"Entry {entry_id} não encontrada")
        from app.services.stock_flow_service import attach_flows
        flows = await attach_flows(self.db, tenant_id, entry)   # vendido = venda real

        # Calcular métricas
        total_received = 0
        total_remaining = 0
        total_sold = 0
        total_cost = Decimal('0.00')
        items_depleted = 0
        
        for item in entry.entry_items:
            if not item.is_active:
                continue
                
            total_received += item.quantity_received
            total_remaining += item.quantity_remaining
            total_sold += item.quantity_sold
            total_cost += item.total_cost
            
            if item.is_depleted:
                items_depleted += 1
        
        # Calcular sell-through rate
        sell_through_rate = 0.0
        if total_received > 0:
            sell_through_rate = (total_sold / total_received) * 100
        
        # Custos do lote: mercadoria + rateio (despesas do lote), já gravados por item
        extra_total = sum(
            (Decimal(str(i.quantity_received)) * Decimal(str(i.extra_unit_cost or 0))
             for i in entry.entry_items if i.is_active),
            Decimal('0.00'),
        )
        own_costs = await lot_cost_service.entry_own_costs(self.db, entry.id)
        discount = await self._applied_discount(entry, tenant_id)

        total_investment = total_cost + extra_total

        # Vendas reais deste lote (receita, custo posto e unidades, já líquidos de devolução)
        sold = await self._lot_sales_stats(entry, tenant_id=tenant_id)
        real_revenue = sold["revenue"]
        cost_of_sold = sold["cost"]
        # para onde foi o resto das peças, para a conta fechar na tela:
        # recebidas = vendidas + em estoque + com a cliente + brinde + saíram sem venda
        with_customer = sum(f["with_customer"] for f in flows.values())
        gifted = sum(f["gifted"] for f in flows.values())
        without_sale = max(total_received - sold["units"] - total_remaining - with_customer - gifted, 0)
        gross_profit = real_revenue - cost_of_sold
        margin_pct = float(gross_profit / real_revenue * 100) if real_revenue > 0 else 0.0
        roi = float(gross_profit / cost_of_sold * 100) if cost_of_sold > 0 else 0.0

        # Estoque que sobrou, a custo posto, e quanto falta vender para cobrir tudo que foi investido
        stock_value_remaining = sum(
            (Decimal(str(i.quantity_remaining)) * i.landed_unit_cost for i in entry.entry_items if i.is_active),
            Decimal('0.00'),
        )
        potential_remaining_revenue = Decimal('0.00')
        for i in entry.entry_items:
            can_sell = i.quantity_remaining + flows[i.id]["with_customer"] if i.is_active else 0   # condicional ainda pode vender
            if can_sell > 0:
                # preço de venda atual da variante (ou do produto); estimativa do que ainda falta vender
                price = (i.variant.price if i.variant and i.variant.price else None) or (
                    i.product.base_price if i.product else Decimal('0'))
                potential_remaining_revenue += Decimal(str(can_sell)) * Decimal(str(price or 0))
        recovered_pct = float(real_revenue / total_investment * 100) if total_investment > 0 else 0.0

        # O que a entrada inteira rende: o que já vendeu de verdade mais o que ainda dá para vender pelos preços de hoje. Peça que
        # saiu sem venda (devolvida ao fornecedor, perda, brinde) não entra. Uma conta só: a tela mostrava dois lucros diferentes
        potential_revenue_total = real_revenue + potential_remaining_revenue
        items_view = []
        # Conta de cada peça (frete, desconto): calculada sem gravar, igual ao rateio que grava o custo
        _calc = await lot_cost_service.recompute_entries(self.db, [entry.id], tenant_id=tenant_id, dry_run=True)
        breakdown = (_calc.get(entry.id) or {}).get("items", {})
        for i in entry.entry_items:
            if not i.is_active:
                continue
            price = Decimal(str((i.variant.price if i.variant and i.variant.price else None) or
                                (i.product.base_price if i.product else 0) or 0))
            landed = i.landed_unit_cost
            profit_unit = price - landed
            items_view.append({
                "item_id": i.id,
                "quantity_received": i.quantity_received,
                "merchandise_unit_cost": float(i.unit_cost),
                "extra_unit_cost": float(i.extra_unit_cost or 0),
                "freight_unit_cost": float(breakdown.get(i.id, (Decimal('0'), Decimal('0')))[0]),     # frete por peça
                "discount_unit_cost": float(breakdown.get(i.id, (Decimal('0'), Decimal('0')))[1]),    # desconto por peça
                "list_unit_cost": float(i.list_unit_cost) if i.list_unit_cost is not None else None,    # preço de tabela (opcional)
                "item_discount_unit": float(max(Decimal(str(i.list_unit_cost)) - i.unit_cost, Decimal('0'))) if i.list_unit_cost is not None else 0.0,
                "landed_unit_cost": float(landed),
                "sell_price": float(price),
                "profit_per_unit": float(profit_unit),
                "markup_pct": float(profit_unit / landed * 100) if landed > 0 else 0.0,   # lucro / custo
                "margin_pct": float(profit_unit / price * 100) if price > 0 else 0.0,     # lucro / venda
            })
        potential_profit_total = potential_revenue_total - total_investment
        markup_pct_total = float(potential_profit_total / total_investment * 100) if total_investment > 0 else 0.0
        potential_margin_pct = float(potential_profit_total / potential_revenue_total * 100) if potential_revenue_total > 0 else 0.0

        return {
            "entry_id": entry.id,
            "entry_code": entry.entry_code,
            "entry_type": entry.entry_type,
            "entry_date": entry.entry_date,
            "supplier_name": entry.supplier_name,

            "total_items": len(entry.entry_items),
            "items_depleted": items_depleted,
            "total_quantity_received": total_received,
            "total_quantity_remaining": total_remaining,
            "total_quantity_sold": sold["units"],
            "total_quantity_with_customer": with_customer,
            "total_quantity_gifted": gifted,
            "total_quantity_without_sale": without_sale,

            # Custos
            "total_cost": float(total_cost),                  # mercadoria
            "own_costs": float(own_costs),                    # despesas ligadas a este lote
            "discount_amount": float(discount),               # desconto do fornecedor (já abatido do custo)
            "extra_costs_total": float(extra_total),          # despesas do lote
            "total_investment": float(total_investment),      # mercadoria + custos do lote

            # Resultado (vendas reais, líquidas de devolução)
            "real_revenue": float(real_revenue),
            "cost_of_sold": float(cost_of_sold),              # a custo posto (mercadoria + rateio)
            "gross_profit": float(gross_profit),
            "margin_pct": round(margin_pct, 2),               # lucro / receita
            "roi": round(roi, 2),                             # lucro / custo do vendido
            "recovered_pct": round(recovered_pct, 2),         # quanto do investido já voltou em receita
            "potential_revenue_total": float(potential_revenue_total),      # vendido + o que falta, pelos preços de hoje
            "potential_profit_total": float(potential_profit_total),
            "markup_pct_total": round(markup_pct_total, 2),                  # lucro / custo
            "potential_margin_pct": round(potential_margin_pct, 2),          # lucro / venda
            "items": items_view,
            "stock_value_remaining": float(stock_value_remaining),
            "potential_remaining_revenue": float(potential_remaining_revenue),
            "projected_profit_if_all_sold": float(potential_profit_total),  # estimativa, pelos preços atuais

            "sell_through_rate": round(sell_through_rate, 2),
            "depletion_rate": round(
                (items_depleted / len(entry.entry_items) * 100) if entry.entry_items else 0, 2
            ),
        }

    async def _add_entry_costs(self, entry: StockEntry, extra_costs, tenant_id: int) -> None:
        """
        Cria as despesas informadas junto com a entrada (antes do rateio, na mesma transação).
        Cada custo vira despesa da entrada.
        """
        from app.models.expense import Expense

        for c in extra_costs or []:
            amount = Decimal(str(c["amount"]))
            description = str(c["description"]).strip()
            if amount <= 0 or not description:
                raise ValueError("Custo extra inválido: informe o que foi e um valor maior que zero")
            self.db.add(Expense(
                amount=amount,
                description=description[:200],
                expense_date=entry.entry_date,
                tenant_id=tenant_id,
                stock_entry_id=entry.id,
                account_id=c.get("account_id"),
            ))
        await self.db.flush()

    @staticmethod
    def _check_list_price(list_unit_cost, unit_cost) -> None:
        """Preço de tabela, quando informado, não pode ser menor que o pago (senão o 'desconto' seria negativo)."""
        if list_unit_cost is None:
            return
        if Decimal(str(list_unit_cost)) < Decimal(str(unit_cost or 0)):
            raise InvalidEntryData("O preço de tabela não pode ser menor que o preço pago")

    async def _applied_discount(self, entry, tenant_id: int) -> Decimal:
        """Desconto que REALMENTE entrou no custo das peças (já limitado ao custo delas), para cartões e relatórios
        mostrarem o mesmo número que o estoque usa."""
        out = (await lot_cost_service.recompute_entries(self.db, [entry.id], tenant_id=tenant_id, dry_run=True)).get(entry.id, {})
        return Decimal(str(out.get("discount", 0)))

    async def get_entry_costs(self, entry_id: int, *, tenant_id: int) -> Dict[str, Any]:
        """Detalhamento dos custos do lote (o que explica a diferença entre custo da mercadoria e custo posto)."""
        from sqlalchemy import select
        from app.models.expense import Expense

        entry = await self.entry_repo.get_by_id(self.db, entry_id, include_items=True, tenant_id=tenant_id)
        if not entry:
            raise ValueError(f"Entry {entry_id} não encontrada")

        merchandise = sum(
            (i.total_cost for i in entry.entry_items if i.is_active), Decimal('0.00')
        )
        extra_total = sum(
            (Decimal(str(i.quantity_received)) * Decimal(str(i.extra_unit_cost or 0))
             for i in entry.entry_items if i.is_active),
            Decimal('0.00'),
        )
        rows = (await self.db.execute(
            select(Expense).where(
                Expense.stock_entry_id == entry.id, Expense.is_active == True, Expense.tenant_id == tenant_id  # noqa: E712
            ).order_by(Expense.expense_date, Expense.id)
        )).scalars().all()
        own = sum((e.amount for e in rows), Decimal('0.00'))

        total_discount = await self._applied_discount(entry, tenant_id)

        # Fornecedores da entrada (mercadoria e desconto de cada um) para o app mostrar um desconto por fornecedor
        from app.models.supplier import Supplier
        _applied = (await lot_cost_service.recompute_entries(self.db, [entry.id], tenant_id=tenant_id, dry_run=True)).get(entry.id, {})
        sup_disc = _applied.get("supplier_applied", {})
        merch_by_sup: Dict[Any, Decimal] = {}
        for i in entry.entry_items:
            if i.is_active:
                sid = i.supplier_id or entry.supplier_id
                merch_by_sup[sid] = merch_by_sup.get(sid, Decimal('0')) + i.total_cost
        ids = [s for s in merch_by_sup if s]
        names = {}
        if ids:
            names = {s.id: s.name for s in (await self.db.execute(select(Supplier).where(Supplier.id.in_(ids)))).scalars().all()}
        suppliers_info = [
            {"supplier_id": sid, "name": names.get(sid) or entry.supplier_name, "merchandise": float(m),
             "discount": float(sup_disc.get(sid, 0))}
            for sid, m in merch_by_sup.items()
        ]
        return {
            "entry_id": entry.id,
            "entry_code": entry.entry_code,
            "merchandise_cost": float(merchandise),
            "lot_expenses": [
                {"id": e.id, "description": e.description, "amount": float(e.amount), "date": e.expense_date}
                for e in rows
            ],
            "lot_expenses_total": float(own),
            "discount_amount": float(total_discount),          # geral + por fornecedor
            "general_discount": float(entry.discount_amount or 0),
            # desconto negociado no preço de cada peça: já está no custo pago, só é mostrado (não é abatido de novo)
            "item_discounts_total": float(sum(
                (Decimal(str(i.quantity_received)) * max(Decimal(str(i.list_unit_cost)) - i.unit_cost, Decimal('0'))
                 for i in entry.entry_items if i.is_active and i.list_unit_cost is not None),
                Decimal('0'),
            )),
            "suppliers": suppliers_info,
            "extra_costs_total": float(extra_total),
            "total_investment": float(merchandise + extra_total),
            "cost_increase_pct": float(extra_total / merchandise * 100) if merchandise > 0 else 0.0,
        }

    async def get_profit_ranking(self, *, skip: int, limit: int, tenant_id: int) -> List[Dict[str, Any]]:
        """Lotes com investimento, receita, lucro e margem, do mais novo para o mais antigo (data da entrada, depois id)."""
        entries = await self.entry_repo.get_multi(
            self.db, skip=skip, limit=limit, tenant_id=tenant_id
        ) if hasattr(self.entry_repo, "get_multi") else []
        rows = []
        for e in entries:
            a = await self.get_entry_analytics(e.id, tenant_id=tenant_id)
            rows.append({
                k: a[k] for k in (
                    "entry_id", "entry_code", "entry_type", "entry_date", "supplier_name",
                    "total_investment", "extra_costs_total", "real_revenue", "cost_of_sold",
                    "gross_profit", "margin_pct", "roi", "recovered_pct", "sell_through_rate",
                    "projected_profit_if_all_sold",
                    "total_quantity_received", "total_quantity_sold", "total_quantity_remaining",
                    "total_quantity_with_customer", "total_quantity_gifted", "total_quantity_without_sale",
                )
            })
        # sem reordenar: `entries` já vem do mais novo para o mais antigo (StockEntryRepository.get_multi). Ordenar por lucro
        # trocava a ordem da lista e deixava lote de novembro na frente de lote de dezembro (visto em 21/12/2026).
        return rows

    async def _lot_sales_stats(self, entry: StockEntry, *, tenant_id: int) -> Dict[str, Any]:
        """
        Receita, custo (posto) e unidades vendidas A PARTIR DESTE LOTE, líquidas de devolução.
        Lê as fontes FIFO gravadas em cada item de venda (sale_sources) e nas devoluções (return_sources).
        Receita do item = subtotal - desconto do item, proporcional às unidades que saíram deste lote.
        """
        from sqlalchemy import select, or_
        from app.models.sale import Sale, SaleItem, SaleStatus
        from app.models.sale_return import ReturnItem

        variant_ids = {i.variant_id for i in entry.entry_items if i.is_active and i.variant_id}
        product_ids = {i.product_id for i in entry.entry_items if i.is_active and i.product_id}
        zero = Decimal('0.00')
        out = {"units": 0, "revenue": zero, "cost": zero}
        if not variant_ids and not product_ids:
            return out

        conds = []
        if variant_ids:
            conds.append(SaleItem.variant_id.in_(variant_ids))
        if product_ids:
            conds.append(SaleItem.product_id.in_(product_ids))
        stmt = (
            select(SaleItem, Sale.subtotal, Sale.total_amount)
            .join(Sale, Sale.id == SaleItem.sale_id)
            .where(
                Sale.tenant_id == tenant_id,
                Sale.is_active == True,  # noqa: E712
                Sale.status.in_([SaleStatus.COMPLETED, SaleStatus.PARTIALLY_REFUNDED, SaleStatus.REFUNDED]),
                or_(*conds),
            )
        )
        sale_items = (await self.db.execute(stmt)).all()
        by_id = {}
        for si, sale_subtotal, sale_total in sale_items:
            raw = si.sale_sources
            sources = raw.get("sources", []) if isinstance(raw, dict) else (raw or [])
            taken = [t for t in sources if t.get("entry_id") == entry.id]
            if not taken or not si.quantity:
                continue
            qty = sum(int(t["quantity_taken"]) for t in taken)
            net_item = Decimal(str(si.subtotal or 0))   # subtotal JÁ é líquido do desconto do item (qtd x preço - desconto)
            # desconto dado na VENDA inteira (não no item): rateia pelo peso do item, igual ao money_ledger (receita = parte do total pago)
            if si.sale_discount_share is not None:   # parte do desconto geral gravada na venda (mesmo lucro em todas)
                net_item = net_item - Decimal(str(si.sale_discount_share))
            elif sale_subtotal and Decimal(str(sale_subtotal)) > 0 and sale_total is not None:
                net_item = net_item * Decimal(str(sale_total)) / Decimal(str(sale_subtotal))
            out["units"] += qty
            out["revenue"] += net_item * Decimal(qty) / Decimal(si.quantity)
            out["cost"] += sum(Decimal(str(t["quantity_taken"])) * Decimal(str(t["unit_cost"])) for t in taken)
            by_id[si.id] = si

        if by_id:
            rets = (await self.db.execute(
                select(ReturnItem).where(ReturnItem.sale_item_id.in_(list(by_id)), ReturnItem.is_active == True)  # noqa: E712
            )).scalars().all()
            by_item: Dict[int, list] = {}
            for r in rets:
                if r.quantity_returned:
                    by_item.setdefault(r.sale_item_id, []).append(r)
            for sid, item_rets in by_item.items():
                si = by_id[sid]
                raw = si.sale_sources
                sources = raw.get("sources", []) if isinstance(raw, dict) else (raw or [])
                total_q = sum(int(r.quantity_returned) for r in item_rets)
                total_refund = sum((Decimal(str(r.refund_amount or 0)) for r in item_rets), Decimal('0.00'))
                mine = [t for t in sources if t.get("entry_id") == entry.id]
                # Fonte da verdade: cada fonte FIFO guarda quanto voltou (quantity_returned) e quanto foi com defeito
                # (quantity_defective), gravados pela devolução (return_service). Assim a devolução fica no lote que
                # recebeu a peça de volta, igual ao rastreio (stock_flow_service).
                from app.services.stock_flow_service import has_source_marks, legacy_returns_by_source
                if has_source_marks(sources):
                    qty_back = sum(int(t.get("quantity_returned", 0)) for t in mine)
                    qty_defect = sum(int(t.get("quantity_defective", 0)) for t in mine)
                    back_cost = sum((Decimal(str(t.get("quantity_returned", 0))) * Decimal(str(t["unit_cost"])) for t in mine), Decimal('0.00'))
                else:
                    # venda antiga, sem marca nas fontes: mesma distribuição do return_service antigo (última fonte
                    # primeiro), respeitando ReturnItem.restock (false = defeito: não volta, custo fica)
                    dist = legacy_returns_by_source(sources, item_rets)
                    qty_back = qty_defect = 0
                    back_cost = Decimal('0.00')
                    for src, d in zip(sources, dist):
                        if src.get("entry_id") != entry.id:
                            continue
                        qty_back += d["returned"]
                        qty_defect += d["defective"]
                        back_cost += Decimal(d["returned"]) * Decimal(str(src["unit_cost"]))
                if qty_back or qty_defect:
                    out["units"] -= qty_back          # defeito conta como vendida: a peça não voltou
                    out["revenue"] -= total_refund * Decimal(qty_back + qty_defect) / Decimal(total_q)
                    out["cost"] -= back_cost          # custo da peça com defeito fica (prejuízo)
        return out

    async def _set_supplier_discounts(self, entry_id: int, items: list, tenant_id: int) -> None:
        """Define o desconto de cada fornecedor da entrada (valor 0 remove). Só aceita fornecedor que tem item na entrada."""
        entry = await self.entry_repo.get_by_id(self.db, entry_id, include_items=True, tenant_id=tenant_id)
        valid = {i.supplier_id or entry.supplier_id for i in entry.entry_items if i.is_active}
        merch = {}
        for i in entry.entry_items:
            if i.is_active:
                sid = i.supplier_id or entry.supplier_id
                merch[sid] = merch.get(sid, Decimal('0')) + i.total_cost
        existing = {r.supplier_id: r for r in (await self.db.execute(
            select(EntrySupplierDiscount).where(EntrySupplierDiscount.entry_id == entry_id))).scalars().all()}
        for it in items:
            sid, amount = it['supplier_id'], Decimal(str(it['amount']))
            if sid not in valid:
                raise InvalidEntryData("Este fornecedor não tem itens nesta entrada")
            total_merch = sum(merch.values(), Decimal('0'))
            general_share = (Decimal(str(entry.discount_amount or 0)) * merch.get(sid, Decimal('0')) / total_merch) if total_merch else Decimal('0')
            available = merch.get(sid, Decimal('0')) - min(general_share, merch.get(sid, Decimal('0')))
            if amount > available:
                raise InvalidEntryData(
                    f"O desconto desse fornecedor passa do custo das peças dele (R$ {available:.2f} disponíveis depois do desconto geral)"
                )
            row = existing.get(sid)
            if row:
                row.amount = amount
                row.is_active = amount > 0
            elif amount > 0:
                self.db.add(EntrySupplierDiscount(entry_id=entry_id, supplier_id=sid, amount=amount,
                                                   tenant_id=tenant_id, is_active=True))
        await self.db.flush()

    async def update_entry(
        self, 
        entry_id: int,
        entry_data: StockEntryUpdate,
        *,
        tenant_id: int,
        user=None,
    ) -> StockEntry:
        """
        Atualiza uma entrada.

        Args:
            entry_id: ID da entrada
            entry_data: Dados para atualização
            tenant_id: ID do tenant
            user: quem está mudando (vai para o registro quando a conta de pagamento muda)
            
        Returns:
            StockEntry: Entrada atualizada
            
        Raises:
            ValueError: Se entrada não encontrada ou entry_code duplicado
        """
        entry = await self.entry_repo.get_by_id(self.db, entry_id, tenant_id=tenant_id)
        if not entry:
            raise ValueError(f"Entry {entry_id} não encontrada")
        
        # Verificar entry_code único se está sendo alterado
        if entry_data.entry_code and entry_data.entry_code != entry.entry_code:
            existing = await self.entry_repo.get_by_code(self.db, entry_data.entry_code, tenant_id=tenant_id)
            if existing:
                raise ValueError(f"Entry code {entry_data.entry_code} já existe")
        
        # Atualizar
        entry_dict = entry_data.model_dump(exclude_unset=True)
        supplier_discounts = entry_dict.pop('supplier_discounts', None)
        # De onde saiu o dinheiro: passa pelo Financeiro (confere conta, mês fechado e gaveta negativa) e desfaz com null
        if 'paid_account_id' in entry_dict or 'paid_outside' in entry_dict or 'paid_with_cash' in entry_dict:
            from app.services.finance_service import FinanceService
            account_id = entry_dict.pop('paid_account_id', entry.paid_account_id)
            outside = bool(entry_dict.pop('paid_outside', entry.paid_outside))
            with_cash = entry_dict.pop('paid_with_cash', None)
            if with_cash is None:
                with_cash = bool(entry.paid_cash_amount)      # sem dizer, mantém como estava
            if ((account_id or None) != entry.paid_account_id or outside != bool(entry.paid_outside)
                    or bool(with_cash) != bool(entry.paid_cash_amount)):
                await FinanceService(self.db).set_purchase_account(
                    tenant_id, user, [entry_id], account_id, outside, with_cash=bool(with_cash))
        updated = await self.entry_repo.update(self.db, entry_id, entry_dict, tenant_id=tenant_id)
        if supplier_discounts is not None:
            await self._set_supplier_discounts(entry_id, supplier_discounts, tenant_id)

        await lot_cost_service.recompute_entries(self.db, [entry_id], tenant_id=tenant_id)
        await self.db.commit()
        
        return updated
    
    async def delete_entry(
        self,
        entry_id: int,
        *,
        tenant_id: int,
    ) -> dict:
        """
        Soft delete de uma entrada.

        ATENÇÃO:
        - Remove as quantidades do inventário
        - Exclui produtos órfãos (produtos que só existem nesta entrada)
        - NÃO permite exclusão de entradas que já tiveram vendas (rastreabilidade)

        Args:
            entry_id: ID da entrada
            tenant_id: ID do tenant

        Returns:
            dict: Informações sobre a exclusão (produtos excluídos, estoque removido)

        Raises:
            ValueError: Se a entrada não existe ou já teve vendas
        """
        from sqlalchemy import select, func
        from app.models.entry_item import EntryItem
        from app.models.product import Product

        entry = await self.entry_repo.get_by_id(self.db, entry_id, include_items=True, tenant_id=tenant_id)
        if not entry:
            raise ValueError(f"Entry {entry_id} não encontrada")
        from app.services.stock_lock import lock_entry_items
        await lock_entry_items(self.db, [i for i in entry.entry_items if i.is_active])  # venda simultânea não some

        # VALIDAÇÃO CRÍTICA: Verificar se algum item teve vendas
        # Se quantity_sold > 0, a entrada é parte do histórico de vendas e não pode ser excluída
        items_with_sales = [
            item for item in entry.entry_items
            if item.is_active and item.quantity_sold > 0
        ]

        if items_with_sales:
            # Calcular total vendido para mensagem informativa
            total_sold = sum(item.quantity_sold for item in items_with_sales)
            products_sold = len(items_with_sales)

            raise ValueError(
                f"Não é possível excluir entrada com produtos já vendidos. "
                f"Esta entrada faz parte do histórico de vendas "
                f"({products_sold} produto(s) com {total_sold} unidade(s) vendida(s)). "
                f"A rastreabilidade e auditoria exigem que entradas com vendas sejam mantidas no sistema."
            )

        try:
            from app.models.product_variant import ProductVariant
            from app.models.inventory import Inventory

            orphan_products = []
            total_stock_removed = 0

            # Coletar product_ids afetados — suporta tanto product_id (legado)
            # quanto variant_id (novo sistema)
            affected_product_ids: set[int] = set()

            for item in entry.entry_items:
                if item.is_active:
                    total_stock_removed += item.quantity_remaining
                    # Resolver product_id via produto direto ou via variante
                    pid = item.product_id
                    if not pid and item.variant:
                        pid = item.variant.product_id
                    if pid:
                        affected_product_ids.add(pid)

            # Para cada produto afetado, verificar se é órfão
            # (sem outras entry_items ativas em outras entradas)
            products_to_delete: set[int] = set()

            for product_id in affected_product_ids:
                # Verificar via product_id (legado)
                count_via_product = (await self.db.execute(
                    select(func.count(EntryItem.id)).where(
                        EntryItem.product_id == product_id,
                        EntryItem.entry_id != entry_id,
                        EntryItem.is_active == True,
                        EntryItem.tenant_id == tenant_id,
                    )
                )).scalar() or 0

                # Verificar via variant_id (novo sistema)
                count_via_variant = (await self.db.execute(
                    select(func.count(EntryItem.id))
                    .join(ProductVariant, EntryItem.variant_id == ProductVariant.id)
                    .where(
                        ProductVariant.product_id == product_id,
                        EntryItem.entry_id != entry_id,
                        EntryItem.is_active == True,
                        EntryItem.tenant_id == tenant_id,
                    )
                )).scalar() or 0

                if count_via_product == 0 and count_via_variant == 0:
                    products_to_delete.add(product_id)

            # Liberar entry_code para reutilização e suprimir vínculo com tenant.
            # O commit interno do entry_repo.delete persiste essas mudanças junto.
            original_entry_code = entry.entry_code
            entry.entry_code = f"{entry.entry_code}_del_{entry_id}"
            entry.tenant_id = None

            # Soft delete da entrada (cascata para itens via is_active=False)
            success = await self.entry_repo.delete(self.db, entry_id, tenant_id=tenant_id)

            # Flush para que o soft delete seja visível antes do rebuild
            await self.db.flush()

            # Suprimir tenant_id dos entry_items (vínculo com tenant)
            from sqlalchemy import update as sa_update
            await self.db.execute(
                sa_update(EntryItem)
                .where(EntryItem.entry_id == entry_id)
                .values(tenant_id=None)
            )

            # Produto órfão (sem nenhuma outra entrada): desativar + limpar SKU completamente.
            # (Antes dependia de `is_catalog`; esse campo agora é só "publicado no site".)
            for product_id in products_to_delete:
                product_result = await self.db.execute(
                    select(Product).where(
                        Product.id == product_id,
                        Product.tenant_id == tenant_id,
                    )
                )
                product = product_result.scalar_one_or_none()
                if not product:
                    continue

                # Buscar todas as variantes (ativas e inativas)
                variants_result = await self.db.execute(
                    select(ProductVariant).where(
                        ProductVariant.product_id == product_id,
                    )
                )
                product_variants = variants_result.scalars().all()

                # Zerar inventário e suprimir vínculo com tenant.
                # Busca por product_id (legado) E por variant_id (novo sistema).
                inv_via_product = (await self.db.execute(
                    select(Inventory).where(
                        Inventory.product_id == product_id,
                        Inventory.tenant_id == tenant_id,
                    )
                )).scalars().all()

                inv_via_variant = (await self.db.execute(
                    select(Inventory)
                    .join(ProductVariant, Inventory.variant_id == ProductVariant.id)
                    .where(
                        ProductVariant.product_id == product_id,
                        Inventory.tenant_id == tenant_id,
                    )
                )).scalars().all()

                for inv in list(inv_via_product) + list(inv_via_variant):
                    inv.quantity = 0
                    inv.tenant_id = None

                # Produto sem outra entrada: desativar completamente (a publicação no site não decide isso).
                # SKU renomeado com sufixo _del_{id} para liberar o valor original sem violar NOT NULL.
                product.is_active = False
                product.tenant_id = None
                for variant in product_variants:
                    variant.is_active = False
                    if variant.sku and not variant.sku.endswith(f'_del_{variant.id}'):
                        variant.sku = f'{variant.sku}_del_{variant.id}'
                    variant.tenant_id = None
                orphan_products.append({
                    'id': product.id,
                    'name': product.name,
                    'action': 'deactivated',
                })

            # Rebuild FIFO para produtos não-órfãos (têm outras entradas ativas)
            non_orphan_ids = affected_product_ids - products_to_delete
            inv_sync = InventoryService(self.db)
            for pid in non_orphan_ids:
                try:
                    delta = await inv_sync.rebuild_product_from_fifo(pid, tenant_id=tenant_id)
                    print(
                        f"  [Inventory Sync DELETE_ENTRY] Produto {pid}: "
                        f"fifo={delta['fifo_sum']} inv={delta['inventory_quantity']} "
                        f"updated={delta['updated']}"
                    )
                except Exception as sync_err:
                    print(f"  [Inventory Sync DELETE_ENTRY] Falha sync produto {pid}: {sync_err}")

            await self.db.commit()

            return {
                'success': success,
                'orphan_products_deleted': len(orphan_products),
                'orphan_products': orphan_products,
                'total_stock_removed': total_stock_removed,
                'entry_code': original_entry_code,
            }

        except Exception as e:
            await self.db.rollback()
            raise e
    
    async def get_entries_filtered(
        self,
        entry_type: Optional[EntryType] = None,
        start_date: Optional[Any] = None,
        end_date: Optional[Any] = None,
        skip: int = 0,
        limit: int = 100,
        *,
        tenant_id: int | None = None,
    ) -> List[StockEntry]:
        """
        Lista entradas com filtros.
        
        Args:
            entry_type: Filtrar por tipo
            start_date: Data inicial
            end_date: Data final
            skip: Registros para pular
            limit: Limite de registros
            tenant_id: ID do tenant
            
        Returns:
            Lista de entradas filtradas
        """
        return await self.entry_repo.get_filtered(
            self.db,
            entry_type=entry_type,
            start_date=start_date,
            end_date=end_date,
            skip=skip,
            limit=limit,
            tenant_id=tenant_id,
        )
    
    async def get_slow_moving_products(
        self,
        threshold: float = 30.0,
        skip: int = 0,
        limit: int = 50,
        *,
        tenant_id: int | None = None,
    ) -> List[Dict[str, Any]]:
        """
        Retorna produtos com venda lenta.
        
        Args:
            threshold: Limite de depleção (%) para considerar lento
            skip: Registros para pular
            limit: Limite de registros
            tenant_id: ID do tenant
            
        Returns:
            Lista de entry_items com venda lenta
        """
        items = await self.item_repo.get_slow_moving(
            self.db,
            threshold=threshold,
            skip=skip,
            limit=limit,
            tenant_id=tenant_id,
        )
        
        from app.services.stock_flow_service import item_flows
        _flows = await item_flows(self.db, tenant_id, items) if items else {}
        result = []
        for item in items:
            entry = await self.entry_repo.get_by_id(self.db, item.entry_id, tenant_id=tenant_id)  # ← Campo correto
            product = await self.product_repo.get(self.db, item.product_id, tenant_id=tenant_id)
            
            if entry and product:
                _sold = _flows[item.id]["sold"] + _flows[item.id]["with_customer"]   # venda real, sem baixa nem exclusão
                depletion_rate = (_sold / item.quantity_received * 100) if item.quantity_received > 0 else 0
                
                days_in_stock = (today_brazil() - entry.entry_date).days
                
                result.append({
                    "entry_item_id": item.id,
                    "entry_code": entry.entry_code,
                    "product_id": product.id,
                    "product_name": product.name,
                    "product_sku": product.sku,
                    "quantity_received": item.quantity_received,
                    "quantity_remaining": item.quantity_remaining,
                    "quantity_sold": _sold,
                    "depletion_rate": round(depletion_rate, 2),
                    "days_in_stock": days_in_stock,
                    "unit_cost": float(item.unit_cost)
                })
        
        return result
    
    async def get_best_performing_entries(
        self,
        skip: int = 0,
        limit: int = 20,
        *,
        tenant_id: int | None = None,
    ) -> List[Dict[str, Any]]:
        """
        Retorna entradas com melhor performance.

        Args:
            skip: Registros para pular
            limit: Limite de registros
            tenant_id: ID do tenant

        Returns:
            Lista de entradas ordenadas por performance
        """
        entries = await self.entry_repo.get_multi(self.db, skip=skip, limit=limit * 3, tenant_id=tenant_id)  # Buscar mais para filtrar

        performance_list = []

        for entry in entries:
            # Buscar itens da entrada
            items = await self.item_repo.get_by_entry(self.db, entry.id, tenant_id)

            if not items:
                continue

            from app.services.stock_flow_service import item_flows
            _fl = await item_flows(self.db, tenant_id, [i for i in items if i.is_active])
            total_received = sum(item.quantity_received for item in items)
            total_sold = sum(_fl[i.id]["sold"] + _fl[i.id]["with_customer"] for i in items if i.is_active)

            sell_through_rate = (total_sold / total_received * 100) if total_received > 0 else 0

            # Calcular ROI simplificado (sell_through como proxy de performance)
            # ROI real requer dados de venda que não temos aqui
            roi = sell_through_rate - 100  # Se vendeu 100%, ROI = 0; se vendeu 150%, ROI = 50

            performance_list.append({
                "entry_id": entry.id,
                "entry_code": entry.entry_code,
                "entry_date": entry.entry_date.isoformat() if entry.entry_date else None,
                "entry_type": entry.entry_type.value if entry.entry_type else None,
                "supplier_name": entry.supplier_name,
                "total_cost": float(entry.total_cost),
                "total_items": len(items),
                "sell_through_rate": round(sell_through_rate, 2),
                "total_quantity_sold": total_sold,
                "roi": round(roi, 2),
                "performance_score": round(sell_through_rate, 2)
            })

        # Ordenar por performance_score (depletion_rate)
        performance_list.sort(key=lambda x: x["performance_score"], reverse=True)

        # Aplicar paginação
        return performance_list[skip:skip+limit]

    @with_stock_reason("edicao_item")
    async def update_entry_item(
        self,
        item_id: int,
        item_data: Dict[str, Any],
        *,
        tenant_id: int,
    ) -> EntryItem:
        """
        Atualiza um item de entrada com recálculo automático de inventário.

        VALIDAÇÕES:
        - Bloqueia edição se o item já teve vendas (quantity_sold > 0)
        - Garante que quantity_remaining <= quantity_received
        - Recalcula inventário automaticamente quando quantidade muda
        - Recalcula total_cost da entrada quando custo/quantidade mudam

        Args:
            item_id: ID do item a atualizar
            item_data: Dados para atualização (quantity_received, unit_cost, etc.)
            tenant_id: ID do tenant

        Returns:
            EntryItem atualizado

        Raises:
            ValueError: Se item não encontrado, tem vendas, ou dados inválidos
        """
        from app.schemas.entry_item import EntryItemUpdate

        # Buscar item com relações
        item = await self.item_repo.get_by_id(self.db, item_id, include_relations=True)
        if not item:
            raise ValueError(f"EntryItem {item_id} não encontrado")

        # Validar tenant (segurança multi-tenancy)
        if item.tenant_id != tenant_id:
            raise ValueError(f"EntryItem {item_id} não pertence a este tenant")

        from app.services.stock_lock import lock_entry_items
        await lock_entry_items(self.db, [item])  # antes de conferir saldo: venda simultânea não some

        # VALIDAÇÃO CRÍTICA: Bloquear edição se item já teve vendas. Trocar SÓ o fornecedor da peça (acertar de quem comprou) vale
        # sempre: não mexe em quantidade, custo nem nas camadas FIFO das vendas.
        _only_supplier = {k for k, v in item_data.items() if v is not None} <= {'supplier_id', 'supplier_name'}
        if item.quantity_sold > 0 and not _only_supplier:
            raise ValueError(
                f"Não é possível editar item que já teve vendas. "
                f"Este item já vendeu {item.quantity_sold} unidade(s). "
                f"A rastreabilidade FIFO exige que itens com vendas não sejam modificados."
            )

        # Guardar valores antigos para calcular delta
        old_quantity_received = item.quantity_received
        old_quantity_remaining = item.quantity_remaining
        old_unit_cost = item.unit_cost

        # Preparar update data
        update_data = {}

        # Atualizar quantity_received se fornecido
        if 'quantity_received' in item_data and item_data['quantity_received'] is not None:
            new_qty_received = item_data['quantity_received']
            if new_qty_received <= 0:
                raise ValueError("quantity_received deve ser maior que zero")

            # Se quantity_received mudou, ajustar quantity_remaining proporcionalmente
            # Mas apenas se o item ainda não foi vendido (já validamos acima)
            if new_qty_received != old_quantity_received:
                # Como não teve vendas, quantity_remaining = quantity_received
                update_data['quantity_received'] = new_qty_received
                update_data['quantity_remaining'] = new_qty_received

        # Atualizar unit_cost se fornecido
        if 'unit_cost' in item_data and item_data['unit_cost'] is not None:
            new_unit_cost = item_data['unit_cost']
            if new_unit_cost < 0:
                raise ValueError("unit_cost não pode ser negativo")
            update_data['unit_cost'] = new_unit_cost

            # Atualizar cost_price da variante usando ORM (suporta variant_id e product_id)
            from sqlalchemy import select as _select
            from app.models.product_variant import ProductVariant
            if item.variant_id:
                _stmt = _select(ProductVariant).where(
                    ProductVariant.id == item.variant_id,
                    ProductVariant.is_active == True,
                )
            elif item.product_id:
                _stmt = _select(ProductVariant).where(
                    ProductVariant.product_id == item.product_id,
                    ProductVariant.is_active == True,
                ).order_by(ProductVariant.id).limit(1)
            else:
                _stmt = None
            if _stmt is not None:
                _result = await self.db.execute(_stmt)
                _variant = _result.scalar_one_or_none()
                if _variant:
                    _variant.cost_price = Decimal(str(new_unit_cost))
                    await self.db.flush()

        # Preço de tabela (0 ou igual ao pago limpa o desconto do item)
        if 'list_unit_cost' in item_data and item_data['list_unit_cost'] is not None:
            _new_list = Decimal(str(item_data['list_unit_cost']))
            _paid = Decimal(str(update_data.get('unit_cost', old_unit_cost)))
            if _new_list == 0 or _new_list == _paid:
                update_data['list_unit_cost'] = None
            else:
                self._check_list_price(_new_list, _paid)
                update_data['list_unit_cost'] = _new_list

        # Atualizar notes se fornecido
        if 'notes' in item_data and item_data['notes'] is not None:
            update_data['notes'] = item_data['notes']

        # Trocar o fornecedor da peça (comprou deste produto de OUTRO fornecedor): o vínculo fornecedor x produto acompanha
        old_supplier_id = None
        new_supplier_id = None
        if item_data.get('supplier_id') or item_data.get('supplier_name'):
            _sup = await self._resolve_supplier(item_data.get('supplier_id'), item_data.get('supplier_name'), None, None, tenant_id)
            _current = item.supplier_id
            if _current is None:
                _entry_now = await self.entry_repo.get_by_id(self.db, item.entry_id, tenant_id=tenant_id)
                _current = _entry_now.supplier_id if _entry_now else None
            if _sup is not None and _sup.id != _current:
                old_supplier_id, new_supplier_id = _current, _sup.id
                update_data['supplier_id'] = _sup.id

        # Atualizar sell_price do produto se fornecido
        sell_price_updated = False
        if 'sell_price' in item_data and item_data['sell_price'] is not None:
            new_sell_price = item_data['sell_price']
            if new_sell_price < 0:
                raise ValueError("sell_price não pode ser negativo")

            # Atualizar price da variante e base_price do produto usando ORM puro
            from sqlalchemy import select as _select
            from app.models.product_variant import ProductVariant
            _sell_variant = None
            if item.variant_id:
                _vstmt = _select(ProductVariant).where(
                    ProductVariant.id == item.variant_id,
                    ProductVariant.is_active == True,
                )
                _vr = await self.db.execute(_vstmt)
                _sell_variant = _vr.scalar_one_or_none()
            elif item.product_id:
                _vstmt = _select(ProductVariant).where(
                    ProductVariant.product_id == item.product_id,
                    ProductVariant.is_active == True,
                ).order_by(ProductVariant.id).limit(1)
                _vr = await self.db.execute(_vstmt)
                _sell_variant = _vr.scalar_one_or_none()
            if _sell_variant:
                _sell_variant.price = Decimal(str(new_sell_price))
                sell_price_updated = True
                await self.db.flush()
            # Atualizar base_price do produto pai também (campo de referência)
            if item.product_id:
                _product = await self.product_repo.get(self.db, item.product_id, tenant_id=tenant_id)
                if _product:
                    _product.base_price = Decimal(str(new_sell_price))
                    sell_price_updated = True
                    await self.db.flush()

        # Se não há nada para atualizar, commit se sell_price mudou e retornar
        if not update_data:
            if sell_price_updated:
                await self.db.commit()
            from sqlalchemy import select as _sel
            from sqlalchemy.orm import selectinload as _sil
            from app.models.product_variant import ProductVariant as _PV
            _stmt = (
                _sel(EntryItem)
                .where(EntryItem.id == item.id)
                .options(
                    _sil(EntryItem.product),
                    _sil(EntryItem.variant).selectinload(_PV.product),
                )
            )
            _result = await self.db.execute(_stmt)
            _refreshed = _result.scalar_one_or_none()
            return _refreshed if _refreshed is not None else item

        # Atualizar o item (sem commit ainda)
        for key, value in update_data.items():
            setattr(item, key, value)

        await self.db.flush()  # Flush sem commit para refletir mudanças na sessão

        # Calcular delta de inventário
        new_quantity = update_data.get('quantity_remaining', old_quantity_remaining)
        inventory_delta = new_quantity - old_quantity_remaining

        # Se quantidade mudou, recalcular inventário do produto
        if inventory_delta != 0:
            # Usar InventoryService para garantir consistência FIFO
            inv_service = InventoryService(self.db)
            await inv_service.rebuild_product_from_fifo(item.product_id, tenant_id=tenant_id)

            print(
                f"  [EntryItem Update] Produto {item.product_id}: "
                f"delta inventário = {inventory_delta:+d} "
                f"(de {old_quantity_remaining} para {new_quantity})"
            )

        # Se custo ou quantidade mudaram, recalcular total_cost da entrada
        if 'unit_cost' in update_data or 'quantity_received' in update_data:
            # Recalcular total_cost da entrada inteira
            entry = await self.entry_repo.get_by_id(self.db, item.entry_id, include_items=True, tenant_id=tenant_id)
            if entry:
                new_total_cost = Decimal('0.00')
                for entry_item in entry.entry_items:
                    if entry_item.is_active:
                        new_total_cost += entry_item.quantity_received * entry_item.unit_cost

                entry.total_cost = new_total_cost
                await self.db.flush()

                print(
                    f"  [EntryItem Update] Entrada {entry.entry_code}: "
                    f"total_cost recalculado = R$ {new_total_cost:.2f}"
                )

        # Fornecedor trocado: liga o produto ao fornecedor novo e desliga do antigo se ele não tem mais nenhuma peça desse produto
        if new_supplier_id is not None:
            _entry_row = await self.entry_repo.get_by_id(self.db, item.entry_id, tenant_id=tenant_id)
            _qty = item.quantity_received
            _cost = Decimal(str(item.unit_cost))
            await self._apply_supplier_links(
                {(new_supplier_id, item.product_id): (_qty, Decimal(str(_qty)) * _cost)},
                _entry_row.entry_date if _entry_row else None, tenant_id,
            )
            if old_supplier_id:
                from sqlalchemy import func as _func, select as _select2
                from app.models.supplier_product import SupplierProduct
                _still = (await self.db.execute(
                    _select2(_func.count()).select_from(EntryItem).where(
                        EntryItem.tenant_id == tenant_id, EntryItem.product_id == item.product_id,
                        EntryItem.supplier_id == old_supplier_id, EntryItem.is_active == True,  # noqa: E712
                        EntryItem.id != item.id,
                    )
                )).scalar() or 0
                if _still == 0:
                    _old_link = (await self.db.execute(_select2(SupplierProduct).where(
                        SupplierProduct.supplier_id == old_supplier_id, SupplierProduct.product_id == item.product_id,
                        SupplierProduct.tenant_id == tenant_id))).scalar_one_or_none()
                    if _old_link is not None:
                        _old_link.is_active = False
            await self.db.flush()

        # Quantidade/custo mudou: o rateio do lote muda junto
        await lot_cost_service.recompute_entries(self.db, [item.entry_id], tenant_id=tenant_id)

        # Commit final
        await self.db.commit()

        # Re-buscar item com todas as relações carregadas (variant + product)
        # necessário para serialização do EntryItemResponse pelo FastAPI
        from sqlalchemy import select as _sel
        from sqlalchemy.orm import selectinload as _sil
        from app.models.product_variant import ProductVariant as _PV
        _stmt = (
            _sel(EntryItem)
            .where(EntryItem.id == item.id)
            .options(
                _sil(EntryItem.product),
                _sil(EntryItem.variant).selectinload(_PV.product),
            )
        )
        _result = await self.db.execute(_stmt)
        _refreshed = _result.scalar_one_or_none()
        return _refreshed if _refreshed is not None else item

    async def delete_entry_item(self, item_id: int, *, tenant_id: int) -> dict:
        """
        Exclui (soft delete) UM produto de uma entrada, só se nenhuma peça dele foi vendida ou reservada.

        - O item some da entrada e o estoque derivado é refeito pelo FIFO; custo do lote e total da entrada
          são recalculados. Peças já vendidas mantêm o custo da venda (aqui não há nenhuma).
        - A variação que só existia por causa desse item é desativada (senão ficaria zerada sem nunca ter
          entrado); o produto some se ficar sem nenhuma variação ativa e sem outra entrada.
        - A entrada precisa ficar com ao menos um produto (para apagar tudo, exclua a entrada).
        """
        from sqlalchemy import select, func
        from app.models.product import Product
        from app.models.product_variant import ProductVariant

        item = await self.item_repo.get_by_id(self.db, item_id, include_relations=True)
        if not item or not item.is_active:
            raise ValueError(f"EntryItem {item_id} não encontrado")
        if item.tenant_id != tenant_id:
            raise ValueError(f"EntryItem {item_id} não encontrado")
        from app.services.stock_lock import lock_entry_items
        await lock_entry_items(self.db, [item])  # antes de conferir saldo: venda simultânea não some
        if item.quantity_sold > 0:
            raise ValueError(
                f"Não é possível excluir: este produto já teve {item.quantity_sold} unidade(s) vendida(s) ou reservada(s). "
                f"A rastreabilidade FIFO exige manter o histórico."
            )

        entry = await self.entry_repo.get_by_id(self.db, item.entry_id, include_items=True, tenant_id=tenant_id)
        if not entry:
            raise ValueError(f"Entrada {item.entry_id} não encontrada")
        if sum(1 for i in entry.entry_items if i.is_active) <= 1:
            raise ValueError("Este é o único produto da entrada. Para apagar tudo, exclua a entrada.")

        try:
            product_id = item.product_id
            variant_id = item.variant_id
            if not product_id and item.variant is not None:
                product_id = item.variant.product_id

            item.is_active = False
            await self.db.flush()

            removed_variant = False
            removed_product = False
            if variant_id:
                other_items = (await self.db.execute(
                    select(func.count(EntryItem.id)).where(
                        EntryItem.variant_id == variant_id,
                        EntryItem.id != item.id,
                        EntryItem.tenant_id == tenant_id,
                    )
                )).scalar() or 0
                if other_items == 0:
                    variant = (await self.db.execute(
                        select(ProductVariant).where(ProductVariant.id == variant_id, ProductVariant.tenant_id == tenant_id)
                    )).scalar_one_or_none()
                    if variant is not None and variant.is_active:
                        variant.is_active = False
                        if variant.sku and not variant.sku.endswith(f'_del_{variant.id}'):
                            variant.sku = f'{variant.sku}_del_{variant.id}'
                        removed_variant = True
                        await self.db.flush()

            if product_id:
                active_variants = (await self.db.execute(
                    select(func.count(ProductVariant.id)).where(
                        ProductVariant.product_id == product_id,
                        ProductVariant.is_active == True,
                    )
                )).scalar() or 0
                other_product_items = (await self.db.execute(
                    select(func.count(EntryItem.id)).where(
                        EntryItem.product_id == product_id,
                        EntryItem.id != item.id,
                        EntryItem.tenant_id == tenant_id,
                    )
                )).scalar() or 0
                if removed_variant and active_variants == 0 and other_product_items == 0:
                    product = (await self.db.execute(
                        select(Product).where(Product.id == product_id, Product.tenant_id == tenant_id)
                    )).scalar_one_or_none()
                    if product is not None and product.is_active:
                        product.is_active = False
                        removed_product = True

                await InventoryService(self.db).rebuild_product_from_fifo(product_id, tenant_id=tenant_id)

            entry.total_cost = sum(
                (i.quantity_received * i.unit_cost for i in entry.entry_items if i.is_active and i.id != item.id),
                Decimal('0.00'),
            )
            await self.db.flush()
            await lot_cost_service.recompute_entries(self.db, [item.entry_id], tenant_id=tenant_id)
            await self.db.commit()
            return {
                "item_id": item_id,
                "entry_id": item.entry_id,
                "quantity_removed": item.quantity_received,
                "variant_removed": removed_variant,
                "product_removed": removed_product,
            }
        except Exception:
            await self.db.rollback()
            raise

    async def _fill_missing_skus(self, product_id: int, variants_data: list, tenant_id: int) -> None:
        """Variação sem SKU (cliente da API que não manda) recebe um: P{id}-COR-TAM-001, sempre livre. O app já manda o seu."""
        import re
        import unicodedata

        def part(text_):
            t = unicodedata.normalize("NFD", text_ or "")
            return re.sub(r"[^A-Za-z0-9]", "", re.sub(r"[̀-ͯ]", "", t)).upper()[:3]

        faltam = [v for v in variants_data if not (v.get("sku") or "").strip()]
        if not faltam:
            return
        base = ["-".join(x for x in (f"P{product_id}", part(v.get("color")), part(v.get("size")), "001") if x) for v in faltam]
        for v, sku in zip(faltam, await self._resolve_free_skus(base, tenant_id)):
            v["sku"] = sku

    async def _get_or_create_variant(self, product, color, size, *, price, cost, sku, tenant_id: int):
        """
        Devolve (variação, criada) da combinação cor/tamanho do produto: reaproveita a que existe (reativando se
        estava inativa) ou cria uma nova, com SKU derivado das irmãs e sem repetir.
        """
        import re
        import unicodedata
        from decimal import Decimal
        from sqlalchemy import select
        from app.models.product_variant import ProductVariant

        siblings = (await self.db.execute(
            select(ProductVariant).where(
                ProductVariant.product_id == product.id, ProductVariant.tenant_id == tenant_id
            ).order_by(ProductVariant.id)
        )).scalars().all()
        existing = next((v for v in siblings if (v.color or None) == color and (v.size or None) == size), None)
        if existing is not None:
            created = False
            if not existing.is_active:
                existing.is_active = True
                created = True
            return existing, created

        active = [v for v in siblings if v.is_active]
        if price is None:
            price = (active[0].price if active else None) or product.base_price
        if price is None or Decimal(str(price)) <= 0:
            raise ValueError("Informe o preço de venda da nova variação")
        sku = (sku or "").strip().upper() or None
        if not sku:
            ref = next((v.sku for v in active if v.sku), None)
            base_sku = ref.split("-")[0] if ref else f"P{product.id}"

            def part(text_):
                t = unicodedata.normalize("NFD", text_ or "")
                return re.sub(r"[^A-Za-z0-9]", "", re.sub(r"[\u0300-\u036f]", "", t)).upper()[:3]

            sku = "-".join(x for x in (base_sku, part(color), part(size), "001") if x)
        sku = (await self._resolve_free_skus([sku], tenant_id))[0]
        variant = ProductVariant(
            product_id=product.id, sku=sku, color=color, size=size, price=Decimal(str(price)),
            cost_price=cost, tenant_id=tenant_id, is_active=True,
        )
        self.db.add(variant)
        await self.db.flush()
        return variant, True

    async def add_variant_to_entry(self, entry_id: int, data: Dict[str, Any], *, tenant_id: int) -> Dict[str, Any]:
        """
        Lança numa entrada JÁ EXISTENTE uma peça de OUTRA variação (cor/tamanho) de um produto já cadastrado.
        Se a variação ainda não existe, ela é criada (SKU gerado e sem repetir); se já existe, só entra na entrada.
        Tudo numa transação: falhou em qualquer passo, nada fica gravado.
        """
        from decimal import Decimal
        from app.utils.variant_grid import normalize_color, normalize_size

        await self._lock_catalog(tenant_id)
        try:
            entry = await self.entry_repo.get_by_id(self.db, entry_id, tenant_id=tenant_id)
            if not entry:
                raise ValueError(f"Entrada {entry_id} não encontrada")
            product_id = data.get("product_id")
            product = await self.product_repo.get(self.db, product_id, tenant_id=tenant_id) if product_id else None
            if not product:
                raise ValueError(f"Produto {product_id} não encontrado")

            color = normalize_color(data.get("color")) or None
            size = normalize_size(data.get("size")) or None
            if not color and not size:
                raise ValueError("Informe a cor ou o tamanho da nova variação")
            quantity = int(data.get("quantity") or 0)
            if quantity <= 0:
                raise ValueError("A quantidade deve ser maior que zero")
            cost = Decimal(str(data.get("cost_price") if data.get("cost_price") is not None else -1))
            self._require_cost(cost, f"{product.name} ({color or ''} {size or ''})".strip(), entry.entry_type)

            variant, created = await self._get_or_create_variant(
                product, color, size, price=data.get("price"), cost=cost, sku=data.get("sku"), tenant_id=tenant_id
            )
            await self.db.flush()

            item = await self.add_item_to_entry(
                entry_id,
                {
                    "product_id": product.id, "variant_id": variant.id, "quantity_received": quantity,
                    "unit_cost": cost, "notes": f"Variação adicionada à entrada: {color or ''} {size or ''}".strip(),
                    # o mesmo produto pode ter sido comprado de OUTRO fornecedor desta vez (padrão: o da entrada)
                    "supplier_id": data.get("supplier_id"), "supplier_name": data.get("supplier_name"),
                    "list_unit_cost": data.get("list_unit_cost"),
                },
                tenant_id=tenant_id,
            )
            return {
                "item_id": item.id, "entry_id": entry_id, "product_id": product.id, "variant_id": variant.id,
                "sku": variant.sku, "color": variant.color, "size": variant.size,
                "quantity_received": quantity, "variant_created": created,
            }
        except Exception:
            await self.db.rollback()
            raise

    async def add_variants_to_entry(
        self,
        entry_id: int,
        product_id: int,
        items: List[Dict[str, Any]],
        *,
        tenant_id: int,
        supplier_id: Optional[int] = None,
        supplier_name: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Lança de uma vez VÁRIAS variações de um produto já cadastrado numa entrada existente, numa transação só:
        - item com `variant_id`: peça que o produto já tem (usa o SKU e o código dela, nada é criado);
        - item com `color`/`size`: combinação nova (cria a variação com SKU gerado e o próximo número do produto) ou a que já existe.
        O fornecedor é um só para o lote (o informado ou, sem isso, o da entrada). Qualquer erro em qualquer linha: nada é gravado.
        """
        from decimal import Decimal
        from sqlalchemy import select as _select
        from app.models.product_variant import ProductVariant
        from app.utils.variant_grid import normalize_color, normalize_size

        await self._lock_catalog(tenant_id)
        try:
            entry = await self.entry_repo.get_by_id(self.db, entry_id, tenant_id=tenant_id)
            if not entry:
                raise ValueError(f"Entrada {entry_id} não encontrada")
            product = await self.product_repo.get(self.db, product_id, tenant_id=tenant_id)
            if not product:
                raise ValueError(f"Produto {product_id} não encontrado")
            if not items:
                raise ValueError("Informe ao menos uma variação")
            if len(items) > 100:
                raise ValueError("No máximo 100 variações por vez")

            batch_supplier_id = entry.supplier_id
            if supplier_id or supplier_name:
                chosen = await self._resolve_supplier(supplier_id, supplier_name, None, None, tenant_id)
                batch_supplier_id = chosen.id if chosen else entry.supplier_id

            seen: set = set()
            acc: dict = {}
            out: List[Dict[str, Any]] = []
            for it in items:
                qty = int(it.get('quantity') or 0)
                if qty <= 0:
                    raise ValueError("A quantidade de cada variação deve ser maior que zero")
                if qty > 1_000_000:
                    raise ValueError("Quantidade grande demais")
                if it.get('variant_id'):
                    variant = (await self.db.execute(_select(ProductVariant).where(
                        ProductVariant.id == it['variant_id'], ProductVariant.product_id == product.id,
                        ProductVariant.tenant_id == tenant_id, ProductVariant.is_active == True,  # noqa: E712
                    ))).scalar_one_or_none()
                    if variant is None:
                        raise ValueError("Uma das variações não pertence a este produto")
                    created = False
                    color, size = variant.color, variant.size
                else:
                    color = normalize_color(it.get('color')) or None
                    size = normalize_size(it.get('size')) or None
                    if not color and not size:
                        raise ValueError("Informe a cor ou o tamanho da nova variação")
                    variant = None
                label = f"{product.name} ({color or ''} {size or ''})".strip()
                cost = self._require_cost(it.get('cost_price'), label, entry.entry_type)
                list_cost = it.get('list_unit_cost')
                self._check_list_price(list_cost, cost)
                if list_cost is not None and Decimal(str(list_cost)) == Decimal(str(cost)):
                    list_cost = None
                if variant is None:
                    variant, created = await self._get_or_create_variant(
                        product, color, size, price=it.get('price'), cost=cost, sku=it.get('sku'), tenant_id=tenant_id)
                    await self.db.flush()
                if variant.id in seen:
                    raise ValueError(f"A variação {label} aparece mais de uma vez")
                seen.add(variant.id)
                self.db.add(EntryItem(
                    entry_id=entry.id, product_id=product.id, variant_id=variant.id, supplier_id=batch_supplier_id,
                    list_unit_cost=Decimal(str(list_cost)) if list_cost is not None else None,
                    quantity_received=qty, quantity_remaining=qty, unit_cost=cost,
                    notes=f"Variação lançada na entrada: {color or ''} {size or ''}".strip(),
                    tenant_id=tenant_id, is_active=True,
                ))
                await self.db.flush()
                if batch_supplier_id:
                    q0, t0 = acc.get((batch_supplier_id, product.id), (0, Decimal('0')))
                    acc[(batch_supplier_id, product.id)] = (q0 + qty, t0 + Decimal(str(qty)) * Decimal(str(cost)))
                out.append({
                    "variant_id": variant.id, "sku": variant.sku, "color": variant.color, "size": variant.size,
                    "quantity_received": qty, "variant_created": created,
                })

            await self._resync_entry_total(entry)
            if acc:
                await self._apply_supplier_links(acc, entry.entry_date, tenant_id)
            try:
                await InventoryService(self.db).rebuild_product_from_fifo(product.id, tenant_id=tenant_id)
            except Exception as sync_err:
                print(f"  [Inventory Sync ADD_VARIANTS] Falha sync produto {product.id}: {sync_err}")
            await self.db.flush()
            await lot_cost_service.recompute_entries(self.db, [entry.id], tenant_id=tenant_id)
            result = {"entry_id": entry.id, "product_id": product.id, "items": out,
                      "total_quantity": sum(o["quantity_received"] for o in out),
                      "created": sum(1 for o in out if o["variant_created"])}
            await self.db.commit()
            return result
        except Exception:
            await self.db.rollback()
            raise

    async def _resync_entry_total(self, entry: StockEntry) -> None:
        """Regrava `entry.total_cost` como a soma REAL dos itens ativos, sob trava da linha da entrada.

        Somar o item novo ao total lido (`total + novo`) perdia atualização quando dois pedidos adicionavam item na
        mesma entrada ao mesmo tempo: os dois liam o mesmo total e o último a gravar apagava a soma do outro (carga de
        estresse: entradas com 290 e 243 itens ficaram milhares de reais abaixo). Com a trava, o segundo pedido espera o
        primeiro terminar e a soma já enxerga os itens dele. A trava é FOR NO KEY UPDATE: inserir o item já segura FOR KEY
        SHARE na linha da entrada, e um FOR UPDATE comum travaria os dois pedidos um contra o outro (deadlock).
        """
        from sqlalchemy import func
        await self.db.execute(
            select(StockEntry.id).where(StockEntry.id == entry.id).with_for_update(key_share=True)
        )
        soma = (await self.db.execute(
            select(func.coalesce(func.sum(EntryItem.quantity_received * EntryItem.unit_cost), 0)).where(
                EntryItem.entry_id == entry.id, EntryItem.is_active == True,  # noqa: E712
            )
        )).scalar()
        entry.total_cost = Decimal(str(soma or 0)).quantize(Decimal('0.01'))

    async def add_item_to_entry(
        self,
        entry_id: int,
        item_data: Dict[str, Any],
        *,
        tenant_id: int,
    ) -> EntryItem:
        """
        Adiciona um novo item a uma entrada de estoque existente.

        Este método permite vincular um produto do catálogo a uma entrada existente,
        criando o rastreamento FIFO necessário e atualizando o inventário.

        Args:
            entry_id: ID da entrada existente
            item_data: Dados do item (product_id, quantity_received, unit_cost, selling_price, notes)
            tenant_id: ID do tenant

        Returns:
            EntryItem criado

        Raises:
            ValueError: Se entrada não encontrada, produto não encontrado, ou dados inválidos
        """
        from decimal import Decimal

        # Buscar entrada
        entry = await self.entry_repo.get_by_id(self.db, entry_id, tenant_id=tenant_id)
        if not entry:
            raise ValueError(f"Entrada {entry_id} não encontrada")

        # Validar produto
        product_id = item_data.get('product_id')
        if not product_id:
            raise ValueError("product_id é obrigatório")

        product = await self.product_repo.get(self.db, product_id, tenant_id=tenant_id)
        if not product:
            raise ValueError(f"Produto {product_id} não encontrado")

        # Validar quantidade
        quantity_received = item_data.get('quantity_received', 1)
        if quantity_received <= 0:
            raise ValueError("quantity_received deve ser maior que zero")

        # Validar custo
        unit_cost = item_data.get('unit_cost', 0)
        if unit_cost < 0:
            raise ValueError("unit_cost não pode ser negativo")
        # Custo obrigatório (zero só em doação): sem ele o lucro FIFO fica incorreto
        self._require_cost(unit_cost, product.name, entry.entry_type)

        # `is_catalog` é só "publicado no site" (decisão da lojista): receber estoque não mexe nele.

        # Variação do item: a informada (validada) ou a única ativa do produto.
        # Produto com várias variações exige dizer qual (senão o estoque iria para a primeira).
        from app.models.product_variant import ProductVariant
        from sqlalchemy import select as _select
        requested_variant_id = item_data.get('variant_id')
        if requested_variant_id:
            default_variant = await self._validate_variant_of_product(requested_variant_id, product_id, tenant_id)
        else:
            active_variants = (await self.db.execute(
                _select(ProductVariant).where(
                    ProductVariant.product_id == product_id,
                    ProductVariant.tenant_id == tenant_id,
                    ProductVariant.is_active == True,
                )
            )).scalars().all()
            if len(active_variants) > 1:
                raise ValueError(
                    f"O produto {product_id} tem {len(active_variants)} variações: informe a variação (variant_id)."
                )
            if not active_variants:
                await self._refuse_item_without_variant(product_id, product.name, tenant_id)
            default_variant = active_variants[0] if active_variants else None

        self._check_list_price(item_data.get('list_unit_cost'), unit_cost)
        _list = item_data.get('list_unit_cost')
        if _list is not None and Decimal(str(_list)) == Decimal(str(unit_cost)):
            _list = None
        # Fornecedor do item: o informado (validado na loja) ou o fornecedor da entrada
        item_supplier_id = entry.supplier_id
        if item_data.get('supplier_id') or item_data.get('supplier_name'):
            item_supplier = await self._resolve_supplier(
                item_data.get('supplier_id'), item_data.get('supplier_name'), None, None, tenant_id
            )
            if item_supplier is not None:
                item_supplier_id = item_supplier.id

        # Criar item da entrada
        new_item = EntryItem(
            entry_id=entry_id,
            product_id=product_id,
            variant_id=default_variant.id if default_variant else None,
            supplier_id=item_supplier_id,
            list_unit_cost=Decimal(str(_list)) if _list is not None else None,
            quantity_received=quantity_received,
            quantity_remaining=quantity_received,  # Novo, então todo estoque está disponível
            unit_cost=Decimal(str(unit_cost)),
            notes=item_data.get('notes', ''),
            tenant_id=tenant_id,
            is_active=True,
        )

        self.db.add(new_item)
        await self.db.flush()
        if item_supplier_id:
            await self._apply_supplier_links(
                {(item_supplier_id, product_id): (quantity_received, Decimal(str(quantity_received)) * Decimal(str(unit_cost)))},
                entry.entry_date, tenant_id,
            )

        # Atualizar produto com preço se fornecido
        selling_price = item_data.get('selling_price')
        if selling_price is not None and selling_price > 0:
            product.base_price = selling_price

        # Atualizar total_cost da entrada (soma real dos itens, com trava: ver _resync_entry_total)
        await self._resync_entry_total(entry)

        # Rebuild inventário via FIFO (fonte da verdade = entry_items)
        # Garante que Inventory.quantity == soma de quantity_remaining dos EntryItems ativos
        inv_sync = InventoryService(self.db)
        try:
            delta = await inv_sync.rebuild_product_from_fifo(product_id, tenant_id=tenant_id)
            print(
                f"  [Inventory Sync ADD_ITEM] Produto {product_id}: "
                f"fifo={delta['fifo_sum']} inv={delta['inventory_quantity']} "
                f"created={delta['created']} updated={delta['updated']}"
            )
        except Exception as sync_err:
            print(f"  [Inventory Sync ADD_ITEM] Falha sync produto {product_id}: {sync_err}")

        await self.db.flush()
        await lot_cost_service.recompute_entries(self.db, [entry_id], tenant_id=tenant_id)

        # Commit
        await self.db.commit()
        await self.db.refresh(new_item)

        return new_item
    
    async def _assert_category(self, category_id, tenant_id: int) -> None:
        """category_id do corpo precisa ser categoria da propria loja."""
        from app.models.category import Category
        ok = (await self.db.execute(
            select(Category.id).where(Category.id == category_id, Category.tenant_id == tenant_id)
        )).scalar_one_or_none()
        if ok is None:
            raise ValueError(f"Categoria {category_id} não encontrada")

    async def create_entry_with_new_product(
        self,
        product_data: Dict[str, Any],
        entry_data: Dict[str, Any],
        quantity: int,
        user_id: int,
        *,
        tenant_id: int,
    ) -> StockEntry:
        """
        Cria um NOVO produto (com 1 variante padrão) e uma entrada de estoque em transação atômica.
        
        Garante atomicidade: se qualquer operação falhar, nada é criado.
        
        Args:
            product_data: Dados do novo produto (name, sku, price, etc.)
            entry_data: Dados da entrada (entry_code, supplier_name, etc.)
            quantity: Quantidade do produto na entrada
            user_id: ID do usuário criando
            tenant_id: ID do tenant
            
        Returns:
            StockEntry: Entrada criada com o novo produto vinculado
            
        Raises:
            ValueError: Se dados inválidos, SKU duplicado, etc.
        """
        from decimal import Decimal
        from app.schemas.stock_entry import StockEntryCreate
        from app.models.product_variant import ProductVariant
        
        try:
            # 1. Criar o novo produto (pai)
            from app.repositories.product_repository import ProductRepository
            
            product_repo = ProductRepository(self.db)
            
            # Validar dados do produto
            if not product_data.get('name') or not product_data.get('sku'):
                raise ValueError("Nome e SKU do produto são obrigatórios")
            
            product_data['sku'] = (await self._resolve_free_skus([product_data['sku']], tenant_id))[0]

            # Fornecedor da entrada (cadastro): achado pelo id/nome ou criado
            default_supplier = await self._resolve_supplier(
                entry_data.get('supplier_id'), entry_data.get('supplier_name'),
                entry_data.get('supplier_cnpj'), entry_data.get('supplier_contact'), tenant_id,
            )
            if default_supplier is None:
                raise ValueError("Informe o fornecedor da entrada")
            await self._assert_category(product_data.get('category_id'), tenant_id)
            # Valida o custo ANTES de criar produto/entrada: se falhar, nada fica gravado pela metade
            self._require_cost(
                product_data.get('cost_price'),
                f"{product_data['name'].strip()} (SKU {product_data['sku'].strip().upper()})",
                entry_data.get('entry_type'),
            )
            # De onde sai o dinheiro: conferido antes de criar qualquer coisa
            paid = await self._check_entry_payment(
                account_id=entry_data.get('paid_account_id'), outside=entry_data.get('paid_outside'),
                entry_type=entry_data.get('entry_type'), entry_date=entry_data.get('entry_date'),
                discount=entry_data.get('discount_amount'), tenant_id=tenant_id, with_cash=bool(entry_data.get('paid_with_cash')),
                base=Decimal(str(quantity or 0)) * Decimal(str(product_data.get('cost_price') or 0)),
            )

            # Criar produto pai com is_catalog=False (produto com estoque)
            # Nota: sku, barcode, price, cost_price foram movidos para ProductVariant
            product_dict = {
                'name': product_data['name'].strip(),
                'description': product_data.get('description'),
                'brand': product_data.get('brand'),
                'gender': product_data.get('gender'),
                'material': product_data.get('material'),
                'category_id': product_data.get('category_id'),
                'base_price': Decimal(str(product_data['price'])),
                'is_catalog': False,  # Produto já tem entrada, não é catálogo
                'is_active': True,
            }
            
            # Criar produto pai
            product = await product_repo.create(product_dict, tenant_id=tenant_id)
            await self.db.flush()
            
            # 2. Criar variante padrão (produto simples = 1 variante)
            variant = ProductVariant(
                product_id=product.id,
                sku=product_data['sku'].strip().upper(),
                color=product_data.get('color'),
                size=product_data.get('size'),
                price=Decimal(str(product_data['price'])),
                cost_price=Decimal(str(product_data['cost_price'])) if product_data.get('cost_price') is not None else None,
                is_active=True,
                tenant_id=tenant_id,
            )
            self.db.add(variant)
            await self.db.flush()
            
            # 3. Criar entrada de estoque
            unique_code = await self._generate_unique_entry_code(entry_data['entry_code'], tenant_id=tenant_id)
            entry_dict = StockEntryCreate(
                entry_code=unique_code,
                entry_date=entry_data.get('entry_date') or today_brazil(),  # sem data: hoje (o app sempre manda; cliente da API pode esquecer)
                entry_type=entry_data.get('entry_type') or 'local',
                supplier_id=default_supplier.id,
                supplier_name=default_supplier.name,
                supplier_cnpj=entry_data.get('supplier_cnpj'),
                supplier_contact=entry_data.get('supplier_contact'),
                invoice_number=entry_data.get('invoice_number'),
                payment_method=entry_data.get('payment_method'),
                discount_amount=entry_data.get('discount_amount') or 0,
                notes=entry_data.get('notes'),
            )

            entry_dict_dict = entry_dict.model_dump(exclude_unset=True)
            entry_dict_dict['total_cost'] = Decimal('0.00')
            entry_dict_dict.update(paid)

            entry = await self.entry_repo.create(self.db, entry_dict_dict, tenant_id=tenant_id)
            await self.db.flush()

            # 4. Criar item da entrada (vinculado à variante)
            unit_cost = self._require_cost(
                product_data.get('cost_price'),
                f"{product_data['name'].strip()} (SKU {product_data['sku'].strip().upper()})",
                entry_data.get('entry_type'),
            )
            item = EntryItem(
                entry_id=entry.id,
                product_id=product.id,
                variant_id=variant.id,  # Vincular à variante
                supplier_id=default_supplier.id,
                quantity_received=quantity,
                quantity_remaining=quantity,  # Todo estoque disponível
                unit_cost=unit_cost,
                notes=entry_data.get('notes', ''),
                tenant_id=tenant_id,
                is_active=True,
            )
            
            self.db.add(item)
            await self.db.flush()
            await self._link_supplier_product(
                default_supplier.id, product.id, unit_cost, entry.entry_date, tenant_id
            )
            
            # 5. Calcular e atualizar total_cost da entrada
            item_total_cost = Decimal(str(quantity)) * unit_cost
            entry.total_cost = item_total_cost
            
            # 6. Atualizar estoque do produto via rebuild FIFO
            inv_sync = InventoryService(self.db)
            try:
                delta = await inv_sync.rebuild_product_from_fifo(product.id, tenant_id=tenant_id)
                print(f"  [Inventory Sync NEW_PRODUCT] Produto {product.id}: fifo={delta['fifo_sum']} inv={delta['inventory_quantity']} created={delta['created']} updated={delta['updated']}")
            except Exception as sync_err:
                print(f"  [Inventory Sync NEW_PRODUCT] Falha sync produto {product.id}: {sync_err}")
            
            await self.db.flush()
            await self._add_entry_costs(entry, entry_data.get('extra_costs'), tenant_id)
            await lot_cost_service.recompute_entries(self.db, [entry.id], tenant_id=tenant_id)

            # 7. Commit de tudo (transação atômica)
            await self.db.commit()
            await self.db.refresh(entry)
            
            # Recarregar com itens
            entry = await self.entry_repo.get_by_id(self.db, entry.id, include_items=True, tenant_id=tenant_id)
            
            return entry
            
        except Exception as e:
            await self.db.rollback()
            raise e

    async def create_entry_with_new_product_variants(
        self,
        product_data: Dict[str, Any],
        variants_data: List[Dict[str, Any]],
        entry_data: Dict[str, Any],
        user_id: int,
        *,
        tenant_id: int,
    ) -> StockEntry:
        """
        Cria um NOVO produto com variantes e uma entrada de estoque em transação atômica.
        
        Garante atomicidade: se qualquer operação falhar, nada é criado.
        
        Args:
            product_data: Dados do novo produto (name, description, brand, category_id, base_price)
            variants_data: Lista de variantes com sku, color, size, price, cost_price, quantity
            entry_data: Dados da entrada (entry_code, supplier_name, etc.)
            user_id: ID do usuário criando
            tenant_id: ID do tenant
            
        Returns:
            StockEntry: Entrada criada com as variantes do novo produto vinculadas
            
        Raises:
            ValueError: Se dados inválidos, etc.
        """
        from decimal import Decimal
        from app.schemas.stock_entry import StockEntryCreate
        from app.models.product_variant import ProductVariant
        
        try:
            # 1. Criar o novo produto (pai)
            from app.repositories.product_repository import ProductRepository
            
            product_repo = ProductRepository(self.db)
            
            # Validar dados do produto
            if not product_data.get('name') or not product_data.get('category_id'):
                raise ValueError("Nome e categoria do produto são obrigatórios")
            await self._assert_category(product_data.get('category_id'), tenant_id)

            # Variação sem quantidade não existe: não é criada (senão ficaria zerada, sem nunca ter entrado)
            variants_data[:] = [v for v in variants_data if (v.get('quantity') or 0) > 0]
            if not variants_data:
                raise ValueError("Informe a quantidade de ao menos uma variação")

            for _v, _sku in zip(variants_data, await self._resolve_free_skus([v.get('sku') for v in variants_data], tenant_id)):
                _v['sku'] = _sku

            # Fornecedor da entrada (cadastro): achado pelo id/nome ou criado
            default_supplier = await self._resolve_supplier(
                entry_data.get('supplier_id'), entry_data.get('supplier_name'),
                entry_data.get('supplier_cnpj'), entry_data.get('supplier_contact'), tenant_id,
            )
            if default_supplier is None:
                raise ValueError("Informe o fornecedor da entrada")
            # Valida o custo de toda variante com quantidade ANTES de criar produto/variantes/entrada:
            # se falhar, nada fica gravado pela metade (e o usuário pode corrigir e reenviar).
            for v in variants_data:
                if (v.get('quantity') or 0) > 0:
                    self._require_cost(
                        v.get('cost_price'),
                        f"{product_data['name'].strip()}, variação "
                        f"{self._variant_label(v.get('size'), v.get('color'), v.get('sku'))}",
                        entry_data.get('entry_type'),
                    )
            # De onde sai o dinheiro: conferido antes de criar qualquer coisa
            paid = await self._check_entry_payment(
                account_id=entry_data.get('paid_account_id'), outside=entry_data.get('paid_outside'),
                entry_type=entry_data.get('entry_type'), entry_date=entry_data.get('entry_date'),
                discount=entry_data.get('discount_amount'), tenant_id=tenant_id, with_cash=bool(entry_data.get('paid_with_cash')),
                base=sum((Decimal(str(v.get('quantity') or 0)) * Decimal(str(v.get('cost_price') or 0))
                          for v in variants_data), Decimal("0")),
            )

            # Criar produto pai com is_catalog=False (produto com estoque)
            product_dict = {
                'name': product_data['name'].strip(),
                'description': product_data.get('description'),
                'brand': product_data.get('brand'),
                'gender': product_data.get('gender'),
                'material': product_data.get('material'),
                'category_id': product_data.get('category_id'),
                'base_price': Decimal(str(product_data['base_price'])),
                'is_catalog': False,  # Produto já tem entrada, não é catálogo
                'is_active': True,
            }
            
            # Criar produto pai
            product = await product_repo.create(product_dict, tenant_id=tenant_id)
            await self.db.flush()
            await self._fill_missing_skus(product.id, variants_data, tenant_id)
            
            # 2. Criar variantes
            created_variants = []
            for variant_dict in variants_data:
                variant = ProductVariant(
                    product_id=product.id,
                    sku=variant_dict.get('sku'),
                    color=variant_dict.get('color'),
                    size=variant_dict.get('size'),
                    price=Decimal(str(variant_dict['price'] if variant_dict.get('price') is not None else product_data['base_price'])),
                    cost_price=Decimal(str(variant_dict['cost_price'])) if variant_dict.get('cost_price') is not None else None,
                    is_active=True,
                    tenant_id=tenant_id,
                )
                self.db.add(variant)
                await self.db.flush()
                created_variants.append(variant)
            
            # 3. Criar entrada de estoque
            unique_code = await self._generate_unique_entry_code(entry_data['entry_code'], tenant_id=tenant_id)
            entry_dict = StockEntryCreate(
                entry_code=unique_code,
                entry_date=entry_data.get('entry_date') or today_brazil(),  # sem data: hoje (o app sempre manda; cliente da API pode esquecer)
                entry_type=entry_data.get('entry_type') or 'local',
                supplier_id=default_supplier.id,
                supplier_name=default_supplier.name,
                supplier_cnpj=entry_data.get('supplier_cnpj'),
                supplier_contact=entry_data.get('supplier_contact'),
                invoice_number=entry_data.get('invoice_number'),
                payment_method=entry_data.get('payment_method'),
                discount_amount=entry_data.get('discount_amount') or 0,
                notes=entry_data.get('notes'),
            )
            
            entry_dict_dict = entry_dict.model_dump(exclude_unset=True)
            entry_dict_dict['total_cost'] = Decimal('0.00')
            entry_dict_dict.update(paid)

            entry = await self.entry_repo.create(self.db, entry_dict_dict, tenant_id=tenant_id)
            await self.db.flush()

            # 4. Criar itens da entrada para cada variante
            total_cost = Decimal('0.00')
            variants_acc: dict = {}
            for i, variant in enumerate(created_variants):
                # Obter quantidade da variante (está em variants_data, não em variant_quantities)
                variant_dict = variants_data[i]
                quantity = variant_dict.get('quantity', 0)
                if quantity <= 0:
                    continue  # Pular variantes sem quantidade
                
                unit_cost = self._require_cost(
                    variant_dict.get('cost_price'),
                    f"{product_data['name'].strip()}, variação "
                    f"{self._variant_label(variant.size, variant.color, variant.sku)}",
                    entry_data.get('entry_type'),
                )
                
                item = EntryItem(
                    entry_id=entry.id,
                    product_id=product.id,
                    variant_id=variant.id,
                    supplier_id=default_supplier.id,
                    quantity_received=quantity,
                    quantity_remaining=quantity,
                    unit_cost=unit_cost,
                    tenant_id=tenant_id,
                    is_active=True,
                )
                self.db.add(item)
                await self.db.flush()
                _q, _t = variants_acc.get((default_supplier.id, product.id), (0, Decimal('0')))
                variants_acc[(default_supplier.id, product.id)] = (_q + quantity, _t + Decimal(str(quantity)) * unit_cost)
                
                total_cost += Decimal(str(quantity)) * unit_cost
            
            entry.total_cost = total_cost
            await self._apply_supplier_links(variants_acc, entry.entry_date, tenant_id)
            
            # 5. Atualizar estoque do produto via rebuild FIFO
            inv_sync = InventoryService(self.db)
            try:
                delta = await inv_sync.rebuild_product_from_fifo(product.id, tenant_id=tenant_id)
                print(f"  [Inventory Sync NEW_PRODUCT_VARIANTS] Produto {product.id}: fifo={delta['fifo_sum']} inv={delta['inventory_quantity']} created={delta['created']} updated={delta['updated']}")
            except Exception as sync_err:
                print(f"  [Inventory Sync NEW_PRODUCT_VARIANTS] Falha sync produto {product.id}: {sync_err}")
            
            await self.db.flush()
            await self._add_entry_costs(entry, entry_data.get('extra_costs'), tenant_id)
            await lot_cost_service.recompute_entries(self.db, [entry.id], tenant_id=tenant_id)

            # 6. Commit de tudo (transação atômica)
            await self.db.commit()
            await self.db.refresh(entry)
            
            # Recarregar com itens
            entry = await self.entry_repo.get_by_id(self.db, entry.id, include_items=True, tenant_id=tenant_id)
            
            return entry
            
        except Exception as e:
            await self.db.rollback()
            raise e

    async def add_new_product_to_entry(
        self,
        entry_id: int,
        product_data: Dict[str, Any],
        variants_data: List[Dict[str, Any]],
        *,
        tenant_id: int,
        supplier_id: Optional[int] = None,
        supplier_name: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Cria um NOVO produto (com variações) e o lança numa entrada JÁ EXISTENTE, tudo numa transação.
        O fornecedor do produto é o informado (supplier_id ou supplier_name) ou, sem isso, o da entrada.

        Produto simples = 1 variação. Variação com quantidade 0 não é criada
        (nunca fica variação zerada sem entrada). Se qualquer passo falhar, nada é gravado (rollback): o produto não existe
        enquanto a entrada não o contiver.
        """
        from decimal import Decimal
        from app.models.product_variant import ProductVariant
        from app.repositories.product_repository import ProductRepository

        try:
            entry = await self.entry_repo.get_by_id(self.db, entry_id, include_items=True, tenant_id=tenant_id)
            if not entry:
                raise ValueError(f"Entrada {entry_id} não encontrada")
            if not product_data.get('name') or not product_data.get('category_id'):
                raise ValueError("Nome e categoria do produto são obrigatórios")
            await self._assert_category(product_data.get('category_id'), tenant_id)
            if not variants_data:
                raise ValueError("Informe ao menos uma variação")
            if not any((v.get('quantity') or 0) > 0 for v in variants_data):
                raise ValueError("Informe a quantidade de ao menos uma variação")
            # Variação sem quantidade não existe: não é criada (senão ficaria zerada, sem nunca ter entrado)
            variants_data[:] = [v for v in variants_data if (v.get('quantity') or 0) > 0]

            for _v, _sku in zip(variants_data, await self._resolve_free_skus([v.get('sku') for v in variants_data], tenant_id)):
                _v['sku'] = _sku
            entry_type = entry.entry_type
            name = product_data['name'].strip()
            for v in variants_data:
                if (v.get('quantity') or 0) > 0:
                    self._require_cost(
                        v.get('cost_price'),
                        f"{name}, variação {self._variant_label(v.get('size'), v.get('color'), v.get('sku'))}",
                        entry_type,
                    )

            base_price = Decimal(str(product_data.get('base_price') or 0))
            product = await ProductRepository(self.db).create({
                'name': name,
                'description': product_data.get('description'),
                'brand': product_data.get('brand'),
                'gender': product_data.get('gender'),
                'material': product_data.get('material'),
                'category_id': product_data.get('category_id'),
                'base_price': base_price,
                'is_catalog': False,
                'is_active': True,
            }, tenant_id=tenant_id)
            await self.db.flush()
            await self._fill_missing_skus(product.id, variants_data, tenant_id)

            if supplier_id or supplier_name:
                chosen = await self._resolve_supplier(supplier_id, supplier_name, None, None, tenant_id)
                supplier_id = chosen.id if chosen else entry.supplier_id
            else:
                supplier_id = entry.supplier_id
            acc: dict = {}
            for v in variants_data:
                sku = (v.get('sku') or '').strip().upper() or None
                variant = ProductVariant(
                    product_id=product.id,
                    sku=sku,
                    color=v.get('color'),
                    size=v.get('size'),
                    price=Decimal(str(v['price'] if v.get('price') is not None else base_price)),
                    cost_price=Decimal(str(v['cost_price'])) if v.get('cost_price') is not None else None,
                    is_active=True,
                    tenant_id=tenant_id,
                )
                self.db.add(variant)
                await self.db.flush()
                qty = v.get('quantity') or 0
                if qty <= 0:
                    continue
                unit_cost = self._require_cost(
                    v.get('cost_price'),
                    f"{name}, variação {self._variant_label(v.get('size'), v.get('color'), v.get('sku'))}",
                    entry_type,
                )
                self.db.add(EntryItem(
                    entry_id=entry.id,
                    product_id=product.id,
                    variant_id=variant.id,
                    supplier_id=supplier_id,
                    quantity_received=qty,
                    quantity_remaining=qty,
                    unit_cost=unit_cost,
                    tenant_id=tenant_id,
                    is_active=True,
                ))
                await self.db.flush()
                if supplier_id:
                    q0, t0 = acc.get((supplier_id, product.id), (0, Decimal('0')))
                    acc[(supplier_id, product.id)] = (q0 + qty, t0 + Decimal(str(qty)) * unit_cost)

            await self._resync_entry_total(entry)
            if acc:
                await self._apply_supplier_links(acc, entry.entry_date, tenant_id)
            try:
                await InventoryService(self.db).rebuild_product_from_fifo(product.id, tenant_id=tenant_id)
            except Exception as sync_err:
                print(f"  [Inventory Sync ADD_NEW_PRODUCT] Falha sync produto {product.id}: {sync_err}")

            product_id, entry_id_out, total_out = product.id, entry.id, entry.total_cost
            await self.db.flush()
            await lot_cost_service.recompute_entries(self.db, [entry.id], tenant_id=tenant_id)
            await self.db.commit()
            return {"entry_id": entry_id_out, "product_id": product_id, "total_cost": float(total_out or 0)}
        except Exception:
            await self.db.rollback()
            raise

    @with_stock_reason("edicao_item")
    async def correct_entry_item(
        self,
        item_id: int,
        quantity_diff: int,
        reason: str,
        tenant_id: int,
        user_id: int,
    ) -> dict:
        """
        Corrige um item de entrada com auditoria, mesmo após vendas.

        diff > 0: adiciona unidades (cria EntryItem corretivo na mesma entrada)
        diff < 0: remove unidades (reduz quantity_remaining se houver saldo)

        Preserva FIFO e histórico de vendas intactos.
        """
        from app.core.timezone import now_brazil

        item = await self.item_repo.get_by_id(self.db, item_id, include_relations=True)
        if not item:
            raise ValueError(f"EntryItem {item_id} não encontrado")
        if item.tenant_id != tenant_id:
            raise ValueError("EntryItem não pertence a este tenant")
        from app.services.stock_lock import lock_entry_items
        await lock_entry_items(self.db, [item])  # antes de conferir saldo: venda simultânea não some
        if quantity_diff == 0:
            raise ValueError("quantity_diff não pode ser zero")

        now_str = now_brazil().strftime("%d/%m/%Y %H:%M")
        audit_note = f"[CORREÇÃO {now_str} user#{user_id}]: {reason}"
        product_id = item.product_id or (item.variant.product_id if item.variant else None)
        original_sold = item.quantity_sold

        corrective_item_id = None

        if quantity_diff > 0:
            # Adicionar unidades no próprio item (mantendo vendido invariável)
            new_remaining = item.quantity_remaining + quantity_diff
            new_received = new_remaining + original_sold
            existing_notes = item.notes or ""

            item.quantity_received = new_received
            item.quantity_remaining = new_remaining
            item.notes = f"{existing_notes}\n{audit_note}".strip()
            await self.db.flush()

            # Segurança extra: vendido deve permanecer exatamente igual
            if item.quantity_sold != original_sold:
                raise ValueError(
                    "Correção inválida: a quantidade vendida não pode ser alterada por ajuste de estoque."
                )

        else:
            # Remover unidades: reduzir quantity_remaining do item original
            remove = abs(quantity_diff)
            if remove > item.quantity_remaining:
                raise ValueError(
                    f"Não é possível remover {remove} unidade(s): apenas {item.quantity_remaining} disponível(is) "
                    f"(já foram vendidas {item.quantity_sold})."
                )
            new_remaining = item.quantity_remaining - remove
            # Regra: correção negativa não altera vendidos (sold = received - remaining)
            new_received = new_remaining + original_sold
            existing_notes = item.notes or ""
            item.quantity_received = new_received
            item.quantity_remaining = new_remaining
            item.notes = f"{existing_notes}\n{audit_note}".strip()
            await self.db.flush()

            # Segurança extra: vendido deve permanecer exatamente igual
            if item.quantity_sold != original_sold:
                raise ValueError(
                    "Correção inválida: a quantidade vendida não pode ser alterada por ajuste de estoque."
                )

        # Recalcular total_cost da entrada após correção (positiva ou negativa)
        entry = await self.entry_repo.get_by_id(self.db, item.entry_id, include_items=True, tenant_id=tenant_id)
        if entry:
            new_total_cost = Decimal('0.00')
            for entry_item in entry.entry_items:
                if entry_item.is_active:
                    new_total_cost += entry_item.quantity_received * entry_item.unit_cost
            entry.total_cost = new_total_cost
            await self.db.flush()

        # Estoque SEMPRE derivado do FIFO (entry_items), sem ajuste manual de inventory
        if product_id is None:
            raise ValueError("Item sem produto associado para rebuild de inventário FIFO")
        inv_service = InventoryService(self.db)
        await inv_service.rebuild_product_from_fifo(product_id, tenant_id=tenant_id)

        await self.db.flush()
        await lot_cost_service.recompute_entries(self.db, [item.entry_id], tenant_id=tenant_id)
        await self.db.commit()

        return {
            "message": f"Correção aplicada: {'+' if quantity_diff > 0 else ''}{quantity_diff} unidade(s)",
            "original_item_id": item_id,
            "quantity_diff": quantity_diff,
            "new_quantity_remaining": new_remaining,
            "reason": reason,
            "corrective_item_id": corrective_item_id,
        }

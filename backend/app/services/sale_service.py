"""
Serviço de gerenciamento de vendas.
"""
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Dict, List, Optional

from sqlalchemy import func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import now_brazil

from app.models.inventory import MovementType
from app.models.sale import Payment, Sale, SaleItem, SaleStatus
from app.repositories.customer_repository import CustomerRepository
from app.repositories.inventory_repository import InventoryRepository
from app.repositories.product_repository import ProductRepository
from app.repositories.sale_repository import SaleRepository
from app.schemas.sale import SaleCreate
from app.services.fifo_service import FIFOService
from app.services.price_floor import allocate_same_margin, below_cost_message, below_cost_sale_message, is_below_cost
from app.services.inventory_service import InventoryService
from app.services.payment_discount_service import PaymentDiscountService
from app.services.stock_lock import lock_stock


from app.services.loyalty_service import LoyaltyService
from app.services.receivable_service import ReceivableService

class SaleNotFoundError(ValueError):
    """Venda inexistente (ou de outra loja): a API responde 404 por este tipo, não pelo texto da mensagem."""


class IdempotencyConflictError(Exception):
    """A mesma Idempotency-Key chegou com conteúdo diferente do da venda que ela já criou (a API responde 409)."""


def request_fingerprint(sale_data) -> str:
    """Resumo (sha256) do que a venda contém: cliente, itens, pagamentos, descontos e impostos."""
    import hashlib
    import json

    def m(v):
        return f"{Decimal(str(v or 0)):.4f}"

    doc = {
        "c": sale_data.customer_id, "pm": getattr(sale_data.payment_method, "value", sale_data.payment_method),
        "d": m(sale_data.discount_amount), "t": m(sale_data.tax_amount), "n": sale_data.notes or "",
        "i": [[i.product_id, i.variant_id, i.quantity, m(i.unit_price), m(i.discount_amount)] for i in sale_data.items],
        "p": [[getattr(p.payment_method, "value", p.payment_method), m(p.amount), p.installments,
               str(p.first_due_date or ""), p.interval_days or 0] for p in sale_data.payments],
    }
    if getattr(sale_data, "gifts", None):          # só entra no resumo quando há brinde (vendas antigas mantêm o mesmo resumo)
        doc["g"] = [[g.variant_id, g.quantity] for g in sale_data.gifts]
    return hashlib.sha256(json.dumps(doc, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class SaleService:
    """Serviço para operações de negócio com vendas."""
    
    def __init__(self, db: AsyncSession):
        """
        Inicializa o serviço de vendas.
        
        Args:
            db: Sessão assíncrona do banco de dados
        """
        self.db = db
        self.sale_repo = SaleRepository(db)
        self.inventory_repo = InventoryRepository(db)
        self.customer_repo = CustomerRepository(db)
        self.product_repo = ProductRepository(db)
        self.fifo_service = FIFOService(db)
    
    @staticmethod
    def _check_line_discount(name: str, item) -> None:
        """O desconto de uma linha tem que ficar abaixo do valor dela.

        Sem isso uma linha com desconto maior que o preço fica NEGATIVA e a outra linha da venda "paga" a diferença
        (lucro, devolução e relatório por produto passam a mentir). Peça de graça é brinde, que tem fluxo e custo próprios.
        """
        from app.services.sale_receipt_service import brl
        gross = (Decimal(str(item.unit_price)) * item.quantity).quantize(Decimal("0.01"), ROUND_HALF_UP)
        disc = Decimal(str(item.discount_amount or 0)).quantize(Decimal("0.01"), ROUND_HALF_UP)
        if disc > gross:
            raise ValueError(f"O desconto de {brl(disc)} em {name} é maior que o valor da peça ({brl(gross)}). Confira o desconto.")
        if disc == gross:
            raise ValueError(f"{name} ficaria de graça (desconto igual ao valor). Para dar a peça sem cobrança, use Brindes no menu Mais.")

    async def _validate_refs(self, sale_data, tenant_id: int) -> None:
        """customer_id, product_id e variant_id do corpo precisam ser da loja (e a variacao do produto)."""
        from sqlalchemy import select as _sel
        from app.models.product_variant import ProductVariant as _PV

        if sale_data.customer_id:
            if not await self.customer_repo.get(self.db, sale_data.customer_id, tenant_id=tenant_id):
                raise ValueError("Cliente não encontrado")
        for item in sale_data.items:
            product = await self.product_repo.get(self.db, item.product_id, tenant_id=tenant_id)
            if not product:
                raise ValueError(f"Produto {item.product_id} não encontrado")
            self._check_line_discount(product.name, item)
            if item.variant_id:
                ok = (await self.db.execute(
                    _sel(_PV.id).where(
                        _PV.id == item.variant_id,
                        _PV.product_id == item.product_id,
                        _PV.tenant_id == tenant_id,
                    )
                )).scalar_one_or_none()
                if ok is None:
                    raise ValueError(f"Variação {item.variant_id} não encontrada para o produto {item.product_id}")

    async def _find_by_key(self, key: str, tenant_id: int, fingerprint: str | None = None) -> Optional[Sale]:
        """Venda criada com esta chave nas últimas 24 h (chave mais velha é liberada e pode ser usada de novo)."""
        from datetime import timedelta, timezone
        from sqlalchemy.orm import selectinload
        from app.models.product import Product

        old = (await self.db.execute(
            select(Sale).where(Sale.tenant_id == tenant_id, Sale.idempotency_key == key)
        )).scalars().first()
        if old is None:
            return None
        created = old.created_at
        if created is not None and created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        if created is not None and datetime.now(timezone.utc) - created > timedelta(hours=24):
            old.idempotency_key = None
            await self.db.flush()
            return None
        if fingerprint and old.idempotency_hash and old.idempotency_hash != fingerprint:
            raise IdempotencyConflictError("Esta chave já foi usada em outra venda (com conteúdo diferente). Gere uma chave nova para esta venda.")
        result = await self.db.execute(
            select(Sale).options(
                selectinload(Sale.items).selectinload(SaleItem.product).selectinload(Product.variants),
                selectinload(Sale.payments), selectinload(Sale.customer), selectinload(Sale.seller),
            ).where(Sale.id == old.id).execution_options(populate_existing=True)
        )
        return result.scalar_one()

    async def find_replay(self, key: str, tenant_id: int, sale_data=None) -> Optional[Sale]:
        """Usado pela API quando a restrição única barra uma corrida: devolve a venda que ganhou."""
        sale = await self._find_by_key(key, tenant_id, request_fingerprint(sale_data) if sale_data is not None else None)
        if sale is not None:
            sale._idempotent_replay = True
        return sale

    async def create_sale(
        self,
        sale_data: SaleCreate,
        seller_id: int,
        *,
        tenant_id: int,
        keep_pending: bool = False,
        gift_user=None,
        reserved_sources: Optional[List[List[dict]]] = None,
        commit: bool = True,
        sale_number_prefix: str = "VENDA",
        loyalty_note: Optional[str] = None,
        check_line_price_floor: bool = True,
        can_use_voucher: bool = False,
    ) -> Sale:
        """
        Cria uma venda completa com validações e movimentação de estoque.

        `reserved_sources` (uma lista de fontes FIFO por item, na ordem de `sale_data.items`) é o caminho do envio
        condicional: as peças JÁ saíram do estoque quando o envio foi montado, então aqui não se confere nem se baixa
        estoque de novo, só se usa o custo das fontes que o envio guardou. Todo o resto (desconto por forma, várias
        formas, parcelas, crediário, pontos, troco, piso de preço, fidelidade) é o mesmo código da venda do PDV.
        `commit=False` deixa a venda gravada só na transação de quem chamou (o condicional fecha envio e venda juntos).
        `check_line_price_floor=False` pula só a conferência "preço da peça abaixo do custo" (o condicional vende pelo preço
        combinado quando o envio saiu); o piso de um DESCONTO dado agora continua valendo.

        Processo:
        1. Validar estoque disponível para TODOS os itens
        2. Calcular valores (subtotal, descontos, total)
        3. Validar pagamentos
        4. Criar Sale
        5. Criar SaleItems
        6. Criar Payments
        7. Criar StockMovements e atualizar Inventory
        8. Atualizar fidelidade do cliente
        9. Finalizar venda
        
        Args:
            sale_data: Dados da venda
            seller_id: ID do vendedor
            tenant_id: ID do tenant
            
        Returns:
            Sale: Venda criada e finalizada
            
        Raises:
            ValueError: Se validações falharem (estoque, pagamento, etc)
        """
        try:
            if reserved_sources is not None and len(reserved_sources) != len(sale_data.items):
                raise ValueError("Peças reservadas não conferem com os itens da venda.")
            # Trava as variações da venda (ordem fixa) antes de ler o saldo: dois pedidos pela mesma peça se enfileiram
            # (no condicional quem chama já travou o envio e as variações)
            if reserved_sources is None:
                await lock_stock(
                    self.db,
                    variant_ids=[i.variant_id for i in sale_data.items] + [g.variant_id for g in sale_data.gifts],
                    product_ids=[i.product_id for i in sale_data.items if not i.variant_id],
                )
            # Idempotência: a mesma chave na mesma loja em 24 h devolve a venda que já existe (sem baixar estoque de novo).
            # A consulta fica DEPOIS da trava das variações: o segundo pedido espera o primeiro terminar e então a encontra.
            key = getattr(sale_data, "client_request_id", None)
            fp = request_fingerprint(sale_data) if key else None
            if key:
                existing = await self._find_by_key(key, tenant_id, fp)
                if existing is not None:
                    await self.db.rollback()  # solta as travas (nada foi alterado) e recarrega limpo
                    existing = await self._find_by_key(key, tenant_id, fp)
                    if existing is not None:
                        existing._idempotent_replay = True
                        return existing
            await self._validate_refs(sale_data, tenant_id)
            # 1. Validar estoque disponível via FIFO (entry_items) para TODOS os itens
            print(f" Validando estoque para {len(sale_data.items)} itens...")
            for item in (sale_data.items if reserved_sources is None else []):
                # Verificar disponibilidade via FIFOService (usa entry_items)
                availability = await self.fifo_service.check_availability(
                    product_id=item.product_id,
                    quantity=item.quantity,
                    variant_id=item.variant_id,
                    tenant_id=tenant_id,
                )
                
                if not availability["available"]:
                    product = await self.product_repo.get(self.db, item.product_id, tenant_id=tenant_id)
                    product_name = product.name if product else f"ID {item.product_id}"
                    if item.variant_id:
                        product_name += f" (variante {item.variant_id})"
                    raise ValueError(
                        f"Estoque insuficiente para {product_name}. "
                        f"Disponível: {availability['total_available']}, Solicitado: {item.quantity}"
                    )
            
            # 2. Calcular valores
            print(" Calculando valores...")
            subtotal = Decimal('0')
            for item in sale_data.items:
                item_subtotal = (
                    Decimal(str(item.unit_price)) * item.quantity
                ) - Decimal(str(item.discount_amount))
                subtotal += item_subtotal
            
            # 2.1. Aplicar desconto por forma de pagamento (se configurado)
            # MESMA regra do app (checkout): o desconto da forma de pagamento só vale com UMA forma de pagamento (pontos de
            # fidelidade não contam como forma) e é calculado sobre o que sobrou DEPOIS do desconto das peças e do
            # desconto manual. Se o servidor calculasse diferente, o app cobraria um valor e o servidor esperaria outro
            # (venda recusada no PIX/cartão, ou diferença virando "troco" no dinheiro).
            payment_discount_amount = Decimal('0')
            real_payments = [p for p in sale_data.payments if getattr(p.payment_method, 'value', p.payment_method) != 'loyalty_points']
            if len(real_payments) == 1:
                pay_method = getattr(real_payments[0].payment_method, 'value', real_payments[0].payment_method)
                manual_discount = Decimal(str(sale_data.discount_amount or 0))
                base_for_payment_discount = max(Decimal('0'), subtotal - manual_discount)
                print(f" Verificando desconto para forma de pagamento: {pay_method}")
                discount_service = PaymentDiscountService(self.db)
                try:
                    discount_calc = await discount_service.calculate_discount(
                        tenant_id=tenant_id,
                        payment_method=pay_method,
                        amount=base_for_payment_discount
                    )
                    payment_discount_amount = discount_calc.discount_amount
                    if payment_discount_amount > 0:
                        print(f"   Desconto aplicado: {discount_calc.discount_percentage}% = R$ {payment_discount_amount:.2f}")
                except Exception as e:
                    print(f"   Erro ao calcular desconto: {e}")
                    # Continua sem desconto se houver erro
            
            # Tudo em centavos, como a pessoa vê na tela: preço com mais casas (ex.: 99,996) ou desconto com fração
            # deixava o total com milésimos e o pagamento de R$ 100,00 "passava do total" por 0,004.
            cent = Decimal('0.01')
            subtotal = subtotal.quantize(cent, ROUND_HALF_UP)
            payment_discount_amount = payment_discount_amount.quantize(cent, ROUND_HALF_UP)
            discount_amount = Decimal(str(sale_data.discount_amount or 0)).quantize(cent, ROUND_HALF_UP) + payment_discount_amount
            tax_amount = Decimal(str(sale_data.tax_amount or 0)).quantize(cent, ROUND_HALF_UP)
            total_amount = (subtotal - discount_amount + tax_amount).quantize(cent, ROUND_HALF_UP)
            
            if total_amount <= 0:
                raise ValueError("Venda sem valor. Para dar um brinde, o fluxo próprio ainda está em construção.")

            # 3. Validar pagamentos
            print(" Validando pagamentos...")
            pay_amounts = [Decimal(str(p.amount)).quantize(cent, ROUND_HALF_UP) for p in sale_data.payments]
            payments_total = sum(pay_amounts, Decimal('0'))
            # Diferença de no máximo 1 centavo é arredondamento (o app calcula com ponto flutuante): ajusta o último pagamento
            if pay_amounts and payments_total != total_amount and abs(payments_total - total_amount) <= cent:
                pay_amounts[-1] -= payments_total - total_amount
                payments_total = total_amount
            
            if payments_total < total_amount:
                raise ValueError(
                    f"Pagamento insuficiente. "
                    f"Total: R$ {total_amount:.2f}, Pago: R$ {payments_total:.2f}, "
                    f"Faltam: R$ {(total_amount - payments_total):.2f}"
                )
            
            # 3.0 Crediário: precisa de cliente e não tem troco (o valor é o que ela vai dever)
            if any(getattr(p.payment_method, 'value', p.payment_method) == 'on_account' for p in sale_data.payments):
                if not sale_data.customer_id:
                    raise ValueError("Venda no crediário precisa de cliente: escolha a cliente antes de finalizar.")
                if payments_total > total_amount:
                    raise ValueError("No crediário o valor não pode passar do total da venda.")

            # 3.0b Vale-compras (prêmio da loja): só o administrador usa (quem chama diz em `can_use_voucher`), o motivo é obrigatório
            #      e o vale não passa do total (não existe troco de vale). Não entra dinheiro: o valor vira custo no Resultado do Mês.
            voucher_idx = [i for i, p in enumerate(sale_data.payments) if getattr(p.payment_method, 'value', p.payment_method) == 'voucher']
            voucher_paid = sum((pay_amounts[i] for i in voucher_idx), Decimal('0'))
            if voucher_idx:
                if not can_use_voucher:
                    raise ValueError("Só o administrador usa o Vale-compras, e só na venda do balcão.")
                if any(len((sale_data.payments[i].payment_reference or '').strip()) < 3 for i in voucher_idx):
                    raise ValueError("Informe o motivo do Vale-compras (por exemplo: sorteio de dezembro).")
                if voucher_paid > total_amount:
                    raise ValueError(f"O Vale-compras (R$ {voucher_paid:.2f}) não pode passar do total da venda (R$ {total_amount:.2f}).")

            # 3.1 Troco: pago acima do total só existe em dinheiro, e o pagamento gravado é o que ficou na loja
            #     (o app manda o valor RECEBIDO; antes o troco ficava gravado como pagamento)
            excess = payments_total - total_amount
            if excess > 0:
                cash_idx = [i for i, p in enumerate(sale_data.payments) if getattr(p.payment_method, 'value', p.payment_method) == 'cash']
                if sum((pay_amounts[i] for i in cash_idx), Decimal('0')) < excess:
                    raise ValueError(
                        f"O valor pago (R$ {payments_total:.2f}) passa do total da venda (R$ {total_amount:.2f}). "
                        "Troco só existe em dinheiro: ajuste os valores do cartão ou PIX."
                    )
                for i in reversed(cash_idx):
                    tira = min(pay_amounts[i], excess)
                    pay_amounts[i] -= tira
                    excess -= tira

            # 4. Gerar número da venda — milissegundos + 3 chars aleatórios evitam colisão
            import secrets
            _ts = now_brazil().strftime('%Y%m%d%H%M%S%f')[:17]  # até milissegundos (17 chars)
            _sfx = secrets.token_hex(2)[:3].upper()              # ex: "A3F"
            sale_number = f"{sale_number_prefix}-{_ts}-{_sfx}"
            
            # 5. Criar Sale
            print(f" Criando venda {sale_number}...")
            sale_dict = {
                'sale_number': sale_number,
                'customer_id': sale_data.customer_id,
                'seller_id': seller_id,
                'status': SaleStatus.PENDING.value,
                'subtotal': float(subtotal),
                'discount_amount': float(discount_amount),
                'tax_amount': float(tax_amount),
                'total_amount': float(total_amount),
                'payment_method': sale_data.payment_method.value,
                'payment_reference': sale_data.payments[0].payment_reference if sale_data.payments else None,
                'loyalty_points_used': float(getattr(sale_data, 'loyalty_points_used', 0) or 0),
                'loyalty_points_earned': 0,  # Calculado depois
                'notes': sale_data.notes,
                'idempotency_key': key,
                'idempotency_hash': fp,
                'tenant_id': tenant_id,  # Multi-tenancy
                'is_active': True
            }
            
            sale = Sale(**sale_dict)
            self.db.add(sale)
            await self.db.flush()  # Para obter o ID
            
            # 6. Criar SaleItems
            print(f" Criando {len(sale_data.items)} itens da venda...")
            # Piso de preço: o desconto da venda inteira (manual + forma de pagamento) é rateado entre as linhas para conferir,
            # linha a linha, que nenhuma peça sai por menos do que custou (o custo só se sabe depois do FIFO, abaixo).
            # Regra (Victor, 23/11/2026): o desconto da PEÇA é conferido peça a peça; o desconto GERAL é conferido contra a
            # venda inteira (peças líquidas - desconto geral >= custo de todas as peças). Uma peça pode ficar "abaixo" no rateio
            # do desconto geral se as outras compensam.
            sale_goods_net = Decimal('0')
            sale_goods_cost = Decimal('0')
            created_lines: list = []   # (SaleItem, valor líquido da linha, custo da linha) para dividir o desconto geral
            for line_idx, item_data in enumerate(sale_data.items):
                item_subtotal = (
                    Decimal(str(item_data.unit_price)) * item_data.quantity
                ) - Decimal(str(item_data.discount_amount))
                
                #  FIFO: Processar venda e obter fontes (de quais entradas saiu)
                _fifo_label = f"variante {item_data.variant_id}" if item_data.variant_id else f"produto {item_data.product_id}"
                if reserved_sources is not None:
                    fifo_sources = reserved_sources[line_idx]   # já saiu do estoque no envio: só usa as fontes (custo)
                else:
                    print(f"    Processando FIFO para {_fifo_label}...")
                    try:
                        fifo_sources = await self.fifo_service.process_sale(
                            product_id=item_data.product_id,
                            quantity=item_data.quantity,
                            variant_id=item_data.variant_id,
                            tenant_id=tenant_id,
                        )
                        print(f"    FIFO processado: {len(fifo_sources)} fonte(s)")
                    except ValueError as fifo_error:
                        print(f"    Erro FIFO: {str(fifo_error)}")
                        raise ValueError(
                            f"Erro ao processar FIFO para {_fifo_label}: {str(fifo_error)}"
                        )
                
                # Calcular custo unitário médio ponderado a partir das fontes FIFO
                # unit_cost = SUM(quantity_taken * unit_cost) / total_quantity
                total_cost = sum(
                    Decimal(str(source['quantity_taken'])) * Decimal(str(source['unit_cost']))
                    for source in fifo_sources
                )
                unit_cost = total_cost / item_data.quantity if item_data.quantity > 0 else Decimal('0')

                # Nunca abaixo do custo (e 100% de desconto já foi recusado: é brinde). A transação inteira desfaz.
                if check_line_price_floor and is_below_cost(item_subtotal, total_cost):
                    prod = await self.product_repo.get(self.db, item_data.product_id, tenant_id=tenant_id)
                    raise ValueError(below_cost_message(
                        prod.name if prod else f"Produto {item_data.product_id}", item_data.quantity, item_subtotal,
                        has_discount=bool(Decimal(str(item_data.discount_amount or 0))),
                    ))
                sale_goods_net += item_subtotal
                sale_goods_cost += total_cost
                
                # Criar SaleItem com rastreabilidade FIFO
                sale_item = SaleItem(
                    sale_id=sale.id,
                    product_id=item_data.product_id,
                    variant_id=item_data.variant_id,
                    quantity=item_data.quantity,
                    unit_price=float(item_data.unit_price),
                    unit_cost=float(unit_cost),  #  Custo unitário médio ponderado
                    subtotal=float(item_subtotal),
                    discount_amount=float(item_data.discount_amount),
                    sale_sources={"sources": fifo_sources},  #  Salvar fontes FIFO
                    tenant_id=tenant_id,
                    is_active=True
                )
                self.db.add(sale_item)
                created_lines.append((sale_item, item_subtotal, total_cost))

            if discount_amount > 0 and is_below_cost(sale_goods_net - discount_amount, sale_goods_cost):
                raise ValueError(below_cost_sale_message(sale_goods_net - discount_amount, discount_amount))
            # Desconto geral dividido para todas as peças ficarem com o mesmo lucro (nenhuma abaixo do custo)
            shares = allocate_same_margin([n for _, n, _ in created_lines], [c for _, _, c in created_lines], discount_amount)
            for (si, _n, _c), share in zip(created_lines, shares):
                si.sale_discount_share = share
            
            await self.db.flush()
            
            # 7. Criar Payments
            print(f" Criando {len(sale_data.payments)} pagamentos...")
            for payment_data, paid in zip(sale_data.payments, pay_amounts):
                if paid <= 0:
                    continue  # dinheiro que era só troco
                payment = Payment(
                    sale_id=sale.id,
                    amount=float(paid),
                    payment_method=payment_data.payment_method.value,
                    payment_reference=payment_data.payment_reference,
                    installments=payment_data.installments if payment_data.installments else 1,
                    status='confirmed',  # PaymentCreate no tem status, sempre confirmar
                    notes=None,  # PaymentCreate no tem notes
                    tenant_id=tenant_id,
                    is_active=True
                )
                self.db.add(payment)
                if payment_data.payment_method.value == 'on_account':
                    await ReceivableService(self.db).create_for_sale(
                        tenant_id=tenant_id, sale_id=sale.id, customer_id=sale_data.customer_id, amount=paid,
                        installments=payment_data.installments or 1, first_due_date=payment_data.first_due_date,
                        interval_days=payment_data.interval_days, created_by=None,
                    )
            
            await self.db.flush()
            
            # 8. Atualizar fidelidade do cliente
            # Nota: Movimentao de estoque agora  feita pelo FIFOService.process_sale()
            # no sendo mais necessrio chamar inventory_repo.remove_stock()
            loyalty_points_earned = Decimal('0')
            # parte da compra paga com pontos (cashback): vira desconto e NÃO gera ponto novo
            points_paid = sum(
                (paid for pd, paid in zip(sale_data.payments, pay_amounts) if pd.payment_method.value == 'loyalty_points' and paid > 0),
                Decimal('0'),
            )
            if points_paid > 0 and not sale_data.customer_id:
                raise ValueError("Para pagar com pontos, escolha a cliente da venda.")
            if sale_data.customer_id:
                customer = await self.customer_repo.get(self.db, sale_data.customer_id, tenant_id=tenant_id)
                if customer:
                    loyalty = LoyaltyService(self.db)
                    if points_paid > 0:
                        used = await loyalty.redeem_amount(customer, sale.id, points_paid, tenant_id)
                        sale.loyalty_points_used = float(used)
                    # pontos só sobre o que a cliente pagou de fato: a parte em pontos e a em Vale-compras (prêmio) não geram ponto novo
                    loyalty_points_earned = await loyalty.earn(
                        customer, sale.id, max(Decimal('0'), total_amount - points_paid - voucher_paid), tenant_id, note=loyalty_note)

                    customer.total_spent = float(Decimal(str(customer.total_spent)) + total_amount)
                    customer.total_purchases = customer.total_purchases + 1

            # 10. Finalizar venda
            print(" Finalizando venda...")
            if not keep_pending:
                sale.status = SaleStatus.COMPLETED.value
            sale.loyalty_points_earned = float(loyalty_points_earned)

            # Brindes da venda: saem do estoque pelo custo (FIFO) na MESMA transação da venda. Se faltar peça, nada é gravado.
            gift_product_ids = set()
            gift_obj = None
            if sale_data.gifts:
                if gift_user is None:
                    raise ValueError("Só administrador ou gerente dá brinde na venda.")
                from app.services.gift_service import GiftError, GiftService
                try:
                    gift_obj, gift_product_ids = await GiftService(self.db).create_in_sale(tenant_id, gift_user, {
                        "items": [{"variant_id": g.variant_id, "quantity": g.quantity} for g in sale_data.gifts],
                        "reason_type": "with_sale", "customer_id": sale_data.customer_id,
                        "recipient_name": f"Cliente da venda {sale_number}", "related_sale_id": sale.id})
                except GiftError as ge:
                    raise ValueError(str(ge))

            if not commit:
                # quem chamou fecha a transação (condicional: envio, estoque que voltou e venda juntos) e sincroniza o estoque
                await self.db.flush()
                return sale

            await self.db.commit()

            if not keep_pending:
                from app.core.dashboard_cache import invalidate_dashboard_cache
                invalidate_dashboard_cache(tenant_id)

            # Rebuild incremental de inventário ANTES do reload final
            # (rebuild pode fazer commit próprio, o que expiraria os objetos se feito depois)
            inv_sync = InventoryService(self.db)
            affected_product_ids = {item.product_id for item in sale_data.items if item.product_id} | set(gift_product_ids)
            for pid in affected_product_ids:
                try:
                    delta = await inv_sync.rebuild_product_from_fifo(pid, tenant_id=tenant_id)
                    print(f"  [Inventory Sync] Produto {pid}: fifo={delta['fifo_sum']} inv={delta['inventory_quantity']} created={delta['created']} updated={delta['updated']}")
                except Exception as sync_err:
                    # Não bloquear venda por falha de sync – logar e continuar
                    print(f"  [Inventory Sync] Falha ao sincronizar produto {pid}: {sync_err}")

            # Recarregar venda com todos os relacionamentos após todos os commits
            from sqlalchemy import select
            from sqlalchemy.orm import selectinload
            from app.models.product import Product
            from app.models.product_variant import ProductVariant

            result = await self.db.execute(
                select(Sale)
                .options(
                    selectinload(Sale.items).selectinload(SaleItem.product).selectinload(Product.variants),
                    selectinload(Sale.payments),
                    selectinload(Sale.customer),
                    selectinload(Sale.seller)
                )
                .where(Sale.id == sale.id)
            )
            sale = result.scalar_one()
            
            print(f" Venda {sale_number} criada com sucesso!")
            return sale
            
        except Exception as e:
            print(f" Erro ao criar venda: {str(e)}")
            await self.db.rollback()
            raise e
    
    async def cancel_sale(
        self,
        sale_id: int,
        reason: str,
        user_id: int,
        *,
        tenant_id: int,
    ) -> Sale:
        """
        Cancela uma venda e reverte estoque.
        
        Args:
            sale_id: ID da venda
            reason: Motivo do cancelamento
            user_id: ID do usuário que está cancelando
            tenant_id: ID do tenant
            
        Returns:
            Sale: Venda cancelada
            
        Raises:
            ValueError: Se venda não encontrada ou já cancelada
        """
        try:
            # Trava a venda e as variações dela antes de ler: cancelar e devolver ao mesmo tempo se enfileiram
            await lock_stock(self.db, sale_ids=[sale_id])
            _rows = (await self.db.execute(
                select(SaleItem.variant_id, SaleItem.product_id).where(SaleItem.sale_id == sale_id, SaleItem.tenant_id == tenant_id)
            )).all()
            await lock_stock(
                self.db,
                variant_ids=[r[0] for r in _rows],
                product_ids=[r[1] for r in _rows if not r[0]],
            )
            sale = await self.sale_repo.get(self.db, sale_id, tenant_id=tenant_id)
            if not sale:
                raise SaleNotFoundError(f"Venda {sale_id} não encontrada")

            if sale.status == SaleStatus.CANCELLED.value:
                raise ValueError("Venda já está cancelada")

            # Venda que já teve devolução ou troca não é cancelada: o cancelamento apaga a venda inteira das contas,
            # inclusive o crédito que pagou a peça da troca (a cliente ficaria com a peça nova quase de graça).
            # O que sobrou da venda volta pela Devolução, que acerta estoque, dinheiro, pontos e total gasto.
            from app.models.sale_return import SaleReturn as _SR
            _has_return = (await self.db.execute(select(func.count(_SR.id)).where(
                _SR.sale_id == sale.id, _SR.status == "completed", _SR.is_active == True,  # noqa: E712
            ))).scalar() or 0
            if _has_return:
                raise ValueError(
                    "Esta venda já teve devolução ou troca e não pode ser cancelada. "
                    "Para desfazer o que sobrou, use Devolução nas peças restantes."
                )
            
            # Crediário: as parcelas em aberto somem junto; com parcela já recebida, recusa (usar Devolução)
            await ReceivableService(self.db).cancel_for_sale(sale.id)

            print(f" Cancelando venda {sale.sale_number}...")
            
            # 1. Reverter estoque usando FIFO
            print(" Revertendo estoque via FIFO...")
            # Buscar itens da venda atravs de refresh com relationships
            await self.db.refresh(sale, ['items'])
            
            for item in sale.items:
                #  FIFO: Reverter usando as fontes salvas no sale_sources
                if item.sale_sources and 'sources' in item.sale_sources:
                    print(f"    Revertendo FIFO para produto {item.product_id}...")
                    try:
                        await self.fifo_service.reverse_sale(
                            sources=item.sale_sources['sources']
                        )
                        print(f"    FIFO revertido com sucesso")
                    except ValueError as fifo_error:
                        print(f"    Erro ao reverter FIFO: {str(fifo_error)}")
                        raise ValueError(
                            f"Erro ao reverter FIFO para produto {item.product_id}: {str(fifo_error)}"
                        )
                else:
                    # Fallback: venda antiga sem FIFO tracking
                    print(f"    Item {item.id} sem sale_sources, usando mtodo legado")
                    inventory = await self.inventory_repo.get_by_product(item.product_id, tenant_id=tenant_id)
                    if inventory:
                        await self.inventory_repo.add_stock(
                            inventory.id,
                            quantity=item.quantity,
                            movement_type=MovementType.RETURN,
                            reference_id=f"CANCEL-{sale.sale_number}",
                            notes=f"Cancelamento da venda {sale.sale_number}. Motivo: {reason}"
                        )
            
            # Coleta product_ids enquanto items ainda estão carregados (antes do commit)
            affected_product_ids = {item.product_id for item in sale.items if item.product_id}

            # 2. Reverter pontos de fidelidade
            if sale.customer_id:
                print(" Revertendo pontos de fidelidade...")
                customer = await self.customer_repo.get(self.db, sale.customer_id, tenant_id=tenant_id)
                if customer:
                    # Devolução já tirou do total gasto o que voltou e estornou a parte proporcional dos pontos:
                    # o cancelamento tira só o que sobrou (antes estornava tudo de novo).
                    from app.models.sale_return import SaleReturn
                    refunded = Decimal(str((await self.db.execute(
                        select(func.coalesce(func.sum(SaleReturn.total_refund), 0)).where(
                            SaleReturn.sale_id == sale.id, SaleReturn.status == "completed", SaleReturn.is_active == True,  # noqa: E712
                        ))).scalar() or 0))
                    total = Decimal(str(sale.total_amount or 0))
                    still = max(Decimal('0'), total - refunded)
                    share = (still / total) if total > 0 else Decimal('0')
                    is_exchange = (await self.db.execute(
                        select(func.count(SaleReturn.id)).where(SaleReturn.exchange_sale_id == sale.id))).scalar() or 0
                    # tira os pontos que sobraram desta compra e devolve os que a cliente tinha usado para pagar
                    loyalty = LoyaltyService(self.db)
                    await loyalty.revoke(customer, sale.id, Decimal(str(sale.loyalty_points_earned or 0)) * share, tenant_id,
                                         note="Venda cancelada")
                    await loyalty.restore(customer, sale.id, Decimal(str(sale.loyalty_points_used or 0)) * share, tenant_id,
                                          note="Venda cancelada: pontos usados voltaram")

                    new_total_spent = Decimal(str(customer.total_spent)) - still

                    # venda de troca não contou como compra nova
                    new_total_purchases = customer.total_purchases if is_exchange else max(0, customer.total_purchases - 1)
                    
                    # Atualizar customer com atribuio direta
                    customer.total_spent = float(max(0, new_total_spent))
                    customer.total_purchases = new_total_purchases
            
            # 3. Atualizar status da venda
            sale.status = SaleStatus.CANCELLED.value
            sale.notes = f"{sale.notes or ''}\n[CANCELADA] {reason}".strip()

            await self.db.commit()
            await self.db.refresh(sale)
            from app.core.dashboard_cache import invalidate_dashboard_cache
            invalidate_dashboard_cache(tenant_id)  # início e relatórios mostram o cancelamento na hora

            # 4. Recalcular inventory table a partir do FIFO para produtos afetados
            inv_sync = InventoryService(self.db)
            for pid in affected_product_ids:
                try:
                    delta = await inv_sync.rebuild_product_from_fifo(pid, tenant_id=tenant_id)
                    print(f"  [Inventory Sync] Produto {pid}: fifo={delta['fifo_sum']} inv={delta['inventory_quantity']}")
                except Exception as sync_err:
                    print(f"  [Inventory Sync] Falha ao sincronizar produto {pid}: {sync_err}")

            # Recarregar venda com todos os relacionamentos necessários para o
            # response schema — refresh() simples não popula relationships
            # lazy em modo async, causando MissingGreenlet na serialização
            # (mesmo padrão usado em create_sale).
            from sqlalchemy.orm import selectinload
            from app.models.product import Product

            result = await self.db.execute(
                select(Sale)
                .options(
                    selectinload(Sale.items).selectinload(SaleItem.product).selectinload(Product.variants),
                    selectinload(Sale.payments),
                    selectinload(Sale.customer),
                    selectinload(Sale.seller)
                )
                .where(Sale.id == sale.id)
            )
            sale = result.scalar_one()

            print(f" Venda {sale.sale_number} cancelada com sucesso!")
            return sale

        except Exception as e:
            print(f" Erro ao cancelar venda: {str(e)}")
            await self.db.rollback()
            raise e
    
    async def get_sale(self, sale_id: int, *, tenant_id: int) -> Optional[Sale]:
        """
        Busca uma venda por ID com relacionamentos.
        
        Args:
            sale_id: ID da venda
            tenant_id: ID do tenant
            
        Returns:
            Optional[Sale]: Venda encontrada ou None
        """
        return await self.sale_repo.get(self.db, sale_id, tenant_id=tenant_id)
    
    async def get_sale_by_number(self, sale_number: str, *, tenant_id: int | None = None) -> Optional[Sale]:
        """
        Busca uma venda pelo nmero.
        
        Args:
            sale_number: Nmero da venda
            tenant_id: ID do tenant
            
        Returns:
            Optional[Sale]: Venda encontrada ou None
        """
        return await self.sale_repo.get_by_sale_number(sale_number, tenant_id=tenant_id)
    
    async def list_sales(
        self,
        skip: int = 0,
        limit: int = 100,
        status: Optional[SaleStatus] = None,
        customer_id: Optional[int] = None,
        seller_id: Optional[int] = None,
        *,
        tenant_id: int | None = None,
    ) -> List[Sale]:
        """
        Lista vendas com filtros.
        
        Args:
            skip: Nmero de registros para pular
            limit: Nmero mximo de registros
            status: Filtrar por status
            customer_id: Filtrar por cliente
            seller_id: Filtrar por vendedor
            tenant_id: ID do tenant
            
        Returns:
            List[Sale]: Lista de vendas
        """
        if customer_id:
            return await self.sale_repo.get_by_customer(customer_id, tenant_id=tenant_id)
        
        if seller_id:
            return await self.sale_repo.get_by_seller(seller_id, tenant_id=tenant_id)
        
        return await self.sale_repo.get_multi(skip=skip, limit=limit, tenant_id=tenant_id)
    
    async def get_daily_report(self, date: datetime = None, *, tenant_id: int | None = None) -> Dict:
        """
        Gera relatrio de vendas do dia.
        
        Args:
            date: Data do relatrio (padro: hoje)
            tenant_id: ID do tenant
            
        Returns:
            Dict: Relatrio com totais e estatsticas
        """
        if date is None:
            from app.core.timezone import today_brazil
            date = today_brazil()   # dia da loja (o servidor roda em UTC)
        else:
            date = date.date() if isinstance(date, datetime) else date
        
        # Total do dia
        daily_total = await self.sale_repo.get_daily_total(date, tenant_id=tenant_id)
        
        # Vendas do perodo
        sales = await self.sale_repo.get_by_date_range(date, date, tenant_id=tenant_id)
        
        # Estatsticas
        completed_sales = [s for s in sales if s.status == SaleStatus.COMPLETED.value]
        cancelled_sales = [s for s in sales if s.status == SaleStatus.CANCELLED.value]
        
        return {
            'date': date.isoformat(),
            'total_sales': len(sales),
            'completed_sales': len(completed_sales),
            'cancelled_sales': len(cancelled_sales),
            'total_revenue': float(daily_total or 0),
            'average_ticket': (
                float(daily_total / len(completed_sales)) 
                if completed_sales and daily_total 
                else 0
            )
        }
    
    async def get_sales_report(
        self,
        start_date: datetime,
        end_date: datetime,
        *,
        tenant_id: int | None = None,
    ) -> Dict:
        """
        Gera relatrio de vendas por perodo.
        
        Args:
            start_date: Data inicial
            end_date: Data final
            tenant_id: ID do tenant
            
        Returns:
            Dict: Relatrio com estatsticas completas
        """
        return await self.sale_repo.get_sales_report(
            start_date.date() if isinstance(start_date, datetime) else start_date,
            end_date.date() if isinstance(end_date, datetime) else end_date,
            tenant_id=tenant_id,
        )
    
    async def get_top_products(self, limit: int = 10, *, tenant_id: int | None = None) -> List[Dict]:
        """
        Lista produtos mais vendidos.
        
        Args:
            limit: Nmero de produtos
            tenant_id: ID do tenant
            
        Returns:
            List[Dict]: Lista de produtos com quantidades
        """
        return await self.sale_repo.get_top_products(limit, tenant_id=tenant_id)
    
    async def get_daily_total(self, date: datetime = None, *, tenant_id: int | None = None) -> Decimal:
        """
        Total de vendas do dia.
        
        Args:
            date: Data para consulta (padro: hoje)
            tenant_id: ID do tenant
            
        Returns:
            Decimal: Total de vendas
        """
        if date is None:
            from app.core.timezone import today_brazil
            date = today_brazil()   # dia da loja (o servidor roda em UTC)
        else:
            date = date.date() if isinstance(date, datetime) else date
        
        total = await self.sale_repo.get_daily_total(date, tenant_id=tenant_id)
        return Decimal(str(total)) if total else Decimal('0')
    
    async def get_sales_by_period(
        self,
        start_date: datetime,
        end_date: datetime,
        include_relationships: bool = True,
        *,
        tenant_id: int | None = None,
    ) -> List[Sale]:
        """
        Vendas por perodo.
        
        Args:
            start_date: Data inicial
            end_date: Data final
            include_relationships: Se deve incluir items e payments
            tenant_id: ID do tenant
            
        Returns:
            List[Sale]: Lista de vendas do perodo
        """
        start = start_date.date() if isinstance(start_date, datetime) else start_date
        end = end_date.date() if isinstance(end_date, datetime) else end_date
        
        return await self.sale_repo.get_by_date_range(
            start, end, include_relationships, tenant_id=tenant_id
        )


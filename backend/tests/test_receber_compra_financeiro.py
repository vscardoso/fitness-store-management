"""Receber compra (POST /stock-entries/receive) e o Financeiro: de onde saiu o dinheiro, FIFO e saldo das contas.

Cada conta aqui é feita à parte, com os números escritos na mão (sem reaproveitar a fórmula do servidor):
compra de R$ 216,00 em peças (3 x R$ 22 + 5 x R$ 30), desconto de R$ 10 do fornecedor, frete R$ 25,50.
Sai da conta R$ 206,00 (frete NÃO sai: tem a própria conta); o estoque e o custo FIFO acompanham.
"""
import uuid
from datetime import date
from types import SimpleNamespace
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.models.entry_item import EntryItem
from app.models.stock_entry import StockEntry
from tests.test_compra_abate_conta import _loja, _saldo
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)
from tests.test_troca import _vender

pytestmark = pytest.mark.asyncio
FIN = "/api/v1/finance"
REC = "/api/v1/stock-entries/receive"


async def _cat(client, h) -> int:
    r = await client.get("/api/v1/categories/", headers=h)
    assert r.status_code == 200, r.text
    return (r.json()["items"] if isinstance(r.json(), dict) else r.json())[0]["id"]


def _compra(cat, pid, vid, **extra):
    """3 peças do produto que já existe (1 da variação existente + 2 Rosa M) a R$ 22 e 5 peças novas de outro fornecedor a R$ 30."""
    base = {
        "client_request_id": str(uuid.uuid4()), "entry_date": date.today().isoformat(), "supplier": {"name": "Fornecedor A"},
        "freight": "25,50", "supplier_discounts": [{"supplier": {"name": "Rua 25"}, "amount": "10"}],
        "items": [
            {"product_id": pid, "unit_cost": "22", "lines": [{"variant_id": vid, "quantity": 1}, {"color": "Rosa", "size": "M", "quantity": 2}]},
            {"new_product": {"name": f"Conjunto Fin {uuid.uuid4().hex[:6]}", "category_id": cat, "base_price": "90"},
             "supplier": {"name": "Rua 25"}, "unit_cost": "30",
             "lines": [{"color": "Preto", "size": "P", "quantity": 2}, {"color": "Preto", "size": "M", "quantity": 3}]},
        ],
    }
    base.update(extra)
    return base


async def _pend(client, h):
    return (await client.get(f"{FIN}/purchases-pending", headers=h)).json()


async def _contas(client, h):
    return (await client.get(f"{FIN}/accounts", headers=h)).json()


async def test_compra_paga_do_banco_tira_so_a_mercadoria_menos_o_desconto(test_client, async_session, test_user):
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    pend0 = await _pend(test_client, h)
    r = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=nu))
    assert r.status_code == 201, r.text
    entry_id = r.json()["entry_id"]
    assert r.json()["total_cost"] == 216.0                                   # 3 x 22 + 5 x 30, antes do desconto
    n = await _saldo(test_client, h, "Nubank")
    assert n["breakdown"]["purchases_paid"] == 206.0                         # mercadoria: 216 - desconto 10
    assert n["balance"] == 1000.0 - 206.0 - 25.50                             # + despesas da compra (25,50) da mesma conta
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 150.0                    # a outra conta não mexe
    pend1 = await _pend(test_client, h)
    assert pend1["count"] == pend0["count"] and entry_id not in [e["id"] for e in pend1["entries"]]   # já tem conta
    e = (await async_session.execute(select(StockEntry).where(StockEntry.id == entry_id))).scalar_one()
    assert e.paid_account_id == nu and e.paid_outside is False


async def test_mesmo_envio_repetido_nao_cobra_duas_vezes(test_client, async_session, test_user):
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    corpo = _compra(cat, p.id, va.id, paid_account_id=nu)
    a = await test_client.post(REC, headers=h, json=corpo)
    b = await test_client.post(REC, headers=h, json=corpo)                   # resposta perdida: o app reenvia o MESMO pedido
    assert a.status_code == 201 and b.status_code == 201, (a.text, b.text)
    assert b.json()["replay"] is True and b.json()["entry_id"] == a.json()["entry_id"]
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 206.0 - 25.50   # cobrou uma vez só (mercadoria + despesas)
    async_session.expire_all()
    n = (await async_session.execute(select(func.count()).select_from(StockEntry).where(StockEntry.id == a.json()["entry_id"]))).scalar()
    assert n == 1


async def test_sem_conta_cai_em_compras_sem_conta_e_nao_mexe_no_saldo(test_client, async_session, test_user):
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    pend0 = await _pend(test_client, h)
    r = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id))
    assert r.status_code == 201, r.text
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0
    pend1 = await _pend(test_client, h)
    assert pend1["count"] == pend0["count"] + 1 and r.json()["entry_id"] in [e["id"] for e in pend1["entries"]]
    # depois diz de onde saiu: o saldo cai pelo mesmo valor do caminho com conta
    r2 = await test_client.post(f"{FIN}/purchases-pay", headers=h, json={"entry_ids": [r.json()["entry_id"]], "account_id": nu})
    assert r2.status_code == 200, r2.text
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 206.0


async def test_pago_por_fora_nao_tira_de_conta_e_sai_da_lista(test_client, async_session, test_user):
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    pend0 = await _pend(test_client, h)
    r = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_outside=True))
    assert r.status_code == 201, r.text
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0
    assert (await _pend(test_client, h))["count"] == pend0["count"]


async def test_gaveta_sem_saldo_recusa_e_nada_fica_gravado(test_client, async_session, test_user):
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)     # gaveta com R$ 150,00
    cat = await _cat(test_client, h)
    antes = (await async_session.execute(select(func.count()).select_from(StockEntry))).scalar()
    itens_antes = (await async_session.execute(select(func.count()).select_from(EntryItem))).scalar()
    r = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=gaveta))   # 206 > 150
    assert r.status_code == 400 and "A gaveta tem R$ 150,00" in r.text and "R$ 206,00" in r.text, r.text
    async_session.expire_all()
    assert (await async_session.execute(select(func.count()).select_from(StockEntry))).scalar() == antes
    assert (await async_session.execute(select(func.count()).select_from(EntryItem))).scalar() == itens_antes
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 150.0


async def test_gaveta_primeiro_e_o_resto_do_banco(test_client, async_session, test_user):
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    r = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=nu, paid_with_cash=True))
    assert r.status_code == 201, r.text
    # 206 de mercadoria: a gaveta paga os 150 que tem e o banco paga os 56 que faltam
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 0.0
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 56.0 - 25.50   # despesas da compra saem do banco escolhido
    e = (await async_session.execute(select(StockEntry).where(StockEntry.id == r.json()["entry_id"]))).scalar_one()
    assert e.paid_account_id == nu and Decimal(str(e.paid_cash_amount)) == Decimal("150.00")


async def test_conta_que_nao_e_banco_ou_gaveta_e_recusada(test_client, async_session, test_user):
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    contas = await _contas(test_client, h)
    maq = next(a for a in contas["accounts"] if a["kind"] == "card")
    r = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=maq["id"]))
    assert r.status_code == 400, r.text
    r = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=99999999))
    assert r.status_code in (400, 404), r.text


async def test_fifo_da_compra_ate_a_venda_e_o_dinheiro_entra_na_conta(test_client, async_session, test_user):
    """Duas compras da MESMA peça com custos diferentes (R$ 20 e depois R$ 30); a venda de 3 gasta primeiro a mais antiga."""
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    nome = f"Top FIFO {uuid.uuid4().hex[:6]}"

    def _uma(custo, qtd, ref):
        return {"client_request_id": str(uuid.uuid4()), "entry_date": date.today().isoformat(), "supplier": {"name": "Fornecedor F"},
                "paid_account_id": nu,
                "items": [({"new_product": {"name": nome, "category_id": cat, "base_price": "80"}} if ref is None else {"product_id": ref}) |
                          {"unit_cost": custo, "lines": [{"color": "Preto", "size": "M", "quantity": qtd}]}]}

    r1 = await test_client.post(REC, headers=h, json=_uma("20", 2, None))
    assert r1.status_code == 201, r1.text
    pid, vid = r1.json()["items"][0]["product_id"], r1.json()["items"][0]["variant_id"]
    r2 = await test_client.post(REC, headers=h, json=_uma("30", 2, pid))
    assert r2.status_code == 201, r2.text
    assert r2.json()["items"][0]["variant_id"] == vid                         # mesma peça, nova camada FIFO
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 40.0 - 60.0

    sale_id, _ = await _vender(test_client, h, SimpleNamespace(id=pid), SimpleNamespace(id=vid), 3, "80.00")   # em dinheiro: R$ 240
    async_session.expire_all()
    camadas = (await async_session.execute(select(EntryItem.unit_cost, EntryItem.quantity_received, EntryItem.quantity_remaining)
                                           .where(EntryItem.variant_id == vid).order_by(EntryItem.id))).all()
    assert [(float(c), int(q), int(rem)) for c, q, rem in camadas] == [(20.0, 2, 0), (30.0, 2, 1)]   # a velha zerou, a nova sobrou 1
    from app.models.sale import SaleItem
    fontes = (await async_session.execute(select(SaleItem.sale_sources).where(SaleItem.sale_id == sale_id))).scalars().all()
    custo = sum(Decimal(str(s["quantity_taken"])) * Decimal(str(s["unit_cost"])) for src in fontes for s in src["sources"])
    assert custo == Decimal("70")                                             # duas peças a R$ 20 e uma a R$ 30, pelas camadas
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 150.0 + 240.0       # a venda em dinheiro entra na gaveta
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 100.0      # e as compras seguem pagas pelo banco


async def test_resultado_traz_os_produtos_que_nasceram_para_subir_a_foto(test_client, async_session, test_user):
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    corpo = _compra(cat, p.id, va.id)
    nome = corpo["items"][1]["new_product"]["name"]
    r = await test_client.post(REC, headers=h, json=corpo)
    assert r.status_code == 201, r.text
    nasceu = r.json()["new_products"]
    assert [x["name"] for x in nasceu] == [nome] and isinstance(nasceu[0]["id"], int)
    assert nasceu[0]["id"] in [i["product_id"] for i in r.json()["items"]]
    r2 = await test_client.post(REC, headers=h, json=corpo)               # reenvio: não nasce nada de novo
    assert r2.json()["replay"] is True and r2.json().get("new_products", []) == []


async def test_tamanhos_da_loja_vem_das_variacoes_e_ficam_para_a_proxima(test_client, async_session, test_user):
    """Um tamanho digitado uma vez ("300 ML") passa a ser opção para sempre: a lista sai das variações da loja, normalizada e em ordem."""
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    antes = (await test_client.get("/api/v1/product-variants/sizes", headers=h)).json()
    assert "300 ML" not in antes
    corpo = {"client_request_id": str(uuid.uuid4()), "entry_date": date.today().isoformat(), "supplier": {"name": "Fornecedora Perfumes"},
             "items": [{"new_product": {"name": f"Perfume Tam {uuid.uuid4().hex[:5]}", "category_id": cat, "base_price": "99"}, "unit_cost": "40",
                        "lines": [{"size": "300ml", "quantity": 1}, {"size": "30 ml", "quantity": 2}, {"size": "100 ML", "quantity": 1}]}]}
    r = await test_client.post(REC, headers=h, json=corpo)
    assert r.status_code == 201, r.text
    depois = (await test_client.get("/api/v1/product-variants/sizes", headers=h)).json()
    assert {"30 ML", "100 ML", "300 ML"} <= set(depois)
    assert depois.index("30 ML") < depois.index("100 ML") < depois.index("300 ML")        # pelo volume, não pelo texto
    assert len(depois) == len(set(depois))                                                 # sem repetir


def _uma_peca(cat, nome, custo="20", qtd=2, **extra):
    corpo = {"client_request_id": str(uuid.uuid4()), "entry_date": date.today().isoformat(), "supplier": {"name": "Arabe"},
             "items": [{"new_product": {"name": nome, "category_id": cat, "base_price": "80"}, "unit_cost": custo,
                        "lines": [{"color": "Preto", "size": "30 ML", "quantity": qtd}]}]}
    corpo.update(extra)
    return corpo


async def test_lancar_numa_entrada_que_ja_existe_nao_abre_outra_e_a_conta_acompanha(test_client, async_session, test_user):
    """O 2º perfume da mesma viagem entra na MESMA entrada: um só código, total e itens somados, etiquetas ligadas a ela, e o saldo
    da conta que pagou a entrada cai pelo valor que entrou (calculado pela entrada, sem lançar nada à parte)."""
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    r1 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume Um {uuid.uuid4().hex[:4]}", "20", 2, paid_account_id=nu))   # 40
    assert r1.status_code == 201, r1.text
    entry_id = r1.json()["entry_id"]
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 40.0
    n_entradas = (await async_session.execute(select(func.count()).select_from(StockEntry))).scalar()

    r2 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume Dois {uuid.uuid4().hex[:4]}", "25", 3, entry_id=entry_id))   # +75
    assert r2.status_code == 201, r2.text
    assert r2.json()["entry_id"] == entry_id and r2.json()["entry_code"] == r1.json()["entry_code"]
    assert r2.json()["total_cost"] == 40.0 + 75.0 and len(r2.json()["items"]) == 2 and r2.json()["total_pieces"] == 5
    async_session.expire_all()
    assert (await async_session.execute(select(func.count()).select_from(StockEntry))).scalar() == n_entradas      # NÃO abriu outra entrada
    itens = (await async_session.execute(select(EntryItem.entry_id, EntryItem.quantity_received, EntryItem.unit_cost).where(EntryItem.entry_id == entry_id))).all()
    assert sorted((int(q), float(c)) for _, q, c in itens) == [(2, 20.0), (3, 25.0)]
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 115.0                                      # a mesma conta pagou o total
    assert entry_id not in [e["id"] for e in (await _pend(test_client, h))["entries"]]                       # continua com conta, não vira "sem conta"

    # reenvio do MESMO pedido (resposta perdida): não soma de novo
    corpo = _uma_peca(cat, f"Perfume Tres {uuid.uuid4().hex[:4]}", "10", 1, entry_id=entry_id)
    a = await test_client.post(REC, headers=h, json=corpo)
    b = await test_client.post(REC, headers=h, json=corpo)
    assert a.status_code == 201 and b.status_code == 201 and b.json()["replay"] is True
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 125.0


async def test_entrada_existente_recusa_dinheiro_no_pedido_entrada_de_outro_tipo_e_entrada_que_nao_existe(test_client, async_session, test_user):
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    r1 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume A {uuid.uuid4().hex[:4]}", "20", 1))
    entry_id = r1.json()["entry_id"]
    r = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume B {uuid.uuid4().hex[:4]}", entry_id=entry_id, paid_account_id=nu))
    assert r.status_code == 400 and "continua saindo da conta dela" in r.text, r.text
    r = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume C {uuid.uuid4().hex[:4]}", entry_id=99999999))
    assert r.status_code == 400 and "não encontrada" in r.text, r.text


async def test_entrada_existente_paga_pela_gaveta_nao_deixa_a_gaveta_negativa(test_client, async_session, test_user):
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)     # gaveta R$ 150
    cat = await _cat(test_client, h)
    r1 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume G1 {uuid.uuid4().hex[:4]}", "50", 2, paid_account_id=gaveta))   # 100 da gaveta
    assert r1.status_code == 201, r1.text
    entry_id = r1.json()["entry_id"]
    itens_antes = (await async_session.execute(select(func.count()).select_from(EntryItem))).scalar()
    r2 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume G2 {uuid.uuid4().hex[:4]}", "50", 2, entry_id=entry_id))     # +100: a gaveta só tem 50
    assert r2.status_code == 400, r2.text
    async_session.expire_all()
    assert (await async_session.execute(select(func.count()).select_from(EntryItem))).scalar() == itens_antes      # nada ficou gravado
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 50.0


async def test_entrada_existente_com_gaveta_primeiro_paga_o_valor_novo_pela_gaveta_e_o_resto_pelo_banco(test_client, async_session, test_user):
    """Entrada paga pelo banco; o 2º perfume entra nela e a gaveta (R$ 150) paga primeiro o que for novo."""
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    r1 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume GP1 {uuid.uuid4().hex[:4]}", "20", 2, paid_account_id=nu))   # 40 do banco
    entry_id = r1.json()["entry_id"]
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 960.0 and (await _saldo(test_client, h, "Gaveta"))["balance"] == 150.0
    r2 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume GP2 {uuid.uuid4().hex[:4]}", "25", 3, entry_id=entry_id, paid_with_cash=True))   # +75
    assert r2.status_code == 201, r2.text
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 75.0       # a gaveta pagou os 75 novos
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 960.0       # o banco não pagou de novo
    # a gaveta só tem 75: outra peça de 100 paga 75 pela gaveta e 25 pelo banco
    r3 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume GP3 {uuid.uuid4().hex[:4]}", "50", 2, entry_id=entry_id, paid_with_cash=True))
    assert r3.status_code == 201, r3.text
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 0.0
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 960.0 - 25.0
    assert (await test_client.get(f"{FIN}/closings/{date.today().year}/{date.today().month}", headers=h)).json()["check_ok"] is True


async def test_gaveta_primeiro_em_entrada_sem_conta_e_recusado(test_client, async_session, test_user):
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    r1 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume SC1 {uuid.uuid4().hex[:4]}", "20", 1))        # sem conta
    r2 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume SC2 {uuid.uuid4().hex[:4]}", "20", 1, entry_id=r1.json()["entry_id"], paid_with_cash=True))
    assert r2.status_code == 400 and "ainda não tem conta" in r2.text, r2.text


async def test_tamanho_criado_fica_guardado_na_hora_sem_precisar_lancar_compra(test_client, async_session, test_user):
    """"Outro tamanho" grava no banco AGORA: aparece na lista sem nenhuma peça cadastrada, normalizado, sem repetir, e só da própria loja."""
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    antes = (await test_client.get("/api/v1/product-variants/sizes", headers=h)).json()
    assert "75 ML" not in antes
    r = await test_client.post("/api/v1/product-variants/sizes", headers=h, json={"name": "75ml"})
    assert r.status_code == 201 and r.json() == "75 ML", r.text
    again = await test_client.post("/api/v1/product-variants/sizes", headers=h, json={"name": " 75  ML "})   # repetir não dá erro
    assert again.status_code == 201 and again.json() == "75 ML"
    depois = (await test_client.get("/api/v1/product-variants/sizes", headers=h)).json()
    assert depois.count("75 ML") == 1 and "75 ML" in depois                      # guardado sem nenhuma compra
    assert (await test_client.post("/api/v1/product-variants/sizes", headers=h, json={"name": "  "})).status_code == 400
    assert (await test_client.post("/api/v1/product-variants/sizes", headers=h, json={"name": "X" * 40})).status_code == 400
    from app.models.custom_size import CustomSize
    linhas = (await async_session.execute(select(CustomSize.name, CustomSize.tenant_id))).all()
    assert [n for n, _ in linhas].count("75 ML") == 1


async def test_lista_de_entradas_continua_abrindo_depois_de_lancar_em_entrada_existente(test_client, async_session, test_user):
    """Caso real (01/12/2026): "Em qual entrada?" vazio. A lista (GET /stock-entries/) tem que abrir e trazer a entrada."""
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    r1 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume LS1 {uuid.uuid4().hex[:4]}", "20", 2, paid_account_id=nu))
    entry_id = r1.json()["entry_id"]
    r2 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume LS2 {uuid.uuid4().hex[:4]}", "25", 1, entry_id=entry_id, paid_with_cash=True))
    assert r2.status_code == 201, r2.text
    lst = await test_client.get("/api/v1/stock-entries/", headers=h, params={"limit": 30})
    assert lst.status_code == 200, lst.text
    assert entry_id in [e["id"] for e in lst.json()]
    # a loja real tem muitas entradas que não são compra (ajuste, devolução ao fornecedor...): mais novas que a compra,
    # elas tomavam as 30 vagas da lista geral e a tela "Em qual entrada?" ficava vazia
    t_id = (await async_session.execute(select(StockEntry.tenant_id).where(StockEntry.id == entry_id))).scalar_one()
    from datetime import timedelta
    from app.models.stock_entry import EntryType
    for i in range(35):
        async_session.add(StockEntry(entry_code=f"AJUSTE-{uuid.uuid4().hex[:8]}", entry_date=date.today() + timedelta(days=1),
                                     entry_type=EntryType.ADJUSTMENT, supplier_name="Ajuste", total_cost=0, tenant_id=t_id, is_active=True))
    await async_session.commit()
    geral = (await test_client.get("/api/v1/stock-entries/", headers=h, params={"limit": 30})).json()
    ch = await test_client.get("/api/v1/stock-entries/purchase-choices", headers=h)
    assert ch.status_code == 200, ch.text
    ids = [e["id"] for e in ch.json()]
    assert entry_id in ids                                                   # a compra aparece mesmo com 35 ajustes mais novos
    assert all(e["entry_type"] in ("local", "online") for e in ch.json())
    alvo = next(e for e in ch.json() if e["id"] == entry_id)
    assert alvo["supplier_name"] == "Arabe" and alvo["paid_account_id"] == nu and alvo["total_cost"] == 65.0


async def test_muitos_lancamentos_na_mesma_entrada_nao_derrubam_a_lista(test_client, async_session, test_user):
    """Caso real (01/12/2026): cada lançamento grava "[compra:<id>]" na observação; com ~20 a observação passou de 1000
    letras e GET /stock-entries/ dava 500 (a tela Entradas e a "Em qual entrada?" ficavam sem nada)."""
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    r1 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume MX {uuid.uuid4().hex[:4]}", "20", 1, paid_account_id=nu))
    entry_id = r1.json()["entry_id"]
    for i in range(25):
        r = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume MX{i} {uuid.uuid4().hex[:4]}", "20", 1, entry_id=entry_id))
        assert r.status_code == 201, r.text
    bruto = (await async_session.execute(select(StockEntry.notes).where(StockEntry.id == entry_id))).scalar_one()
    assert len(bruto) > 1000                                                   # as marcas continuam no banco (anti-duplicado)
    lst = await test_client.get("/api/v1/stock-entries/", headers=h, params={"limit": 30})
    assert lst.status_code == 200, lst.text[:300]
    e = next(x for x in lst.json() if x["id"] == entry_id)
    assert not e["notes"] or "[compra:" not in e["notes"]                       # a tela não mostra as marcas internas
    one = await test_client.get(f"/api/v1/stock-entries/{entry_id}", headers=h)
    assert one.status_code == 200, one.text[:300]
    # repetir um envio antigo continua sem lançar de novo
    rep = await test_client.post(REC, headers=h, json={**_uma_peca(cat, "Perfume Repetido Teste", "20", 1, entry_id=entry_id), "client_request_id": bruto.split("[compra:")[1].split("]")[0]})
    assert rep.status_code == 201 and rep.json()["replay"] is True



async def test_despesas_da_compra_saem_da_conta_escolhida_ou_de_nenhuma(test_client, async_session, test_user):
    """Caso real (01/12/2026): R$ 841 de passagem e alimentação lançados na compra não abateram do banco."""
    from app.models.expense import Expense
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)
    # 1) despesas pela GAVETA, mercadoria pelo banco
    r = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=nu, freight_account_id=gaveta))
    assert r.status_code == 201, r.text
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 150.0 - 25.50
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 206.0
    exp = (await async_session.execute(select(Expense).where(Expense.stock_entry_id == r.json()["entry_id"]))).scalar_one()
    assert exp.account_id == gaveta and exp.description == "Despesas da compra"
    # 2) despesas pagas por fora: não tira de conta nenhuma
    r2 = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=nu, freight_outside=True))
    assert r2.status_code == 201, r2.text
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 150.0 - 25.50
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 206.0 - 206.0
    # 3) gaveta não fica negativa: despesa maior que a gaveta é recusada e nada fica gravado
    antes = (await _saldo(test_client, h, "Nubank"))["balance"]
    r3 = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=nu, freight_account_id=gaveta, freight="500"))
    assert r3.status_code == 400 and "negativ" in r3.text.lower(), r3.text
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == antes
    # 4) entrada que já existe: as despesas saem da conta dela
    r4 = await test_client.post(REC, headers=h, json=_uma_peca(cat, f"Perfume DS {uuid.uuid4().hex[:4]}", "20", 1, entry_id=r.json()["entry_id"], freight="10"))
    assert r4.status_code == 201, r4.text
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == antes - 20.0 - 10.0


async def test_despesas_da_compra_gaveta_mais_banco(test_client, async_session, test_user):
    """Despesas pela gaveta E por um banco (igual ao "banco + Caixa" da mercadoria): a gaveta paga o que tiver e o banco o resto."""
    from app.models.expense import Expense
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    cat = await _cat(test_client, h)

    async def despesas(entry_id):
        rows = (await async_session.execute(select(Expense).where(Expense.stock_entry_id == entry_id).order_by(Expense.id))).scalars().all()
        return {e.account_id: float(e.amount) for e in rows}, len(rows)

    # A) despesas de 100 cabem na gaveta (tem 150): uma despesa só, na gaveta; o banco paga só a mercadoria
    a = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=nu, freight="100", freight_account_id=nu, freight_with_cash=True))
    assert a.status_code == 201, a.text
    assert await despesas(a.json()["entry_id"]) == ({gaveta: 100.0}, 1)
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 50.0
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 206.0
    # B) despesas de 200 e a gaveta só tem 50: gaveta paga 50 e o Nubank 150 (duas despesas que somam 200)
    b = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=nu, freight="200", freight_account_id=nu, freight_with_cash=True))
    assert b.status_code == 201, b.text
    por_conta, n = await despesas(b.json()["entry_id"])
    assert por_conta == {gaveta: 50.0, nu: 150.0} and n == 2 and sum(por_conta.values()) == 200.0
    # com duas linhas, cada uma diz de qual conta saiu (antes as duas apareciam com o mesmo nome)
    nomes = [e.description for e in (await async_session.execute(select(Expense).where(Expense.stock_entry_id == b.json()["entry_id"]).order_by(Expense.id))).scalars().all()]
    assert nomes == ["Despesas da compra (Gaveta)", "Despesas da compra (Nubank)"], nomes
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 0.0
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 206.0 - 206.0 - 150.0
    # C) gaveta zerada: tudo no banco, uma despesa só, sem linha de R$ 0
    c = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=nu, freight="30", freight_account_id=nu, freight_with_cash=True))
    assert c.status_code == 201, c.text
    assert await despesas(c.json()["entry_id"]) == ({nu: 30.0}, 1)
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == 1000.0 - 206.0 * 3 - 150.0 - 30.0
    antes = (await _saldo(test_client, h, "Nubank"))["balance"]
    # D) gaveta mais banco só vale com banco: pedir com a própria gaveta é recusado e nada fica gravado
    d = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=nu, freight="30", freight_account_id=gaveta, freight_with_cash=True))
    assert d.status_code == 400 and "banco" in d.text.lower(), d.text
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == antes
    # E) "não saiu das contas do app" ganha de gaveta mais banco: nenhuma conta mexe
    e = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=nu, freight="40", freight_outside=True, freight_with_cash=True))
    assert e.status_code == 201, e.text
    assert await despesas(e.json()["entry_id"]) == ({None: 40.0}, 1)
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == antes - 206.0


async def test_corrigir_pago_com_da_despesa_da_compra(test_client, async_session, test_user):
    """A despesa da compra lançada sem conta ganha a conta pela correção; mexer em banco pede motivo; gaveta não fica negativa."""
    from app.models.expense import Expense
    from tests.test_financeiro import _so_um_admin
    h, p, va, vb, gaveta, nu = await _loja(test_client, async_session, test_user)
    t_id = (await async_session.execute(select(StockEntry.tenant_id).limit(1))).scalar()
    await _so_um_admin(async_session, t_id, test_user)
    cat = await _cat(test_client, h)
    r = await test_client.post(REC, headers=h, json=_compra(cat, p.id, va.id, paid_account_id=nu, freight_outside=True, freight="841"))
    assert r.status_code == 201, r.text
    exp = (await async_session.execute(select(Expense).where(Expense.stock_entry_id == r.json()["entry_id"]))).scalar_one()
    assert exp.account_id is None
    base = (await _saldo(test_client, h, "Nubank"))["balance"]
    url = f"/api/v1/expenses/{exp.id}"
    sem_motivo = await test_client.put(url, headers=h, json={"account_id": nu})
    assert sem_motivo.status_code == 400 and "motivo" in sem_motivo.text
    ok = await test_client.put(url, headers=h, params={"reason": "Passagem e alimentação da viagem pagas no Nubank"}, json={"account_id": nu})
    assert ok.status_code == 200, ok.text
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == base - 841.0
    # tirar a conta do banco também pede motivo
    tirar = await test_client.put(url, headers=h, json={"account_id": None})
    assert tirar.status_code == 400 and "motivo" in tirar.text
    # trocar para a gaveta (150) com 841: ficaria negativa, recusa e nada muda
    gav = await test_client.put(url, headers=h, params={"reason": "Na verdade foi pago com o dinheiro da gaveta"}, json={"account_id": gaveta})
    assert gav.status_code == 400 and "negativa" in gav.text, gav.text
    assert (await _saldo(test_client, h, "Nubank"))["balance"] == base - 841.0
    assert (await _saldo(test_client, h, "Gaveta"))["balance"] == 150.0

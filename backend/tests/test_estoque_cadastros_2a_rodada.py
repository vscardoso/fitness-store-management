"""2ª rodada da auditoria, estoque e cadastros: dado pessoal no Histórico, lucro previsto da entrada, devolução ao fornecedor."""
import json
from decimal import Decimal as D

import pytest
from sqlalchemy import select

from app.models.audit_log import AuditLog
from app.models.stock_entry import StockEntry
from tests.test_desconto_fornecedor import _entrada_dois_fornecedores
from tests.test_historico_auditoria import _loja, _tenant_de_verdade  # noqa: F401
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)
from tests.test_troca import _vender
from types import SimpleNamespace

pytestmark = pytest.mark.asyncio
API = "/api/v1"
PESSOAL = {"full_name": "Joana Prado Conceição", "phone": "34991234567", "email": "joana.prado@exemplo.com.br",
           "document_number": "52998224725", "birth_date": "1990-05-10", "address": "Rua das Acácias Amarelas",
           "neighborhood": "Jardim Finotti", "city": "Uberlândia", "state": "MG", "zip_code": "38408100"}
SEGREDOS = ["Joana", "991234567", "99123-4567", "joana.prado", "52998224725", "529.982", "1990-05-10", "Acácias", "Finotti", "38408100"]


async def _detalhes(db, tenant_id):
    db.expire_all()
    return (await db.execute(select(AuditLog.action, AuditLog.detail).where(AuditLog.tenant_id == tenant_id))).all()


async def test_historico_do_cadastro_guarda_os_campos_e_nao_os_valores(test_client, async_session):
    t_id, _, h = await _loja(test_client, async_session)
    r = await test_client.post(f"{API}/customers/", headers=h, json=PESSOAL)
    assert r.status_code == 201, r.text
    d = json.loads(next(d for a, d in await _detalhes(async_session, t_id) if a == "ROTA_POST_CUSTOMERS"))
    assert d["corpo"]["full_name"] == PESSOAL["full_name"]                         # a dona ainda sabe quem foi cadastrada
    assert set(d["corpo"]["campos"]) >= {"phone", "document_number", "address"}
    texto = json.dumps(d, ensure_ascii=False)
    assert not [s for s in SEGREDOS[1:] if s in texto], texto


async def test_anonimizar_limpa_tambem_o_historico_antigo(test_client, async_session):
    t_id, admin, h = await _loja(test_client, async_session)
    cid = (await test_client.post(f"{API}/customers/", headers=h, json=PESSOAL)).json()["id"]
    outra = {**PESSOAL, "full_name": "Marta Outra Pessoa", "phone": "34988887777", "email": "marta@exemplo.com.br", "document_number": "11144477735",
             "address": "Travessa dos Ipês", "neighborhood": "Centro", "zip_code": "38400000", "birth_date": "1985-01-02"}
    oid = (await test_client.post(f"{API}/customers/", headers=h, json=outra)).json()["id"]
    # registros como os que já existem em produção: corpo inteiro, e um envio com o endereço
    def velho(action, entity, corpo, eid=None, ascii_=False):
        async_session.add(AuditLog(tenant_id=t_id, user_id=admin.id, user_email=admin.email, action=action, entity=entity, entity_id=eid,
                                   detail=json.dumps({"corpo": corpo, "rota": "/x"}, ensure_ascii=ascii_)))
    velho("ROTA_POST_CUSTOMERS", "customers", PESSOAL)
    velho("ROTA_POST_CUSTOMERS", "customers", outra)
    velho("ROTA_POST_CONDITIONAL_SHIPMENTS", "conditional-shipments", {"customer_id": cid, "shipping_address": "Rua das Acácias Amarelas, 45", "deadline_value": 7})
    velho("ROTA_POST_CONDITIONAL_SHIPMENTS", "conditional-shipments", {"customer_id": oid, "shipping_address": "Rua da Marta, 9"})
    velho("SALE_CREATED", "sale", {"observacao": "entregar para Joana Prado Conceição no (34) 99123-4567"}, ascii_=True)
    await async_session.commit()

    r = await test_client.post(f"{API}/customers/{cid}/anonymize", headers=h, json={"confirmacao": "ANONIMIZAR"})
    assert r.status_code == 200, r.text
    linhas = await _detalhes(async_session, t_id)
    sobrou = [(a, d) for a, d in linhas if d and any(s in json.dumps(json.loads(d), ensure_ascii=False) for s in SEGREDOS)]
    assert not sobrou, sobrou
    assert sum(a == "ROTA_POST_CUSTOMERS" for a, _ in linhas) == 4                 # a linha continua, só o dado saiu
    tudo = " ".join(json.dumps(json.loads(d), ensure_ascii=False) for _, d in linhas if d)
    assert "Marta Outra Pessoa" in tudo and "Rua da Marta, 9" in tudo and "Travessa dos Ipês" in tudo and "34988887777" in tudo   # outra cliente intacta
    # e pela tela do Histórico
    tela = (await test_client.get(f"{API}/audit/?limit=100", headers=h)).text
    assert "Joana" not in tela and "Acácias" not in tela


async def test_lucro_previsto_nao_conta_peca_que_voltou_ao_fornecedor(test_client, async_session, test_user):
    ids, h = await _entrada_dois_fornecedores(async_session, test_user)
    async def a():
        return (await test_client.get(f"{API}/stock-entries/{ids.entry}/analytics", headers=h)).json()
    antes = await a()
    assert antes["potential_profit_total"] == antes["projected_profit_if_all_sold"]
    assert antes["potential_revenue_total"] == sum(i["quantity_received"] * i["sell_price"] for i in antes["items"])
    preco_b = next(i["sell_price"] for i in antes["items"] if i["item_id"] == ids.ib)
    r = await test_client.post(f"{API}/supplier-returns/", headers=h, json={"entry_item_id": ids.ib, "quantity": 2, "reason": "Condicional"})
    assert r.status_code == 201, r.text
    # vende 3 de B por R$ 7 a menos que o preço de hoje: vale o que entrou de verdade
    sale_id, _ = await _vender(test_client, h, SimpleNamespace(id=ids.p), SimpleNamespace(id=ids.vb), 3, str(D(str(preco_b)) - 7))
    depois = await a()
    assert depois["total_quantity_sold"] == 3 and depois["total_quantity_without_sale"] == 2
    assert round(antes["potential_revenue_total"] - depois["potential_revenue_total"], 2) == round(2 * preco_b + 3 * 7, 2)
    assert depois["potential_profit_total"] == depois["projected_profit_if_all_sold"]            # um lucro só na tela
    assert round(depois["potential_revenue_total"] - depois["total_investment"], 2) == round(depois["potential_profit_total"], 2)


async def test_devolucao_diz_de_qual_peca_e_a_troca_fica_no_nome_de_quem_trocou(test_client, async_session, test_user):
    ids, h = await _entrada_dois_fornecedores(async_session, test_user)
    total = lambda: test_client.get(f"{API}/stock-entries/stats", headers=h)
    invest = (await total()).json()["total_invested"]
    sr = (await test_client.post(f"{API}/supplier-returns/", headers=h, json={"entry_item_id": ids.ib, "quantity": 2, "reason": "Condicional"})).json()
    lista = (await test_client.get(f"{API}/supplier-returns/", headers=h)).json()
    meu = next(x for x in lista if x["id"] == sr["id"])
    entrada = (await async_session.execute(select(StockEntry).where(StockEntry.id == ids.entry))).scalar_one()
    assert meu["product_name"] and meu["entry_code"] == entrada.entry_code and meu["supplier_name"]
    assert ids.sb != entrada.supplier_id, "o cenário precisa de peça de um fornecedor que não é o da entrada"
    r = await test_client.post(f"{API}/supplier-returns/{sr['id']}/resolve", headers=h, json={"outcome": "exchanged"})
    assert r.status_code == 200, r.text
    async_session.expire_all()
    from app.models.entry_item import EntryItem
    novo = (await async_session.execute(select(EntryItem).where(EntryItem.id == r.json()["replacement_entry_item_id"]))).scalar_one()
    ent = (await async_session.execute(select(StockEntry).where(StockEntry.id == novo.entry_id))).scalar_one()
    assert ent.supplier_id == ids.sb and ent.supplier_name == meu["supplier_name"]
    assert (await total()).json()["total_invested"] == invest                      # troca não é compra nova

"""Financeiro: implantação da loja em andamento (tudo ou nada), saldo de cada conta calculado na hora, transferências,
contas a pagar, despesa paga por uma conta, papéis e isolamento entre lojas."""
from datetime import date, datetime, timedelta

import pytest
from sqlalchemy import select, update

from app.core.security import create_access_token, get_password_hash
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse: limpa a loja 1 depois de cada teste)
from tests.test_troca import _cenario, _vender

MOTIVO_BANCO = "Conferi no extrato do banco e o lançamento estava errado"

pytestmark = pytest.mark.asyncio
API = "/api/v1/finance"


async def _zerar_implantacao(db, t_id):
    """A loja 1 é reaproveitada entre testes: começa sempre sem financeiro implantado."""
    from app.models.store import Store
    await db.execute(update(Store).where(Store.id == t_id).values(finance_start_date=None))
    await db.commit()


async def _so_um_admin(db, t_id, user):
    """Mudança em banco com mais de um administrador vira PEDIDO de aprovação (202). Os testes que apagam transferência ou mexem em saldo
    esperam o caso de uma loja com um administrador só (vale na hora, com o motivo registrado); a loja 1 é reaproveitada e pode ter outros."""
    from app.models.user import User, UserRole
    await db.execute(update(User).where(User.tenant_id == t_id, User.role == UserRole.ADMIN, User.id != user.id).values(is_active=False))
    await db.commit()


async def _implantar(client, h, **extra):
    body = {"start_date": date.today().isoformat(), "cash_balance": "150.00", "card_balance": "300.00",
            "banks": [{"name": "Nubank", "balance": "1000.00", "receives_pix": True}, {"name": "Itaú", "balance": "-50.00"}],
            "payables": [{"description": "Boleto fornecedor Brás", "amount": "800.00", "due_date": (date.today() + timedelta(days=5)).isoformat()},
                         {"description": "Aluguel", "amount": "1200.00", "due_date": (date.today() - timedelta(days=2)).isoformat()}]}
    body.update(extra)
    return await client.post(f"{API}/setup", headers=h, json=body)


def _conta(d, nome):
    return next(a for a in d["accounts"] if a["name"] == nome)


async def _pagar_com(client, h, p, v, metodo, valor):
    r = await client.post("/api/v1/sales/", headers=h, json={
        "payment_method": metodo, "items": [{"product_id": p.id, "variant_id": v.id, "quantity": 1, "unit_price": valor}],
        "payments": [{"amount": valor, "payment_method": metodo}]})
    assert r.status_code in (200, 201), r.text
    return r.json()


async def test_implantacao_tudo_ou_nada_e_so_uma_vez(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _zerar_implantacao(async_session, t_id)
    assert (await test_client.get(f"{API}/accounts", headers=h)).json()["started"] is False
    # uma conta a pagar ruim recusa TUDO: nada de conta nem data de corte gravada
    r = await _implantar(test_client, h, payables=[{"description": "Ok", "amount": "10", "due_date": "2026-12-01"},
                                                    {"description": "Sem valor", "amount": "0", "due_date": "2026-12-01"}])
    assert r.status_code == 400 and "Conta 2" in r.json()["detail"]
    d = (await test_client.get(f"{API}/accounts", headers=h)).json()
    assert d["started"] is False and d["accounts"] == []
    assert (await test_client.get(f"{API}/payables", headers=h)).json()["items"] == []
    for ruim, trecho in (({"start_date": "2999-01-01"}, "futuro"), ({"cash_balance": "-1"}, "negativo"),
                         ({"banks": [{"name": ""}]}, "nome"), ({"banks": [{"name": "A", "receives_pix": True}, {"name": "B", "receives_pix": True}]}, "UM banco")):
        r = await _implantar(test_client, h, **ruim)
        assert r.status_code == 400 and trecho in r.json()["detail"], (ruim, r.text)
    r = await _implantar(test_client, h)
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["started"] is True and [a["name"] for a in d["accounts"]] == ["Gaveta", "Maquininha a receber", "Nubank", "Itaú"]
    assert _conta(d, "Gaveta")["balance"] == 150.0 and _conta(d, "Itaú")["balance"] == -50.0   # banco pode estar negativo
    assert _conta(d, "Nubank")["receives_pix"] is True and d["total"] == 1400.0
    pg = (await test_client.get(f"{API}/payables", headers=h)).json()
    assert pg["open_total"] == 2000.0 and pg["overdue_total"] == 1200.0 and pg["overdue_count"] == 1
    assert all(x["origin"] == "implantacao" for x in pg["items"])
    r = await _implantar(test_client, h)
    assert r.status_code == 409 and "já foi implantado" in r.json()["detail"]


async def test_vendas_devolucoes_e_caixa_caem_na_conta_certa(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, custo=20)
    await _zerar_implantacao(async_session, t_id)
    # venda de ontem (antes do corte) não entra
    antiga, _ = await _vender(test_client, h, p, va, 1, "100.00")
    from app.models.sale import Payment
    await async_session.execute(update(Payment).where(Payment.sale_id == antiga).values(created_at=datetime.utcnow() - timedelta(days=2)))
    await async_session.commit()
    assert (await _implantar(test_client, h, banks=[{"name": "Nubank", "balance": "0"}], payables=[])).status_code == 200
    sale_id, item_id = await _vender(test_client, h, p, va, 2, "100.00")      # +200 gaveta
    await _pagar_com(test_client, h, p, va, "pix", "80.00")                     # +80 Nubank (recebe PIX por ser o único)
    await _pagar_com(test_client, h, p, va, "credit_card", "120.00")            # +120 maquininha
    await _pagar_com(test_client, h, p, va, "debit_card", "30.00")              # +30 maquininha
    r = await test_client.post(f"/api/v1/returns/{sale_id}", headers=h, json={
        "reason": "Não serviu", "refund_method": "cash", "items": [{"sale_item_id": item_id, "quantity": 1}]})
    assert r.status_code == 201, r.text                                          # -100 gaveta
    r = await test_client.post("/api/v1/cash/open", headers=h, json={"opening_amount": 50})
    assert r.status_code == 201                                                  # abrir o caixa não muda a gaveta (é contagem)
    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 20, "reason": "sangria"})
    assert r.status_code in (200, 201), r.text                                   # -20 gaveta
    d = (await test_client.get(f"{API}/accounts", headers=h)).json()
    g, n, m = _conta(d, "Gaveta"), _conta(d, "Nubank"), _conta(d, "Maquininha a receber")
    assert g["balance"] == 150.0 + 200 - 100 - 20 and g["breakdown"]["sales"] == 200.0 and g["breakdown"]["refunds"] == 100.0
    assert n["balance"] == 80.0 and n["receives_pix"] is True
    assert m["balance"] == 300.0 + 150 and m["breakdown"]["sales"] == 150.0
    await test_client.post("/api/v1/cash/close", headers=h, json={"counted_amount": 30})


async def test_transferencia_conta_a_pagar_e_despesa_tiram_da_conta(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _zerar_implantacao(async_session, t_id)
    d = (await _implantar(test_client, h)).json()
    gaveta, maq, nu = _conta(d, "Gaveta")["id"], _conta(d, "Maquininha a receber")["id"], _conta(d, "Nubank")["id"]
    # repasse da maquininha e depósito da gaveta no banco
    r = await test_client.post(f"{API}/transfers", headers=h, json={"from_account_id": maq, "to_account_id": nu, "amount": "300"})
    assert r.status_code == 200, r.text
    r = await test_client.post(f"{API}/transfers", headers=h, json={"from_account_id": gaveta, "to_account_id": nu, "amount": "100"})
    d = r.json()
    assert _conta(d, "Maquininha a receber")["balance"] == 0.0 and _conta(d, "Gaveta")["balance"] == 50.0
    assert _conta(d, "Nubank")["balance"] == 1400.0
    for ruim, trecho in (({"from_account_id": nu, "to_account_id": nu, "amount": 1}, "diferentes"),
                         ({"from_account_id": nu, "to_account_id": gaveta, "amount": 0}, "maior que zero"),
                         ({"from_account_id": nu, "to_account_id": 999999, "amount": 1}, "não encontrada")):
        r = await test_client.post(f"{API}/transfers", headers=h, json=ruim)
        assert r.status_code in (400, 404) and trecho in r.json()["detail"], (ruim, r.text)
    # pagar o aluguel (1200) pelo Nubank
    aluguel = next(x for x in (await test_client.get(f"{API}/payables", headers=h)).json()["items"] if x["description"] == "Aluguel")
    r = await test_client.post(f"{API}/payables/{aluguel['id']}/pay", headers=h, json={"account_id": nu})
    assert r.status_code == 200 and r.json()["status"] == "paid" and r.json()["overdue"] is False
    assert (await test_client.post(f"{API}/payables/{aluguel['id']}/pay", headers=h, json={"account_id": nu})).status_code == 409
    d = (await test_client.get(f"{API}/accounts", headers=h)).json()
    assert _conta(d, "Nubank")["balance"] == 200.0 and _conta(d, "Nubank")["breakdown"]["payables_paid"] == 1200.0
    pg = (await test_client.get(f"{API}/payables", headers=h)).json()
    assert pg["open_total"] == 800.0 and pg["overdue_count"] == 0
    # nova conta a pagar e cancelar
    r = await test_client.post(f"{API}/payables", headers=h, json={"description": "Energia", "amount": "250,50", "due_date": "2026-12-10"})
    assert r.status_code == 200 and r.json()["amount"] == 250.5
    assert (await test_client.post(f"{API}/payables/{r.json()['id']}/cancel", headers=h)).json()["status"] == "canceled"
    # despesa paga pela gaveta sai da gaveta
    r = await test_client.post("/api/v1/expenses", headers=h, json={
        "amount": "30.00", "description": "Café", "expense_date": date.today().isoformat(), "account_id": gaveta})
    assert r.status_code in (200, 201), r.text
    assert _conta((await test_client.get(f"{API}/accounts", headers=h)).json(), "Gaveta")["balance"] == 20.0


async def test_cancelar_despesa_a_pagar_guarda_quem_quando_e_por_que(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _zerar_implantacao(async_session, t_id)
    assert (await _implantar(test_client, h)).status_code == 200

    async def nova(nome):
        r = await test_client.post(f"{API}/payables", headers=h, json={"description": nome, "amount": "80", "due_date": "2026-12-24"})
        assert r.status_code == 200, r.text
        return r.json()["id"]

    # com motivo: guarda quem, quando e o motivo (espaços repetidos viram um só)
    a = await nova("Internet")
    antes = (await test_client.get(f"{API}/payables", headers=h)).json()["open_total"]
    r = await test_client.post(f"{API}/payables/{a}/cancel", headers=h, json={"reason": "  Lancei   errado  "})
    assert r.status_code == 200, r.text
    c = r.json()
    assert c["status"] == "canceled" and c["cancel_reason"] == "Lancei errado"
    assert c["canceled_by"] == (test_user.full_name or test_user.email) and c["canceled_at"]
    # a lista de canceladas devolve a mesma coisa, e a conta sai do "a pagar"
    lista = (await test_client.get(f"{API}/payables?status=canceled", headers=h)).json()["items"]
    na_lista = next(x for x in lista if x["id"] == a)
    assert (na_lista["canceled_by"], na_lista["cancel_reason"], na_lista["canceled_at"]) == (c["canceled_by"], "Lancei errado", c["canceled_at"])
    assert (await test_client.get(f"{API}/payables", headers=h)).json()["open_total"] == antes - 80.0

    # cancelar de novo não muda nada (continua com o primeiro motivo)
    assert (await test_client.post(f"{API}/payables/{a}/cancel", headers=h, json={"reason": "Outro"})).status_code == 409
    na_lista = next(x for x in (await test_client.get(f"{API}/payables?status=canceled", headers=h)).json()["items"] if x["id"] == a)
    assert na_lista["cancel_reason"] == "Lancei errado" and na_lista["canceled_at"] == c["canceled_at"]

    # tela antiga, sem corpo: cancela do mesmo jeito, só sem motivo
    b = await nova("Aluguel")
    r = await test_client.post(f"{API}/payables/{b}/cancel", headers=h)
    assert r.status_code == 200 and r.json()["cancel_reason"] is None and r.json()["canceled_by"] and r.json()["canceled_at"]
    # motivo só de espaços também vale como "sem motivo"
    d = await nova("Luz")
    r = await test_client.post(f"{API}/payables/{d}/cancel", headers=h, json={"reason": "   "})
    assert r.status_code == 200 and r.json()["cancel_reason"] is None

    # motivo grande demais: recusado e a conta continua em aberto
    e = await nova("Café")
    r = await test_client.post(f"{API}/payables/{e}/cancel", headers=h, json={"reason": "x" * 201})
    assert r.status_code == 400 and "200 letras" in r.json()["detail"]
    aberta = next(x for x in (await test_client.get(f"{API}/payables?status=open", headers=h)).json()["items"] if x["id"] == e)
    assert aberta["status"] == "open" and aberta["canceled_at"] is None and aberta["canceled_by"] is None
    assert (await test_client.post(f"{API}/payables/{e}/cancel", headers=h, json={"reason": "x" * 200})).status_code == 200

    # conta paga ou de outra loja não cancela
    assert (await test_client.post(f"{API}/payables/999999/cancel", headers=h, json={"reason": "teste"})).status_code == 404


async def test_aba_pagas_inclui_despesa_lancada_ja_paga(test_client, async_session, test_user):
    """Caso real (Broa e refrigerante, 07/12/2026): despesa lançada com "Pago com Gaveta" nunca vira conta a pagar e
    não aparecia na aba "Pagas". Agora "Pagas" = contas quitadas + despesas lançadas já pagas, sem repetir a despesa
    que nasce do pagamento de uma conta e sem mexer no que ainda falta pagar."""
    from app.models.expense import Expense
    from app.models.store import Store
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _zerar_implantacao(async_session, t_id)
    await _so_um_admin(async_session, t_id, test_user)
    d = (await _implantar(test_client, h)).json()
    gaveta, nu = _conta(d, "Gaveta")["id"], _conta(d, "Nubank")["id"]
    hoje = date.today().isoformat()
    aberto_antes = (await test_client.get(f"{API}/payables", headers=h)).json()["open_total"]

    r = await test_client.post("/api/v1/expenses", headers=h, json={
        "amount": "22.70", "description": "Broa e refrigerante", "expense_date": hoje, "account_id": gaveta})
    assert r.status_code in (200, 201), r.text
    broa_id = r.json()["id"]
    # despesa de OUTRA loja com o mesmo formato nunca aparece
    outra = Store(name="Outra loja", slug=f"outra-{datetime.utcnow().timestamp()}", domain="outra", is_active=True)
    async_session.add(outra)
    await async_session.flush()
    async_session.add(Expense(tenant_id=outra.id, amount=9, description="Despesa alheia", expense_date=date.today(), is_active=True))
    await async_session.commit()

    def _pagas():
        return test_client.get(f"{API}/payables?status=paid", headers=h)

    # só a Broa (e nenhuma conta ainda paga): vem como despesa lançada, com conta e dia
    lista = (await _pagas()).json()["items"]
    assert [x["description"] for x in lista] == ["Broa e refrigerante"], lista
    broa = lista[0]
    assert (broa["kind"], broa["status"], broa["amount"], broa["paid_on"], broa["paid_account_id"]) == ("expense", "paid", 22.7, hoje, gaveta)
    assert broa["id"] == broa_id and broa["overdue"] is False and broa["cancel_reason"] is None

    # a Broa não é conta em aberto: "A pagar" não muda e ela não entra nem em "Em aberto" nem em "Canceladas"
    assert (await test_client.get(f"{API}/payables", headers=h)).json()["open_total"] == aberto_antes
    for outro in ("open", "canceled"):
        itens = (await test_client.get(f"{API}/payables?status={outro}", headers=h)).json()["items"]
        assert all(x["description"] != "Broa e refrigerante" for x in itens)

    # pagar uma conta cria uma despesa com payable_id: a conta aparece UMA vez (não duas) e a Broa continua lá
    aluguel = next(x for x in (await test_client.get(f"{API}/payables", headers=h)).json()["items"] if x["description"] == "Aluguel")
    assert aluguel["kind"] == "payable"
    assert (await test_client.post(f"{API}/payables/{aluguel['id']}/pay", headers=h, json={"account_id": nu})).status_code == 200
    lista = (await _pagas()).json()["items"]
    assert sorted(x["description"] for x in lista) == ["Aluguel", "Broa e refrigerante"], lista
    assert {x["description"]: x["kind"] for x in lista} == {"Aluguel": "payable", "Broa e refrigerante": "expense"}
    assert (await test_client.get(f"{API}/payables", headers=h)).json()["open_total"] == aberto_antes - 1200.0

    # o "A pagar" do topo é o em aberto da loja toda: não pode zerar nas abas Pagas e Canceladas (achado em 07/12/2026)
    esperado = aberto_antes - 1200.0
    assert esperado > 0
    for aba in ("open", "paid", "canceled"):
        corpo = (await test_client.get(f"{API}/payables?status={aba}", headers=h)).json()
        assert corpo["open_total"] == esperado, (aba, corpo["open_total"], esperado)

    # desfazer o pagamento tira a conta de "Pagas" (a despesa dela é desativada) e a Broa fica
    assert (await test_client.post(f"{API}/payables/{aluguel['id']}/unpay", headers=h, params={"reason": MOTIVO_BANCO})).status_code == 200
    assert [x["description"] for x in (await _pagas()).json()["items"]] == ["Broa e refrigerante"]

    # apagar a despesa tira da aba
    assert (await test_client.delete(f"/api/v1/expenses/{broa_id}", headers=h)).status_code == 204
    assert (await _pagas()).json()["items"] == []


async def test_papeis_e_conta_de_outra_loja(test_client, async_session, test_user):
    from app.models.user import User, UserRole
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _zerar_implantacao(async_session, t_id)

    async def _token(papel):
        u = User(email=f"fin.{papel.value}.{t_id}.{datetime.utcnow().timestamp()}@example.com", full_name="Pessoa",
                 hashed_password=get_password_hash("Senha1234"), role=papel, is_active=True, tenant_id=t_id)
        async_session.add(u)
        await async_session.commit()
        await async_session.refresh(u)
        return {"Authorization": f"Bearer {create_access_token(data={'sub': str(u.id)})}"}

    vendedor, gerente = await _token(UserRole.SELLER), await _token(UserRole.MANAGER)
    assert (await test_client.get(f"{API}/accounts", headers=vendedor)).status_code == 403
    assert (await _implantar(test_client, gerente)).status_code == 403          # implantar: só admin
    assert (await _implantar(test_client, h)).status_code == 200
    assert (await test_client.get(f"{API}/payables", headers=gerente)).status_code == 403        # Financeiro: só administrador
    r = await test_client.post(f"{API}/payables", headers=h, json={"description": "Frete", "amount": 40, "due_date": "2026-12-01"})
    assert r.status_code == 200
    # despesa com conta inexistente ou de outra loja é recusada
    r = await test_client.post("/api/v1/expenses", headers=h, json={
        "amount": "10", "description": "X", "expense_date": date.today().isoformat(), "account_id": 999999})
    assert r.status_code in (400, 404) and "Conta de pagamento" in r.text


async def test_desfazer_pagamento_e_apagar_transferencia_voltam_o_saldo(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _zerar_implantacao(async_session, t_id)
    d = (await _implantar(test_client, h)).json()
    gaveta, maq, nu = _conta(d, "Gaveta")["id"], _conta(d, "Maquininha a receber")["id"], _conta(d, "Nubank")["id"]
    # transferência com valor errado: apagar devolve as duas contas
    r = await test_client.post(f"{API}/transfers", headers=h, json={"from_account_id": nu, "to_account_id": maq, "amount": "3000"})
    # D-02: maquininha/gaveta nao saem alem do saldo, entao a origem aqui e o banco (que pode ficar negativo, com aviso)
    assert _conta(r.json(), "Nubank")["balance"] == -2000.0 and "negativa" in r.json()["warning"]
    lista = (await test_client.get(f"{API}/transfers", headers=h)).json()
    assert len(lista) == 1 and lista[0]["amount"] == 3000.0
    r = await test_client.delete(f"{API}/transfers/{lista[0]['id']}", headers=h, params={"reason": MOTIVO_BANCO})
    assert r.status_code == 200 and _conta(r.json(), "Nubank")["balance"] == 1000.0 and _conta(r.json(), "Maquininha a receber")["balance"] == 300.0
    assert (await test_client.get(f"{API}/transfers", headers=h)).json() == []
    assert (await test_client.delete(f"{API}/transfers/{lista[0]['id']}", headers=h, params={"reason": MOTIVO_BANCO})).status_code == 404
    # pagou pela conta errada: desfazer volta para em aberto e o dinheiro para a gaveta; paga de novo pelo banco
    boleto = next(x for x in (await test_client.get(f"{API}/payables", headers=h)).json()["items"] if x["description"] == "Boleto fornecedor Brás")
    await test_client.post(f"{API}/payables/{boleto['id']}/pay", headers=h, json={"account_id": gaveta})
    assert _conta((await test_client.get(f"{API}/accounts", headers=h)).json(), "Gaveta")["balance"] == -650.0
    r = await test_client.post(f"{API}/payables/{boleto['id']}/unpay", headers=h, params={"reason": MOTIVO_BANCO})
    assert r.status_code == 200 and r.json()["status"] == "open" and r.json()["paid_account_id"] is None
    assert _conta((await test_client.get(f"{API}/accounts", headers=h)).json(), "Gaveta")["balance"] == 150.0
    assert (await test_client.post(f"{API}/payables/{boleto['id']}/unpay", headers=h, params={"reason": MOTIVO_BANCO})).status_code == 409   # já em aberto
    await test_client.post(f"{API}/payables/{boleto['id']}/pay", headers=h, json={"account_id": nu})
    assert _conta((await test_client.get(f"{API}/accounts", headers=h)).json(), "Nubank")["balance"] == 200.0


async def test_retirada_do_caixa_para_o_banco_nao_conta_duas_vezes(test_client, async_session, test_user):
    """Caixa dentro do Financeiro: retirada para o banco e reforço vindo do banco gravam a transferência junto;
    a gaveta desce/sobe uma vez só, o banco acompanha e o esperado do caixa também."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _zerar_implantacao(async_session, t_id)
    # sem Financeiro implantado, escolher conta é recusado (e nada é gravado)
    assert (await test_client.post("/api/v1/cash/open", headers=h, json={"opening_amount": 150})).status_code == 201
    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 10, "reason": "sangria", "account_id": 1})
    assert r.status_code == 400 and "Implante" in r.json()["detail"]
    d = (await _implantar(test_client, h, payables=[])).json()
    gaveta, nu = _conta(d, "Gaveta")["id"], _conta(d, "Nubank")["id"]

    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 100, "reason": "sangria", "account_id": nu})
    assert r.status_code in (200, 201), r.text
    assert r.json()["expected_amount"] == 50.0 and r.json()["movements"][-1]["transfer_id"]
    d = (await test_client.get(f"{API}/accounts", headers=h)).json()
    assert _conta(d, "Gaveta")["balance"] == 50.0 and _conta(d, "Nubank")["balance"] == 1100.0 and d["total"] == 1400.0

    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "supply", "amount": 30, "reason": "troco", "account_id": nu})
    assert r.status_code in (200, 201) and r.json()["expected_amount"] == 80.0
    d = (await test_client.get(f"{API}/accounts", headers=h)).json()
    assert _conta(d, "Gaveta")["balance"] == 80.0 and _conta(d, "Nubank")["balance"] == 1070.0

    # retirada sem conta (pagamento em dinheiro) continua descendo só a gaveta
    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 5, "reason": "pagamento"})
    d = (await test_client.get(f"{API}/accounts", headers=h)).json()
    assert r.json()["expected_amount"] == 75.0 and _conta(d, "Gaveta")["balance"] == 75.0 and _conta(d, "Nubank")["balance"] == 1070.0

    # a transferência feita pelo caixa não se apaga pela tela de transferências; conta inválida é recusada
    t = next(x for x in (await test_client.get(f"{API}/transfers", headers=h)).json() if x["to_account_id"] == nu)
    assert "Caixa" in t["description"]
    r = await test_client.delete(f"{API}/transfers/{t['id']}", headers=h, params={"reason": MOTIVO_BANCO})
    assert r.status_code == 409 and "caixa" in r.json()["detail"]
    for ruim in (gaveta, 999999):
        r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 1, "reason": "sangria", "account_id": ruim})
        assert r.status_code == 400
    # retirada maior que o caixa: recusada e sem transferência gravada
    antes = len((await test_client.get(f"{API}/transfers", headers=h)).json())
    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 500, "reason": "sangria", "account_id": nu})
    assert r.status_code == 400 and len((await test_client.get(f"{API}/transfers", headers=h)).json()) == antes
    await test_client.post("/api/v1/cash/close", headers=h, json={"counted_amount": 75})


async def test_despesa_a_pagar_vira_despesa_ao_pagar_sem_contar_duas_vezes(test_client, async_session, test_user):
    """Despesas e contas a pagar juntas: a despesa da loja a pagar entra no resultado do mês ao ser paga, o dinheiro
    sai da conta uma vez só; compra de mercadoria e dívida da implantação só tiram da conta."""
    from app.models.expense import Expense
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _zerar_implantacao(async_session, t_id)
    d = (await _implantar(test_client, h, payables=[{"description": "Boleto antigo", "amount": "300", "due_date": date.today().isoformat()}])).json()
    nu = _conta(d, "Nubank")["id"]
    antiga = (await test_client.get(f"{API}/payables", headers=h)).json()["items"][0]
    assert antiga["counts_as_expense"] is False                        # dívida de antes da implantação

    cat = (await test_client.post("/api/v1/expenses/categories", headers=h, json={"name": "Aluguel teste", "color": "#123456", "icon": "home"}))
    cat_id = cat.json()["id"] if cat.status_code in (200, 201) else None
    r = await test_client.post(f"{API}/payables", headers=h, json={
        "description": "Aluguel", "amount": "1200", "due_date": date.today().isoformat(), "expense_category_id": cat_id})
    aluguel = r.json()
    assert r.status_code == 200 and aluguel["counts_as_expense"] is True
    r = await test_client.post(f"{API}/payables", headers=h, json={
        "description": "Boleto Brás", "supplier_name": "Fornecedor X", "amount": "500", "due_date": date.today().isoformat()})
    boleto = r.json()
    assert boleto["counts_as_expense"] is False                        # de fornecedor: compra de mercadoria

    for x in (aluguel, boleto, antiga):
        assert (await test_client.post(f"{API}/payables/{x['id']}/pay", headers=h, json={"account_id": nu})).status_code == 200
    d = (await test_client.get(f"{API}/accounts", headers=h)).json()
    assert _conta(d, "Nubank")["balance"] == 1000.0 - 1200 - 500 - 300   # cada pagamento sai uma vez só
    gerada = (await async_session.execute(select(Expense).where(Expense.payable_id == aluguel["id"], Expense.is_active == True))).scalars().all()  # noqa: E712
    assert len(gerada) == 1 and float(gerada[0].amount) == 1200.0 and gerada[0].category_id == cat_id
    gid = gerada[0].id   # guarda o id agora: depois do commit de uma troca de categoria o objeto da sessão compartilhada do teste expira
    assert (await async_session.execute(select(Expense).where(Expense.payable_id.in_([boleto["id"], antiga["id"]])))).scalars().all() == []

    # resultado do mês: o aluguel pago entra como despesa
    res = await test_client.get(f"/api/v1/expenses/resultado-mes?year={date.today().year}&month={date.today().month}", headers=h)
    assert res.status_code == 200, res.text
    assert float(res.json()["total_expenses"]) >= 1200.0

    # a despesa gerada não se apaga nem muda de valor por fora: desfaz pelo pagamento
    r = await test_client.delete(f"/api/v1/expenses/{gid}", headers=h)
    assert r.status_code == 409 and "desfaça o pagamento" in r.json()["detail"]
    # mudar SÓ a categoria (o app manda o formulário inteiro, com o valor e a data iguais) é livre; valor ou data diferentes, não
    cat2 = (await test_client.post("/api/v1/expenses/categories", headers=h, json={"name": "Imóvel teste", "color": "#654321", "icon": "home"}))
    cat2_id = cat2.json()["id"] if cat2.status_code in (200, 201) else None
    corpo_igual = {"amount": 1200.0, "description": "Aluguel", "expense_date": date.today().isoformat(), "category_id": cat2_id,
                   "notes": None, "is_recurring": False, "recurrence_day": None}
    r = await test_client.put(f"/api/v1/expenses/{gid}", headers=h, json=corpo_igual)
    assert r.status_code == 200, r.text
    assert r.json()["category_id"] == cat2_id
    d = (await test_client.get(f"{API}/accounts", headers=h)).json()
    assert _conta(d, "Nubank")["balance"] == 1000.0 - 1200 - 500 - 300   # trocar a categoria não mexe no dinheiro
    r = await test_client.put(f"/api/v1/expenses/{gid}", headers=h, json={**corpo_igual, "amount": 1300.0})
    assert r.status_code == 400 and "desfaça o pagamento" in r.json()["detail"]
    r = await test_client.put(f"/api/v1/expenses/{gid}", headers=h,
                              json={**corpo_igual, "expense_date": (date.today() - timedelta(days=1)).isoformat()})
    assert r.status_code == 400
    r = await test_client.put(f"/api/v1/expenses/{gid}", headers=h, json={"amount": "10"})
    assert r.status_code == 400
    assert (await test_client.post(f"{API}/payables/{aluguel['id']}/unpay", headers=h, params={"reason": MOTIVO_BANCO})).status_code == 200
    async_session.expire_all()
    assert (await async_session.execute(select(Expense).where(Expense.payable_id == aluguel["id"], Expense.is_active == True))).scalars().all() == []  # noqa: E712
    d = (await test_client.get(f"{API}/accounts", headers=h)).json()
    assert _conta(d, "Nubank")["balance"] == 1000.0 - 500 - 300


async def test_gaveta_e_um_numero_so_o_do_financeiro_e_retirada_nao_passa_dele(test_client, async_session, test_user):
    """Conta paga com a gaveta (fora do turno do caixa) baixa a gaveta do Financeiro. O caixa mostra esse número
    (`drawer.expected`), `drawer.other` é a diferença para a conta do turno, e a retirada não passa do que a gaveta tem."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _zerar_implantacao(async_session, t_id)
    d = (await _implantar(test_client, h, payables=[{"description": "Boleto", "amount": "40.00", "due_date": date.today().isoformat()}])).json()
    gaveta = _conta(d, "Gaveta")["id"]
    assert (await test_client.post("/api/v1/cash/open", headers=h, json={"opening_amount": 150})).status_code == 201
    boleto = (await test_client.get(f"{API}/payables", headers=h)).json()["items"][0]
    assert (await test_client.post(f"{API}/payables/{boleto['id']}/pay", headers=h, json={"account_id": gaveta})).status_code in (200, 201)

    cur = (await test_client.get("/api/v1/cash/current", headers=h)).json()
    assert cur["session"]["expected_amount"] == 150.0                      # a conta do turno não enxerga o boleto
    assert cur["drawer"]["expected"] == 110.0 and cur["drawer"]["other"] == -40.0
    assert cur["drawer"]["expected"] + (-cur["drawer"]["other"]) == cur["session"]["expected_amount"]

    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 120, "reason": "sangria"})
    assert r.status_code == 400 and "110,00" in r.json()["detail"]         # o turno deixaria (150), a gaveta só tem 110
    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 110, "reason": "sangria"})
    assert r.status_code in (200, 201), r.text


async def test_tirar_e_colocar_na_gaveta_sem_caixa_aberto(test_client, async_session, test_user):
    """Depositar R$ 100 no banco, pagar ou guardar não exige abrir o caixa: vale o saldo da gaveta no Financeiro."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _zerar_implantacao(async_session, t_id)
    # sem Financeiro implantado continua exigindo caixa aberto (não há saldo para valer)
    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 10, "reason": "outro"})
    assert r.status_code == 409 and "caixa aberto" in r.json()["detail"]

    d = (await _implantar(test_client, h, payables=[])).json()          # gaveta 150, Nubank 1000
    nu = _conta(d, "Nubank")["id"]
    assert (await test_client.get("/api/v1/cash/current", headers=h)).json()["open"] is False

    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 100, "reason": "sangria", "account_id": nu})
    assert r.status_code in (200, 201), r.text
    assert r.json()["drawer"]["expected"] == 50.0 and r.json()["moved"]["transfer_id"]
    d = (await test_client.get(f"{API}/accounts", headers=h)).json()
    assert _conta(d, "Gaveta")["balance"] == 50.0 and _conta(d, "Nubank")["balance"] == 1100.0
    assert d["total"] == 1400.0                                         # R$ 100 mudou de conta, o total não muda

    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 20, "reason": "pagamento"})
    assert r.status_code in (200, 201) and r.json()["drawer"]["expected"] == 30.0
    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 5, "reason": "guardar"})
    assert r.status_code in (200, 201) and r.json()["drawer"]["expected"] == 25.0

    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "withdrawal", "amount": 26, "reason": "outro"})
    assert r.status_code == 400 and "25,00" in r.json()["detail"]       # não passa do que a gaveta tem
    r = await test_client.post("/api/v1/cash/movements", headers=h, json={"kind": "supply", "amount": 15, "reason": "aporte"})
    assert r.status_code in (200, 201) and r.json()["drawer"]["expected"] == 40.0

    # abrir o caixa depois parte do saldo da gaveta; o que foi movimentado antes não entra de novo no turno
    r = await test_client.post("/api/v1/cash/open", headers=h, json={"opening_amount": 40, "align_drawer": True})
    assert r.status_code == 201, r.text
    cur = (await test_client.get("/api/v1/cash/current", headers=h)).json()
    assert cur["session"]["expected_amount"] == 40.0 and cur["drawer"]["expected"] == 40.0 and cur["drawer"]["other"] == 0.0

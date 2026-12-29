"""Fornecedores e custo de um produto são de gerente para cima, e a recusa fala a língua da loja.

A regra existia, mas vinha depois da regra geral "produtos: caixa lê", que casava primeiro: caixa e vendedor recebiam a lista de
fornecedores (com o custo escondido) e a tela mostrava "Último preço R$ 0,00".
"""
from datetime import date

import pytest

from app.core.permissions import WHO_CAN, required_role
from app.models.user import UserRole
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse: apaga o que o teste criou na loja 1)


@pytest.mark.parametrize("metodo,rota", [
    ("GET", "/products/{product_id}/suppliers"),
    ("POST", "/products/fifo-costs"),
    ("GET", "/products/grouped-debug"),
])
def test_custo_e_fornecedor_do_produto_sao_de_gerente(metodo, rota):
    assert required_role(metodo, rota) == UserRole.MANAGER


@pytest.mark.parametrize("rota", ["/products/", "/products/{product_id}", "/products/grouped", "/categories/"])
def test_caixa_continua_lendo_produto_e_categoria(rota):
    assert required_role("GET", rota) == UserRole.CASHIER


def test_recusa_nao_usa_o_nome_do_papel_em_ingles():
    for papel in UserRole:
        texto = WHO_CAN[papel]
        assert not any(p in texto.lower() for p in ("cashier", "seller", "manager", "admin ", "admin."))


@pytest.mark.asyncio
async def test_relatorio_mensal_do_gerente_nao_traz_o_dinheiro_das_contas(test_client, async_session, test_user):
    """O Financeiro é só do administrador, mas o Relatório mensal (de gerente) entregava saldo por conta, total esperado e contas a pagar,
    na tela e no PDF. O resultado do mês (vendas, custo, despesas) continua igual para os dois."""
    from app.models.user import User
    from sqlalchemy import select
    from tests.test_financeiro import _implantar, _so_um_admin, _zerar_implantacao
    from tests.test_short_codes import _pdf_text, _user
    from tests.test_troca import _cenario

    t_id, h, *_ = await _cenario(async_session, test_user)
    await _zerar_implantacao(async_session, t_id)
    await _so_um_admin(async_session, t_id, test_user)
    assert (await _implantar(test_client, h)).status_code == 200
    try:
        hg = await _user(async_session, t_id, UserRole.MANAGER)
        hoje = {"year": date.today().year, "month": date.today().month}
        dono = (await test_client.get("/api/v1/reports/monthly", params=hoje, headers=h)).json()
        r = await test_client.get("/api/v1/reports/monthly", params=hoje, headers=hg)
        assert r.status_code == 200, r.text
        gerente = r.json()

        # administrador: tudo como antes
        assert dono["finance"]["accounts"] and dono["to_pay"]["open_total"] >= 2000 and "admin_only" not in dono["finance"]
        assert any("contas a pagar vencida" in a["text"] or "conta a pagar vencida" in a["text"] for a in dono["attention"])
        # gerente: nem o saldo, nem o que a loja deve, nem a previsão
        assert gerente["finance"]["admin_only"] is True and gerente["to_pay"]["admin_only"] is True
        for chave in ("accounts", "start_total", "expected_total", "entered", "left", "closed"):
            assert chave not in gerente["finance"], chave
        assert gerente["to_pay"]["open_total"] == 0 and gerente["projection"] is None
        assert not any("a pagar" in a["text"] or "Financeiro" in a["text"] for a in gerente["attention"])
        assert gerente["result"]["current"]["revenue"] == dono["result"]["current"]["revenue"]
        assert gerente["result"]["current"]["net_profit"] == dono["result"]["current"]["net_profit"]

        pdf_dono = _pdf_text((await test_client.get("/api/v1/reports/monthly/pdf", params=hoje, headers=h)).content)
        pdf_gerente = _pdf_text((await test_client.get("/api/v1/reports/monthly/pdf", params=hoje, headers=hg)).content)
        assert "Nubank" in pdf_dono and "Contas a pagar vencidas" in pdf_dono
        for trecho in ("Nubank", "Dinheiro nas contas", "a pagar", "Financeiro"):
            assert trecho not in pdf_gerente, trecho
        assert "Resultado do mês" in pdf_gerente and "A receber" in pdf_gerente
    finally:
        await _zerar_implantacao(async_session, t_id)

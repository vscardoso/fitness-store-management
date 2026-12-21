"""Cadastro: celular obrigatório e validação a mais de celular e e-mail (servidor), sem criar nada quando recusa."""
import pytest
from sqlalchemy import func, select

from app.core.contact_validation import check_email_quality, normalize_cellphone_br
from app.core.legal import LEGAL_VERSION
from app.models.store import Store
from app.models.user import User

pytestmark = pytest.mark.asyncio


# ---------- regras puras (sem banco) ----------

@pytest.mark.parametrize("entrada,saida", [
    ("(34) 99999-0000", "(34) 99999-0000"),
    ("34999990000", "(34) 99999-0000"),
    ("+55 34 99999-0000", "(34) 99999-0000"),
    ("5534999990000", "(34) 99999-0000"),
    ("  (11) 98123-4567 ", "(11) 98123-4567"),
    ("11987654321", "(11) 98765-4321"),
])
def test_celular_valido_vira_formato_padrao(entrada, saida):
    assert normalize_cellphone_br(entrada) == saida


@pytest.mark.parametrize("entrada,trecho", [
    (None, "Informe o seu celular"),
    ("", "Informe o seu celular"),
    ("()", "Informe o seu celular"),
    ("(34) 3215-1035", "DDD e 9 dígitos"),          # fixo
    ("(34) 9999-000", "DDD e 9 dígitos"),           # faltou dígito
    ("(34) 99999-00001", "DDD e 9 dígitos"),        # sobrou dígito
    ("(10) 99999-0000", "DDD"),                      # DDD 10 não existe
    ("(20) 99999-0000", "DDD"),
    ("(34) 89999-0000", "começa com 9"),
    ("(34) 99999-9999", "não parece verdadeiro"),
    ("(34) 90000-0000", "não parece verdadeiro"),
])
def test_celular_invalido_diz_o_que_esta_errado(entrada, trecho):
    with pytest.raises(ValueError) as e:
        normalize_cellphone_br(entrada)
    assert trecho in str(e.value)


@pytest.mark.parametrize("email", ["ana@loja.com.br", "Ana.Souza@Gmail.com", "a_b-c+d@empresa.com.br", "x@sub.dominio.shop"])
def test_email_bom_passa_sem_mudar_as_letras(email):
    assert check_email_quality(email) == email


@pytest.mark.parametrize("email,trecho", [
    ("ana@gmial.com", "ana@gmail.com"),
    ("ana@gmail.con", "ana@gmail.com"),
    ("ana@hotmial.com", "ana@hotmail.com"),
    ("ana@gmail.com.br", "ana@gmail.com"),
    ("an..a@loja.com", "não parece certo"),
    (".ana@loja.com", "não parece certo"),
    ("ana.@loja.com", "não parece certo"),
    ("ana@loja", "não parece certo"),
    ("ana@loja.c", "não parece certo"),
    ("ana@-loja.com", "não parece certo"),
    ("", "Informe o seu e-mail"),
])
def test_email_ruim_diz_o_que_fazer(email, trecho):
    with pytest.raises(ValueError) as e:
        check_email_quality(email)
    assert trecho in str(e.value)


# ---------- pela API ----------

def _dados(n, **extra):
    base = {"full_name": f"Pessoa {n}", "email": f"pessoa.contato{n}@example.com", "password": "SenhaForte123",
            "phone": "(34) 99999-0000", "store_name": f"Loja Contato Teste {n}", "accept_terms": True,
            "terms_version": LEGAL_VERSION}
    base.update(extra)
    return {k: v for k, v in base.items() if v is not ...}


async def _contagem(db):
    lojas = (await db.execute(select(func.count()).select_from(Store))).scalar_one()
    usuarios = (await db.execute(select(func.count()).select_from(User))).scalar_one()
    return lojas, usuarios


async def test_cadastro_sem_celular_ou_com_celular_ruim_e_recusado_e_nada_e_criado(test_client, async_session):
    antes = await _contagem(async_session)
    casos = [
        ({"phone": ...}, "Informe o seu celular"),                      # campo ausente
        ({"phone": ""}, "Informe o seu celular"),
        ({"phone": "(34) 3215-1035"}, "DDD e 9 dígitos"),
        ({"phone": "(10) 99999-0000"}, "DDD"),
        ({"phone": "(34) 99999-9999"}, "não parece verdadeiro"),
        ({"email": "pessoa@gmial.com"}, "pessoa@gmail.com"),
        ({"email": "pe..ssoa@loja.com"}, "não parece certo"),
    ]
    for n, (extra, trecho) in enumerate(casos, start=1):
        r = await test_client.post("/api/v1/auth/signup", json=_dados(n, **extra))
        assert r.status_code == 422, (extra, r.status_code, r.text)
        assert trecho in r.json()["message"], (extra, r.json()["message"])
        assert "valor inválido" not in r.json()["message"], (extra, r.json()["message"])
    assert await _contagem(async_session) == antes


async def test_cadastro_com_contato_bom_grava_o_celular_no_formato_padrao(test_client, async_session):
    r = await test_client.post("/api/v1/auth/signup", json=_dados(50, phone="+55 34 99999-0000"))
    assert r.status_code == 201, r.text
    u = (await async_session.execute(select(User).where(User.email == "pessoa.contato50@example.com"))).scalar_one()
    assert u.phone == "(34) 99999-0000"

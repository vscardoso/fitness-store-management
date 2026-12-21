"""
Validação dos contatos do cadastro: celular brasileiro e e-mail.

As mesmas regras estão no app (`mobile/utils/signupValidation.ts`) para avisar antes de enviar;
quem manda é este arquivo, porque a API também é chamada sem o app.
Não consulta DNS nem envia nada: só confere se o contato tem cara de contato de verdade.
"""
import re
from typing import Optional

# DDDs que existem no Brasil (Anatel).
DDDS_VALIDOS = frozenset(
    [11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28]
    + [31, 32, 33, 34, 35, 37, 38]
    + [41, 42, 43, 44, 45, 46, 47, 48, 49]
    + [51, 53, 54, 55]
    + [61, 62, 63, 64, 65, 66, 67, 68, 69]
    + [71, 73, 74, 75, 77, 79]
    + [81, 82, 83, 84, 85, 86, 87, 88, 89]
    + [91, 92, 93, 94, 95, 96, 97, 98, 99]
)

# Erros de digitação comuns no domínio (nenhum deles é um provedor de e-mail de verdade).
DOMINIOS_COM_ERRO = {
    "gmial.com": "gmail.com",
    "gmai.com": "gmail.com",
    "gmal.com": "gmail.com",
    "gmil.com": "gmail.com",
    "gnail.com": "gmail.com",
    "gamil.com": "gmail.com",
    "gmail.con": "gmail.com",
    "gmail.co": "gmail.com",
    "gmail.com.br": "gmail.com",
    "gmail.cm": "gmail.com",
    "hotmial.com": "hotmail.com",
    "hotmal.com": "hotmail.com",
    "hotmail.con": "hotmail.com",
    "hotmai.com": "hotmail.com",
    "outlook.con": "outlook.com",
    "outlok.com": "outlook.com",
    "yaho.com": "yahoo.com",
    "yahho.com": "yahoo.com",
    "yahoo.con": "yahoo.com",
    "icloud.con": "icloud.com",
    "iclod.com": "icloud.com",
}

MSG_CELULAR_OBRIGATORIO = "Informe o seu celular."
MSG_CELULAR_FORMATO = "Informe o celular com DDD e 9 dígitos. Exemplo: (34) 99999-0000"
MSG_CELULAR_DDD = "O DDD informado não existe. Confira o celular."
MSG_CELULAR_NONO_DIGITO = "Celular começa com 9 depois do DDD. Exemplo: (34) 99999-0000"
MSG_CELULAR_FALSO = "Esse celular não parece verdadeiro. Confira os números."
MSG_EMAIL_OBRIGATORIO = "Informe o seu e-mail."


def normalize_cellphone_br(value: Optional[str]) -> str:
    """Devolve o celular no formato `(DD) 9XXXX-XXXX` ou levanta ValueError com a frase para a pessoa."""
    digits = re.sub(r"\D", "", value or "")
    if not digits:
        raise ValueError(MSG_CELULAR_OBRIGATORIO)
    if len(digits) in (12, 13) and digits.startswith("55"):  # +55 na frente
        digits = digits[2:]
    if len(digits) != 11:
        raise ValueError(MSG_CELULAR_FORMATO)
    if int(digits[:2]) not in DDDS_VALIDOS:
        raise ValueError(MSG_CELULAR_DDD)
    if digits[2] != "9":
        raise ValueError(MSG_CELULAR_NONO_DIGITO)
    if len(set(digits[3:])) == 1:  # os 8 dígitos depois do 9 todos iguais (99999-9999, 90000-0000)
        raise ValueError(MSG_CELULAR_FALSO)
    return f"({digits[:2]}) {digits[2:7]}-{digits[7:]}"


def check_email_quality(email: Optional[str]) -> str:
    """
    Confere o e-mail além da sintaxe (que o EmailStr já faz): ponto duplicado, domínio sem ponto,
    terminação com menos de 2 letras e erro de digitação de provedor conhecido. Devolve o e-mail como veio (só sem
    espaços nas pontas): o login compara o texto exato, então a caixa das letras não pode mudar aqui.
    """
    original = (email or "").strip()
    v = original.lower()
    if not v:
        raise ValueError(MSG_EMAIL_OBRIGATORIO)
    local, _, dominio = v.rpartition("@")
    if not local or not dominio or ".." in v or local.startswith(".") or local.endswith(".") or len(local) > 64:
        raise ValueError("Esse e-mail não parece certo. Exemplo: nome@loja.com.br")
    partes = dominio.split(".")
    if len(partes) < 2 or not re.fullmatch(r"[a-z]{2,}", partes[-1]) or any(not p or p.startswith("-") or p.endswith("-") for p in partes):
        raise ValueError("Esse e-mail não parece certo. Exemplo: nome@loja.com.br")
    certo = DOMINIOS_COM_ERRO.get(dominio)
    if certo:
        raise ValueError(f"Confira o e-mail: você quis dizer {local}@{certo}?")
    return original

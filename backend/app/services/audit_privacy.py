"""Dados pessoais de cliente dentro do Histórico de alterações.

Duas partes:
- `strip_customer_body`: ao registrar o cadastro de um cliente, o Histórico guarda QUAIS campos foram preenchidos e o nome,
  nunca telefone, CPF, nascimento ou endereço (igual ao registro de alteração do cliente, que só guarda os nomes dos campos);
- `scrub_customer`: ao anonimizar (LGPD), apaga dos registros antigos tudo o que identifica aquele cliente. A linha do Histórico
  continua (quem fez, quando e o quê), só o dado pessoal sai.
"""
import json
import re
from datetime import timedelta
from typing import Any, Iterable, Optional

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.audit_log import AuditLog

ERASED = "apagado (LGPD)"
CONTACT_FIELDS = frozenset({
    "email", "phone", "document_number", "birth_date", "address", "address_number", "address_complement", "complement",
    "neighborhood", "city", "state", "zip_code", "preferred_contact_method", "notes",
})
_NAME_FIELDS = frozenset({"full_name", "nome", "name", "customer_name"})
_SHIPMENT_FIELDS = frozenset({"shipping_address", "notes", "carrier", "tracking_code"})
_CREATED = "ROTA_POST_CUSTOMERS"


def strip_customer_body(body: dict) -> dict:
    """Do cadastro do cliente fica o nome e a lista dos campos preenchidos."""
    kept = {k: v for k, v in body.items() if k not in CONTACT_FIELDS}
    filled = sorted(k for k in CONTACT_FIELDS if body.get(k) not in (None, "", []))
    if filled:
        kept["campos"] = filled
    return kept


def _digits(value: Any) -> str:
    return re.sub(r"\D", "", str(value or ""))


def _same_person(text: str, words: list[str], numbers: list[str]) -> bool:
    low = text.casefold()
    return any(w in low for w in words) or any(n in _digits(text) for n in numbers)


def _erase(obj: Any, keys: frozenset, words: list[str], numbers: list[str], key: Optional[str] = None) -> Any:
    if isinstance(obj, dict):
        return {k: _erase(v, keys, words, numbers, str(k)) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_erase(v, keys, words, numbers, key) for v in obj]
    if obj in (None, "") or isinstance(obj, bool):
        return obj
    if key in keys and key != "campos":
        return ERASED
    if isinstance(obj, str) and key != "campos" and _same_person(obj, words, numbers):
        return ERASED
    return obj


def _load(detail: Optional[str]) -> Any:
    try:
        return json.loads(detail) if detail else None
    except ValueError:
        return detail


def _patterns(values: Iterable[str]) -> list[str]:
    """O detalhe é JSON e parte dos registros grava acento como \\u00e3: procura pelos dois jeitos."""
    out: list[str] = []
    for v in values:
        for form in {json.dumps(v)[1:-1], json.dumps(v, ensure_ascii=False)[1:-1]}:
            out.append(form)
    return out


async def scrub_customer(db: AsyncSession, tenant_id: int, customer, shipment_ids: Iterable[int] = ()) -> int:
    """Chamar ANTES de apagar os dados do cadastro (usa os valores atuais para achar os registros). Não faz commit."""
    name = (customer.full_name or "").strip()
    # nome solto ("Ana") acharia outras pessoas; só nome composto é procurado pelo texto
    words = [w.casefold() for w in (name if " " in name else "", customer.email or "") if len(w.strip()) >= 6]
    numbers = [n for n in (_digits(customer.phone), _digits(customer.document_number)) if len(n) >= 8]
    raw = [v for v in (name if " " in name else "", customer.email, customer.phone, customer.document_number) if v and len(v) >= 6]
    ships = {int(s) for s in shipment_ids}

    conds = [(AuditLog.entity.in_(("customer", "customers"))) & (AuditLog.entity_id == customer.id),
             AuditLog.action == _CREATED,
             AuditLog.detail.like(f'%"customer_id": {customer.id}%')]
    conds += [AuditLog.detail.contains(p, autoescape=True) for p in _patterns([*raw, *numbers])]
    if ships:
        conds.append((AuditLog.action.like("ROTA%CONDITIONAL_SHIPMENTS%")) & (AuditLog.entity_id.in_(ships)))
    rows = (await db.execute(select(AuditLog).where(AuditLog.tenant_id == tenant_id, or_(*conds)))).scalars().all()

    born = customer.created_at
    twins = [r for r in rows if r.action == _CREATED and _near(r.created_at, born)]
    changed = 0
    for r in rows:
        data = _load(r.detail)
        if data is None:
            continue
        body = data.get("corpo") if isinstance(data, dict) else None
        own = r.entity in ("customer", "customers") and r.entity_id == customer.id
        if r.action == _CREATED:
            # o cadastro não guarda o número do cliente: é este se tem algum dado dele ou se é o único daquele instante
            own = _same_person(json.dumps(body, ensure_ascii=False), words, numbers) if body else False
            own = own or (len(twins) == 1 and twins[0] is r)
        keys: frozenset = frozenset()
        if own:
            keys = CONTACT_FIELDS | _NAME_FIELDS
        elif (isinstance(body, dict) and body.get("customer_id") == customer.id) or (
                "CONDITIONAL_SHIPMENTS" in r.action and r.entity_id in ships):
            keys = _SHIPMENT_FIELDS
        new = _erase(data, keys, words, numbers)
        if new != data:
            r.detail = new if isinstance(new, str) else json.dumps(new, default=str, ensure_ascii=False)
            changed += 1
    await db.flush()
    return changed


def _near(a, b, seconds: int = 5) -> bool:
    if a is None or b is None:
        return False
    a, b = a.replace(tzinfo=None), b.replace(tzinfo=None)
    return abs(a - b) <= timedelta(seconds=seconds)

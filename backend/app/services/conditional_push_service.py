"""Aviso no celular (Web Push) sobre envios condicionais.

Pedido do Victor (04/12/2026): a notificação tem que APARECER no celular, não só ficar numa caixa de alertas.
Por isso vai pelo Web Push (o mesmo canal do aviso de venda nova, que funciona no app instalado) e NÃO aparece na
Central de avisos: a linha gravada em `app_notifications` (kind="conditional", is_active=False) serve só para não
mandar o mesmo aviso duas vezes.

Situações (por envio):
- `today`: enviado, prazo de devolução vence HOJE e ainda não passou. Um aviso só.
- `overdue`: passou do prazo e não voltou. Um aviso por dia, enquanto continuar atrasado.
- `notsent`: ainda não saiu e a hora marcada para sair já passou. Um aviso só.

Só manda entre 8h e 21h (horário de Brasília): o que acontecer de madrugada avisa às 8h. Várias situações na mesma
rodada viram UM aviso só ("3 condicionais precisam de atenção").
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.conditional_shipment import ConditionalShipment
from app.models.customer import Customer
from app.models.notification import AppNotification

logger = logging.getLogger(__name__)

BR = ZoneInfo("America/Sao_Paulo")
KIND = "conditional"
SEND_FROM_HOUR, SEND_UNTIL_HOUR = 8, 21           # janela de envio, horário de Brasília
ROLES = ("admin", "manager", "seller")            # quem cuida do condicional
OUT_STATUSES = ("SENT", "OVERDUE")                # com a cliente


def _to_br(dt_utc_naive: datetime) -> datetime:
    """As datas do envio são gravadas em UTC sem fuso."""
    return dt_utc_naive.replace(tzinfo=timezone.utc).astimezone(BR)


def _hhmm(dt_utc_naive: datetime) -> str:
    return _to_br(dt_utc_naive).strftime("%H:%M")


def _ddmm_hhmm(dt_utc_naive: datetime) -> str:
    return _to_br(dt_utc_naive).strftime("%d/%m às %H:%M")


def _first_name(name: Optional[str]) -> str:
    name = (name or "").strip()
    return name.split()[0] if name else "cliente"


def situations(shipments: list[tuple[ConditionalShipment, Optional[str]]], now_utc: datetime) -> list[dict]:
    """Calcula o que merece aviso agora. Puro: recebe (envio, nome da cliente) e a hora atual em UTC sem fuso."""
    today_br = now_utc.replace(tzinfo=timezone.utc).astimezone(BR).date()
    out: list[dict] = []
    for s, customer_name in shipments:
        who = (customer_name or "").strip() or "cliente"
        url = f"/conditional/{s.id}"
        if s.status in OUT_STATUSES and s.deadline:
            if s.deadline <= now_utc:
                days = (today_br - _to_br(s.deadline).date()).days
                late = "venceu hoje" if days <= 0 else ("venceu ontem" if days == 1 else f"atrasado há {days} dias")
                out.append({
                    "key": f"overdue:{s.id}:{today_br.isoformat()}", "shipment_id": s.id, "url": url,
                    "title": f"Condicional atrasado: {who}",
                    "body": f"O prazo era {_ddmm_hhmm(s.deadline)} ({late}). Combine a devolução com a {_first_name(who)}.",
                    "short": f"{who} (atrasado)",
                })
            elif _to_br(s.deadline).date() == today_br:
                out.append({
                    "key": f"today:{s.id}:{_to_br(s.deadline).date().isoformat()}", "shipment_id": s.id, "url": url,
                    "title": f"Condicional vence hoje: {who}",
                    "body": f"A devolução é até as {_hhmm(s.deadline)} de hoje.",
                    "short": f"{who} (vence hoje)",
                })
        elif s.status == "PENDING" and s.departure_datetime and s.departure_datetime <= now_utc:
            out.append({
                "key": f"notsent:{s.id}:{_to_br(s.departure_datetime).strftime('%Y-%m-%dT%H:%M')}", "shipment_id": s.id, "url": url,
                "title": f"Condicional não saiu: {who}",
                "body": f"Era para sair {_ddmm_hhmm(s.departure_datetime)}. Envie ou mude a data.",
                "short": f"{who} (não saiu)",
            })
    return out


def compose(new: list[dict]) -> tuple[str, str, str, Optional[str]]:
    """Um aviso só por rodada: título, texto, endereço ao tocar e etiqueta (substitui o aviso anterior igual)."""
    if len(new) == 1:
        n = new[0]
        return n["title"], n["body"], n["url"], f"cond-{n['shipment_id']}"
    names = ", ".join(n["short"] for n in new[:3]) + (f" e mais {len(new) - 3}" if len(new) > 3 else "")
    return f"{len(new)} condicionais precisam de atenção", names + ".", "/conditional", "cond-varios"


async def _tenant_shipments(db: AsyncSession, tenant_id: Optional[int]):
    q = (
        select(ConditionalShipment, Customer.full_name)
        .join(Customer, Customer.id == ConditionalShipment.customer_id, isouter=True)
        .where(ConditionalShipment.is_active == True,  # noqa: E712
               ConditionalShipment.status.in_(OUT_STATUSES + ("PENDING",)))
    )
    if tenant_id is not None:
        q = q.where(ConditionalShipment.tenant_id == tenant_id)
    rows = (await db.execute(q)).all()
    by_tenant: dict[int, list] = {}
    for s, name in rows:
        by_tenant.setdefault(s.tenant_id, []).append((s, name))
    return by_tenant


async def run_conditional_push(db: AsyncSession, now_utc: Optional[datetime] = None, tenant_id: Optional[int] = None,
                               send=None) -> dict:
    """Uma rodada (o agendador chama a cada 15 min). `send` = web_push_service.notify_tenant (troca nos testes)."""
    from app.services import web_push_service
    send = send or web_push_service.notify_tenant
    now_utc = now_utc or datetime.utcnow()
    hour_br = now_utc.replace(tzinfo=timezone.utc).astimezone(BR).hour
    if not (SEND_FROM_HOUR <= hour_br < SEND_UNTIL_HOUR):
        return {"skipped": "fora do horário", "sent": 0}
    if send is web_push_service.notify_tenant and not web_push_service.enabled():
        return {"skipped": "push desligado", "sent": 0}

    total = {"tenants": 0, "alerts": 0, "sent": 0}
    for tid, shipments in (await _tenant_shipments(db, tenant_id)).items():
        found = situations(shipments, now_utc)
        if not found:
            continue
        keys = [f"{KIND}:{f['key']}" for f in found]
        done = set((await db.execute(select(AppNotification.dedupe_key).where(
            AppNotification.tenant_id == tid, AppNotification.kind == KIND, AppNotification.dedupe_key.in_(keys),
        ))).scalars().all())
        new = [f for f, k in zip(found, keys) if k not in done]
        if not new:
            continue
        # grava ANTES de mandar: se o envio falhar, não insiste a cada 15 min (o aviso do dia seguinte vem igual)
        for f in new:
            db.add(AppNotification(tenant_id=tid, kind=KIND, dedupe_key=f"{KIND}:{f['key']}", title=f["title"][:255],
                                   body=f["body"], is_read=True, push_sent=True, is_active=False))
        await db.commit()
        title, body, url, tag = compose(new)
        try:
            r = await send(tid, title, body, url, roles=ROLES, tag=tag)
            total["sent"] += int((r or {}).get("sent", 0))
        except Exception as exc:  # push fora do ar não derruba a rodada das outras lojas
            logger.error("Falha ao avisar condicionais (loja %s): %s", tid, exc)
        total["tenants"] += 1
        total["alerts"] += len(new)
    return total

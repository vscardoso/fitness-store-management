"""Agenda, lista ou cancela o AVISO DE MANUTENÇÃO que aparece no app para todos os usuários (faixa no topo).

Roda dentro do contêiner do backend, lendo o script pela entrada padrão (nada precisa ser copiado para lá):

    cat agendar_manutencao.py | ssh ... 'docker exec -i provador-backend python - --quando "2026-12-22 21:00" --simular'
    cat agendar_manutencao.py | ssh ... 'docker exec -i provador-backend python - --quando "2026-12-22 21:00" --minutos 2'
    cat agendar_manutencao.py | ssh ... 'docker exec -i provador-backend python - --listar'
    cat agendar_manutencao.py | ssh ... 'docker exec -i provador-backend python - --cancelar 3'      # ou: --cancelar todos

--quando é a hora de Brasília (o Brasil não tem horário de verão desde 2019, então é sempre UTC menos 3).
O banco guarda em UTC e o app mostra na hora do aparelho de cada pessoa.

A faixa aparece já (ou de --horas-antes, se informado), muda de texto quando faltam 30 minutos e na hora marcada, e some
sozinha depois do fim da manutenção. Para avisar também por notificação use `avisar_manutencao.py`.
Esta é uma ferramenta da operação: nenhum admin de loja cria aviso para a plataforma.
"""
import argparse
import asyncio
import sys
from datetime import datetime, timedelta, timezone

from sqlalchemy import select, update

from app.core.database import async_session_maker
from app.models.system_notice import SystemNotice

BRASILIA = timezone(timedelta(hours=-3))
MARGEM_FIM_MIN = 10  # a faixa fica 10 minutos além do fim previsto, caso a manutenção atrase um pouco


def _brt(dt: datetime) -> str:
    dt = dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt
    return dt.astimezone(BRASILIA).strftime("%d/%m/%Y %H:%M")


def _lido(texto: str) -> datetime:
    try:
        return datetime.strptime(texto, "%Y-%m-%d %H:%M").replace(tzinfo=BRASILIA).astimezone(timezone.utc)
    except ValueError:
        raise SystemExit(f'ERRO: --quando "{texto}" não está no formato "AAAA-MM-DD HH:MM" (hora de Brasília)')


async def listar() -> int:
    async with async_session_maker() as db:
        rows = (await db.execute(
            select(SystemNotice).where(SystemNotice.ends_at > datetime.now(timezone.utc)).order_by(SystemNotice.scheduled_at)
        )).scalars().all()
    if not rows:
        print("nenhum aviso agendado ou no ar")
        return 0
    for r in rows:
        print(f"id {r.id} | {'ATIVO' if r.is_active else 'cancelado'} | manutenção {_brt(r.scheduled_at)} (Brasília) | "
              f"{r.expected_minutes} min | faixa de {_brt(r.starts_at)} até {_brt(r.ends_at)} | texto: {r.message or '(padrão do app)'}")
    return 0


async def cancelar(alvo: str) -> int:
    async with async_session_maker() as db:
        q = update(SystemNotice).where(SystemNotice.is_active == True)  # noqa: E712
        if alvo != "todos":
            if not alvo.isdigit():
                print('ERRO: --cancelar aceita o número do aviso ou "todos"')
                return 2
            q = q.where(SystemNotice.id == int(alvo))
        res = await db.execute(q.values(is_active=False))
        await db.commit()
    print(f"{res.rowcount} aviso(s) cancelado(s)")
    return 0 if res.rowcount else 1


async def agendar(a) -> int:
    agora = datetime.now(timezone.utc)
    marcado = _lido(a.quando)
    if marcado <= agora:
        print(f"ERRO: {_brt(marcado)} (Brasília) já passou; agora são {_brt(agora)}")
        return 2
    if not 1 <= a.minutos <= 120:
        print("ERRO: --minutos tem que ficar entre 1 e 120")
        return 2
    if a.mensagem and len(a.mensagem) > 300:
        print("ERRO: --mensagem passa de 300 caracteres")
        return 2
    comeca = agora if a.horas_antes is None else marcado - timedelta(hours=max(0.0, a.horas_antes))
    termina = marcado + timedelta(minutes=a.minutos + MARGEM_FIM_MIN)
    print(f"manutenção {_brt(marcado)} (Brasília), {a.minutos} min, faixa de {_brt(comeca)} até {_brt(termina)}, texto: {a.mensagem or '(padrão do app)'}")
    if a.simular:
        print("SIMULACAO: nada foi gravado")
        return 0
    async with async_session_maker() as db:
        igual = (await db.execute(
            select(SystemNotice.id).where(SystemNotice.is_active == True, SystemNotice.scheduled_at == marcado)  # noqa: E712
        )).first()
        if igual:
            print(f"ERRO: já existe o aviso {igual[0]} para esta hora; cancele com --cancelar {igual[0]} se quiser trocar")
            return 1
        novo = SystemNotice(kind="maintenance", message=(a.mensagem or None), starts_at=comeca, scheduled_at=marcado,
                            expected_minutes=a.minutos, ends_at=termina, is_active=True)
        db.add(novo)
        await db.commit()
        await db.refresh(novo)
    print(f"OK: aviso {novo.id} criado")
    return 0


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quando", help='hora de Brasília, "AAAA-MM-DD HH:MM"')
    ap.add_argument("--minutos", type=int, default=2, help="quanto tempo o sistema deve ficar fora do ar (padrão 2)")
    ap.add_argument("--mensagem", help="texto próprio da faixa (vazio usa o texto padrão do app)")
    ap.add_argument("--horas-antes", type=float, default=None, help="a faixa só aparece a partir de tantas horas antes (padrão: já)")
    ap.add_argument("--simular", action="store_true", help="mostra o que seria criado e não grava")
    ap.add_argument("--listar", action="store_true")
    ap.add_argument("--cancelar", metavar="ID|todos")
    a = ap.parse_args()
    if a.listar:
        return await listar()
    if a.cancelar:
        return await cancelar(a.cancelar)
    if not a.quando:
        ap.error('informe --quando "AAAA-MM-DD HH:MM", --listar ou --cancelar')
    return await agendar(a)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))

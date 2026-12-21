"""Avisa por notificação push (Web Push) os aparelhos de TODAS as lojas, em todos os papéis, que haverá manutenção.

Roda dentro do contêiner do backend, lendo o script pela entrada padrão (nada precisa ser copiado para lá):

    cat avisar_manutencao.py | ssh ... 'docker exec -i provador-backend python - --simular'
    cat avisar_manutencao.py | ssh ... 'docker exec -i provador-backend python -'

--simular só conta os destinatários, não envia nada. Sem opções usa o texto padrão abaixo.
Usa o mesmo caminho dos avisos de venda e estoque (web_push_service.notify_tenant). Só chega em aparelho que já
ativou as notificações; quem não ativou vê o aviso no app (faixa de manutenção) quando ela existir.
"""
import argparse
import asyncio
import sys

from sqlalchemy import select

from app.core.database import async_session_maker
from app.core.rls import bypass_on
from app.models.notification import WebPushSubscription
from app.models.user import User
from app.services import web_push_service

TITULO = "Manutenção hoje às 21:00"
TEXTO = "O Provador fica fora do ar por cerca de 2 minutos. O que você salvou fica guardado e o app volta sozinho."
TODOS_OS_PAPEIS = ("admin", "manager", "seller", "cashier")


async def aparelhos_por_loja() -> dict[int, int]:
    """Quantos aparelhos ativos cada loja tem (usuário ativo, inscrição ativa)."""
    async with async_session_maker() as db:
        await bypass_on(db)
        rows = (await db.execute(
            select(WebPushSubscription.tenant_id)
            .join(User, User.id == WebPushSubscription.user_id)
            .where(WebPushSubscription.is_active == True, User.is_active == True)  # noqa: E712
        )).all()
    contagem: dict[int, int] = {}
    for (tenant_id,) in rows:
        contagem[tenant_id] = contagem.get(tenant_id, 0) + 1
    return contagem


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--titulo", default=TITULO)
    ap.add_argument("--texto", default=TEXTO)
    ap.add_argument("--tag", default="manutencao")
    ap.add_argument("--simular", action="store_true")
    args = ap.parse_args()

    if not web_push_service.enabled():
        print("ERRO: sem chaves VAPID, nada pode ser enviado")
        return 2
    por_loja = await aparelhos_por_loja()
    total = sum(por_loja.values())
    print(f"destinatarios: {total} aparelho(s) em {len(por_loja)} loja(s): " + ", ".join(f"loja {t}={n}" for t, n in sorted(por_loja.items())))
    print(f"titulo: {args.titulo}")
    print(f"texto:  {args.texto}")
    if args.simular:
        print("SIMULACAO: nada foi enviado")
        return 0
    if total == 0:
        print("ERRO: nenhum aparelho inscrito")
        return 1

    enviados = removidos = 0
    for tenant_id in sorted(por_loja):
        r = await web_push_service.notify_tenant(
            tenant_id, args.titulo, args.texto, "/", roles=TODOS_OS_PAPEIS, tag=args.tag)
        print(f"loja {tenant_id}: {r}")
        enviados += r.get("sent", 0)
        removidos += r.get("removed", 0)
    print(f"RESULTADO: {enviados} de {total} aparelho(s) aceitos pelo servico de notificacao, {removidos} inscricao(oes) morta(s) removida(s)")
    return 0 if enviados > 0 else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))

"""
Matriz de permissões por papel (fonte única).

Papéis, do menor para o maior: caixa < vendedor < gerente < admin. Cada regra diz o MENOR papel
que pode chamar a rota; quem tem papel maior também pode. A primeira regra que casar vence.
Rota autenticada que não casa com nenhuma regra exige GERENTE (falha fechada).

O que cada papel faz (o mesmo texto da tela "Adicionar membro" do app):
- caixa: só o PDV (vender, cobrar, cadastrar cliente, consultar produto).
- vendedor: vende e consulta; edita cliente, faz devolução e envio condicional, consulta estoque, imprime etiqueta.
- gerente: produtos, variações, entradas, fornecedores, despesas, relatórios e painel.
- admin: tudo, mais equipe, dados da loja, PIX, descontos, maquininhas, estornos e apagar registros.

As regras valem em ADDIÇÃO aos guards já escritos nas rotas (require_role): vale o mais restritivo.
Para mudar uma permissão, edite a lista RULES e rode tests/test_permissions.py.
"""
import re
from typing import Iterable, Optional

from fastapi import Depends, HTTPException, Request, status
from fastapi.dependencies.utils import get_parameterless_sub_dependant
from fastapi.routing import APIRoute

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.models.user import User, UserRole

RANK = {UserRole.CASHIER: 1, UserRole.SELLER: 2, UserRole.MANAGER: 3, UserRole.ADMIN: 4}
CASHIER, SELLER, MANAGER, ADMIN = UserRole.CASHIER, UserRole.SELLER, UserRole.MANAGER, UserRole.ADMIN

# quem pode, em palavras da loja (a mensagem ia para a tela com o nome do papel em inglês)
WHO_CAN = {
    CASHIER: "Entre com um usuário da loja.", SELLER: "Só vendedor, gerente ou administrador pode fazer isso.",
    MANAGER: "Só gerente ou administrador pode fazer isso.", ADMIN: "Só o administrador da loja pode fazer isso.",
}

READ = {"GET"}
WRITE = {"POST", "PUT", "PATCH", "DELETE"}
ANY = None  # qualquer método

# (métodos, regex do caminho SEM o prefixo /api/v1, papel mínimo)
RULES: list[tuple[Optional[set], str, UserRole]] = [
    # ── admin ────────────────────────────────────────────────────────────────
    ({"GET"}, r"^/team(/\{user_id\})?$", MANAGER),  # gerente consulta a equipe; só admin altera
    ({"GET"}, r"^/store/loyalty-settings$", CASHIER),   # o PDV precisa saber se há programa e quanto vale o ponto; só o admin muda
    (ANY, r"^/(audit|team|store|mp-connect|error-logs|perf)(/|$)", ADMIN),
    ({"POST"}, r"^/client-logs$", CASHIER),
    ({"GET", "POST"}, r"^/legal/(status|accept)$", CASHIER),  # todo usuário aceita os próprios termos
    # LGPD: anonimizar e ver quem acessou é do admin; exportar a pedido do titular, gerente ou admin
    ({"POST"}, r"^/customers/\{customer_id\}/anonymize$", ADMIN),
    ({"GET"}, r"^/customers/\{customer_id\}/access-log$", ADMIN),
    ({"POST"}, r"^/customers/\{customer_id\}/loyalty/adjust$", ADMIN),
    ({"GET"}, r"^/customers/\{customer_id\}/loyalty$", CASHIER),
    ({"GET"}, r"^/customers/\{customer_id\}/export$", MANAGER),
    (ANY, r"^/auth/register$", ADMIN),
    (ANY, r"^/notifications/(send|test)(/|$)|^/notifications/inbox/push-now$", ADMIN),
    (ANY, r"^/pdv/(store/setup|cielo-pix/register-webhook)$", ADMIN),
    (WRITE, r"^/pdv/terminals(/|$)", ADMIN),
    ({"POST"}, r"^/pdv/(orders/\{sale_id\}|pix/\{payment_id\})/refund$", ADMIN),
    ({"POST"}, r"^/sales/\{sale_id\}/cancel$", ADMIN),
    ({"PATCH"}, r"^/sales/\{sale_id\}/customer$", MANAGER),
    ({"GET"}, r"^/stock-entries/removals$", MANAGER),  # Saídas sem venda: mostra custo, gerente para cima
    ({"POST"}, r"^/reports/stock-check/writeoff$", ADMIN),  # baixa de estoque pela Conferência
    (ANY, r"^/stock-import(/|$)", MANAGER),  # importar estoque inicial por planilha
    ({"POST"}, r"^/finance/(setup|accounts)$", ADMIN),  # implantar o financeiro e criar conta: só admin
    ({"PUT"}, r"^/finance/accounts/\{account_id\}/pix$", ADMIN),
    ({"PUT"}, r"^/finance/card-auto$", ADMIN),  # repasse automático da maquininha: só admin
    (ANY, r"^/gifts(/|$)", ADMIN),  # brinde: só admin dá, cancela, devolve e vê o custo (decisão do dono)
    ({"POST"}, r"^/finance/accounts/\{account_id\}/adjust$", ADMIN),  # ajustar saldo: só admin
    ({"PATCH"}, r"^/finance/accounts/\{account_id\}$", ADMIN),  # corrigir saldo de partida / nome: só admin
    ({"POST"}, r"^/finance/closings/\{year\}/\{month\}/reopen$", ADMIN),  # reabrir mês fechado: só admin
    ({"POST"}, r"^/finance/approvals/\{approval_id\}/(approve|reject)$", ADMIN),  # votar nos pedidos de saldo de banco: só admin
    (ANY, r"^/finance(/|$)", ADMIN),  # o Financeiro inteiro (saldos, extrato, transferências, contas a pagar...): só admin (decisão do dono)
    ({"POST"}, r"^/receivables/receive$", CASHIER),  # receber crediário é dinheiro entrando, como no caixa
    ({"GET"}, r"^/receivables(/|$)", CASHIER),  # quem recebe no balcão precisa ver quanto ela deve
    (ANY, r"^/receivables(/|$)", MANAGER),  # crediário antigo, cancelar lançamento, mudar vencimento, desfazer recebimento
    (ANY, r"^/cash/sessions(/|$)", MANAGER),  # histórico dos caixas
    (ANY, r"^/cash(/|$)", CASHIER),  # abrir, movimentar e fechar o caixa: todo papel
    ({"POST"}, r"^/returns/reconcile-status$", ADMIN),
    ({"POST"}, r"^/conditional-shipments/(notifications|sla)/", ADMIN),
    ({"POST", "PUT", "DELETE"}, r"^/payment-discounts/(\{discount_id\})?$", ADMIN),
    ({"DELETE"}, r"^/(products|categories|suppliers|stock-entries)/\{[a-z_]+\}$", ADMIN),
    ({"DELETE"}, r"^/expenses(/categories)?/\{[a-z_]+\}$", ADMIN),

    # ── caixa (PDV) ──────────────────────────────────────────────────────────
    ({"GET", "POST"}, r"^/sales/?$", CASHIER),
    ({"GET"}, r"^/sales/(daily-total|period-summary|number/\{sale_number\}|\{sale_id\})$", CASHIER),
    ({"GET"}, r"^/sales/\{sale_id\}/receipt(/pdf)?$", CASHIER),
    ({"POST"}, r"^/sales/\{sale_id\}/receipt/send-whatsapp$", CASHIER),
    ({"POST"}, r"^/pdv/(orders|payment|pix/start|pix/generate-qr|pix/\{sale_id\}|terminal/start)$", CASHIER),
    ({"POST"}, r"^/pdv/orders/\{sale_id\}/confirm$", CASHIER),
    ({"POST"}, r"^/pdv/orders/\{sale_id\}/cancel$", MANAGER),
    ({"GET"}, r"^/pdv/(devices|mp-terminals|terminals|pending-sales|orders/.+|payment/.+|pix/.+)$", CASHIER),
    ({"GET", "POST"}, r"^/customers/?$", CASHIER),
    ({"GET"}, r"^/customers/\{customer_id\}(/purchases)?$", CASHIER),
    ({"POST"}, r"^/payment-discounts/calculate$", CASHIER),
    ({"GET"}, r"^/payment-discounts/", CASHIER),
    # mostram custo e fornecedor: antes da regra geral de produtos, senão ela vale primeiro e o caixa recebia a lista de fornecedores
    (ANY, r"^/products/(\{product_id\}/suppliers|fifo-costs|grouped-debug)$", MANAGER),
    ({"GET"}, r"^/(products|product-variants|categories|looks)(/|$)", CASHIER),
    # configurações do WhatsApp: só admin altera (ler respostas rápidas e etiquetas é de vendedor para cima)
    (ANY, r"^/whatsapp/(profile|away)$", ADMIN),
    (WRITE, r"^/whatsapp/(quick-replies|labels)(/|$)", ADMIN),
    (ANY, r"^/catalog-feed(/|$)", ADMIN),  # link do catálogo da Meta: configuração da loja
    (ANY, r"^/whatsapp/greeting$", ADMIN),  # saudação automática: configuração da loja
    (ANY, r"^/whatsapp/connect(/|$)", ADMIN),  # ligar o número pelo Embedded Signup (token de negócio da loja)
    ({"GET"}, r"^/whatsapp/costs$", MANAGER),  # quanto o WhatsApp cobrou: dinheiro, só gerente
    (ANY, r"^/whatsapp(/|$)", SELLER),  # caixa de conversas do WhatsApp da loja
    ({"GET"}, r"^/auth/(me)$", CASHIER),
    ({"POST"}, r"^/auth/logout$", CASHIER),
    (ANY, r"^/notifications/(inbox|token|web-push)(/|$)", CASHIER),

    # ── vendedor ─────────────────────────────────────────────────────────────
    ({"PUT"}, r"^/customers/\{customer_id\}$", SELLER),
    ({"GET", "POST"}, r"^/returns/", SELLER),
    (ANY, r"^/supplier-returns(/|$)", MANAGER),
    ({"POST"}, r"^/conditional-shipments/\{shipment_id\}/", SELLER),
    ({"DELETE"}, r"^/conditional-shipments/\{shipment_id\}$", MANAGER),
    (ANY, r"^/conditional-shipments(/|$)", SELLER),
    ({"GET"}, r"^/inventory/(alerts|movements|product)(/|$)", SELLER),
    ({"GET"}, r"^/label-printers/(default|print/jobs|print/preview)$|^/label-printers/?$", SELLER),
    ({"POST"}, r"^/label-printers/print(/batch)?$", SELLER),
    ({"POST"}, r"^/labels/pdf(/entry/\{entry_id\})?$", SELLER),  # vendedor imprime etiqueta
    (ANY, r"^/labels/(queue|prints|print-state|entry)(/|$)", SELLER),  # fila de etiquetas e histórico de impressão
    ({"GET"}, r"^/labels/sizes$", SELLER),  # tamanhos de adesivo e quantas cabem por folha
    ({"GET"}, r"^/ai/status$", SELLER),
    ({"GET"}, r"^/suggestions/", SELLER),
    ({"POST", "GET", "DELETE"}, r"^/wishlist/(\{wishlist_id\}|customer/\{customer_id\})?$", SELLER),

    # conferir o recebimento de uma entrada: toda a equipe da loja confere junto (zerar para todos é do gerente: cai na regra abaixo)
    ({"GET"}, r"^/stock-entries/\{entry_id\}/receipt-check$", SELLER),
    ({"POST"}, r"^/stock-entries/\{entry_id\}/receipt-check/apply$", SELLER),

    # ── gerente ──────────────────────────────────────────────────────────────
    (ANY, r"^/(reports|dashboard|expenses|suppliers|stock-entries)(/|$)", MANAGER),
    (ANY, r"^/sales/reports/", MANAGER),
    (ANY, r"^/wishlist/demand$", MANAGER),
    (WRITE, r"^/(products|product-variants|categories|looks|inventory|label-printers|suggestions)(/|$)", MANAGER),
    ({"POST"}, r"^/ai/scan-product$", MANAGER),
    (WRITE, r"^/customers/", MANAGER),
    ({"GET"}, r"^/inventory/", MANAGER),
]
_COMPILED = [(m, re.compile(rx), role) for m, rx, role in RULES]
DEFAULT_ROLE = MANAGER
API_PREFIX = "/api/v1"


def required_role(method: str, path_template: str) -> UserRole:
    """Papel mínimo para (método, caminho do roteador, ex.: /products/{product_id}/price)."""
    path = path_template[len(API_PREFIX):] if path_template.startswith(API_PREFIX) else path_template
    for methods, rx, role in _COMPILED:
        if (methods is None or method in methods) and rx.search(path):
            return role
    return DEFAULT_ROLE


def allowed_roles(method: str, path_template: str) -> set[UserRole]:
    need = RANK[required_role(method, path_template)]
    return {r for r, k in RANK.items() if k >= need}


def apply_permission_matrix(app) -> int:
    """Insere a checagem de papel em toda rota que exige login. Devolve quantas rotas receberam."""
    from app.api import deps

    def has_auth(route: APIRoute) -> bool:
        stack = [route.dependant]
        while stack:
            d = stack.pop()
            if d.call in (deps.get_current_user, deps.get_current_active_user, deps.get_current_tenant_id):
                return True
            stack.extend(d.dependencies)
        return False

    n = 0
    for route in app.routes:
        if not isinstance(route, APIRoute) or not has_auth(route):
            continue
        by_method = {m: required_role(m, route.path_format) for m in route.methods if m not in ("HEAD", "OPTIONS")}
        if not by_method:
            continue

        route.dependant.dependencies.insert(
            0,
            get_parameterless_sub_dependant(depends=Depends(_make_dependency(by_method)), path=route.path_format),
        )
        n += 1
    return n


def _make_dependency(by_method: dict[str, UserRole]):
    from app.api import deps

    async def permission_matrix(
        request: Request,
        current_user: User = Depends(deps.get_current_active_user),
        db: AsyncSession = Depends(get_db),
    ):
        role = current_user.role if isinstance(current_user.role, UserRole) else UserRole(str(current_user.role).lower())
        # cost_mask.CostMaskMiddleware esconde custo/lucro/margem da resposta para caixa e vendedor
        request.state.user_role = role.value
        need = by_method.get(request.method)
        if need is not None and RANK[role] < RANK[need]:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Permissão negada. {WHO_CAN[need]}",
            )
        # histórico de alterações: guarda o "antes" e, se a rota terminar bem, grava o registro
        from app.services.audit_trail import begin_trail, finish_trail
        ctx = await begin_trail(request, db, current_user) if request.method != "GET" else None
        yield
        await finish_trail(request, db, current_user, ctx)

    return permission_matrix

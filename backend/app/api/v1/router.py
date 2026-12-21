"""
Router principal da API v1.

Este módulo agrega todos os routers de endpoints da API v1,
centralizando o registro de rotas no aplicativo FastAPI.

Routers incluídos:
    - /auth: Autenticação (register, login, logout, refresh)
    - /products: CRUD de produtos + lookups (SKU, barcode, low-stock)
    - /sales: Processamento de vendas + relatórios
    - /inventory: Controle de estoque (add, remove, alerts, movements)
    - /customers: CRUD de clientes + histórico de compras
    - /categories: CRUD de categorias com hierarquia

Uso:
    from app.api.v1.router import api_router
    app.include_router(api_router)
"""

from fastapi import APIRouter

from app.api.v1.endpoints import (
    public_catalog,
    system_notice,
    legal,
    labels,
    pdf_files,
    error_logs,
    perf,
    auth,
    audit,
    mp_connect,
    pdv,
    label_printers,
    products,
    products_grouped,
    product_media,
    sales,
    inventory,
    customers,
    categories,
    stock_entries,
    dashboard,
    conditional_shipments,
    notifications,
    reports,
    payment_discounts,
    team,
    ai,
    debug,
    returns,
    supplier_returns,
    gifts,
    stock_counts,
    entry_receipt_check,
    cash_register,
    finance,
    receivables,
    catalog_feed,
    stock_import,
    looks,
    whatsapp_connect,
    whatsapp_inbox,
    whatsapp_settings,
    wishlist,
    suggestions,
    expenses,
    store,
    suppliers,
    supplier_insights,
)
from app.api.v1 import product_variants
from app.api.v1 import code_lookup


# Router principal da API v1
api_router = APIRouter(prefix="/api/v1")


# ============================================================================
# INCLUIR TODOS OS ROUTERS DE ENDPOINTS
# ============================================================================

# Catálogo público — sem autenticação (site wamodafitness.com.br)
api_router.include_router(public_catalog.router)
api_router.include_router(system_notice.router)  # aviso de manutenção para todos os usuários (sem login)
api_router.include_router(labels.public_router)  # link https do PDF de etiquetas (token assinado na URL)
api_router.include_router(pdf_files.public_router)  # link https dos demais PDFs (comprovante, relatórios, estoque)
api_router.include_router(catalog_feed.public_router)  # feed CSV lido pela Meta (token na URL)

# Autenticação e autorização
api_router.include_router(
    auth.router,
    tags=["Autenticação"]
)

# Produtos agrupados por variantes (deve vir ANTES de products para evitar conflito com /{product_id})
api_router.include_router(
    products_grouped.router,
    tags=["Produtos Agrupados"]
)

# Gerenciamento de produtos
api_router.include_router(
    products.router,
    tags=["Produtos"]
)

# Galeria de mídia de produtos
api_router.include_router(
    product_media.router,
    tags=["Galeria de Produtos"]
)

# Variantes de produtos (tamanhos/cores)
# Resolvedor de código lido: ANTES de product_variants (senão /lookup cai em /{variant_id})
api_router.include_router(code_lookup.router)
api_router.include_router(
    product_variants.router,
    tags=["Variantes de Produto"]
)

# Processamento de vendas e relatórios
api_router.include_router(
    sales.router,
    tags=["Vendas"]
)

# Controle de estoque
api_router.include_router(
    inventory.router,
    tags=["Estoque"]
)

# Gerenciamento de clientes
api_router.include_router(
    customers.router,
    tags=["Clientes"]
)

# Gerenciamento de categorias
api_router.include_router(
    categories.router,
    tags=["Categorias"]
)



# Gerenciamento de entradas de estoque
api_router.include_router(
    stock_entries.router,
    tags=["Entradas de Estoque"]
)

# Dashboard - Estatísticas e métricas
api_router.include_router(
    dashboard.router,
    prefix="/dashboard",
    tags=["Dashboard"]
)

# Envios Condicionais (Try Before You Buy)
api_router.include_router(
    conditional_shipments.router,
    tags=["Envios Condicionais"]
)

# Notificações Push
api_router.include_router(
    notifications.router,
    tags=["Notificações"]
)

# Relatórios (Vendas, Caixa, Clientes)
api_router.include_router(
    reports.router,
    tags=["Relatórios"]
)

# Descontos por Forma de Pagamento
api_router.include_router(
    payment_discounts.router,
    tags=["Descontos de Pagamento"]
)

# Gerenciamento de Equipe (Usuários da Loja)
api_router.include_router(
    team.router,
    prefix="/team",
    tags=["Equipe"]
)

# AI - Scanner de Produtos com IA
api_router.include_router(
    ai.router,
    tags=["IA"]
)

# Debug - Logs em tempo real (apenas desenvolvimento). Em produção as rotas ficam fora:
# eram públicas (ler, escrever e apagar o log sem login).
from app.core.config import settings as _settings
if _settings.ENVIRONMENT != "production":
    api_router.include_router(
        debug.router,
        prefix="/debug",
        tags=["Debug"]
    )

# Devoluções de Vendas
api_router.include_router(
    returns.router,
    tags=["Devoluções"]
)

# Conferência de estoque salva
api_router.include_router(stock_counts.router)
api_router.include_router(entry_receipt_check.router)
api_router.include_router(stock_import.router)
api_router.include_router(cash_register.router)
api_router.include_router(finance.router)
api_router.include_router(receivables.router)
api_router.include_router(catalog_feed.router)

# Devolução ao fornecedor
api_router.include_router(supplier_returns.router, tags=["Devolução ao fornecedor"])
api_router.include_router(gifts.router, tags=["Brindes"])

# Lookbook
api_router.include_router(looks.router, tags=["Looks"])
api_router.include_router(whatsapp_connect.router, tags=["WhatsApp"])
api_router.include_router(whatsapp_inbox.router, tags=["WhatsApp"])
api_router.include_router(whatsapp_settings.router, tags=["WhatsApp"])
api_router.include_router(wishlist.router, tags=["Wishlist"])
api_router.include_router(suggestions.router)

# Despesas Operacionais e P&L
api_router.include_router(expenses.router)

# Branding e configuração da loja
api_router.include_router(store.router, tags=["Loja"])

# Catálogo de Fornecedores (análises ANTES: /suppliers/ranking não pode virar /suppliers/{id})
api_router.include_router(supplier_insights.router)
api_router.include_router(suppliers.router)
api_router.include_router(suppliers.product_supplier_router)

# Audit Log
api_router.include_router(audit.router)

# Registro de erros (admin lê; o app envia erros)
api_router.include_router(error_logs.router)
api_router.include_router(perf.router)

# Termos de Uso e Política de Privacidade (versão pública, situação e aceite)
api_router.include_router(legal.router)

# Etiqueta do verso em PDF (folha A4 ou rolo)
api_router.include_router(labels.router)

# PDV — Mercado Pago In-Store (terminais, pagamento QR, webhooks)
api_router.include_router(pdv.router)

# MP Connect OAuth — conecta conta MP do lojista (multi-tenant)
api_router.include_router(mp_connect.router)

# Etiquetas e Impressão (Elgin L42 Pro — ZPL via Ethernet/USB/Serial)
api_router.include_router(label_printers.router)

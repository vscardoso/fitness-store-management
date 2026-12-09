# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Fluxo de trabalho (leia antes de mexer)
Duas sessões (PC e nuvem) escrevem na mesma `main`; regras completas em `docs/COORDENACAO.md`. As que mais importam: uma linha só (a `main`); branch de trabalho no máximo 2 dias e sempre enviada ao GitHub; o SIT é a `main` com as chaves ligadas, nunca uma branch própria (`.\ambiente-teste.ps1 conferir`); trabalho pela metade entra atrás de chave em `mobile/constants/features.ts`; um escritor por área (registrar na tabela de `docs/COORDENACAO.md`); nada de cherry-pick entre linhas; log de sessão em `docs/log/`, não neste arquivo. Comece a sessão com `.\scripts\status_linhas.ps1` e `git pull --rebase origin main`.

## Stack
FastAPI (Python 3.11) + React Native/Expo + Next.js (landing page). Para mudanças multi-camada ver AGENT_ORCHESTRATION.md (comando `🔄 FULL-STACK`).

## Backend: 3 camadas
`API → Service → Repository`. Nunca acessar DB na API, nunca lógica de negócio no Repository.
- Tudo async/await com AsyncSession
- Soft delete OBRIGATÓRIO: `is_active=False`, NUNCA hard delete
- Modelos extendem `BaseModel` (id, created_at, updated_at, is_active, **tenant_id**) — `backend/app/models/base.py`
- **Multi-tenancy**: todo modelo tem `tenant_id` (FK para `stores.id`). Endpoints filtram por tenant via `X-Tenant-Id` header.
- BaseRepository já tem: get, get_multi, create, update, delete, count, exists, get_by_field
- Auth deps: `get_current_user`, `require_role()` — `backend/app/api/deps.py`
- Enums centralizados: `backend/app/models/enums.py`

## Estoque: todo produto vinculado a StockEntry
`initial_stock > 0` cria entrada INITIAL_INVENTORY automaticamente. Fluxo: StockEntry → EntryItem (FIFO) → Inventory.quantity. EntryType: TRIP, ONLINE, LOCAL, INITIAL_INVENTORY, ADJUSTMENT, RETURN, DONATION.

## Mobile
- Expo Router file-based, React Query para server state, Zustand para client state
- Após mutations: `queryClient.invalidateQueries()` SEMPRE
- API URL: `mobile/constants/Config.ts` (único lugar)
- **Loading automático**: todas as requests mostram loading overlay via `loadingManager`. Para controlar:
  - `{ headers: { 'X-Skip-Loading': 'true' } }` — desabilita loading
  - `{ headers: { 'X-Loading-Message': 'Salvando...' } }` — mensagem customizada
- **Token refresh automático**: interceptor em `mobile/services/api.ts` tenta refresh silencioso em 401 antes de forçar logout
- UI: sem Dividers, usar margin/gap. `headerShown: false` em telas com header custom.
- Componentes UI reutilizáveis em `mobile/components/ui/`: PageHeader, BottomSheet, ConfirmDialog, EmptyState, StatCard, Badge, DateTimeInput, etc.

## Web (Landing Page)
Landing page em `web/` focada em conversão para download do app mobile.

- **Framework:** Next.js 14+ (App Router)
- **Styling:** Tailwind CSS + shadcn/ui
- **Animações:** Framer Motion
- **Icons:** Lucide React
- **Deploy:** Vercel (planejado)

**Público-alvo:** Lojistas de fitness/suplementos que precisam de um sistema de gestão.

**Seções planejadas:** Hero → Problema/Solução → Funcionalidades → Screenshots → Depoimentos → CTA Final

**Padrões de UI:**
- Mobile-first (375px baseline)
- Sem emojis como ícones (usar Lucide React)
- Contraste mínimo 4.5:1
- Animações 150–300ms
- Tokens semânticos (nunca hex hardcoded nos componentes)

**Skill de design disponível:** `ui-ux-pro-max` em `.claude/skills/ui-ux-pro-max/` (instalada em 23/11/2026; usar ao criar ou revisar tela)
```bash
python3 .claude/skills/ui-ux-pro-max/scripts/search.py "fitness store ecommerce landing" --design-system --persist -p "FitnessStore"
```

## Comandos
```powershell
# Backend
cd backend && .\venv\Scripts\Activate.ps1
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
python migrate.py "descrição"   # migration: gera + aplica

# Mobile
cd mobile && .\expo-dev.ps1
.\expo-dev.ps1 -Tunnel          # device físico
.\kill-all.ps1                  # se travar

# Web
cd web && npm run dev
```

## Mudanças backend: Model → Schema → `python migrate.py` → Service → Endpoint
## Mudanças mobile: Type → Service → Component → Screen → invalidateQueries

## Modelos chave
- **Product**: name, sku, barcode, cost_price, sale_price → category, inventory, variants, media (galeria)
- **Customer**: loyalty_points, total_spent, customer_type (REGULAR/VIP/PREMIUM) — auto-upgrade R$10k/R$25k
- **Inventory**: quantity = sum(EntryItem.quantity_remaining) — nunca atualizar diretamente
- **Sale**: customer_id, total_amount, payment_method, status
- **ConditionalShipment**: envio condicional (try before you buy) — ConditionalShipmentItem com status PENDING/KEPT/RETURNED/LOST
- **Supplier / SupplierProduct**: fornecedores vinculados a produtos com preço e frequência
- **Trip**: viagem de compras com StockEntries associadas
- **Expense**: despesas operacionais (P&L)
- **Look**: combinações de produtos (outfit)

## Auth
`POST /api/v1/auth/login` → access_token + refresh_token. 401 → refresh silencioso → se falhar, limpa AsyncStorage + invalida React Query cache → redirect via _layout.tsx.

## Pitfalls
- SQL raw: usar `= true/false`, nunca `= 1/0` para BOOLEAN (PostgreSQL)
- Não mutar cache React Query manualmente
- Não criar produto com estoque sem StockEntry
- Não esquecer `tenant_id` ao criar registros manualmente (BaseRepository já cuida em operações normais)
- Botões com `position: absolute` devem ser evitados — usar scroll ou sticky footer adequado


## Slash commands do projeto (`.claude/commands/`)

- `/backend` — Modo backend expert: arquitetura 3 camadas, FIFO, multi-tenant, migrations
- `/mobile` — Modo mobile expert: Expo Router, React Query, Zustand, UI conventions
- `/web` — Modo web expert: Next.js 14, Tailwind, endpoints públicos, carrinho WhatsApp
- `/pdv` — Especialista PDV: TEF, Stone/Cielo, PIX, terminals, fluxo de checkout
- `/billing` — Especialista faturamento: assinaturas, Mercado Pago, MRR, DRE, churn
- `/fullstack` — Orquestração multi-camada: ADD-FIELD, NEW-FEATURE, MODIFY-FLOW, FIX, REFACTOR
- `/quick-reference` — Referência rápida: tipos, prompts UI-UPGRADE prontos, tokens, checklist


## Permissões bash

Os seguintes padrões de comando são seguros e podem ser aprovados automaticamente:
- cd para diretórios do projeto + py_compile
- cd para diretórios do projeto + pytest
- cd para diretórios do projeto + alembic

## Regras que valem sempre
O histórico datado (20/10 a 08/12/2026: o que foi feito, por quê, bugs achados) está em `docs/historico/CLAUDE_historico_ate_2026-12-09.md`. Ao mexer numa área, procure nele pelo nome da tela ou do serviço (`grep -n`) antes de alterar. Log de sessão novo vai em `docs/log/`, não aqui.

**Dados e dinheiro**
- Tudo ou nada: um commit no fim da operação (`flush` no meio) e `rollback` em qualquer erro. Repositório que commita sozinho recebe `commit=False` dentro de operação maior, e a validação vem ANTES dele.
- `Inventory.quantity` é a soma de `entry_items.quantity_remaining`; nunca gravar direto. Caminho novo que mexe em saldo chama `lock_stock` ou `lock_entry_items` (`app/services/stock_lock.py`) ANTES de ler o saldo.
- Dinheiro vem de UMA fonte: `money_ledger.period_totals` (receita líquida; a devolução abate no dia em que aconteceu), `FinanceService` (saldo calculado na hora, nada guardado) e `ExpenseService._build_period_result`. Nunca `sum(Sale.total_amount)` solto nem soma de páginas de lista no app. Tela de dinheiro segue a skill `tela-dinheiro-lojista`: todo número com uma palavra que diz o que é, nada repetido, a conta fecha.
- Pontos de fidelidade só por `LoyaltyService`. Custo posto = `unit_cost + extra_unit_cost`; peça já vendida mantém o custo da venda.
- Caixa e vendedor nunca veem custo: chave de custo segue o padrão do nome para o `cost_mask` pegar.

**Segurança**
- Toda busca por id filtra por tenant. Rota nova de API exige regra em `RULES` de `app/core/permissions.py`. Imagem enviada passa por `image_guard`. Nunca nome de marca no catálogo da Meta (risco de banimento), só produto com foto e o nome da loja como marca.

**Banco e deploy**
- Migração aditiva, id de revisão com até 32 caracteres, testada com alembic de verdade (upgrade, downgrade, upgrade), uma cabeça só (`tests/test_alembic_uma_cabeca.py`). Coluna nova de modelo entra em `_SQLITE_EXTRA_COLUMNS`. No Postgres: `= true/false` e nada de `GROUP BY coalesce(col, 'texto')`.
- Variável de ambiente nova entra em `deploy/docker-compose.prod.yml` E é aplicada à mão na cópia do compose em `/opt/provador`; só gravar no `.env.prod` não basta.

**Mobile**
- Carregar: `<ScreenLoader />`. Valor em reais: `Money` ou `FitText`. Foto: `LoadedImage` e `getThumbUrl`. Botão: `AppButton`. Cartão: `AppCard`. Cor por token (`Colors.light.*`), nunca hexadecimal solto.
- Sem altura fixa em conteúdo: use `minHeight` (trava: `mobile/scripts/test-sem-altura-fixa.mts`, no `npm test`; só pode diminuir a lista `sem-altura-fixa.baseline.json`; exceção escrita: `// altura-fixa-ok: motivo`). `aspectRatio` com `overflow: 'hidden'` corta texto. Altura fixa só em ícone, avatar e barra. Última peça sozinha numa grade com quebra fica centralizada (`justifyContent: 'center'`).
- `{!!x && ...}`, nunca `{x && ...}` (string vazia vira texto solto). Data de dia para o servidor: `dateToIso`, nunca `toISOString()`. Confirmação na web: `ConfirmDialog` ou `WebDialogLayer`, nunca `Portal` do Paper. Texto de tela diz Crediário, não "fiado".
- Tela nova de fase 2 nasce atrás de chave em `constants/features.ts` e precisa de ficha em `constants/help`.
- Antes de dizer pronto: `npx tsc --noEmit` em 0 erros e `npm test` verde.

**Testes**
- Backend: `TEST_DATABASE_URL` com arquivo próprio por rodada, `--no-cov`, nada de id fixo, `_limpa_loja_1` em teste que conta vendas ou receita. `tests/pg` usa Postgres descartável na porta 55432.
- Navegador: matar uvicorn e Metro antigos antes (respondem no lugar dos novos); Metro com `CI=1` não relê arquivo; build de teste do SIT em pasta nova e troca de nome para `dist-teste`.
- Mudança de PWA no iPhone: UMA peça por vez, só em build de teste, e o Victor confere no aparelho antes da próxima.

**Produção**
- Antes de QUALQUER mudança em produção, rodar a guarda (0 = livre, 10 = tem gente gravando): `cat deploy/guarda_publicacao.py | ssh -i ~/.ssh/provador_deploy root@204.168.144.151 'python3 - --status'`. A loja 2 (W.A Fitness) é real, nunca tocar nos dados dela.
- Toda mudança sobe primeiro no SIT para o Victor conferir; commit e push só depois do OK dele. Mudança de servidor (nginx, certbot) quem roda é o Victor.
- Sem travessão no texto escrito.

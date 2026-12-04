# CLAUDE.md — TechCity ERP

## Project summary
ERP system for **TechCity**, a Turkish e-commerce company selling (largely refurbished / returned) electronics across multiple marketplaces and a physical store. It covers the full product lifecycle: purchasing & goods receipt → quality control (QC) and part salvage → catalog enrichment → warehouse stock → multi-marketplace publishing, orders, returns and invoicing.

- The UI, domain language, docs and commit discussions are **Turkish**. The owner (Mert) writes in Turkish; reply to him in Turkish. Code identifiers are English.
- Read `HANDOFF.md` at the repo root first when resuming work — it lists uncommitted changes and the next steps.

## Tech stack (npm workspaces monorepo, Node ≥ 20)
| Path | Package | Role |
|---|---|---|
| `apps/api` | `@techcity/api` | NestJS + Prisma + PostgreSQL backend. Global prefix `/api`, port `3000`. Jest tests (`*.spec.ts` next to sources). |
| `apps/web` | `@techcity/web` | Main ERP web UI. React + TypeScript + Vite + React Query. Dev server `5173`, proxies `/api` → `localhost:3000`. |
| `apps/qc-desktop` | `@techcity/qc-desktop` | QC operator app. Electron (`electron/main.cjs`, `preload.cjs`) + React/Vite, dev port `5179` (strictPort). Tabs: `KK Muayene` (InspectTab) and `Envanterim` (InventoryTab). |
| `packages/shared` | `@techcity/shared` | Shared barcode helpers (`barcode.ts`) and RBAC permission definitions (`permissions.ts`). Must be built before api/web. |
| `e2e/` | — | Playwright E2E tests (`baseURL http://localhost:5173`, 1 worker, chromium). |
| `tools/print-agent` | — | Zero-dependency Node bridge (port `9191`, `PRINT_AGENT_PORT`) printing raw 50×30 mm labels to USB printers (Zjiang TSPL, Zebra ZPL). |
| `scripts/` | — | One-off Excel sample generators (marketplace import templates). |
| `docs/` | — | Turkish design docs / ADRs (QC desktop, physical store, marketplace roadmap v2/v3, consumables, Amazon receiving, performance audit). |

External services: **Gemini** (`gemini-2.5-flash`, fallback `gemini-2.0-flash`) for attribute inference and QC "virtual slicing"; **Serper** for product image search; **Icecat** for enrichment.

## Key modules & folders
### API (`apps/api/src`)
- `auth/` — JWT access/refresh, `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions('...')` decorator (permissions come from `packages/shared/src/permissions.ts`).
- `admin/` — RBAC / user admin. `audit/` — audit log.
- `catalog/` — products, brands, categories, equivalence groups, import, enrichment, Turkish catalog intelligence, HB category sync.
- `receiving/` — purchase batches, pre-accept, goods receipt.
- `qc/` — quality control, inspection, cell slicing, scrap/salvage.
- `store/` — physical store. `documents/`, `workflow/` — documents and task/workflow.
- `marketplace/` — the largest and most active module:
  - `adapters/{trendyol,hepsiburada,amazon,n11,idefix}` — one adapter per platform.
  - `listings/` (`marketplace-publish.service.ts`: quick publish, attribute auto-fill, status sync), `mapping/`, `sync/` (pricing, stock), `orders/`, `returns/`, `invoicing/`, `webhooks/`, `queues/`, `events/`, `logging/`, `core/`, `interfaces/`, `dto.ts`, `marketplace.controller.ts`.
  - Marketplace credentials are stored encrypted (AES-256-GCM, `MARKETPLACE_ENCRYPTION_KEY`) in the `MarketplaceAccount` table.
- `prisma/` — Prisma service. Schema & migrations in `apps/api/prisma/` (`schema.prisma`, `migrations/`, `seed.ts`, `perf_indexes.sql`).

### Web (`apps/web/src`)
- `pages/` — one page per module (`ProductList`, `ProductDetail`, `PurchaseBatches`, `GoodsReceipt`, `PreAccept`, `QualityControl`, `QcStaffTracking`, `Warehouses`, `MarketplacePanel`, `PhysicalStore`, `ServiceTickets`, `AdminPanel`, `Brands`, `CatalogImport`, `EquivalenceGroups`, `MyTasks`, ...).
- `components/` — large feature components, notably `MarketplaceCatalogView.tsx` (~1500 lines), `SendToMarketplaceModal.tsx`, `MarketplaceCategoryMappingStudio.tsx`, `CellInspectionStepper.tsx`, `LabelPrintModal.tsx`.
- `context/TabContext.tsx` — multi-tab workspace (`KeepAliveWorkspace`). `context/UiFeedbackContext.tsx` — toasts/notifications.
- `api.ts` — HTTP client; `types.ts` — shared FE types; `utils/` — `code128`, `directPrint` (print-agent), `virtualSlicer`, etc.

## Development setup
1. `cp .env.example .env` and fill secrets (never commit `.env`; it is gitignored).
2. `docker compose up -d` — Postgres 16, Redis 7, MinIO (`9000`, console `9001`). All bound to `127.0.0.1`.
3. `npm install` at the root.
4. `npm run db:generate && npm run db:migrate && npm run db:seed`
5. `npm run dev:api` (port 3000) and `npm run dev:web` (port 5173). QC desktop: `npm --prefix apps/qc-desktop run dev` (5179) or `npm --prefix apps/qc-desktop start` (Electron).

Important env vars: `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `PORT`, `WEB_ORIGIN`, `SEED_ADMIN_*`, `MARKETPLACE_ENCRYPTION_KEY`, `MARKETPLACE_AUTO_SYNC_ENABLED`, `HB_*`, `TRENDYOL_*`, `AMAZON_SP_*`, `GEMINI_API_KEY`, `SERPER_API_KEY`, `ICECAT_USERNAME`.

### Ports
| Service | Port |
|---|---|
| API | 3000 |
| Web (Vite) | 5173 |
| QC desktop (Vite) | 5179 |
| PostgreSQL | **5433 in the local `.env`** (docker-compose / `.env.example` use 5432 — see Known issues) |
| Redis | 6379 |
| MinIO | 9000 / 9001 |
| Print agent | 9191 |

### Common commands
```bash
npm run build                                   # shared → api → web
npm --prefix apps/api run build                 # nest build
npm --prefix apps/api test -- src/marketplace/  # jest (always run via npm --prefix ... test -- <path>)
npm --prefix apps/web run build                 # tsc --noEmit && vite build
npm --prefix apps/qc-desktop run build
npx playwright test                             # e2e (needs web + api running)
```

## Coding conventions
- TypeScript everywhere; no ESLint/Prettier config in the repo — match the surrounding file's style.
- API: NestJS modules/controllers/services; DTOs validated by a global `ValidationPipe({ whitelist, forbidNonWhitelisted, transform })`, so **every new request field must be declared on the DTO** or it will be rejected.
- Protect mutating endpoints with `@RequirePermissions('<module>.<action>')` (e.g. `marketplace.manage`) and add new permissions to `packages/shared/src/permissions.ts`.
- Schema changes go through Prisma migrations (`npm run db:migrate`), never manual DB edits.
- New marketplace behaviour belongs in the platform adapter behind the shared interfaces in `marketplace/interfaces/`; keep platform-specific quirks out of generic services.
- Web data fetching uses React Query; invalidate the relevant query keys (e.g. `['mp-pixa-catalog']`) after mutations. User-facing text is Turkish.
- Guard external calls (Serper, Gemini, live marketplace APIs) with `NODE_ENV !== 'test'` or mocks so unit tests stay offline.
- Add/update `*.spec.ts` alongside changed services, especially adapters.
- Commit style: Conventional Commits (`feat:`, `feat(qc):`, `fix:` ...). Work happens on `main`; only commit/push when asked.

## Active work / priority areas
- **Marketplace** (Trendyol, Hepsiburada first; Amazon, N11, Idefix next): zero-form "quick publish", automatic attribute/category/brand resolution, pricing (`manualOverridePrice`), live product-status sync (`POST /api/marketplace/accounts/:id/sync-product-statuses`).
- Pending per `HANDOFF.md`: "Durumları Kontrol Et" button + `lastError` display in `MarketplaceCatalogView.tsx`, then build/test, restart API, commit & push the 8 uncommitted backend/web files.
- **Quality control**: QC desktop inventory flow, virtual slicing, scrap/salvage.

## Known issues & gotchas
- **DB port mismatch**: `docker-compose.yml` exposes Postgres on `5432`, but the working local `.env` points to `localhost:5433`. Check which instance is actually running before debugging connection errors.
- **Hepsiburada**: the `inventory-uploads` endpoint only updates listings already matched in the store and returns `ListingNotFound` for new offers; new offers go through MPOP FastListing (`/product/api/products/fastlisting`). Errors are nested (`errors: [{ errors: ["ListingNotFound"] }]`).
- **Trendyol**: new product creation (Mod B) needs `cargoCompanyId`, which is not in `.env` — set it per store in the UI (Pazaryeri Entegrasyonu → Mağazalar & Ayarlar). New products sit ~48h in approval (`PENDING`).
- Marketplace `.env` keys are synced into encrypted `MarketplaceAccount` rows; changing `.env` alone does not update an existing account.
- The running API must be restarted after backend changes if it was not started with `--watch`.
- Sandboxed shells may block `localhost:5433`, live marketplace HTTP calls and `.git/index.lock`; rerun those outside the sandbox.
- `apps/web/vite.config.ts` allows `*.trycloudflare.com` hosts (used for tunnelled demos).
- Do not commit `.env`, `uploads/`, `storage/`, `Sample Data/` or the `.xlsx` manifests at the root.

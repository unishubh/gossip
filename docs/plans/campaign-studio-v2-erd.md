# Technical Execution Plan & ERD: Gossip Campaign Studio Overhaul

> **PRD Reference:** [campaign-studio-v2.md](file:///Users/shubham.shukla/Documents/gossip/docs/prds/campaign-studio-v2.md)  
> **Additional Scope Directive:** Hide the **Google Sheets & QR** (`leads`) navigation entry and UI view from end users (while keeping `/leads` and `/webhook` backend routes intact and protected by the auth gate when `APP_PASSWORD` is configured).

---

## 1. Entity-Relationship Diagram (ERD)

```mermaid
erDiagram
    AUDIENCES ||--o{ AUDIENCE_CONTACTS : "contains"
    AUDIENCES ||--o{ CAMPAIGNS : "optional_source"
    CAMPAIGNS ||--o{ CAMPAIGN_RECIPIENTS : "tracks_recipients"
    CAMPAIGNS ||--o{ MESSAGES : "dispatches"
    MESSAGES ||--o{ MESSAGE_STATUS_EVENTS : "audits"

    CAMPAIGNS {
        TEXT id PK
        TEXT template_name
        TEXT language_code
        TEXT parameter_format
        TEXT param_names
        TEXT header_config
        TEXT button_config
        TEXT audience_id FK
        TEXT status
        INTEGER total
        INTEGER queued
        INTEGER sent
        INTEGER delivered
        INTEGER failed
        DATETIME scheduled_at
        DATETIME created_at
        DATETIME updated_at
    }

    CAMPAIGN_RECIPIENTS {
        TEXT id PK
        TEXT campaign_id FK
        TEXT template_name
        TEXT language_code
        TEXT phone
        TEXT params
        TEXT status
        TEXT message_id
        INTEGER retry_count
        TEXT error_reason
        DATETIME campaign_created_at
        DATETIME created_at
        DATETIME updated_at
    }

    MESSAGES {
        TEXT id PK
        TEXT campaign_id FK
        TEXT phone
        TEXT status
        INTEGER retry_count
        DATETIME created_at
    }

    MESSAGE_STATUS_EVENTS {
        INTEGER id PK
        TEXT message_id FK
        TEXT status
        TEXT recipient_id
        TEXT raw_payload
        DATETIME created_at
    }

    AUDIENCES {
        TEXT id PK
        TEXT name
        INTEGER total_contacts
        DATETIME created_at
        DATETIME updated_at
    }

    AUDIENCE_CONTACTS {
        INTEGER id PK
        TEXT audience_id FK
        TEXT phone
        TEXT params
        DATETIME created_at
    }

    WORKSPACE_SETTINGS {
        TEXT key PK
        TEXT value
        DATETIME updated_at
    }
```

*(Existing `leads` table remains untouched in SQLite for webhook ingestion compatibility.)*

---

## 2. Database Schema & Migrations (`src/services/dbService.js`)

All migrations run idempotently in `initDatabase()` using `CREATE TABLE IF NOT EXISTS` and `ensureColumnExists()`:

1. **`audiences` & `audience_contacts` & `workspace_settings` (created before `campaigns` column alterations):**
   - `audiences (id TEXT PRIMARY KEY, name TEXT NOT NULL, total_contacts INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`
   - `audience_contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, audience_id TEXT NOT NULL, phone TEXT NOT NULL, params TEXT DEFAULT '[]', created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (audience_id) REFERENCES audiences(id) ON DELETE CASCADE)`
   - `workspace_settings (key TEXT PRIMARY KEY, value TEXT, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`
2. **`campaigns` additive columns:**
   - `language_code TEXT DEFAULT 'en_US'`
   - `parameter_format TEXT DEFAULT 'POSITIONAL'`
   - `param_names TEXT DEFAULT '[]'`
   - `header_config TEXT DEFAULT NULL` (`{ format, textParam, mediaLink, filename }`)
   - `button_config TEXT DEFAULT NULL` (`[{ index, subType, text }]`)
   - `audience_id TEXT REFERENCES audiences(id) ON DELETE SET NULL`
   - `scheduled_at DATETIME DEFAULT NULL`
   - `updated_at DATETIME DEFAULT CURRENT_TIMESTAMP`
3. **Indexes:**
   - `idx_campaign_recipients_campaign_status ON campaign_recipients(campaign_id, status)`
   - `idx_campaigns_status_scheduled ON campaigns(status, scheduled_at)`
   - `idx_messages_campaign_id ON messages(campaign_id)`
   - `idx_message_status_events_message_id ON message_status_events(message_id)`
   - `idx_audience_contacts_audience_id ON audience_contacts(audience_id)`
4. **Cascade-safe Delete & Hydration Integrity:**
   - `deleteCampaignById(id)` executes inside `db.transaction()` in FK dependency order: `message_status_events` -> `messages` -> `campaign_recipients` -> `campaigns`.
   - `hydrateRowsIntoSqlite()` uses `INSERT INTO messages (...) ... ON CONFLICT(id) DO UPDATE SET ...` instead of `INSERT OR REPLACE` (which performs `DELETE` + `INSERT` and would fail `SQLITE_CONSTRAINT_FOREIGNKEY` whenever `message_status_events` references `messages(id)`).

---

## 3. Concurrency, State Machine & Security Architecture

### A. Campaign & Queue Safety (`campaignService.js`, `queueService.js`, `messageTrackingService.js`)
- **Campaign statuses:** `scheduled` | `processing` | `paused` | `interrupted` | `completed` | `cancelled`
- **Recipient statuses:** `invalid` | `queued` | `sent` | `delivered` | `read` | `failed` | `cancelled` | `deleted` (Sheet tombstone only)
- **Atomic Recomputed Metrics:** `recomputeCampaignMetrics(campaignId)` computes `total`, `queued` (`status != 'invalid'`), `sent` (`message_id IS NOT NULL OR status IN ('sent','delivered','read')`), `delivered` (`status IN ('delivered','read')`), and `failed` (`status IN ('failed','invalid')`) inside the same `db.transaction()` as recipient updates (`create`, `pause`, `cancel`, `resume`, `retry`, `webhook`, `hydrate`).
- **Duplicate-Send & Pause/Cancel Guards:**
  - `queueService.js` tracks `inFlightRecordIds` (`Set`) and deduplicates `queue` by `recordId` inside `enqueueCampaignMessages()`.
  - `POST /campaign/:id/resume` and `POST /campaign/:id/retry-failed` atomically claim status (`UPDATE campaigns SET status = 'processing' WHERE id = ? AND status IN (...)`; require `changes === 1`, else `409`).
  - Inside `processQueue()`, verify `campaign.status === 'processing'` immediately before `sendCampaignMessage()`, before retry `queue.push()`, and guard recipient updates with `WHERE status = 'queued'`.
  - Inject `{ sendFn, sleepFn, delayMs }` into `queueService.js` for deterministic `<10ms` `node --test` unit/integration tests.

### B. Startup Recovery, Tombstoning & Scheduler
- **Google Sheet Tombstoning (`campaignSheetService.js`):**
  - `hydrateRowsIntoSqlite()` filters out `status === 'deleted'` *before* grouping into `campaignsMap` so deleted campaigns never resurrect, and preserves `cancelled` / `scheduled` / `interrupted` states accurately.
  - `DELETE /campaign/:id` enqueues `"deleted"` tombstones via `upsert_batch` and calls `await flushCampaignSheetQueue()` *before* deleting locally and returning HTTP 200.
  - On startup after hydration, `recoverInterruptedCampaigns()` marks any `processing` campaign with leftover `queued` rows as `interrupted`.
  - If `resume` or `retry-failed` runs after a non-Volume restart where `header_config`/`button_config` is `NULL` for a template requiring runtime header/button inputs, return `409` with clear details (or accept explicit override fields in the request body).
- **Scheduler (`schedulerService.js`):**
  - Uses an `isTickRunning` guard on the 30s interval and exports `runSchedulerTick(nowIso)` for deterministic testing; atomically claims due rows (`WHERE id = ? AND status = 'scheduled'`).

### C. Composite Meta Templates (`whatsappService.js`, `messageService.js`)
- `parseTemplateSchema()` enables `TEXT` header params (supporting both `header_text` and `header_text_named_params`), `IMAGE`/`VIDEO`/`DOCUMENT` media headers, and dynamic `URL` buttons (tracking 0-based `btn.index` and `hasDynamicParam`). Only `CAROUSEL`, `FLOW`, `COPY_CODE`, and `LIMITED_TIME_OFFER` remain blocked in `unsupportedFeatures`.
- `sendCampaignMessage()` emits:
  - `header` component when required (`{ type: "text", parameter_name?, text }` or `{ type: mediaType, [mediaType]: { link, ...(mediaType === "document" && filename ? { filename } : {}) } }`).
  - `body` component when `params.length > 0` (`parameter_name` when `NAMED`).
  - `button` components **only** for `hasDynamicParam === true` buttons (`{ type: "button", sub_type: "url", index: String(btn.index), parameters: [{ type: "text", text }] }`).

### D. Security, Auth & CORS (`src/middleware/auth.js`, `src/app.js`, controllers)
- **CORS & SPA Fallback (`src/app.js`):**
  - Expand `corsOptions.methods` to `["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]`.
  - Exclude `/auth`, `/settings`, `/audiences` (in addition to `/campaign`, `/send-test`, `/webhook`, `/leads`, `/templates`) from the `index.html` SPA catch-all.
- **Auth Middleware (`src/middleware/auth.js`):**
  - Active whenever `process.env.APP_PASSWORD` is set.
  - Public: `GET /`, `GET/POST /webhook`, `GET /auth/status`, `POST /auth/login`.
  - Protected: `/templates`, `/campaign`, `/send-test`, `/settings`, `/audiences`, **and `/leads`** (preventing unauthenticated PII exposure).
  - Uses `crypto.timingSafeEqual` for password & HMAC-SHA256 verification and enforces token expiration (`exp`).
- **SSRF & CSV Formula Guards:**
  - Validate `headerConfig.mediaLink` is `https:` and rejects `localhost`, loopback (`127.0.0.0/8`, `::1`), private (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`), and link-local/metadata (`169.254/16`, `fe80::/10`) hosts.
  - Neutralize formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) on `GET /campaign/:id/export` cells.

---

## 4. API Contracts

- `GET /auth/status` → `{ success, authEnabled, authenticated }`
- `POST /auth/login` (`{ password }`) → `{ success, token, expiresAt }` | `401`
- `GET /templates` → enriched templates (`schema` with header/body/footer/buttons/unsupportedFeatures)
- `POST /campaign/preview` → `{ total, validCount, invalidCount, hasHeaderRow, headers, headerWarning, missingColumns, firstRow, invalidRows }` (up to 500 `invalidRows`)
- `POST /campaign` → accepts CSV file OR `audienceId`, plus `templateName`, `languageCode`, `parameterFormat`, `paramNames`, `headerConfig`, `buttonConfig`, `scheduledAt`, `saveAudienceName`
- `GET /campaign` → `{ success, data, summary: { totalCampaigns, totalSent, totalDelivered, totalFailed, deliveryRate } }`
- `GET /campaign/:id` → campaign detail + `headerConfig`, `buttonConfig`, `scheduledAt`, `parameterFormat`, `paramNames`
- `POST /campaign/:id/pause` | `POST /campaign/:id/cancel` | `POST /campaign/:id/resume` | `POST /campaign/:id/retry-failed`
- `DELETE /campaign/:id` → Sheet tombstone flush + SQLite cascade delete (`409` if `processing`)
- `GET /campaign/:id/export` → UTF-8 BOM CSV with formula-injection escaping
- `GET /audiences`, `POST /audiences`, `DELETE /audiences/:id`
- `GET /settings`, `PUT /settings` → `{ defaultTestPhone, defaultCountryCode, messageDelayMs }`
- `POST /send-test` → accepts `headerConfig` and `buttonConfig` alongside body `components`

---

## 5. Frontend Component Tree (`frontend/src/`)

- **`frontend/src/App.jsx` (~150 lines thin shell):** Holds `activeView`, `templatesState`, `settings`, `authGate`, `monitorId`, and a single `campaignDraft` (`{ templateName, languageCode, parameterFormat, headerConfig, buttonConfig, file, audienceId, scheduledAt, firstRowParams, returnFromTest }`) so **"Send Test First" ↔ "← Back to Campaign"** preserves CSV/audience state cleanly. View-local state stays inside each view. All `Google Sheets & QR` (`leads`) nav/views, `QRCode` imports, and `fetchLeads`/`fetchGoogleSheetConfig` calls are removed from the end-user UI.
- **`frontend/src/api/client.js` & `frontend/src/utils/`:** Auth-aware `requestJson` (handling `401` in-place), plus pure helpers (`templateHelpers.js`, `formatters.js`).
- **`frontend/src/components/ui/`:** `EmptyState.jsx`, `SkeletonRows.jsx`, `ConfirmModal.jsx` (focus-trap + `Esc`), `StatusBadge.jsx`.
- **`frontend/src/components/Sidebar.jsx`:** 4 campaign nav items, static API pill (no pulse), **Settings** in `.sidebar-footer`, `<900px` sticky top bar + drawer.
- **`frontend/src/components/WhatsAppTemplatePreview.jsx`:** Fluid mobile mockup (`max-width: 320px; height: auto`), SVGs replacing emojis, live `TEXT`/media header & dynamic `URL` button preview, neutral fallback phone.
- **`frontend/src/components/CampaignsView.jsx`:** 3-card Broadcast Summary, 6-col table (`1280px` no scroll), stacked cards `<768px`, Delete confirmation, onboarding vs. filtered empty states (`Reset filters`).
- **`frontend/src/components/NewCampaignView.jsx`:** Form Left (`1.15fr`), Sticky Preview Right (`1fr`), locked `Language Code`, conditional Header/Button inputs, Saved Audience selector, inline invalid-row table (capped at 10 + expand), Pre-Flight Summary, **Send Test First** shortcut, Schedule Date/Time picker.
- **`frontend/src/components/SendTestView.jsx`:** Form Left, Sticky Preview Right, **← Back to Campaign** banner, schema-locked params + **Fill Meta Examples**, conditional Header/Button test inputs, human-readable **Test Delivery Receipt** + collapsible raw JSON.
- **`frontend/src/components/LiveMonitorView.jsx`:** Campaign Gauge + Pause/Cancel/Resume, 5 counters (no global ribbon), **Failures Summary** strip + **Retry Failed** + **Export Report (CSV)**, compact recipient table, skeleton loaders.
- **`frontend/src/components/SettingsModal.jsx` & `frontend/src/components/AuthGateModal.jsx`**.

---

## 6. Atomic Task Breakdown (Sequenced for Sequential Review & Verification)

1. **Task 1 — Schema, Migrations, Settings & Phone Utils:** Update `dbService.js` (new columns, `ON DELETE SET NULL`, `audiences`, `audience_contacts`, `workspace_settings`, 5 indexes), `phone.js` (configurable `defaultCountryCode`), `settingsService.js`, and `campaignService.js` (`recomputeCampaignMetrics`, `deleteCampaignById`, extended fields).
2. **Task 2 — Rich Meta Schema & Composite Dispatch:** Update `whatsappService.js` (`parseTemplateSchema` enabling media headers, text header params, dynamic URL buttons) and `messageService.js` (emitting `header`, `body`, and `hasDynamicParam`-only `button` components).
3. **Task 3 — Queue Control, Recovery, Tombstoning & Scheduler:** Update `campaignSheetService.js` (tombstone filtering, `ON CONFLICT(id) DO UPDATE`, status preservation), `queueService.js` (`inFlightRecordIds`, deduplication, guarded dispatch, injectable `{ sendFn, sleepFn, delayMs }`), `schedulerService.js` (`isTickRunning`, `runSchedulerTick`), and `server.js` (startup `interrupted` recovery + scheduler lifecycle).
4. **Task 4a — Auth Gate, CORS & SPA Fallback Exclusions:** Add `middleware/auth.js` (`timingSafeEqual`, HMAC expiry, protecting `/leads` + campaign/studio routes), `routes/auth.js`, and update `app.js` (CORS `PUT`/`PATCH`/`DELETE` + `/auth`, `/settings`, `/audiences` SPA exclusions).
5. **Task 4b — Campaign Controls, Audiences, Settings & Send-Test APIs:** Add `routes/settings.js`, `routes/audiences.js`, update `campaignController.js` & `routes/campaign.js` (`/pause`, `/cancel`, `/resume`, `/retry-failed`, `DELETE /:id` with `await flushCampaignSheetQueue()`, `/:id/export` with formula-injection escaping, SSRF-validated `mediaLink`, 500 `invalidRows` in `/preview`, `summary` in `GET /campaign`), and update `sendTestController.js`.
6. **Task 5a — Frontend API Client, Design System, Shell & Modals:** Create `api/client.js`, `utils/*`, `components/ui/*`, `Sidebar.jsx`, `SettingsModal.jsx`, `AuthGateModal.jsx`, and update `styles.css` (WCAG AA contrast, `:focus-visible`, `<900px` topbar+drawer, `<768px` stacked cards, `tabular-nums`, fluid phone mockup).
7. **Task 5b — `WhatsAppTemplatePreview` Upgrade & `App.jsx` Shell Extraction:** Upgrade `WhatsAppTemplatePreview.jsx` (SVGs, media/text header, dynamic URL button preview, neutral fallback) and refactor `App.jsx` into a ~150-line shell with `campaignDraft` while hiding the `Google Sheets & QR` UI (`leads` view/nav & `qrcode` removal).
8. **Task 6 — `CampaignsView` & `LiveMonitorView`:** Build `CampaignsView.jsx` (3-card Broadcast Summary, 6-col table, Delete confirmation, onboarding/filtered empty states) and `LiveMonitorView.jsx` (Pause/Cancel/Resume, Failures Summary, Retry Failed, Export Report CSV, skeletons, compact table).
9. **Task 7a — `NewCampaignView`:** Build `NewCampaignView.jsx` (Form-Left / Sticky-Preview-Right, locked Language Code, conditional Header/Button inputs, Saved Audience selector, inline invalid-row table capped at 10, Pre-Flight Summary, Send Test First shortcut, Schedule picker).
10. **Task 7b — `SendTestView`:** Build `SendTestView.jsx` (Form-Left / Sticky-Preview-Right, Back-to-Campaign banner, schema-locked params + Fill Meta Examples, conditional Header/Button test inputs, human-readable receipt + collapsible JSON).
11. **Task 8 — Full E2E & Visual Verification:** Run full `node --test` backend suite, Vitest/Vite build, and browser verification at `1280×800` and `390×844` against every PRD acceptance criterion.

---

## 7. Review Findings & Resolutions (Gate 2 Engineering Review)

| Reviewer | Key Blockers / Findings | Resolution Applied in Plan |
|---|---|---|
| **Staff Engineer** (`CHANGES REQUIRED`) | • `INSERT OR REPLACE INTO messages` causes `SQLITE_CONSTRAINT_FOREIGNKEY` with `message_status_events`; `campaigns.audience_id` lacked `ON DELETE SET NULL`; missing indexes on `messages(campaign_id)` & `message_status_events(message_id)`.<br>• Tombstones & non-processing states could resurrect/drift on hydration.<br>• `queueService` Pause/Resume/Retry races; `schedulerService` overlapping ticks; `DELETE` 350ms debounce race.<br>• `/leads` unprotected; CORS missing `PUT`/`PATCH`/`DELETE`; missing `timingSafeEqual`, SSRF check on `mediaLink`, and CSV formula escaping. | • Switched to `ON CONFLICT(id) DO UPDATE`, added `ON DELETE SET NULL`, and added both indexes.<br>• Filter `status === 'deleted'` before grouping; preserve statuses on hydration.<br>• Added `inFlightRecordIds` + queue deduplication + atomic DB claims + `isTickRunning` + `await flushCampaignSheetQueue()` on `DELETE`.<br>• Protected `/leads` behind `auth.js`, added full CORS methods, `timingSafeEqual` + expiry, HTTPS/non-private-IP SSRF guard, and CSV formula escaping. |
| **Engineering Manager** (`CHANGES REQUIRED`) | • Tasks 4, 5, and 7 were too large for clean per-task diffs.<br>• Missing `/auth`, `/settings`, `/audiences` exclusions from `app.js` SPA catch-all; missing `PUT` in CORS.<br>• Needed explicit `App.jsx` cleanup plan for hiding `Google Sheets & QR` (`leads` + `qrcode`). | • Split Tasks 4→4a/4b, 5→5a/5b, 7→7a/7b (11 atomic tasks total).<br>• Front-loaded Task 4a (Auth, CORS `PUT`, SPA exclusions) ahead of Task 4b.<br>• Explicitly scoped `App.jsx` `leads`/QR removal in Task 5b while keeping `/leads` & `/webhook` backend routes intact. |
| **Senior Engineer** | • `App.jsx` decomposition risked prop-drilling soup for `Send Test First` ↔ `Back` handoff.<br>• Multi-button URL edge case (`btn.index` `"0"` static vs `"1"` dynamic) and `NAMED` header params.<br>• `retry-failed` after non-Volume restart if `header_config` is `NULL`.<br>• Deterministic testability without 2000ms sleeps. | • Kept `App.jsx` as ~150-line shell with unified `campaignDraft`; view-local state stays in each view.<br>• Emits `button` components strictly for `hasDynamicParam === true` buttons; supports `header_text_named_params`.<br>• Added `409` / override handling when runtime header/button config is missing on post-restart retry.<br>• Designed injectable `{ sendFn, sleepFn, delayMs }` + `runSchedulerTick(nowIso)` + `:memory:` SQLite `node --test`. |

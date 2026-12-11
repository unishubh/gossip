# PRD: Gossip Campaign Studio Overhaul (M1–M3)

## 1. Problem & Why Now
Gossip is live as a WhatsApp Cloud API bulk campaign tool, but its 4 core campaign views (**Campaigns**, **New Campaign**, **Send Test**, and **Live Monitor**) have accumulated UX friction, operational blind spots, and template gaps:
1. **UI clutter and layout inconsistency:** A global 4-card metrics strip (half of which tracks the separate QR/Leads feature) pushes task workspaces down on every screen; **New Campaign** and **Send Test** flip form/preview sides (and **New Campaign**'s DOM puts the preview before the form, stacking backwards on `<1280px`); 7–9 column tables overflow `1280px` laptops; mobile (`<900px`) navigation and the fixed `320×540px` phone mockup break on `390px` screens; and developer jargon (`SQLite`, `FIFO buffer`, `HTTP 200 accepted`) appears in operator copy.
2. **Operational & reliability gaps:** Active campaigns lost mid-queue on server restart remain stuck in `processing` forever; operators cannot pause/cancel an active run, resume interrupted runs, delete old/test campaigns cleanly across restarts, retry failed recipients, or export per-campaign delivery reports; and invalid CSV rows are only counted pre-launch rather than surfaced inline.
3. **Template & workflow limitations:** Templates with `IMAGE`/`VIDEO`/`DOCUMENT` headers, parameterized `TEXT` headers, or dynamic `URL` buttons are hard-blocked; audiences cannot be saved or scheduled; and personal demo phone defaults (`919580174041`) + open unauthenticated access remain.

*(Scope note: Per user direction, the **Google Sheets & QR** page (`/leads`) is out of scope and left untouched as-is so it can be built separately.)*

---

## 2. Goals & Non-Goals

### Goals
- **Milestone 1 (UI Cleanup + Campaign Reliability & Controls):** Focus the global shell and 4 campaign screens on WhatsApp broadcasting with consistent Form-Left / Sticky-Preview-Right orientation, responsive `1280px` & `390px` layouts, WCAG AA contrast, skeleton loaders, zero dev jargon, restart recovery (`interrupted` status + Resume), inline invalid-row inspection, Pause/Cancel, Retry Failed, Delete (persisting across Google Sheet hydration), Failure Triage, and per-campaign CSV report export.
- **Milestone 2 (Rich Templates & Workspace Settings):** Unlock `IMAGE`/`VIDEO`/`DOCUMENT` media headers, parameterized `TEXT` headers, and dynamic `URL` button suffixes (campaign-level inputs) in both **New Campaign** and **Send Test**, plus **Workspace Settings** (Default Test Phone, Default Country Code, pacing delay) removing hardcoded personal phone defaults.
- **Milestone 3 (Scheduling, Saved Audiences & Access Gate):** Add **Scheduled Launch**, **Saved Audience Lists**, and an optional `APP_PASSWORD` **Operator Access Gate**.

### Non-Goals
- Reworking or modifying the **Google Sheets & QR** (`/leads`) feature or building a 24-hour lead chat inbox.
- Changing the user's already-deployed Campaign Google Sheet `Code.gs` script (all M1/M2 sync & delete tombstones must work with the existing `Code.gs` contract).
- `CAROUSEL`, `FLOW`, or `COPY_CODE` WhatsApp templates (remain badged as unsupported with launch blocked).

---

## 3. Target Persona & Core User Journeys
- **Primary Persona:** Campaign Operator / Growth Marketer running WhatsApp template broadcasts on Railway using Meta-approved templates and contact CSVs.
- **Core Journey:**
  1. **Browse & Manage (`Campaigns`):** View accurate broadcast summary metrics (`Total Campaigns`, `Messages Delivered`, `Overall Delivery Rate`), search/filter campaigns (with distinct first-time onboarding vs. filtered empty states), delete obsolete runs with confirmation, or inspect any campaign.
  2. **Test (`Send Test`):** Pick an approved template, inspect its exact WhatsApp layout, fill/reset Meta example values (plus optional header/button inputs), send a live test, and confirm via a human-readable delivery receipt.
  3. **Prepare & Launch (`New Campaign`):** Pick an approved template (locked Language Code + conditional header/button inputs if required), upload a CSV or select a Saved Audience, inspect up to 10 invalid rows inline + Pre-Flight Summary (`Valid`, `Skipped`, `Est. Duration`), optionally click **"Send Test First"** (with a **"← Back to Campaign"** return banner preserving uploaded CSV), preview Row 1 in the sticky WhatsApp phone mockup, and launch now or schedule for later.
  4. **Monitor & Recover (`Live Monitor`):** Watch real-time progress without redundant top KPI boxes, view grouped transient vs. permanent **Failures Summary**, **Pause** or **Cancel** active runs, **Resume Unsent** on interrupted runs, **Retry Failed** valid numbers, or **Export Report (CSV)**.

---

## 4. Functional Requirements

### Milestone 1 — UI Cleanup, Reliability & Controls

#### FR-1.1 Global Chrome & View-Scoped Metrics
- Remove the global 4-card `.metrics-ribbon` from task views (**New Campaign**, **Send Test**, **Live Monitor**), remove the sidebar `Google Sheets` footer card, remove redundant topbar navigation buttons (`View All Campaigns`, `Campaign Library`), and remove the static pulsing animation from `Meta Cloud API v21.0`.
- Render a 3-card **Broadcast Summary** (`Total Campaigns`, `Messages Delivered`, `Overall Delivery Rate`) on **Campaigns**, fetched accurately on initial app load.
- Place a clean **Settings** trigger in `.sidebar-footer` (and mobile drawer) for Workspace Settings.

#### FR-1.2 Consistent Studio Orientation & Clean Onboarding
- Order DOM and grid layout in both **New Campaign** and **Send Test** as **Form Left (`1.15fr`), Sticky Phone Preview Right (`1fr`)** so the form always sits first on desktop and `<1280px` mobile.
- In **New Campaign**, keep CSV schema chips + `↓ Sample CSV` / `Copy CSV` inline under Step 2 and tuck the raw CSV `<pre>` text inside a collapsible *"View sample CSV"* disclosure.
- Add a first-time **0-campaign onboarding state** on **Campaigns** (dual CTAs: *Send Test First* + *Launch First Campaign*), explicit empty/error states when Meta returns **0 approved templates** or auth errors, and distinct **filtered empty states** with a **Reset filters** button.

#### FR-1.3 Scannable Tables, Responsive Shell & Accessibility
- Condense **Campaigns** from 9 columns to **6** (`Template & ID`, `Launched`, `Delivery` [delivered/total + progress bar], `Failed`, `Status`, `Action`) and tighten **Live Monitor** recipient records so both fit `1280px` without horizontal scroll.
- Convert wide table rows into stacked summary cards below `768px`, wrap `.filter-chips` / action bars, make `.phone-device-mockup` fluid (`width: 100%; max-width: 320px; height: auto`), convert `<900px` sidebar into a compact top bar + drawer (fixing mobile `.sidebar-collapsed` override), and replace emojis in `WhatsAppTemplatePreview` with `14px–16px` SVGs.
- Replace backend jargon (`SQLite`, `FIFO buffer`, `HTTP 200 accepted`), unify `"Refresh"` and `"Live Monitor"` / `"Inspect →"` labels, enforce WCAG AA contrast (`#94a3b8`+ muted text), `tabular-nums`, `:focus-visible` outlines, keyboard-accessible `.dropzone` (`<button>` / `role="button"`), focus-trapped modals with `Esc`, `44×44px` mobile touch targets, and skeleton loaders (including **Live Monitor**).
- Remove hardcoded personal phone `919580174041` from `buildSampleCsvContent`, `Send Test`, and `WhatsAppTemplatePreview` fallbacks (use neutral placeholder `+91 90000 00000` when unconfigured).

#### FR-1.4 Schema-Locked Inputs & Human Test Receipt
- Lock `Language Code` as read-only when an approved template is selected (editable only in **Custom Name** mode in **Send Test**).
- Lock **Send Test** parameter fields to the chosen template's `schema.body.params` (hide `+ Add` / `×` in template mode) and add a **"Fill Meta Examples"** reset button.
- Replace the always-open raw JSON box in **Send Test** with a clean **Test Delivery Receipt** (`Sent to ...`, `Message ID`, timestamp) plus a collapsible `"View API JSON"` toggle.

#### FR-2.1 Crash-Safe Restart Recovery
- On server startup (after `hydrateCampaignsFromSheet()`), detect any campaign in `processing` state that has `queued` recipients not present in the active in-memory queue, and transition that campaign to `interrupted` (derived consistently during Google Sheet hydration).
- Expose **Resume Unsent** in **Live Monitor** to re-enqueue remaining `queued` recipients on that campaign.

#### FR-2.2 Pre-Flight Summary, Invalid-Row Inspector & Test Shortcut
- Update `POST /campaign/preview` to return full `invalidRows` (capped at 500) alongside `total`, `validCount`, `invalidCount`, `missingColumns`, and `firstRow`.
- In **New Campaign** Step 2, render an inline **Invalid Rows** table (capped at first 10 rows with expand/count indicator) + a **Pre-Flight Summary** (`Template`, `Valid Recipients`, `Skipped Rows`, `Estimated Duration`) + a **"Send Test First"** shortcut that navigates to **Send Test** with that template & Row 1 values while preserving the uploaded CSV and showing a **"← Back to Campaign"** banner (without overwriting `testForm.to`).

#### FR-2.3 Campaign Controls, Recomputed Counters & Sheet Tombstoning
- Extend `getStatusTone` and status filters for `paused`, `interrupted`, `scheduled`, and `cancelled`, and expand backend CORS `methods` to `["GET", "POST", "PATCH", "DELETE", "OPTIONS"]`.
- **Pause / Cancel:** Expose **Pause** (secondary) and **Cancel** (danger + confirmation modal) in **Live Monitor** `.gauge-header`. Queue processor must guard DB updates (`WHERE status = 'processing'`) and re-check campaign status after the 2s delay so pauses/cancellations halt further Meta dispatches immediately (`paused` keeps unsent rows `queued`; `cancelled` marks unsent rows `cancelled`).
- **Retry Failed:** Expose **Retry Failed** in **Live Monitor**'s **Failures Summary** strip (re-queues only `failed` valid numbers on the same campaign—never `invalid` numbers—incrementing `retry_count` and recomputing campaign aggregates directly from `campaign_recipients` to prevent counter drift).
- **Delete Campaign:** Expose **Delete** icon action in **Campaigns** rows (disabled while `processing`, gated by confirmation modal naming template + recipient count). Delete locally in SQLite and tombstone rows in the Campaign Google Sheet via existing `upsert_batch` (`status: "deleted"`), skipping `"deleted"` rows on startup hydration so deleted campaigns never resurrect.
- **Failures Summary & Export CSV:** Group failure reasons in **Live Monitor** (distinguishing permanent recipient/invalid errors from transient API/rate failures) with a `"Filter Failed"` chip and an **Export Report (CSV)** button downloading all recipient rows (`Phone`, `Params`, `Status`, `Message ID`, `Retries`, `Error Reason`, `Updated At`).

---

### Milestone 2 — Rich Templates & Workspace Settings

#### FR-3.1 Media Headers, Parameterized Text Headers & Dynamic URL Buttons
- Support `IMAGE`, `VIDEO`, and `DOCUMENT` headers (validated public HTTPS `link`, plus optional `filename` on `DOCUMENT` only), parameterized `TEXT` headers (`{{1}}` / `{{param}}`), and dynamic `URL` button suffixes (`index` + text suffix) via a conditional **"Header & Button Inputs"** section rendered between Step 1 and Step 2 (and in **Send Test**) only when required by `template.schema`.
- Show inline Meta media guidelines (HTTPS, no auth wall, size/MIME limits) and render the live image/text/button preview inside `WhatsAppTemplatePreview`.
- Persist campaign-level header/button metadata alongside `campaign_recipients` so **Resume** / **Retry** work across restarts without altering `Code.gs`.
- Keep `CAROUSEL`, `FLOW`, `COPY_CODE`, and `LIMITED_TIME_OFFER` badged as unsupported with launch blocked.

#### FR-3.2 Workspace Settings
- Add a **Workspace Settings** modal (accessible from `.sidebar-footer` and mobile drawer) configuring: **Default Test Recipient Phone**, **Default Country Code** (default `"91"`, visibly applied instead of silent), and **Message Pacing Delay (ms)**, backed by env fallbacks (`DEFAULT_TEST_PHONE`, `DEFAULT_COUNTRY_CODE`, `MESSAGE_DELAY_MS`) + SQLite/settings persistence when a Volume is present.

---

### Milestone 3 — Scheduling, Saved Audiences & Access Gate

#### FR-3.3 Scheduled Launch
- Add **Send Now** vs **Schedule for Date/Time** (displaying local timezone + confirmation summary) in **New Campaign**, storing `scheduled_at` and running a lightweight scheduler loop checking due campaigns every 30s.

#### FR-3.4 Saved Audience Lists
- Allow operators to save a validated CSV as a named **Audience List** (`audiences` + `audience_contacts` tables) and pick a Saved Audience in Step 2 of **New Campaign**.

#### FR-3.5 Operator Access Gate
- When `APP_PASSWORD` is configured on the server, protect API routes (`/campaign`, `/templates`, `/send-test`, `/settings`, `/audiences`) with a signed/bearer token check (`POST /auth/login`) and render an in-place unlock modal/screen on `401` without losing unsaved `campaignForm` state.

*(Persistence Note for Railway: Without a Railway Volume `RAILWAY_VOLUME_MOUNT_PATH`, SQLite-only state for M2/M3—`workspace_settings`, `audiences`, and `scheduled_at`—resets on redeploy while Campaign & Recipient history continues hydrating from the Campaign Google Sheet. Attaching a `/data` Railway Volume persists all M1–M3 tables across deploys.)*

---

## 5. Acceptance Criteria
- [ ] **M1 (UI & Controls):** Global ribbon removed from task views; Form Left / Sticky Preview Right on **New Campaign** & **Send Test**; **Campaigns** (6 cols) & **Live Monitor** fit `1280px` with zero horizontal scroll; `390px` mobile has zero overflow, uses top bar + drawer nav, and renders stacked cards `<768px`; `Language Code` and **Send Test** params lock to selected Meta template; onboarding & filtered empty states work; zero dev jargon; restart sets active runs to `interrupted` with **Resume Unsent**; Step 2 shows up to 10 invalid rows inline + Pre-Flight Summary + **Send Test First** round-trip; **Pause**, **Cancel** (with confirmation, stopping next dispatch within 1 cycle), **Retry Failed** (excluding `invalid`, recomputing totals), **Delete** (tombstoned in Google Sheet), **Failures Summary**, and **Export Report CSV** all pass.
- [ ] **M2 (Rich Templates & Settings):** `IMAGE`/`VIDEO`/`DOCUMENT` headers (`filename` only on `document`), parameterized `TEXT` headers, and dynamic `URL` buttons preview live and dispatch in both **New Campaign** and **Send Test**; **Workspace Settings** persists defaults and removes hardcoded personal phone numbers.
- [ ] **M3 (Scheduling, Audiences & Access Gate):** Scheduled campaigns dispatch at `scheduled_at`; Saved Audience Lists can be saved and reused in **New Campaign**; `APP_PASSWORD` blocks unauthenticated API calls with `401` and unlocks cleanly in-place in the UI.

---

## 6. Success Metrics
- **Zero layout breaks:** 0 horizontal overflow at `1280×800` and `390×844`.
- **Pre-launch error prevention:** 100% of structural/phone CSV errors surfaced before clicking Launch.
- **Recovery & reliability:** 0 campaigns stuck permanently in `processing` after a Railway restart; 100% of deleted campaigns stay deleted after restart.
- **Operator workflow adoption:** Faster time-to-first-campaign, higher pre-launch **Send Test** usage, and lower post-launch Meta delivery failure rate.

---

## 7. Review Findings & Resolutions (Gate 1 Internal Critique)

| Reviewer Persona | Key Blockers / Findings | Resolution Applied in PRD |
|---|---|---|
| **Engineering Reviewer** | • Deployed `Code.gs` has no `delete` action, so hard-deleted campaigns would resurrect on restart.<br>• `hydrateRowsIntoSqlite()` forced `processing`/`completed` status, losing `paused`/`cancelled`/`interrupted`/`scheduled`.<br>• Blind `+1` counters in `queueService` drift on Pause/Cancel/Retry.<br>• `corsOptions.methods` only allowed `GET, POST, OPTIONS`, blocking `DELETE`/`PATCH`.<br>• `/campaign/preview` truncated `sampleInvalidRows` to 5; `filename` is invalid on `image`/`video` Meta headers; Batch 3 SQLite tables need Volume disclosure. | • Added Google Sheet **tombstoning** via existing `upsert_batch` (`status: "deleted"`).<br>• Derived `paused`/`cancelled`/`interrupted`/`scheduled` from recipient states on hydration.<br>• Switched Pause/Cancel/Retry to guarded status updates (`WHERE status = 'processing'`) + recomputed totals from `campaign_recipients`.<br>• Expanded CORS methods (`GET, POST, PATCH, DELETE, OPTIONS`), `/campaign/preview` limit (500 rows), Meta `document`-only `filename` rule, and Railway Volume persistence note. |
| **Design Reviewer** | • `App.jsx` DOM put `.guide-panel` before `.form-panel-wrap`, causing mobile stacking inversion.<br>• Workspace Settings lacked a nav anchor; "Send Test First" needed a return banner.<br>• Inline invalid-row table could bury Launch CTA on large errors.<br>• Hardcoded `919580174041` remained in `buildSampleCsvContent` and preview fallbacks; `.dropzone` wasn't keyboard-focusable; status tokens missed `paused`/`interrupted`/`scheduled`/`cancelled`. | • Reordered DOM to Form-first; anchored **Settings** in `.sidebar-footer`.<br>• Added **"← Back to Campaign"** banner in **Send Test** preserving CSV state.<br>• Capped inline invalid rows at 10 + summary toggle.<br>• Replaced hardcoded demo phone fallbacks, converted `.dropzone` to focusable control, added modal focus-trap + `Esc`, and extended `getStatusTone`. |
| **GTM / Product Reviewer** | • Bundling all 3 batches without milestones risked scope confusion; `FR-2.3` had ambiguity on retrying `invalid` vs `failed` rows.<br>• Missing 0-campaign onboarding & 0-template Meta error states.<br>• Media input mode (campaign-level vs CSV) and `APP_PASSWORD` env var naming needed locking; Success Metrics needed user outcomes. | • Structured clearly into **M1**, **M2**, and **M3** milestones.<br>• Locked **Retry Failed** to `failed` valid rows only (excluding `invalid`) on the same campaign; **Resume Unsent** for `paused`/`interrupted`.<br>• Locked v2 media/URL inputs to campaign-level fields, standardized `APP_PASSWORD`, added onboarding/0-template states, and upgraded Success Metrics to user outcomes. |

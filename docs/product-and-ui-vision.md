# Gossip — Product & UI Vision

> **Scope:** Product functionality, user journey, visual/UX audit, and prioritized roadmap for **Gossip** (WhatsApp bulk campaign & QR lead-capture platform).  
> **Basis:** Direct inspection of all frontend screens and stylesheets (`frontend/src/App.jsx`, `frontend/src/components/WhatsAppTemplatePreview.jsx`, `frontend/src/styles.css`, `frontend/index.html`) alongside user-facing backend flows. *(Note: Local dev servers were not running and Chrome remote debugging was not attached during this review, so visual checks are grounded in the rendered JSX and CSS rules rather than a live browser session.)*

---

## 1. Current Feature Inventory & User Journey (`@product-manager`)

### A. What Exists Today (Plain-Language Inventory)

1. **App Shell & Overview Strip**
   - Collapsible left sidebar with 5 screens: **Campaigns**, **New Campaign**, **Google Sheets & QR**, **Send Test**, and **Live Monitor**, plus a static `Meta Cloud API v21.0` badge and a `Google Sheets` status card.
   - Top header with breadcrumbs, page description, and a quick-action pill button.
   - A 4-card overview strip shown on every screen: **Total Campaigns**, **Captured Leads**, **Delivery Health (%)**, and **Google Sheet Status**.

2. **Broadcast Campaigns (`Campaigns`)**
   - Table of all past and active bulk campaigns (newest first), showing Template Name, Campaign ID (one-click copy), Launch Date, Queued / Sent / Delivered / Failed counts, completion progress bar, Status (`processing` / `completed`), and a **Telemetry** shortcut.
   - Search bar (by template name or ID), status filter chips (`ALL`, `PROCESSING`, `COMPLETED`), and a manual **Sync** button.

3. **New Campaign & Live Template Studio (`New Campaign`)**
   - **Step 1 — Pick an Approved Meta Template:** Dropdown loaded live from Meta (`↻ Refresh`), auto-filling the template's Language Code and blocking launch with an amber warning if the template uses unsupported features (media headers, header variables, dynamic URL buttons, `COPY_CODE`, `FLOW`, `CAROUSEL`, or `LIMITED_TIME_OFFER`).
   - **WhatsApp Mobile Preview:** Phone mockup showing the template's Header (text or media badge), Body (with highlighted variables), Footer, and Buttons. Once a CSV is uploaded, users can toggle between **Meta Example** and **Your CSV Row 1**.
   - **Dynamic CSV Column Guide & Sample Download:** Displays exact required CSV columns (`phone`, plus `param1, param2...` or named fields, or a zero-variable note), a sample preview, **Copy CSV**, and **↓ Sample CSV** download.
   - **Step 2 — CSV Upload & Pre-Launch Check:** Drag-and-drop `.csv` upload that checks missing columns (blocking launch if missing), warns if Row 1 looks like a mistyped header instead of `phone`, reports valid vs. invalid phone counts (auto-adding `91` to 10-digit numbers), and starts sending with a redirect to **Live Monitor**.

4. **Inbound Lead Capture (`Google Sheets & QR`)**
   - **Click-to-WhatsApp QR Generator:** Enter a WhatsApp Business number and trigger keyword (e.g., `JOIN_SUMMIT`) to generate a scannable PNG QR code and `wa.me` deep link (copyable or testable in WhatsApp Web).
   - **Google Sheets Live Sync:** Save a Google Apps Script Web App URL, send a **Test Row** ping, and view a built-in "30-Second Setup Script" guide.
   - **Captured Inbound Contacts:** Table of people who messaged the WhatsApp number (Profile Name, Phone Number, Trigger Keyword, Captured At) with manual **Sync** and **Backup CSV Export** (`whatsapp_leads.csv`).

5. **Single-Message Testing (`Send Test`)**
   - Send a live WhatsApp template message to one phone number using the approved template dropdown (or a **Custom Name** override), editable body parameter fields pre-filled from Meta examples, live WhatsApp phone preview, and a raw API response drawer.

6. **Live Delivery Tracking (`Live Monitor`)**
   - Inspect any campaign (auto-polling every 4 seconds while active) with overall completion %, 5 summary counters (`Total Audience`, `Queued`, `Sent to Meta`, `Delivered & Read`, `Failed / Bounced`), and a **Phone-Number-Wise Delivery Records** table showing Phone, Status (`queued`, `sent`, `delivered`, `read`, `failed`, `invalid`), Parameters, Meta Message ID, Retries, Failure Reason, and Last Updated time, with search and status filters.

7. **Behind-the-Scenes Automation**
   - Rate-limited sequential sending (2-second pacing, up to 2 automatic retries), webhook delivery/read/failure tracking, automatic lead logging to Google Sheets, optional automated 24-hour welcome reply (server flag only), and automatic backup/restore of campaign records via a separate built-in Campaign Google Sheet.

---

### B. Current User Journey

1. **Land on Campaigns:** User views past broadcasts and clicks `+ Launch New Campaign` (or **Send Test** to verify a template first).
2. **Test (Optional):** In **Send Test**, user picks an approved template, checks the mobile preview with real parameter values, and sends a live test to their own phone.
3. **Create Campaign:** In **New Campaign**, user chooses a template → checks the phone preview & column guide → downloads the sample CSV → populates contacts → drops the CSV → verifies **Your CSV Row 1** in the phone mockup and green column check → clicks **Launch WhatsApp Campaign**.
4. **Monitor Delivery:** App jumps to **Live Monitor**, updating counters and phone-by-phone statuses every 4 seconds until completed.
5. **Grow Inbound Leads:** User opens **Google Sheets & QR**, generates & downloads a QR code, connects their Google Sheet URL, and checks captured contacts or downloads the backup CSV.

---

### C. Dead Ends, Confusing Flows & Missing Pieces

- **Misleading Metrics Ribbon on First Load:** On initial load (`Campaigns`), the top strip only fetches campaign data—so **Captured Leads** shows `0` and **Google Sheet Status** shows `Not Set` even when leads and a Sheet URL exist. Switching straight to `New Campaign` or `Leads` leaves **Total Campaigns** at `0` and **Delivery Health** at `100%`.
- **Disconnected QR Leads → Campaign Loop:** Captured leads sit in a read-only table. Users cannot select captured leads (e.g., everyone who scanned `JOIN_SUMMIT`) and launch a WhatsApp follow-up campaign directly; they must export `whatsapp_leads.csv`, reformat headers (`phone, param1...`), and re-upload it. Uploaded CSVs are also never saved for reuse.
- **No Campaign Lifecycle Controls:** Users cannot **Pause/Cancel** an active broadcast, **Delete** old or test campaigns, **Retry** only failed/invalid recipients without rebuilding a CSV, or **Export** a per-campaign delivery report from Live Monitor.
- **Interrupted Campaigns Stuck Forever on Restart:** Active send queues live in memory. If the server restarts mid-broadcast, unsent `queued` numbers stop sending while the campaign remains permanently marked `processing`.
- **Hardcoded Demo Defaults & Silent `+91` Rule:** `Send Test`, the `QR Generator`, and the phone preview fallback all pre-fill personal/demo values (`919580174041`, `JOIN_SUMMIT`), and 10-digit numbers silently get `91` prepended with no visible workspace setting—creating risk for international numbers.
- **Incomplete Pre-Launch Invalid Row Details & Editable Language Trap:** Step 2 reports how many rows have invalid phone numbers (e.g., `2 invalid`) without showing *which* rows failed before launching. Meanwhile, **Language Code** stays editable after choosing an approved template, allowing accidental mismatches.
- **Media & Dynamic Button Dead End + Hidden Auto-Reply:** Templates with image/PDF/video headers or dynamic URL buttons are blocked from bulk campaigns (and unsupported in **Send Test**). Auto-reply for QR scans is hidden behind a server flag with one hardcoded English message and no reply inbox.
- **No Access Control:** Every page and action (viewing customer phones, changing the Google Sheet webhook, launching paid broadcasts) is open without login or confirmation.

---

## 2. UI & Visual Cleanup (`@ui-designer`)

### A. Visual & Layout Critique

1. **Global Metrics Ribbon Creates Vertical Bloat & Competing Dashboards**
   - The 4-card `.metrics-ribbon` consumes ~140px on desktop (~280px stacked on `<1280px`) above *every* view—even **New Campaign** and **Send Test**, where global totals are irrelevant.
   - On **Live Monitor**, stacking the 4 global KPIs above the Campaign Gauge card and the 5-box `.telemetry-grid` creates **9+ metric boxes** above the actual phone delivery table.
   - **Triple-redundant Google Sheet status:** The same connection state appears simultaneously in the sidebar footer (`Connected`/`Ready`), the 4th ribbon card (`Live Sync`/`Not Set`), and the Leads card pill (`Sync Active`/`Not Configured`).

2. **Spatial Whiplash & Backwards Visual Weight**
   - **New Campaign** puts the Preview/Guide on the left (`1fr`) and the Form on the right (`1.15fr`), whereas **Send Test** flips them (Form on the left, Preview on the right). Switching tabs makes the phone jump across the screen.
   - On `<1280px` screens, **New Campaign** stacks the `540px`-tall phone mockup + CSV guide *above* the form, forcing ~800px of scrolling just to pick a template.

3. **Table Overflow & Visual Density on Standard Laptops (`1280px`)**
   - **Campaigns** (`.campaign-data-table`: 9 columns, `min-width: 900px`) and **Live Monitor** (`.records-data-table`: 7 columns, `min-width: 920px`) already exceed the ~884px content width inside a `1280px` laptop with an expanded sidebar, forcing horizontal scrolling inside tables.
   - **Google Sheets & QR** (`.leads-data-table`: `min-width: 580px`) overflows its right-hand `1.15fr` column on `1024px–1366px` viewports.

4. **Mobile (`390px`) & Responsive Breakages**
   - Fixed `.phone-device-mockup` (`width: 320px; height: 540px`) and `.wa-preview-mode-bar` (`width: 320px`) overflow a `390px` phone screen by ~26px inside padded panels.
   - Non-wrapping flex rows (`.filter-chips` with 7 status chips in Live Monitor, `.sync-input-row`, `.qr-card-actions`, `.success-banner-card`) clip or break horizontally on mobile.
   - At `<900px`, the sidebar doesn't collapse into a top bar or drawer—all 5 nav items and footer cards stack ~450px tall above the page. Worse, toggling `.sidebar-collapsed` on mobile snaps back to an `80px` left rail because `.app-shell.sidebar-collapsed` overrides the media query.

5. **Tone, Copy & Accessibility Friction**
   - **Off-palette colors:** **Google Sheets & QR** introduces bright Google forest-green (`#0F9D58`, `#107c41`) that clashes with Gossip's WhatsApp emerald (`#25d366` / `#10b981`) and recolors the topbar button.
   - **Inconsistent naming & dev jargon:** `"Sync"` vs `"↻ Refresh"` vs `"Inspect Status"`; `"Live Monitor"` vs `"Telemetry Engine"` vs `"Telemetry →"`; and user-facing copy mentioning `"SQLite database"`, `"FIFO buffer"`, and `"HTTP 200 accepted"`.
   - **Static fake pulse & emojis:** The static `Meta Cloud API v21.0` badge pulses constantly like a live alert, while `WhatsAppTemplatePreview` mixes OS emojis (`📹`, `📞`, `⋮`, `⧉`, `↩`) with crisp vector icons.
   - **Contrast & keyboard/touch gaps:** `--text-muted` (`#64748b`) on dark glass falls below WCAG AA 4.5:1 for small table headers/labels; several buttons and the `.dropzone` lack `:focus-visible` outlines; small icon buttons and chips fall below `44×44px` touch targets; filtered empty states in **Campaigns** incorrectly claim *"You have not launched any bulk campaigns yet"* when `statusFilter !== "all"`.

---

### B. Concrete Cleanup & Modernization Plan

| Action | Specific Changes |
|---|---|
| **Remove** | • Remove the global `.metrics-ribbon` from task views (**New Campaign**, **Send Test**, **Live Monitor**) and show 2–3 view-scoped stats only on **Campaigns** and **QR & Leads**.<br>• Remove the sidebar footer `Google Sheets` card and redundant topbar navigation buttons (`View All Campaigns`, `Campaign Library`)—keep topbar CTAs strictly for contextual actions (`+ New Campaign`, `Export CSV`).<br>• Remove the pulsing animation on the static `Meta Cloud API` pill.<br>• Remove 3 redundant count columns in **Campaigns** (condense 9 columns → 6: `Template & ID`, `Launched`, `Delivery` [delivered/total + progress bar], `Failed`, `Status`, `Action`).<br>• Remove backend jargon (`SQLite`, `FIFO buffer`, `HTTP 200 accepted`). |
| **Regroup** | • **Standardize 2-Column Studio (Form Left, Sticky Preview Right):** Make both **New Campaign** and **Send Test** put the workflow form on the left (`1.15fr`) and the sticky phone preview on the right (`1fr`).<br>• **Declutter New Campaign:** Keep schema chips + `↓ Sample CSV` / `Copy CSV` inline under Step 2, and tuck the raw CSV `<pre>` text inside a collapsible *"View sample CSV"* toggle.<br>• **Clean up QR & Leads:** Elevate **Captured Leads** as the primary right-hand workspace, and condense Google Sheets Sync into a slim top bar with a *"Setup Guide"* modal/drawer.<br>• **Unify Labels:** Use **Refresh** consistently across lists, and align **Live Monitor** / **Delivery Monitor** / **Inspect →**. |
| **Restyle** | • **Unify Palette:** Retire `#0F9D58` / `#107c41` overrides so WhatsApp emerald (`#25d366` / `#10b981`) is the single primary accent.<br>• **Typography & Contrast:** Raise muted label contrast (`#94a3b8` / `#cbd5e1` on `#0f172a`), apply `tabular-nums` to all counters/percentages, and swap preview emojis for `14px–16px` SVGs.<br>• **Mobile-First Fixes:** Make `.phone-device-mockup` fluid (`width: 100%; max-width: 320px; height: auto`), wrap `.filter-chips` / `.sync-input-row` / `.qr-card-actions`, turn `.sidebar` into a compact top bar + drawer below `900px`, and convert wide table rows into stacked summary cards below `768px`.<br>• **States & Accessibility:** Add `:focus-visible` rings, `44×44px` mobile hit targets, skeleton loading states (especially on **Live Monitor**), and distinct *"No matching filters"* empty states with a **Reset filters** button. |

---

## 3. What More Should We Build (`@product-manager` + `@ui-designer`)

Ranked by user value for Gossip's core **WhatsApp Broadcast + QR Lead Capture** loop:

### **P0 — Complete the Core Loop & Trust**
1. **One-Click "Campaign from Captured Leads"**
   - Add keyword filtering and multi-select checkboxes to **Captured Inbound Contacts** with a **"Send Follow-Up Campaign"** action that pre-loads selected leads (phone + profile name) directly into **New Campaign**—eliminating manual CSV export/reformat/re-upload.
2. **Crash-Safe Queue Recovery & Campaign Controls**
   - Handle campaigns interrupted mid-send on server restart (resume or clearly mark `interrupted`), and add **Pause/Cancel** for active runs, **Retry Failed** in **Live Monitor**, and **Delete** in **Campaigns**.
3. **Accurate Summary Stats & Pre-Launch Invalid Row Inspector**
   - Load global counts on app boot so stats never read `0` inaccurately, and show the exact invalid rows (`Row #`, `Phone`, `Reason`) right in Step 2 of **New Campaign** (plus a pre-flight summary: `Valid`, `Skipped`, `Estimated Time`, and a `"Send Test First"` shortcut).

### **P1 — Unlock High-Value WhatsApp Workflows**
4. **Media Headers (Image / PDF / Video) & Dynamic URL Buttons**
   - Unblock templates with image flyers, PDF brochures, or tracked links by revealing conditional media/URL inputs in both **New Campaign** and **Send Test**, rendered live inside the WhatsApp mobile mockup.
5. **UI-Configured Auto-Replies per QR Trigger Keyword**
   - Turn the hidden server-side auto-reply into an **Auto-Reply Rules** panel inside **Google Sheets & QR** so operators can configure instant custom welcomes (or templates) for each QR keyword (e.g., `JOIN_SUMMIT` vs `CLAIM_OFFER`).
6. **Per-Campaign Delivery Export, Failure Triage & Scheduled Sends**
   - Add **Export Campaign Report (CSV)** and a **Failures Summary** strip in **Live Monitor**, plus **Schedule Date/Time** and **Saved Audience Lists** in **New Campaign**.

### **P2 — Operator Safety, Polish & Conversation Continuity**
7. **Workspace Settings & Lightweight Access Gate**
   - Replace hardcoded demo phone numbers and silent `+91` prefixing with a **Workspace Settings** modal (Default Business Phone, Default Country Code, Sheet connections), lock `Language Code` to the selected Meta template, and add simple operator authentication.
8. **24-Hour Lead Mini-Inbox**
   - Let operators click any captured lead to read inbound replies and send free-form WhatsApp responses within the 24-hour customer care window without leaving Gossip.

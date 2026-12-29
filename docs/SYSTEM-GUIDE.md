# CIAC / BRIDGE+ System — Team Guide

Business Registration and Information Database for Governance and Entities (BRIDGE) for the
Clark International Airport Corporation (CIAC).

_Last updated 2026-11-20. The most detailed, always-current reference is
[`.claude/skills/ciac-project/SKILL.md`](../.claude/skills/ciac-project/SKILL.md); this guide
is the overview. Deep dive on evaluation and compliance: [PROCESS-MODULES.md](PROCESS-MODULES.md).
Production install: [DEPLOY-WINDOWS.md](DEPLOY-WINDOWS.md)._

**Stack (as built):** React 19 + Vite + TypeScript + Tailwind 4 + MUI 7 (frontend, `src/`) ·
Express 4 + MSSQL (backend, `server/`, CommonJS) · JWT httpOnly cookie + TOTP 2FA.
_TOR mandates PHP Laravel 10 + Bootstrap + MSSQL — the stack-compliance gap is a known,
separate decision._

**The 11 TOR modules and who owns them:**

| # | TOR Module | Owner | Status |
|---|---|---|---|
| 1 | System Dashboard & Monitoring | RJ — Core | ✅ |
| 2 | Proponent Profile Management | AXL — Proponent | ✅ |
| 3 | Business Registration | AXL — Proponent | ✅ |
| 4 | **Assessment & Evaluation** | **RAYNAN — Process** | ✅ |
| 5 | Approval & Issuance | ROMAR — Output | ✅ |
| 6 | Records Management | ROMAR — Output | ⚠️ |
| 7 | Reports & Analytics | ROMAR — Output | ✅ (some reports hidden) |
| 8 | Notifications & Alerts | ROMAR — Output | ✅ (no SMS) |
| 9 | User Management, Security & Audit | RJ — Core | ✅ |
| 10 | **Compliance & Inspection** | **RAYNAN — Process** | ✅ |
| 11 | General System Requirements | all | ⚠️ |

**Legend:** ✅ built & working · ⚠️ partial · ❌ not started

---

## The end-to-end flow

Who does what is decided per user, not hardcoded: every role except `admin` and `proponent`
(the Locator portal) gets its screens from **Control Panel**, and BDO / Account Officer users
are either **Manager** (Level 1) or the officer (Level 2), set in User Management → Position.

```
 New locator
 ───────────
 Letter (hard copy) ─► BDO Manager: New Proponent (business name + letter + BDO)
        ─► BDO files the account + application ─► proponent uploads requirements (portal)
        ─► BDO verifies documents, encodes the profile, sends Terms ─► proponent agrees
        ─► BDO records the contract, uploads the signed copy, submits the review
        ─► BDO Manager: "For Approval" ─► Approve / Disapprove / Return to Evaluator
        ─► Approved Queue: AO Manager assigns an Account Officer
        ─► Registered Locator (one row per locator, lease history, documents)

 Renewal (Account Officer ↔ locator only, no BDO)
 ───────
 Contract permit enters the expiring window (default 6 months) ─► reminders by email
        ─► Renewal Tracking: Renew ─► Renewal Queue (same evaluation, AO side)
        ─► AO Manager approves ─► new current lease on the same Registered Locator row

 After registration
 ──────────────────
 Compliance & Inspection: per-locator checklist (documents with expiry + reminders),
 inspections with findings and corrective actions.
```

Wording: while a new application is with the BDO the other side is a **proponent**; once the
Account Officer has it (approved, registered, renewals) it's a **locator**.

---

## Screens

The sidebar can be collapsed to icons (`»` / `«` at its foot; the choice is remembered per
browser). Collapsed, hovering or focusing an icon shows its name, and System Settings / File
Maintenance open their pages in a panel beside the icon.

| Sidebar | Path | Menu key |
|---|---|---|
| Dashboard | `/dashboard` | — (widgets per role in Control Panel) |
| New Proponent | `/applications/new-proponent` | `applications:proponent-intake` |
| Evaluation Queue | `/assessment` | `assessment:queue` |
| Approved Queue | `/approval` | `approval:queue` |
| Registered Locator | `/applications/proponents` | `settings:proponents` |
| Renewal Tracking | `/compliance/permits` | `compliance:permits` |
| Renewal Queue | `/applications/renewals` | `applications:renewals` |
| Compliance & Inspection | `/compliance/inspections` | `compliance:inspections` |
| Reports & Analytics | `/reports/analytics` | `reports:analytics` |
| System Settings → User Management | `/settings/users` | `settings:users` (Managers only) |
| System Settings → Proponent Accounts | `/applications/locator-users` | `settings:locator-users` |
| System Settings → Control Panel / Audit Log (administrators only — not offered to other roles in Control Panel) | `/settings/control-panel`, `/settings/audit-log` | `settings:control-panel`, `settings:audit-log` |
| System Settings → Portal Settings | `/settings/portal` | admin only, never grantable |
| System Settings → Workflow Topology | `/settings/workflow` | `settings:workflow` |
| File Maintenance | Requirements, Industry Type, Type of Contract, Building, Land Use, Type of Property | `applications:requirements`, `settings:*` |
| Locator portal | `/me/profile`, `/me/applications`, `/me/contracts-permits`, `/me/compliance`, `/me/activity` | `me:*` |

---

## RJ DEV — Core & Admin (TOR 1, 9)

### Authentication & sessions — ✅
- `POST /api/auth/login`: username **or email** + password, then the 6-digit code.
  Responses `enrollmentRequired` (QR to enroll) / `mfaRequired` / success (JWT httpOnly cookie).
- 2FA is required for everyone, admin included. Users may turn it off in My Profile unless
  Portal Settings → Security turns that option off. Admin reset: `POST /api/users/:id/totp/reset`.
- One session per account (a new sign-in ends the old one, which is told why). Idle timeout,
  lockout (attempts / minutes), password length and expiry come from **Portal Settings**.
- Code: `server/models/Auth.js`, `server/lib/totp.js`, `server/lib/reauth.js`,
  `server/routes/r_auth.js`, `src/components/auth/LoginPage.tsx`, `src/lib/idleSession.ts`.

### User Management — ✅
- `/settings/users`: create staff with first / middle / last name; a temporary password is
  emailed (no password field). Row menu: Edit, Reset password, Suspend, Deactivate, Revoke
  sessions. Staff display names are labels like `AO - Jane_IP` — always set through
  `syncStaffName` (`server/lib/staffName.js`), never by writing `full_name`.
- Only an admin can grant the admin role or change an admin account.

### RBAC / Control Panel — ✅
- Per role: sidebar menus, Add / Edit / Delete per menu, and dashboard widgets. `admin`
  bypasses; every other role is **fail-closed** (no saved row = denied).
- Enforced on the server per request: `requireMenuAccess(menuKey, action)` and friends in
  `server/middleware/m_auth.js`. The `proponent` role can never hold a staff menu.
- Code: `server/models/ControlPanelPermission.js`, `src/components/settings/ControlPanelManagement.tsx`,
  `src/context/ControlPanelAccessContext.tsx`.

### Dashboard — ✅
- Admin dashboard, officer dashboards built from Control Panel widgets
  (`server/lib/dashboardWidgets.js` is the catalog), the compliance overview, and the locator
  dashboard. Performance Commitment widget (investment / employees vs committed).

### Audit Log — ✅
- One system-wide log (`dbo.audit_logs`): sign-ins, every create / update / delete with a
  field diff (secrets masked), file downloads, reports exported. Country per IP (offline
  GeoIP); admins are alerted on a sign-in from outside the Philippines. Retention is set in
  Portal Settings and purged daily.

### Portal Settings — ✅ (admin only)
- Branding, Email (SMTP), Integrations (Google Maps key), Security, Renewals, Announcements /
  maintenance mode. One catalog: `server/lib/siteSettings.js`. SMTP and login settings are
  **not** in `.env` any more.

---

## AXL DEV — Proponent & Registration (TOR 2, 3)

### Proponent profile — ✅
- Staff side: **Registered Locator** (`ProponentsManagement.tsx`): Locator Information,
  lease agreements (one per contract / renewal), sub-lessees, property schedule, financial
  terms, performance commitment per lease year, stockholders, SEC registration, documents.
- Locator portal: own profile (edits go through change requests staff approve), applications,
  contracts & permits, compliance checklist, activity history.
- Legacy BRIDGE locators were imported with `server/scripts/import-legacy-locators.js`.

### Registration & filing — ✅
- New Proponent intake → BDO files the account + application (`/api/users/locator-with-application`).
  Save as draft, submit / resubmit, mandatory fields, application numbers
  `NEW-<year>-…` / `REN-<year>-…`, one application per locator.
- **Documents are real uploads** (multer, 50 MB, PDF / images / Office, content checked by
  file signature), stored per locator under `server/uploads/locators/<Ref No>/…`.
- Code: `server/models/ApplicationWorkflow.js`, `server/controller/c_users.js`,
  `server/controller/c_proponent_portal.js`, `src/components/applications/*`,
  `src/components/settings/LocatorUsersManagement.tsx`, `src/components/proponent/*`.

---

## RAYNAN DEV — Process (TOR 4, 10)

Detail in [PROCESS-MODULES.md](PROCESS-MODULES.md).

- **Evaluation Queue** (`/assessment`; renewals in `/applications/renewals`): assign,
  verify / reject each requirement (with remarks and a comment thread shared with the
  proponent), encode the proponent's profile, charges, Terms (sent to and agreed by the
  proponent), Contract (record, contract package PDF, signed copy), evaluator's review,
  Manager's For Approval.
- **Compliance & Inspection** (`/compliance/inspections`): per-locator checklist from the
  Compliance Requirements list (COMPLIANCE / PERMITS / PERFORMANCE), documents with
  valid-until dates and expiry reminders, inspections with findings and corrective actions.

---

## ROMAR DEV — Output (TOR 5–8)

### Approval & Issuance — ✅
- Single-level approval by the Manager who clicked For Approval (`ApprovalDetail` in
  `src/components/approval/ApprovalIssuance.tsx`): Approve (needs a recorded contract) /
  Disapprove / Return to Evaluator. Contract and permit certificates are rendered as PDF.
  The contract stays hidden from the locator until APPROVED.
- Approved Queue (`/approval`): the AO Manager assigns the Account Officer.
- Permits: each approved contract syncs a `CONTRACT` permit; status VALID / EXPIRING /
  EXPIRED / REVOKED is derived from the expiry date. Renewal Tracking lists the expiring ones.

### Records Management — ⚠️
- Built: per-locator document storage and history, lease history, global search (a header icon that widens when clicked or with Ctrl+K; application
  no., business name, Ref No), audit trail, soft deletes.
- Not built: archiving / retention rules for records, document version control beyond "latest
  upload wins" history. Backups are an operations task (see DEPLOY-WINDOWS.md §8).

### Reports & Analytics — ✅
- `/reports/analytics`: Applications report, **Custom Report** (pick dataset, columns,
  filters; List or Totals; Excel / CSV; saved templates; monthly recurring email to Account
  Officers). Summary, Quarterly Investments, Locator Status, Stockholders & Nationality and
  GIS Filing exist but are hidden for now (`hidden: true` in `ReportsAnalytics.tsx`).

### Notifications & Alerts — ✅
- In-app notifications with a live SSE stream (`/api/notifications/stream`) and pop-ups;
  email through the Portal Settings SMTP account (locator emails are sent "<officer> via
  <portal>" with Reply-To the officer).
- Automatic: renewal reminders (expiring contract permits), compliance document expiry
  reminders, monthly reports, admin system alerts (failed email, certificate errors…).
- Not built: SMS.

---

## Cross-cutting conventions

- **Borders:** panels and gray-filled boxes have none in light theme (soft shadow or fill instead: `--panel-shadow`, `--card-shadow`). Inputs, outline buttons, table rows and white form sections keep theirs.
- **Version:** the footer badge shows `version` from the root `package.json`; hovering it shows when that build was made (`vite.config.ts` fills in both). To release, run `npm version X.Y.Z --no-git-tag-version`, then build: X for a big release, Y for a new feature, Z for fixes. Never type the number in a component.
- **Design variables:** the block at the top of `src/index.css` is the single source for the look: `--brand-navy`, `--brand-navy-dark`, `--brand-orange`, `--brand-steel`, `--brand-ink`, `--app-radius` and `--nav-text-size` (sidebar, role tabs, dashboard tabs). Everything else derives from it: `--nav-active-*`, `--side-active-*`, `--heading`, `--panel-shadow`, `--card-shadow`, `--disabled-*`, `--table-head-*`, `--ring-*`, `--cat-*`. New screens use these, never a hex color, px radius or own shadow. Table headers and disabled solid buttons are styled automatically. MUI (date pickers) reads the same values through `brandVar()` in `src/lib/utils.ts`.
- **Notifications panel** (`AppHeader.tsx`): a flat list, one row per notification. Color says the kind (`getNotificationTypeMeta`, shared `--tone-*`; red only for system alerts), never read/unread: unread rows get a dot, a bold title and `--unread-bg`. Mark as read and Dismiss show on hover or keyboard focus, always on touch screens. Header dropdowns share `--popover-bg`, `--popover-border` and `--popover-shadow`.
- **Corners:** one radius, 8px, `--app-radius` (every `rounded-md` … `rounded-3xl` class) for cards, boxes, buttons, inputs, tabs and menu items. Exceptions: `rounded` (4px) for checkboxes and other tiny marks; `rounded-full` for badges, chips, avatars, switches and round icon buttons.
- **Theme colors:** set once in `src/index.css`. Light theme uses the ciac.gov.ph colors: navy `#282974` (header bar, dashboard hero, headings, buttons, active menu), orange `#ffa303` (small accents only, never status), gray disabled buttons, a near-neutral page background `#f5f6f8` and navy-tinted table headers. Dark theme stays neutral black/gray.

**Adding a new screen** touches the same files — copy an existing view:

| File | Add |
|---|---|
| `src/layout/AppLayout.tsx` | the key in the `AppView` union |
| `src/App.tsx` | `VIEW_TO_PATH` entry, `React.lazy` import, render branch |
| `src/config/landingConfig.ts` | `LANDING_CONFIG` entry (`isCrud: true` if it has add/edit/delete) |
| `src/components/AppSidebar.tsx` | the item, gated with `canView('<key>')` |
| `server/routes/routes.js` | `app.use("/api/<x>", require("./r_<x>"))` |
| `server/models/ControlPanelPermission.js` | the menu key, if it's permission-governed |

**Schema:** no migration runner. `server/app.js` runs each model's idempotent `ensureSchema()`
at startup; other models create their tables on first use. Anything not additive goes in a
hand-run script in `server/scripts/`.

**Route guards:** `requireMenuAccess("<menuKey>", "view"|"add"|"edit"|"delete")` for
Control-Panel screens; `requireRole("admin")` for admin-only endpoints. The UI check is never
the only check.

**Errors:** controllers answer `publicErrorMessage(error)` (`server/lib/httpError.js`) — plain
`Error` messages and 4xx reach the user, database / system errors become a generic message.

**API envelope:** `{ success: true, data }` or `{ success: false, message }`.

**Security on the server side:** CSRF (Origin check), rate limits on sign-in, uploads checked by
signature, stored paths can't leave `uploads/`, secrets encrypted (AES-GCM). nginx adds gzip,
a Content-Security-Policy and other security headers — a new external script, font or API
must be added to that CSP (see DEPLOY-WINDOWS.md §6).

---

## Run it

```bash
npm run dev:all      # frontend :2500 + backend (PORT in server/.env, default 3100)
npm run build        # production build of the frontend (dist/)
npm run lint         # tsc --noEmit over src/ (passes clean)
npm test             # server tests (server/test/, never touch a database)
```

- Backend config: `server/.env` (DB, `JWT_SECRET`, `APP_ENC_KEY`, `FRONTEND_URL`…). Email,
  lockout and other policy live in Portal Settings, not `.env`.
- There is no default login. On a fresh database create the first admin with
  `node server/scripts/create-admin.js <username> <email>`; for any other role, enable its
  screens in **Control Panel** first.
- Never expose `vite dev` / `vite preview` to the internet — serve `dist/` from nginx.

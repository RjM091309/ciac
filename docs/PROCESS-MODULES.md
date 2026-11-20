# Process Track — Assessment & Evaluation + Compliance & Inspection

**Owner:** RAYNAN (DEV 3 — "Process")
**BRIDGE TOR modules:** 4 (Assessment and Evaluation) · 10 (Compliance)

_Last updated 2026-11-20. Overview of the whole system: [SYSTEM-GUIDE.md](SYSTEM-GUIDE.md).
Every rule in full: [`.claude/skills/ciac-project/SKILL.md`](../.claude/skills/ciac-project/SKILL.md)._

This track covers what happens to an application **between filing and approval** (new
applications on the BDO side, renewals on the Account Officer side), and the **compliance
monitoring** that continues for the life of the lease.

---

## 1. Assessment & Evaluation (TOR Module 4)

### Who does what

Each department has a **Manager** (Level 1) and **officers** (Level 2), set per user in
User Management → Position. Users never see "Level 1/2": the Manager shows as
`BDO - MANAGER` / `ACCOUNT OFFICER - MANAGER`.

| | New application (`NEW-…`) | Renewal (`REN-…`) |
|---|---|---|
| Screen | Evaluation Queue `/assessment` (`assessment:queue`) | Renewal Queue `/applications/renewals` (`applications:renewals`) |
| Manager | BDO Manager: New Proponent intake, assigns, For Approval, approves | AO Manager: For Approval, approves |
| Officer | BDO: files, evaluates **only what's assigned** | the locator's own Account Officer |
| Other side | the **proponent** | the **locator** |

A BDO gets 403 on a renewal and an Account Officer on a new application. Admin can do both.

### Stages

```
UNASSIGNED ─assign─► ASSIGNED ─officer opens it─► IN_REVIEW ─officer submits review─► FOR_RECOMMENDATION
                                                     ▲                                       │
                                                     └──────── Manager: Return to Evaluator ─┤
                                                                                             │ Manager: For Approval
                                                                                             ▼
                                                                              Approval panel (application FOR_APPROVAL)
                                                                              Approve ─► APPROVED ─► COMPLETED
                                                                              Disapprove ─► DISAPPROVED
```

- An application filed from New Proponent arrives already assigned to its BDO.
- The stage follows the work: opening an assigned application moves it to IN_REVIEW; there
  is no manual "move stage" in the UI.
- A decided evaluation is locked; only an admin can **Reopen** it, and not once it's
  APPROVED / DISAPPROVED.

### The evaluation drawer

Tabs: **Overview · Proponent Information · Performance Commitment · Stockholders / GIS ·
Compliance · Terms · Contract · Recommendation · Activity Log**.

1. **Compliance** — verify or reject each uploaded requirement (needs a file; a rejected one
   waits for a re-upload). Each document has evaluator **Remarks** and a **comment thread**
   shared with the proponent. Charges can be added.
2. **Proponent Information / Performance Commitment / Stockholders / GIS** — the officer
   encodes the proponent's profile **into the proponent's own records** (the same data
   Registered Locator shows later; nothing is copied).
3. **Terms** — the officer writes the terms (optionally one PDF attachment) and sends them;
   the proponent agrees or asks for changes on the portal. Only AGREED terms unlock the contract.
4. **Contract** — record the contract (number, dates), open the **contract package** (one
   PDF: certificate + agreed terms + attachments list + every uploaded requirement), print,
   sign, scan and upload the signed copy.
5. **Recommendation** — the officer submits a review summary. Refused while an uploaded
   requirement is still unchecked, or without the signed contract. Requirements not uploaded
   yet ("to follow") don't block it.
6. **For Approval** (Manager) — opens the approval panel: Approve (needs the contract;
   unverified mandatory requirements need an explicit "approve anyway"), Disapprove, or
   Return to Evaluator.

The old Findings tab and "Return to Locator" were removed — per-document remarks replace them.

After APPROVED: a new application goes to the **Approved Queue** for the AO Manager to assign
an Account Officer, then to **Registered Locator**. A renewal starts a new current lease on
the locator's existing row and marks the old contract permit RENEWED.

### API (`/api/assessments`)

| Method & path | Purpose |
|---|---|
| `GET /` · `GET /summary` · `GET /me` · `GET /evaluators` | queue, stat tiles, own counts, assignable officers |
| `GET /:applicationId` | full detail |
| `PATCH /:applicationId/assign` · `/reopen` (· `/stage`, API only) | assign / admin reopen |
| `POST /:applicationId/officer-review` · `/return-to-officer` · `/for-approval` | review → Manager |
| `GET`/`PUT /:applicationId/profile` · `/commitment` · `/stockholders` | profile encoding |
| `GET`/`PUT /:applicationId/terms`, `POST …/terms/send` · `…/terms/reopen`, `…/terms/attachment` | terms |
| `GET`/`PUT /:applicationId/contract`, `…/contract/print`, `…/contract/agreement` | contract + signed copy |
| `PATCH /requirements/:id/status` · `/remarks`, `GET`/`POST /requirements/:id/comments` | document review |
| `POST /:applicationId/charges`, `PATCH`/`DELETE /charges/:id` | charges |

Approval panel: `/api/approvals` (`GET /:applicationId`, `PATCH /steps/:id/act`,
`POST /:applicationId/return-to-level2`, contract and charges). Approved Queue:
`GET /api/approvals/assignment-queue`, `POST /api/approvals/assignment-queue/:applicationId/assign`.

### Code

| Layer | File |
|---|---|
| Models | `server/models/AssessmentEvaluation.js`, `ApplicationTerms.js`, `ApprovalIssuance.js`, `Contract.js` |
| Controllers | `server/controller/c_assessments.js`, `c_approvals.js` |
| Frontend | `src/components/assessment/AssessmentEvaluation.tsx` (+ `ProponentInfoTab`, `PerformanceCommitmentTab`, `StockholdersGisTab`), `src/components/approval/ApprovalIssuance.tsx` |
| Contract package | `server/lib/contractBundle.js` |

---

## 2. Compliance & Inspection (TOR Module 10)

**Screen:** Compliance & Inspection (`/compliance/inspections`, `compliance:inspections`).
Three tabs: **Locators** (checklists), **Inspections**, **Compliance Requirements**.

### Compliance Requirements and the checklist

- One list of requirements in three categories: `COMPLIANCE`, `PERMITS`, `PERFORMANCE`
  (`dbo.compliance_requirements`, managed on the Compliance Requirements tab; a code is fixed once
  created). Active `PERMITS` items are also the permit types on Renewal Tracking.
- Each locator has a checklist (`dbo.locator_compliance_items`), one row per requirement;
  unsaved items count as Pending. A locator is **Completed** only when every active
  requirement is Complied.
- Locators upload documents from the portal (`/me/compliance`); staff review them or upload
  for a walk-in. Documents carry a **valid until** date: the locator is emailed 6, 3 and 1
  months before it lapses and once when it does, and compliance staff get an in-app alert
  (`server/lib/complianceReminders.js`).
- Checklist edits are audit-logged; the drawer's Activity tab reads them back.

### Inspections

Lifecycle `SCHEDULED → IN_PROGRESS → COMPLETED` (result `PASSED` / `PASSED_WITH_FINDINGS` /
`FAILED`) or `CANCELLED`. An inspection covers one compliance requirement. Drawer tabs:
**Overview · Findings · Corrective Actions · Reports · Activity**. Corrective actions past
their due date and not done show as **OVERDUE**. Inspection "documents" are text
references, not file uploads.

### API (`/api/inspections`)

| Method & path | Purpose |
|---|---|
| `GET /` · `GET /summary` · `GET /meta` · `GET /:id` | list, stat tiles, dropdowns, detail |
| `POST /` · `PUT /:id` · `PATCH /:id/assign` · `/status` · `/result` | schedule, edit, assign, progress, complete |
| `GET /locators/compliance` · `GET /locators/:id/compliance` · `PUT /locators/:id/compliance/:code` | checklists |
| `GET /locators/:id/compliance-documents`, `POST /locators/:id/compliance/:code/documents`, `GET /compliance-documents/:docId/download` | compliance documents |
| findings / actions / documents CRUD | `POST /:id/findings`, `PATCH`/`DELETE /findings/:id`, same for `actions` and `documents` |

Compliance Requirements: `/api/compliance-requirements`.

### Code

| Layer | File |
|---|---|
| Models | `server/models/ComplianceInspection.js`, `ComplianceDocument.js` |
| Controller | `server/controller/c_inspections.js` |
| Frontend | `src/components/compliance/ComplianceInspections.tsx`, `src/components/proponent/ProponentCompliance.tsx` |

---

## Access control

- `admin` sees and does everything. Every other role needs the menu enabled in
  **Control Panel** (sidebar = view; Add / Edit / Delete per menu); no saved row = denied.
- The server enforces the same rules on every request, plus the per-application rules: a
  BDO officer only sees what's assigned to them, a Level 2 Account Officer only their own
  locators, and only the assigned officer may act. Keep `approval:queue` **off** for the BDO
  role, or BDO officers lose their assignment scoping.
- These guards are covered by `npm test` (`server/test/permissions.test.js`).

## Testing quickstart

1. `npm run dev:all`, sign in as an admin (create one with `node server/scripts/create-admin.js`).
2. In User Management, create a BDO Manager and a BDO (Position), and enable
   `applications:proponent-intake` + `assessment:queue` for the BDO role in Control Panel.
3. **New locator:** BDO Manager → New Proponent (business name, BDO, letter PDF) → the BDO
   starts the application → upload requirements as the proponent (portal) → BDO verifies,
   fills the profile tabs, sends Terms → proponent agrees → BDO records the contract and
   uploads the signed copy → submits the review → BDO Manager: For Approval → Approve →
   AO Manager assigns an Account Officer on the Approved Queue.
4. **Compliance:** Compliance Requirements tab (add a requirement) → Locators tab (update a checklist
   item, set a valid-until date) → Inspections tab: New Inspection → In Progress → add a
   finding and a corrective action with a past due date (shows OVERDUE) → complete with a result.

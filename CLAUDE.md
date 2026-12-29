# CIAC System (BRIDGE / 3CORE)

React 19 + Vite frontend (`src/`), Express + MSSQL backend (`server/`, CommonJS).
Load the `ciac-project` skill before changing the application workflow, permissions, permits, reports, uploads or deploy; it holds the details behind these rules.

## Environments

- This VPS (https://bridge.3core21.com) is dev/staging. nginx serves `dist/` and proxies `/api` to `127.0.0.1:2501`. Source edits show up only after `NODE_OPTIONS=--max-old-space-size=3072 npm run deploy:web`.
- Never expose `vite dev` or `vite preview` publicly: a public Vite server here was exploited in Nov 2026.
- Client production is a separate Windows Server: nginx + Node as NSSM services, not pm2. Steps: `docs/DEPLOY-WINDOWS.md`.

## Before calling a change done

- Run `npm run lint` (frontend types) and `npm test` (server; fake DB, under a second). Report failures as they are.
- Every new test file requires `./helpers/fakeDb` first, so tests never reach a real database.

## Permissions

- Guard every route on the server (`requireMenuAccess(menuKey, action)` and related guards in `server/middleware/m_auth.js`), and hide or disable the matching controls in the UI. Hiding a button is not enough.
- A new role starts with nothing: no menus, no CRUD, no widgets. Menu on + CRUD off is view only: no editable fields, no action buttons, no changes triggered by clicking a row or opening a side panel.
- Don't hardcode role names other than `admin` and `proponent`; the rest is Control Panel configuration.

## Data and secrets

- There is no migration runner. Additive schema changes go in the model's idempotent `ensureSchema()`; data moves and renames go in `server/scripts/`.
- New data scripts are dry run by default, write only with `--apply`, and use a transaction. Back up the database before applying one.
- Ask before deleting data, closing a port or stopping a service. A 404 at `/` does not mean a service is unused.
- Never edit `JWT_SECRET`, `APP_ENC_KEY` or `TOTP_ENC_KEY` by hand; use `server/scripts/rotate-secrets.js`.
- Never commit `.env` files, uploads or client documents, or put real locator data in code, tests or docs.

## Code conventions

- Send errors with `publicErrorMessage(error)`, never raw `error.message`.
- Never build SQL from client text; use parameters. Custom Report columns come from the server-side catalog.
- A new external script, font or API origin must be added to the nginx CSP, on the dev box and in `docs/DEPLOY-WINDOWS.md`.
- Colors, corners, shadows and menu text size come from the variables in `src/index.css` (source block at the top: `--brand-*`, `--app-radius`, `--nav-text-size`). Never write a hex color, a px radius or a custom shadow in a component; if a value is missing, add a variable there for light and dark.
- For hierarchical browsing use an expandable tree, not sliding side-by-side panels. Check dark mode.

## Keep docs in step

When a workflow, screen or permission rule changes, update `.claude/skills/ciac-project/SKILL.md`, `docs/SYSTEM-GUIDE.md` and `docs/PROCESS-MODULES.md` in the same change.

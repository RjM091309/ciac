# Deploying to the client's Windows Server (nginx)

The whole system runs on **one** Windows Server:

```
Browser ──HTTPS 443──▶ nginx ─┬─ /        → static files from dist/ (the React app)
                              └─ /api/*   → http://127.0.0.1:3100 (Node backend, server/)
                                                   │
                                                   ▼
                                              SQL Server
```

- **nginx** serves the built frontend (`dist/`) and forwards `/api` to the backend.
- **The backend** (`server/` folder) is a Node.js process on the same machine, installed as a Windows Service.
- The Vite dev server is **not** used in production. The Windows Services start on boot and restart the process if it crashes.

---

## 1. One-time preparation on the server

Install:

| What | Notes |
|---|---|
| Node.js LTS (x64) | Default install path `C:\Program Files\nodejs\` |
| nginx for Windows | e.g. unzip to `C:\nginx` |
| NSSM | <https://nssm.cc>. Put `nssm.exe` on the PATH, e.g. in `C:\Windows\System32`. |
| ODBC Driver 18 for SQL Server | Only when using Windows authentication to SQL Server (`DB_TRUSTED_CONNECTION=true`) |
| An SSL certificate for the site's domain | Login needs HTTPS (see §7) |
| LibreOffice | <https://www.libreoffice.org/download/download-libreoffice/> (Windows 64-bit), default install path. Turns the lease agreement (Word) into PDF for the contract package; without it the package says to use the Word download instead. Restart the backend service after installing. Its font (Liberation Sans Narrow, standing in for Arial Narrow) ships in `server/templates/fonts` — nothing to install. |

Suggested folders (any paths work — adjust the commands below):

```
C:\ciac\server          backend code
C:\ciac\logs            backend logs
C:\nginx\html\ciac      frontend (contents of dist/)
D:\ciac-data\uploads    uploaded documents, certificates, profile photos (STORAGE_DIR)
```

Keep `STORAGE_DIR` **outside** `C:\ciac\server`, so replacing the code on an update can never touch uploaded files.

## 2. Build the frontend (on a dev machine)

```bash
npm ci
# New release only (sets the version in the footer): npm version X.Y.Z --no-git-tag-version
npm run build          # output: dist/
```

The build calls `/api` on its own origin, which nginx forwards to the backend. The dev `.env`'s `VITE_BACKEND_URL` is **not** used by the build. Leave `VITE_API_ORIGIN` unset unless the API really lives on a different domain.

For address autocomplete, set `VITE_GOOGLE_MAPS_API_KEY` in `.env` **before** building, or have an administrator enter the key later in Portal Settings → Integrations (that one wins and needs no rebuild). Either way, restrict the key to the client's domain in Google Cloud.

Copy the **contents** of `dist/` to `C:\nginx\html\ciac`.

## 3. Install the backend

Copy the `server/` folder to `C:\ciac\server`, **without** `node_modules`, `uploads` or `.env`. Then, in `C:\ciac\server`:

```bat
npm ci --omit=dev
npx playwright install chromium
```

Playwright's Chromium renders the contract and permit certificate PDFs. Without it, certificates fail to generate.

### `C:\ciac\server\.env`

Start from `server/.env.example`. Production values:

```ini
NODE_ENV=production
PORT=3100

# The exact public address of the site (CORS, CSRF check and password-reset links)
FRONTEND_URL=https://ciac.example.gov.ph

# Three DIFFERENT long random strings (e.g. 64 hex chars each).
# Never reuse the dev server's values. Keep a copy somewhere safe: losing
# APP_ENC_KEY makes stored TINs (and the SMTP password / Maps key saved in
# Portal Settings) unreadable, and losing TOTP_ENC_KEY forces everyone to
# re-enroll their authenticator.
JWT_SECRET=...
APP_ENC_KEY=...
TOTP_ENC_KEY=...

DB_SERVER=localhost
DB_NAME=ciac
# Either SQL authentication:
DB_TRUSTED_CONNECTION=false
DB_USER=ciac_app
DB_PASSWORD=...
# ...or Windows authentication (see the note in §5):
# DB_TRUSTED_CONNECTION=true
# Optional (defaults shown). Set DB_ENCRYPT=true if SQL Server is on another
# machine than the backend; with a real certificate also DB_TRUST_SERVER_CERT=false.
# DB_ENCRYPT=false
# DB_TRUST_SERVER_CERT=true
# DB_POOL_MAX=10
# DB_REQUEST_TIMEOUT_MS=15000

STORAGE_DIR=D:\ciac-data\uploads
```

**Email, sign-in lockout and the authenticator name are not in `.env`.** An administrator sets them (plus the Google Maps key, idle timeout, password length, branding and maintenance mode) in **System Settings → Portal Settings** after the first sign-in. They live only in `dbo.site_settings`; nothing there falls back to `.env`. The SMTP password and Maps key are stored encrypted with `APP_ENC_KEY` (falls back to `JWT_SECRET`). Uploaded logos and the favicon are stored under `STORAGE_DIR\branding`, so they're covered by the file backup in §8 (Backups). Database, secrets, `FRONTEND_URL` and CORS origins can only be changed here in `.env`.

**Upgrading a server that still has `SMTP_*`, `LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCKOUT_MINUTES` or `TOTP_ISSUER` in `.env`:** on its first start with this version, the backend copies them into Portal Settings once (validated, SMTP password encrypted, recorded in the Audit Log as "Settings imported from server config"), then never reads them again. A value outside Portal Settings' limits (for example a lockout under 15 minutes) isn't imported — `backend-error.log` says which, and the default applies until an admin sets it. After that start, delete those lines from `.env`; the backend writes a warning to `backend-error.log` on every start while they're still there.

Generate a random value with:

```bat
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Don't use `npm start` on Windows. Its `NODE_ENV=production node app.js` syntax is Linux-only. The service below runs `node app.js`, and `NODE_ENV` comes from `.env`.

## 4. Database and the first admin

Create an **empty** database (e.g. `ciac`) and a login that may create tables in it (`db_owner` on that database). Tables are created automatically the first time the backend starts.

A fresh database has no admin account. Create one after the backend has started once:

```bat
cd C:\ciac\server
node scripts\create-admin.js admin it@example.gov.ph "System Administrator"
```

It prints a temporary password **once**. Signing in with it asks for a new password straight away. Admins can then create every other account from inside the app, and set up role permissions under Settings → Control Panel.

> Don't restore the dev database (`bridge`) onto the client server. It holds test data and test accounts with weak passwords. Only do it if the client explicitly wants that data, and change every admin password right after.

## 5. Run the backend as a Windows Service

In a Command Prompt run **as Administrator**:

```bat
nssm install ciac-backend "C:\Program Files\nodejs\node.exe" app.js
nssm set ciac-backend AppDirectory C:\ciac\server
nssm set ciac-backend Start SERVICE_AUTO_START
nssm set ciac-backend AppStdout C:\ciac\logs\backend-out.log
nssm set ciac-backend AppStderr C:\ciac\logs\backend-error.log
nssm set ciac-backend AppRotateFiles 1
nssm set ciac-backend AppRotateOnline 1
nssm set ciac-backend AppRotateBytes 10485760
nssm start ciac-backend
```

Check `C:\ciac\logs\backend-out.log` for `CIAC server running` and `Connected to CIAC database successfully`.

**Windows authentication to SQL Server:** a service runs as `LocalSystem` by default, which usually has no SQL Server login. Either use SQL authentication, or open `services.msc` → **ciac-backend** → Log On, pick an account that has a login on the database, and restart the service.

**Firewall:** the backend listens on port 3100 on every interface. Block inbound 3100 in Windows Firewall, so the backend can only be reached through nginx:

```bat
netsh advfirewall firewall add rule name="Block CIAC backend direct" dir=in action=block protocol=TCP localport=3100
```

## 6. nginx

`C:\nginx\conf\nginx.conf` — inside `http { ... }`:

```nginx
server {
    listen 80;
    server_name ciac.example.gov.ph;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    server_name ciac.example.gov.ph;

    ssl_certificate     C:/nginx/ssl/ciac.crt;
    ssl_certificate_key C:/nginx/ssl/ciac.key;
    ssl_protocols TLSv1.2 TLSv1.3;          # TLS 1.0/1.1 are obsolete

    root C:/nginx/html/ciac;
    client_max_body_size 55m;              # every document upload goes up to 50 MB

    # Compress JS/CSS/JSON (~3x smaller first load). text/event-stream is
    # left out on purpose so notification events aren't held back.
    gzip on;
    gzip_vary on;
    gzip_proxied any;
    gzip_comp_level 6;
    gzip_min_length 1024;
    gzip_types text/plain text/css application/json application/javascript text/javascript application/xml image/svg+xml application/manifest+json;

    # The React app does its own routing — unknown paths serve index.html.
    location / {
        try_files $uri $uri/ /index.html;

        # Security headers for the app's pages (/api gets its own from the
        # backend). Scripts only from this site + Google Maps (address
        # autocomplete); 'unsafe-inline' styles are needed by MUI. If a
        # location here ever gets its own add_header, repeat these lines in
        # it — nginx drops inherited add_header in that case.
        add_header Content-Security-Policy "default-src 'self'; script-src 'self' https://maps.googleapis.com https://maps.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.googleusercontent.com; connect-src 'self' https://*.googleapis.com https://*.google.com https://*.gstatic.com; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" always;
        add_header X-Frame-Options "DENY" always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header Referrer-Policy "strict-origin-when-cross-origin" always;
        add_header Permissions-Policy "camera=(), microphone=(), geolocation=(self), payment=(), usb=()" always;
        add_header Strict-Transport-Security "max-age=15552000" always;
    }

    # Live notifications (Server-Sent Events): must not be buffered.
    location /api/notifications/stream {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_read_timeout 1h;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /api/ {
        proxy_pass http://127.0.0.1:3100;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Use forward slashes in Windows paths inside nginx.conf. Test the config with `C:\nginx\nginx.exe -t`, then install nginx as a service:

```bat
nssm install nginx C:\nginx\nginx.exe
nssm set nginx AppDirectory C:\nginx
nssm set nginx Start SERVICE_AUTO_START
nssm start nginx
```

Leave `TRUST_PROXY` unset. nginx on the same machine connects from 127.0.0.1, which the backend already trusts for the real client IP in the audit log.

## 7. HTTPS is required

With `NODE_ENV=production`, the login cookie is `Secure`, so browsers only send it over HTTPS. On plain `http://` the login appears to work and then immediately bounces back to the login page.

For a temporary plain-HTTP period (e.g. staff training before the certificate is ready), add `COOKIE_SECURE=false` to `server\.env` and restart the backend. Remove that line once HTTPS is live, and before any security scan: without it the session cookie can be read by anyone on the network path.

## 8. Backups (set up before go-live)

1. **Database:** schedule a daily full backup. If the database uses the FULL recovery model, also schedule log backups; otherwise the transaction log grows without limit. If point-in-time restore isn't needed, set the recovery model to SIMPLE instead.
2. **Files:** back up `STORAGE_DIR` (e.g. `D:\ciac-data\uploads`) on the same schedule. The database only stores file paths, so a DB backup alone can't restore the documents.
3. **Secrets:** keep a copy of `server\.env` (`JWT_SECRET`, `APP_ENC_KEY`, `TOTP_ENC_KEY`) somewhere safe, apart from the server.

## 9. Day-to-day operation

| Task | Command (as Administrator) |
|---|---|
| Restart the backend (after an update or a `.env` change) | `nssm restart ciac-backend` or `Restart-Service ciac-backend` |
| Status | `nssm status ciac-backend`, or `services.msc` |
| Reload nginx after a config change | `nssm restart nginx` |
| Logs | `C:\ciac\logs\backend-out.log` and `backend-error.log` |

**Rebooting the server:** nothing to do. Both services start automatically.

## 10. Deploying an update

1. Build the new `dist/` on a dev machine (§2).
2. `nssm stop ciac-backend`
3. Replace the code in `C:\ciac\server`. Keep its `.env`. Uploads are safe in `STORAGE_DIR`.
4. If `server/package.json` changed: `npm ci --omit=dev` in `C:\ciac\server`.
5. Replace the contents of `C:\nginx\html\ciac` with the new `dist/`.
6. `nssm start ciac-backend`
7. Check the footer: it shows the version, and hovering it shows when the build was made. An old time means the old `dist/` is still in place (or the browser needs a refresh).

Schema changes apply themselves on startup. Unused old tables listed in `server/config/legacyTables.js` are dropped on startup too, so take the regular DB backup before updating. A release note will say if a one-off script in `server/scripts/` must be run.

### One-off: uploads into one folder per locator

New uploads are filed under `STORAGE_DIR\locators\<Ref No>\` (`APP-…`, `REN-…`, `contracts`, `permits`, `documents`). Files uploaded before that update stay in the old folders (`1`, `2`, `contracts`, `documents`) and keep working. To move them too, after the update (step 6), back up `STORAGE_DIR` and the database, then in `C:\ciac\server`:

```
node scripts\migrate-uploads-to-locator-folders.js            (dry run: lists what would move)
node scripts\migrate-uploads-to-locator-folders.js --apply
```

`--apply` writes a log to `STORAGE_DIR\locators\_migration-<time>.json`; `--rollback <that file>` moves everything back. Running it again is safe (files already moved are skipped).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Login succeeds, then straight back to the login page | Site not on HTTPS (§7), or the domain in the browser doesn't match `FRONTEND_URL` |
| "Cross-site request blocked" (403) on save | `FRONTEND_URL` doesn't exactly match the address in the browser (scheme, domain, port). Add extra addresses to `FRONTEND_ORIGINS`, comma-separated. |
| Every page errors, log says it can't connect to the database | `DB_*` settings, the SQL Server login, or the service's Log On account (§5) |
| Contract/permit certificate fails to generate | `npx playwright install chromium` wasn't run in `C:\ciac\server` |
| Uploads fail with 413 | nginx `client_max_body_size` is missing or too small |
| Notifications don't update live | The `/api/notifications/stream` block is missing, or buffering isn't off |
| No password-reset or account emails | Portal Settings → Email (use **Send test email**). `SMTP_*` in `.env` is no longer read. The error is in `backend-error.log`. |

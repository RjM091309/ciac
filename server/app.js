// msnodesqlv8 (the Windows Trusted-Connection ODBC driver used below) runs
// its blocking calls on libuv's threadpool — the same pool Node uses for
// fs/crypto/dns. That pool defaults to 4 threads, which a single page load
// can saturate outright (e.g. Assessment's list + summary + evaluators +
// detail firing in parallel is exactly 4 concurrent DB calls) — any query
// queued behind those then times out ("Query timeout expired") even though
// the database itself isn't slow. Must be set before any async I/O touches
// libuv, so this has to run before every other require below.
process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || "16";

const express = require("express");
const path = require("path");
const cookieParser = require("cookie-parser");
const cors = require("cors");
const helmet = require("helmet");
require("dotenv").config({ path: path.join(__dirname, ".env"), override: true });

// Last-resort error logging. A promise nobody awaited (a background email,
// notification or reminder) that rejects would otherwise end the whole
// process (Node's default since v15) — and every open session's live stream
// with it — with nothing in the log saying which one. Log it, tell the
// admins (throttled per message), keep serving.
process.on("unhandledRejection", (reason) => {
  const message = String(reason?.message || reason || "unknown").slice(0, 300);
  console.error(`[${new Date().toISOString()}] Unhandled promise rejection:`, reason);
  require("./lib/systemAlerts")
    .alertAdmins({
      key: `unhandled-rejection:${message}`,
      subject: "Server error in a background task",
      body: `A background task failed and was skipped: ${message}. Details are in the server log.`,
    })
    .catch(() => {});
});
// A synchronous throw nothing caught leaves the process in an unknown state:
// log it with a timestamp and exit, so pm2 / NSSM starts a clean one.
process.on("uncaughtException", (error) => {
  console.error(`[${new Date().toISOString()}] Uncaught exception — restarting:`, error);
  process.exit(1);
});

const { attachUserFromJwt } = require("./middleware/m_auth");
const { csrfGuard } = require("./middleware/m_csrf");
const { publicErrorMessage } = require("./lib/httpError");
const { MAX_DOCUMENT_MB } = require("./lib/fileStorage");
const { initializeDatabase } = require("./config/database");
const Role = require("./models/Role");
const User = require("./models/User");
const TypeOfContract = require("./models/TypeOfContract");
const AccountOfficer = require("./models/AccountOfficer");
const Stockholder = require("./models/Stockholder");
const ContactPerson = require("./models/ContactPerson");
const Signatory = require("./models/Signatory");
const FinancialTerms = require("./models/FinancialTerms");
const Investment = require("./models/Investment");
const SecRegistration = require("./models/SecRegistration");
const ProponentLease = require("./models/ProponentLease");
const Building = require("./models/Building");
const LandUse = require("./models/LandUse");
const PropertyType = require("./models/PropertyType");
const Workflow = require("./models/ApplicationWorkflow");
const Contract = require("./models/Contract");
const UserSession = require("./models/UserSession");
const siteSettings = require("./lib/siteSettings");
const { dropUnusedLegacyTables } = require("./config/legacyTables");
const { ensureIndexes, dropRedundantIndexes } = require("./config/indexes");

const app = express();

// Query strings parse to flat string values only: a repeated key keeps its
// first value, and no arrays or nested objects (Express's default qs parser
// turns ?a=1&a=2 or ?a[b]=1 into those). Every handler expects plain strings,
// and an array reaching a SQL parameter only produced a 500. Must be set
// before the first app.use().
app.set("query parser", (str) => {
  const out = {};
  for (const [key, value] of new URLSearchParams(str)) {
    if (!(key in out)) out[key] = value;
  }
  return out;
});

// Requests normally reach this server through a proxy (Vite's /api proxy in
// dev, a reverse proxy in production), so req.ip would be the proxy's own
// address. Trusting X-Forwarded-For only when the connection comes from that
// proxy gives the real client IP for the audit log. The default "loopback"
// covers a proxy on the same machine; set TRUST_PROXY (an Express
// "trust proxy" value: IP/subnet list, hop count, or true/false) when the
// proxy runs elsewhere. Avoid `true` unless this port is reachable only
// through the proxy — otherwise any client can fake its IP with the header.
function parseTrustProxy(value) {
  if (value === undefined || value === "") return "loopback";
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}
app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY));

// Baseline HTTP security headers (X-Frame-Options, X-Content-Type-Options,
// Strict-Transport-Security, Referrer-Policy, etc.). CSP is left to helmet's
// off-by-default here — this server only ever emits JSON plus a couple of
// static assets under server/public, not the real SPA (that's Vite/the
// frontend's own build), so a same-origin CSP tuned for a full app markup
// isn't the right fit for what this process actually serves.
app.use(helmet({ contentSecurityPolicy: false }));

function collectAllowedOrigins() {
  const envOrigins = [
    process.env.FRONTEND_URL,
    process.env.FRONTEND_ORIGIN,
    process.env.FRONTEND_ORIGINS,
  ]
    .filter(Boolean)
    .flatMap((value) => String(value).split(","))
    .map((value) => value.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  const defaults = ["http://localhost:2500", "http://localhost:5173"];
  return Array.from(new Set([...defaults, ...envOrigins]));
}

const allowedOrigins = collectAllowedOrigins();

// Allow frontend clients to call API with cookies.
app.use(
  cors({
    origin(origin, callback) {
      // Allow non-browser requests (curl/postman/server-to-server).
      if (!origin) return callback(null, true);
      const normalizedOrigin = String(origin).trim().replace(/\/+$/, "");
      if (allowedOrigins.includes(normalizedOrigin)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS blocked for origin: ${origin}`));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  })
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// CSRF: reject state-changing /api requests whose Origin isn't one CORS
// already trusts (see server/middleware/m_csrf.js).
app.use(csrfGuard(allowedOrigins));

// Attach req.user if JWT cookie is present
app.use(attachUserFromJwt);

// Static files
app.use(express.static(path.join(__dirname, "public")));
app.use("/css", express.static(path.join(__dirname, "public", "css")));
app.use("/images", express.static(path.join(__dirname, "public", "images")));
app.use("/js", express.static(path.join(__dirname, "public", "js")));

// Routes
const pageRouter = require("./routes/routes");
pageRouter(app);

// Unknown /api paths get a plain JSON 404 instead of Express's default
// "Cannot GET ..." HTML page, which fingerprints the framework to scanners.
app.use("/api", (req, res) => res.status(404).json({ success: false, message: "Not found" }));

// Multer (file upload) errors — size limit, bad mimetype — reach here via
// next(err) before any controller's own try/catch runs. Every other route
// handles its own errors, so this only needs to cover upload failures.
app.use((err, req, res, next) => {
  if (!err) return next();
  if (req.path.startsWith("/api/")) {
    if (/^CORS blocked/.test(err.message || "")) {
      return res.status(403).json({ success: false, message: "Cross-site request blocked" });
    }
    // Body-parser errors (malformed JSON, oversized body) carry their own 4xx.
    const clientStatus = err.status >= 400 && err.status < 500 ? err.status : null;
    if (clientStatus && err.name !== "MulterError") {
      return res.status(clientStatus).json({ success: false, message: "Invalid request" });
    }
    const status = err.name === "MulterError" || /unsupported file type/i.test(err.message || "") ? 400 : 500;
    // Multer's own messages ("File too large") are meant for the user.
    const message =
      err.name === "MulterError"
        ? err.code === "LIMIT_FILE_SIZE"
          ? `File is too large (max ${MAX_DOCUMENT_MB} MB).`
          : err.message
        : publicErrorMessage(err, "Upload failed");
    return res.status(status).json({ success: false, message });
  }
  return next(err);
});

const PORT = process.env.PORT || 3100;
// Listen immediately so Vite's /api proxy is not ECONNREFUSED while SQL
// connect/schema (or a 15s timeout) is still running.
// HOST (e.g. 127.0.0.1) keeps the API off the public interface when nginx fronts it; unset = all interfaces.
app.listen(PORT, process.env.HOST || undefined, () => {
  console.log(`🚀 CIAC server running on http://localhost:${PORT}`);
});

initializeDatabase()
  .then(async (pool) => {
    if (!pool) return;
    // Every step is idempotent and independent: one failing must not stop the
    // rest from being created (the old single try/catch swallowed the first error
    // and silently skipped everything after it). Order matters only where noted.
    const steps = [
      // First: the security policy (lockout, idle timeout, password length)
      // and maintenance mode come from here; until it loads they fall back
      // to built-in defaults (never .env — see lib/siteSettings.js).
      ["portal settings", () => siteSettings.init()],
      ["roles", () => Role.ensureSchema()],
      ["users (+ departments, users.department_id)", () => User.ensureSchema()], // after roles
      ["type of contract", () => TypeOfContract.ensureSchema()],
      ["contracts (+ contract_type_id FK)", () => Contract.ensureSchema()], // after type of contract
      ["legacy account officers", () => AccountOfficer.applyLegacyOfficerDefaults()], // after users + departments
      // Staff names: first / middle / surname, and the "AO - Jane_IP" label (lib/staffName.js).
      ["staff names", () => require("./lib/staffName").syncAll()], // after users + roles
      ["stockholder", () => Stockholder.ensureSchema()], // creates proponents first (FK)
      ["contact person", () => ContactPerson.ensureSchema()],
      ["signatory", () => Signatory.ensureSchema()],
      ["financial terms (+ legacy column carry-over)", () => FinancialTerms.ensureSchema()],
      ["investment", () => Investment.ensureSchema()],
      ["SEC registration (Stockholders tab card)", () => SecRegistration.ensureSchema()],
      // After contracts + property schedule: a locator with no lease rows gets them (one-time backfill).
      ["lease agreements (+ backfill)", () => ProponentLease.ensureSchema()],
      ["building", () => Building.ensureSchema()],
      ["land use", () => LandUse.ensureSchema()],
      // Seeded once with OPEN SPACE / STRUCTURE only when the table is first created.
      ["type of property", () => PropertyType.ensureSchema()],
      // Extension Date history (needs dbo.proponents + dbo.proponent_leases first).
      ["extensions", () => require("./models/ProponentExtension").ensureSchema()],
      ["development timeline", () => require("./models/ProponentMilestone").ensureSchema()],
      ["performance commitment per year", () => require("./models/ProponentInvestmentYear").ensureSchema()],
      // Compliance checklist columns (applicability) + uploaded documents —
      // dashboards and the locator portal read them before anyone opens the module.
      [
        "compliance (checklist + documents)",
        async () => {
          await require("./models/ComplianceInspection").ensureSchema();
          await require("./models/ComplianceDocument").ensureSchema();
        },
      ],
      ["drop unused legacy tables", () => dropUnusedLegacyTables()], // see config/legacyTables.js
      ["indexes", () => ensureIndexes()], // see config/indexes.js
      ["redundant indexes", () => dropRedundantIndexes()], // see config/indexes.js
      // Last: catches up any open application whose checklist is missing
      // requirements the catalog now applies to it (e.g. filed before the
      // requirement was set up). Additive only.
      [
        "sync requirement checklists",
        async () => {
          const added = await Workflow.syncRequirementsFromCatalog();
          if (added) console.log(`Requirements catalog sync: attached ${added} requirement(s) to open applications.`);
        },
      ],
    ];
    for (const [name, run] of steps) {
      try {
        await run();
      } catch (error) {
        console.error(`Schema step failed (${name}):`, error.message);
      }
    }
    // Closes sessions that expired or were revoked without a sign-out, and
    // logs each one to the audit trail (see models/UserSession.js).
    UserSession.startSweeper();
    // Emails locators whose lease contract is due for renewal (about 6 months left).
    require("./lib/renewalReminders").start();
    // Emails locators (and alerts compliance staff) 6/3/1 months before a
    // compliance document expires, and once when it lapses.
    require("./lib/complianceReminders").start();
    // Deletes audit log entries past the retention set in Portal Settings (0 = keep forever).
    require("./lib/auditRetention").start();
    // Emails the Custom Report templates ticked "Recurring every month" to the Account Officers.
    require("./lib/monthlyReports").start();
  })
  .catch(() => {
    // If DB is down, you can still view login page.
  });


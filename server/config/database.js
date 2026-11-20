const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), override: true });

function isTrustedConnection() {
  return String(process.env.DB_TRUSTED_CONNECTION || "").toLowerCase() === "true";
}

function getOdbcDriver() {
  // Ubuntu hosts commonly have msodbcsql18 installed.
  return process.env.DB_ODBC_DRIVER || "ODBC Driver 18 for SQL Server";
}

const sql = isTrustedConnection() ? require("mssql/msnodesqlv8") : require("mssql");

function envFlag(name, fallback) {
  const raw = String(process.env[name] ?? "").trim().toLowerCase();
  if (!raw) return fallback;
  return raw === "true" || raw === "1" || raw === "yes";
}

function envInt(name, fallback, min, max) {
  const n = Number.parseInt(String(process.env[name] ?? ""), 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

// Optional tuning, all defaulting to how the app always ran:
//   DB_ENCRYPT=true            encrypt the SQL connection (do this when SQL
//                              Server is on another machine than the backend)
//   DB_TRUST_SERVER_CERT=false then require a certificate the server trusts
//   DB_POOL_MAX=10             max open connections (mssql default)
//   DB_REQUEST_TIMEOUT_MS=15000  per-query timeout (mssql default)
function pooling() {
  return {
    pool: { max: envInt("DB_POOL_MAX", 10, 2, 100), min: 0, idleTimeoutMillis: 30000 },
    requestTimeout: envInt("DB_REQUEST_TIMEOUT_MS", 15000, 5000, 600000),
  };
}

function getDbConfig() {
  const encrypt = envFlag("DB_ENCRYPT", false);
  const trustCert = envFlag("DB_TRUST_SERVER_CERT", true);
  if (isTrustedConnection()) {
    // Windows Authentication (Trusted Connection)
    // Requires msnodesqlv8 driver.
    return {
      // Encrypt= only when DB_ENCRYPT is set: left out, ODBC Driver 18 keeps
      // its own default (Encrypt=Yes), which is how production always ran.
      connectionString: `Driver={${getOdbcDriver()}};Server=${process.env.DB_SERVER};Database=${process.env.DB_NAME};Trusted_Connection=Yes;${
        String(process.env.DB_ENCRYPT ?? "").trim() ? `Encrypt=${encrypt ? "Yes" : "No"};` : ""
      }TrustServerCertificate=${trustCert ? "Yes" : "No"};`,
      ...pooling(),
    };
  }

  // SQL Authentication
  return {
    server: process.env.DB_SERVER,
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    options: {
      encrypt,
      trustServerCertificate: trustCert,
    },
    ...pooling(),
  };
}

let pool;

function hasDbEnv() {
  if (!process.env.DB_SERVER || !process.env.DB_NAME) return false;
  if (isTrustedConnection()) return true;
  return Boolean(process.env.DB_USER && process.env.DB_PASSWORD);
}

async function initializeDatabase() {
  try {
    if (pool) return pool;
    if (!hasDbEnv()) {
      console.warn("⚠️ DB env not set. Set DB_SERVER/DB_NAME and either DB_TRUSTED_CONNECTION=true OR DB_USER/DB_PASSWORD.");
      return null;
    }
    console.log("🔍 Connecting to database:", process.env.DB_NAME);
    pool = await sql.connect(getDbConfig());
    console.log("✅ Connected to CIAC database successfully");
    return pool;
  } catch (error) {
    console.error("❌ Database connection failed:", error);
    throw error;
  }
}

async function getConnection() {
  if (!pool) {
    const connected = await initializeDatabase();
    if (!connected) {
      throw new Error("Database is not configured. Set DB_SERVER/DB_NAME and either DB_TRUSTED_CONNECTION=true OR DB_USER/DB_PASSWORD in .env.");
    }
  }
  return pool;
}

async function selectData(query, params = []) {
  const pool = await getConnection();
  const request = pool.request();
  params.forEach((param, index) => request.input(`param${index}`, param));
  const result = await request.query(query);
  return result.recordset;
}

async function insertData(query, params = []) {
  const pool = await getConnection();
  const request = pool.request();
  params.forEach((param, index) => request.input(`param${index}`, param));
  return await request.query(query);
}

async function updateData(query, params = []) {
  const pool = await getConnection();
  const request = pool.request();
  params.forEach((param, index) => request.input(`param${index}`, param));
  return await request.query(query);
}

// Alias for schema migrations/DDL (clearer intent)
async function updateSchema(query, params = []) {
  return await updateData(query, params);
}

/**
 * Runs `work` inside a single SQL transaction. `work` receives a `{ query }` helper
 * scoped to the transaction; if `work` throws (including a failed statement), everything
 * executed so far is rolled back instead of left half-applied.
 */
async function runInTransaction(work) {
  const pool = await getConnection();
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const scoped = {
      query: async (queryText, params = []) => {
        const request = new sql.Request(transaction);
        params.forEach((param, index) => request.input(`param${index}`, param));
        return await request.query(queryText);
      },
    };
    const result = await work(scoped);
    await transaction.commit();
    return result;
  } catch (error) {
    try {
      await transaction.rollback();
    } catch {
      // Rollback failure is secondary to the original error; ignore.
    }
    throw error;
  }
}

module.exports = {
  // For one-off scripts that need their own pool (e.g. a long request timeout
  // for large legacy file reads).
  getDbConfig,
  sql,
  initializeDatabase,
  getConnection,
  selectData,
  insertData,
  updateData,
  updateSchema,
  runInTransaction,
};


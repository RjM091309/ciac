#!/usr/bin/env node
// Rotates the backend's secrets after they may have leaked:
//   JWT_SECRET   — signs sign-in tokens (a new one signs everybody out)
//   APP_ENC_KEY  — encrypts TINs (dbo.proponents.tin) and Portal Settings
//                  secrets (dbo.site_settings, e.g. the SMTP password)
//   TOTP_ENC_KEY — encrypts authenticator secrets (dbo.users.totp_secret /
//                  totp_pending_secret)
// Without APP_ENC_KEY / TOTP_ENC_KEY set, both fall back to JWT_SECRET
// (lib/crypto.js, lib/totp.js), so changing JWT_SECRET alone would leave that
// data unreadable. This re-encrypts every stored value with three new,
// separate keys in ONE transaction, then writes them to server/.env.
//
//   node server/scripts/rotate-secrets.js           dry run: decrypts everything
//                                                   with the current keys, writes nothing
//   node server/scripts/rotate-secrets.js --apply   rotate (stop the backend first,
//                                                   start it again afterwards)
//
// Safety: before touching anything it scans every text column for "enc:v1:"
// values and refuses to run if any sit outside the known columns, or if a
// single value fails to decrypt. The old server/.env is kept as
// server/.env.before-rotation-<time> (git-ignored, mode 600); the new one is
// written to disk before the database is touched and swapped in after commit. Never prints
// a secret or a decrypted value.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ENV_PATH = path.join(__dirname, "..", ".env");
require("dotenv").config({ path: ENV_PATH, override: true });
const { selectData, runInTransaction } = require("../config/database");

const APPLY = process.argv.includes("--apply");
const PREFIX = "enc:v1:";

const keyFrom = (raw) => crypto.createHash("sha256").update(String(raw)).digest();

function decrypt(stored, key) {
  const buf = Buffer.from(String(stored).slice(PREFIX.length), "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
}

function encrypt(plain, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

// Every place an encrypted value lives, and which key it uses.
const TARGETS = [
  { table: "dbo.proponents", id: "id", column: "tin", key: "app" },
  { table: "dbo.site_settings", id: "setting_key", column: "setting_value", key: "app" },
  { table: "dbo.users", id: "id", column: "totp_secret", key: "totp" },
  { table: "dbo.users", id: "id", column: "totp_pending_secret", key: "totp" },
];

async function columnExists(table, column) {
  const rows = await selectData(`SELECT COL_LENGTH(@param0, @param1) AS len`, [table, column]);
  return rows[0].len !== null;
}

/** Refuses to run if encrypted values exist anywhere this script doesn't know about. */
async function assertNoUnknownEncryptedColumns() {
  const known = new Set(TARGETS.map((t) => `${t.table}.${t.column}`.toLowerCase()));
  const cols = await selectData(`
    SELECT c.TABLE_SCHEMA s, c.TABLE_NAME t, c.COLUMN_NAME c
    FROM INFORMATION_SCHEMA.COLUMNS c
    JOIN INFORMATION_SCHEMA.TABLES x ON x.TABLE_SCHEMA = c.TABLE_SCHEMA AND x.TABLE_NAME = c.TABLE_NAME AND x.TABLE_TYPE = 'BASE TABLE'
    WHERE c.DATA_TYPE IN ('nvarchar','varchar','ntext','text') AND (c.CHARACTER_MAXIMUM_LENGTH = -1 OR c.CHARACTER_MAXIMUM_LENGTH >= 20)`);
  const unknown = [];
  for (const { s, t, c } of cols) {
    const name = `${s}.${t}.${c}`;
    if (known.has(name.toLowerCase())) continue;
    const r = await selectData(`SELECT COUNT(*) AS n FROM [${s}].[${t}] WHERE CAST([${c}] AS NVARCHAR(MAX)) LIKE 'enc:v1:%'`);
    if (r[0].n) unknown.push(`${name} (${r[0].n})`);
  }
  if (unknown.length) {
    throw new Error(`Encrypted values in columns this script doesn't handle: ${unknown.join(", ")}. Add them to TARGETS first.`);
  }
  console.log(`Scanned ${cols.length} text columns: encrypted values only in the known columns.`);
}

const newSecret = () => crypto.randomBytes(48).toString("base64url");

/** Writes the new .env next to the old one BEFORE the database changes, so
 * the new keys are on disk even if something fails later. Returns the paths. */
function stageEnv(updates) {
  const original = fs.readFileSync(ENV_PATH, "utf8");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = `${ENV_PATH}.before-rotation-${stamp}`;
  fs.writeFileSync(backup, original, { mode: 0o600 });

  let text = original.endsWith("\n") ? original : original + "\n";
  for (const [name, value] of Object.entries(updates)) {
    const line = `${name}=${value}`;
    const re = new RegExp(`^${name}=.*$`, "m");
    text = re.test(text) ? text.replace(re, line) : text + line + "\n";
  }
  const staged = `${ENV_PATH}.rotated-${stamp}`;
  fs.writeFileSync(staged, text, { mode: 0o600 });
  return { backup, staged };
}

(async () => {
  const jwt = process.env.JWT_SECRET;
  if (!jwt) throw new Error("JWT_SECRET is not set in server/.env");
  const oldKeys = {
    app: keyFrom(process.env.APP_ENC_KEY || jwt),
    totp: keyFrom(process.env.TOTP_ENC_KEY || jwt),
  };
  const secrets = { JWT_SECRET: newSecret(), APP_ENC_KEY: newSecret(), TOTP_ENC_KEY: newSecret() };
  const newKeys = { app: keyFrom(secrets.APP_ENC_KEY), totp: keyFrom(secrets.TOTP_ENC_KEY) };

  await assertNoUnknownEncryptedColumns();

  // Decrypt everything first: one value that doesn't decrypt stops the run.
  const updates = [];
  for (const t of TARGETS) {
    if (!(await columnExists(t.table, t.column))) continue;
    const rows = await selectData(`SELECT ${t.id} AS id, ${t.column} AS v FROM ${t.table} WHERE ${t.column} LIKE 'enc:v1:%'`);
    let failed = 0;
    for (const row of rows) {
      try {
        const plain = decrypt(row.v, oldKeys[t.key]);
        const next = encrypt(plain, newKeys[t.key]);
        if (decrypt(next, newKeys[t.key]) !== plain) throw new Error("round trip mismatch");
        updates.push({ t, id: row.id, old: row.v, next });
      } catch {
        failed += 1;
      }
    }
    console.log(`${t.table}.${t.column}: ${rows.length} encrypted value(s)${failed ? `, ${failed} FAILED to decrypt` : ", all decrypt with the current key"}`);
    if (failed) throw new Error(`Stopping: ${failed} value(s) in ${t.table}.${t.column} don't decrypt with the current key. Nothing was changed.`);
  }

  if (!APPLY) {
    console.log(`\nDry run: ${updates.length} value(s) would be re-encrypted. Nothing changed. Run with --apply (backend stopped).`);
    process.exit(0);
  }

  const { backup, staged } = stageEnv(secrets);
  console.log(`New keys staged in ${path.basename(staged)} (mode 600) before touching the database.`);

  // One transaction; each UPDATE only matches the exact old ciphertext, so a
  // row changed meanwhile makes the whole run roll back.
  try {
  await runInTransaction(async (tx) => {
    for (const u of updates) {
      const r = await tx.query(
        `UPDATE ${u.t.table} SET ${u.t.column} = @param1 WHERE ${u.t.id} = @param0 AND ${u.t.column} = @param2`,
        [u.id, u.next, u.old]
      );
      if (r.rowsAffected[0] !== 1) throw new Error(`Row ${u.t.table} ${u.id} changed during the run — rolled back, nothing changed.`);
    }
  });
  } catch (error) {
    fs.rmSync(staged, { force: true }); // rolled back: the data still uses the old keys
    throw error;
  }
  console.log(`Re-encrypted ${updates.length} value(s) in one transaction.`);

  // From here the data needs the new keys: put them in place.
  fs.renameSync(staged, ENV_PATH);
  fs.chmodSync(ENV_PATH, 0o600);
  console.log(`server/.env updated (JWT_SECRET, APP_ENC_KEY, TOTP_ENC_KEY), mode 600. Old file: ${path.basename(backup)}`);
  console.log("Start the backend again. Everyone has to sign in again; authenticators keep working.");
  process.exit(0);
})().catch((error) => {
  console.error("rotate-secrets:", error.message);
  process.exit(1);
});

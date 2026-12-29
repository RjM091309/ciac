const { selectData, insertData, updateData, updateSchema, runInTransaction } = require("../config/database");
const { encryptValue, decryptValue } = require("../lib/crypto");
const TypeOfContract = require("./TypeOfContract");
const LandUse = require("./LandUse");

// Stockholder / ContactPerson require this module (for their FK), so they are loaded on
// first use instead of at the top to avoid a circular require.
const Stockholder = () => require("./Stockholder");
const ContactPerson = () => require("./ContactPerson");
const Signatory = () => require("./Signatory");
const FinancialTerms = () => require("./FinancialTerms");
const Investment = () => require("./Investment");
const SecRegistration = () => require("./SecRegistration");
const ProponentLease = () => require("./ProponentLease");

function toInt(v) {
  if (v === null || v === undefined || v === "") return null; // Number(null) is 0, not "no value"
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const ENC_PREFIX = "enc:v1:";
let tinMigrationRan = false;

/** One-time, idempotent: encrypts any TIN values written before this column
 * became encrypted-at-rest. decryptValue already tolerates plaintext rows
 * (returns them as-is), so this only matters for actually protecting
 * existing data, not for correctness of reads. */
async function migrateLegacyPlaintextTin() {
  if (tinMigrationRan) return;
  tinMigrationRan = true;
  try {
    const rows = await selectData(
      `SELECT id, tin FROM dbo.proponents WHERE tin IS NOT NULL AND tin <> '' AND tin NOT LIKE '${ENC_PREFIX}%'`
    );
    for (const row of rows) {
      await updateData(`UPDATE dbo.proponents SET tin = @param1 WHERE id = @param0`, [row.id, encryptValue(row.tin)]);
    }
  } catch (error) {
    console.error("TIN encryption migration failed:", error);
  }
}

/** Server-authoritative locator reference number: LOC-YYYY-00001, incrementing
 * per year. Reuses the same counter table as generateApplicationNo
 * (ApplicationWorkflow.js) under a distinct "LOC-{year}" key so concurrent
 * locator creations never race onto the same number. */
async function generateLocatorRefNo(tx) {
  const year = new Date().getFullYear();
  const counterKey = `LOC-${year}`;

  const result = await tx.query(
    `
    MERGE dbo.application_no_counters WITH (HOLDLOCK) AS target
    USING (SELECT @param0 AS counter_key) AS src
    ON target.counter_key = src.counter_key
    WHEN MATCHED THEN UPDATE SET last_value = target.last_value + 1
    WHEN NOT MATCHED THEN INSERT (counter_key, last_value) VALUES (src.counter_key, 1)
    OUTPUT INSERTED.last_value;
    `,
    [counterKey]
  );
  const seq = result?.recordset?.[0]?.last_value || 1;
  return `${counterKey}-${String(seq).padStart(5, "0")}`;
}

/** Formats a start/end date pair as "<years>Y-<months>M-<days>D", derived at
 * read time from the actual contract dates so it can never drift out of sync
 * with what was really issued. Returns null if either date is missing. */
function formatLeaseTerm(start, end) {
  if (!start || !end) return null;
  const s = new Date(start);
  const e = new Date(end);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) return null;
  // The End Term is the lease's last day, so it counts: one day past it is a
  // whole term (Feb 26, 2004 → Feb 25, 2029 = 25Y-0M-0D, not 24Y-11M-30D).
  e.setDate(e.getDate() + 1);

  // Whole months first (a day-31 start clamps to the month's last day), then
  // the days left — never negative.
  let total = (e.getFullYear() - s.getFullYear()) * 12 + (e.getMonth() - s.getMonth());
  const anchor = (n) => {
    const last = new Date(s.getFullYear(), s.getMonth() + n + 1, 0).getDate();
    return new Date(s.getFullYear(), s.getMonth() + n, Math.min(s.getDate(), last));
  };
  if (anchor(total) > e) total -= 1;
  const days = Math.round((e - anchor(total)) / 86400000);
  return `${Math.floor(total / 12)}Y-${total % 12}M-${days}D`;
}

let refNoBackfillRan = false;

/** One-time, idempotent: assigns a ref_no to any proponent rows created
 * before this column existed, so the Locators List always has a stable
 * reference number to show. */
async function backfillMissingRefNos() {
  if (refNoBackfillRan) return;
  refNoBackfillRan = true;
  try {
    const rows = await selectData(
      `SELECT id FROM dbo.proponents WHERE ref_no IS NULL ORDER BY id ASC`
    );
    for (const row of rows) {
      await runInTransaction(async (tx) => {
        const refNo = await generateLocatorRefNo(tx);
        await tx.query(`UPDATE dbo.proponents SET ref_no = @param1 WHERE id = @param0`, [row.id, refNo]);
      });
    }
  } catch (error) {
    console.error("Locator ref_no backfill failed:", error);
  }
}

// Once per process: the DDL below is idempotent but not free, and
// ensureSchema() is awaited at the top of most queries in this file.
let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = createSchema().catch((error) => {
      schemaReady = null; // retry on the next call if the DDL failed
      throw error;
    });
  }
  return schemaReady;
}

async function createSchema() {
  // getProponentById joins dbo.type_of_contract for the Type of Contract name.
  await TypeOfContract.ensureSchema();
  await updateSchema(`
    IF OBJECT_ID('dbo.proponents', 'U') IS NULL
    BEGIN
      CREATE TABLE dbo.proponents (
        id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        user_id INT NULL,
        business_name NVARCHAR(255) NOT NULL,
        registration_no NVARCHAR(100) NULL,
        tin NVARCHAR(50) NULL,
        address NVARCHAR(500) NULL,
        contact_no NVARCHAR(100) NULL,
        ref_no NVARCHAR(30) NULL,
        created_by INT NULL,
        updated_by INT NULL,
        created_at DATETIME2(3) NOT NULL CONSTRAINT DF_proponents_created_at DEFAULT (SYSUTCDATETIME()),
        updated_at DATETIME2(3) NULL,
        is_active BIT NOT NULL CONSTRAINT DF_proponents_is_active DEFAULT (1),
        CONSTRAINT FK_proponents_user FOREIGN KEY (user_id) REFERENCES dbo.users(id)
      );

      CREATE INDEX IX_proponents_user_id ON dbo.proponents(user_id);
      CREATE INDEX IX_proponents_business_name ON dbo.proponents(business_name);
    END
  `);
  // AES-256-GCM ciphertext (iv + tag + data, base64) plus the "enc:v1:"
  // prefix comfortably exceeds the original plaintext-only NVARCHAR(50).
  await updateSchema(`
    IF EXISTS (
      SELECT 1 FROM sys.columns
      WHERE object_id = OBJECT_ID('dbo.proponents') AND name = 'tin' AND max_length < 510
    )
      ALTER TABLE dbo.proponents ALTER COLUMN tin NVARCHAR(255) NULL;
  `);
  await updateSchema(`
    IF NOT EXISTS (
      SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME = 'proponents' AND COLUMN_NAME = 'ref_no'
    )
      ALTER TABLE dbo.proponents ADD ref_no NVARCHAR(30) NULL;
  `);
  // Who the business is registered with: 'SEC' (corporation / partnership) or
  // 'DTI' (sole proprietorship — no stockholders). NULL = not chosen yet,
  // treated as SEC (most locators are corporations).
  await updateSchema(`
    IF NOT EXISTS (
      SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME = 'proponents' AND COLUMN_NAME = 'registration_type'
    )
      ALTER TABLE dbo.proponents ADD registration_type NVARCHAR(10) NULL;
  `);
  // Distinct from `address` (the full mailing address) — a short
  // zone/building label (e.g. "G PUYAT", "BERTAPHIL V"). Shown on the
  // per-locator detail/edit panel only, never in the Locators List table.
  await updateSchema(`
    IF NOT EXISTS (
      SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME = 'proponents' AND COLUMN_NAME = 'location'
    )
      ALTER TABLE dbo.proponents ADD location NVARCHAR(255) NULL;
  `);
  // Proposed lease term in years, entered on Locator Accounts' New Locator
  // Account form (what the locator is asking for; the actual term comes
  // from the contract).
  await updateSchema(`
    IF COL_LENGTH('dbo.proponents', 'proposed_lease_term_years') IS NULL
      ALTER TABLE dbo.proponents ADD proposed_lease_term_years DECIMAL(5,2) NULL;
  `);
  // Unit of that term: 'MONTHS' for short-term leases; NULL/'YEARS' = years
  // (every older row). The column name stays as it was.
  await updateSchema(`
    IF COL_LENGTH('dbo.proponents', 'proposed_lease_term_unit') IS NULL
      ALTER TABLE dbo.proponents ADD proposed_lease_term_unit VARCHAR(10) NULL;
  `);
  // "Profile" fields mirroring the legacy BRIDGE system's Locator's
  // Information form — like `location`, these are detail/edit-panel-only
  // (never bulk-fetched for the Locators List table).
  await updateSchema(`
    IF NOT EXISTS (
      SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME = 'proponents' AND COLUMN_NAME = 'ref_code'
    )
      ALTER TABLE dbo.proponents ADD
        ref_code NVARCHAR(50) NULL,
        lease_address NVARCHAR(500) NULL,
        account_officer_id INT NULL,
        sec_registration_date DATE NULL,
        date_signed DATE NULL,
        grace_period NVARCHAR(50) NULL,
        is_sublease BIT NULL,
        sub_pgro NVARCHAR(50) NULL,
        sub_pgrr NVARCHAR(50) NULL,
        land_use NVARCHAR(500) NULL,
        extension_date DATE NULL,
        extension_remarks NVARCHAR(300) NULL,
        authorized_capital NVARCHAR(50) NULL,
        authorized_capital_currency NVARCHAR(10) NULL,
        subscribed_capital NVARCHAR(50) NULL,
        subscribed_capital_currency NVARCHAR(10) NULL,
        paid_up_capital NVARCHAR(50) NULL,
        paid_up_capital_currency NVARCHAR(10) NULL,
        CONSTRAINT FK_proponents_account_officer FOREIGN KEY (account_officer_id) REFERENCES dbo.users(id);
  `);
  // Rest of the legacy BRIDGE "Profile" tab: business activities free text.
  // The three Months MGL/Amount/Currency blocks (Advance Lease Payment,
  // Security Deposit, Performance Security) used to be nine columns here too
  // — they now live in dbo.proponent_financial_terms instead (see
  // FinancialTerms.js), one row per category instead of three columns each,
  // so a future fourth category doesn't need new columns on this table.
  await updateSchema(`
    IF NOT EXISTS (
      SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME = 'proponents' AND COLUMN_NAME = 'business_activities'
    )
      ALTER TABLE dbo.proponents ADD business_activities NVARCHAR(MAX) NULL;
  `);
  // The proponent / locator's own nationality (B-13), set by the BDO or the
  // Account Officer; the stockholders keep theirs separately.
  await updateSchema(`
    IF COL_LENGTH('dbo.proponents', 'nationality') IS NULL
      ALTER TABLE dbo.proponents ADD nationality NVARCHAR(100) NULL;
  `);
  // The legacy "Profile" tab's property schedule table (No./Year/Date
  // From--To/Type of Property/Area/Rate/MGL, add-a-row via the +/- buttons)
  // — a real one-to-many child table, not columns on proponents, since a
  // locator can list any number of properties.
  await updateSchema(`
    IF OBJECT_ID('dbo.proponent_properties', 'U') IS NULL
    BEGIN
      CREATE TABLE dbo.proponent_properties (
        id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        proponent_id INT NOT NULL,
        sort_order INT NOT NULL CONSTRAINT DF_proponent_properties_sort_order DEFAULT (0),
        year NVARCHAR(10) NULL,
        date_from DATE NULL,
        date_to DATE NULL,
        type_of_property NVARCHAR(255) NULL,
        area_sqm NVARCHAR(50) NULL,
        rate_sqm_mo NVARCHAR(50) NULL,
        rate_currency NVARCHAR(10) NULL,
        mgl_mo NVARCHAR(50) NULL,
        mgl_currency NVARCHAR(10) NULL,
        created_at DATETIME2(3) NOT NULL CONSTRAINT DF_proponent_properties_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_proponent_properties_proponent FOREIGN KEY (proponent_id) REFERENCES dbo.proponents(id) ON DELETE CASCADE
      );
      CREATE INDEX IX_proponent_properties_proponent_id ON dbo.proponent_properties(proponent_id);
    END
  `);
  // Property schedule row type: STANDARD (MGL/MO = Area × Rate/SQM/MO,
  // computed) or NON_STANDARD (every amount entered by hand). NULL = not
  // chosen yet (rows from before the type existed) — shown unselected so the
  // user picks it; never auto-assigned.
  await updateSchema(`
    IF COL_LENGTH('dbo.proponent_properties', 'rate_type') IS NULL
      ALTER TABLE dbo.proponent_properties ADD rate_type NVARCHAR(20) NULL;
  `);
  // Soft delete + audit trail, same as dbo.stockholder / dbo.contact_person:
  // a row removed from the schedule is deactivated (is_active = 0), never
  // deleted. Existing rows default to active.
  await updateSchema(`
    IF COL_LENGTH('dbo.proponent_properties', 'is_active') IS NULL
      ALTER TABLE dbo.proponent_properties ADD is_active BIT NOT NULL
        CONSTRAINT DF_proponent_properties_is_active DEFAULT (1);
  `);
  await updateSchema(`
    IF COL_LENGTH('dbo.proponent_properties', 'created_by') IS NULL
      ALTER TABLE dbo.proponent_properties ADD
        created_by INT NULL,
        updated_by INT NULL,
        updated_at DATETIME2(3) NULL;
  `);
  // Walk-in/legacy locators registered by hand from the Registered Locator
  // page ("New Locator"). They have no approved application behind them, so
  // this flag is what keeps them in listProponents({ approvedOnly }).
  await updateSchema(`
    IF COL_LENGTH('dbo.proponents', 'is_manual_registration') IS NULL
      ALTER TABLE dbo.proponents ADD is_manual_registration BIT NOT NULL
        CONSTRAINT DF_proponents_is_manual_registration DEFAULT (0);
  `);
  // Manual fallbacks for Type of Contract / Industry. Normally both are
  // derived (current contract's type, latest application's type); a manually
  // registered locator has neither, so the value set on the form lands here.
  // The derived value always wins once a contract/application exists.
  await updateSchema(`
    IF COL_LENGTH('dbo.proponents', 'contract_type_id') IS NULL
      ALTER TABLE dbo.proponents ADD contract_type_id INT NULL;
    IF COL_LENGTH('dbo.proponents', 'industry_code') IS NULL
      ALTER TABLE dbo.proponents ADD industry_code NVARCHAR(50) NULL;
  `);
  // A locator encoded on Registered Locator has no portal login (user_id)
  // until one is created for it — some databases were made with user_id
  // NOT NULL, which made every New Locator save fail. Relax it once; the
  // index and foreign key are dropped and put back around the change.
  await updateSchema(`
    IF EXISTS (
      SELECT 1 FROM sys.columns
      WHERE object_id = OBJECT_ID('dbo.proponents') AND name = 'user_id' AND is_nullable = 0
    )
    BEGIN
      BEGIN TRANSACTION;
      IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_proponents_user' AND parent_object_id = OBJECT_ID('dbo.proponents'))
        ALTER TABLE dbo.proponents DROP CONSTRAINT FK_proponents_user;
      IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_proponents_user_id' AND object_id = OBJECT_ID('dbo.proponents'))
        DROP INDEX IX_proponents_user_id ON dbo.proponents;
      ALTER TABLE dbo.proponents ALTER COLUMN user_id INT NULL;
      CREATE INDEX IX_proponents_user_id ON dbo.proponents(user_id);
      ALTER TABLE dbo.proponents ADD CONSTRAINT FK_proponents_user FOREIGN KEY (user_id) REFERENCES dbo.users(id);
      COMMIT TRANSACTION;
    END;
  `);
  // Lease term of an existing locator encoded by hand (no contract in this
  // system yet). Same rule as above: an approved contract always wins.
  await updateSchema(`
    IF COL_LENGTH('dbo.proponents', 'manual_start_term') IS NULL
      ALTER TABLE dbo.proponents ADD manual_start_term DATE NULL;
    IF COL_LENGTH('dbo.proponents', 'manual_end_term') IS NULL
      ALTER TABLE dbo.proponents ADD manual_end_term DATE NULL;
  `);
  // Sub-lease (A-07): a sub-lessee is a locator of its own (own Locator
  // Information), linked to the locator it sub-leases from. One level only —
  // a sub-lessee has no sub-lessees of its own. NULL = not a sub-lessee.
  // Ref. Code: the Account Officer's own identifier for the locator — unique
  // (assertUniqueField checks first; this index also stops two saves at the
  // same moment). Skipped, with a log line, if the data already has duplicates.
  try {
    await updateSchema(`
      IF COL_LENGTH('dbo.proponents', 'ref_code') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_proponents_ref_code' AND object_id = OBJECT_ID('dbo.proponents'))
        CREATE UNIQUE INDEX UX_proponents_ref_code ON dbo.proponents(ref_code) WHERE ref_code IS NOT NULL AND ref_code <> '';
    `);
  } catch (error) {
    console.error("Ref. Code unique index not created — duplicate Ref. Codes exist; fix them on Registered Locator:", error.message);
  }
  await updateSchema(`
    IF COL_LENGTH('dbo.proponents', 'sublessor_id') IS NULL
      ALTER TABLE dbo.proponents ADD sublessor_id INT NULL;
  `);
  await updateSchema(`
    IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_proponents_sublessor')
      ALTER TABLE dbo.proponents ADD CONSTRAINT FK_proponents_sublessor
        FOREIGN KEY (sublessor_id) REFERENCES dbo.proponents(id);
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_proponents_sublessor_id' AND object_id = OBJECT_ID('dbo.proponents'))
      CREATE INDEX IX_proponents_sublessor_id ON dbo.proponents(sublessor_id);
  `);
  await ensureLookupLinks();
  await migrateLegacyPlaintextTin();
  await backfillMissingRefNos();
}

let lookupLinksEnsured = false;

async function proponentColumnExists(name) {
  const rows = await selectData(`SELECT COL_LENGTH('dbo.proponents', @param0) AS l`, [name]);
  return rows?.[0]?.l !== null && rows?.[0]?.l !== undefined;
}

/** proponents.land_use_id -> dbo.land_use(id) (File Maintenance > Land Use). Once per
 * process. The old free-text proponents.land_use column is left untouched — the locator
 * form shows it as a read-only "Legacy" note. (Industry is not linked here: it keeps
 * coming from the locator's application type, dbo.application_types.) */
async function ensureLookupLinks() {
  if (lookupLinksEnsured) return;
  await LandUse.ensureSchema(); // the FK target must exist first

  if (!(await proponentColumnExists("land_use_id"))) await updateSchema(`ALTER TABLE dbo.proponents ADD land_use_id INT NULL;`);
  await updateSchema(`
    IF OBJECT_ID('dbo.FK_proponents_land_use', 'F') IS NULL
      ALTER TABLE dbo.proponents ADD CONSTRAINT FK_proponents_land_use FOREIGN KEY (land_use_id) REFERENCES dbo.land_use(id);
  `);
  lookupLinksEnsured = true;
}

/** Stockholders / contact people are edited through the locator form, so both tables must exist. */
async function ensureChildTables() {
  await Stockholder().ensureSchema();
  await ContactPerson().ensureSchema();
  await Signatory().ensureSchema();
  await FinancialTerms().ensureSchema();
  await Investment().ensureSchema();
  await SecRegistration().ensureSchema();
  await ProponentLease().ensureSchema(); // after contracts / properties (it backfills from them)
}

/** Replaces every property-schedule row for a proponent with the given list
 * — the simplest correct sync for an inline editable table with its own
 * add/remove-row buttons (no per-row identity worth preserving server-side
 * between saves). No-op (leaves existing rows alone) when `properties` is
 * undefined, so a caller that doesn't touch this table doesn't wipe it. */
const PROPERTY_RATE_TYPES = ["STANDARD", "NON_STANDARD"];

/** "1,234.50" -> 1234.5 (null when not a number). */
function parseAmount(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** STANDARD rows: MGL/MO is Area × Rate/SQM/MO (2 decimals), recomputed here
 * so a stale or edited value from the client can't be saved. */
function standardMgl(row) {
  const area = parseAmount(row.area_sqm);
  const rate = parseAmount(row.rate_sqm_mo);
  if (area === null || rate === null) return null;
  return (Math.round(area * rate * 100) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** A row with nothing filled in. The form used to always start with one
 * blank row, and saving the locator stored it — those are skipped on save
 * and hidden on read, so the schedule shows only real entries. */
function isEmptyPropertyRow(row) {
  const filled = (v) => v !== null && v !== undefined && String(v).trim() !== "";
  return !["year", "date_from", "date_to", "type_of_property", "area_sqm", "rate_sqm_mo", "mgl_mo"].some((k) => filled(row?.[k]));
}

// Typed-in identifiers that no two locators may share (compared ignoring case
// and surrounding spaces; blank is always allowed):
//  - ref_code: the Ref. Code (typed by hand, never reused);
//  - registration_no: the SEC Registration No. (one company, one number — it
//    never changes for the life of the company, so a repeat means the same
//    company encoded twice, or a typo).
const UNIQUE_FIELDS = { ref_code: "Ref. Code", registration_no: "SEC Registration No." };

/** Throws a 409 naming the locator that already has this value. */
async function assertUniqueField(field, value, excludeId = null) {
  const label = UNIQUE_FIELDS[field];
  if (!label) throw new Error(`Unknown unique field: ${field}`);
  const text = String(value ?? "").trim();
  if (!text) return;
  let rows = await selectData(
    `SELECT TOP (1) id, business_name FROM dbo.proponents
     WHERE LTRIM(RTRIM(${field})) = @param0 AND id <> @param1`,
    [text, toInt(excludeId) ?? 0]
  );
  // A Ref. Code is never reused — not even one from an earlier lease (of this
  // or any locator). The locator's own current lease is the code itself.
  if (!rows?.length && field === "ref_code") {
    await ProponentLease().ensureSchema();
    rows = await selectData(
      `SELECT TOP (1) p.id, p.business_name FROM dbo.proponent_leases l
       JOIN dbo.proponents p ON p.id = l.proponent_id
       WHERE LTRIM(RTRIM(l.ref_code)) = @param0 AND l.is_active = 1
         AND NOT (l.proponent_id = @param1 AND l.is_current = 1)`,
      [text, toInt(excludeId) ?? 0]
    );
    if (rows?.length && Number(rows[0].id) === Number(excludeId)) {
      rows[0].business_name = `an earlier lease of ${rows[0].business_name || "this locator"}`;
    }
  }
  if (rows?.length) {
    throw Object.assign(new Error(`${label} "${text}" is already used by ${rows[0].business_name || "another locator"}.`), {
      status: 409,
      field,
    });
  }
}

const assertRefCodeAvailable = (refCode, excludeId = null) => assertUniqueField("ref_code", refCode, excludeId);

/** For the as-you-type checks: { available, message? }. */
async function isFieldAvailable(field, value, excludeId = null) {
  try {
    await assertUniqueField(field, value, excludeId);
    return { available: true };
  } catch (error) {
    if (error.status === 409) return { available: false, message: error.message };
    throw error;
  }
}

async function replaceProponentProperties(tx, proponentId, properties, actorId = null) {
  if (properties === undefined) return;
  const actor = toInt(actorId);
  const rows = (Array.isArray(properties) ? properties : []).filter((row) => !isEmptyPropertyRow(row));

  // Synced by id (like Stockholder.syncForProponent): a row with a known id is
  // updated, a new one inserted, and an active row no longer listed is
  // soft-deleted (is_active = 0) — never removed from the table. Only the
  // current lease's schedule is edited; earlier leases' rows are history (A-03).
  const leaseId = await ProponentLease().currentLeaseId(proponentId, tx);
  const existing = await tx.query(
    `SELECT id FROM dbo.proponent_properties
     WHERE proponent_id = @param0 AND is_active = 1 AND (lease_id = @param1 OR lease_id IS NULL)`,
    [proponentId, leaseId]
  );
  const existingIds = new Set((existing.recordset || []).map((r) => r.id));
  const keptIds = new Set();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || {};
    // Not chosen yet stays NULL (no default).
    const rateType = PROPERTY_RATE_TYPES.includes(String(row.rate_type || "").toUpperCase())
      ? String(row.rate_type).toUpperCase()
      : null;
    const values = [
      i,
      row.year || null,
      row.date_from || null,
      row.date_to || null,
      row.type_of_property || null,
      row.area_sqm || null,
      row.rate_sqm_mo || null,
      row.rate_currency || null,
      rateType === "STANDARD" ? standardMgl(row) : row.mgl_mo || null,
      // Standard: MGL is in the rate's currency.
      rateType === "STANDARD" ? row.rate_currency || null : row.mgl_currency || null,
      rateType,
      actor,
    ];
    const id = toInt(row.id);
    if (id !== null && existingIds.has(id)) {
      keptIds.add(id);
      await tx.query(
        `
        UPDATE dbo.proponent_properties
        SET sort_order = @param1, year = @param2, date_from = @param3, date_to = @param4, type_of_property = @param5,
            area_sqm = @param6, rate_sqm_mo = @param7, rate_currency = @param8, mgl_mo = @param9, mgl_currency = @param10,
            rate_type = @param11, updated_by = @param12, updated_at = GETDATE(), lease_id = @param13
        WHERE id = @param0
        `,
        [id, ...values, leaseId]
      );
    } else {
      await tx.query(
        `
        INSERT INTO dbo.proponent_properties
          (proponent_id, sort_order, year, date_from, date_to, type_of_property, area_sqm, rate_sqm_mo, rate_currency, mgl_mo, mgl_currency, rate_type, created_by, lease_id)
        VALUES
          (@param0, @param1, @param2, @param3, @param4, @param5, @param6, @param7, @param8, @param9, @param10, @param11, @param12, @param13)
        `,
        [proponentId, ...values, leaseId]
      );
    }
  }

  for (const id of existingIds) {
    if (keptIds.has(id)) continue;
    await tx.query(
      `UPDATE dbo.proponent_properties SET is_active = 0, updated_by = @param1, updated_at = GETDATE() WHERE id = @param0`,
      [id, actor]
    );
  }
}

/** The current lease's property schedule (earlier leases': ProponentLease.listForProponent). */
async function getProponentProperties(proponentId) {
  const leaseId = await ProponentLease().currentLeaseId(proponentId);
  const rows = await selectData(
    `
    SELECT id, year, date_from, date_to, type_of_property, area_sqm, rate_sqm_mo, rate_currency, mgl_mo, mgl_currency, rate_type
    FROM dbo.proponent_properties
    WHERE proponent_id = @param0 AND is_active = 1 AND (lease_id = @param1 OR lease_id IS NULL)
    ORDER BY sort_order ASC, id ASC
    `,
    [proponentId, leaseId]
  );
  return (rows || []).filter((r) => !isEmptyPropertyRow(r)).map((r) => ({
    id: r.id,
    year: r.year ?? null,
    date_from: r.date_from ?? null,
    date_to: r.date_to ?? null,
    type_of_property: r.type_of_property ?? null,
    area_sqm: r.area_sqm ?? null,
    rate_sqm_mo: r.rate_sqm_mo ?? null,
    rate_currency: r.rate_currency ?? null,
    mgl_mo: r.mgl_mo ?? null,
    mgl_currency: r.mgl_currency ?? null,
    rate_type: r.rate_type || null,
  }));
}

/** `approvedOnly` scopes this down to locators with at least one APPROVED
 * application — used ONLY by the "Registered Locator" master checklist page.
 * This function is also the shared source for the New Application proponent
 * picker (ApplicationsWorkflow.tsx) and Locator Users' "has business
 * profile" filter, both of which need the FULL proponent universe (a
 * brand-new locator filing their first-ever application has no approved
 * application yet, by definition) — defaulting to unfiltered and only
 * narrowing on explicit opt-in avoids locking new locators out of filing. */
/** A locator's sub-lessees (A-07), with each one's lease end so the panel can
 * flag a sub-lease running past the main lease. */
async function listSublessees(proponentId) {
  const rows = await selectData(
    `
    SELECT
      s.id, s.ref_no, s.ref_code, s.business_name, s.is_active, s.account_officer_id,
      COALESCE(ct.effective_start, s.manual_start_term) AS start_term,
      COALESCE(ct.effective_end, s.manual_end_term) AS end_term
    FROM dbo.proponents s
    OUTER APPLY (
      SELECT TOP (1) c.effective_start, c.effective_end
      FROM dbo.contracts c
      INNER JOIN dbo.applications a ON a.id = c.application_id
      WHERE a.proponent_id = s.id AND a.status = 'APPROVED'
      ORDER BY c.effective_end DESC, c.id DESC
    ) ct
    WHERE s.sublessor_id = @param0
    ORDER BY s.is_active DESC, s.business_name
    `,
    [proponentId]
  );
  return rows.map((s) => ({
    id: s.id,
    ref_no: s.ref_no ?? null,
    ref_code: s.ref_code ?? null,
    business_name: s.business_name,
    is_active: s.is_active,
    account_officer_id: s.account_officer_id ?? null,
    start_term: s.start_term ?? null,
    end_term: s.end_term ?? null,
  }));
}

/** For the locator's own portal (My Business Profile): who it sub-leases from
 * and its own sub-lessees — names, Ref Nos and lease dates only. */
async function getSubleaseLinks(proponentId) {
  await ensureSchema();
  const id = toInt(proponentId);
  const [parent] = await selectData(
    `SELECT s.business_name, s.ref_no FROM dbo.proponents p JOIN dbo.proponents s ON s.id = p.sublessor_id WHERE p.id = @param0`,
    [id]
  );
  const subs = await listSublessees(id);
  return {
    sublessor: parent ? { business_name: parent.business_name, ref_no: parent.ref_no ?? null } : null,
    sublessees: subs
      .filter((s) => Number(s.is_active) === 1)
      .map((s) => ({ business_name: s.business_name, ref_no: s.ref_no, start_term: s.start_term, end_term: s.end_term })),
  };
}

function subleaseError(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

/** Checks that `sublessorId` can take `childId` (null for a locator not yet
 * created) as a sub-lessee: it exists, isn't the locator itself, isn't a
 * sub-lessee itself, and the child has no sub-lessees of its own (one level).
 * Throws a 400 error; returns the sublessor row. */
async function assertSublessor(sublessorId, childId = null) {
  const parentId = toInt(sublessorId);
  if (!parentId) throw subleaseError("Choose the locator this one sub-leases from.");
  if (childId && parentId === toInt(childId)) throw subleaseError("A locator can't be its own sub-lessee.");
  const [parent] = await selectData(
    `SELECT id, business_name, sublessor_id, account_officer_id FROM dbo.proponents WHERE id = @param0`,
    [parentId]
  );
  if (!parent) throw subleaseError("That locator was not found.");
  if (parent.sublessor_id) throw subleaseError(`${parent.business_name} is itself a sub-lessee, so it can't have sub-lessees.`);
  if (childId) {
    const [own] = await selectData(`SELECT COUNT(*) AS n FROM dbo.proponents WHERE sublessor_id = @param0`, [toInt(childId)]);
    if (Number(own?.n) > 0) throw subleaseError("This locator has sub-lessees of its own, so it can't be a sub-lessee.");
  }
  return parent;
}

/** Links a locator to the locator it sub-leases from, or unlinks it (null).
 * Linking also ticks the sublessor's Sub-Lease box. Nothing is deleted. */
async function setSublessor(id, sublessorId, actorId = null) {
  await ensureSchema();
  const childId = toInt(id);
  const parentId = toInt(sublessorId);
  if (parentId) await assertSublessor(parentId, childId);
  await updateData(
    `UPDATE dbo.proponents SET sublessor_id = @param1, updated_by = @param2, updated_at = GETDATE() WHERE id = @param0`,
    [childId, parentId, toInt(actorId)]
  );
  if (parentId) {
    await updateData(`UPDATE dbo.proponents SET is_sublease = 1 WHERE id = @param0 AND ISNULL(is_sublease, 0) = 0`, [parentId]);
  }
  return true;
}

async function countActiveSublessees(proponentId) {
  const [row] = await selectData(
    `SELECT COUNT(*) AS n FROM dbo.proponents WHERE sublessor_id = @param0 AND is_active = 1`,
    [toInt(proponentId)]
  );
  return Number(row?.n) || 0;
}

async function listProponents({ approvedOnly = false } = {}) {
  await ensureSchema();
  const rows = await selectData(
    `
    SELECT
      p.id,
      p.user_id,
      p.business_name,
      p.registration_no,
      p.tin,
      p.address,
      p.contact_no,
      p.ref_no,
      p.ref_code,
      p.created_by,
      p.updated_by,
      p.created_at,
      p.updated_at,
      p.is_active,
      p.account_officer_id,
      p.is_manual_registration,
      p.sublessor_id,
      u.email AS email,
      u.full_name AS contact_name,
      u.status AS account_status,
      toctype.name AS contract_type_name
    FROM dbo.proponents p
    LEFT JOIN dbo.users u ON u.id = p.user_id
    -- Type of Contract, same order as getProponentById: the approved contract's,
    -- else the latest (approved first) application's, else the encoded one.
    OUTER APPLY (
      SELECT TOP (1) c.contract_type_id
      FROM dbo.contracts c
      INNER JOIN dbo.applications a ON a.id = c.application_id
      WHERE a.proponent_id = p.id AND a.status = 'APPROVED'
      ORDER BY c.effective_end DESC, c.id DESC
    ) ct
    OUTER APPLY (
      SELECT TOP (1) a2.contract_type_id
      FROM dbo.applications a2
      WHERE a2.proponent_id = p.id
      ORDER BY CASE WHEN a2.status = 'APPROVED' THEN 0 ELSE 1 END, a2.created_at DESC, a2.id DESC
    ) latest_app
    LEFT JOIN dbo.type_of_contract toctype ON toctype.id = COALESCE(ct.contract_type_id, latest_app.contract_type_id, p.contract_type_id)
    ${approvedOnly ? "WHERE p.is_manual_registration = 1 OR EXISTS (SELECT 1 FROM dbo.applications a WHERE a.proponent_id = p.id AND a.status = 'APPROVED')" : ""}
    ORDER BY p.id DESC
    `
  );

  return rows.map((p) => ({
    id: p.id,
    user_id: p.user_id ?? null,
    business_name: p.business_name,
    registration_no: p.registration_no ?? null,
    tin: p.tin ? decryptValue(p.tin) : null,
    address: p.address ?? null,
    contact_no: p.contact_no ?? null,
    ref_no: p.ref_no ?? null,
    // Listed (unlike the other profile fields) so the Registered Locator search finds it.
    ref_code: p.ref_code ?? null,
    created_by: p.created_by ?? null,
    updated_by: p.updated_by ?? null,
    created_at: p.created_at ?? null,
    updated_at: p.updated_at ?? null,
    is_active: p.is_active,
    // Set once an Account Officer is assigned = a Registered Locator.
    account_officer_id: p.account_officer_id ?? null,
    // An existing locator encoded by hand — registered even without an Account Officer.
    is_manual_registration: Boolean(p.is_manual_registration),
    // Set when this locator is a sub-lessee of another (A-07).
    sublessor_id: p.sublessor_id ?? null,
    // Locator's own login email/name (not the business itself) — used by
    // the New Application picker to show who'll receive the activation
    // email, and account_status ("PENDING" = created but not yet activated,
    // see c_users.js's deferred-locator-activation flow) so staff can tell
    // at a glance whether picking this locator will trigger that email.
    email: p.email ?? null,
    contact_name: p.contact_name ?? null,
    account_status: p.account_status ?? null,
    // The panel heading (Lessee / Development Partner / …) before its details load.
    contract_type_name: p.contract_type_name ?? null,
  }));
}

async function getProponentById(id) {
  await ensureSchema();
  const rows = await selectData(
    `
    SELECT TOP (1)
      p.id,
      p.user_id,
      p.business_name,
      p.registration_no,
      p.tin,
      p.address,
      p.contact_no,
      p.ref_no,
      p.location,
      p.ref_code,
      p.lease_address,
      p.account_officer_id,
      officer.full_name AS account_officer_name,
      p.sec_registration_date,
      p.registration_type,
      p.date_signed,
      p.grace_period,
      p.is_sublease,
      p.sub_pgro,
      p.sub_pgrr,
      p.land_use,
      p.land_use_id,
      lu.name AS land_use_name,
      p.extension_date,
      p.extension_remarks,
      p.authorized_capital,
      p.authorized_capital_currency,
      p.subscribed_capital,
      p.subscribed_capital_currency,
      p.paid_up_capital,
      p.paid_up_capital_currency,
      p.business_activities,
      p.nationality,
      p.proposed_lease_term_years,
      p.proposed_lease_term_unit,
      p.created_by,
      p.updated_by,
      p.created_at,
      p.updated_at,
      p.is_active,
      -- An approved contract's dates win; an encoded locator's own term otherwise.
      COALESCE(ct.effective_start, p.manual_start_term) AS start_term,
      COALESCE(ct.effective_end, p.manual_end_term) AS end_term,
      p.manual_start_term,
      p.manual_end_term,
      p.is_manual_registration,
      p.sublessor_id,
      sublessor.business_name AS sublessor_name,
      sublessor.ref_no AS sublessor_ref_no,
      sublessor.account_officer_id AS sublessor_account_officer_id,
      COALESCE(ct.contract_type_id, latest_app.contract_type_id, p.contract_type_id) AS contract_type_id,
      toctype.name AS contract_type_name,
      COALESCE(apptype.name, manual_apptype.name) AS business_type,
      p.industry_code,
      COALESCE(latest_app.application_type, p.industry_code) AS effective_industry_code,
      CASE WHEN latest_app.application_type IS NULL THEN 0 ELSE 1 END AS has_application,
      CASE WHEN ct.effective_start IS NULL AND ct.effective_end IS NULL AND ct.contract_type_id IS NULL THEN 0 ELSE 1 END AS has_contract,
      open_ren.application_no AS renewal_application_no,
      open_ren.status AS renewal_status,
      plogin.username AS login_username,
      NULLIF(plogin.email, '') AS login_email,
      plogin.status AS login_status
    FROM dbo.proponents p
    -- The locator's portal login (Registered Locator header).
    LEFT JOIN dbo.users plogin ON plogin.id = p.user_id
    -- A renewal that's been started but not yet decided (panel badge).
    OUTER APPLY (
      SELECT TOP (1) r.application_no, r.status
      FROM dbo.applications r
      WHERE r.proponent_id = p.id AND r.is_renewal = 1
        AND r.status NOT IN ('APPROVED', 'REJECTED', 'DISAPPROVED')
      ORDER BY r.id DESC
    ) open_ren
    LEFT JOIN dbo.users officer ON officer.id = p.account_officer_id
    LEFT JOIN dbo.proponents sublessor ON sublessor.id = p.sublessor_id
    LEFT JOIN dbo.land_use lu ON lu.id = p.land_use_id
    OUTER APPLY (
      SELECT TOP (1) c.effective_start, c.effective_end, c.contract_type_id
      FROM dbo.contracts c
      INNER JOIN dbo.applications a ON a.id = c.application_id
      -- Only approved contracts: one saved before Approve doesn't move the term yet.
      WHERE a.proponent_id = p.id AND a.status = 'APPROVED'
      ORDER BY c.effective_end DESC, c.id DESC
    ) ct
    OUTER APPLY (
      SELECT TOP (1) a2.application_type, a2.contract_type_id
      FROM dbo.applications a2
      WHERE a2.proponent_id = p.id
      -- Latest approved one first, so a renewal still in review doesn't change it.
      ORDER BY CASE WHEN a2.status = 'APPROVED' THEN 0 ELSE 1 END, a2.created_at DESC, a2.id DESC
    ) latest_app
    LEFT JOIN dbo.application_types apptype ON apptype.code = latest_app.application_type
    LEFT JOIN dbo.application_types manual_apptype ON manual_apptype.code = p.industry_code
    LEFT JOIN dbo.type_of_contract toctype ON toctype.id = COALESCE(ct.contract_type_id, latest_app.contract_type_id, p.contract_type_id)
    WHERE p.id = @param0
    `,
    [id]
  );

  const p = rows?.[0] || null;
  if (!p) return null;
  const properties = await getProponentProperties(id);
  const [stockholders, contact_persons, signatories, financialTerms, investment, secRegistration, sublessees] = await Promise.all([
    Stockholder().listForProponent(id),
    ContactPerson().listForProponent(id),
    Signatory().listForProponent(id),
    FinancialTerms().getForProponent(id),
    Investment().getForProponent(id),
    SecRegistration().getForProponent(id),
    listSublessees(id),
  ]);
  return {
    id: p.id,
    user_id: p.user_id ?? null,
    login_username: p.login_username ?? null,
    login_email: p.login_email ?? null,
    // PENDING (created, not sent yet) / ACTIVE / …; null = no login.
    login_status: p.login_status ? String(p.login_status).toUpperCase() : null,
    business_name: p.business_name,
    registration_no: p.registration_no ?? null,
    tin: p.tin ? decryptValue(p.tin) : null,
    address: p.address ?? null,
    contact_no: p.contact_no ?? null,
    ref_no: p.ref_no ?? null,
    location: p.location ?? null,
    ref_code: p.ref_code ?? null,
    lease_address: p.lease_address ?? null,
    account_officer_id: p.account_officer_id ?? null,
    account_officer_name: p.account_officer_name ?? null,
    sec_registration_date: p.sec_registration_date ?? null,
    registration_type: p.registration_type ?? null,
    date_signed: p.date_signed ?? null,
    grace_period: p.grace_period ?? null,
    is_sublease: p.is_sublease ?? null,
    sub_pgro: p.sub_pgro ?? null,
    sub_pgrr: p.sub_pgrr ?? null,
    land_use: p.land_use ?? null,
    land_use_id: p.land_use_id ?? null,
    land_use_name: p.land_use_name ?? null,
    extension_date: p.extension_date ?? null,
    extension_remarks: p.extension_remarks ?? null,
    authorized_capital: p.authorized_capital ?? null,
    authorized_capital_currency: p.authorized_capital_currency ?? null,
    subscribed_capital: p.subscribed_capital ?? null,
    subscribed_capital_currency: p.subscribed_capital_currency ?? null,
    paid_up_capital: p.paid_up_capital ?? null,
    paid_up_capital_currency: p.paid_up_capital_currency ?? null,
    business_activities: p.business_activities ?? null,
    nationality: p.nationality ?? null,
    proposed_lease_term_years: p.proposed_lease_term_years != null ? Number(p.proposed_lease_term_years) : null,
    proposed_lease_term_unit: leaseTermUnit(p.proposed_lease_term_unit),
    ...financialTerms,
    ...investment,
    ...secRegistration,
    start_term: p.start_term ?? null,
    end_term: p.end_term ?? null,
    lease_term: formatLeaseTerm(p.start_term, p.end_term),
    contract_type_id: p.contract_type_id ?? null,
    contract_type_name: p.contract_type_name ?? null,
    business_type: p.business_type ?? null,
    industry_code: p.industry_code ?? null,
    effective_industry_code: p.effective_industry_code ?? null,
    has_application: Boolean(p.has_application),
    has_contract: Boolean(p.has_contract),
    // Start/End Term can be typed in only while there's no approved contract.
    term_editable: !p.has_contract,
    manual_start_term: p.manual_start_term ?? null,
    manual_end_term: p.manual_end_term ?? null,
    is_manual_registration: Boolean(p.is_manual_registration),
    renewal_application_no: p.renewal_application_no ?? null,
    renewal_status: p.renewal_status ?? null,
    // Sub-lease: the locator this one sub-leases from, and its own sub-lessees.
    sublessor_id: p.sublessor_id ?? null,
    sublessor_name: p.sublessor_name ?? null,
    sublessor_ref_no: p.sublessor_ref_no ?? null,
    sublessor_account_officer_id: p.sublessor_account_officer_id ?? null,
    sublessees,
    properties,
    stockholders,
    contact_persons,
    signatories,
    created_by: p.created_by ?? null,
    updated_by: p.updated_by ?? null,
    created_at: p.created_at ?? null,
    updated_at: p.updated_at ?? null,
    is_active: p.is_active,
  };
}

/**
 * Locators/Proponent List view. Extends the base proponent record with
 * fields that must stay dynamically in sync with the rest of the workflow
 * rather than being duplicated/typed in a second time:
 *  - encoded_by: the staff user who created the record (p.created_by).
 *  - business_type: the Application Type of the proponent's most recently
 *    filed application (dbo.applications.application_type resolved against
 *    dbo.application_types) — reflects whatever was actually filed.
 *  - start_term/end_term/lease_term: the effective dates of the proponent's
 *    most recent contract (dbo.contracts, via its application), with
 *    lease_term computed at read time so it can't drift from those dates.
 * A proponent with no application/contract yet simply shows blanks for the
 * fields that depend on one.
 */
/** Registered Locator: only locators that have an Account Officer (assigned
 * from /approval, or set when registered by hand). `accountOfficerId`
 * narrows it to one Level 2 Account Officer's own locators. */
/** Locators a new sub-lessee can sub-lease from (Proponent Accounts form):
 * active Registered Locators (with an Account Officer) that aren't sub-lessees
 * themselves — same rule as assertSublessor. */
async function listSublessorOptions() {
  await ensureSchema();
  const rows = await selectData(
    `SELECT p.id, p.business_name, p.ref_no, p.ref_code
     FROM dbo.proponents p
     WHERE p.is_active = 1 AND p.sublessor_id IS NULL
       AND (p.account_officer_id IS NOT NULL OR p.is_manual_registration = 1)
     ORDER BY p.business_name`
  );
  return rows.map((r) => ({ id: r.id, business_name: r.business_name, ref_no: r.ref_no ?? null, ref_code: r.ref_code ?? null }));
}

async function listProponentsForLocatorList({ accountOfficerId = null } = {}) {
  await ensureSchema();
  const rows = await selectData(
    `
    SELECT
      p.id,
      p.ref_no,
      p.business_name,
      p.registration_no,
      p.address,
      p.contact_no,
      p.is_active,
      p.created_at,
      creator.full_name AS encoded_by,
      ao.full_name AS assigned_ao,
      COALESCE(apptype.name, manual_apptype.name) AS business_type,
      COALESCE(ct.effective_start, p.manual_start_term) AS start_term,
      COALESCE(ct.effective_end, p.manual_end_term) AS end_term,
      p.extension_date,
      open_ren.application_no AS renewal_application_no
    FROM dbo.proponents p
    LEFT JOIN dbo.users creator ON creator.id = p.created_by
    LEFT JOIN dbo.users ao ON ao.id = p.account_officer_id
    -- A renewal still being decided (shown as REN-… next to the LOC Ref No).
    OUTER APPLY (
      SELECT TOP (1) r.application_no
      FROM dbo.applications r
      WHERE r.proponent_id = p.id AND r.is_renewal = 1
        AND r.status NOT IN ('APPROVED', 'REJECTED', 'DISAPPROVED')
      ORDER BY r.id DESC
    ) open_ren
    -- One row per locator: an approved renewal updates it (type here, lease
    -- term from its contract below). A renewal still in review doesn't.
    OUTER APPLY (
      SELECT TOP (1) a.application_type
      FROM dbo.applications a
      WHERE a.proponent_id = p.id
      ORDER BY CASE WHEN a.status = 'APPROVED' THEN 0 ELSE 1 END, a.created_at DESC, a.id DESC
    ) latest_app
    LEFT JOIN dbo.application_types apptype ON apptype.code = latest_app.application_type
    LEFT JOIN dbo.application_types manual_apptype ON manual_apptype.code = p.industry_code
    OUTER APPLY (
      SELECT TOP (1) c.effective_start, c.effective_end
      FROM dbo.contracts c
      INNER JOIN dbo.applications a2 ON a2.id = c.application_id
      WHERE a2.proponent_id = p.id AND a2.status = 'APPROVED'
      ORDER BY c.effective_end DESC, c.id DESC
    ) ct
    -- Every locator (not only those with an Account Officer yet — imported /
    -- hand-registered ones wait for Level 1 to assign one); a Level 2 Account
    -- Officer sees their own.
    WHERE (@param0 IS NULL OR p.account_officer_id = @param0)
    ORDER BY p.id DESC
    `,
    [toInt(accountOfficerId)]
  );

  return rows.map((p) => ({
    id: p.id,
    ref_no: p.ref_no ?? null,
    tenant: p.business_name,
    registration_no: p.registration_no ?? null,
    address: p.address ?? null,
    contact_no: p.contact_no ?? null,
    is_active: p.is_active,
    created_at: p.created_at ?? null,
    encoded_by: p.encoded_by ?? null,
    assigned_ao: p.assigned_ao ?? null,
    business_type: p.business_type ?? null,
    start_term: p.start_term ?? null,
    end_term: p.end_term ?? null,
    lease_term: formatLeaseTerm(p.start_term, p.end_term),
    // The latest Extension Date (mirrored from dbo.proponent_extensions): the
    // list flags a lease that runs past its End Term.
    extension_date: p.extension_date ?? null,
    renewal_application_no: p.renewal_application_no ?? null,
  }));
}

/** 'MONTHS' or 'YEARS' (the default — older rows have no unit). */
function leaseTermUnit(value) {
  return String(value || "").trim().toUpperCase() === "MONTHS" ? "MONTHS" : "YEARS";
}

/** Typed in freely; stored trimmed, single-spaced and upper case like the
 * stockholders' nationalities ("filipino " → "FILIPINO"), so reports group
 * them. Blank → null. */
function normalizeNationality(value) {
  if (value === null || value === undefined) return null;
  return String(value).replace(/\s+/g, " ").trim().toUpperCase().slice(0, 100) || null;
}

async function createProponent({
  user_id,
  business_name,
  registration_no,
  tin,
  address,
  contact_no,
  location,
  proposed_lease_term_years,
  proposed_lease_term_unit,
  ref_code,
  lease_address,
  account_officer_id,
  sec_registration_date,
  date_signed,
  grace_period,
  is_sublease,
  sub_pgro,
  sub_pgrr,
  land_use,
  extension_date,
  extension_remarks,
  authorized_capital,
  authorized_capital_currency,
  subscribed_capital,
  subscribed_capital_currency,
  paid_up_capital,
  paid_up_capital_currency,
  business_activities,
  nationality,
  advance_lease_payment_months,
  advance_lease_payment_amount,
  advance_lease_payment_currency,
  security_deposit_months,
  security_deposit_amount,
  security_deposit_currency,
  performance_security_months,
  performance_security_amount,
  performance_security_currency,
  investment_commitment,
  investment_actual,
  employee_commitment,
  employee_actual,
  properties,
  land_use_id,
  stockholders,
  contact_persons,
  signatories,
  sec_registration,
  sublessor_id,
  created_by,
  is_active = 1,
  is_manual_registration = false,
}) {
  await ensureSchema();
  await ensureChildTables();
  const active = is_active ? 1 : 0;
  const userId = toInt(user_id);
  const createdBy = toInt(created_by);
  const accountOfficerId = toInt(account_officer_id);
  const sublessorId = toInt(sublessor_id);
  // A sub-lessee doesn't sub-lease further, so its own Sub-Lease box stays off.
  const isSublease = sublessorId ? 0 : is_sublease === null || is_sublease === undefined ? null : is_sublease ? 1 : 0;
  if (sublessorId) await assertSublessor(sublessorId);
  await assertRefCodeAvailable(ref_code);
  await assertUniqueField("registration_no", registration_no);

  const newId = await runInTransaction(async (tx) => {
    // Minted here, never accepted from the caller — same reasoning as
    // application_no/contract_no (see generateApplicationNo).
    const refNo = await generateLocatorRefNo(tx);

    const result = await tx.query(
      `
      INSERT INTO dbo.proponents
        (user_id,business_name,registration_no,tin,address,contact_no,location,
         ref_code,lease_address,account_officer_id,sec_registration_date,date_signed,
         grace_period,is_sublease,sub_pgro,sub_pgrr,land_use,extension_date,extension_remarks,
         authorized_capital,authorized_capital_currency,subscribed_capital,subscribed_capital_currency,
         paid_up_capital,paid_up_capital_currency,
         business_activities,
         land_use_id,
         ref_no,created_by,updated_by,created_at,updated_at,is_active,is_manual_registration)
      OUTPUT INSERTED.id
      VALUES
        (@param0,@param1,@param2,@param3,@param4,@param5,@param6,
         @param7,@param8,@param9,@param10,@param11,
         @param12,@param13,@param14,@param15,@param16,@param17,@param18,
         @param19,@param20,@param21,@param22,
         @param23,@param24,
         @param25,
         @param26,
         @param27,@param28,NULL,GETDATE(),NULL,@param29,@param30)
      `,
      [
        userId, business_name, String(registration_no ?? "").trim() || null, encryptValue(tin), address, contact_no, location ?? null,
        String(ref_code ?? "").trim() || null, lease_address ?? null, accountOfficerId, sec_registration_date ?? null, date_signed ?? null,
        grace_period ?? null, isSublease, sub_pgro ?? null, sub_pgrr ?? null, land_use ?? null, extension_date ?? null, extension_remarks ?? null,
        authorized_capital ?? null, authorized_capital_currency ?? null, subscribed_capital ?? null, subscribed_capital_currency ?? null,
        paid_up_capital ?? null, paid_up_capital_currency ?? null,
        business_activities ?? null,
        toInt(land_use_id),
        refNo, createdBy, active, is_manual_registration ? 1 : 0,
      ]
    );
    const insertedId = result?.recordset?.[0]?.id;
    const nationalityText = normalizeNationality(nationality);
    if (nationalityText) {
      await tx.query(`UPDATE dbo.proponents SET nationality = @param1 WHERE id = @param0`, [insertedId, nationalityText]);
    }
    if (sublessorId) {
      await tx.query(`UPDATE dbo.proponents SET sublessor_id = @param1 WHERE id = @param0`, [insertedId, sublessorId]);
      await tx.query(`UPDATE dbo.proponents SET is_sublease = 1 WHERE id = @param0 AND ISNULL(is_sublease, 0) = 0`, [sublessorId]);
    }
    await ProponentLease().currentLeaseId(insertedId, tx); // its first lease (current)
    await replaceProponentProperties(tx, insertedId, properties, createdBy);
    await Stockholder().syncForProponent(tx, insertedId, stockholders, createdBy);
    await ContactPerson().syncForProponent(tx, insertedId, contact_persons, createdBy);
    await Signatory().syncForProponent(tx, insertedId, signatories, createdBy);
    await SecRegistration().upsertForProponent(tx, insertedId, sec_registration, createdBy);
    await FinancialTerms().upsertForProponent(
      tx,
      insertedId,
      {
        advance_lease_payment_months,
        advance_lease_payment_amount,
        advance_lease_payment_currency,
        security_deposit_months,
        security_deposit_amount,
        security_deposit_currency,
        performance_security_months,
        performance_security_amount,
        performance_security_currency,
      },
      createdBy
    );
    await Investment().upsertForProponent(
      tx,
      insertedId,
      {
        investment_commitment,
        investment_actual,
        employee_commitment,
        employee_actual,
      },
      createdBy
    );
    return insertedId;
  });

  if (newId && proposed_lease_term_years !== undefined && proposed_lease_term_years !== null && proposed_lease_term_years !== "") {
    await updateData(
      `UPDATE dbo.proponents SET proposed_lease_term_years = @param1, proposed_lease_term_unit = @param2 WHERE id = @param0`,
      [newId, Number(proposed_lease_term_years), leaseTermUnit(proposed_lease_term_unit)]
    );
  }
  return await getProponentById(newId);
}

/** Sets the manual Type of Contract / Industry fallbacks (see ensureSchema).
 * undefined = leave alone, null/'' = clear. */
async function setManualClassification(id, { contract_type_id, industry_code } = {}) {
  await ensureSchema();
  if (contract_type_id !== undefined) {
    await updateData(`UPDATE dbo.proponents SET contract_type_id = @param1 WHERE id = @param0`, [
      toInt(id),
      toInt(contract_type_id),
    ]);
  }
  if (industry_code !== undefined) {
    const code = industry_code ? String(industry_code).trim().slice(0, 50) : null;
    await updateData(`UPDATE dbo.proponents SET industry_code = @param1 WHERE id = @param0`, [toInt(id), code || null]);
  }
}

/** Saves an encoded locator's lease term (null clears it). The caller
 * checks there's no approved contract first. */
async function setManualLeaseTerm(id, { start_term, end_term }) {
  await ensureSchema();
  await ensureChildTables();
  await runInTransaction(async (tx) => {
    await tx.query(`UPDATE dbo.proponents SET manual_start_term = @param1, manual_end_term = @param2 WHERE id = @param0`, [
      toInt(id),
      start_term || null,
      end_term || null,
    ]);
    await ProponentLease().syncCurrentFromProponent(tx, toInt(id));
  });
}

/** Links a portal login to a locator that doesn't have one yet. Returns
 * false if it already had one (nothing changed). */
async function linkUser(id, userId) {
  await ensureSchema();
  const result = await updateData(
    `UPDATE dbo.proponents SET user_id = @param1, updated_at = SYSUTCDATETIME() WHERE id = @param0 AND user_id IS NULL`,
    [toInt(id), toInt(userId)]
  );
  return Number(result?.rowsAffected?.[0] ?? 0) > 0;
}

async function updateProponent(
  id,
  {
    user_id,
    business_name,
    registration_no,
    tin,
    address,
    contact_no,
    location,
    proposed_lease_term_years,
    proposed_lease_term_unit,
    ref_code,
    lease_address,
    account_officer_id,
    sec_registration_date,
    registration_type,
    date_signed,
    grace_period,
    is_sublease,
    sub_pgro,
    sub_pgrr,
    land_use,
    extension_date,
    extension_remarks,
    authorized_capital,
    authorized_capital_currency,
    subscribed_capital,
    subscribed_capital_currency,
    paid_up_capital,
    paid_up_capital_currency,
    business_activities,
    nationality,
    advance_lease_payment_months,
    advance_lease_payment_amount,
    advance_lease_payment_currency,
    security_deposit_months,
    security_deposit_amount,
    security_deposit_currency,
    performance_security_months,
    performance_security_amount,
    performance_security_currency,
    investment_commitment,
    investment_actual,
    employee_commitment,
    employee_actual,
    properties,
    land_use_id,
    stockholders,
    contact_persons,
    signatories,
    sec_registration,
    updated_by,
    is_active,
  }
) {
  await ensureSchema();
  await ensureChildTables();
  const sets = [];
  const params = [];
  const pushSet = (sqlFrag, value) => {
    sets.push(sqlFrag.replace("?", `@param${params.length}`));
    params.push(value);
  };

  if (user_id !== undefined) pushSet("user_id = ?", toInt(user_id));
  if (business_name !== undefined) pushSet("business_name = ?", business_name);
  if (registration_no !== undefined) {
    await assertUniqueField("registration_no", registration_no, id);
    pushSet("registration_no = ?", String(registration_no ?? "").trim() || null);
  }
  if (tin !== undefined) pushSet("tin = ?", encryptValue(tin));
  if (address !== undefined) pushSet("address = ?", address);
  if (contact_no !== undefined) pushSet("contact_no = ?", contact_no);
  if (location !== undefined) pushSet("location = ?", location);
  if (proposed_lease_term_years !== undefined) {
    pushSet(
      "proposed_lease_term_years = ?",
      proposed_lease_term_years === null || proposed_lease_term_years === "" ? null : Number(proposed_lease_term_years)
    );
  }
  if (proposed_lease_term_unit !== undefined) pushSet("proposed_lease_term_unit = ?", leaseTermUnit(proposed_lease_term_unit));
  if (ref_code !== undefined) {
    await assertRefCodeAvailable(ref_code, id);
    pushSet("ref_code = ?", String(ref_code ?? "").trim() || null);
  }
  if (lease_address !== undefined) pushSet("lease_address = ?", lease_address);
  if (account_officer_id !== undefined) pushSet("account_officer_id = ?", toInt(account_officer_id));
  if (sec_registration_date !== undefined) pushSet("sec_registration_date = ?", sec_registration_date);
  if (registration_type !== undefined) pushSet("registration_type = ?", normalizeRegistrationType(registration_type));
  if (date_signed !== undefined) pushSet("date_signed = ?", date_signed);
  if (grace_period !== undefined) pushSet("grace_period = ?", grace_period);
  if (is_sublease !== undefined) pushSet("is_sublease = ?", is_sublease === null ? null : is_sublease ? 1 : 0);
  if (sub_pgro !== undefined) pushSet("sub_pgro = ?", sub_pgro);
  if (sub_pgrr !== undefined) pushSet("sub_pgrr = ?", sub_pgrr);
  if (land_use !== undefined) pushSet("land_use = ?", land_use);
  if (extension_date !== undefined) pushSet("extension_date = ?", extension_date);
  if (extension_remarks !== undefined) pushSet("extension_remarks = ?", extension_remarks);
  if (authorized_capital !== undefined) pushSet("authorized_capital = ?", authorized_capital);
  if (authorized_capital_currency !== undefined) pushSet("authorized_capital_currency = ?", authorized_capital_currency);
  if (subscribed_capital !== undefined) pushSet("subscribed_capital = ?", subscribed_capital);
  if (subscribed_capital_currency !== undefined) pushSet("subscribed_capital_currency = ?", subscribed_capital_currency);
  if (paid_up_capital !== undefined) pushSet("paid_up_capital = ?", paid_up_capital);
  if (paid_up_capital_currency !== undefined) pushSet("paid_up_capital_currency = ?", paid_up_capital_currency);
  if (business_activities !== undefined) pushSet("business_activities = ?", business_activities);
  if (nationality !== undefined) pushSet("nationality = ?", normalizeNationality(nationality));
  if (land_use_id !== undefined) pushSet("land_use_id = ?", toInt(land_use_id));
  if (is_active !== undefined) pushSet("is_active = ?", is_active ? 1 : 0);

  const updatedBy = toInt(updated_by);
  if (updatedBy !== null) pushSet("updated_by = ?", updatedBy);

  await runInTransaction(async (tx) => {
    if (sets.length) {
      const query = `
        UPDATE dbo.proponents
        SET ${sets.join(", ")}, updated_at = GETDATE()
        WHERE id = @param${params.length}
      `;
      await tx.query(query, [...params, id]);
    }
    await ProponentLease().syncCurrentFromProponent(tx, id, updatedBy);
    await replaceProponentProperties(tx, id, properties, updatedBy);
    await Stockholder().syncForProponent(tx, id, stockholders, updatedBy);
    await ContactPerson().syncForProponent(tx, id, contact_persons, updatedBy);
    await Signatory().syncForProponent(tx, id, signatories, updatedBy);
    await SecRegistration().upsertForProponent(tx, id, sec_registration, updatedBy);
    await FinancialTerms().upsertForProponent(
      tx,
      id,
      {
        advance_lease_payment_months,
        advance_lease_payment_amount,
        advance_lease_payment_currency,
        security_deposit_months,
        security_deposit_amount,
        security_deposit_currency,
        performance_security_months,
        performance_security_amount,
        performance_security_currency,
      },
      updatedBy
    );
    await Investment().upsertForProponent(
      tx,
      id,
      {
        investment_commitment,
        investment_actual,
        employee_commitment,
        employee_actual,
      },
      updatedBy
    );
  });

  return await getProponentById(id);
}

async function deactivateProponent(id, updated_by) {
  await ensureSchema();
  const updatedBy = toInt(updated_by);
  await updateData(
    `
    UPDATE dbo.proponents
    SET is_active = 0,
        updated_at = GETDATE(),
        updated_by = @param1
    WHERE id = @param0
    `,
    [id, updatedBy]
  );
  return await getProponentById(id);
}

async function reactivateProponent(id, updated_by) {
  await ensureSchema();
  const updatedBy = toInt(updated_by);
  await updateData(
    `
    UPDATE dbo.proponents
    SET is_active = 1,
        updated_at = GETDATE(),
        updated_by = @param1
    WHERE id = @param0
    `,
    [id, updatedBy]
  );
  return await getProponentById(id);
}

/**
 * Flips is_active for the proponent row linked to a user. Used when an admin
 * approves/rejects a self-service registration (the proponent row is created
 * inactive alongside the PENDING user).
 */
async function setActiveByUserId(userId, active, updated_by) {
  await ensureSchema();
  const uid = toInt(userId);
  if (!uid) return null;
  await updateData(
    `
    UPDATE dbo.proponents
    SET is_active = @param1,
        updated_at = GETDATE(),
        updated_by = @param2
    WHERE user_id = @param0
    `,
    [uid, active ? 1 : 0, toInt(updated_by)]
  );
  return true;
}

async function getProponentByUserId(userId) {
  await ensureSchema();
  const rows = await selectData(
    `
    SELECT TOP (1)
      p.id,
      p.user_id,
      p.business_name,
      p.registration_no,
      p.tin,
      p.address,
      p.lease_address,
      p.location,
      p.land_use_id,
      p.proposed_lease_term_years,
      p.proposed_lease_term_unit,
      p.contact_no,
      p.created_by,
      p.updated_by,
      p.created_at,
      p.updated_at,
      p.is_active
    FROM dbo.proponents p
    WHERE p.user_id = @param0 AND p.is_active = 1
    `,
    [userId]
  );

  const p = rows?.[0] || null;
  if (!p) return null;
  return {
    id: p.id,
    user_id: p.user_id ?? null,
    business_name: p.business_name,
    registration_no: p.registration_no ?? null,
    tin: p.tin ? decryptValue(p.tin) : null,
    address: p.address ?? null,
    lease_address: p.lease_address ?? null,
    location: p.location ?? null,
    land_use_id: p.land_use_id ?? null,
    proposed_lease_term_years: p.proposed_lease_term_years != null ? Number(p.proposed_lease_term_years) : null,
    proposed_lease_term_unit: leaseTermUnit(p.proposed_lease_term_unit),
    contact_no: p.contact_no ?? null,
    created_by: p.created_by ?? null,
    updated_by: p.updated_by ?? null,
    created_at: p.created_at ?? null,
    updated_at: p.updated_at ?? null,
    is_active: p.is_active,
  };
}

async function proponentExists(id) {
  const rows = await selectData(`SELECT TOP (1) id FROM dbo.proponents WHERE id = @param0`, [id]);
  return Boolean(rows?.[0]);
}

/* ------------------------------------------------------------------------------------
 * Section saves. The locator form's Stockholders / Contact Person (+ Signatory) / Property
 * schedule sections each have their own Save, because this data is filled in over time,
 * not in one sitting. Each one writes only its own table(s) (all keyed by proponent_id)
 * and returns the saved rows — with their ids — so the form can keep editing them in
 * place. They never touch the locator's own fields.
 * Each returns null when the locator doesn't exist.
 * ---------------------------------------------------------------------------------- */

async function saveStockholders(id, stockholders, actorId) {
  await ensureSchema();
  await ensureChildTables();
  if (!(await proponentExists(id))) return null;
  await runInTransaction((tx) => Stockholder().syncForProponent(tx, id, stockholders, actorId));
  return { stockholders: await Stockholder().listForProponent(id) };
}

async function saveContacts(id, { contact_persons, signatories }, actorId) {
  await ensureSchema();
  await ensureChildTables();
  if (!(await proponentExists(id))) return null;
  await runInTransaction(async (tx) => {
    await ContactPerson().syncForProponent(tx, id, contact_persons, actorId);
    await Signatory().syncForProponent(tx, id, signatories, actorId);
  });
  const [contacts, signers] = await Promise.all([ContactPerson().listForProponent(id), Signatory().listForProponent(id)]);
  return { contact_persons: contacts, signatories: signers };
}

async function saveProperties(id, properties, actorId = null) {
  await ensureSchema();
  await ensureChildTables(); // the lease tables — the schedule is the current lease's
  if (!(await proponentExists(id))) return null;
  await runInTransaction((tx) => replaceProponentProperties(tx, id, properties, actorId));
  return { properties: await getProponentProperties(id) };
}

async function saveInvestment(id, fields, actorId) {
  await ensureSchema();
  await ensureChildTables();
  if (!(await proponentExists(id))) return null;
  await runInTransaction((tx) => Investment().upsertForProponent(tx, id, fields, actorId));
  return Investment().getForProponent(id);
}

// The SEC Registration Information card's own Save: the SEC fields kept on
// dbo.proponents plus the ones in dbo.proponent_sec_registration, in one go.
const SEC_PROPONENT_FIELDS = [
  "registration_type",
  "registration_no",
  "tin",
  "address",
  "ref_code",
  "sec_registration_date",
  "authorized_capital",
  "authorized_capital_currency",
  "subscribed_capital",
  "subscribed_capital_currency",
  "paid_up_capital",
  "paid_up_capital_currency",
];

/** 'SEC' | 'DTI' | null (anything else). */
function normalizeRegistrationType(value) {
  const v = String(value ?? "").trim().toUpperCase();
  return v === "SEC" || v === "DTI" ? v : null;
}

async function saveSecRegistration(id, body, actorId) {
  await ensureSchema();
  await ensureChildTables();
  if (!(await proponentExists(id))) return null;
  const patch = {};
  for (const key of SEC_PROPONENT_FIELDS) if (body[key] !== undefined) patch[key] = body[key];
  const row = await updateProponent(id, { ...patch, sec_registration: SecRegistration().pickFields(body), updated_by: actorId });
  if (!row) return null;
  const data = {};
  for (const key of [...SEC_PROPONENT_FIELDS, ...Object.keys(SecRegistration().FIELDS)]) data[key] = row[key] ?? null;
  return data;
}

/** Ids of the locators assigned to one Account Officer. */
async function listProponentIdsForAccountOfficer(userId) {
  await ensureSchema();
  const rows = await selectData(`SELECT id FROM dbo.proponents WHERE account_officer_id = @param0`, [toInt(userId)]);
  return rows.map((r) => r.id);
}

module.exports = {
  formatLeaseTerm,
  // For scripts that create locators inside their own transaction.
  generateLocatorRefNo,
  replaceProponentProperties,
  listSublessorOptions,
  getSubleaseLinks,
  listProponentIdsForAccountOfficer,
  ensureSchema,
  saveStockholders,
  saveContacts,
  saveProperties,
  saveInvestment,
  saveSecRegistration,
  listLeases: (id) => ProponentLease().listForProponent(id),
  assertRefCodeAvailable,
  isFieldAvailable,
  assertSublessor,
  setSublessor,
  countActiveSublessees,
  listProponents,
  listProponentsForLocatorList,
  setManualClassification,
  setManualLeaseTerm,
  linkUser,
  getProponentById,
  getProponentByUserId,
  createProponent,
  updateProponent,
  deactivateProponent,
  reactivateProponent,
  setActiveByUserId,
};


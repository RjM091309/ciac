const { selectData, insertData, updateData, updateSchema } = require("../config/database");

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}


// Starter Type of Contract list for a brand-new database only. Once the
// table has any row, the list belongs to File Maintenance: admins rename
// these freely, and requirements, locators and applications all point at
// those ids. Names match the live database's list. Re-inserting a default whose
// name no longer matches would create a duplicate type with a new id that
// matches no requirement — the exact "0 requirements" discrepancy.
// Kept in sync with server/sql/002_type_of_contract.sql.
const DEFAULT_NAMES = [
  "LEASE AGREEMENT",
  "SHORT-TERM LEASE AGREEMENT",
  "APPROVAL OF SUBLEASE AGREEMENT",
  "CONFIRMATION OF SUBLEASE AGREEMENT",
  "AMENDMENT TO THE LEASE AGREEMENT",
  "MEMORANDUM OF AGREEMENT (MOA)",
  "MEMORANDUM OF UNDERSTANDING (MOU)",
];

// CIAC's Type of Contract list (Nov 2026): the old names are renamed in place
// (same id, so locators, applications and requirements keep pointing at them)
// and the two new types are added — once, in the run that renames
// "SUBLEASE AGREEMENT". Never touches a name an admin set afterwards.
const RENAMES = [
  ["DIRECT LEASE", "LEASE AGREEMENT"],
  ["SHORT TERM LEASE", "SHORT-TERM LEASE AGREEMENT"],
  ["SUBLEASE AGREEMENT", "APPROVAL OF SUBLEASE AGREEMENT"],
];
const ADDED_WITH_RENAME = ["CONFIRMATION OF SUBLEASE AGREEMENT", "AMENDMENT TO THE LEASE AGREEMENT"];

async function applyRenames() {
  try {
    let subleaseRenamed = false;
    for (const [from, to] of RENAMES) {
      const r = await updateData(
        `UPDATE dbo.type_of_contract SET name = @param1, updated_at = GETDATE()
         WHERE name = @param0 AND NOT EXISTS (SELECT 1 FROM dbo.type_of_contract WHERE name = @param1)`,
        [from, to]
      );
      const n = Array.isArray(r?.rowsAffected) ? r.rowsAffected[0] : r?.rowsAffected ?? r ?? 0;
      if (n > 0) console.log(`Type of Contract renamed: ${from} -> ${to}`);
      if (from === "SUBLEASE AGREEMENT" && n > 0) subleaseRenamed = true;
    }
    if (subleaseRenamed) {
      for (const name of ADDED_WITH_RENAME) {
        await updateData(
          `IF NOT EXISTS (SELECT 1 FROM dbo.type_of_contract WHERE name = @param0)
             INSERT INTO dbo.type_of_contract (name) VALUES (@param0)`,
          [name]
        );
        console.log(`Type of Contract added: ${name}`);
      }
    }
  } catch (error) {
    console.error("Type of Contract rename failed:", error.message);
  }
}

let defaultsSeeded = false;

/** Seeds DEFAULT_NAMES only when dbo.type_of_contract is empty. Never
 * inserts next to, renames or deletes an existing row. */
async function seedDefaults() {
  if (defaultsSeeded) return;
  defaultsSeeded = true;
  try {
    const values = DEFAULT_NAMES.map((_, i) => `(@param${i})`).join(", ");
    await updateData(
      `
      IF NOT EXISTS (SELECT 1 FROM dbo.type_of_contract)
        INSERT INTO dbo.type_of_contract (name)
        SELECT UPPER(v.name) FROM (VALUES ${values}) AS v(name)
      `,
      DEFAULT_NAMES
    );
  } catch (error) {
    defaultsSeeded = false;
    console.error("Default type of contract seed failed:", error);
  }
}


/** "Direct  Lease " -> "DIRECT LEASE": one space between words, none at the
 * ends, uppercase (as the defaults are seeded). */
function normalizeName(name) {
  if (name === undefined || name === null) return name;
  return String(name).replace(/\s+/g, " ").trim().toUpperCase();
}

/** Fixes names saved with extra spaces (e.g. "DIRECT  LEASE" typed in File
 * Maintenance): collapses repeated spaces and trims the ends. Same row and id,
 * so requirements/locators/applications pointing at it are unaffected. A row
 * whose fixed name already belongs to another row is left as is (the name is
 * unique). Runs once per backend start. */
async function fixSpacedNames() {
  try {
    await updateData(`
      DECLARE @changed INT = 1;
      WHILE @changed > 0
      BEGIN
        UPDATE t
        SET t.name = LTRIM(RTRIM(REPLACE(t.name, '  ', ' '))), t.updated_at = GETDATE()
        FROM dbo.type_of_contract t
        WHERE (CHARINDEX('  ', t.name) > 0 OR t.name LIKE ' %')
          AND NOT EXISTS (
            SELECT 1 FROM dbo.type_of_contract o
            WHERE o.id <> t.id AND o.name = LTRIM(RTRIM(REPLACE(t.name, '  ', ' ')))
          );
        SET @changed = @@ROWCOUNT;
      END
    `);
  } catch (error) {
    console.error("Type of contract name cleanup failed:", error);
  }
}

let ensurePromise = null;

/** Creates the table and seeds the defaults. Memoised per process: every model call awaits
 * this, and re-checking the schema on each request is wasted work. A failure clears the
 * memo so the next call retries. */
function ensureSchema() {
  if (!ensurePromise) {
    ensurePromise = createSchema().catch((error) => {
      ensurePromise = null;
      throw error;
    });
  }
  return ensurePromise;
}

async function createSchema() {
  await updateSchema(`
    IF OBJECT_ID('dbo.type_of_contract', 'U') IS NULL
    BEGIN
      CREATE TABLE dbo.type_of_contract (
        id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        name NVARCHAR(255) NOT NULL,
        created_by INT NULL,
        created_at DATETIME2(3) NOT NULL CONSTRAINT DF_type_of_contract_created_at DEFAULT (SYSUTCDATETIME()),
        updated_by INT NULL,
        updated_at DATETIME2(3) NULL,
        is_active BIT NOT NULL CONSTRAINT DF_type_of_contract_is_active DEFAULT (1)
      );

      CREATE UNIQUE INDEX UX_type_of_contract_name ON dbo.type_of_contract(name);
    END
  `);
  await seedDefaults();
  await fixSpacedNames();
  await applyRenames();
}

function mapRow(row) {
  return {
    id: row.id,
    name: row.name,
    created_by: row.created_by ?? null,
    updated_by: row.updated_by ?? null,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
    is_active: row.is_active,
  };
}

const COLUMNS = "x.id, x.name, x.created_by, x.updated_by, x.created_at, x.updated_at, x.is_active";

async function listTypeOfContracts() {
  await ensureSchema();
  const rows = await selectData(`SELECT ${COLUMNS} FROM dbo.type_of_contract x ORDER BY x.name ASC`);
  return rows.map(mapRow);
}

async function getTypeOfContractById(id) {
  await ensureSchema();
  const rows = await selectData(`SELECT TOP (1) ${COLUMNS} FROM dbo.type_of_contract x WHERE x.id = @param0`, [id]);
  const row = rows?.[0];
  return row ? mapRow(row) : null;
}

async function createTypeOfContract({ name, created_by, is_active = 1 }) {
  await ensureSchema();
  const result = await insertData(
    `
    INSERT INTO dbo.type_of_contract (name, created_by, updated_by, created_at, updated_at, is_active)
    OUTPUT INSERTED.id
    VALUES (@param0, @param1, NULL, GETDATE(), NULL, @param2)
    `,
    [normalizeName(name), toInt(created_by), is_active ? 1 : 0]
  );
  return getTypeOfContractById(result?.recordset?.[0]?.id);
}

async function updateTypeOfContract(id, { name, is_active, updated_by }) {
  await ensureSchema();
  const sets = [];
  const params = [];
  const pushSet = (sqlFrag, value) => {
    sets.push(sqlFrag.replace("?", `@param${params.length}`));
    params.push(value);
  };
  if (name !== undefined) pushSet("name = ?", normalizeName(name));
  if (is_active !== undefined) pushSet("is_active = ?", is_active ? 1 : 0);
  const updatedBy = toInt(updated_by);
  if (updatedBy !== null) pushSet("updated_by = ?", updatedBy);
  if (sets.length) {
    const query = `
      UPDATE dbo.type_of_contract
      SET ${sets.join(", ")}, updated_at = GETDATE()
      WHERE id = @param${params.length}
    `;
    params.push(id);
    await updateData(query, params);
  }
  return getTypeOfContractById(id);
}

async function setTypeOfContractActive(id, active, updated_by) {
  await ensureSchema();
  await updateData(
    `
    UPDATE dbo.type_of_contract
    SET is_active = @param1, updated_by = @param2, updated_at = GETDATE()
    WHERE id = @param0
    `,
    [id, active ? 1 : 0, toInt(updated_by)]
  );
  return getTypeOfContractById(id);
}

const deactivateTypeOfContract = (id, updated_by) => setTypeOfContractActive(id, false, updated_by);
const reactivateTypeOfContract = (id, updated_by) => setTypeOfContractActive(id, true, updated_by);

module.exports = {
  ensureSchema,
  listTypeOfContracts,
  getTypeOfContractById,
  createTypeOfContract,
  updateTypeOfContract,
  deactivateTypeOfContract,
  reactivateTypeOfContract,
};

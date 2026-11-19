const { selectData, insertData, updateData, updateSchema } = require("../config/database");
const ComplianceRequirement = require("./ComplianceRequirement");

// System-generated only — Contract.js auto-creates/syncs a permit row with
// this exact type whenever a contract is issued (see keepContractPermitInSync
// there); it is not one of the configurable Compliance Requirements.
const RESERVED_PERMIT_TYPE = "CONTRACT";
// About 6 months: a permit/contract shows as EXPIRING (and on Renewal
// Tracking) once it's this close to its expiry.
// Set in Portal Settings → Renewals ("Expiring window", in months; default 6).
function expiringWindowDays() {
  const months = require("../lib/siteSettings").getters.renewals().expiringWindowMonths || 6;
  return Math.round(months * 30.44);
}

function toInt(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Permit types are the active "Applicable Permits and Clearances"
 * requirements in File Maintenance -> Compliance Requirements. */
async function listPermitTypes() {
  const rows = await ComplianceRequirement.listRequirements({ activeOnly: true });
  return rows.filter((r) => r.category === "PERMITS").map((r) => ({ code: r.code, name: r.name }));
}

async function isValidPermitType(v) {
  const raw = String(v ?? "").trim().toUpperCase();
  if (raw === RESERVED_PERMIT_TYPE) return true;
  const types = await listPermitTypes();
  return types.some((t) => t.code === raw);
}

async function normalizeType(v) {
  const raw = String(v ?? "").trim().toUpperCase();
  if (!(await isValidPermitType(raw))) {
    throw new Error(`Invalid permit type: "${v}". Choose one of the active permit requirements.`);
  }
  return raw;
}

/** Effective status: explicit REVOKED / RENEWED (superseded by an approved
 * renewal) wins, otherwise derived from expiry_date. */
function effectiveStatus(row) {
  if (String(row.status || "").toUpperCase() === "REVOKED") return "REVOKED";
  if (String(row.status || "").toUpperCase() === "RENEWED") return "RENEWED";
  // An extended lease (CONTRACT permit) runs to its Extension Date.
  const end = row.extended_to || row.expiry_date;
  if (!end) return "VALID";
  const expiry = new Date(end);
  if (Number.isNaN(expiry.getTime())) return "VALID";
  const now = new Date();
  const days = (expiry.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
  if (days < 0) return "EXPIRED";
  if (days <= expiringWindowDays()) return "EXPIRING";
  return "VALID";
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
  await updateSchema(`
    IF OBJECT_ID('dbo.permits', 'U') IS NULL
    BEGIN
      CREATE TABLE dbo.permits (
        id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        proponent_id INT NOT NULL,
        application_id INT NULL,
        permit_type NVARCHAR(50) NOT NULL,
        permit_no NVARCHAR(100) NOT NULL,
        issuing_authority NVARCHAR(200) NULL,
        issue_date DATE NULL,
        expiry_date DATE NULL,
        status NVARCHAR(20) NOT NULL CONSTRAINT DF_permits_status DEFAULT ('VALID'),
        document_id INT NULL,
        remarks NVARCHAR(500) NULL,
        is_active BIT NOT NULL CONSTRAINT DF_permits_is_active DEFAULT (1),
        created_by INT NULL,
        updated_by INT NULL,
        created_at DATETIME2(3) NOT NULL CONSTRAINT DF_permits_created_at DEFAULT (SYSUTCDATETIME()),
        updated_at DATETIME2(3) NULL,
        CONSTRAINT FK_permits_proponent FOREIGN KEY (proponent_id) REFERENCES dbo.proponents(id)
      );
      CREATE INDEX IX_permits_proponent_id ON dbo.permits(proponent_id);
      CREATE INDEX IX_permits_application_id ON dbo.permits(application_id);
      CREATE INDEX IX_permits_expiry_date ON dbo.permits(expiry_date);
    END;

    -- Outside the IF so a freshly created table gets it too.
    IF COL_LENGTH('dbo.permits', 'certificate_path') IS NULL
      ALTER TABLE dbo.permits ADD certificate_path NVARCHAR(1000) NULL;

    -- Permit types moved from dbo.compliance_types to Compliance
    -- Requirements; carry the old codes over to their equivalents.
    UPDATE dbo.permits
    SET permit_type = CASE permit_type
      WHEN 'ENV-CLR' THEN 'ECC'
      WHEN 'FIRE-SF' THEN 'FSIC'
      WHEN 'LGU-PRM' THEN 'MAYORS_PERMIT'
    END
    WHERE permit_type IN ('ENV-CLR', 'FIRE-SF', 'LGU-PRM');
  `);
}

const SELECT_COLS = `
  p.id, p.proponent_id, p.application_id, p.permit_type, p.permit_no,
  p.issuing_authority, p.issue_date, p.expiry_date, p.status, p.document_id,
  p.remarks, p.is_active, p.created_by, p.updated_by, p.created_at, p.updated_at,
  p.certificate_path,
  -- A CONTRACT permit's lease extended past its expiry (Registered Locator →
  -- Extension Date, mirrored on dbo.proponents): it runs to that date.
  (
    SELECT CASE WHEN p.permit_type = 'CONTRACT' AND xp.extension_date > p.expiry_date THEN xp.extension_date END
    FROM dbo.proponents xp WHERE xp.id = p.proponent_id
  ) AS extended_to,
  -- Renewal Tracking: the locator's renewal still being decided, if any. A
  -- renewal belongs to the locator (one open at a time), whichever permit it
  -- was filed from; decided ones (approved/rejected/disapproved) don't count.
  (
    SELECT TOP (1) a.id FROM dbo.applications a
    WHERE a.proponent_id = p.proponent_id AND a.is_renewal = 1
      AND a.status NOT IN ('APPROVED', 'REJECTED', 'DISAPPROVED')
    ORDER BY a.id DESC
  ) AS active_renewal_application_id,
  (
    SELECT TOP (1) a.application_no FROM dbo.applications a
    WHERE a.proponent_id = p.proponent_id AND a.is_renewal = 1
      AND a.status NOT IN ('APPROVED', 'REJECTED', 'DISAPPROVED')
    ORDER BY a.id DESC
  ) AS active_renewal_application_no,
  -- The application type that originally produced this permit, if on record
  -- — lets a renewal filing pre-lock the right type instead of the officer
  -- having to know/guess it.
  (SELECT oa.application_type FROM dbo.applications oa WHERE oa.id = p.application_id) AS original_application_type
`;

function mapRow(r, extra = {}) {
  if (!r) return null;
  return {
    id: r.id,
    proponent_id: r.proponent_id,
    application_id: r.application_id ?? null,
    permit_type: r.permit_type,
    permit_no: r.permit_no,
    issuing_authority: r.issuing_authority ?? null,
    issue_date: r.issue_date ?? null,
    expiry_date: r.expiry_date ?? null,
    // The Extension Date when the lease was extended past expiry_date, else null;
    // effective_expiry = the date the lease actually ends.
    extended_to: r.extended_to ?? null,
    effective_expiry: r.extended_to ?? r.expiry_date ?? null,
    status: r.status,
    effective_status: effectiveStatus(r),
    document_id: r.document_id ?? null,
    remarks: r.remarks ?? null,
    is_active: r.is_active,
    created_by: r.created_by ?? null,
    updated_by: r.updated_by ?? null,
    created_at: r.created_at ?? null,
    updated_at: r.updated_at ?? null,
    // Auto-generated certificate PDF (see server/lib/permitCertificate.js) —
    // only a presence flag here, never the raw storage path; the actual
    // file is served through GET /api/permits/:id/certificate.
    has_certificate: Boolean(r.certificate_path),
    // The linked application's contract (if any) — a separate PDF from the
    // permit certificate, surfaced so staff can jump to it from the same row
    // instead of hunting through the Approval Queue.
    has_contract_certificate: Boolean(r.contract_certificate_path),
    active_renewal_application_id: r.active_renewal_application_id ?? null,
    active_renewal_application_no: r.active_renewal_application_no ?? null,
    original_application_type: r.original_application_type ?? null,
    ...extra,
  };
}

async function listAll() {
  await ensureSchema();
  const rows = await selectData(
    `SELECT ${SELECT_COLS}, pr.business_name AS proponent_name,
       c.certificate_path AS contract_certificate_path
     FROM dbo.permits p
     LEFT JOIN dbo.proponents pr ON pr.id = p.proponent_id
     LEFT JOIN dbo.contracts c ON c.application_id = p.application_id
     -- A contract permit appears once its application is approved (one saved
     -- before Approve, or on a disapproved application, never does).
     -- Deleted (deactivated) permits never show.
     WHERE p.is_active = 1
       AND (p.application_id IS NULL
        OR EXISTS (SELECT 1 FROM dbo.applications pa WHERE pa.id = p.application_id AND pa.status = 'APPROVED'))
     ORDER BY p.id DESC`
  );
  return rows.map((r) => mapRow(r, { proponent_name: r.proponent_name ?? null }));
}

async function listByProponent(proponentId) {
  await ensureSchema();
  const rows = await selectData(
    `SELECT ${SELECT_COLS} FROM dbo.permits p
     WHERE p.proponent_id = @param0 AND p.is_active = 1
     ORDER BY p.expiry_date ASC, p.id DESC`,
    [toInt(proponentId)]
  );
  return rows.map((r) => mapRow(r));
}

async function listByApplication(applicationId) {
  await ensureSchema();
  const rows = await selectData(
    `SELECT ${SELECT_COLS} FROM dbo.permits p
     WHERE p.application_id = @param0 AND p.is_active = 1
     ORDER BY p.expiry_date ASC, p.id DESC`,
    [toInt(applicationId)]
  );
  return rows.map((r) => mapRow(r));
}

async function getById(id) {
  await ensureSchema();
  const rows = await selectData(`SELECT ${SELECT_COLS} FROM dbo.permits p WHERE p.id = @param0`, [toInt(id)]);
  return mapRow(rows?.[0]);
}

async function create(data) {
  await ensureSchema();
  const permitType = await normalizeType(data.permit_type);
  const result = await insertData(
    `
    INSERT INTO dbo.permits
      (proponent_id, application_id, permit_type, permit_no, issuing_authority, issue_date, expiry_date, status, document_id, remarks, is_active, created_by, created_at)
    OUTPUT INSERTED.id
    VALUES
      (@param0, @param1, @param2, @param3, @param4, @param5, @param6, @param7, @param8, @param9, 1, @param10, SYSUTCDATETIME())
    `,
    [
      toInt(data.proponent_id),
      toInt(data.application_id),
      permitType,
      String(data.permit_no || "").trim(),
      data.issuing_authority ? String(data.issuing_authority).trim() : null,
      data.issue_date || null,
      data.expiry_date || null,
      String(data.status || "VALID").trim().toUpperCase(),
      toInt(data.document_id),
      data.remarks ? String(data.remarks).slice(0, 500) : null,
      toInt(data.created_by),
    ]
  );
  return getById(result?.recordset?.[0]?.id);
}

async function update(id, data) {
  await ensureSchema();
  const sets = [];
  const params = [];
  const push = (frag, val) => {
    sets.push(frag.replace("?", `@param${params.length}`));
    params.push(val);
  };
  if (data.application_id !== undefined) push("application_id = ?", toInt(data.application_id));
  if (data.permit_type !== undefined) push("permit_type = ?", await normalizeType(data.permit_type));
  if (data.permit_no !== undefined) push("permit_no = ?", String(data.permit_no || "").trim());
  if (data.issuing_authority !== undefined) push("issuing_authority = ?", data.issuing_authority ? String(data.issuing_authority).trim() : null);
  if (data.issue_date !== undefined) push("issue_date = ?", data.issue_date || null);
  if (data.expiry_date !== undefined) push("expiry_date = ?", data.expiry_date || null);
  if (data.status !== undefined) push("status = ?", String(data.status || "VALID").trim().toUpperCase());
  if (data.document_id !== undefined) push("document_id = ?", toInt(data.document_id));
  if (data.remarks !== undefined) push("remarks = ?", data.remarks ? String(data.remarks).slice(0, 500) : null);
  if (data.is_active !== undefined) push("is_active = ?", data.is_active ? 1 : 0);
  if (data.updated_by !== undefined) push("updated_by = ?", toInt(data.updated_by));

  if (sets.length) {
    params.push(toInt(id));
    await updateData(
      `UPDATE dbo.permits SET ${sets.join(", ")}, updated_at = SYSUTCDATETIME() WHERE id = @param${params.length - 1}`,
      params
    );
  }
  return getById(id);
}

async function deactivate(id, updatedBy) {
  await ensureSchema();
  await updateData(
    `UPDATE dbo.permits SET is_active = 0, updated_by = @param1, updated_at = SYSUTCDATETIME() WHERE id = @param0`,
    [toInt(id), toInt(updatedBy)]
  );
  return getById(id);
}

async function setCertificatePath(id, certificatePath) {
  await ensureSchema();
  await updateData(`UPDATE dbo.permits SET certificate_path = @param1 WHERE id = @param0`, [
    toInt(id),
    certificatePath || null,
  ]);
}

async function getCertificatePath(id) {
  await ensureSchema();
  const rows = await selectData(`SELECT certificate_path FROM dbo.permits WHERE id = @param0`, [toInt(id)]);
  return rows?.[0]?.certificate_path || null;
}

module.exports = {
  listPermitTypes,
  ensureSchema,
  effectiveStatus,
  expiringWindowDays,
  listAll,
  listByProponent,
  listByApplication,
  getById,
  create,
  update,
  deactivate,
  setCertificatePath,
  getCertificatePath,
};

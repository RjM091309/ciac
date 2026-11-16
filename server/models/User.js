const { selectData, insertData, updateData, updateSchema } = require("../config/database");
const bcrypt = require("bcryptjs");
const Department = require("./Department");

let hasPhoneColumnCache = null;
let hasTotpColumnsCache = null;
let hasStatusColumnCache = null;

const USER_STATUSES = ["PENDING", "ACTIVE", "REJECTED", "LOCKED", "SUSPENDED", "DEACTIVATED"];

function normalizeStatus(value) {
  const raw = String(value ?? "").trim().toUpperCase();
  return USER_STATUSES.includes(raw) ? raw : "ACTIVE";
}

/** Staff name parts and the formal "Jane I. Pineda" (lib/staffName.js);
 * full_name is the "AO - Jane_IP" label for staff. */
function nameParts(row) {
  const { formalName } = require("../lib/staffName");
  return {
    first_name: row.first_name ?? null,
    middle_name: row.middle_name ?? null,
    last_name: row.last_name ?? null,
    formal_name: row.first_name ? formalName({ first: row.first_name, middle: row.middle_name, last: row.last_name }) : row.full_name ?? null,
  };
}

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 1 = Assessment Manager (Level 1); everything else is Level 2 (Officer). */
function normalizeAssessmentLevel(value) {
  return Number(value) === 1 ? 1 : 2;
}

async function hashPasswordIfNeeded(password) {
  const value = String(password ?? "");
  if (!value) return value;
  if (value.startsWith("$2")) return value;
  return bcrypt.hash(value, 10);
}

async function hasPhoneColumn() {
  if (hasPhoneColumnCache !== null) return hasPhoneColumnCache;
  const rows = await selectData(
    `
    SELECT CAST(CASE WHEN COL_LENGTH('dbo.users', 'phone') IS NULL THEN 0 ELSE 1 END AS INT) AS has_phone
    `
  );
  hasPhoneColumnCache = Number(rows?.[0]?.has_phone) === 1;
  return hasPhoneColumnCache;
}

async function hasTotpColumns() {
  if (hasTotpColumnsCache !== null) return hasTotpColumnsCache;
  const rows = await selectData(
    `
    SELECT CAST(CASE
      WHEN COL_LENGTH('dbo.users', 'totp_secret') IS NULL THEN 0
      WHEN COL_LENGTH('dbo.users', 'totp_enabled') IS NULL THEN 0
      ELSE 1 END AS INT) AS has_totp
    `
  );
  hasTotpColumnsCache = Number(rows?.[0]?.has_totp) === 1;
  return hasTotpColumnsCache;
}

async function hasStatusColumn() {
  if (hasStatusColumnCache !== null) return hasStatusColumnCache;
  const rows = await selectData(
    `SELECT CAST(CASE WHEN COL_LENGTH('dbo.users', 'status') IS NULL THEN 0 ELSE 1 END AS INT) AS has_status`
  );
  hasStatusColumnCache = Number(rows?.[0]?.has_status) === 1;
  return hasStatusColumnCache;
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
  // users
  await updateSchema(`
    IF OBJECT_ID('dbo.users', 'U') IS NULL
    BEGIN
      CREATE TABLE dbo.users (
        id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        username NVARCHAR(100) NOT NULL,
        email NVARCHAR(255) NULL,
        phone NVARCHAR(32) NULL,
        password_hash NVARCHAR(255) NOT NULL,
        full_name NVARCHAR(255) NULL,
        is_active BIT NOT NULL CONSTRAINT DF_users_is_active DEFAULT (1),
        created_at DATETIME2(3) NOT NULL CONSTRAINT DF_users_created_at DEFAULT (SYSUTCDATETIME()),
        updated_at DATETIME2(3) NULL
      );

      CREATE UNIQUE INDEX UX_users_username ON dbo.users(username);
      CREATE UNIQUE INDEX UX_users_email ON dbo.users(email) WHERE email IS NOT NULL;
      CREATE UNIQUE INDEX UX_users_phone ON dbo.users(phone) WHERE phone IS NOT NULL;
    END
  `);

  // Must run in a separate batch from CREATE INDEX: SQL Server validates the whole batch
  // before execution, so "CREATE INDEX ... (phone)" fails if phone was added in the same batch.
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'phone') IS NULL
      ALTER TABLE dbo.users ADD phone NVARCHAR(32) NULL;
  `);

  await updateSchema(`
    IF NOT EXISTS (
      SELECT 1
      FROM sys.indexes
      WHERE name = 'UX_users_phone'
        AND object_id = OBJECT_ID('dbo.users')
    )
      CREATE UNIQUE INDEX UX_users_phone ON dbo.users(phone) WHERE phone IS NOT NULL;
  `);
  hasPhoneColumnCache = null;

  // Two-factor (Google Authenticator / TOTP) columns.
  // totp_secret holds the AES-256-GCM encrypted Base32 secret (see server/lib/totp.js).
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'totp_secret') IS NULL
      ALTER TABLE dbo.users ADD totp_secret NVARCHAR(512) NULL;
  `);
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'totp_enabled') IS NULL
      ALTER TABLE dbo.users ADD totp_enabled BIT NOT NULL CONSTRAINT DF_users_totp_enabled DEFAULT (0);
  `);
  hasTotpColumnsCache = null;

  // Account status, richer than is_active:
  //   PENDING     — registered, awaiting CIAC approval (is_active = 0)
  //   ACTIVE      — approved / normal account (is_active = 1)
  //   REJECTED    — registration declined (is_active = 0)
  //   SUSPENDED   — admin-imposed, easily-reversed hold (is_active = 0)
  //   DEACTIVATED — longer-term account closure (is_active = 0)
  // is_active stays the single source of truth for "can log in"; status is the
  // display/audit label layered on top. Existing rows default to ACTIVE.
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'status') IS NULL
      ALTER TABLE dbo.users ADD status NVARCHAR(20) NOT NULL CONSTRAINT DF_users_status DEFAULT ('ACTIVE');
  `);
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'registration_note') IS NULL
      ALTER TABLE dbo.users ADD registration_note NVARCHAR(500) NULL;
  `);
  // One-time backfill for rows that predate the status column — cheap no-op
  // once migrated, since deactivateUser/suspendUser set status explicitly.
  await updateSchema(`
    UPDATE dbo.users SET status = 'DEACTIVATED' WHERE is_active = 0 AND status = 'ACTIVE';
  `);

  // Account lockout after repeated failed logins (TOR: configurable failed
  // login attempts). Threshold/duration are read from env at check time —
  // see server/models/Auth.js.
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'failed_login_attempts') IS NULL
      ALTER TABLE dbo.users ADD failed_login_attempts INT NOT NULL CONSTRAINT DF_users_failed_attempts DEFAULT (0);
  `);
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'locked_until') IS NULL
      ALTER TABLE dbo.users ADD locked_until DATETIME2(3) NULL;
  `);

  // Bumped whenever an already-issued JWT should stop working before its
  // natural 24h expiry — deactivation/suspension, an admin password reset, or
  // an explicit "revoke sessions" action. Embedded in the JWT payload and
  // checked per-request in m_auth.js.
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'token_version') IS NULL
      ALTER TABLE dbo.users ADD token_version INT NOT NULL CONSTRAINT DF_users_token_version DEFAULT (0);
  `);

  // Set by an admin-triggered password reset; checked at login (Auth.js) to
  // force the user onto a new password before a session is issued, instead
  // of leaving them on the emailed temp password indefinitely.
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'must_change_password') IS NULL
      ALTER TABLE dbo.users ADD must_change_password BIT NOT NULL CONSTRAINT DF_users_must_change_password DEFAULT (0);
  `);
  hasStatusColumnCache = null;

  // Self-service "forgot password" (emailed reset link, see Auth.js). Only
  // the SHA-256 hash of the token is stored, same reasoning as a password
  // hash — a DB read alone shouldn't hand out a usable reset link. NULL
  // expiry means no reset in progress; completePasswordReset() clears both
  // once the link is used.
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'password_reset_token_hash') IS NULL
      ALTER TABLE dbo.users ADD password_reset_token_hash NVARCHAR(128) NULL;
  `);
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'password_reset_expires') IS NULL
      ALTER TABLE dbo.users ADD password_reset_expires DATETIME2(3) NULL;
  `);

  // Department (File Maintenance > Account Officers). Only meaningful for the
  // ACCOUNT OFFICER role today; nullable so every other account is unaffected.
  await Department.ensureSchema();
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'department_id') IS NULL
      ALTER TABLE dbo.users ADD department_id INT NULL;
  `);
  // Separate batch: SQL Server validates the whole batch up front, so the FK
  // can't reference a column added earlier in the same batch.
  await updateSchema(`
    IF OBJECT_ID('dbo.FK_users_department', 'F') IS NULL
      ALTER TABLE dbo.users ADD CONSTRAINT FK_users_department FOREIGN KEY (department_id) REFERENCES dbo.department(id);
  `);

  // Assessment & Evaluation level for staff with the Evaluation Queue:
  // 1 = Manager (whole queue, assigns, final recommendation), anything else
  // (NULL/2) = Officer (only what's assigned to them). Per user, not per
  // role, so one ASSESSMENT OFFICER role can hold both levels.
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'assessment_level') IS NULL
      ALTER TABLE dbo.users ADD assessment_level TINYINT NULL;
  `);

  // My Profile: the account's own photo, stored on disk under
  // server/uploads/avatars (see server/lib/avatarStorage.js) — this holds
  // just the file name.
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'avatar_path') IS NULL
      ALTER TABLE dbo.users ADD avatar_path NVARCHAR(255) NULL;
  `);
  // My Profile's "move to a new phone": the new authenticator's secret waits
  // here (encrypted like totp_secret) until the user confirms a code from it,
  // so the authenticator they already have keeps working until then.
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'totp_pending_secret') IS NULL
      ALTER TABLE dbo.users ADD totp_pending_secret NVARCHAR(512) NULL;
  `);
  // Set when the user turns two-factor off in My Profile, so sign-in stops
  // forcing them to enroll again. Cleared whenever an authenticator is
  // (re)enabled or an admin resets it.
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'totp_opt_out') IS NULL
      ALTER TABLE dbo.users ADD totp_opt_out BIT NOT NULL CONSTRAINT DF_users_totp_opt_out DEFAULT (0);
  `);
  // When the password was last set — for Portal Settings' password expiry.
  // Existing accounts start counting from now (WITH VALUES), new ones from creation.
  await updateSchema(`
    IF COL_LENGTH('dbo.users', 'password_changed_at') IS NULL
      ALTER TABLE dbo.users ADD password_changed_at DATETIME2(3) NULL
        CONSTRAINT DF_users_password_changed_at DEFAULT (SYSUTCDATETIME()) WITH VALUES;
  `);

  // user_roles
  await updateSchema(`
    IF OBJECT_ID('dbo.user_roles', 'U') IS NULL
    BEGIN
      CREATE TABLE dbo.user_roles (
        user_id INT NOT NULL,
        role_id INT NOT NULL,
        created_at DATETIME2(3) NOT NULL CONSTRAINT DF_user_roles_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT PK_user_roles PRIMARY KEY (user_id, role_id),
        CONSTRAINT FK_user_roles_user FOREIGN KEY (user_id) REFERENCES dbo.users(id) ON DELETE CASCADE,
        CONSTRAINT FK_user_roles_role FOREIGN KEY (role_id) REFERENCES dbo.roles(id)
      );

      CREATE INDEX IX_user_roles_role_id ON dbo.user_roles(role_id);
    END
  `);
}

async function listUserRolesMap() {
  const rows = await selectData(
    `
    SELECT
      ur.user_id,
      r.id as role_id,
      r.name as role_name,
      r.description as role_description
    FROM user_roles ur
    INNER JOIN roles r ON r.id = ur.role_id
    `
  );

  const map = new Map();
  for (const row of rows) {
    const userId = row.user_id;
    if (!map.has(userId)) map.set(userId, []);
    map.get(userId).push({
      id: row.role_id,
      name: row.role_name,
      description: row.role_description ?? null,
    });
  }
  return map;
}

async function listUsers() {
  await require("../lib/staffName").ensureSchema();
  const includePhone = await hasPhoneColumn();
  const includeTotp = await hasTotpColumns();
  const includeStatus = await hasStatusColumn();
  const users = await selectData(
    `
    SELECT
      u.id,
      u.username,
      u.email,
      ${includePhone ? "u.phone" : "NULL AS phone"},
      ${includeTotp ? "u.totp_enabled" : "CAST(0 AS BIT) AS totp_enabled"},
      ${includeStatus ? "u.status, u.registration_note, u.locked_until" : "'ACTIVE' AS status, NULL AS registration_note, NULL AS locked_until"},
      u.full_name, u.first_name, u.middle_name, u.last_name,
      u.is_active,
      u.assessment_level,
      u.department_id,
      d.name AS department_name,
      u.created_at,
      u.updated_at,
      u.avatar_path,
      u.password_hash
    FROM users u
    LEFT JOIN dbo.department d ON d.id = u.department_id
    ORDER BY u.id DESC
    `
  );

  const rolesMap = await listUserRolesMap();
  const now = Date.now();

  return users.map((u) => ({
    id: u.id,
    username: u.username,
    email: u.email ?? null,
    phone: u.phone ?? null,
    totp_enabled: Number(u.totp_enabled) ? 1 : 0,
    status: normalizeStatus(u.status),
    registration_note: u.registration_note ?? null,
    full_name: u.full_name ?? null,
    ...nameParts(u),
    is_active: u.is_active,
    is_locked: Boolean(u.locked_until && new Date(u.locked_until).getTime() > now),
    locked_until: u.locked_until && new Date(u.locked_until).getTime() > now ? u.locked_until : null,
    assessment_level: normalizeAssessmentLevel(u.assessment_level),
    department_id: u.department_id ?? null,
    department_name: u.department_name ?? null,
    created_at: u.created_at ?? null,
    updated_at: u.updated_at ?? null,
    roles: rolesMap.get(u.id) || [],
    // The stored file name changes per upload — doubles as a cache-buster.
    avatar_version: u.avatar_path || null,
  }));
}

async function getUserById(id) {
  await require("../lib/staffName").ensureSchema();
  const includePhone = await hasPhoneColumn();
  const includeTotp = await hasTotpColumns();
  const includeStatus = await hasStatusColumn();
  const rows = await selectData(
    `
    SELECT TOP (1)
      u.id,
      u.username,
      u.email,
      ${includePhone ? "u.phone" : "NULL AS phone"},
      ${includeTotp ? "u.totp_enabled" : "CAST(0 AS BIT) AS totp_enabled"},
      ${includeStatus ? "u.status, u.registration_note, u.locked_until" : "'ACTIVE' AS status, NULL AS registration_note, NULL AS locked_until"},
      u.full_name, u.first_name, u.middle_name, u.last_name,
      u.is_active,
      u.assessment_level,
      u.department_id,
      d.name AS department_name,
      u.created_at,
      u.updated_at
    FROM users u
    LEFT JOIN dbo.department d ON d.id = u.department_id
    WHERE u.id = @param0
    `,
    [id]
  );
  const user = rows?.[0] || null;
  if (!user) return null;

  const roles = await selectData(
    `
    SELECT r.id, r.name, r.description
    FROM user_roles ur
    INNER JOIN roles r ON r.id = ur.role_id
    WHERE ur.user_id = @param0
    ORDER BY r.name ASC
    `,
    [id]
  );

  return {
    id: user.id,
    username: user.username,
    email: user.email ?? null,
    phone: user.phone ?? null,
    totp_enabled: Number(user.totp_enabled) ? 1 : 0,
    status: normalizeStatus(user.status),
    registration_note: user.registration_note ?? null,
    full_name: user.full_name ?? null,
    ...nameParts(user),
    is_active: user.is_active,
    is_locked: Boolean(user.locked_until && new Date(user.locked_until).getTime() > Date.now()),
    assessment_level: normalizeAssessmentLevel(user.assessment_level),
    department_id: user.department_id ?? null,
    department_name: user.department_name ?? null,
    created_at: user.created_at ?? null,
    updated_at: user.updated_at ?? null,
    roles: roles.map((r) => ({ id: r.id, name: r.name, description: r.description ?? null })),
  };
}

async function createUser({
  username,
  email,
  phone,
  full_name,
  password,
  is_active = 1,
  role_id,
  status = "ACTIVE",
  assessment_level,
  department_id,
}) {
  const active = is_active ? 1 : 0;
  const roleId = toInt(role_id);
  const hashedPassword = await hashPasswordIfNeeded(password);
  const includePhone = await hasPhoneColumn();
  const includeStatus = await hasStatusColumn();
  const statusValue = normalizeStatus(status);

  const cols = ["username", "email"];
  const vals = ["@param0", "@param1"];
  const params = [username, email];
  if (includePhone) {
    cols.push("phone");
    vals.push(`@param${params.length}`);
    params.push(phone);
  }
  cols.push("password_hash", "full_name", "is_active");
  vals.push(`@param${params.length}`, `@param${params.length + 1}`, `@param${params.length + 2}`);
  params.push(hashedPassword, full_name, active);
  if (includeStatus) {
    cols.push("status");
    vals.push(`@param${params.length}`);
    params.push(statusValue);
  }
  cols.push("created_at", "updated_at");
  vals.push("GETDATE()", "NULL");

  const result = await insertData(
    `INSERT INTO users (${cols.join(",")}) OUTPUT INSERTED.id VALUES (${vals.join(",")})`,
    params
  );

  const newId = result?.recordset?.[0]?.id;
  if (newId && roleId) {
    await setUserPrimaryRole(newId, roleId);
  }
  if (newId && assessment_level !== undefined) {
    await setAssessmentLevel(newId, assessment_level);
  }
  if (newId && department_id) {
    await updateData(`UPDATE users SET department_id = @param1 WHERE id = @param0`, [newId, toInt(department_id)]);
  }
  return await getUserById(newId);
}

async function setAssessmentLevel(userId, level) {
  await updateData(`UPDATE users SET assessment_level = @param1 WHERE id = @param0`, [
    toInt(userId),
    normalizeAssessmentLevel(level),
  ]);
}

async function getAssessmentLevel(userId) {
  const rows = await selectData(`SELECT TOP (1) assessment_level FROM users WHERE id = @param0`, [toInt(userId)]);
  return normalizeAssessmentLevel(rows?.[0]?.assessment_level);
}

/** Live availability check for a single field (username/email/phone) while
 * a form is still being filled in — lets the UI say "already taken" before
 * Save is even clicked, instead of only surfacing it as a raw DB constraint
 * error after a round-trip. `excludeUserId` omits a row from the check (the
 * account being edited, so it doesn't collide with its own value). */
async function isFieldAvailable(field, value, excludeUserId) {
  const column = { username: "username", email: "email", phone: "phone" }[field];
  if (!column) throw new Error("Unsupported field");
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return true;
  const excludeId = excludeUserId != null ? Number(excludeUserId) : null;
  const rows = await selectData(
    `
    SELECT TOP (1) id FROM users
    WHERE ${column} = @param0
      ${excludeId != null && Number.isFinite(excludeId) ? "AND id <> @param1" : ""}
    `,
    excludeId != null && Number.isFinite(excludeId) ? [trimmed, excludeId] : [trimmed]
  );
  return !rows?.[0];
}

/** Duplicate check for self-service registration. Returns a minimal row or null. */
async function findByUsernameOrEmail(username, email) {
  const uname = String(username ?? "").trim();
  const mail = String(email ?? "").trim();
  if (!uname && !mail) return null;
  const rows = await selectData(
    `
    SELECT TOP (1) u.id, u.username, u.email
    FROM users u
    WHERE (@param0 <> '' AND u.username = @param0)
       OR (@param1 <> '' AND u.email = @param1)
    `,
    [uname, mail]
  );
  return rows?.[0] || null;
}

/**
 * Sets the account lifecycle status and keeps `is_active` in sync
 * (ACTIVE -> 1, anything else -> 0). `note` is stored on REJECTED.
 */
async function setUserStatus(id, status, note = null) {
  const nextStatus = normalizeStatus(status);
  const active = nextStatus === "ACTIVE" ? 1 : 0;
  const includeStatus = await hasStatusColumn();
  if (includeStatus) {
    await updateData(
      `
      UPDATE users
      SET status = @param1,
          is_active = @param2,
          registration_note = @param3,
          updated_at = GETDATE()
      WHERE id = @param0
      `,
      [id, nextStatus, active, note ?? null]
    );
  } else {
    await updateData(
      `UPDATE users SET is_active = @param1, updated_at = GETDATE() WHERE id = @param0`,
      [id, active]
    );
  }
  return getUserById(id);
}

async function userHasRoleId(userId, roleId) {
  const rows = await selectData(`SELECT TOP (1) 1 AS x FROM user_roles WHERE user_id = @param0 AND role_id = @param1`, [
    userId,
    roleId,
  ]);
  return rows.length > 0;
}

async function setUserPrimaryRole(userId, roleId) {
  // user_roles has composite PK (user_id, role_id). A user may have multiple roles.
  // Our UI currently picks a single role. Per request: prefer UPDATE (no delete).
  // Logic:
  // - If (user_id, role_id) already exists => no-op
  // - Else if user has any role row => UPDATE TOP(1) to new role_id (avoids insert)
  // - Else => INSERT new mapping
  await updateData(
    `
    IF EXISTS (SELECT 1 FROM user_roles WHERE user_id = @param0 AND role_id = @param1)
    BEGIN
      -- already mapped, do nothing
      SELECT 1;
    END
    ELSE IF EXISTS (SELECT 1 FROM user_roles WHERE user_id = @param0)
    BEGIN
      UPDATE TOP (1) user_roles
      SET role_id = @param1
      WHERE user_id = @param0;
    END
    ELSE
    BEGIN
      INSERT INTO user_roles (user_id, role_id) VALUES (@param0, @param1);
    END
    `,
    [userId, roleId]
  );
}

async function updateUser(id, { username, email, phone, full_name, password, is_active, role_id, assessment_level, department_id }) {
  const includePhone = await hasPhoneColumn();
  const sets = [];
  const params = [];
  const pushSet = (sqlFrag, value) => {
    sets.push(sqlFrag.replace("?", `@param${params.length}`));
    params.push(value);
  };

  if (username !== undefined) pushSet("username = ?", username);
  if (email !== undefined) pushSet("email = ?", email);
  if (includePhone && phone !== undefined) pushSet("phone = ?", phone);
  if (full_name !== undefined) pushSet("full_name = ?", full_name);
  let passwordChanged = false;
  if (password !== undefined && password !== "") {
    pushSet("password_hash = ?", await hashPasswordIfNeeded(password));
    sets.push("password_changed_at = SYSUTCDATETIME()");
    passwordChanged = true;
  }
  if (is_active !== undefined) pushSet("is_active = ?", is_active ? 1 : 0);
  if (assessment_level !== undefined) pushSet("assessment_level = ?", normalizeAssessmentLevel(assessment_level));
  // null/"" = no department (toInt would turn null into 0).
  if (department_id !== undefined) pushSet("department_id = ?", department_id ? toInt(department_id) : null);

  if (sets.length) {
    const query = `
      UPDATE users
      SET ${sets.join(", ")}, updated_at = GETDATE()
      WHERE id = @param${params.length}
    `;
    params.push(id);
    await updateData(query, params);
  }

  // A password reset should force re-authentication everywhere the old one
  // was in use — otherwise a leaked/shared credential's existing session
  // outlives the reset that was meant to shut it down.
  if (passwordChanged) await bumpTokenVersion(id);

  // The role is baked into the session JWT (and re-issued as-is on refresh),
  // so a role change must end the user's sessions like a password reset does
  // — otherwise a demoted user keeps the old role's access until they sign out.
  const roleId = toInt(role_id);
  if (roleId && !(await userHasRoleId(id, roleId))) {
    await setUserPrimaryRole(id, roleId);
    await bumpTokenVersion(id);
  }

  return await getUserById(id);
}

async function deactivateUser(id) {
  if (await hasStatusColumn()) {
    await setUserStatus(id, "DEACTIVATED");
  } else {
    await updateData(
      `UPDATE users SET is_active = 0, updated_at = GETDATE() WHERE id = @param0`,
      [id]
    );
  }
  await bumpTokenVersion(id);
  return await getUserById(id);
}

async function reactivateUser(id) {
  if (await hasStatusColumn()) {
    await setUserStatus(id, "ACTIVE");
    // Clear any failed-login lockout so a reactivated account can sign in.
    await updateData(
      `UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = GETDATE() WHERE id = @param0`,
      [id]
    );
  } else {
    await updateData(
      `UPDATE users SET is_active = 1, updated_at = GETDATE() WHERE id = @param0`,
      [id]
    );
  }
  return await getUserById(id);
}

/** Distinct from deactivation: an admin-imposed, easily-reversed hold — e.g.
 * pending an investigation — rather than a long-term account closure. Blocks
 * login the same way (is_active = 0) but is labeled and audited separately. */
async function suspendUser(id) {
  await updateData(
    `
    UPDATE users
    SET is_active = 0, status = 'SUSPENDED', updated_at = GETDATE()
    WHERE id = @param0
    `,
    [id]
  );
  await bumpTokenVersion(id);
  return await getUserById(id);
}

async function unsuspendUser(id) {
  return reactivateUser(id);
}

async function getTotpRecord(userId) {
  if (!(await hasTotpColumns())) return null;
  const rows = await selectData(
    `
    SELECT TOP (1) u.id, u.username, u.totp_secret, u.totp_enabled
    FROM users u
    WHERE u.id = @param0
    `,
    [userId]
  );
  const row = rows?.[0];
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    totp_secret: row.totp_secret ?? null,
    totp_enabled: Number(row.totp_enabled) ? 1 : 0,
  };
}

async function setTotpSecret(userId, encryptedSecret) {
  await updateData(
    `
    UPDATE users
    SET totp_secret = @param1, totp_enabled = 0, updated_at = GETDATE()
    WHERE id = @param0
    `,
    [userId, encryptedSecret]
  );
  return getTotpRecord(userId);
}

async function enableTotp(userId) {
  await updateData(
    `
    UPDATE users
    SET totp_enabled = 1, totp_opt_out = 0, updated_at = GETDATE()
    WHERE id = @param0 AND totp_secret IS NOT NULL
    `,
    [userId]
  );
  return getTotpRecord(userId);
}

/** Clears the authenticator. `optOut` (the user turning it off in My
 * Profile) also stops sign-in from asking them to enroll again; an admin
 * reset leaves it false, so the user re-enrolls at their next sign-in. */
async function disableTotp(userId, { optOut = false } = {}) {
  await updateData(
    `
    UPDATE users
    SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled = 0, totp_opt_out = @param1, updated_at = GETDATE()
    WHERE id = @param0
    `,
    [userId, optOut ? 1 : 0]
  );
  return getTotpRecord(userId);
}

// --- My Profile (self-service) ---

/** The signed-in user's own account, as the My Profile panel shows it. */
async function getOwnProfile(userId) {
  await require("../lib/staffName").ensureSchema();
  const rows = await selectData(
    `
    SELECT TOP (1)
      u.id, u.username, u.email, u.phone, u.full_name, u.first_name, u.middle_name, u.last_name, u.totp_enabled,
      u.avatar_path, u.created_at, u.updated_at
    FROM users u
    WHERE u.id = @param0
    `,
    [userId]
  );
  const row = rows?.[0];
  if (!row) return null;
  const roles = await selectData(
    `
    SELECT r.name
    FROM user_roles ur
    INNER JOIN roles r ON r.id = ur.role_id
    WHERE ur.user_id = @param0
    ORDER BY CASE WHEN LOWER(r.name) = 'admin' THEN 0 ELSE 1 END, r.id ASC
    `,
    [userId]
  );
  return {
    id: row.id,
    username: row.username,
    email: row.email ?? null,
    phone: row.phone ?? null,
    full_name: row.full_name ?? null,
    ...nameParts(row),
    totp_enabled: Number(row.totp_enabled) ? 1 : 0,
    avatar_path: row.avatar_path ?? null,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
    roles: roles.map((r) => r.name),
  };
}

async function setAvatarPath(userId, fileName) {
  await updateData(`UPDATE users SET avatar_path = @param1, updated_at = GETDATE() WHERE id = @param0`, [
    userId,
    fileName ?? null,
  ]);
}

async function getTotpPendingSecret(userId) {
  const rows = await selectData(`SELECT TOP (1) totp_pending_secret FROM users WHERE id = @param0`, [userId]);
  return rows?.[0]?.totp_pending_secret ?? null;
}

async function setTotpPendingSecret(userId, encryptedSecret) {
  await updateData(`UPDATE users SET totp_pending_secret = @param1 WHERE id = @param0`, [
    userId,
    encryptedSecret ?? null,
  ]);
}

/** Swaps the confirmed pending secret in as the live one — the previous
 * authenticator stops working from this moment. */
async function activatePendingTotp(userId) {
  await updateData(
    `
    UPDATE users
    SET totp_secret = totp_pending_secret, totp_pending_secret = NULL, totp_enabled = 1, totp_opt_out = 0, updated_at = GETDATE()
    WHERE id = @param0 AND totp_pending_secret IS NOT NULL
    `,
    [userId]
  );
  return getTotpRecord(userId);
}

/** Login-time lockout check + password fields, in one row read so Auth.js
 * doesn't need a second query. */
async function getLoginLockState(userId) {
  const rows = await selectData(
    `SELECT TOP (1) failed_login_attempts, locked_until, token_version FROM users WHERE id = @param0`,
    [userId]
  );
  const row = rows?.[0];
  if (!row) return null;
  return {
    failedAttempts: Number(row.failed_login_attempts || 0),
    lockedUntil: row.locked_until || null,
    tokenVersion: Number(row.token_version || 0),
  };
}

async function registerFailedLogin(userId, maxAttempts, lockoutMinutes) {
  await updateData(
    `
    UPDATE users
    SET failed_login_attempts = failed_login_attempts + 1,
        locked_until = CASE
          WHEN failed_login_attempts + 1 >= @param1 THEN DATEADD(MINUTE, @param2, SYSUTCDATETIME())
          ELSE locked_until
        END,
        updated_at = GETDATE()
    WHERE id = @param0
    `,
    [userId, maxAttempts, lockoutMinutes]
  );
}

async function resetFailedLogins(userId) {
  await updateData(
    `UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = GETDATE() WHERE id = @param0`,
    [userId]
  );
}

async function bumpTokenVersion(userId) {
  await updateData(`UPDATE users SET token_version = token_version + 1 WHERE id = @param0`, [userId]);
}

/** Session invalidation: forces every JWT issued for this user to fail its
 * next per-request check (m_auth.js), without waiting for the 24h expiry. */
async function revokeSessions(userId) {
  await bumpTokenVersion(userId);
  return getUserById(userId);
}

/** Cheap per-request check backing session invalidation — see m_auth.js. */
async function getSessionCheck(userId) {
  const rows = await selectData(
    `SELECT TOP (1) is_active, token_version FROM users WHERE id = @param0`,
    [userId]
  );
  const row = rows?.[0];
  if (!row) return null;
  return { isActive: Number(row.is_active) === 1, tokenVersion: Number(row.token_version || 0) };
}

/** Admin-triggered reset: sets a new (temp) password, flags the account so
 * Auth.js forces a change before the next login completes, and bumps
 * token_version so any session still open on the old password is cut off. */
/** Flags a freshly-created account (given an auto-generated password instead
 * of an admin-chosen one) so Auth.js forces the owner onto their own
 * password on first login, same as a mid-life admin reset. */
async function setMustChangePassword(userId, value) {
  await updateData(`UPDATE users SET must_change_password = @param1 WHERE id = @param0`, [userId, value ? 1 : 0]);
}

async function adminResetPassword(userId, plainPassword) {
  await updateData(
    `
      UPDATE users
      SET password_hash = @param1, must_change_password = 1, token_version = token_version + 1, updated_at = GETDATE()
      WHERE id = @param0
    `,
    [userId, await hashPasswordIfNeeded(plainPassword)]
  );
  return getUserById(userId);
}

/** Completes the forced-change flow started by adminResetPassword — called
 * from Auth.js once the user supplies a new password at login. */
async function setPasswordAndClearMustChange(userId, plainPassword) {
  await updateData(
    `
      UPDATE users
      SET password_hash = @param1, must_change_password = 0, password_changed_at = SYSUTCDATETIME(), updated_at = GETDATE()
      WHERE id = @param0
    `,
    [userId, await hashPasswordIfNeeded(plainPassword)]
  );
}

/** Self-service change-your-own-password: the controller verifies the
 * submitted current password against this hash before calling
 * changeOwnPassword. Unlike adminResetPassword/setPasswordAndClearMustChange,
 * neither of the two below touches must_change_password or token_version —
 * the caller already proved they hold the account by typing the current
 * password, so there's no reason to force a re-login. */
async function getPasswordHashById(userId) {
  const rows = await selectData(`SELECT TOP (1) password_hash FROM users WHERE id = @param0`, [userId]);
  return rows?.[0]?.password_hash || null;
}

async function changeOwnPassword(userId, plainPassword) {
  await updateData(
    `
      UPDATE users
      SET password_hash = @param1, password_changed_at = SYSUTCDATETIME(), updated_at = GETDATE()
      WHERE id = @param0
    `,
    [userId, await hashPasswordIfNeeded(plainPassword)]
  );
}

/** "Forgot password" lookup — active accounts only, so a reset link can
 * never be issued for a pending/suspended/deactivated account. */
async function getActiveUserByEmail(email) {
  const mail = String(email ?? "").trim();
  if (!mail) return null;
  const rows = await selectData(
    `SELECT TOP (1) id, username, email, full_name FROM users WHERE email = @param0 AND is_active = 1`,
    [mail]
  );
  return rows?.[0] || null;
}

async function setPasswordResetToken(userId, tokenHash, ttlMinutes) {
  await updateData(
    `
      UPDATE users
      SET password_reset_token_hash = @param1, password_reset_expires = DATEADD(MINUTE, @param2, SYSUTCDATETIME())
      WHERE id = @param0
    `,
    [userId, tokenHash, ttlMinutes]
  );
}

/** Fail-closed: no row back for an unknown, wrong, or expired token hash —
 * the controller can't tell those three apart, same as a login rejecting a
 * wrong password without saying which part was wrong. */
async function getUserByResetTokenHash(tokenHash) {
  const rows = await selectData(
    `
      SELECT TOP (1) id, username, email
      FROM users
      WHERE password_reset_token_hash = @param0
        AND password_reset_expires > SYSUTCDATETIME()
        AND is_active = 1
    `,
    [tokenHash]
  );
  return rows?.[0] || null;
}

/** Completes an emailed-link reset. Unlike changeOwnPassword, this bumps
 * token_version (any session left open on the old password is cut off —
 * the request came from an unauthenticated link, not a session that already
 * proved it holds the account) and clears must_change_password/the reset
 * token itself so the link is single-use. */
async function completePasswordReset(userId, plainPassword) {
  await updateData(
    `
      UPDATE users
      SET password_hash = @param1,
          password_changed_at = SYSUTCDATETIME(),
          must_change_password = 0,
          token_version = token_version + 1,
          password_reset_token_hash = NULL,
          password_reset_expires = NULL,
          updated_at = GETDATE()
      WHERE id = @param0
    `,
    [userId, await hashPasswordIfNeeded(plainPassword)]
  );
}

module.exports = {
  ensureSchema,
  listUsers,
  getUserById,
  createUser,
  setUserPrimaryRole,
  updateUser,
  deactivateUser,
  reactivateUser,
  suspendUser,
  unsuspendUser,
  findByUsernameOrEmail,
  isFieldAvailable,
  setUserStatus,
  USER_STATUSES,
  getTotpRecord,
  setTotpSecret,
  enableTotp,
  disableTotp,
  getOwnProfile,
  setAvatarPath,
  getTotpPendingSecret,
  setTotpPendingSecret,
  activatePendingTotp,
  getLoginLockState,
  registerFailedLogin,
  resetFailedLogins,
  bumpTokenVersion,
  revokeSessions,
  getSessionCheck,
  adminResetPassword,
  setPasswordAndClearMustChange,
  getPasswordHashById,
  changeOwnPassword,
  getActiveUserByEmail,
  setPasswordResetToken,
  getUserByResetTokenHash,
  completePasswordReset,
  setMustChangePassword,
  setAssessmentLevel,
  getAssessmentLevel,
};


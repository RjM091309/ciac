/**
 * Creates CIAC's staff accounts on a new database (e.g. the Windows
 * production server) — the same as adding each one in User Management →
 * New User: role, position (Level 1 Manager / Level 2), department and the
 * "AO - Jane_IP" display name, with a fresh temporary password that must be
 * changed at first sign-in. Passwords are NOT copied from the dev server.
 *
 * Safe to re-run: an account whose username or email already exists is
 * skipped, never changed. Dry run by default — nothing is written until you
 * add --apply.
 *
 * Usage (from the server folder, with server/.env pointing at the target DB):
 *   node scripts/import-staff-users.js            # dry run: shows what it would do
 *   node scripts/import-staff-users.js --apply    # creates the accounts, emails each one
 *   node scripts/import-staff-users.js --apply --no-email
 *       # creates them and prints the temporary passwords instead (hand them out yourself)
 *
 * Emails go through Portal Settings → Email (SMTP). When an email can't be
 * sent, that user's temporary password is printed so it isn't lost.
 * 2FA is not copied: users who had it set it up again on the new server.
 */
const { initializeDatabase, selectData } = require("../config/database");
const Role = require("../models/Role");
const User = require("../models/User");
const Department = require("../models/Department");
const { generateTempPassword } = require("../lib/password");
const { syncStaffName, formalName } = require("../lib/staffName");

// The accounts to create (from the dev server's User Management, Nov 2026).
// level: 1 = Manager, 2 = officer (only for roles with a queue; null otherwise).
const STAFF = [
  { username: "admin-Allan", email: "alanonuevo@ciac.gov.ph", first: "Allan", middle: "", last: "Anonuevo", role: "ADMIN", level: null, department: "ENGINEERING DEPARTMENT" },
  { username: "MD-Jay_JAFP", email: "jaypunzalan@ciac.gov.ph", first: "Jesus Abelardo", middle: "F.", last: "Punzalan", role: "ACCOUNT OFFICER", level: 1, department: "MARKETING DEPARTMENT" },
  { username: "AO-Riza_GL", email: "rizalozano@ciac.gov.ph", first: "Riza", middle: "G.", last: "Lozano", role: "ACCOUNT OFFICER", level: 2, department: "MARKETING DEPARTMENT" },
  { username: "AO-Jonelle_PP", email: "jonelle.palo@ciac.gov.ph", first: "Jonelle", middle: "P.", last: "Palo", role: "ACCOUNT OFFICER", level: 2, department: "MARKETING DEPARTMENT" },
  { username: "AO-Miriam_MP", email: "miriampamindanan@ciac.gov.ph", first: "Miriam", middle: "M.", last: "Pamindanan", role: "ACCOUNT OFFICER", level: 2, department: "MARKETING DEPARTMENT" },
  { username: "AO-Lyn_PS", email: "lynsanchez@ciac.gov.ph", first: "Lyn", middle: "P.", last: "Sanchez", role: "ACCOUNT OFFICER", level: 2, department: "MARKETING DEPARTMENT" },
  { username: "AO-Trisha_GC", email: "RobinneTrisha.Camello@ciac.gov.ph", first: "Trisha Robinne", middle: "G.", last: "Camello", role: "ACCOUNT OFFICER", level: 2, department: "MARKETING DEPARTMENT" },
  { username: "AO-TJ_DG", email: "tjgalvez@ciac.gov.ph", first: "Tyronne Jeff", middle: "D.", last: "Galvez", role: "ACCOUNT OFFICER", level: 2, department: "MARKETING DEPARTMENT" },
  { username: "AO-Jane_IP", email: "janepineda@ciac.gov.ph", first: "Jane", middle: "I.", last: "Pineda", role: "ACCOUNT OFFICER", level: 2, department: "MARKETING DEPARTMENT" },
];

const norm = (v) => String(v || "").replace(/\s+/g, " ").trim().toUpperCase();

async function run() {
  const args = new Set(process.argv.slice(2));
  const apply = args.has("--apply");
  const email = !args.has("--no-email");

  const pool = await initializeDatabase();
  if (!pool) {
    console.error("Could not connect to the database — check the DB_* settings in server/.env.");
    process.exit(1);
  }
  await Role.ensureSchema();
  await User.ensureSchema();
  await Department.ensureSchema();

  const roles = await selectData(`SELECT id, name FROM dbo.roles WHERE is_active = 1`);
  const roleId = (name) => roles.find((r) => norm(r.name) === norm(name))?.id ?? null;
  const departments = (await Department.listDepartments()).filter((d) => d.is_active);
  const deptId = (name) => departments.find((d) => norm(d.name) === norm(name))?.id ?? null;

  let sendTempPasswordEmail = null;
  if (apply && email) {
    // Portal Settings (SMTP, portal name) are read from the database.
    await require("../lib/siteSettings").init();
    ({ sendTempPasswordEmail } = require("../controller/c_users"));
  }

  console.log(`\n${apply ? "Creating" : "DRY RUN — would create"} ${STAFF.length} staff accounts${apply && !email ? " (no emails)" : ""}:\n`);
  const printed = [];
  let created = 0;
  let skipped = 0;
  for (const s of STAFF) {
    const tag = `${s.username.padEnd(16)} ${s.role}${s.level === 1 ? " - MANAGER" : ""}`;
    const rId = roleId(s.role);
    if (!rId) {
      console.log(`  SKIP  ${tag} — no "${s.role}" role on this server (create it in Manage Roles, then re-run)`);
      skipped += 1;
      continue;
    }
    if (!(await User.isFieldAvailable("username", s.username)) || !(await User.isFieldAvailable("email", s.email))) {
      console.log(`  SKIP  ${tag} — username or email already exists`);
      skipped += 1;
      continue;
    }
    const dId = deptId(s.department);
    const deptNote = dId ? s.department : `${s.department} (not found here — left blank)`;
    if (!apply) {
      console.log(`  NEW   ${tag} · ${deptNote} · ${s.email}`);
      continue;
    }

    const parts = { first: s.first, middle: s.middle, last: s.last };
    const tempPassword = generateTempPassword();
    const row = await User.createUser({
      username: s.username,
      email: s.email,
      full_name: formalName(parts),
      password: tempPassword,
      role_id: rId,
      status: "ACTIVE",
      assessment_level: s.level ?? undefined,
      department_id: dId,
    });
    await syncStaffName(row.id, parts);
    await User.setMustChangePassword(row.id, true);
    created += 1;

    let mailed = false;
    if (sendTempPasswordEmail) {
      const r = await sendTempPasswordEmail({
        to: s.email,
        name: formalName(parts),
        username: s.username,
        tempPassword,
        isNewAccount: true,
        staff: true,
      }).catch(() => null);
      mailed = Boolean(r?.sent);
    }
    console.log(`  DONE  ${tag} · ${deptNote}${sendTempPasswordEmail ? (mailed ? " · emailed" : " · EMAIL FAILED") : ""}`);
    if (!mailed) printed.push([s.username, tempPassword]);
  }

  console.log(`\n${apply ? `Created ${created}` : "Nothing written"}, skipped ${skipped}.`);
  if (printed.length) {
    console.log("\nTemporary passwords (shown once — give each to its owner; they set their own at first sign-in):");
    for (const [u, p] of printed) console.log(`  ${u.padEnd(16)} ${p}`);
  }
  if (!apply) console.log("\nRun again with --apply to create them.");
  console.log("");
  process.exit(0);
}

run().catch((error) => {
  console.error("Importing staff users failed:", error.message || error);
  process.exit(1);
});

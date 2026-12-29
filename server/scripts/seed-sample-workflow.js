/**
 * Adds made-up work in progress to a dev / staging database, so New
 * Proponent, the Evaluation Queue (/assessment) and the Approved Queue
 * (/approval) have something to show:
 *
 *   New Proponent     2 waiting for their BDO, 1 saved as a draft
 *   Evaluation Queue  1 assigned, 1 in review, 1 waiting for the Manager,
 *                     1 sent For Approval
 *   Approved Queue    3 approved, waiting for an Account Officer
 *
 * It also creates 5 sample staff (BDO Manager, 2 BDO, 2 Account Officers)
 * and a portal login per proponent. Nobody can sign in with them: each gets a
 * random password that is never shown or emailed. An admin can reset one in
 * User Management to try that role.
 *
 * Each sample goes through the app's own steps (New Proponent → file the
 * application → uploads → verify → terms → contract → review → For Approval
 * → Approve) by calling the same model functions the screens call, so the
 * data is what the app itself would have written. Those functions commit
 * step by step, so this is NOT one transaction: if a run stops half way,
 * clear the samples with --remove --apply and run it again. Email is turned
 * off for the run (nothing is sent, whatever Portal Settings says).
 *
 * Everything is fictional: business names end in "(Sample)", usernames start
 * with "sample-" and emails are @example.com — that is how --remove finds
 * them. Never run this on the client's production database.
 *
 * Usage (from the server folder, with server/.env pointing at the target DB):
 *   node scripts/seed-sample-workflow.js                 # dry run: lists what it would add
 *   node scripts/seed-sample-workflow.js --apply         # adds them (about a minute)
 *   node scripts/seed-sample-workflow.js --remove        # dry run: the delete runs and is rolled back
 *   node scripts/seed-sample-workflow.js --remove --apply
 *       # removes the samples and their uploaded files, in one transaction
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Before anything else is loaded: models keep their own reference to sendMail.
const mailer = require("../lib/mailer");
mailer.sendMail = async () => ({ sent: false, reason: "SAMPLE_DATA" });

const { selectData, runInTransaction } = require("../config/database");
const { STORAGE_ROOT, relativeStoragePath, resolveStoredPath } = require("../lib/fileStorage");
const { placeApplicationUpload } = require("../lib/locatorFolders");
const { generateTempPassword } = require("../lib/password");
const { syncStaffName, formalName } = require("../lib/staffName");
const Role = require("../models/Role");
const User = require("../models/User");
const Proponent = require("../models/Proponent");
const Intake = require("../models/ProponentIntake");
const Workflow = require("../models/ApplicationWorkflow");
const Assessment = require("../models/AssessmentEvaluation");
const Approval = require("../models/ApprovalIssuance");
const Terms = require("../models/ApplicationTerms");

const APPLY = process.argv.includes("--apply");
const REMOVE = process.argv.includes("--remove");
const USER_PREFIX = "sample-";
const NAME_SUFFIX = " (Sample)";

// level: 1 = Manager, 2 = officer.
const STAFF = [
  { key: "mgr", username: "sample-bdo-manager", first: "Liza", last: "Sample", role: "BDO", level: 1, department: "NEW BUSINESS VENTURES UNIT" },
  { key: "bdo1", username: "sample-bdo-marco", first: "Marco", last: "Sample", role: "BDO", level: 2, department: "NEW BUSINESS VENTURES UNIT" },
  { key: "bdo2", username: "sample-bdo-nina", first: "Nina", last: "Sample", role: "BDO", level: 2, department: "NEW BUSINESS VENTURES UNIT" },
  { key: "ao1", username: "sample-ao-paolo", first: "Paolo", last: "Sample", role: "ACCOUNT OFFICER", level: 2, department: "MARKETING DEPARTMENT" },
  { key: "ao2", username: "sample-ao-rhea", first: "Rhea", last: "Sample", role: "ACCOUNT OFFICER", level: 2, department: "MARKETING DEPARTMENT" },
];

// stage = how far the sample goes. industry = Industry Type code.
const STAGES = ["intake", "draft", "assigned", "in_review", "for_recommendation", "for_approval", "approved"];
const STAGE_LABEL = {
  intake: "New Proponent — waiting for its BDO",
  draft: "New Proponent — saved as a draft",
  assigned: "Evaluation Queue — assigned",
  in_review: "Evaluation Queue — in review",
  for_recommendation: "Evaluation Queue — waiting for the Manager",
  for_approval: "Evaluation Queue — For Approval",
  approved: "Approved Queue — waiting for an Account Officer",
};
const SAMPLES = [
  { slug: "bayview", name: "Bayview Solar Farms Corp.", stage: "intake", bdo: "bdo1" },
  { slug: "tarlacagri", name: "Tarlac Agri-Processing Hub, Inc.", stage: "intake", bdo: "bdo2" },
  { slug: "pinatubo", name: "Pinatubo Cement Terminal Corp.", stage: "draft", bdo: "bdo1", industry: "BP", person: "Renato C. Gatdula", title: "President", nationality: "FILIPINO", years: 5 },
  { slug: "mabalacatdc", name: "Mabalacat Data Center Services, Inc.", stage: "assigned", bdo: "bdo2", industry: "OS", person: "Sofia B. Arcilla", title: "Managing Director", nationality: "FILIPINO", years: 15 },
  { slug: "aviationacademy", name: "Angeles Aviation Training Academy, Inc.", stage: "in_review", bdo: "bdo1", industry: "MRO", person: "Capt. Emilio R. Santos", title: "President", nationality: "FILIPINO", years: 25 },
  { slug: "luzonfulfillment", name: "Luzon E-Commerce Fulfillment Corp.", stage: "for_recommendation", bdo: "bdo2", industry: "WH", person: "Hannah Y. Chua", title: "Chief Operating Officer", nationality: "SINGAPOREAN", years: 10 },
  { slug: "zambalesmarine", name: "Zambales Marine Equipment Mfg., Inc.", stage: "for_approval", bdo: "bdo1", industry: "MF", person: "Takeshi Mori", title: "Plant Director", nationality: "JAPANESE", years: 25 },
  { slug: "clarkfieldhotel", name: "Clarkfield Hotel and Convention Corp.", stage: "approved", bdo: "bdo2", industry: "MU", person: "Isabel G. Navarro", title: "President", nationality: "FILIPINO", years: 25 },
  { slug: "raillogistics", name: "Subic-Clark Rail Logistics, Inc.", stage: "approved", bdo: "bdo1", industry: "FH", person: "Benjamin O. Cruz", title: "General Manager", nationality: "FILIPINO", years: 20 },
  { slug: "poracsemicon", name: "Porac Semiconductor Packaging, Inc.", stage: "approved", bdo: "bdo2", industry: "MF", person: "Park Ji-woo", title: "Country Manager", nationality: "KOREAN", years: 25 },
];
const CONTRACT_TYPE = "LEASE AGREEMENT";
const at = (stage) => STAGES.indexOf(stage);
const businessName = (s) => `${s.name}${NAME_SUFFIX}`;
const username = (s) => `${USER_PREFIX}${s.slug}`;
const upper = (v) => String(v || "").replace(/\s+/g, " ").trim().toUpperCase();
const money = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------- files ----------

/** A one-page PDF saying what it stands in for, saved like a fresh upload. */
async function samplePdf(title, lines) {
  const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");
  const ascii = (v) => String(v || "").replace(/[^\x20-\x7E]/g, "-");
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("SAMPLE DOCUMENT - NOT A REAL RECORD", { x: 56, y: 780, size: 10, font: bold, color: rgb(0.7, 0.1, 0.1) });
  page.drawText(ascii(title).slice(0, 70), { x: 56, y: 740, size: 16, font: bold });
  lines.forEach((line, i) => page.drawText(ascii(line).slice(0, 95), { x: 56, y: 705 - i * 18, size: 11, font: regular }));
  const dir = path.join(STORAGE_ROOT, "incoming");
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, `${crypto.randomUUID()}.pdf`);
  fs.writeFileSync(abs, await doc.save());
  return abs;
}

/** Uploads a file to the application (a requirement's, or with none the signed contract). */
async function upload(application, requirement, sample, actorId) {
  const title = requirement ? requirement.requirement_name || requirement.requirement_code : "Signed contract";
  const incoming = await samplePdf(title, [businessName(sample), `Application ${application.application_no}`]);
  const stored = await placeApplicationUpload(incoming, application.id);
  return Workflow.createDocument({
    application_id: application.id,
    requirement_id: requirement ? requirement.requirement_id : null,
    file_name: path.basename(stored),
    original_file_name: `${String(title).replace(/[^\w .-]+/g, " ").trim().slice(0, 80)}.pdf`,
    storage_path: relativeStoragePath(stored),
    content_type: "application/pdf",
    file_size_bytes: fs.statSync(stored).size,
    created_by: actorId,
  });
}

// ---------- lookups ----------

async function loadLookups() {
  const admin = await selectData(`
    SELECT TOP (1) u.id FROM dbo.users u
    INNER JOIN dbo.user_roles ur ON ur.user_id = u.id
    INNER JOIN dbo.roles r ON r.id = ur.role_id
    WHERE LOWER(LTRIM(RTRIM(r.name))) = 'admin' ORDER BY u.id
  `);
  if (!admin?.[0]?.id) throw new Error("No administrator account found — create one first (scripts/create-admin.js).");
  const roles = await selectData(`SELECT id, name FROM dbo.roles WHERE is_active = 1`);
  const departments = await selectData(`SELECT id, name FROM dbo.department`).catch(() => []);
  const contractType = (await selectData(`SELECT id, name FROM dbo.type_of_contract`)).find((r) => upper(r.name) === CONTRACT_TYPE);
  const industries = new Set((await selectData(`SELECT code FROM dbo.application_types`)).map((r) => upper(r.code)));
  const landUses = await selectData(`SELECT id, name FROM dbo.land_use WHERE is_active = 1 ORDER BY id`).catch(() => []);
  const propertyTypes = (await selectData(`SELECT name FROM dbo.property_type WHERE is_active = 1 ORDER BY id`).catch(() => [])).map((r) => r.name);
  return {
    adminId: admin[0].id,
    roleId: (name) => roles.find((r) => upper(r.name) === upper(name))?.id ?? null,
    departmentId: (name) => departments.find((d) => upper(d.name) === upper(name))?.id ?? null,
    contractTypeId: contractType?.id ?? null,
    industries,
    landUses,
    propertyTypes,
  };
}

/** What stops the run on this database, if anything. */
function problems(lk) {
  const list = [];
  for (const role of ["BDO", "ACCOUNT OFFICER", "PROPONENT"]) {
    if (!lk.roleId(role)) list.push(`There is no active "${role}" role (Manage Roles).`);
  }
  if (!lk.contractTypeId) list.push(`There is no "${CONTRACT_TYPE}" Type of Contract (File Maintenance).`);
  for (const code of new Set(SAMPLES.map((s) => s.industry).filter(Boolean))) {
    if (!lk.industries.has(code)) list.push(`There is no Industry Type "${code}" (File Maintenance).`);
  }
  return list;
}

// ---------- the steps ----------

async function ensureStaff(lk) {
  const ids = {};
  for (const s of STAFF) {
    const found = (await selectData(`SELECT id FROM dbo.users WHERE username = @param0`, [s.username]))?.[0];
    if (found) {
      ids[s.key] = found.id;
      continue;
    }
    const parts = { first: s.first, middle: "", last: s.last };
    const row = await User.createUser({
      username: s.username,
      email: `${s.username.replace(/-/g, ".")}@example.com`,
      full_name: formalName(parts),
      password: generateTempPassword(), // never shown: nobody can sign in with it
      role_id: lk.roleId(s.role),
      status: "ACTIVE",
      assessment_level: s.level,
      department_id: lk.departmentId(s.department),
    });
    await syncStaffName(row.id, parts);
    await User.setMustChangePassword(row.id, true);
    ids[s.key] = row.id;
    console.log(`  staff  ${s.username}  (${s.role}${s.level === 1 ? " - MANAGER" : ""})`);
  }
  return ids;
}

/** The details the BDO fills in on the evaluation's profile tabs. */
function profileOf(sample, i, lk) {
  const n = i + 1;
  const domain = `${sample.slug}.example.com`;
  const mobile = `0918-555-${String(200 + n).padStart(4, "0")}`;
  const person = { name: sample.person, designation: sample.title, contact_no: mobile, email: `${USER_PREFIX.replace("-", ".")}${sample.slug}@example.com` };
  const base = {
    business_name: businessName(sample),
    address: `Unit ${n}02 Sample Corporate Center, Sample Avenue, Clark Freeport Zone, Pampanga`,
    lease_address: `Lot ${n}, Block ${(i % 4) + 5}, Sample Industrial Estate, Clark Freeport Zone, Pampanga`,
    location: `Near Sample Gate ${(i % 3) + 1}`,
    land_use_id: lk.landUses.length ? lk.landUses[i % lk.landUses.length].id : null,
    proposed_lease_term_years: sample.years,
    proposed_lease_term_unit: "YEARS",
    contact_no: `(045) 555-${String(200 + n).padStart(4, "0")}`,
    nationality: sample.nationality,
    person,
  };
  if (at(sample.stage) < at("in_review")) return base; // not encoded yet
  const area = 4000 + i * 1500;
  const rate = 60 + i * 5;
  const capital = 50e6 + i * 20e6;
  return {
    ...base,
    registration_no: `SAMPLE-W-${String(n).padStart(2, "0")}`,
    tin: `901-000-${String(n).padStart(3, "0")}-000`,
    sec_registration_date: "2026-03-10",
    authorized_capital: money(capital * 2),
    authorized_capital_currency: "PHP",
    subscribed_capital: money(capital),
    subscribed_capital_currency: "PHP",
    paid_up_capital: money(capital),
    paid_up_capital_currency: "PHP",
    business_activities: `Sample business activity of ${sample.name}`,
    contact_persons: [person],
    signatories: [person],
    stockholders: [
      { name: `${sample.name.split(" ")[0]} Holdings, Inc.`, nationality: sample.nationality, subscribed: capital * 0.7, paid: capital * 0.7, ownership: 70 },
      { name: sample.person, nationality: sample.nationality, subscribed: capital * 0.3, paid: capital * 0.3, ownership: 30 },
    ],
    sec_registration: {
      sec_company_email: `info@${domain}`,
      sec_company_mobile: mobile,
      sec_primary_purpose: `Sample business activity of ${sample.name}`,
      sec_contact_name: sample.person,
      sec_contact_email: person.email,
    },
    properties: [
      {
        year: "2027",
        date_from: "2027-01-01",
        date_to: `${2026 + sample.years}-12-31`,
        type_of_property: lk.propertyTypes.length ? lk.propertyTypes[i % lk.propertyTypes.length] : "STRUCTURE",
        area_sqm: money(area),
        rate_sqm_mo: money(rate),
        rate_currency: "PHP",
        rate_type: "STANDARD",
      },
    ],
    advance_lease_payment_months: "2",
    advance_lease_payment_amount: money(area * rate),
    advance_lease_payment_currency: "PHP",
    security_deposit_months: "2",
    security_deposit_amount: money(area * rate),
    security_deposit_currency: "PHP",
    investment_commitment: money(capital * 4),
    employee_commitment: String(80 + i * 40),
  };
}

async function runSample(sample, i, lk, staff) {
  const bdoId = staff[sample.bdo];
  const mgrId = staff.mgr;

  // New Proponent: the Manager records the letter and picks the BDO.
  const letter = await samplePdf("Letter of Intent", [businessName(sample), "To: Clark International Airport Corporation"]);
  const intake = await Intake.create({
    businessName: businessName(sample),
    assignedTo: bdoId,
    letterAbsPath: letter,
    letterName: "Letter of Intent.pdf",
    actorId: mgrId,
  });
  if (sample.stage === "intake") return {};

  // The BDO files the proponent's account and application from it.
  const draft = sample.stage === "draft";
  const { person, ...profile } = profileOf(sample, i, lk);
  if (!(await Intake.claim(intake.id))) throw new Error("the intake could not be claimed");
  const user = await User.createUser({
    username: username(sample),
    email: person.email,
    phone: person.contact_no,
    full_name: person.name,
    password: generateTempPassword(), // never shown: nobody can sign in with it
    is_active: draft ? 0 : 1,
    role_id: lk.roleId("PROPONENT"),
    status: draft ? "PENDING" : "ACTIVE",
  });
  await User.setMustChangePassword(user.id, true);
  const proponent = await Proponent.createProponent({ ...profile, user_id: user.id, created_by: bdoId });
  let application = await Workflow.createApplication({
    proponent_id: proponent.id,
    application_type: sample.industry,
    is_renewal: 0,
    status: draft ? "DRAFT" : "SUBMITTED",
    submitted_at: draft ? undefined : new Date(),
    created_by: bdoId,
    contract_type_id: lk.contractTypeId,
  });
  await Intake.attachApplication(intake.id, application.id);
  if (draft) return { application };
  await Assessment.assignEvaluator(application.id, { evaluatorId: bdoId, actorId: mgrId });

  // The proponent uploads; the BDO checks each file.
  const requirements = await Workflow.listApplicationRequirements(application.id);
  const done = at(sample.stage) >= at("for_recommendation");
  const uploaded = done ? requirements : requirements.slice(0, sample.stage === "in_review" ? 18 : 5);
  for (const r of uploaded) await upload(application, r, sample, user.id);
  if (sample.stage === "assigned") return { application };

  await Assessment.startReviewOnOpen(application.id, bdoId);
  const verified = done ? uploaded : uploaded.slice(0, 11);
  for (const r of verified) await Workflow.updateApplicationRequirementStatus(r.id, { status: "VERIFIED", remarks: null, updated_by: bdoId });
  if (!done) {
    await Workflow.updateApplicationRequirementStatus(uploaded[11].id, {
      status: "REJECTED",
      remarks: "Sample remark: the copy is not clear, please upload it again.",
      updated_by: bdoId,
    });
    return { application };
  }

  // Terms agreed, contract recorded with its signed copy, then the review.
  await Terms.saveDraft(
    application.id,
    `Sample terms and conditions for ${businessName(sample)}.\n\n1. The lease runs for ${sample.years} years.\n2. Rent is paid monthly, in advance.\n3. These terms are sample text only.`,
    bdoId
  );
  await Terms.send(application.id, bdoId);
  await Terms.respond(application.id, { action: "AGREE", userId: user.id });
  const signed = await upload(application, null, sample, bdoId);
  await Approval.saveContract(
    application.id,
    { effective_start: "2027-01-01", effective_end: `${2026 + sample.years}-12-31`, document_id: signed.id },
    bdoId
  );
  await Assessment.submitOfficerReview(application.id, { summary: "Sample review: requirements complete and verified.", actorId: bdoId });
  if (sample.stage === "for_recommendation") return { application };

  // The Manager: For Approval, then Approve.
  const sent = await Assessment.sendForApproval(application.id, { summary: "Sample: endorsed for approval.", actorId: mgrId });
  if (sent?.warnings?.length) throw new Error(sent.warnings.join(" "));
  if (sample.stage === "for_approval") return { application };

  const step = (
    await selectData(
      `SELECT TOP (1) s.id FROM dbo.approval_steps s
       INNER JOIN dbo.application_approvals a ON a.id = s.approval_id
       WHERE a.application_id = @param0 AND s.decision = 'PENDING' ORDER BY s.id DESC`,
      [application.id]
    )
  )?.[0];
  if (!step) throw new Error("no pending approval step was found");
  await Approval.actOnStep(step.id, { action: "APPROVE", remarks: "Sample approval.", actorId: mgrId });
  application = await Workflow.getApplicationById(application.id);
  if (application?.status !== "APPROVED") throw new Error(`ended as ${application?.status}, not APPROVED`);
  return { application };
}

async function alreadyThere(sample) {
  const rows = await selectData(
    `SELECT (SELECT COUNT(1) FROM dbo.users WHERE username = @param0) AS users,
            (SELECT COUNT(1) FROM dbo.proponent_intakes WHERE business_name = @param1) AS intakes`,
    [username(sample), businessName(sample)]
  );
  return Number(rows?.[0]?.users) > 0 || Number(rows?.[0]?.intakes) > 0;
}

async function runSeed() {
  await require("../lib/siteSettings").init();
  await Role.ensureSchema();
  await User.ensureSchema();
  await Intake.ensureSchema();
  await Workflow.ensureSchema();
  const lk = await loadLookups();
  const blocked = problems(lk);
  if (blocked.length) throw new Error(`This database isn't ready for the samples:\n  - ${blocked.join("\n  - ")}`);

  const todo = [];
  for (const sample of SAMPLES) if (!(await alreadyThere(sample))) todo.push(sample);
  console.log(`${APPLY ? "ADDING" : "DRY RUN — nothing is written (add --apply)"}: ${todo.length} sample(s), ${SAMPLES.length - todo.length} already there\n`);
  if (!APPLY) {
    for (const s of STAFF) console.log(`  staff  ${s.username}  (${s.role}${s.level === 1 ? " - MANAGER" : ""})`);
    for (const s of todo) console.log(`  + ${businessName(s)}  →  ${STAGE_LABEL[s.stage]}`);
    return;
  }

  const staff = await ensureStaff(lk);
  let added = 0;
  for (const sample of todo) {
    try {
      const { application } = await runSample(sample, SAMPLES.indexOf(sample), lk, staff);
      added += 1;
      console.log(`  + ${application?.application_no || "(no application yet)"}  ${businessName(sample)}  →  ${STAGE_LABEL[sample.stage]}`);
    } catch (error) {
      console.error(`  ! ${businessName(sample)}: stopped — ${error.message || error}`);
      throw new Error("Stopped. Clear the samples with --remove --apply, fix the cause, and run again.");
    }
  }
  // Approve announces the contract in the background; let it finish.
  await new Promise((resolve) => setTimeout(resolve, 3000));
  console.log(`\nAdded ${added}.`);
}

// ---------- remove ----------

const ids = (rows) => rows.map((r) => Number(r.id)).filter(Number.isInteger);
const inList = (list) => (list.length ? list.join(", ") : "NULL");

async function runRemove() {
  const users = await selectData(
    `SELECT u.id, u.username,
            CASE WHEN EXISTS (
              SELECT 1 FROM dbo.user_roles ur INNER JOIN dbo.roles r ON r.id = ur.role_id
              WHERE ur.user_id = u.id AND LOWER(LTRIM(RTRIM(r.name))) = 'proponent'
            ) THEN 1 ELSE 0 END AS is_locator
     FROM dbo.users u
     WHERE u.username LIKE @param0 AND u.email LIKE '%@example.com'`,
    [`${USER_PREFIX}%`]
  );
  const userIds = ids(users);
  const proponents = await selectData(
    `SELECT id, ref_no, business_name FROM dbo.proponents WHERE user_id IN (${inList(ids(users.filter((u) => u.is_locator)))})`
  );
  const proponentIds = ids(proponents);
  const applications = await selectData(`SELECT id, application_no FROM dbo.applications WHERE proponent_id IN (${inList(proponentIds)})`);
  const applicationIds = ids(applications);
  const intakes = await selectData(
    `SELECT id, business_name, letter_path FROM dbo.proponent_intakes
     WHERE application_id IN (${inList(applicationIds)})
        OR (business_name LIKE @param0 AND (created_by IN (${inList(userIds)}) OR assigned_to IN (${inList(userIds)})))`,
    [`%${NAME_SUFFIX}`]
  );

  console.log(
    `${APPLY ? "REMOVING" : "DRY RUN — the delete is rolled back (add --apply)"}: ${users.length} sample account(s), ` +
      `${proponents.length} proponent(s), ${applications.length} application(s), ${intakes.length} New Proponent record(s)\n`
  );
  if (!users.length && !intakes.length) return;

  // Files to delete once the rows are gone.
  const files = new Set(intakes.map((r) => r.letter_path));
  const collect = async (sql) => (await selectData(sql).catch(() => [])).forEach((r) => files.add(r.p));
  await collect(`SELECT storage_path AS p FROM dbo.documents WHERE application_id IN (${inList(applicationIds)})`);
  await collect(`SELECT certificate_path AS p FROM dbo.contracts WHERE application_id IN (${inList(applicationIds)})`);
  await collect(`SELECT certificate_path AS p FROM dbo.permits WHERE proponent_id IN (${inList(proponentIds)})`);
  await collect(`SELECT attachment_path AS p FROM dbo.application_terms WHERE application_id IN (${inList(applicationIds)})`);
  await collect(`SELECT storage_path AS p FROM dbo.proponent_documents WHERE proponent_id IN (${inList(proponentIds)})`);

  // Tables that point at a row through a foreign key, and tables that carry
  // an application_id / proponent_id / user_id column.
  const foreignKeys = await selectData(`
    SELECT OBJECT_NAME(fkc.parent_object_id) AS child, cc.name AS child_col,
           OBJECT_NAME(fkc.referenced_object_id) AS parent, pc.name AS parent_col
    FROM sys.foreign_key_columns fkc
    INNER JOIN sys.columns cc ON cc.object_id = fkc.parent_object_id AND cc.column_id = fkc.parent_column_id
    INNER JOIN sys.columns pc ON pc.object_id = fkc.referenced_object_id AND pc.column_id = fkc.referenced_column_id
  `);
  const tablesWith = async (column) =>
    (
      await selectData(
        `SELECT t.name FROM sys.tables t INNER JOIN sys.columns c ON c.object_id = t.object_id AND c.name = @param0
         WHERE SCHEMA_NAME(t.schema_id) = 'dbo'`,
        [column]
      )
    ).map((r) => r.name);
  const byApplication = await tablesWith("application_id");
  const byProponent = await tablesWith("proponent_id");
  const safe = (name) => {
    if (!/^\w+$/.test(name)) throw new Error(`unexpected name ${name}`);
    return name;
  };

  let deleted = 0;
  class DryRun extends Error {}
  try {
    await runInTransaction(async (tx) => {
      /** Deletes the rows, and first whatever points at them — but only from
       * `within`: the tables that hold a sample's own records. A row anywhere
       * else that points at a sample stops the run (and rolls it all back). */
      const purge = async (table, where, depth = 0) => {
        if (depth > 6) throw new Error(`rows under dbo.${table} are nested too deep to remove safely`);
        for (const fk of foreignKeys) {
          if (fk.parent !== table || fk.child === table || fk.child === "users" || fk.child === "proponents") continue;
          await purge(fk.child, `${safe(fk.child_col)} IN (SELECT ${safe(fk.parent_col)} FROM dbo.${safe(table)} WHERE ${where})`, depth + 1);
        }
        const result = await tx.query(`DELETE FROM dbo.${safe(table)} WHERE ${where}`);
        deleted += Number(result?.rowsAffected?.[0] || 0);
      };

      await purge("proponent_intakes", `id IN (${inList(ids(intakes))})`);
      for (const t of byApplication) if (t !== "applications") await purge(t, `application_id IN (${inList(applicationIds)})`);
      await purge("applications", `id IN (${inList(applicationIds)})`);
      for (const t of byProponent) if (t !== "proponents") await purge(t, `proponent_id IN (${inList(proponentIds)})`);
      await purge("proponents", `id IN (${inList(proponentIds)})`);
      // Accounts last. Only their own rows go with them; anything else that
      // still points at one (real work done with a sample account) stops it.
      for (const t of ["notifications", "user_sessions", "user_roles"]) {
        await tx.query(`IF OBJECT_ID('dbo.${t}', 'U') IS NOT NULL DELETE FROM dbo.${t} WHERE user_id IN (${inList(userIds)})`);
      }
      await tx.query(`DELETE FROM dbo.notifications WHERE created_by IN (${inList(userIds)})`);
      const gone = await tx.query(`DELETE FROM dbo.users WHERE id IN (${inList(userIds)})`);
      deleted += Number(gone?.rowsAffected?.[0] || 0);
      if (!APPLY) throw new DryRun();
    });
  } catch (error) {
    if (!(error instanceof DryRun)) {
      throw new Error(`Nothing was removed — something outside the samples still points at one of them:\n  ${error.message || error}`);
    }
  }

  let removedFiles = 0;
  if (APPLY) {
    for (const stored of files) {
      const abs = stored ? resolveStoredPath(stored) : null;
      if (!abs || !fs.existsSync(abs)) continue;
      fs.rmSync(abs, { force: true });
      removedFiles += 1;
      // Tidy the folders this left empty (never above the storage root).
      for (let dir = path.dirname(abs); dir.startsWith(STORAGE_ROOT + path.sep); dir = path.dirname(dir)) {
        if (fs.readdirSync(dir).length) break;
        fs.rmdirSync(dir);
      }
    }
  }
  for (const u of users) console.log(`  x ${u.username}`);
  console.log(
    `\n${APPLY ? "Removed" : "Would remove"} ${deleted} row(s) in all` +
      (APPLY ? ` and ${removedFiles} file(s).` : `, and ${[...files].filter(Boolean).length} file(s).`)
  );
}

(REMOVE ? runRemove() : runSeed())
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`\nSample workflow failed: ${error.message || error}`);
    process.exit(1);
  });

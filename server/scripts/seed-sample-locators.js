/**
 * Adds 10 made-up Registered Locators to a dev / staging database, so the
 * lists, dashboards and reports have something to show. Each one is an
 * existing locator encoded by hand (the same as Registered Locator → New
 * Locator): profile, lease term, property schedule, stockholders, contact
 * person, signatory, SEC details, financial terms and performance commitment,
 * plus its LEASE-<Ref No> permit so it counts down on Renewal Tracking.
 * The lease terms are spread out on purpose: most valid, two expiring soon,
 * one already expired.
 *
 * Everything is fictional: business names end in "(Sample)", emails are
 * @example.com and the SEC Registration No. starts with "SAMPLE-", which is
 * how this script finds its own rows again. No portal login and no Account
 * Officer is set; assign one on Registered Locator.
 *
 * Never run this on the client's production database.
 *
 * Dry run by default: it does all the work inside the transaction and rolls
 * it back, so the SQL is really tested but nothing is kept. Safe to re-run:
 * a sample whose SEC Registration No. already exists is skipped.
 *
 * Usage (from the server folder, with server/.env pointing at the target DB):
 *   node scripts/seed-sample-locators.js                 # dry run
 *   node scripts/seed-sample-locators.js --apply         # adds them
 *   node scripts/seed-sample-locators.js --remove        # dry run: what would be removed
 *   node scripts/seed-sample-locators.js --remove --apply
 *       # removes the samples; one that got a portal login or an application
 *       # since is kept
 */
const { selectData, runInTransaction } = require("../config/database");
const Proponent = require("../models/Proponent");
const Stockholder = require("../models/Stockholder");
const ContactPerson = require("../models/ContactPerson");
const Signatory = require("../models/Signatory");
const SecRegistration = require("../models/SecRegistration");
const FinancialTerms = require("../models/FinancialTerms");
const Investment = require("../models/Investment");
const ProponentLease = require("../models/ProponentLease");
const Permit = require("../models/Permit");
const { encryptValue } = require("../lib/crypto");

const APPLY = process.argv.includes("--apply");
const REMOVE = process.argv.includes("--remove");
const MARK = "SAMPLE-";

const money = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// industry = Industry Type code, contract = Type of Contract name (File
// Maintenance). One missing on this database is left blank and reported.
// area in sqm, rate in PHP per sqm per month, invest in PHP.
const SAMPLES = [
  { name: "Northfield Aero Components, Inc.", industry: "MF", contract: "LEASE AGREEMENT", start: "2015-03-01", end: "2040-02-29", nationality: "FILIPINO", area: 12000, rate: 65, invest: [450e6, 410e6], staff: [600, 540], owners: [["Northfield Holdings Corp.", "FILIPINO", 60], ["Kansai Aero Parts Co., Ltd.", "JAPANESE", 40]], person: ["Ramon D. Villareal", "President"], activity: "Manufacture of aircraft interior components" },
  { name: "Pampanga Cold Chain Logistics Corp.", industry: "WH", contract: "LEASE AGREEMENT", start: "2020-06-01", end: "2030-05-31", nationality: "FILIPINO", area: 8500, rate: 80, invest: [220e6, 220e6], staff: [180, 175], owners: [["Maria Teresa L. Dizon", "FILIPINO", 55], ["Jose Antonio R. Dizon", "FILIPINO", 45]], person: ["Maria Teresa L. Dizon", "General Manager"], activity: "Cold storage and distribution of perishable goods" },
  { name: "Skybridge MRO Services, Inc.", industry: "MRO", contract: "LEASE AGREEMENT", start: "2018-01-15", end: "2043-01-14", nationality: "SINGAPOREAN", area: 25000, rate: 55, invest: [900e6, 640e6], staff: [850, 610], owners: [["Skybridge Aviation Pte. Ltd.", "SINGAPOREAN", 70], ["Luzon Air Ventures, Inc.", "FILIPINO", 30]], person: ["Daniel K. Tan", "Managing Director"], activity: "Aircraft maintenance, repair and overhaul" },
  { name: "Lakeview Mixed-Use Development Corp.", industry: "MU", contract: "MEMORANDUM OF AGREEMENT (MOA)", start: "2022-09-01", end: "2047-08-31", nationality: "FILIPINO", area: 40000, rate: 45, invest: [1500e6, 380e6], staff: [1200, 240], owners: [["Lakeview Land, Inc.", "FILIPINO", 100]], person: ["Patricia M. Soriano", "Chief Operating Officer"], activity: "Development and operation of a mixed-use commercial estate" },
  { name: "Centro Readymix Batching Corp.", industry: "BP", contract: "SHORT-TERM LEASE AGREEMENT", start: "2026-02-01", end: "2027-01-31", nationality: "FILIPINO", area: 3000, rate: 50, invest: [35e6, 35e6], staff: [45, 42], owners: [["Eduardo P. Manalastas", "FILIPINO", 80], ["Carmela S. Manalastas", "FILIPINO", 20]], person: ["Eduardo P. Manalastas", "President"], activity: "Concrete batching plant" },
  { name: "Apex Freight Hub Philippines, Inc.", industry: "FH", contract: "LEASE AGREEMENT", start: "2017-05-01", end: "2027-04-30", nationality: "AMERICAN", area: 15000, rate: 75, invest: [600e6, 590e6], staff: [420, 400], owners: [["Apex Global Freight LLC", "AMERICAN", 60], ["Central Luzon Cargo Corp.", "FILIPINO", 40]], person: ["Michael J. Harper", "Country Manager"], activity: "Air and land freight consolidation hub" },
  { name: "Metro North Bus Depot Corp.", industry: "BD", contract: "LEASE AGREEMENT", start: "2021-11-01", end: "2026-10-31", nationality: "FILIPINO", area: 6000, rate: 40, invest: [60e6, 48e6], staff: [120, 95], owners: [["Rogelio T. Pangilinan", "FILIPINO", 51], ["Metro North Transit, Inc.", "FILIPINO", 49]], person: ["Rogelio T. Pangilinan", "President"], activity: "Bus depot, terminal and fleet maintenance" },
  { name: "Greenway Parking Solutions, Inc.", industry: "PK", contract: "SHORT-TERM LEASE AGREEMENT", start: "2026-07-01", end: "2028-06-30", nationality: "FILIPINO", area: 4500, rate: 35, invest: [18e6, 12e6], staff: [30, 22], owners: [["Anna Liza C. Fernando", "FILIPINO", 100]], person: ["Anna Liza C. Fernando", "Owner"], activity: "Pay parking facility" },
  { name: "Summit Business Process Center, Inc.", industry: "OS", contract: "LEASE AGREEMENT", start: "2023-04-01", end: "2033-03-31", nationality: "AUSTRALIAN", area: 2200, rate: 650, invest: [140e6, 150e6], staff: [900, 960], owners: [["Summit Outsourcing Pty Ltd", "AUSTRALIAN", 99], ["Victor A. Lim", "FILIPINO", 1]], person: ["Victor A. Lim", "Site Director"], activity: "Business process outsourcing office" },
  { name: "Horizon Precision Manufacturing Ltd.", industry: "MF", contract: "LEASE AGREEMENT", start: "2019-10-01", end: "2044-09-30", nationality: "KOREAN", area: 18000, rate: 60, invest: [750e6, 700e6], staff: [1100, 1020], owners: [["Horizon Precision Co., Ltd.", "KOREAN", 85], ["Clarkview Industrial Partners, Inc.", "FILIPINO", 15]], person: ["Kim Sung-ho", "Plant Director"], activity: "Manufacture of precision metal parts for electronics" },
];

const upper = (v) => String(v || "").replace(/\s+/g, " ").trim().toUpperCase();
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 20);
const secNo = (i) => `${MARK}${String(i + 1).padStart(4, "0")}`;

async function loadLookups() {
  const admin = await selectData(`
    SELECT TOP (1) u.id FROM dbo.users u
    INNER JOIN dbo.user_roles ur ON ur.user_id = u.id
    INNER JOIN dbo.roles r ON r.id = ur.role_id
    WHERE LOWER(LTRIM(RTRIM(r.name))) = 'admin' ORDER BY u.id
  `);
  if (!admin?.[0]?.id) throw new Error("No administrator account found — create one first (scripts/create-admin.js).");
  const industries = new Set((await selectData(`SELECT code FROM dbo.application_types`)).map((r) => upper(r.code)));
  const contractTypes = new Map((await selectData(`SELECT id, name FROM dbo.type_of_contract`)).map((r) => [upper(r.name), r.id]));
  const landUses = await selectData(`SELECT id, name FROM dbo.land_use WHERE is_active = 1 ORDER BY id`).catch(() => []);
  const propertyTypes = (await selectData(`SELECT name FROM dbo.property_type WHERE is_active = 1 ORDER BY id`).catch(() => [])).map((r) => r.name);
  return { adminId: admin[0].id, industries, contractTypes, landUses, propertyTypes };
}

/** Everything one sample needs, in the shapes the models take. */
function build(sample, i, lk) {
  const n = i + 1;
  const mgl = sample.area * sample.rate;
  const landUse = lk.landUses.length ? lk.landUses[i % lk.landUses.length] : null;
  const domain = `${slug(sample.name)}.example.com`;
  const phone = `(045) 555-${String(100 + n).padStart(4, "0")}`;
  const mobile = `0917-555-${String(100 + n).padStart(4, "0")}`;
  const [personName, personTitle] = sample.person;
  const person = { name: personName, designation: personTitle, contact_no: mobile, email: `${slug(personName)}@${domain}` };
  const capital = Math.round(sample.invest[0] / 4);
  const missing = [];
  if (!lk.industries.has(sample.industry)) missing.push(`Industry Type "${sample.industry}"`);
  if (!lk.contractTypes.has(sample.contract)) missing.push(`Type of Contract "${sample.contract}"`);
  return {
    missing,
    registration_no: secNo(i),
    profile: {
      business_name: `${sample.name} (Sample)`,
      registration_type: "SEC",
      registration_no: secNo(i),
      tin: encryptValue(`900-000-${String(n).padStart(3, "0")}-000`),
      address: `Unit ${n}01 Sample Corporate Center, Sample Avenue, Clark Freeport Zone, Pampanga`,
      lease_address: `Lot ${n}, Block ${(i % 4) + 1}, Sample Industrial Estate, Clark Freeport Zone, Pampanga`,
      location: `Near Sample Gate ${(i % 3) + 1}`,
      contact_no: phone,
      ref_code: `${MARK}RC-${String(n).padStart(2, "0")}`,
      nationality: sample.nationality,
      business_activities: sample.activity,
      industry_code: lk.industries.has(sample.industry) ? sample.industry : null,
      contract_type_id: lk.contractTypes.get(sample.contract) ?? null,
      land_use: landUse?.name ?? null,
      land_use_id: landUse?.id ?? null,
      sec_registration_date: `${Number(sample.start.slice(0, 4)) - 1}-06-15`,
      date_signed: sample.start,
      grace_period: i % 2 ? "6 months" : "12 months",
      is_sublease: 0,
      authorized_capital: money(capital * 2),
      authorized_capital_currency: "PHP",
      subscribed_capital: money(capital),
      subscribed_capital_currency: "PHP",
      paid_up_capital: money(capital),
      paid_up_capital_currency: "PHP",
      manual_start_term: sample.start,
      manual_end_term: sample.end,
      created_by: lk.adminId,
    },
    properties: [
      {
        year: sample.start.slice(0, 4),
        date_from: sample.start,
        date_to: sample.end,
        type_of_property: lk.propertyTypes.length ? lk.propertyTypes[i % lk.propertyTypes.length] : "STRUCTURE",
        area_sqm: money(sample.area),
        rate_sqm_mo: money(sample.rate),
        rate_currency: "PHP",
        rate_type: "STANDARD",
      },
    ],
    stockholders: sample.owners.map(([name, nationality, ownership]) => ({
      name,
      nationality,
      subscribed: Math.round((capital * ownership) / 100),
      paid: Math.round((capital * ownership) / 100),
      ownership,
    })),
    contacts: [person],
    signatories: [person],
    sec: {
      sec_company_email: `info@${domain}`,
      sec_company_telephone: phone,
      sec_company_mobile: mobile,
      sec_primary_purpose: sample.activity,
      sec_gis_date: "2026-05-15",
      sec_contact_name: personName,
      sec_contact_email: person.email,
      sec_contact_mobile: mobile,
    },
    financial: {
      advance_lease_payment_months: "2",
      advance_lease_payment_amount: money(mgl),
      advance_lease_payment_currency: "PHP",
      security_deposit_months: "2",
      security_deposit_amount: money(mgl),
      security_deposit_currency: "PHP",
      performance_security_months: "1",
      performance_security_amount: money(mgl),
      performance_security_currency: "PHP",
    },
    investment: {
      investment_commitment: money(sample.invest[0]),
      investment_actual: money(sample.invest[1]),
      employee_commitment: String(sample.staff[0]),
      employee_actual: String(sample.staff[1]),
    },
  };
}

async function createLocator(tx, data, actorId) {
  const refNo = await Proponent.generateLocatorRefNo(tx);
  const cols = Object.keys(data.profile);
  const inserted = await tx.query(
    `INSERT INTO dbo.proponents
       (user_id, ref_no, ${cols.join(", ")}, is_manual_registration, is_active, created_at)
     OUTPUT INSERTED.id
     VALUES (NULL, @param0, ${cols.map((_, i) => `@param${i + 1}`).join(", ")}, 1, 1, GETDATE())`,
    [refNo, ...cols.map((c) => data.profile[c])]
  );
  const id = inserted?.recordset?.[0]?.id;
  if (!id) throw new Error("insert returned no id");

  await ProponentLease.currentLeaseId(id, tx); // its first lease (current), from the row above
  await Proponent.replaceProponentProperties(tx, id, data.properties, actorId);
  await Stockholder.syncForProponent(tx, id, data.stockholders, actorId);
  await ContactPerson.syncForProponent(tx, id, data.contacts, actorId);
  await Signatory.syncForProponent(tx, id, data.signatories, actorId);
  await SecRegistration.upsertForProponent(tx, id, data.sec, actorId);
  await FinancialTerms.upsertForProponent(tx, id, data.financial, actorId);
  await Investment.upsertForProponent(tx, id, data.investment, actorId);
  // The lease term on Renewal Tracking (what syncEncodedLeasePermit does for
  // a locator encoded by hand).
  await tx.query(
    `INSERT INTO dbo.permits
       (proponent_id, application_id, permit_type, permit_no, issuing_authority, issue_date, expiry_date, status, remarks, is_active, created_by, created_at)
     VALUES (@param0, NULL, 'CONTRACT', @param1, 'CIAC', @param2, @param3, 'VALID', 'Lease term encoded on Registered Locator', 1, @param4, SYSUTCDATETIME())`,
    [id, `LEASE-${refNo}`, data.profile.manual_start_term, data.profile.manual_end_term, actorId]
  );
  return refNo;
}

class DryRun extends Error {}

async function runSeed() {
  // Schema first: DDL stays out of the transaction.
  await Proponent.ensureSchema();
  for (const model of [Stockholder, ContactPerson, Signatory, FinancialTerms, Investment, SecRegistration, ProponentLease, Permit]) {
    await model.ensureSchema();
  }
  const lk = await loadLookups();
  const existing = new Set(
    (await selectData(`SELECT registration_no FROM dbo.proponents WHERE registration_no LIKE @param0`, [`${MARK}%`])).map((r) => upper(r.registration_no))
  );
  const plan = SAMPLES.map((s, i) => build(s, i, lk));
  const todo = plan.filter((d) => !existing.has(d.registration_no));

  console.log(`${APPLY ? "ADDING" : "DRY RUN — nothing is kept (add --apply)"}: ${todo.length} sample locator(s), ${plan.length - todo.length} already there\n`);
  const created = [];
  try {
    await runInTransaction(async (tx) => {
      for (const data of todo) {
        const refNo = await createLocator(tx, data, lk.adminId);
        created.push({ refNo, data });
      }
      if (!APPLY) throw new DryRun();
    });
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
  }
  for (const { refNo, data } of created) {
    const p = data.profile;
    console.log(`+ ${refNo}  ${p.business_name}  ${p.manual_start_term} → ${p.manual_end_term}`);
    if (data.missing.length) console.log(`    left blank, not in File Maintenance: ${data.missing.join(", ")}`);
  }
  console.log(
    `\n${APPLY ? "Added" : "Would add"} ${created.length}.${APPLY || !created.length ? "" : " The Ref Nos above are only what this run would have used."}` +
      `\nNo Account Officer is set: assign one on Registered Locator.`
  );
}

async function runRemove() {
  const rows = await selectData(
    `SELECT p.id, p.ref_no, p.business_name, p.user_id,
            (SELECT COUNT(1) FROM dbo.applications a WHERE a.proponent_id = p.id) AS applications,
            (SELECT COUNT(1) FROM dbo.proponents s WHERE s.sublessor_id = p.id) AS sublessees
     FROM dbo.proponents p
     WHERE p.registration_no LIKE @param0 AND p.is_manual_registration = 1
     ORDER BY p.id`,
    [`${MARK}%`]
  );
  console.log(`${APPLY ? "REMOVING" : "DRY RUN — nothing is removed (add --apply)"}: ${rows.length} sample locator(s)\n`);
  const reason = (p) =>
    p.user_id ? "has a portal login" : Number(p.applications) > 0 ? "has an application/renewal" : Number(p.sublessees) > 0 ? "has sub-lessees" : null;
  const kept = rows.filter((p) => reason(p));
  const going = rows.filter((p) => !reason(p));
  for (const p of kept) console.log(`- ${p.ref_no} ${p.business_name}: kept (${reason(p)})`);

  // Every table that hangs off a locator; the list is checked against the
  // database so a table this version doesn't have is skipped.
  const wanted = [
    "proponent_documents", "permits", "stockholder", "contact_person", "signatory", "proponent_financial_terms",
    "proponent_investment", "proponent_investment_years", "proponent_sec_registration", "proponent_properties",
    "proponent_development_milestones", "locator_compliance_documents", "locator_compliance_items",
    "proponent_profile_change_requests", "proponent_extensions", "proponent_leases",
  ];
  const present = new Set(
    (await selectData(
      `SELECT t.name FROM sys.tables t INNER JOIN sys.columns c ON c.object_id = t.object_id AND c.name = 'proponent_id'
       WHERE SCHEMA_NAME(t.schema_id) = 'dbo'`
    )).map((r) => r.name)
  );
  const tables = wanted.filter((t) => present.has(t));
  try {
    await runInTransaction(async (tx) => {
      for (const p of going) {
        for (const t of tables) await tx.query(`DELETE FROM dbo.${t} WHERE proponent_id = @param0`, [p.id]);
        await tx.query(`DELETE FROM dbo.proponents WHERE id = @param0 AND registration_no LIKE @param1`, [p.id, `${MARK}%`]);
      }
      if (!APPLY) throw new DryRun();
    });
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
  }
  for (const p of going) console.log(`x ${p.ref_no} ${p.business_name}`);
  console.log(`\n${APPLY ? "Removed" : "Would remove"} ${going.length}; kept ${kept.length}.`);
}

(REMOVE ? runRemove() : runSeed())
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Sample locators failed:", error.message || error);
    process.exit(1);
  });

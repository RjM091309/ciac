const { selectData, updateSchema, runInTransaction } = require("../config/database");

// Privacy Notice (public page /privacy, edited in Portal Settings → Privacy).
// One row (id = 1) holding the whole notice as JSON: page title, subtitle,
// effective date, intro, an ordered list of sections (heading,
// sub-heading, body) and the DPO contact card. Until an admin saves, the built-in DEFAULT_NOTICE below
// is served — nothing is written on startup.
//
// `version` drives the cookie / privacy consent on the login page
// (src/lib/cookieConsent.ts): a save with "ask everyone to agree again"
// bumps it, and every browser whose consent is older is asked again.

const LIMITS = {
  title: 200,
  subtitle: 300,
  effective_date: 60,
  intro: 5000,
  heading: 200,
  subheading: 300,
  body: 10000,
  sections: 50,
  contact_title: 200,
  contact_details: 2000,
  footer_about: 2000,
  footer_columns: 6,
  column_title: 100,
  column_items: 3000,
};

// CIAC's own Privacy Notice (www.ciac.gov.ph/privacy-notice) as the starting
// point; an administrator adapts it in Portal Settings → Privacy Notice.
const DEFAULT_NOTICE = {
  title: "Privacy Notice",
  subtitle: "",
  effective_date: "",
  intro:
    "The Clark International Airport Corporation (CIAC), as a public organization, is dedicated to upholding the security and privacy of personal data while also fulfilling its duty to encourage openness and the free exchange of ideas. The CIAC strives to ensure compliance with Republic Act No. 10173, also known as the Data Privacy Act (DPA) of 2012, and fully supports it and its implementing rules and regulations.",
  sections: [
    {
      id: "gathering",
      heading: "Gathering of Personal Information",
      subheading: "",
      body:
        "Your submission of feedback, inquiries, or requests (over the phone or through email) results in the manual or electronic collection of the following personal information:\n- Complete Name\n- Email Address",
    },
    {
      id: "analytics",
      heading: "Website Analytics",
      subheading: "",
      body:
        "When you visit our website, the web server makes a record of your visit that includes your IPv4 addresses (and domain names), browser type and configuration, language settings, operating system, and time/duration of the pages visited within the CIAC website. We use the visitor data to maintain and improve our website, such as to determine the optimal screen resolution, which pages have been most frequently visited, etc. to enhance and optimize the website. We do not use and have no intention of using the visitor data to personally identify anyone.",
    },
    {
      id: "utilization",
      heading: "Utilization of Personal Data Gathered",
      subheading: "",
      body:
        "The personal data collected will be used solely for the following purposes:\n- To address and respond to your specific feedback, inquiries, or requests.\n- To facilitate communication between you and the relevant department(s) within our organization.",
    },
    {
      id: "lawful-basis",
      heading: "Lawful Basis for Processing",
      subheading: "",
      body:
        "The processing will be based on:\n- Legitimate interest – To effectively communicate in addressing concerns.\n- Consent – By using this website, providing personal data, or clicking the “Accept” button upon accessing this website.\n- Contractual Necessity – If the inquiry is related to entering into a contract.\n\nWe may also process your data in certain cases allowed under Sections 12 and 13 of the DPA.",
    },
    {
      id: "retention",
      heading: "Storage, Retention, and Disposal",
      subheading: "",
      body:
        "Personal data collected is stored in a secure and safe environment: 1) locked cabinets for paper-based documents; and 2) computers and servers provided and installed by CIAC for digital/electronic files. We will retain your personal data only for as long as necessary to fulfill the purposes outlined in this notice from the date of the last interaction, unless a longer period is required by law. After this period, all digital and physical records will be disposed of through secure means (shredding or permanent deletion) based on CIAC’s Records Disposition Schedule (RDS) aligned with the guidelines of the National Archive of the Philippines (NAP).",
    },
    {
      id: "disclosure",
      heading: "Disclosure and Sharing",
      subheading: "",
      body:
        "We do not share your personal data with third parties, unless:\n- It is necessary to resolve your specific concern (coordinating with another agency).\n- Allowed under Sections 12 and 13 of the DPA.",
    },
    {
      id: "risks",
      heading: "Risks and Safety Procedures",
      subheading: "",
      body:
        "While CIAC is committed to protecting the privacy of its data subjects, it cannot guarantee protection from all types of risks involved in the processing of personal data, which may include unauthorized collection, use, access, or disclosure, among others.\n\nHowever, we implement reasonable and appropriate organizational, physical, and technical security measures to protect your personal data, which include the following, among others:\n- Organizational – Appointment of DPO and other compliances, access policies to both physical and digital infrastructures. Policy on the appropriate use of ICT resources.\n- Physical – Secured office access and monitored storage facilities.\n- Technical – Data encryption, authentication, firewalls, antivirus / antimalware / antiphishing software, account access protocols, and conduct of vulnerability testing.",
    },
    {
      id: "rights",
      heading: "Rights as a Data Subject",
      subheading: "",
      body:
        "Under the DPA, you have the right to:\n1. Be informed that your data is being processed.\n2. Object to the processing of your data.\n3. Access your personal data.\n4. Rectify/Correct any inaccuracies in your data.\n5. Erasure or Blocking of your data when no longer needed.\n6. Data Portability (request a copy of your data in a portable format).\n7. Be indemnified for any damages sustained due to violation of your rights as a data subject.\n\nFile a complaint with the National Privacy Commission (NPC).",
    },
    {
      id: "links",
      heading: "Links to Other Websites",
      subheading: "",
      body:
        "Our website may contain links to other websites that are not owned or controlled by CIAC. Please be aware of the following:\n- We do not have control over, and assume no responsibility for, the content, privacy policies, or practices of any third-party sites or services.\n- Once you click on these links and leave our website, any data you provide to those third parties is governed by their respective privacy notices. We encourage you to read the privacy policy of every website you visit.\n- The inclusion of a link does not imply endorsement or recommendation of the third party’s data processing activities.",
    },
    {
      id: "changes",
      heading: "Changes to the Privacy Notice",
      subheading: "",
      body:
        "This notice shall be reviewed and evaluated as may be necessary as policies within CIAC are updated to remain consistent with the current data privacy best practices.",
    },
    {
      id: "inquiries",
      heading: "Inquiries and Concerns",
      subheading: "",
      body:
        "Please get in touch with our DPO if you have any questions about how your personal information is processed or if you want to exercise your rights as a data subject.",
    },
  ],
  // The contact card at the end of the page. First line of details = the
  // office; phone numbers and emails become links.
  contact_title: "The Data Privacy Officer",
  contact_details:
    "Clark International Airport Corporation\nCIAC Corporate Office Building, Civil Aviation Complex\nClark Freeport Zone, Pampanga 2023\n+63 45 599 2888\nDPO@ciac.gov.ph",
  // The grey footer, as on CIAC's site: a paragraph under the logo, then
  // columns. Column items are one per line, "Label | link" (https:// or a
  // portal path like /privacy); a line without a link shows as plain text.
  footer_about:
    "CIAC is a subsidiary and the premier aviation and land development arm of the BCDA. It is also tasked by the DOTr to exercise oversight functions over the Clark International Airport while managing the 2,367-hectare Clark Aviation Capital, the aviation-centric business capital of the country with a dynamic ecosystem combining aviation, logistics, commerce, and sustainable urban development contributing to national economic progress.",
  footer_columns: [
    {
      id: "business",
      title: "Business",
      bulleted: true,
      items:
        "Gender and Development\nRequest for Quotation\nAll BID Opportunities\nList of Observers\nSummary Steps To Be A Locator\nCLARK AVIATION CAPITAL: 7 FLAGSHIP PROJECTS",
    },
    {
      id: "quick-links",
      title: "Quick Links",
      bulleted: true,
      items:
        "Privacy Notice | /privacy\nFeedback\nCareers\nContact Us\nCIAC Lease Guidelines\nGCG Whistleblowing Portal\nCitizen’s Charter 2026 (1st Ed.)",
    },
    {
      id: "address",
      title: "Clark International Airport Corporation",
      bulleted: false,
      items:
        "Corporate Office Building Civil Aviation Complex Clark Freeport Zone Pampanga, Philippines 2023\n\n(+63) 45 599 - 2888 to 92\n(+63) 45 599 - 2895 to 97\n(+63) 45 499 - 4467 to 68",
    },
  ],
};

async function createSchema() {
  await updateSchema(`
    IF OBJECT_ID('dbo.privacy_notice', 'U') IS NULL
    BEGIN
      CREATE TABLE dbo.privacy_notice (
        id INT NOT NULL CONSTRAINT PK_privacy_notice PRIMARY KEY CONSTRAINT CK_privacy_notice_single CHECK (id = 1),
        content NVARCHAR(MAX) NOT NULL,
        version INT NOT NULL CONSTRAINT DF_privacy_notice_version DEFAULT (1),
        updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_privacy_notice_updated_at DEFAULT (SYSUTCDATETIME()),
        updated_by INT NULL,
        updated_by_username NVARCHAR(100) NULL
      );
    END
  `);
}

// Once per process; cleared on failure so the next call retries.
let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = createSchema().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

// Control characters other than tab / newline (header or rendering tricks).
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function cleanText(value, label, max, { required = false, multiline = false } = {}) {
  let s = value == null ? "" : String(value);
  s = s.replace(/\r\n?/g, "\n");
  if (!multiline) s = s.replace(/\n+/g, " ");
  s = s.trim();
  if (CONTROL_CHARS.test(s)) throw badRequest(`${label} contains characters that aren't allowed.`);
  if (required && !s) throw badRequest(`${label} is required.`);
  if (s.length > max) throw badRequest(`${label} must be ${max} characters or fewer.`);
  return s;
}

/** Validates and normalizes a notice sent by the editor. Throws 400 errors
 * with a message the page can show as-is. */
function normalize(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("Nothing to save.");
  const sectionsIn = Array.isArray(input.sections) ? input.sections : [];
  if (sectionsIn.length > LIMITS.sections) throw badRequest(`A notice can have at most ${LIMITS.sections} sections.`);
  const seen = new Set();
  const sections = sectionsIn.map((raw, i) => {
    const n = i + 1;
    const r = raw && typeof raw === "object" ? raw : {};
    let id = String(r.id || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
    if (!id || seen.has(id)) id = `s${n}-${Math.random().toString(36).slice(2, 8)}`;
    seen.add(id);
    return {
      id,
      heading: cleanText(r.heading, `Section ${n} heading`, LIMITS.heading, { required: true }),
      subheading: cleanText(r.subheading, `Section ${n} sub-heading`, LIMITS.subheading),
      body: cleanText(r.body, `Section ${n} details`, LIMITS.body, { multiline: true }),
    };
  });
  return {
    title: cleanText(input.title, "Page title", LIMITS.title, { required: true }),
    subtitle: cleanText(input.subtitle, "Subtitle", LIMITS.subtitle),
    effective_date: cleanText(input.effective_date, "Effective date", LIMITS.effective_date),
    intro: cleanText(input.intro, "Introduction", LIMITS.intro, { multiline: true }),
    sections,
    contact_title: cleanText(input.contact_title, "Contact card title", LIMITS.contact_title),
    contact_details: cleanText(input.contact_details, "Contact details", LIMITS.contact_details, { multiline: true }),
    footer_about: cleanText(input.footer_about, "Footer text", LIMITS.footer_about, { multiline: true }),
    footer_columns: normalizeColumns(input.footer_columns),
  };
}

// "Label | link": the link must be https:// or a portal path ("/privacy").
function checkItemLinks(items, label) {
  for (const line of items.split("\n")) {
    const bar = line.lastIndexOf("|");
    if (bar < 0) continue;
    const url = line.slice(bar + 1).trim();
    if (url && !/^https:\/\/[^\s]+$/i.test(url) && !/^\/(?!\/)[^\s]*$/.test(url)) {
      throw badRequest(`${label}: "${url}" must be a full https:// link or a portal path such as /privacy.`);
    }
  }
}

function normalizeColumns(input) {
  const list = Array.isArray(input) ? input : [];
  if (list.length > LIMITS.footer_columns) throw badRequest(`The footer can have at most ${LIMITS.footer_columns} columns.`);
  const seen = new Set();
  return list.map((raw, i) => {
    const n = i + 1;
    const r = raw && typeof raw === "object" ? raw : {};
    let id = String(r.id || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
    if (!id || seen.has(id)) id = `c${n}-${Math.random().toString(36).slice(2, 8)}`;
    seen.add(id);
    const items = cleanText(r.items, `Footer column ${n} items`, LIMITS.column_items, { multiline: true });
    checkItemLinks(items, `Footer column ${n}`);
    return {
      id,
      title: cleanText(r.title, `Footer column ${n} title`, LIMITS.column_title),
      bulleted: r.bulleted !== false,
      items,
    };
  });
}

function parseContent(raw) {
  try {
    const parsed = JSON.parse(raw);
    // Saved before the footer was editable: start from the built-in one.
    if (parsed && typeof parsed === "object" && !("footer_columns" in parsed)) {
      parsed.footer_about = DEFAULT_NOTICE.footer_about;
      parsed.footer_columns = DEFAULT_NOTICE.footer_columns;
    }
    return normalize(parsed);
  } catch {
    return DEFAULT_NOTICE;
  }
}

// The version is read on every /api/site-settings/public call, so keep it
// in memory for a short while (refreshed by every get/save on this process).
let cached = null; // { version, updatedAt, at }
const CACHE_MS = 60 * 1000;

function toIso(value) {
  return value ? new Date(value).toISOString() : null;
}

async function get() {
  await ensureSchema();
  const rows = await selectData(
    `SELECT content, version, updated_at, updated_by_username FROM dbo.privacy_notice WHERE id = 1`
  );
  const row = rows?.[0];
  const result = row
    ? {
        content: parseContent(row.content),
        version: Number(row.version) || 1,
        updated_at: toIso(row.updated_at),
        updated_by: row.updated_by_username || null,
        is_default: false,
      }
    : { content: DEFAULT_NOTICE, version: 1, updated_at: null, updated_by: null, is_default: true };
  cached = { version: result.version, updatedAt: result.updated_at, at: Date.now() };
  return result;
}

/** { version, updated_at } for the login page's consent check. */
async function publicInfo() {
  if (cached && Date.now() - cached.at < CACHE_MS) return { version: cached.version, updated_at: cached.updatedAt };
  const r = await get();
  return { version: r.version, updated_at: r.updated_at };
}

/**
 * Saves the whole notice. `expectedUpdatedAt` is the updated_at the editor
 * loaded (null for the built-in default): if someone else saved since, a 409
 * is thrown instead of overwriting their work. `bumpVersion` asks everyone to
 * agree again. Resolves { before, after } (the get() shape).
 */
async function save(input, { actorId, actorUsername, expectedUpdatedAt = null, bumpVersion = false } = {}) {
  const content = normalize(input);
  const before = await get();
  await runInTransaction(async ({ query }) => {
    const current = await query(
      `SELECT version, updated_at FROM dbo.privacy_notice WITH (UPDLOCK, HOLDLOCK) WHERE id = 1`
    );
    const row = current.recordset?.[0];
    const currentAt = row ? toIso(row.updated_at) : null;
    if ((expectedUpdatedAt || null) !== currentAt) {
      const error = new Error("Someone else saved the privacy notice while you were editing. Reload it, then make your changes again.");
      error.status = 409;
      throw error;
    }
    const version = (row ? Number(row.version) || 1 : 1) + (bumpVersion ? 1 : 0);
    const params = [JSON.stringify(content), version, actorId ?? null, actorUsername ?? null];
    if (row) {
      await query(
        `UPDATE dbo.privacy_notice
            SET content = @param0, version = @param1, updated_at = SYSUTCDATETIME(),
                updated_by = @param2, updated_by_username = @param3
          WHERE id = 1`,
        params
      );
    } else {
      await query(
        `INSERT INTO dbo.privacy_notice (id, content, version, updated_by, updated_by_username)
         VALUES (1, @param0, @param1, @param2, @param3)`,
        params
      );
    }
  });
  const after = await get();
  return { before, after };
}

module.exports = { DEFAULT_NOTICE, LIMITS, get, publicInfo, save, normalize };

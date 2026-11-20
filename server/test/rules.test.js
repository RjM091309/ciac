// Business rules and security helpers that don't need a database.
require("./helpers/fakeDb");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { roleAbbrev, splitName, formalName, displayName } = require("../lib/staffName");
const { partyWord } = require("../lib/party");
const { publicErrorMessage, GENERIC_MESSAGE } = require("../lib/httpError");
const { contentMatchesType } = require("../lib/uploadCheck");
const { resolveStoredPath, contentDisposition, STORAGE_ROOT } = require("../lib/fileStorage");
const { csrfGuard } = require("../middleware/m_csrf");
const { encryptValue, decryptValue } = require("../lib/crypto");
const { diffChanges } = require("../lib/auditDiff");
const { formatLeaseTerm } = require("../models/Proponent");

// ---- staff names ("AO - Jane_IP") -----------------------------------------------
test("roleAbbrev: initials of a multi-word role, else the word", () => {
  assert.equal(roleAbbrev("ACCOUNT OFFICER"), "AO");
  assert.equal(roleAbbrev("account officer"), "AO");
  assert.equal(roleAbbrev("BDO"), "BDO");
  assert.equal(roleAbbrev("admin"), "ADMIN");
  assert.equal(roleAbbrev(""), "");
});

test("displayName / formalName build the label and the formal name", () => {
  const jane = { first: "Jane", middle: "Isidro", last: "Pineda" };
  assert.equal(displayName(jane, "ACCOUNT OFFICER"), "AO - Jane_IP");
  assert.equal(displayName(jane, "BDO"), "BDO - Jane_IP");
  assert.equal(formalName(jane), "Jane I. Pineda");
  assert.equal(displayName({ first: "Jane", middle: "", last: "Pineda" }, "BDO"), "BDO - Jane_P");
  assert.equal(formalName({ first: " Jane ", middle: "", last: "Pineda" }), "Jane Pineda");
});

test("splitName: first word / middle words / last word", () => {
  assert.deepEqual(splitName("Jane Isidro Pineda"), { first: "Jane", middle: "Isidro", last: "Pineda" });
  assert.deepEqual(splitName("Juan Dela Cruz Santos"), { first: "Juan", middle: "Dela Cruz", last: "Santos" });
  assert.deepEqual(splitName("Cher"), { first: "Cher", middle: "", last: "" });
  assert.deepEqual(splitName("  "), { first: "", middle: "", last: "" });
});

// ---- proponent vs locator -----------------------------------------------------------
test("partyWord: new application = proponent, renewal = locator", () => {
  assert.equal(partyWord(0), "proponent");
  assert.equal(partyWord(false), "proponent");
  assert.equal(partyWord(1), "locator");
  assert.equal(partyWord("1"), "locator");
});

// ---- lease term -------------------------------------------------------------------
test("formatLeaseTerm counts the End Term day (Feb 26, 2004 → Feb 25, 2029 = 25Y-0M-0D)", () => {
  assert.equal(formatLeaseTerm("2004-02-26", "2029-02-25"), "25Y-0M-0D");
  assert.equal(formatLeaseTerm("2024-01-01", "2024-12-31"), "1Y-0M-0D");
  assert.equal(formatLeaseTerm("2024-01-01", "2024-01-01"), "0Y-0M-1D");
  assert.equal(formatLeaseTerm("2024-01-15", "2025-03-20"), "1Y-2M-6D");
});

test("formatLeaseTerm: a day-31 start clamps to the month's end; no negative days", () => {
  // One month from Jan 31 lands on the last day of February (clamped), and
  // the End Term day counts, so ending the day before is a whole month.
  assert.equal(formatLeaseTerm("2024-01-31", "2024-02-28"), "0Y-1M-0D"); // leap year
  assert.equal(formatLeaseTerm("2023-01-31", "2023-02-27"), "0Y-1M-0D");
  assert.equal(formatLeaseTerm("2024-01-31", "2024-02-20"), "0Y-0M-21D");
  assert.equal(formatLeaseTerm("2024-01-31", "2024-03-30"), "0Y-2M-0D");
});

test("formatLeaseTerm: missing, invalid or reversed dates → null", () => {
  assert.equal(formatLeaseTerm(null, "2029-02-25"), null);
  assert.equal(formatLeaseTerm("2024-01-01", ""), null);
  assert.equal(formatLeaseTerm("not a date", "2029-02-25"), null);
  assert.equal(formatLeaseTerm("2029-02-25", "2004-02-26"), null);
});

// ---- error messages never leak internals ----------------------------------------------
test("publicErrorMessage: plain validation errors and 4xx reach the client", () => {
  assert.equal(publicErrorMessage(new Error("Ref. Code is already used")), "Ref. Code is already used");
  assert.equal(publicErrorMessage(Object.assign(new Error("Not yours"), { status: 403 })), "Not yours");
});

test("publicErrorMessage: DB, system and runtime errors become the generic message", () => {
  const dbError = Object.assign(new Error("Invalid column name 'secret_col'"), { name: "RequestError", number: 207 });
  assert.equal(publicErrorMessage(dbError), GENERIC_MESSAGE);
  assert.equal(publicErrorMessage(Object.assign(new Error("ENOENT: /srv/x"), { code: "ENOENT" })), GENERIC_MESSAGE);
  assert.equal(publicErrorMessage(new TypeError("Cannot read properties of undefined")), GENERIC_MESSAGE);
  assert.equal(publicErrorMessage("a string"), GENERIC_MESSAGE);
  assert.equal(publicErrorMessage(null), GENERIC_MESSAGE);
  assert.equal(publicErrorMessage(Object.assign(new Error("x"), { status: 500, code: "E" })), GENERIC_MESSAGE);
});

// ---- uploads: the bytes must match the declared type ----------------------------------
test("contentMatchesType: real signatures pass, a renamed file fails", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ciac-test-"));
  const write = (name, bytes) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, Buffer.from(bytes));
    return p;
  };
  try {
    const pdf = write("a.pdf", [...Buffer.from("%PDF-1.7\n")]);
    const png = write("a.png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const jpg = write("a.jpg", [0xff, 0xd8, 0xff, 0xe0]);
    const exe = write("evil.pdf", [0x4d, 0x5a, 0x90, 0x00]); // "MZ" executable named .pdf
    const html = write("x.png", [...Buffer.from("<script>alert(1)</script>")]);
    assert.equal(contentMatchesType(pdf, "application/pdf"), true);
    assert.equal(contentMatchesType(png, "image/png"), true);
    assert.equal(contentMatchesType(jpg, "image/jpeg"), true);
    assert.equal(contentMatchesType(exe, "application/pdf"), false);
    assert.equal(contentMatchesType(html, "image/png"), false);
    assert.equal(contentMatchesType(pdf, "image/svg+xml"), false, "a type with no signature is refused");
    assert.equal(contentMatchesType(path.join(dir, "missing"), "application/pdf"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- stored paths can't escape the uploads folder --------------------------------------
test("resolveStoredPath: inside STORAGE_ROOT only", () => {
  assert.equal(resolveStoredPath("locators/LOC-1/APP-1/x.pdf"), path.join(STORAGE_ROOT, "locators/LOC-1/APP-1/x.pdf"));
  assert.equal(resolveStoredPath("../../.env"), null);
  assert.equal(resolveStoredPath("locators/../../server/.env"), null);
  assert.equal(resolveStoredPath("/etc/passwd"), null);
  assert.equal(resolveStoredPath(path.dirname(STORAGE_ROOT) + "/uploads-other/x"), null, "a sibling folder with the same prefix");
  assert.equal(resolveStoredPath(""), null);
  assert.equal(resolveStoredPath(null), null);
});

test("contentDisposition: no header injection; non-Latin-1 names use filename*", () => {
  assert.equal(contentDisposition("attachment", "Permit.pdf"), 'attachment; filename="Permit.pdf"');
  const injected = contentDisposition("attachment", 'a"\r\nSet-Cookie: x=1.pdf');
  assert.ok(!/[\r\n]/.test(injected));
  assert.ok(!injected.slice('attachment; filename="'.length, -1).includes('"'));
  const unicode = contentDisposition("inline", "Ñiño Permit.pdf");
  assert.match(unicode, /^inline; filename="_i_o Permit\.pdf"; filename\*=UTF-8''/);
});

// ---- CSRF: mutating /api calls from another origin are refused ----------------------------
test("csrfGuard: blocks a foreign Origin on POST/PUT/PATCH/DELETE to /api", () => {
  const guard = csrfGuard(["https://bridge.example.ph"]);
  const call = (method, origin, p = "/api/users") => {
    let status = null;
    let passed = false;
    const req = { method, path: p, get: (h) => (h.toLowerCase() === "origin" ? origin : undefined) };
    const res = {
      status(c) {
        status = c;
        return this;
      },
      json() {
        return this;
      },
    };
    guard(req, res, () => {
      passed = true;
    });
    return passed ? "next" : status;
  };
  assert.equal(call("POST", "https://evil.example"), 403);
  assert.equal(call("DELETE", "https://evil.example"), 403);
  assert.equal(call("POST", "https://bridge.example.ph"), "next");
  assert.equal(call("POST", "https://bridge.example.ph/"), "next", "trailing slash");
  assert.equal(call("GET", "https://evil.example"), "next", "reads aren't state changes");
  assert.equal(call("POST", "https://evil.example", "/not-api"), "next");
});

// ---- encryption of stored secrets ----------------------------------------------------------
test("encryptValue/decryptValue: round trip, random IV, tamper-safe", () => {
  const a = encryptValue("123-456-789-000");
  const b = encryptValue("123-456-789-000");
  assert.match(a, /^enc:v1:/);
  assert.notEqual(a, b, "a fresh IV every time");
  assert.equal(decryptValue(a), "123-456-789-000");
  assert.equal(decryptValue("plain legacy value"), "plain legacy value");
  assert.equal(encryptValue(""), "");
  assert.equal(encryptValue(null), null);
  const tampered = a.slice(0, -4) + (a.endsWith("AAAA") ? "BBBB" : "AAAA");
  assert.notEqual(decryptValue(tampered), "123-456-789-000");
});

// ---- audit diffs never record secrets ------------------------------------------------------
test("diffChanges: secrets are masked, bookkeeping fields ignored", () => {
  const changes = diffChanges(
    { password: "old", tin: "111", full_name: "A", updated_at: "x" },
    { password: "new", tin: "222", full_name: "B", updated_at: "y" }
  );
  const byField = Object.fromEntries(changes.map((c) => [c.field, c]));
  assert.deepEqual(Object.keys(byField).sort(), ["full_name", "password", "tin"]);
  assert.equal(byField.password.masked, true);
  assert.equal(byField.tin.masked, true);
  assert.ok(!JSON.stringify(changes).includes("new"), "no secret value in the diff");
  assert.ok(!JSON.stringify(changes).includes("222"));
});

// ---- email: no address on file is not an SMTP failure --------------------------------------
test("sendMail: no recipient → NO_RECIPIENT, no send attempt and no admin alert", async () => {
  const { sendMail } = require("../lib/mailer");
  const systemAlerts = require("../lib/systemAlerts");
  const original = systemAlerts.alertAdmins;
  const warn = console.warn;
  let alerted = false;
  systemAlerts.alertAdmins = async () => {
    alerted = true;
  };
  console.warn = () => {};
  try {
    for (const to of ["", "   ", null, undefined, [], [""]]) {
      const result = await sendMail({ to, subject: "Test", text: "x" });
      assert.deepEqual(result, { sent: false, reason: "NO_RECIPIENT" }, `to=${JSON.stringify(to)}`);
    }
    assert.equal(alerted, false);
  } finally {
    systemAlerts.alertAdmins = original;
    console.warn = warn;
  }
});

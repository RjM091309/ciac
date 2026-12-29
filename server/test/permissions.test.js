// Access-control rules, run through the real guards (m_auth.js →
// Role → ControlPanelPermission → AssessmentEvaluation.isManager) with the
// database answered by an in-memory permission table.
const fakeDb = require("./helpers/fakeDb");
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const cache = require("../config/cache");
const {
  requireRole,
  requireMenuAccess,
  requireApprovalAccess,
  checkMenuAllowed,
} = require("../middleware/m_auth");
const { departmentOf, blockedByLevel, aoLevel2Id } = require("../lib/departments");

// ---- a small Control Panel ---------------------------------------------------
const ROLES = { admin: 1, proponent: 2, bdo: 3, "account officer": 4, viewer: 5 };
let sidebar; // roleId → { menuKey: enabled }
let crud; // roleId → { menuKey: { add, edit, delete } }
let levels; // userId → assessment_level

function world() {
  sidebar = {
    [ROLES.proponent]: { "me:applications": 1, "assessment:queue": 1 }, // a stray staff row
    [ROLES.bdo]: { "assessment:queue": 1, "applications:proponent-intake": 1, "settings:users": 1 },
    [ROLES["account officer"]]: { "applications:renewals": 1, "approval:queue": 1, "compliance:permits": 0 },
    // Old rows for admin-only pages: must never count.
    [ROLES.viewer]: { "reports:analytics": 1, "settings:control-panel": 1, "settings:audit-log": 1, "settings:portal": 1 },
  };
  crud = {
    [ROLES.proponent]: { "assessment:queue": { add: 1, edit: 1, delete: 1 } },
    [ROLES.bdo]: { "assessment:queue": { add: 1, edit: 1, delete: 0 } },
    [ROLES["account officer"]]: {
      "approval:queue": { add: 0, edit: 1, delete: 0 },
      // Menu turned off, old Edit flag left behind: must not grant edit.
      "compliance:permits": { add: 1, edit: 1, delete: 1 },
    },
    [ROLES.viewer]: {},
  };
  levels = { 10: 1, 11: 2, 20: 1, 21: 2 };
}

function handler(q, p) {
  if (/FROM roles WHERE LOWER\(name\) = LOWER\(@param0\)/i.test(q)) {
    const id = ROLES[String(p[0]).toLowerCase()];
    return id ? [{ id }] : [];
  }
  if (/FROM role_sidebar_menu_permissions WHERE role_id = @param0/i.test(q)) {
    return Object.entries(sidebar[p[0]] || {}).map(([menu_key, is_enabled]) => ({ role_id: p[0], menu_key, is_enabled }));
  }
  if (/FROM role_menu_crud_permissions WHERE role_id = @param0/i.test(q)) {
    return Object.entries(crud[p[0]] || {}).map(([menu_key, f]) => ({
      role_id: p[0],
      menu_key,
      can_add: f.add,
      can_edit: f.edit,
      can_delete: f.delete,
    }));
  }
  if (/SELECT TOP \(1\) assessment_level FROM dbo\.users WHERE id = @param0/i.test(q)) {
    return levels[p[0]] ? [{ assessment_level: levels[p[0]] }] : [];
  }
  return undefined;
}

beforeEach(() => {
  fakeDb.reset();
  cache.flushAll();
  world();
  fakeDb.handler = handler;
});

// ---- running a guard like Express would --------------------------------------
async function run(guard, user) {
  const req = { user, originalUrl: "/api/test", path: "/api/test" };
  let status = null;
  let passed = false;
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json() {
      return this;
    },
  };
  await guard(req, res, () => {
    passed = true;
  });
  return passed ? "next" : status;
}

const bdo1 = { id: 10, role: "BDO" };
const bdo2 = { id: 11, role: "BDO" };
const ao1 = { id: 20, role: "ACCOUNT OFFICER" };
const ao2 = { id: 21, role: "ACCOUNT OFFICER" };
const admin = { id: 1, role: "admin" };
const locator = { id: 30, role: "proponent" };
const viewer = { id: 40, role: "VIEWER" };

// ---- requireRole ---------------------------------------------------------------
test("requireRole: signed out → 401, wrong role → 403, right role (any case) → next", async () => {
  const guard = requireRole("admin");
  assert.equal(await run(guard, undefined), 401);
  assert.equal(await run(guard, bdo1), 403);
  assert.equal(await run(guard, { id: 1, role: "Admin" }), "next");
});

// ---- requireMenuAccess ----------------------------------------------------------
test("requireMenuAccess: signed out → 401", async () => {
  assert.equal(await run(requireMenuAccess("assessment:queue"), undefined), 401);
});

test("requireMenuAccess: admin bypasses every menu without a DB lookup", async () => {
  assert.equal(await run(requireMenuAccess("settings:control-panel", "delete"), admin), "next");
  assert.equal(fakeDb.queries.length, 0);
});

test("requireMenuAccess: the Locator role never gets a staff menu, even with a saved row", async () => {
  assert.equal(await run(requireMenuAccess("assessment:queue", "view"), locator), 403);
  assert.equal(await run(requireMenuAccess("assessment:queue", "edit"), locator), 403);
});

test("requireMenuAccess: view follows the sidebar row", async () => {
  assert.equal(await run(requireMenuAccess("assessment:queue", "view"), bdo2), "next");
  assert.equal(await run(requireMenuAccess("approval:queue", "view"), bdo2), 403);
});

test("requireMenuAccess: no saved row → denied (fail closed)", async () => {
  assert.equal(await run(requireMenuAccess("settings:audit-log", "view"), viewer), 403);
  assert.equal(await run(requireMenuAccess("reports:analytics", "edit"), viewer), 403);
});

test("admin-only menus are never a role's, even with a saved row", async () => {
  for (const key of ["settings:control-panel", "settings:audit-log", "settings:portal"]) {
    assert.equal(await run(requireMenuAccess(key, "view"), viewer), 403, key);
    assert.equal(await run(requireMenuAccess(key, "view"), admin), "next", key);
  }
  const ControlPanelPermission = require("../models/ControlPanelPermission");
  const keys = (await ControlPanelPermission.getSidebarPermissions(ROLES.viewer)).map((r) => r.menu_key);
  assert.deepEqual(keys, ["reports:analytics"]);
});

test("requireMenuAccess: add/edit/delete follow the CRUD flags", async () => {
  assert.equal(await run(requireMenuAccess("assessment:queue", "edit"), bdo2), "next");
  assert.equal(await run(requireMenuAccess("assessment:queue", "delete"), bdo2), 403);
});

test("requireMenuAccess: a menu turned off keeps no Add/Edit/Delete through old flags", async () => {
  assert.equal(await run(requireMenuAccess("compliance:permits", "view"), ao2), 403);
  assert.equal(await run(requireMenuAccess("compliance:permits", "edit"), ao2), 403);
});

test("requireMenuAccess: unknown or inactive role → 403", async () => {
  assert.equal(await run(requireMenuAccess("assessment:queue"), { id: 50, role: "GHOST" }), 403);
});

test("requireMenuAccess: a DB failure is a 500, never a pass", async () => {
  fakeDb.handler = () => {
    throw new Error("connection lost");
  };
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal(await run(requireMenuAccess("assessment:queue"), bdo2), 500);
  } finally {
    console.error = original;
  }
});

// ---- requireApprovalAccess (For Approval panel) ----------------------------------
test("requireApprovalAccess: approval:queue opens it", async () => {
  assert.equal(await run(requireApprovalAccess("view"), ao2), "next");
  assert.equal(await run(requireApprovalAccess("edit"), ao2), "next");
});

test("requireApprovalAccess: a BDO Manager (Level 1) gets in through assessment:queue", async () => {
  assert.equal(await run(requireApprovalAccess("edit"), bdo1), "next");
});

test("requireApprovalAccess: a BDO evaluator (Level 2) does not", async () => {
  assert.equal(await run(requireApprovalAccess("view"), bdo2), 403);
});

test("requireApprovalAccess: the Locator role and other roles are refused", async () => {
  assert.equal(await run(requireApprovalAccess("view"), locator), 403);
  assert.equal(await run(requireApprovalAccess("view"), viewer), 403);
});

// ---- departments & levels --------------------------------------------------------
test("departmentOf: admin / bdo (assessment:queue) / ao (renewals or approval) / none", async () => {
  assert.equal(await departmentOf(admin), "admin");
  assert.equal(await departmentOf(bdo2), "bdo");
  assert.equal(await departmentOf(ao2), "ao");
  assert.equal(await departmentOf(viewer), null);
  assert.equal(await departmentOf(locator), null);
  assert.equal(await departmentOf({}), null);
});

test("Level-1-only menus (settings:users) are blocked for Level 2 only", async () => {
  assert.equal(await blockedByLevel(bdo2, "settings:users"), true);
  assert.equal(await blockedByLevel(bdo1, "settings:users"), false);
  assert.equal(await blockedByLevel(ao2, "settings:users"), true);
  assert.equal(await blockedByLevel(admin, "settings:users"), false);
  assert.equal(await blockedByLevel(bdo2, "assessment:queue"), false);
});

test("aoLevel2Id: only a Level 2 Account Officer is scoped to their own locators", async () => {
  assert.equal(await aoLevel2Id(ao2), 21);
  assert.equal(await aoLevel2Id(ao1), null);
  assert.equal(await aoLevel2Id(bdo2), null);
  assert.equal(await aoLevel2Id(admin), null);
});

test("checkMenuAllowed: proponent false for staff menus; admin true", async () => {
  assert.equal(await checkMenuAllowed("proponent", "assessment:queue", "view"), false);
  assert.equal(await checkMenuAllowed("admin", "anything", "delete"), true);
});

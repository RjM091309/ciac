// Replaces config/database.js for the tests, so nothing ever reaches a real
// SQL Server (config/database.js loads server/.env, which points at the
// shared dev DB). Require this file FIRST in every test file, before any
// app module.
//
// Each test sets `fakeDb.handler = (query, params) => rows`; any query the
// handler doesn't answer (returns undefined) fails the test loudly instead of
// silently returning nothing. Schema DDL (updateSchema) is a no-op.
const path = require("path");

const dbPath = path.join(__dirname, "..", "..", "config", "database.js");

const fakeDb = {
  /** @type {(query: string, params: unknown[]) => unknown[] | undefined} */
  handler: null,
  queries: [],
  reset() {
    this.handler = null;
    this.queries = [];
  },
};

function answer(query, params = []) {
  const text = String(query).replace(/\s+/g, " ").trim();
  fakeDb.queries.push({ query: text, params });
  const rows = fakeDb.handler ? fakeDb.handler(text, params) : undefined;
  if (rows === undefined) {
    throw new Error(`Unexpected query in test (no fake answer): ${text.slice(0, 160)}`);
  }
  return rows;
}

const exportsFake = {
  getDbConfig: () => ({}),
  sql: {},
  initializeDatabase: async () => null,
  getConnection: async () => {
    throw new Error("No database in tests");
  },
  selectData: async (q, p) => answer(q, p),
  insertData: async (q, p) => answer(q, p),
  updateData: async (q, p) => answer(q, p),
  updateSchema: async () => undefined,
  runInTransaction: async (work) => work({ query: async (q, p) => ({ recordset: answer(q, p) }) }),
};

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: exportsFake,
};

// Secrets the modules under test expect; never real ones.
process.env.JWT_SECRET = "test-only-jwt-secret";
process.env.APP_ENC_KEY = "test-only-enc-key";

module.exports = fakeDb;

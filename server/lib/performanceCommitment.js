// Dashboard "Performance Commitment" widget: how far the Registered Locators
// are delivering what they committed — investment (actual vs committed, PHP),
// employees (actual vs committed headcount) and compliance (locators with
// every active compliance requirement Complied).
//
// Figures come from each locator's overall Performance Commitment
// (dbo.proponent_investment — kept in step with the per-year table:
// investment = the years' sum, employees = the highest year). A ratio only
// counts locators that have a commitment, so a locator with no figures yet
// doesn't pull the percentage down. Amounts written in dollars are left out
// (they can't be added to pesos).
const { selectData } = require("../config/database");
const { parseMoney, USD_TEXT } = require("../models/Report");

const inv = (metric, field) =>
  `(SELECT TOP (1) NULLIF(LTRIM(RTRIM(i.${field})), '') FROM dbo.proponent_investment i
    WHERE i.proponent_id = p.id AND i.metric_type = '${metric}' AND i.is_active = 1 ORDER BY i.id DESC)`;

/** `proponentIds` (a Set) limits it to those locators — a Level 2 Account Officer's own. */
async function performanceCommitment(proponentIds = null) {
  const ids = proponentIds ? [...proponentIds].map(Number).filter(Number.isFinite) : null;
  if (ids && !ids.length) return empty();
  const scope = ids ? `AND p.id IN (${ids.join(",")})` : "";

  const rows = await selectData(
    `SELECT p.id,
       ${inv("INVESTMENT", "commitment")} AS inv_c, ${inv("INVESTMENT", "actual")} AS inv_a,
       ${inv("EMPLOYEE_COUNT", "commitment")} AS emp_c, ${inv("EMPLOYEE_COUNT", "actual")} AS emp_a
     FROM dbo.proponents p
     WHERE p.is_active = 1 AND (p.account_officer_id IS NOT NULL OR p.is_manual_registration = 1) ${scope}`
  );

  const investment = { committed: 0, actual: 0, locators: 0 };
  const employees = { committed: 0, actual: 0, locators: 0 };
  for (const r of rows) {
    const usd = USD_TEXT.test(String(r.inv_c || "")) || USD_TEXT.test(String(r.inv_a || ""));
    const ic = usd ? null : parseMoney(r.inv_c);
    if (ic) {
      investment.committed += ic;
      investment.actual += parseMoney(r.inv_a) || 0;
      investment.locators += 1;
    }
    const ec = parseMoney(r.emp_c);
    if (ec) {
      employees.committed += ec;
      employees.actual += parseMoney(r.emp_a) || 0;
      employees.locators += 1;
    }
  }

  // Compliant = every active compliance requirement Complied (or marked Not
  // applicable for that locator) — the same rule as the "COMPLIANT" label.
  let compliant = 0;
  try {
    const [c] = await selectData(
      `SELECT COUNT(1) AS n FROM dbo.proponents p
       WHERE p.is_active = 1 AND (p.account_officer_id IS NOT NULL OR p.is_manual_registration = 1) ${scope}
         AND EXISTS (SELECT 1 FROM dbo.compliance_requirements cr WHERE cr.is_active = 1)
         AND NOT EXISTS (
           SELECT 1 FROM dbo.compliance_requirements cr
           WHERE cr.is_active = 1
             AND NOT EXISTS (
               SELECT 1 FROM dbo.locator_compliance_items li
               WHERE li.proponent_id = p.id AND li.item_code = cr.code
                 AND (li.status = 'COMPLIED' OR ISNULL(li.applicability, 'REQUIRED') <> 'REQUIRED')
             )
         )`
    );
    compliant = Number(c?.n || 0);
  } catch {
    compliant = 0; // compliance tables not there yet (fresh DB)
  }

  return {
    locators: rows.length,
    investment,
    employees,
    compliance: { compliant, total: rows.length },
  };
}

function empty() {
  return {
    locators: 0,
    investment: { committed: 0, actual: 0, locators: 0 },
    employees: { committed: 0, actual: 0, locators: 0 },
    compliance: { compliant: 0, total: 0 },
  };
}

module.exports = { performanceCommitment };

const express = require("express");
const { isAuthenticated } = require("../middleware/m_auth");

const router = express.Router();

// Public
router.get("/authentication/signin", (req, res) => {
  const frontend = process.env.FRONTEND_URL;
  if (frontend) return res.redirect(String(frontend).replace(/\/+$/, "") + "/");
  return res.status(404).send("Not found");
});

router.get("/", (req, res) => {
  const frontend = process.env.FRONTEND_URL;
  if (frontend) return res.redirect(String(frontend).replace(/\/+$/, "") + "/");
  return res.status(200).json({ success: true, message: "CIAC API server is running" });
});

// Protected
router.get("/dashboard", isAuthenticated, (req, res) => {
  const frontend = process.env.FRONTEND_URL;
  if (frontend) return res.redirect(String(frontend).replace(/\/+$/, "") + "/dashboard");
  return res.status(404).send("Not found");
});

module.exports = function pageRouter(app) {
  app.use("/api/auth", require("./r_auth"));
  app.use("/api/users", require("./r_users"));
  app.use("/api/intakes", require("./r_intakes"));
  app.use("/api/profile", require("./r_profile"));
  app.use("/api/roles", require("./r_roles"));
  app.use("/api/proponents", require("./r_proponents"));
  app.use("/api/applications", require("./r_applications"));
  app.use("/api/assessments", require("./r_assessments"));
  app.use("/api/approvals", require("./r_approvals"));
  app.use("/api/inspections", require("./r_inspections"));
  app.use("/api/notifications", require("./r_notifications"));
  app.use("/api/requirements", require("./r_requirements"));
  app.use("/api/requirement-categories", require("./r_requirement_categories"));
  app.use("/api/compliance-requirements", require("./r_compliance_requirements"));
  app.use("/api/application-types", require("./r_application_types"));
  app.use("/api/account-officers", require("./r_account_officers"));
  app.use("/api/departments", require("./r_departments"));
  app.use("/api/type-of-contract", require("./r_type_of_contract"));
  app.use("/api/building", require("./r_building"));
  app.use("/api/land-use", require("./r_land_use"));
  app.use("/api/property-types", require("./r_property_types"));
  app.use("/api/control-panel", require("./r_control_panel"));
  app.use("/api/dashboard", require("./r_dashboard"));
  app.use("/api/quick-tasks", require("./r_quick_tasks"));
  app.use("/api/audit-logs", require("./r_audit_logs"));
  app.use("/api/site-settings", require("./r_site_settings"));
  app.use("/api/privacy-notice", require("./r_privacy_notice"));
  app.use("/api/documents", require("./r_documents"));
  app.use("/api/permits", require("./r_permits"));
  app.use("/api/reports", require("./r_reports"));
  app.use("/api/search", require("./r_search"));
  app.use("/", router);
};


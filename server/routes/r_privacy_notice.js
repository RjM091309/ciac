const express = require("express");
const { rateLimit } = require("express-rate-limit");
const router = express.Router();
const controller = require("../controller/c_privacy_notice");
const { requireRole } = require("../middleware/m_auth");

// Privacy Notice.
// Public — the /privacy page and the login page's consent notice are read
// before anyone signs in.
router.get("/", controller.getPublic);

// Editing: administrators only, like the rest of Portal Settings.
router.use(requireRole("admin"));

const saveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many saves. Please try again later." },
});

router.get("/admin", controller.getAdmin);
router.put("/", saveLimiter, controller.update);

module.exports = router;

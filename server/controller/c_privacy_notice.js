const PrivacyNotice = require("../models/PrivacyNotice");
const AuditLog = require("../models/AuditLog");
const { publicErrorMessage } = require("../lib/httpError");
const { publishToAll } = require("../lib/notificationStream");

// Privacy Notice: the public /privacy page reads it, administrators edit it
// in Portal Settings → Privacy (r_privacy_notice.js).

function serverError(res, label, error) {
  console.error(`${label} error:`, error);
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
  return res.status(status).json({ success: false, message: publicErrorMessage(error) });
}

exports.getPublic = async (req, res) => {
  res.set("Cache-Control", "no-cache");
  try {
    const notice = await PrivacyNotice.get();
    return res.json({
      success: true,
      data: { content: notice.content, version: notice.version, updated_at: notice.updated_at },
    });
  } catch (error) {
    // DB down: the built-in notice still renders.
    console.error("Privacy notice load failed:", error.message);
    return res.json({ success: true, data: { content: PrivacyNotice.DEFAULT_NOTICE, version: 1, updated_at: null } });
  }
};

exports.getAdmin = async (req, res) => {
  try {
    const notice = await PrivacyNotice.get();
    return res.json({ success: true, data: { ...notice, limits: PrivacyNotice.LIMITS, default_content: PrivacyNotice.DEFAULT_NOTICE } });
  } catch (error) {
    return serverError(res, "Get privacy notice", error);
  }
};

/** Which sections were added, removed or edited — headings only, for the Audit Log. */
function summarizeChanges(before, after) {
  const byId = (list) => new Map(list.map((s) => [s.id, s]));
  const b = byId(before.sections);
  const a = byId(after.sections);
  const added = after.sections.filter((s) => !b.has(s.id)).map((s) => s.heading);
  const removed = before.sections.filter((s) => !a.has(s.id)).map((s) => s.heading);
  const edited = after.sections
    .filter((s) => {
      const old = b.get(s.id);
      return old && (old.heading !== s.heading || old.subheading !== s.subheading || old.body !== s.body);
    })
    .map((s) => s.heading);
  const reordered =
    before.sections.filter((s) => a.has(s.id)).map((s) => s.id).join("|") !==
    after.sections.filter((s) => b.has(s.id)).map((s) => s.id).join("|");
  const header = ["title", "subtitle", "effective_date", "intro", "contact_title", "contact_details", "footer_about"].filter(
    (k) => before[k] !== after[k]
  );
  if (JSON.stringify(before.footer_columns || []) !== JSON.stringify(after.footer_columns || [])) header.push("footer_columns");
  return { header_fields: header, sections_added: added, sections_removed: removed, sections_edited: edited, reordered };
}

exports.update = async (req, res) => {
  try {
    const bumpVersion = req.body?.require_reconsent === true;
    const expected = typeof req.body?.updated_at === "string" ? req.body.updated_at : null;
    const { before, after } = await PrivacyNotice.save(req.body?.content, {
      actorId: req.user?.id,
      actorUsername: req.user?.username,
      expectedUpdatedAt: expected,
      bumpVersion,
    });
    await AuditLog.record({
      actorId: req.user?.id,
      actorUsername: req.user?.username,
      action: "SITE_PRIVACY_NOTICE_UPDATED",
      entityType: "privacy_notice",
      entityId: 1,
      details: {
        version: after.version,
        previous_version: before.version,
        require_reconsent: bumpVersion,
        sections: after.content.sections.length,
        ...summarizeChanges(before.content, after.content),
      },
      req,
    });
    // Open pages re-fetch the public settings, which carry the notice version.
    publishToAll({ at: Date.now() }, "site-settings");
    return res.json({ success: true, data: { ...after, limits: PrivacyNotice.LIMITS, default_content: PrivacyNotice.DEFAULT_NOTICE } });
  } catch (error) {
    return serverError(res, "Save privacy notice", error);
  }
};

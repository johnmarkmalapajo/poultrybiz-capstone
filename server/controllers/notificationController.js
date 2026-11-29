const Notification = require("../models/Notification");

const {
  sendNotificationEmail,
  FARMER_ALLOWED_CATEGORIES,
} = require("../utils/notificationEmail");

// FARMER_ALLOWED_CATEGORIES (shared with utils/notificationEmail.js) lists the
// categories a Farmer may see. Enforced server-side for both the in-system
// list and the email copy, since frontend filtering alone isn't sufficient
// access control.

// Task-completion notifications open Personnel -> Task History for the
// Farmer who submitted, with the exact submission highlighted:
//   /personnel-visitors/personnel/view/<personnelId>?tab=history&submission=<occurrenceId>
//   - new ones reference the completed TaskOccurrence (the submission);
//   - older ones reference the PersonnelTask; they open that task's latest
//     submission made up to the notification's time.
// Resolved with a few batched reads; nothing is stored.
const COMPLETED_TASK_TITLE = /Task Completed$/;

async function taskHistoryLinks(notifications) {
  const links = new Map();
  const isCompletion = (n) => n.category === "task" && n.referenceId && COMPLETED_TASK_TITLE.test(n.title || "");
  const completions = notifications.filter(isCompletion);
  if (!completions.length) return links;

  // Required here (not at the top) to keep this controller free of any
  // load-order coupling with the task modules.
  const TaskOccurrence = require("../models/TaskOccurrence");
  const PersonnelTask = require("../models/PersonnelTask");
  const historyLink = (personnelId, occurrenceId) =>
    `/personnel-visitors/personnel/view/${personnelId}?tab=history${occurrenceId ? `&submission=${occurrenceId}` : ""}`;

  const byOccurrence = completions.filter((n) => n.referenceModel === "TaskOccurrence");
  if (byOccurrence.length) {
    const occs = await TaskOccurrence.find({ _id: { $in: byOccurrence.map((n) => n.referenceId) } })
      .select("personnel")
      .lean();
    const personnelOf = new Map(occs.map((o) => [String(o._id), o.personnel]));
    for (const n of byOccurrence) {
      const personnelId = personnelOf.get(String(n.referenceId));
      if (personnelId) links.set(String(n._id), historyLink(personnelId, n.referenceId));
    }
  }

  const byTask = completions.filter((n) => n.referenceModel === "PersonnelTask");
  if (byTask.length) {
    const tasks = await PersonnelTask.find({ _id: { $in: byTask.map((n) => n.referenceId) } })
      .select("personnel")
      .lean();
    const personnelOf = new Map(tasks.map((t) => [String(t._id), t.personnel]));
    for (const n of byTask) {
      const personnelId = personnelOf.get(String(n.referenceId));
      if (!personnelId) continue;
      const latest = await TaskOccurrence.findOne({
        task: n.referenceId,
        status: "Completed",
        submittedAt: { $lte: n.createdAt },
      })
        .sort({ submittedAt: -1 })
        .select("_id")
        .lean();
      links.set(String(n._id), historyLink(personnelId, latest?._id));
    }
  }

  return links;
}

// ── Every notification's View destination ────────────────────────────────
//
// One place decides where View goes, for every notification category, so
// the client never guesses. Each link names the module's page plus the
// record's DATABASE id; the page finds that row (switching tab, clearing its
// search / filters and paging as needed) and highlights it -- the shared
// useRecordFocus hook, generalized from the original Quarantine behavior:
//   /records/quarantine?record=<id>     Quarantine + Isolation records
//   /records/mortality?record=<id>      /records/egg?record=<id>
//   /records/health?record=<id>         /records/flock?record=<id> (Owner)
//   /inventory/equipment?record=<id>    /personnel-visitors/visitors?record=<id>
//   /users-roles?record=<id>            /inventory/feed-inventory?feed=<type>
//   /todo?task=<id> (Farmer) | /owner/todo?task=<id> (Owner)
//   /personnel-visitors/personnel/view/<personnel>?tab=attendance&record=<id>
//   Task History (completed submissions) -- taskHistoryLinks above.
// Older notifications saved before they carried a referenceId are resolved
// from their sourceId / text where that identifies the record. Pages the
// user's role cannot open get no link (the client then uses the category's
// module page, as before, or stays put).
const RECORD_PAGES = {
  QuarantineIsolation: "/records/quarantine",
  MortalityRecord: "/records/mortality",
  EggRecord: "/records/egg",
  HealthRecord: "/records/health",
  Equipment: "/inventory/equipment",
  Visitor: "/personnel-visitors/visitors",
  User: "/users-roles",
  Flock: "/records/flock",
};
const OWNER_ONLY_PAGES = new Set([
  "/personnel-visitors/visitors",
  "/users-roles",
  "/records/flock",
  "/owner/todo",
]);

const feedTypeFrom = (n) => {
  const text = n.description || "";
  const m = text.match(/^(.+?) stock is (?:empty|low)/) || text.match(/ of (.+?) \(batch /);
  return m ? m[1].trim() : null;
};

async function notificationLinks(notifications, role) {
  const links = await taskHistoryLinks(notifications);
  const isOwner = role === "Owner";
  const todoPage = isOwner ? "/owner/todo" : "/todo";
  const allowed = (path) => isOwner || !OWNER_ONLY_PAGES.has(path);
  const recordLink = (model, id) => {
    const page = RECORD_PAGES[model];
    return page && allowed(page) ? `${page}?record=${id}` : null;
  };

  const legacyFlockBatches = new Map(); // notification id -> batchId
  const attendanceIds = new Map(); // notification id -> attendance id

  for (const n of notifications) {
    const key = String(n._id);
    if (links.has(key)) continue;
    const ref = n.referenceId ? String(n.referenceId) : null;
    const src = n.sourceId || "";
    let link = null;

    if (ref && RECORD_PAGES[n.referenceModel]) {
      link = recordLink(n.referenceModel, ref);
    } else if (ref && (n.referenceModel === "PersonnelTask" || n.referenceModel === "PersonalTodo")) {
      link = `${todoPage}?task=${ref}`;
    } else if (ref && n.referenceModel === "Attendance") {
      if (isOwner) attendanceIds.set(key, ref);
    } else if (n.category === "feed") {
      const feedType = feedTypeFrom(n);
      link = `/inventory/feed-inventory${feedType ? `?feed=${encodeURIComponent(feedType)}` : ""}`;
    } else if (/^equipment_[0-9a-f]{24}_/.test(src)) {
      link = recordLink("Equipment", src.split("_")[1]);
    } else if (/^task_due_[0-9a-f]{24}_/.test(src)) {
      link = `${todoPage}?task=${src.split("_")[2]}`;
    } else if (/^cull_eligible_/.test(src) && isOwner) {
      legacyFlockBatches.set(key, src.replace(/^cull_eligible_/, "").replace(/_\d{4}-\d{2}-\d{2}$/, ""));
    }

    if (link) links.set(key, link);
  }

  if (legacyFlockBatches.size) {
    const Flock = require("../models/Flock");
    const flocks = await Flock.find({ batchId: { $in: [...new Set(legacyFlockBatches.values())] } })
      .select("batchId")
      .lean();
    const idOf = new Map(flocks.map((f) => [f.batchId, String(f._id)]));
    for (const [key, batchId] of legacyFlockBatches) {
      if (idOf.has(batchId)) links.set(key, recordLink("Flock", idOf.get(batchId)));
    }
  }

  if (attendanceIds.size) {
    const Attendance = require("../models/Attendance");
    const rows = await Attendance.find({ _id: { $in: [...attendanceIds.values()] } }).select("personnel").lean();
    const personnelOf = new Map(rows.map((a) => [String(a._id), a.personnel]));
    for (const [key, attendanceId] of attendanceIds) {
      const personnelId = personnelOf.get(attendanceId);
      if (personnelId) {
        links.set(key, `/personnel-visitors/personnel/view/${personnelId}?tab=attendance&record=${attendanceId}`);
      }
    }
  }

  return links;
}

const createNotification = async ({
  title,
  description,
  category,
  type = "alert",
  roles = [],
  userId = null,
  referenceId = null,
  referenceModel = "",
  sourceId = null,
}) => {
  try {
    // Dedup guard for scheduled/cron-based checks: if this exact
    // condition (same sourceId) already has a notification, don't create
    // a second one — otherwise re-running the cron daily would spam
    // duplicates for a condition that's still true. Done as ONE atomic
    // insert-if-missing (instead of find-then-create), so two runs that
    // overlap -- a scheduled job and a request, or a job re-run right after
    // a restart -- cannot both create it, and only the run that actually
    // created the notification sends its email.
    if (sourceId) {
      const result = await Notification.findOneAndUpdate(
        { sourceId },
        {
          $setOnInsert: {
            title, description, category, type, roles, userId,
            referenceId, referenceModel, sourceId,
          },
        },
        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true, includeResultMetadata: true }
      );
      // $locals.wasCreated tells callers (job summaries) whether this call
      // created the notification or found the existing one.
      const created = !result.lastErrorObject?.updatedExisting;
      result.value.$locals.wasCreated = created;
      if (created) sendNotificationEmail(result.value);
      return result.value;
    }

    const notification = await Notification.create({
      title,
      description,
      category,
      type,
      roles,
      userId,
      referenceId,
      referenceModel,
      sourceId,
    });

    // Email copy of the same notification, to the same recipients. Not awaited
    // on purpose: sending mail must never slow down or break the request/cron
    // job that triggered it (sendNotificationEmail never throws).
    notification.$locals.wasCreated = true;
    sendNotificationEmail(notification);

    return notification;
  } catch (error) {
    console.error("Create Notification Error:", error);
  }
};
// The notifications one signed-in user can see. Personal notifications
// (userId set) only ever go to that exact person. Broadcast notifications
// (userId null) go to everyone whose role is in `roles`, or to everyone if
// `roles` is empty. A Farmer never receives a notification outside their
// allowed categories, no matter what `roles`/`userId` say -- enforced here
// so the frontend never even receives it (not just hides it).
function visibleNotificationFilter(user) {
  if (!user) return {};
  const filter = {
    $or: [
      { userId: user.id },
      { userId: null, roles: { $size: 0 } },
      { userId: null, roles: user.role },
    ],
  };
  if (user.role === "Farmer") filter.category = { $in: FARMER_ALLOWED_CATEGORIES };
  return filter;
}

exports.getNotifications = async (req, res) => {
  try {
    const filter = visibleNotificationFilter(req.user);

    const notifications = await Notification.find(filter)
      .sort({ createdAt: -1 });

    const links = await notificationLinks(notifications, req.user?.role);

    const records = notifications.map((n) => ({
      id: n._id,
      title: n.title,
      description: n.description,
      category: n.category,
      type: n.type,
      read: n.read,
      roles: n.roles,
      dateTime: n.createdAt,
      referenceId: n.referenceId,
      referenceModel: n.referenceModel,
      // Where the notification's View opens, when it is more specific than
      // the category's default page (null otherwise).
      link: links.get(String(n._id)) || null,
    }));

    res.status(200).json({
      success: true,
      notifications: records,
    });
  } catch (error) {
    console.error("Get Notifications Error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to load notifications.",
    });
  }
};

exports.markNotificationRead = async (req, res) => {
  try {
    // Only a notification this user can see. Reading changes nothing but
    // the notification's own Read status (never a task or an alert), and
    // the notification stays in the history.
    const notification = await Notification.findOneAndUpdate(
      { _id: req.params.id, ...visibleNotificationFilter(req.user) },
      {
        read: req.body.read ?? true,
      },
      {
        returnDocument: "after",
      }
    );

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: "Notification not found.",
      });
    }

    res.status(200).json({
      success: true,
      notification,
    });

  } catch (error) {
    console.error("Mark Notification Read Error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to update notification.",
    });
  }
};

exports.markAllNotificationsRead = async (req, res) => {
  try {
    // Only this user's own notifications -- marking all as read must not
    // mark another account's notifications (e.g. a Farmer's reminders, or
    // the Owner's task alerts) as read.
    await Notification.updateMany(
      { ...visibleNotificationFilter(req.user), read: false },
      { $set: { read: true } }
    );

    res.status(200).json({
      success: true,
      message: "All notifications marked as read.",
    });

  } catch (error) {
    console.error("Mark All Notifications Error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to mark all notifications as read.",
    });
  }
};

exports.deleteNotification = async (req, res) => {
  try {
    // Only a notification this user can see (never another account's).
    const notification = await Notification.findOneAndDelete({ _id: req.params.id, ...visibleNotificationFilter(req.user) });

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: "Notification not found.",
      });
    }

    res.status(200).json({
      success: true,
      message: "Notification deleted successfully.",
    });

  } catch (error) {
    console.error("Delete Notification Error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to delete notification.",
    });
  }
};

// ── Flock performance alerts: Culling Alert and Mortality Alert ───────────
//
// Both alerts are worked out on the server from the records themselves, so
// the Dashboard, the Notifications list and every role see the same thing.
// They are never stored as a separate collection: the state is recalculated
// from Egg Records / Flock totals whenever it is needed, and each alert
// condition is tied to ONE notification through a fixed sourceId (so saving,
// re-running the hourly job or opening the Dashboard never duplicates it).
//
// Culling Alert (egg production)
//   * Daily production rate = the egg record's henDayPercent
//     (total eggs / birds in the flock on that day x 100).
//   * A monitoring period starts on the first day the rate is <= 70%, and
//     covers that day plus the next 4 calendar days (Day 1 to Day 5).
//   * The first day in the period with a rate <= 60% raises the Culling
//     Alert at once (it does not wait for Day 5). Monitoring continues to
//     Day 5 either way.
//   * After Day 5: if the latest rate in the period is still <= 60% the
//     alert stays and culling is recommended ("Culling Recommended"). It
//     stays until a later egg record shows recovery (> 70%) or the Owner
//     culls / archives the batch. If the rate recovered above 60% by Day 5,
//     the alert is resolved.
//   * One alert per flock per monitoring period. The flock is NEVER set to
//     Culled automatically -- only the Owner can do that in Flock Profile.
//
// Mortality Alert
//   * Cumulative rate = total dead chickens / initial population
//     (quantityPurchased) x 100 -- the same figure as Flock.mortalityRate.
//   * Raised at >= 8% for Active and Quarantined batches; one notification
//     while the condition lasts. If later corrections bring the rate below
//     8%, that notification is kept (history) but released from the
//     condition, so a new rise above 8% alerts again.
//
// Notifications go to Owner and Farmer (categories egg / mortality, both on
// the Farmer's allowed list). Reading a notification never resolves an
// alert: only the underlying records do.
const {
  phToday,
  phDayOf,
  daysBetween,
  addDays,
} = require("../utils/dateGuard");

const CULL_MONITOR_START_RATE = 70;
const CULL_ALERT_RATE = 60;
const CULL_MONITOR_DAYS = 5;
const MORTALITY_ALERT_RATE = 8;
const FLOCK_ALERT_ROLES = ["Owner", "Farmer"];

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fmtRate = (n) => `${round2(n)}%`;

// Pure: the production-monitoring state of one flock from its egg records
// (oldest first). Returns null when the flock is not being monitored.
function evaluateCullingMonitor(eggRecords, today = phToday()) {
  let period = null; // { start, end, days: [{ day, rate }], alert: { day, rate } | null }
  let recommended = null; // { period, latest: { day, rate } }

  const closePeriod = () => {
    const last = period.days[period.days.length - 1];
    if (period.alert && last && last.rate <= CULL_ALERT_RATE) {
      recommended = { period, latest: last };
    }
    period = null;
  };

  for (const record of eggRecords) {
    const day = phDayOf(record.collectionDate);
    if (!day) continue;
    const rate = round2(record.henDayPercent);

    if (period && day > period.end) closePeriod();

    if (recommended) {
      // Production recovered to normal: the recommendation is resolved.
      if (rate > CULL_MONITOR_START_RATE) recommended = null;
      else recommended.latest = { day, rate };
      continue;
    }

    if (!period) {
      if (rate > CULL_MONITOR_START_RATE) continue;
      period = { start: day, end: addDays(day, CULL_MONITOR_DAYS - 1), days: [], alert: null };
    }

    period.days.push({ day, rate });
    if (!period.alert && rate <= CULL_ALERT_RATE) period.alert = { day, rate };

    // The Day 5 record is in: the monitoring period is complete now (the
    // recommendation does not wait for the day to pass).
    if (day >= period.end) closePeriod();
  }

  if (period && today > period.end) closePeriod();

  if (period) {
    const latest = period.days[period.days.length - 1];
    return {
      status: period.alert ? "culling_alert" : "monitoring",
      periodStart: period.start,
      periodEnd: period.end,
      monitoringDay: Math.min(CULL_MONITOR_DAYS, daysBetween(period.start, today) + 1),
      latest,
      alert: period.alert,
      lowestRate: Math.min(...period.days.map((d) => d.rate)),
    };
  }

  if (recommended) {
    return {
      status: "culling_recommended",
      periodStart: recommended.period.start,
      periodEnd: recommended.period.end,
      monitoringDay: CULL_MONITOR_DAYS,
      latest: recommended.latest,
      alert: recommended.period.alert,
      lowestRate: Math.min(...recommended.period.days.map((d) => d.rate)),
    };
  }

  return null;
}

const cullAlertSourceId = (flock, start) => `cull_alert_${flock._id}_${start}`;
const cullRecommendSourceId = (flock, start) => `cull_recommend_${flock._id}_${start}`;
const mortalityAlertSourceId = (flock) => `mortality_alert_${flock._id}`;

async function cullingAlertsFor(flock, eggRecords, today) {
  if (flock.isArchived || flock.status !== "Active") return [];

  const state = evaluateCullingMonitor(eggRecords, today);
  if (!state || state.status === "monitoring") return [];

  const base = {
    flockId: String(flock._id),
    batchId: flock.batchId,
    rateLabel: "Egg Production Rate",
    rate: state.latest.rate,
    alertRate: state.alert.rate,
    alertDay: state.alert.day,
    monitoringStart: state.periodStart,
    monitoringEnd: state.periodEnd,
    monitoringDay: state.monitoringDay,
    latestDay: state.latest.day,
  };

  const alertNotification = await createNotification({
    title: "Culling Alert",
    description:
      `Batch ${flock.batchId} egg production rate dropped to ${fmtRate(state.alert.rate)} on ${state.alert.day} ` +
      `(at or below ${CULL_ALERT_RATE}%). The batch is under production monitoring from ${state.periodStart} ` +
      `to ${state.periodEnd} (Day 5).`,
    category: "egg",
    type: "alert",
    roles: FLOCK_ALERT_ROLES,
    referenceId: flock._id,
    referenceModel: "Flock",
    sourceId: cullAlertSourceId(flock, state.periodStart),
  });

  if (state.status === "culling_alert") {
    return [{
      ...base,
      id: cullAlertSourceId(flock, state.periodStart),
      type: "Culling Alert",
      severity: "warning",
      generatedAt: alertNotification?.createdAt || null,
      notificationId: alertNotification?._id ? String(alertNotification._id) : null,
    }];
  }

  const recommendNotification = await createNotification({
    title: "Culling Recommended",
    description:
      `Batch ${flock.batchId} egg production rate stayed at or below ${CULL_ALERT_RATE}% through Day 5 of ` +
      `monitoring (${fmtRate(state.latest.rate)} on ${state.latest.day}). Culling is recommended. ` +
      `Only the Owner can mark the batch as Culled in Flock Profile.`,
    category: "egg",
    type: "alert",
    roles: FLOCK_ALERT_ROLES,
    referenceId: flock._id,
    referenceModel: "Flock",
    sourceId: cullRecommendSourceId(flock, state.periodStart),
  });

  return [{
    ...base,
    id: cullRecommendSourceId(flock, state.periodStart),
    type: "Culling Recommended",
    severity: "critical",
    generatedAt: recommendNotification?.createdAt || null,
    notificationId: recommendNotification?._id ? String(recommendNotification._id) : null,
  }];
}

async function mortalityAlertsFor(flock) {
  const initial = Number(flock.quantityPurchased) || 0;
  const dead = Number(flock.totalMortality) || 0;
  const rate = initial > 0 ? round2((dead / initial) * 100) : 0;
  const sourceId = mortalityAlertSourceId(flock);

  // A Culled or archived batch no longer needs a mortality alert (culling
  // itself counts every remaining bird as mortality).
  if (flock.isArchived || flock.status === "Culled") return [];

  if (rate < MORTALITY_ALERT_RATE) {
    // The condition no longer holds: keep the old notification as history,
    // but free the condition so a later rise above 8% alerts again.
    await Notification.updateOne(
      { sourceId },
      { $set: { sourceId: `${sourceId}_cleared_${Date.now()}` } }
    );
    return [];
  }

  const notification = await createNotification({
    title: "Mortality Alert",
    description:
      `Batch ${flock.batchId} cumulative mortality rate reached ${fmtRate(rate)}: ${dead} of ${initial} birds ` +
      `have died (alert level ${MORTALITY_ALERT_RATE}%).`,
    category: "mortality",
    type: "alert",
    roles: FLOCK_ALERT_ROLES,
    referenceId: flock._id,
    referenceModel: "Flock",
    sourceId,
  });

  return [{
    id: sourceId,
    type: "Mortality Alert",
    severity: "critical",
    flockId: String(flock._id),
    batchId: flock.batchId,
    rateLabel: "Mortality Rate",
    rate,
    totalMortality: dead,
    initialPopulation: initial,
    generatedAt: notification?.createdAt || null,
    notificationId: notification?._id ? String(notification._id) : null,
  }];
}

// Evaluations run one at a time in this server process, so two that start
// together (a Dashboard load and an egg record save) cannot both create the
// same alert notification before either one has saved it.
let flockAlertQueue = Promise.resolve();

// Evaluates (and creates the notifications for) every alert of the given
// flocks; all flocks when `batchIds` is omitted. Returns the active alerts,
// newest first. One read for the flocks and one for their egg records.
function evaluateFlockAlerts(batchIds = null) {
  const run = flockAlertQueue.then(() => evaluateFlockAlertsNow(batchIds));
  flockAlertQueue = run.catch(() => {});
  return run;
}

async function evaluateFlockAlertsNow(batchIds) {
  const Flock = require("../models/Flock");
  const EggRecord = require("../models/EggRecord");

  const flockFilter = { isArchived: false, status: { $in: ["Active", "Quarantined"] } };
  if (Array.isArray(batchIds)) flockFilter.batchId = { $in: batchIds.filter(Boolean) };

  const flocks = await Flock.find(flockFilter)
    .select("batchId status isArchived quantityPurchased totalMortality")
    .lean();
  if (!flocks.length) return [];

  const eggs = await EggRecord.find({
    batchId: { $in: flocks.map((f) => f.batchId) },
    isArchived: false,
  })
    .select("batchId collectionDate henDayPercent")
    .sort({ collectionDate: 1 })
    .lean();

  const eggsByBatch = new Map();
  for (const e of eggs) {
    if (!eggsByBatch.has(e.batchId)) eggsByBatch.set(e.batchId, []);
    eggsByBatch.get(e.batchId).push(e);
  }

  const today = phToday();
  const alerts = [];
  for (const flock of flocks) {
    alerts.push(...(await cullingAlertsFor(flock, eggsByBatch.get(flock.batchId) || [], today)));
    alerts.push(...(await mortalityAlertsFor(flock)));
  }

  return alerts.sort((a, b) => new Date(b.generatedAt || 0) - new Date(a.generatedAt || 0));
}

// For request handlers and jobs: re-checks the alerts of the given batches
// after their records changed. Never throws -- an alert check must not fail
// the save that triggered it.
async function refreshFlockAlerts(...batchIds) {
  try {
    const ids = [...new Set(batchIds.flat().filter(Boolean))];
    if (!ids.length) return;
    await evaluateFlockAlerts(ids);
  } catch (error) {
    console.error("Flock alert check failed:", error);
  }
}

module.exports = {
  createNotification,
  getNotifications: exports.getNotifications,
  markNotificationRead: exports.markNotificationRead,
  markAllNotificationsRead: exports.markAllNotificationsRead,
  deleteNotification: exports.deleteNotification,
  evaluateFlockAlerts,
  refreshFlockAlerts,
  evaluateCullingMonitor,
  FLOCK_ALERT_THRESHOLDS: {
    CULL_MONITOR_START_RATE,
    CULL_ALERT_RATE,
    CULL_MONITOR_DAYS,
    MORTALITY_ALERT_RATE,
  },
};
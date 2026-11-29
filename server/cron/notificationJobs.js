const cron = require("node-cron");
const mongoose = require("mongoose");
const Flock = require("../models/Flock");
const EggRecord = require("../models/EggRecord");
const HealthRecord = require("../models/HealthRecord");
const Equipment = require("../models/Equipment");
const Personnel = require("../models/Personnel");
const User = require("../models/User");
const { createNotification, evaluateFlockAlerts } = require("../controllers/notificationController");
const { runQuarantineReleaseReminders } = require("../utils/quarantineRelease");
const { runDailyTaskReminders, runTaskSchedule } = require("../utils/taskReminders");

const ALL_ROLES = ["Owner", "Farmer"];
const todayStr = () => new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}
function endOfToday() {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d;
}

async function eggProductionCheck({ stage, title, message, isFinalAlert }) {
  const batches = await Flock.find({ status: "Active" }).select("batchId");
  const start = startOfToday();
  const end = endOfToday();

  for (const flock of batches) {
    const hasRecordToday = await EggRecord.exists({
      batchId: flock.batchId,
      collectionDate: { $gte: start, $lte: end },
      isArchived: false,
    });
    if (hasRecordToday) continue;

    await createNotification({
      title,
      description: message(flock.batchId),
      category: "egg",
      type: isFinalAlert ? "alert" : "reminder",
      roles: ALL_ROLES,
      sourceId: `egg_${stage}_${flock.batchId}_${todayStr()}`,
    });
  }
}

const SCHEDULE_OVERDUE_DAYS = 7;

const shiftDay = (day, offset) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

const formatDay = (day) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

const dueScheduleWindow = () => {
  const today = todayStr();
  return { today, earliest: shiftDay(today, -SCHEDULE_OVERDUE_DAYS) };
};

async function notifyDueHealthSchedules(record) {
  if (!record || record.archived) return;

  const isDiagnosis = record.recordType === "Diagnosis";
  const { today, earliest } = dueScheduleWindow();
  const dueDays = [...new Set((record.schedules || []).map((s) => String(s).slice(0, 10)))]
    .filter((day) => day >= earliest && day <= today);

  const label = isDiagnosis ? "Diagnosis Follow-up" : "Medication/Vaccination";
  const code = isDiagnosis ? record.diagnosisCode : record.medicationCode;
  const drug = !isDiagnosis && record.vaccineOrDrug ? ` (${record.vaccineOrDrug})` : "";

  for (const day of dueDays) {
    const overdue = day < today;
    await createNotification({
      title: `Scheduled Reminder: ${label} ${overdue ? "Overdue" : "Due Today"}`,
      description: `${label} schedule${code ? ` ${code}` : ""}${drug} for Batch ${record.batchId} ${overdue ? "was due on" : "is due today,"} ${formatDay(day)}.`,
      category: "health",
      type: "reminder",
      roles: ALL_ROLES,
      referenceId: record._id,
      referenceModel: "HealthRecord",
      sourceId: `${isDiagnosis ? "sched_diag" : "sched_vax"}_${record._id}_${day}`,
    });
  }
}

async function vaccinationCheck() {
  const { today, earliest } = dueScheduleWindow();
  const due = await HealthRecord.find({
    recordType: { $ne: "Diagnosis" },
    archived: false,
    schedules: { $elemMatch: { $gte: earliest, $lte: today } },
  });

  for (const rec of due) {
    await notifyDueHealthSchedules(rec);
  }
}

async function diagnosisScheduleCheck() {
  const { today, earliest } = dueScheduleWindow();
  const due = await HealthRecord.find({
    recordType: "Diagnosis",
    archived: false,
    schedules: { $elemMatch: { $gte: earliest, $lte: today } },
  });

  for (const rec of due) {
    await notifyDueHealthSchedules(rec);
  }
}

// Quarantine release reminders (upcoming / eligible / overdue, see
// utils/quarantineRelease.js). Quarantine is never released automatically --
// only the Owner releases a batch. The job runs every hour on Philippine
// time (so the day's reminders go out right after 12:00 AM Asia/Manila) and
// again whenever the database (re)connects, so a reminder that came due
// while the server was off is still sent. Each reminder has a fixed
// sourceId, so re-running never duplicates one.
const runQuarantineReminders = (trigger) =>
  runQuarantineReleaseReminders(trigger).catch((e) =>
    console.error(`Quarantine release reminders (${trigger}) failed:`, e)
  );

function registerQuarantineReminderJob() {
  cron.schedule("0 * * * *", () => runQuarantineReminders("hourly"), {
    timezone: "Asia/Manila",
  });

  mongoose.connection.on("connected", () => runQuarantineReminders("database connected"));

  if (mongoose.connection.readyState === 1) {
    runQuarantineReminders("startup");
  }
}

async function equipmentCheck() {
  const poor = await Equipment.find({ condition: "Poor", archived: false });

  for (const eq of poor) {
    await createNotification({
      title: "Equipment Maintenance Due",
      description: `${eq.name} at ${eq.location} is in Poor condition and needs maintenance.`,
      category: "equipment",
      type: "reminder",
      roles: ALL_ROLES,
      referenceId: eq._id,
      referenceModel: "Equipment",
      sourceId: `equipment_${eq._id}_poor`,
    });
  }
}

// Task due / overdue notices are handled by the Task Scheduler
// (utils/taskReminders.js -> runTaskSchedule, registered below). The old
// daily "Task Due Today" / "Task Overdue" job was removed: it repeated the
// same Overdue notice every day, still fired for tasks whose Proof of
// Completion was already submitted, and sent Farmers' personal tasks to the
// Owner.

// Lifecycle-based culling eligibility only. Low egg production is no longer
// judged here from a single day's record: the production-monitoring Culling
// Alert (notificationController -> evaluateFlockAlerts) owns that rule
// (monitoring from <=70%, alert at <=60%, recommendation at Day 5), so the
// same batch is not flagged twice by two different calculations.
async function cullingEligibilityCheck() {
  const LIFECYCLE_MONTHS = 24;

  const batches = await Flock.find({ status: "Active" });

  for (const flock of batches) {
    const ageMonths = flock.dateAcquired
      ? Math.floor((Date.now() - new Date(flock.dateAcquired)) / (1000 * 60 * 60 * 24 * 30))
      : 0;

    const reasons = [];
    if (ageMonths >= LIFECYCLE_MONTHS) reasons.push(`Reached ${LIFECYCLE_MONTHS}-month lifecycle`);

    if (reasons.length > 0) {
      await createNotification({
        title: "Batch Eligible for Culling",
        description: `Batch ${flock.batchId} is eligible for culling: ${reasons.join(", ")}.`,
        category: "age",
        type: "reminder",
        roles: ALL_ROLES,
        referenceId: flock._id,
        referenceModel: "Flock",
        sourceId: `cull_eligible_${flock.batchId}_${todayStr()}`,
      });
    }
  }
}

async function pendingApprovalCheck() {
  const count = await User.countDocuments({ status: "Pending" });
  if (count > 0) {
    await createNotification({
      title: "Pending Farmer Approval",
      description: `${count} new Farmer account(s) waiting for Owner approval.`,
      category: "users",
      type: "alert",
      roles: ["Owner"],
      sourceId: `pending_approval_${todayStr()}`,
    });
  }
}

// Daily Task Reminders (see utils/taskReminders.js): one reminder per
// Owner-assigned task, per Farmer, per Philippine day. Same schedule pattern
// as the quarantine reminders -- hourly on Asia/Manila time (so the day's
// reminders go out right after 12:00 AM PH time), plus on every database
// (re)connect and at startup, so a day missed while the server was off is
// still covered. The per-day sourceId keeps every re-run duplicate-free.
const runTaskReminders = (trigger) =>
  runDailyTaskReminders(trigger).catch((e) =>
    console.error(`Daily task reminders (${trigger}) failed:`, e)
  );

function registerDailyTaskReminderJob() {
  cron.schedule("0 * * * *", () => runTaskReminders("hourly"), {
    timezone: "Asia/Manila",
  });

  mongoose.connection.on("connected", () => runTaskReminders("database connected"));

  if (mongoose.connection.readyState === 1) {
    runTaskReminders("startup");
  }
}

// Production (Culling) and Mortality alerts. Records trigger an immediate
// re-check when they change; this hourly run (Asia/Manila) also closes a
// 5-day monitoring period on time when no new egg record arrives, and runs on
// every database (re)connect and at startup. Deterministic sourceIds keep
// every re-run duplicate-free.
const runFlockAlerts = (trigger) =>
  evaluateFlockAlerts().catch((e) =>
    console.error(`Flock production/mortality alerts (${trigger}) failed:`, e)
  );

// Task Scheduler: Task Time reminders and Overdue detection, every minute on
// Asia/Manila time (minute precision for Task Time), plus on every database
// (re)connect and at startup -- everything is read from the database, so a
// restart loses nothing and reminders due while the server was down go out
// on the next run. Notification sourceIds keep every re-run duplicate-free.
const runTaskScheduler = (trigger) =>
  runTaskSchedule({ trigger }).catch((e) =>
    console.error(`Task scheduler (${trigger}) failed:`, e)
  );

function registerTaskSchedulerJob() {
  cron.schedule("* * * * *", () => runTaskScheduler("every minute"), {
    timezone: "Asia/Manila",
  });

  mongoose.connection.on("connected", () => runTaskScheduler("database connected"));

  if (mongoose.connection.readyState === 1) {
    runTaskScheduler("startup");
  }
}

function registerFlockAlertJob() {
  cron.schedule("5 * * * *", () => runFlockAlerts("hourly"), {
    timezone: "Asia/Manila",
  });

  mongoose.connection.on("connected", () => runFlockAlerts("database connected"));

  if (mongoose.connection.readyState === 1) {
    runFlockAlerts("startup");
  }
}

function registerNotificationCronJobs() {
  cron.schedule("0 10 * * *", () =>
    eggProductionCheck({
      stage: "reminder1",
      title: "Egg Production Reminder",
      message: (batchId) => `Egg production has not yet been recorded today for Batch ${batchId}.`,
    }).catch((e) => console.error("Egg reminder (10AM) failed:", e))
  );

  cron.schedule("0 14 * * *", () =>
    eggProductionCheck({
      stage: "reminder2",
      title: "Egg Production Reminder",
      message: (batchId) => `Reminder: egg production for Batch ${batchId} has not yet been recorded today.`,
    }).catch((e) => console.error("Egg reminder (2PM) failed:", e))
  );

  cron.schedule("0 18 * * *", () =>
    eggProductionCheck({
      stage: "reminder3",
      title: "Final Egg Production Reminder",
      message: (batchId) => `Final reminder: please record today's egg production for Batch ${batchId}.`,
    }).catch((e) => console.error("Egg reminder (6PM) failed:", e))
  );

  cron.schedule("59 23 * * *", () =>
    eggProductionCheck({
      stage: "alert",
      title: "Egg Production Not Recorded",
      message: (batchId) => `Egg production has not been recorded today for Batch ${batchId}.`,
      isFinalAlert: true,
    }).catch((e) => console.error("Egg alert (11:59PM) failed:", e))
  );

  cron.schedule("0 1 * * *", async () => {
    const jobs = [
      pendingApprovalCheck,
      vaccinationCheck,
      diagnosisScheduleCheck,
      equipmentCheck,
      cullingEligibilityCheck,
    ];
    for (const job of jobs) {
      try {
        await job();
      } catch (e) {
        console.error(`Notification cron job "${job.name}" failed:`, e);
      }
    }
  });

  registerQuarantineReminderJob();
  registerDailyTaskReminderJob();
  registerTaskSchedulerJob();
  registerFlockAlertJob();

  console.log("Notification cron jobs registered.");
}

module.exports = { registerNotificationCronJobs, notifyDueHealthSchedules };
// Daily Task Reminders: every Farmer gets ONE notification per Philippine
// calendar day for each task the Owner currently has assigned to them.
//
// "Currently assigned" is read straight from the task records, so nothing
// extra has to be stored or cleaned up when the Owner changes an assignment:
//   - the task is Owner-assigned (not a Personal To-Do mirror),
//   - not archived / deleted and not deactivated (active !== false),
//   - assigned to a Personnel whose account is an Active Farmer,
//   - and it still needs the Farmer's action: a Primary task whose occurrence
//     for today is not yet Completed, or a Secondary task whose one lifetime
//     occurrence is not Completed.
// When the Owner archives, deletes, deactivates or reassigns a task it simply
// stops matching, so reminders stop at once; restoring / reactivating /
// assigning it back makes it match again, so reminders resume. Reminders that
// were already sent are never touched (history is preserved).
//
// This job only READS tasks and occurrences -- it never creates or changes a
// TaskOccurrence, so the Primary daily recurrence and completed Secondary
// tasks are left exactly as they are.
//
// Duplicate guard: each reminder's sourceId is
//   task_daily_<taskId>_<farmerUserId>_<YYYY-MM-DD PH date>
// and createNotification() never creates a second notification with the same
// sourceId, so hourly runs, restarts and reconnects can never duplicate one.

const PersonnelTask = require("../models/PersonnelTask");
const TaskOccurrence = require("../models/TaskOccurrence");
const Notification = require("../models/Notification");
const { createNotification } = require("../controllers/notificationController");
const { phToday, addDays } = require("./dateGuard");

const REMINDER_TITLE = "Daily Task Reminder";

const reminderSourceId = (taskId, userId, day) => `task_daily_${taskId}_${userId}_${day}`;

const reminderDescription = (task, category, day) =>
  `Daily Task Reminder: ${task.work} is still assigned to you. Please check your To Do list. ` +
  `(Category: ${category} · Date: ${day})`;

let running = null;

async function sendDailyTaskReminders(day) {
  const tasks = await PersonnelTask.find({
    archived: false,
    active: { $ne: false },
    linkedPersonalTodo: null,
    status: { $ne: "Archived" },
    personnel: { $ne: null },
    // Tasks with a Task Time get their reminder AT that time instead (see
    // runTaskSchedule below); this start-of-day reminder now only covers
    // older tasks saved before Task Time existed, so no task gets both.
    $or: [{ taskTime: null }, { taskTime: "" }, { taskTime: { $exists: false } }],
  })
    .populate({ path: "personnel", select: "user status", populate: { path: "user", select: "role status" } })
    .lean();

  const assigned = tasks.filter((t) => {
    const user = t.personnel?.user;
    return user && user.role === "Farmer" && user.status === "Active" && t.personnel.status !== "Inactive";
  });
  if (!assigned.length) return { day, sent: 0, skipped: 0 };

  // Which of these tasks are already done (and so need no action today)?
  // Primary: today's occurrence is Completed. Secondary: its one lifetime
  // occurrence is Completed (whatever day it was submitted).
  const ids = assigned.map((t) => t._id);
  const secondaryIds = assigned.filter((t) => (t.category || "Secondary") === "Secondary").map((t) => t._id);
  const completed = await TaskOccurrence.find({
    task: { $in: ids },
    status: "Completed",
    $or: [{ occurrenceDate: day }, { task: { $in: secondaryIds } }],
  })
    .select("task occurrenceDate")
    .lean();
  const doneToday = new Set(completed.filter((o) => o.occurrenceDate === day).map((o) => String(o.task)));
  const doneEver = new Set(completed.map((o) => String(o.task)));

  const isDone = (task) =>
    (task.category || "Secondary") === "Primary"
      ? doneToday.has(String(task._id))
      : task.status === "Completed" || doneEver.has(String(task._id));

  const pending = assigned.filter((t) => !isDone(t));
  const skipped = assigned.length - pending.length;

  // Reminders already sent today (by an earlier run, or before a restart).
  const wanted = pending.map((t) => reminderSourceId(t._id, t.personnel.user._id, day));
  const already = new Set(
    (await Notification.find({ sourceId: { $in: wanted } }).select("sourceId").lean()).map((n) => n.sourceId)
  );

  let sent = 0;
  for (const task of pending) {
    const userId = task.personnel.user._id;
    const sourceId = reminderSourceId(task._id, userId, day);
    if (already.has(sourceId)) continue;
    const created = await createNotification({
      title: REMINDER_TITLE,
      description: reminderDescription(task, task.category || "Secondary", day),
      category: "task",
      type: "reminder",
      userId,
      referenceId: task._id,
      referenceModel: "PersonnelTask",
      sourceId,
    });
    // Count only reminders this run actually created (an existing one for
    // the same task, Farmer and day is returned instead of duplicated).
    if (created?.$locals?.wasCreated) sent++;
  }
  return { day, sent, skipped };
}

// Runs at most one pass at a time (an hourly tick and a reconnect can fire
// together); a second caller just waits for the pass already in progress.
async function runDailyTaskReminders(trigger = "manual") {
  if (running) return running;
  running = (async () => {
    try {
      return await sendDailyTaskReminders(phToday());
    } finally {
      running = null;
    }
  })();
  const result = await running;
  if (trigger !== "test" && result.sent) {
    // These are IN-APP notifications (one per task and Farmer for the day).
    // Each one's email copy is decided separately by the Owner's Email
    // Notifications switch (see utils/notificationEmail.js).
    console.log(
      `Daily task reminders (${trigger}): ${result.sent} in-app reminder(s) created for ${result.day} ` +
        "(email copies follow the Owner's Email Notifications setting)."
    );
  }
  return result;
}

// ═════════════════════════════════════════════════════════════════════════
// Task Time, task modification history and the Task Scheduler
// ═════════════════════════════════════════════════════════════════════════
//
// Task Time is the exact time of day (Asia/Manila) a task should be done,
// stored as 24-hour "HH:mm" and shown as 12-hour AM/PM. It replaces
// Estimated Duration on Primary, Secondary and Personal (My Tasks) tasks.

const PersonalTodo = require("../models/PersonalTodo");
// Registered here too (populate targets), so the scheduler also works when
// this module is loaded on its own (tests, scripts).
require("../models/Personnel");
require("../models/User");

const TASK_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const PH_OFFSET_MS = 8 * 60 * 60 * 1000;

const taskError = (status, message) => Object.assign(new Error(message), { status });

// Accepts "HH:mm" (24-hour) or "h:mm AM/PM". Returns "HH:mm", or null when
// empty and not required; throws a 400 error for anything else.
function parseTaskTime(raw, { required = false } = {}) {
  const value = raw === undefined || raw === null ? "" : String(raw).trim();
  if (!value) {
    if (required) throw taskError(400, "Task Time is required. Select the hour, minute and AM/PM.");
    return null;
  }
  if (TASK_TIME_RE.test(value)) return value;
  const m = value.match(/^(\d{1,2}):([0-5]\d)\s*([AaPp][Mm])$/);
  if (m) {
    const hour12 = Number(m[1]);
    if (hour12 >= 1 && hour12 <= 12) {
      const pm = m[3].toUpperCase() === "PM";
      const hour24 = (hour12 % 12) + (pm ? 12 : 0);
      return `${String(hour24).padStart(2, "0")}:${m[2]}`;
    }
  }
  throw taskError(400, "Task Time must be a valid time (hour, minute and AM/PM).");
}

// "06:00" -> "6:00 AM", "16:30" -> "4:30 PM". "" for no time.
function formatTaskTime(hm) {
  if (!hm || !TASK_TIME_RE.test(hm)) return "";
  const [h, m] = hm.split(":").map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

// Philippine calendar day / clock time of an instant.
const phDayAt = (now) => new Date(now.getTime() + PH_OFFSET_MS).toISOString().slice(0, 10);
const phTimeAt = (now) => new Date(now.getTime() + PH_OFFSET_MS).toISOString().slice(11, 16);
// The instant a Task Time happens on a Philippine day.
const scheduledInstant = (day, hm) => new Date(`${day}T${hm}:00+08:00`);
// Due Dates come from a date picker and are saved as that calendar day
// (00:00 UTC of "YYYY-MM-DD"). Any other stored time is read as its
// Philippine (Asia/Manila) calendar day.
const dueDayOf = (value) => {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const iso = d.toISOString();
  return iso.slice(11, 23) === "00:00:00.000" ? iso.slice(0, 10) : phDayAt(d);
};

const PH_LONG_DATE = { timeZone: "Asia/Manila", month: "long", day: "numeric", year: "numeric" };
const PH_CLOCK = { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" };
const phLongDate = (date) => new Date(date).toLocaleDateString("en-US", PH_LONG_DATE);
const phClock = (date) => new Date(date).toLocaleTimeString("en-US", PH_CLOCK);
const longDay = (day) => phLongDate(scheduledInstant(day, "12:00"));

const TASK_CATEGORY_LABEL = { Primary: "Primary Task", Secondary: "Secondary Task", Personal: "My Task" };

// ── Task modification history ─────────────────────────────────────────────

const TRACKED_FIELDS = [
  ["taskName", "Task Name"],
  ["module", "Category"],
  ["description", "Description"],
  ["taskTime", "Task Time"],
  ["dueDate", "Due Date"],
  ["assignedFarmer", "Assigned Farmer"],
];

// The task details the history compares, for an assigned task
// (PersonnelTask, with its Farmer's name) or a personal task (PersonalTodo).
function taskSnapshot(doc, { kind, farmerName = null } = {}) {
  const isPersonal = kind === "Personal";
  return {
    taskId: String(doc._id),
    taskName: (isPersonal ? doc.title : doc.work) || "",
    taskCategory: TASK_CATEGORY_LABEL[isPersonal ? "Personal" : (doc.category || "Secondary")],
    module: (isPersonal ? doc.type : doc.module) || "",
    description: doc.description || "",
    taskTime: doc.taskTime || null,
    dueDate: dueDayOf(doc.dueDate),
    assignedFarmer: isPersonal ? null : (farmerName || null),
  };
}

const displayValue = (field, value) => {
  if (value === null || value === undefined || value === "") return "—";
  if (field === "taskTime") return formatTaskTime(value) || String(value);
  return String(value);
};

// One history entry for a save, or null when nothing actually changed (so
// saving an unchanged task adds no entry).
function buildChangeEntry(previous, updated, user) {
  const changes = TRACKED_FIELDS
    .filter(([field]) => (previous[field] ?? null) !== (updated[field] ?? null))
    .map(([field, label]) => ({
      field,
      label,
      from: displayValue(field, previous[field]),
      to: displayValue(field, updated[field]),
    }));
  if (!changes.length) return null;
  return {
    changedAt: new Date(),
    changedBy: user?.id || user?._id || null,
    changedByName: user?.name || "",
    changedByRole: user?.role || "",
    changes,
    previous,
    updated,
  };
}

// Appends the entry to the task's own history and writes the AuditLog copy
// (old and new values). Never rewrites earlier entries.
async function recordTaskChange(Model, taskId, entry, { module = "To Do" } = {}) {
  if (!entry) return null;
  await Model.updateOne({ _id: taskId }, { $push: { changeHistory: entry } });
  try {
    const { createAuditLog } = require("../controllers/auditController");
    await createAuditLog({
      user: entry.changedByName || "System",
      role: ["Owner", "Farmer"].includes(entry.changedByRole) ? entry.changedByRole : "System",
      module,
      action: "Edited",
      description: `Modified ${entry.updated.taskCategory} "${entry.updated.taskName}" (Task ID ${entry.updated.taskId}): ` +
        entry.changes.map((c) => `${c.label}: ${c.from} → ${c.to}`).join("; ") + ".",
      prev: entry.previous,
      next: entry.updated,
    });
  } catch (err) {
    console.error("Task history audit log failed:", err);
  }
  return entry;
}

// ── Occurrences ───────────────────────────────────────────────────────────

// Creates (or returns) a task's occurrence for one Philippine day. The
// unique (task, occurrenceDate) index is the duplicate guard: a request
// that loses a concurrent upsert gets the winner's document back.
async function upsertTaskOccurrence(task, occurrenceDate) {
  try {
    return await TaskOccurrence.findOneAndUpdate(
      { task: task._id, occurrenceDate },
      {
        $setOnInsert: {
          task: task._id,
          personnel: task.personnel?._id || task.personnel,
          category: task.category || "Secondary",
          occurrenceDate,
          status: "Pending",
        },
      },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );
  } catch (err) {
    if (err?.code === 11000) {
      const winner = await TaskOccurrence.findOne({ task: task._id, occurrenceDate });
      if (winner) return winner;
    }
    throw err;
  }
}

// ── Task Scheduler ────────────────────────────────────────────────────────
//
// Runs every minute on the server (Asia/Manila; registered in
// cron/notificationJobs.js), on every database (re)connect and at startup.
// It works only from what is saved in the database -- Task Time, status,
// Due Date, occurrences and notifications -- never from a browser, so:
//   * reminders go out when the Task Time is reached even if nobody has the
//     app open;
//   * after a restart the next run sends any reminder of today that came due
//     while the server was down (nothing is kept in memory);
//   * editing a task's time, completing, deactivating, archiving or deleting
//     it takes effect on the next run, with no job to update or cancel.
//
// Task Reminder (type reminder) -- only to the person who does the task:
//   Primary / Secondary: the assigned Farmer, once per Philippine day at the
//     Task Time, while that day's (Primary) or the task's (Secondary)
//     occurrence is not Completed. Secondary reminders stop once the Due Date
//     has passed (the task is then Overdue).
//   My Tasks (PersonalTodo): the task's creator, the same way, while Pending.
//   A reminder is only sent for a scheduled moment at or after the time the
//   Task Time was set, so a task created (or moved) after today's time first
//   reminds tomorrow. sourceId task_reminder_<task>_<day> /
//   todo_reminder_<todo>_<day>: at most one per task per day, so re-runs,
//   restarts and Task Time changes never duplicate one.
//
// Overdue + Owner notification (assigned Farmer tasks only):
//   Primary: a day's occurrence still Pending after that day ended (12:00 AM
//     Asia/Manila -- the Farmer can submit it until then) becomes Overdue;
//     "Task Not Completed" to the Owner. sourceId task_overdue_<occurrence>.
//   Secondary: Pending after its Due Date ended -> Overdue; "Task Overdue"
//     to the Owner. sourceId task_overdue_<task>_<due date>. If the Owner
//     moves the Due Date to a later day, it goes back to Pending (and a new
//     missed Due Date is a new event). A Secondary task without a Due Date is
//     never Overdue.
//   Only recent deadlines (the last 2 days) are notified, so deploying this
//   does not flood the Owner with years-old tasks; older ones are only
//   marked Overdue.

const REMINDER_TITLE_AT_TIME = "Task Reminder";
const OVERDUE_NOTIFY_WINDOW_DAYS = 2;
const taskReminderSourceId = (taskId, day) => `task_reminder_${taskId}_${day}`;
const todoReminderSourceId = (todoId, day) => `todo_reminder_${todoId}_${day}`;
const occurrenceOverdueSourceId = (occurrenceId) => `task_overdue_${occurrenceId}`;
const secondaryOverdueSourceId = (taskId, dueDay) => `task_overdue_${taskId}_${dueDay}`;

function reminderDue(task, day, hm) {
  if (!task.taskTime || !TASK_TIME_RE.test(task.taskTime) || hm < task.taskTime) return false;
  const anchor = task.taskTimeSetAt || task.createdAt;
  return !anchor || scheduledInstant(day, task.taskTime) >= new Date(anchor);
}

async function existingSourceIds(ids) {
  if (!ids.length) return new Set();
  const rows = await Notification.find({ sourceId: { $in: ids } }).select("sourceId").lean();
  return new Set(rows.map((n) => n.sourceId));
}

async function processAssignedTasks(now) {
  const day = phDayAt(now);
  const hm = phTimeAt(now);
  const recentFrom = addDays(day, -OVERDUE_NOTIFY_WINDOW_DAYS);
  const result = { reminders: 0, overdue: 0, reopened: 0 };

  const tasks = await PersonnelTask.find({
    archived: false,
    active: { $ne: false },
    linkedPersonalTodo: null,
    status: { $ne: "Archived" },
    personnel: { $ne: null },
  })
    .populate({ path: "personnel", select: "user status", populate: { path: "user", select: "name role status" } })
    .lean();

  const assigned = tasks.filter((t) => {
    const user = t.personnel?.user;
    return user && user.role === "Farmer" && user.status === "Active" && t.personnel.status !== "Inactive";
  });
  if (!assigned.length) return result;

  const primary = assigned.filter((t) => t.category === "Primary");
  const secondary = assigned.filter((t) => t.category !== "Primary");

  // Today's occurrence of every Primary task, so a day the Farmer never
  // opened the app is still tracked (and can become Overdue).
  const todays = await TaskOccurrence.find({ task: { $in: primary.map((t) => t._id) }, occurrenceDate: day })
    .select("task").lean();
  const hasToday = new Set(todays.map((o) => String(o.task)));
  for (const task of primary) {
    if (!hasToday.has(String(task._id))) await upsertTaskOccurrence(task, day);
  }

  const occurrences = await TaskOccurrence.find({
    task: { $in: assigned.map((t) => t._id) },
    $or: [{ category: "Secondary" }, { occurrenceDate: { $gte: recentFrom } }],
  })
    .select("task category occurrenceDate status overdueNotifiedAt")
    .sort({ occurrenceDate: 1 })
    .lean();
  const byTask = new Map();
  for (const o of occurrences) {
    const key = String(o.task);
    if (!byTask.has(key)) byTask.set(key, []);
    byTask.get(key).push(o);
  }

  const ownerTarget = (task) => (task.assignedBy ? { userId: task.assignedBy } : { roles: ["Owner"] });
  const farmerName = (task) => task.personnel?.user?.name || "the assigned Farmer";
  const timeText = (task) => formatTaskTime(task.taskTime) || "Not set";

  // Primary: a past day's occurrence still Pending -> Overdue.
  for (const task of primary) {
    for (const occ of byTask.get(String(task._id)) || []) {
      if (occ.status !== "Pending" || occ.occurrenceDate >= day || occ.occurrenceDate < recentFrom) continue;
      const marked = await TaskOccurrence.findOneAndUpdate(
        { _id: occ._id, status: "Pending" },
        { $set: { status: "Overdue" } },
        { returnDocument: "after" }
      );
      if (!marked) continue;
      result.overdue += 1;
      const n = await createNotification({
        title: "Task Not Completed",
        description:
          `Farmer ${farmerName(task)} has not completed the task: ${task.work}. ` +
          `Category: Primary Task · Scheduled Time: ${timeText(task)} · Date: ${longDay(occ.occurrenceDate)} · Status: Overdue`,
        category: "task",
        type: "alert",
        ...ownerTarget(task),
        referenceId: task._id,
        referenceModel: "PersonnelTask",
        sourceId: occurrenceOverdueSourceId(occ._id),
      });
      if (n) await TaskOccurrence.updateOne({ _id: occ._id }, { $set: { overdueNotifiedAt: new Date() } });
    }
  }

  // Secondary: Due Date passed without a submission -> Overdue (or back to
  // Pending when the Owner moved the Due Date later).
  for (const task of secondary) {
    const dueDay = dueDayOf(task.dueDate);
    let occ = (byTask.get(String(task._id)) || [])[0] || null;
    // Done: its occurrence is Completed, or (older records) the task itself
    // was marked Completed -- never Overdue, never reminded.
    if (occ?.status === "Completed") continue;
    if (task.status === "Completed") {
      // Undo an Overdue an earlier version set on such a task.
      if (occ?.status === "Overdue") {
        await TaskOccurrence.updateOne({ _id: occ._id, status: "Overdue" }, { $set: { status: "Pending", overdueNotifiedAt: null } });
        result.reopened += 1;
      }
      continue;
    }

    if (!dueDay || dueDay >= day) {
      if (occ?.status === "Overdue") {
        await TaskOccurrence.updateOne({ _id: occ._id, status: "Overdue" }, { $set: { status: "Pending", overdueNotifiedAt: null } });
        result.reopened += 1;
      }
      continue;
    }

    if (occ?.status === "Overdue" && occ.overdueNotifiedAt) continue; // already handled
    if (!occ) occ = (await upsertTaskOccurrence(task, day)).toObject();
    if (occ.status === "Pending") {
      await TaskOccurrence.updateOne({ _id: occ._id, status: "Pending" }, { $set: { status: "Overdue" } });
      result.overdue += 1;
    }
    if (dueDay < recentFrom) continue;
    const n = await createNotification({
      title: "Task Overdue",
      description:
        `Farmer ${farmerName(task)} has not completed the task: ${task.work} by its due date. ` +
        `Category: Secondary Task · Scheduled Time: ${timeText(task)} · Due Date: ${longDay(dueDay)} · Status: Overdue`,
      category: "task",
      type: "alert",
      ...ownerTarget(task),
      referenceId: task._id,
      referenceModel: "PersonnelTask",
      sourceId: secondaryOverdueSourceId(task._id, dueDay),
    });
    if (n) await TaskOccurrence.updateOne({ _id: occ._id }, { $set: { overdueNotifiedAt: n.createdAt || new Date() } });
  }

  // Task Reminders for the assigned Farmer.
  const occNow = await TaskOccurrence.find({ task: { $in: assigned.map((t) => t._id) } })
    .select("task category occurrenceDate status")
    .sort({ occurrenceDate: 1 })
    .lean();
  const doneToday = new Set(occNow.filter((o) => o.occurrenceDate === day && o.status === "Completed").map((o) => String(o.task)));
  const lifetime = new Map();
  for (const o of occNow) if (!lifetime.has(String(o.task))) lifetime.set(String(o.task), o);

  const due = assigned.filter((task) => {
    if (!reminderDue(task, day, hm)) return false;
    if (task.category === "Primary") return !doneToday.has(String(task._id));
    if (task.status === "Completed") return false;
    const occ = lifetime.get(String(task._id));
    if (occ && occ.status !== "Pending") return false; // Completed or Overdue
    const dueDay = dueDayOf(task.dueDate);
    return !dueDay || day <= dueDay;
  });
  const sent = await existingSourceIds(due.map((t) => taskReminderSourceId(t._id, day)));
  for (const task of due) {
    const sourceId = taskReminderSourceId(task._id, day);
    if (sent.has(sourceId)) continue;
    const category = task.category === "Primary" ? "Primary Task" : "Secondary Task";
    const dueDay = dueDayOf(task.dueDate);
    const n = await createNotification({
      title: REMINDER_TITLE_AT_TIME,
      description:
        `${task.work} · Category: ${category} · Scheduled Time: ${formatTaskTime(task.taskTime)} · ` +
        `Assigned Farmer: ${farmerName(task)}${dueDay ? ` · Due Date: ${longDay(dueDay)}` : ""}. ` +
        "It is time to perform your assigned task.",
      category: "task",
      type: "reminder",
      userId: task.personnel.user._id,
      referenceId: task._id,
      referenceModel: "PersonnelTask",
      sourceId,
    });
    if (n?.$locals?.wasCreated) {
      result.reminders += 1;
      await PersonnelTask.updateOne({ _id: task._id }, { $set: { lastReminderDay: day } });
    }
  }
  return result;
}

async function processPersonalTasks(now) {
  const day = phDayAt(now);
  const hm = phTimeAt(now);
  const todos = await PersonalTodo.find({
    archived: false,
    status: "Pending",
    taskTime: { $nin: [null, ""] },
  })
    .populate({ path: "user", select: "name role status" })
    .lean();

  const due = todos.filter((todo) => {
    if (!todo.user || todo.user.status !== "Active") return false;
    if (!reminderDue(todo, day, hm)) return false;
    const dueDay = dueDayOf(todo.dueDate);
    return !dueDay || day <= dueDay;
  });
  const sent = await existingSourceIds(due.map((t) => todoReminderSourceId(t._id, day)));
  let reminders = 0;
  for (const todo of due) {
    const sourceId = todoReminderSourceId(todo._id, day);
    if (sent.has(sourceId)) continue;
    const dueDay = dueDayOf(todo.dueDate);
    const n = await createNotification({
      title: REMINDER_TITLE_AT_TIME,
      description:
        `${todo.title} · Category: My Task · Scheduled Time: ${formatTaskTime(todo.taskTime)}` +
        `${dueDay ? ` · Due Date: ${longDay(dueDay)}` : ""}. It is time to perform your task.`,
      category: "task",
      type: "reminder",
      userId: todo.user._id,
      referenceId: todo._id,
      referenceModel: "PersonalTodo",
      sourceId,
    });
    if (n?.$locals?.wasCreated) {
      reminders += 1;
      await PersonalTodo.updateOne({ _id: todo._id }, { $set: { lastReminderDay: day } });
    }
  }
  return { reminders };
}

// One pass at a time (the minute tick and a reconnect can fire together).
let scheduleRunning = null;
async function runTaskSchedule({ now = new Date(), trigger = "manual" } = {}) {
  if (scheduleRunning) return scheduleRunning;
  scheduleRunning = (async () => {
    try {
      const assigned = await processAssignedTasks(now);
      const personal = await processPersonalTasks(now);
      return { day: phDayAt(now), time: phTimeAt(now), ...assigned, reminders: assigned.reminders + personal.reminders };
    } finally {
      scheduleRunning = null;
    }
  })();
  const result = await scheduleRunning;
  if (trigger !== "test" && (result.reminders || result.overdue)) {
    // reminders: new in-app Task Reminders (Task Time reached) this run.
    // overdue: occurrences this run changed from Pending to Overdue (each
    // only once -- the update only matches a Pending occurrence).
    console.log(
      `Task scheduler (${trigger}): ${result.reminders} Task Time reminder(s) created, ` +
        `${result.overdue} task occurrence(s) newly marked Overdue at ${result.day} ${result.time} (Asia/Manila).`
    );
  }
  return result;
}

module.exports = {
  runDailyTaskReminders,
  reminderSourceId,
  REMINDER_TITLE,
  // Task Time + history
  TASK_TIME_RE,
  parseTaskTime,
  formatTaskTime,
  dueDayOf,
  phDayAt,
  phTimeAt,
  phLongDate,
  phClock,
  taskSnapshot,
  buildChangeEntry,
  recordTaskChange,
  upsertTaskOccurrence,
  // Scheduler
  runTaskSchedule,
  taskReminderSourceId,
  todoReminderSourceId,
};
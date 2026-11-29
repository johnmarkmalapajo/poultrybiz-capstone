const fs = require("fs");
const Personnel = require("../models/Personnel");
const PersonnelTask = require("../models/PersonnelTask");
const TaskOccurrence = require("../models/TaskOccurrence");
const { createAuditLog } = require("./auditController");
const { createNotification } = require("./notificationController");
const Archive = require("../models/Archive");
const { createArchiveEntry } = require("./archiveController");
const { canUseCategory } = require("../utils/moduleRegistry");
const { phToday } = require("../utils/dateGuard");
const {
  parseTaskTime,
  formatTaskTime,
  phLongDate,
  phClock,
  taskSnapshot,
  buildChangeEntry,
  recordTaskChange,
  upsertTaskOccurrence,
} = require("../utils/taskReminders");
const path = require("path");
const { detectImageType, sendStoredImage } = require("./profileController");

function canManageTaskFor(requesterRole, targetRole, isSelf, { allowSelfBypass = true } = {}) {
  if (isSelf && allowSelfBypass) return true;
  if (requesterRole === "Owner") return true;
  return false;
}

const taskError = (status, message) => Object.assign(new Error(message), { status });

// A task the Owner assigned through Personnel / Owner To Do (Primary or
// Secondary). The only PersonnelTasks a non-Owner may ever change through
// these endpoints are the mirror records of their own Personal To-Dos
// (`linkedPersonalTodo` set), which personalTodoController keeps in sync.
const isOwnerAssigned = (task) => !task.linkedPersonalTodo;

const OWNER_ONLY_TASK_MESSAGE = "Only the Owner can manage tasks assigned by the Owner.";

// A Farmer may only read the task list of their OWN Personnel record (never
// another Farmer's tasks); the Owner may read anyone's. Enforced here, not
// just by hiding pages in the UI.
async function canReadPersonnelTasks(req, personnelId) {
  if (req.user.role === "Owner") return true;
  const own = await Personnel.findOne({ user: req.user.id }).select("_id").lean();
  return Boolean(own && String(own._id) === String(personnelId));
}

// Task Time for the API: "HH:mm" plus its 12-hour label.
const taskTimeFields = (task) => ({
  taskTime: task.taskTime || null,
  taskTimeLabel: formatTaskTime(task.taskTime) || null,
});

// Removes a Photo Proof file left on disk when its submission is rejected.
// New uploads are kept in memory (middleware/taskProofUpload.js), so there
// is normally nothing to remove; kept for safety.
function discardUploadedProof(file) {
  if (!file?.path) return;
  fs.unlink(file.path, () => {});
}

const PROOF_EXT = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif" };

// Due Date: an optional calendar deadline. Never applicable to Primary
// tasks (perpetually recurring); optional for Secondary. Returns null when
// omitted/empty, or a Date when provided; throws a 400 taskError on an
// unparseable value.
function parseOptionalDueDate(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const d = new Date(raw);
  if (isNaN(d.getTime())) {
    throw taskError(400, "Due Date must be a valid date.");
  }
  return d;
}

// Lazily creates (or returns the existing) occurrence for a task on a given
// PH day. Primary tasks are keyed by (task, today) so a brand-new Pending
// occurrence appears every calendar day without any cron job. Secondary
// tasks are one-off assignments, not daily-recurring ones, so they only
// ever get ONE lifetime occurrence: once one exists for the task (whatever
// its date), it is reused and never regenerated, even across days.
//
// The unique (task, occurrenceDate) index on TaskOccurrence is the
// authoritative duplicate guard: upsert here can race under concurrent
// requests, and whichever loses the race simply gets the winner's document
// back via the findOne fallback instead of throwing.
async function getOrCreateOccurrence(task) {
  if (task.category === "Primary") {
    const today = phToday();
    return upsertOccurrence(task, today);
  }

  // Secondary: reuse the single existing occurrence if there is one.
  const existing = await TaskOccurrence.findOne({ task: task._id }).sort({ occurrenceDate: 1 });
  if (existing) return existing;
  return upsertOccurrence(task, phToday());
}

// Shared with the task scheduler (utils/taskReminders.js).
const upsertOccurrence = upsertTaskOccurrence;

exports.getPersonnelTasks = async (req, res) => {
  try {
    if (!(await canReadPersonnelTasks(req, req.params.id))) {
      return res.status(403).json({
        success: false,
        message: "You can only view your own tasks.",
      });
    }

    const tasks = await PersonnelTask.find({
  personnel: req.params.id,
})
.populate({
  path: "assignedBy",
  select: "name",
})
.sort({
  assignedDate: -1,
  createdAt: -1,
});

    // Completion of an assigned task is recorded on its occurrence (Proof
    // of Completion), not on the task: a Primary task is done for the day
    // when today's occurrence is Completed; a one-off Secondary task when
    // its single occurrence is. Read-only lookup -- no occurrence is
    // created here. Used by View Personnel's Tasks filter.
    const today = phToday();
    const occurrences = tasks.length
      ? await TaskOccurrence.find({ task: { $in: tasks.map((t) => t._id) } })
          .select("task occurrenceDate status submittedAt")
          .sort({ occurrenceDate: 1 })
          .lean()
      : [];
    const occurrenceFor = (task) => {
      const own = occurrences.filter((o) => String(o.task) === String(task._id));
      return task.category === "Primary"
        ? own.find((o) => o.occurrenceDate === today) || null
        : own[0] || null;
    };

    res.json({
  success: true,
  records: tasks.map((task) => ({
    _id: task._id,
    title: task.work,
    type: task.module,
    description: task.description,
    category: task.category || "Secondary",
    active: task.active !== false,
    assignedDate: task.assignedDate,
    dueDate: task.dueDate,
    ...taskTimeFields(task),
    status: task.status,
    occurrenceStatus: occurrenceFor(task)?.status || null,
    changeHistory: task.changeHistory || [],
    occurrenceCompletedAt: occurrenceFor(task)?.submittedAt || null,
    remarks: task.remarks,
    assignedBy: task.assignedBy?.name || "Unknown",

    linkedPersonalTodo: task.linkedPersonalTodo,

    personnel: task.personnel,
    createdAt: task.createdAt,
    // Alias for the UI's "Date Created" columns -- always the
    // backend-generated creation timestamp, never editable.
    dateCreated: task.createdAt,
    archived: task.archived,
    archivedAt: task.archivedAt,
    archivedBy: task.archivedBy,
  })),
});
  } catch (error) {
    console.error("Get Personnel Tasks Error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to fetch personnel tasks.",
    });
  }
};

exports.getPersonnelTask = async (req, res) => {
  try {
    if (!(await canReadPersonnelTasks(req, req.params.id))) {
      return res.status(403).json({
        success: false,
        message: "You can only view your own tasks.",
      });
    }

    const task = await PersonnelTask.findOne({
      _id: req.params.taskId,
      personnel: req.params.id,
    });

    if (!task) {
      return res.status(404).json({
        success: false,
        message: "Task not found.",
      });
    }

    res.json({
      success: true,
      task,
    });
  } catch (error) {
    console.error("Get Personnel Task Error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to fetch task.",
    });
  }
};

exports.createPersonnelTask = async (req, res) => {
  try {

    const personnel = await Personnel.findById(req.params.id).populate("user");

    if (!personnel) {
      return res.status(404).json({
        success: false,
        message: "Personnel not found.",
      });
    }

    const targetRole = personnel.user?.role || "";
    const isSelf = String(personnel.user?._id) === String(req.user.id);
    if (!canManageTaskFor(req.user.role, targetRole, isSelf, { allowSelfBypass: false })) {
      return res.status(403).json({
        success: false,
        message: "You don't have permission to assign a task to this personnel.",
      });
    }

    if (personnel.archived) {
      return res.status(400).json({
        success: false,
        message: "Cannot assign a task to an archived personnel record.",
      });
    }
    if (personnel.user?.status && personnel.user.status !== "Active") {
      return res.status(400).json({
        success: false,
        message: "Cannot assign a task to an inactive user.",
      });
    }

    const category = req.body.type || req.body.module || "";
    if (!canUseCategory(category, req.user.role)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to use this Category.",
      });
    }

    const status = req.body.status || "Pending";
    if (!["Pending", "Completed", "Archived"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid status.",
      });
    }

    const taskCategory = req.body.category || "Secondary";
    if (!["Primary", "Secondary"].includes(taskCategory)) {
      return res.status(400).json({
        success: false,
        message: "Task category must be Primary or Secondary.",
      });
    }

    // Task Time (the exact time the task should be done) is required for
    // every category, including Primary.
    const taskTime = parseTaskTime(req.body.taskTime, { required: true });

    // Due Date is never applicable to Primary tasks (perpetually
    // recurring); optional for Secondary.
    const dueDate = taskCategory === "Secondary"
      ? parseOptionalDueDate(req.body.dueDate)
      : null;

    const task = await PersonnelTask.create({
  personnel: personnel._id,
  assignedBy: req.user.id,

  module: category,
  work: req.body.title || req.body.work,
  category: taskCategory,
  active: true,
  taskTime,
  taskTimeSetAt: new Date(),

  description: req.body.description || "",
  assignedDate: req.body.assignedDate || new Date(),
  dueDate,
  status,
  remarks: req.body.remarks || "",
});

await createAuditLog({
  req,
  module: "ToDo",
  action: "Added",
  description: `Created ${taskCategory} task "${task.work}" (Module: ${category || "—"}) for personnel.`,
});

if (personnel.user?._id) {
  await createNotification({
    title: taskCategory === "Primary" ? "New Primary Task" : "New Secondary Task",
    description: `${req.user.name} assigned you a new ${taskCategory.toLowerCase()} task: "${task.work}" (Task Time: ${formatTaskTime(task.taskTime)}).`,
    category: "task",
    type: "alert",
    userId: personnel.user._id,
    referenceId: task._id,
    referenceModel: "PersonnelTask",
  });
}

    res.status(201).json({
      success: true,
      message: "Task created successfully.",
      task,
    });
  } catch (error) {
    if (!error.status) console.error("Create Personnel Task Error:", error);

    res.status(error.status || 500).json({
      success: false,
      message: error.status ? error.message : "Unable to create task.",
    });
  }
};

exports.updatePersonnelTask = async (req, res) => {
  try {
    const existing = await PersonnelTask.findById(req.params.taskId).populate({
      path: "personnel",
      populate: { path: "user" },
    });

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: "Task not found.",
      });
    }

    const targetRole = existing.personnel?.user?.role || "";
    const isSelf = String(existing.personnel?.user?._id) === String(req.user.id);
    if (!canManageTaskFor(req.user.role, targetRole, isSelf)) {
      return res.status(403).json({
        success: false,
        message: "You don't have permission to manage this task.",
      });
    }

    // Farmers must never activate/deactivate (or otherwise edit) a task the
    // Owner assigned to them -- the self-bypass above only exists for their
    // own Personal To-Do mirror records.
    if (req.user.role !== "Owner" && isOwnerAssigned(existing)) {
      return res.status(403).json({
        success: false,
        message: OWNER_ONLY_TASK_MESSAGE,
      });
    }

    const updateData = { ...req.body };

    // Fields that are never set through this endpoint: Estimated Duration
    // was replaced by Task Time; the history and reminder bookkeeping are
    // written only by the server.
    delete updateData.estimatedDuration;
    delete updateData.changeHistory;
    delete updateData.taskTimeSetAt;
    delete updateData.lastReminderDay;
    if (updateData.title !== undefined && updateData.work === undefined) updateData.work = updateData.title;
    delete updateData.title;

    const previousSnapshot = taskSnapshot(existing, { kind: "Assigned", farmerName: existing.personnel?.user?.name });

    // Date Created is backend-generated and must never be overwritten by an
    // edit, however it arrives in the request body; "_id" is likewise never
    // something a PATCH-style body should be allowed to touch.
    delete updateData.createdAt;
    delete updateData._id;

    let reassignedTo = null;
    if (updateData.personnelId && String(updateData.personnelId) !== String(existing.personnel?._id)) {
      const newPersonnel = await Personnel.findById(updateData.personnelId).populate("user");
      if (!newPersonnel) {
        return res.status(404).json({
          success: false,
          message: "Selected personnel not found.",
        });
      }
      const canReassign = req.user.role === "Owner";
      if (!canReassign) {
        return res.status(403).json({
          success: false,
          message: "You don't have permission to reassign to this person.",
        });
      }
      updateData.personnel = newPersonnel._id;
      reassignedTo = newPersonnel;
    }
    delete updateData.personnelId;

    if (updateData.status && !["Pending", "Completed", "Archived"].includes(updateData.status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid status.",
      });
    }

    if (updateData.category !== undefined && !["Primary", "Secondary"].includes(updateData.category)) {
      return res.status(400).json({
        success: false,
        message: "Task category must be Primary or Secondary.",
      });
    }

    let activeChange = null;
    if (updateData.active !== undefined) {
      updateData.active = updateData.active === true || updateData.active === "true";
      const wasActive = existing.active !== false;
      if (updateData.active !== wasActive) {
        activeChange = updateData.active ? "Reactivated" : "Deactivated";
      }
    }

    // Task Time: validated whenever it is sent, and cannot be cleared.
    // Changing it restarts the reminder schedule from the new time (see
    // utils/taskReminders.js): one reminder per day, so no duplicates.
    if (updateData.taskTime !== undefined) {
      updateData.taskTime = parseTaskTime(updateData.taskTime, { required: true });
      if (updateData.taskTime !== (existing.taskTime || null)) updateData.taskTimeSetAt = new Date();
    }

    // Due Date is never applicable to Primary tasks. Force it back to null
    // if the task is (or is being changed to) Primary -- a due date left
    // over from before a category change would otherwise linger
    // meaninglessly on a perpetually-recurring task. Optional for
    // Secondary; validate it when sent.
    const effectiveCategory = updateData.category !== undefined ? updateData.category : existing.category;
    if (effectiveCategory === "Primary") {
      updateData.dueDate = null;
    } else if (updateData.dueDate !== undefined) {
      updateData.dueDate = parseOptionalDueDate(updateData.dueDate);
    }

    const newCategory = updateData.type || updateData.module;
    if (newCategory !== undefined) {
      if (!canUseCategory(newCategory, req.user.role)) {
        return res.status(403).json({
          success: false,
          message: "You are not authorized to use this Category.",
        });
      }
      updateData.module = newCategory;
      delete updateData.type;
    }

    if (
      updateData.status === "Completed" &&
      !updateData.completedDate
    ) {
      updateData.completedDate = new Date();
    }

    const task = await PersonnelTask.findByIdAndUpdate(
      req.params.taskId,
      updateData,
      {
        returnDocument: "after",
        runValidators: true,
      }
    );

    if (!task) {
      return res.status(404).json({
        success: false,
        message: "Task not found.",
      });
    }

    // Modification history: previous and updated values, only when
    // something actually changed.
    await recordTaskChange(
      PersonnelTask,
      task._id,
      buildChangeEntry(
        previousSnapshot,
        taskSnapshot(task, {
          kind: "Assigned",
          farmerName: reassignedTo ? reassignedTo.user?.name : existing.personnel?.user?.name,
        }),
        req.user
      ),
      { module: "To Do" }
    );

    await createAuditLog({
      req,
      module: "ToDo",
      action: "Edited",
      description: reassignedTo
        ? `Reassigned task "${task.work}" to ${reassignedTo.user?.name || "another person"}.`
        : activeChange
        ? `${activeChange} ${task.category || "Secondary"} task "${task.work}".`
        : updateData.status === "Completed"
        ? `Marked task "${task.work}" as Completed.`
        : `Updated task "${task.work}".`,
    });

    if (reassignedTo?.user?._id) {
      await createNotification({
        title: "Task Reassigned",
        description: `${req.user.name} reassigned a task to you: "${task.work}".`,
        category: "task",
        type: "alert",
        userId: reassignedTo.user._id,
        referenceId: task._id,
        referenceModel: "PersonnelTask",
      });
    }

    const isCompleting = updateData.status === "Completed" && existing.status !== "Completed";
    if (
      isCompleting &&
      existing.assignedBy &&
      String(existing.assignedBy) !== String(req.user.id)
    ) {
      await createNotification({
        title: "Assigned Task Completed",
        description: `${req.user.name} marked your assigned task "${task.work}" as completed.`,
        category: "task",
        type: "alert",
        userId: existing.assignedBy,
        referenceId: task._id,
        referenceModel: "PersonnelTask",
      });
    }

    if (!isCompleting && !reassignedTo && existing.personnel?.user?._id) {
      const assigneeUserId = existing.personnel.user._id;
      if (String(assigneeUserId) !== String(req.user.id)) {
        await createNotification({
          title: activeChange ? `Task ${activeChange}` : "Assigned Task Updated",
          description: activeChange === "Deactivated"
            ? `${req.user.name} deactivated your ${(task.category || "Secondary").toLowerCase()} task "${task.work}". It no longer appears in your To Do list.`
            : activeChange === "Reactivated"
            ? `${req.user.name} reactivated your ${(task.category || "Secondary").toLowerCase()} task "${task.work}". It is back in your To Do list.`
            : `${req.user.name} updated your assigned task: "${task.work}".`,
          category: "task",
          type: "alert",
          userId: assigneeUserId,
          referenceId: task._id,
          referenceModel: "PersonnelTask",
        });
      }
    }

    res.json({
      success: true,
      message: "Task updated successfully.",
      task,
    });
  } catch (error) {
    if (!error.status) console.error("Update Personnel Task Error:", error);

    res.status(error.status || 500).json({
      success: false,
      message: error.status ? error.message : "Unable to update task.",
    });
  }
};

exports.archivePersonnelTask = async (req, res) => {
  try {
    const task = await PersonnelTask.findById(req.params.taskId).populate({
      path: "personnel",
      populate: { path: "user" },
    });

    if (!task) {
      return res.status(404).json({
        success: false,
        message: "Task not found.",
      });
    }

    const targetRole = task.personnel?.user?.role || "";
    const isSelf = String(task.personnel?.user?._id) === String(req.user.id);

    if (!canManageTaskFor(req.user.role, targetRole, isSelf)) {
      return res.status(403).json({
        success: false,
        message: "You don't have permission to archive this task.",
      });
    }

    if (req.user.role !== "Owner" && isOwnerAssigned(task)) {
      return res.status(403).json({
        success: false,
        message: OWNER_ONLY_TASK_MESSAGE,
      });
    }

    task.archived = true;
    task.archivedAt = new Date();
    task.archivedBy = req.user.name;

    await task.save();

    await createArchiveEntry({
      module: "To Do",
      moduleKey: "pb_todo",
      recordId: task._id,
      recordName: task.work,
      archivedBy: req.user.name,
      payload: task.toObject(),
    });

    await createAuditLog({
      user: req.user.name,
      role: req.user.role,
      module: "To Do",
      action: "Archived",
      description: `Archived task "${task.work}".`,
      prev: task,
      next: null,
    });

    return res.json({
      success: true,
      message: "Task archived successfully.",
    });

  } catch (error) {
    console.error(error);

    return res.status(500).json({
      success: false,
      message: "Unable to archive task.",
    });
  }
};

exports.restorePersonnelTask = async (req, res) => {
  try {
    const task = await PersonnelTask.findById(req.params.taskId).populate({
      path: "personnel",
      populate: { path: "user" },
    });

    if (!task) {
      return res.status(404).json({
        success: false,
        message: "Task not found.",
      });
    }

    // Same rule as archive: restoring is the Owner's decision for any task
    // the Owner assigned; a Farmer may only restore their own mirror record.
    const isSelf = String(task.personnel?.user?._id) === String(req.user.id);
    if (
      !canManageTaskFor(req.user.role, task.personnel?.user?.role || "", isSelf) ||
      (req.user.role !== "Owner" && isOwnerAssigned(task))
    ) {
      return res.status(403).json({
        success: false,
        message: OWNER_ONLY_TASK_MESSAGE,
      });
    }

    task.archived = false;
    task.archivedAt = null;
    task.archivedBy = null;

    await task.save();

    await Archive.findOneAndDelete({
      moduleKey: "pb_todo",
      recordId: task._id,
    });

    await createAuditLog({
      user: req.user.name,
      role: req.user.role,
      module: "To Do",
      action: "Restored",
      description: `Restored task "${task.work}".`,
      prev: null,
      next: task,
    });

    return res.json({
      success: true,
      message: "Task restored successfully.",
    });

  } catch (error) {
    console.error(error);

    return res.status(500).json({
      success: false,
      message: "Unable to restore task.",
    });
  }
};
exports.deletePersonnelTask = async (req, res) => {
  try {
    const task = await PersonnelTask.findById(req.params.taskId).populate({
      path: "personnel",
      populate: { path: "user" },
    });

    if (!task) {
      return res.status(404).json({
        success: false,
        message: "Task not found.",
      });
    }

    const targetRole = task.personnel?.user?.role || "";
    const isSelf = String(task.personnel?.user?._id) === String(req.user.id);
    if (!canManageTaskFor(req.user.role, targetRole, isSelf)) {
      return res.status(403).json({
        success: false,
        message: "You don't have permission to manage this task.",
      });
    }

    if (req.user.role !== "Owner" && isOwnerAssigned(task)) {
      return res.status(403).json({
        success: false,
        message: OWNER_ONLY_TASK_MESSAGE,
      });
    }

    // Only the task definition is removed. Its TaskOccurrence records stay,
    // and each completed one keeps its own title/description snapshot, so
    // Task History is never lost.
    await PersonnelTask.findByIdAndDelete(req.params.taskId);

    await Archive.findOneAndDelete({
      moduleKey: "pb_todo",
      recordId: task._id,
    });

    await createAuditLog({
      req,
      module: "ToDo",
      action: "Deleted",
      description: `Deleted task "${task.work}".`,
    });

    res.json({
      success: true,
      message: "Task deleted successfully.",
    });
  } catch (error) {
    console.error("Delete Personnel Task Error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to delete task.",
    });
  }
};

// Farmer-facing: the authenticated Farmer's own Primary + Secondary tasks,
// each merged with today's (or, for a one-off Secondary task, its single
// lifetime) occurrence. Generates missing occurrences lazily -- no cron
// job is required for the daily reset.
exports.getMyTasksToday = async (req, res) => {
  try {
    const personnel = await Personnel.findOne({ user: req.user.id });

    // The Philippine calendar day the backend used for every occurrence in
    // this response. The To Do page compares it with the current PH date to
    // know when a new day has started and it must reload.
    const today = phToday();

    if (!personnel) {
      return res.json({ success: true, today, primary: [], secondary: [] });
    }

    const tasks = await PersonnelTask.find({
      personnel: personnel._id,
      archived: false,
      active: { $ne: false },
      // A personal task's internal mirror record is not an assigned task:
      // it is listed once, under My Tasks (from PersonalTodo).
      linkedPersonalTodo: null,
    }).sort({ createdAt: -1 });

    const result = [];
    for (const task of tasks) {
      const occurrence = await getOrCreateOccurrence(task);
      result.push({
        _id: task._id,
        title: task.work,
        description: task.description,
        type: task.module,
        category: task.category || "Secondary",
        dueDate: task.dueDate,
        ...taskTimeFields(task),
        dateCreated: task.createdAt,
        changeHistory: task.changeHistory || [],
        occurrence: {
          _id: occurrence._id,
          occurrenceDate: occurrence.occurrenceDate,
          status: occurrence.status,
          photoProofUrl: occurrence.photoProofUrl,
          remarks: occurrence.remarks,
          submittedAt: occurrence.submittedAt,
        },
      });
    }

    res.json({
      success: true,
      today,
      primary: result.filter((t) => t.category === "Primary"),
      secondary: result.filter((t) => t.category === "Secondary"),
    });
  } catch (error) {
    console.error("Get My Tasks Today Error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to fetch today's tasks.",
    });
  }
};

// Required Proof of Completion submission. Enforced server-side (not just
// hidden in the UI): a Farmer can only submit for an occurrence tied to
// their own Personnel record, photo + remarks are both mandatory, and the
// occurrence is only ever marked Completed after the photo is actually
// saved to disk and the full update commits -- a failed upload or a lost
// race against a duplicate submission never leaves the task falsely
// marked done.
exports.submitTaskOccurrence = async (req, res) => {
  try {
    const occurrence = await TaskOccurrence.findById(req.params.occurrenceId).populate({
      path: "personnel",
      populate: { path: "user" },
    });

    if (!occurrence) {
      throw taskError(404, "Task occurrence not found.");
    }

    const ownerUserId = occurrence.personnel?.user?._id;
    if (!ownerUserId || String(ownerUserId) !== String(req.user.id)) {
      throw taskError(403, "You can only submit Proof of Completion for your own tasks.");
    }

    if (occurrence.status === "Completed") {
      throw taskError(409, "Proof of Completion has already been submitted for this occurrence.");
    }
    // An Overdue Secondary task can still be submitted (it then becomes
    // Completed). An Overdue Primary occurrence is a day that has ended --
    // the check below sends the Farmer to today's occurrence instead.

    const remarks = (req.body.remarks || "").trim();
    if (!remarks) {
      throw taskError(400, "Remarks are required and cannot be empty or whitespace-only.");
    }
    if (remarks.length > 500) {
      throw taskError(400, "Remarks cannot exceed 500 characters.");
    }

    if (!req.file) {
      throw taskError(400, "A Photo Proof of Completion is required.");
    }

    // Fetched before the completion write so the task's title/description
    // can be snapshotted onto the occurrence exactly as they read "at the
    // time of completion" -- Task History must keep showing this wording
    // even if the Owner later edits or removes the task definition itself.
    const task = await PersonnelTask.findById(occurrence.task);

    // A deactivated, archived or deleted task no longer accepts new
    // completions (the Farmer's page may still show it if it was opened
    // before the Owner deactivated it).
    if (!task || task.archived || task.active === false) {
      throw taskError(409, "This task is no longer active. Refresh your To Do list.");
    }

    // A Primary occurrence belongs to exactly one Philippine calendar day.
    // If the page was left open past midnight, yesterday's occurrence is
    // closed -- the Farmer must submit for today's occurrence instead.
    if (occurrence.category === "Primary" && occurrence.occurrenceDate !== phToday()) {
      throw taskError(409, "A new day has started. Refresh your To Do list to submit today's task.");
    }

    // The photo is stored permanently in MongoDB on this occurrence (not
    // on the server's temporary disk). Its type is checked from the file's
    // actual content; anything that is not a real JPG / PNG / WEBP / GIF is
    // refused and the task stays as it was -- a submission is never
    // accepted without a stored proof.
    const photoBytes = req.file.buffer || null;
    const photoType = detectImageType(photoBytes);
    if (!photoType) {
      throw taskError(400, "The Photo Proof is not a valid JPG, PNG, WEBP or GIF image. Please choose another photo.");
    }
    const fileName = `taskproof-${Date.now()}-${Math.round(Math.random() * 1e9)}${PROOF_EXT[photoType]}`;
    // Served by GET /uploads/tasks/<file> straight from the database
    // (serveTaskProofImage), so it survives restarts and redeploys.
    const photoProofUrl = `/uploads/tasks/${fileName}`;
    const photoProofImage = {
      data: photoBytes,
      contentType: photoType,
      size: photoBytes.length,
      originalName: String(req.file.originalname || "").slice(0, 200),
      uploadedAt: new Date(),
    };

    // Atomic, condition-guarded update: only succeeds if this occurrence
    // was still Pending at the moment of the write, so two near-simultaneous
    // submissions for the same occurrence can never both "succeed".
    const updated = await TaskOccurrence.findOneAndUpdate(
      { _id: occurrence._id, status: { $in: ["Pending", "Overdue"] } },
      {
        $set: {
          status: "Completed",
          photoProofUrl,
          photoProofImage,
          remarks,
          submittedAt: new Date(),
          submittedBy: req.user.id,
          taskTitle: task?.work || "",
          taskDescription: task?.description || "",
        },
      },
      { returnDocument: "after" }
    );

    if (!updated) {
      throw taskError(409, "Proof of Completion has already been submitted for this occurrence.");
    }

    await createAuditLog({
      req,
      module: "ToDo",
      action: "Edited",
      description: `Submitted Proof of Completion for ${occurrence.category} task "${task?.work || ""}" (${occurrence.occurrenceDate}).`,
    });

    if (task?.assignedBy && String(task.assignedBy) !== String(req.user.id)) {
      // Points at the exact submission (the completed occurrence), so the
      // notification's View opens it in Personnel -> Task History. The
      // sourceId makes it one notification per submission.
      const submittedAt = updated.submittedAt || new Date();
      await createNotification({
        title: `${occurrence.category} Task Completed`,
        description:
          `Farmer ${req.user.name} has completed the task: ${task?.work || "a task"}. ` +
          `Category: ${occurrence.category} Task · Date Completed: ${phLongDate(submittedAt)} · ` +
          `Submission Time: ${phClock(submittedAt)} · Status: Completed`,
        category: "task",
        type: "alert",
        userId: task.assignedBy,
        referenceId: updated._id,
        referenceModel: "TaskOccurrence",
        sourceId: `task_completed_${updated._id}`,
      });
    }

    return res.json({
      success: true,
      message: "Proof of Completion submitted successfully.",
      occurrence: updated,
    });
  } catch (error) {
    discardUploadedProof(req.file);
    if (!error.status) console.error("Submit Task Occurrence Error:", error);

    return res.status(error.status || 500).json({
      success: false,
      message: error.status ? error.message : "Unable to submit Proof of Completion. Please try again.",
    });
  }
};

// Owner-side Personnel task history: every historical occurrence for one
// Farmer, optionally filtered by date range and Primary/Secondary category.
// A Farmer may view only their own history; an Owner may view anyone's.
// Occurrences are never overwritten day-to-day, so this always reflects the
// complete, permanent submission record even after "today's" occurrence
// has moved on.
exports.getTaskOccurrenceHistory = async (req, res) => {
  try {
    const personnel = await Personnel.findById(req.params.id).populate("user");

    if (!personnel) {
      return res.status(404).json({
        success: false,
        message: "Personnel not found.",
      });
    }

    const isSelf = String(personnel.user?._id) === String(req.user.id);
    if (!isSelf && req.user.role !== "Owner") {
      return res.status(403).json({
        success: false,
        message: "You don't have permission to view this task history.",
      });
    }

    // Task History is completed submissions only -- a Pending occurrence
    // is today's still-open task, not a submission, and belongs in the
    // Tasks section instead. This is intentionally not a query option.
    const filter = { personnel: personnel._id, status: "Completed" };

    if (req.query.category && ["Primary", "Secondary"].includes(req.query.category)) {
      filter.category = req.query.category;
    }

    // "Date Completed" filtering is done against `submittedAt` -- the real
    // completion instant -- not `occurrenceDate`. For a Primary task the
    // two usually agree (the daily occurrence is completed the same day
    // it's generated), but for a Secondary task `occurrenceDate` is set
    // once, the first time the Farmer ever loads it, and can predate the
    // actual completion by days; `submittedAt` is the only field that is
    // always the true completion moment for both categories. `from`/`to`
    // are Philippine calendar days (YYYY-MM-DD) from the date picker, so
    // they're converted to the matching UTC instant range (PH is UTC+8)
    // rather than compared as strings against a UTC timestamp.
    const PH_OFFSET_MS = 8 * 60 * 60 * 1000;
    const phDayStartUTC = (day) => new Date(Date.parse(`${day}T00:00:00Z`) - PH_OFFSET_MS);

    if (req.query.from || req.query.to) {
      filter.submittedAt = {};
      if (req.query.from && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)) {
        filter.submittedAt.$gte = phDayStartUTC(req.query.from);
      }
      if (req.query.to && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)) {
        // Exclusive end: the start of the PH day right after `to`.
        filter.submittedAt.$lt = new Date(phDayStartUTC(req.query.to).getTime() + 24 * 60 * 60 * 1000);
      }
      if (Object.keys(filter.submittedAt).length === 0) delete filter.submittedAt;
    }

    const occurrences = await TaskOccurrence.find(filter)
      .populate({ path: "task", select: "work description module" })
      .populate({ path: "submittedBy", select: "name" })
      .sort({ submittedAt: -1 })
      .limit(500);

    // This endpoint is always scoped to one Personnel record (`:id`), so
    // every row's Farmer Name is the same -- the Farmer whose record this
    // is -- but the column is still populated per-row rather than relying
    // on the frontend's own copy of the record, in case this is ever read
    // outside the per-Farmer page.
    const farmerName = personnel.user?.name || "";

    const records = occurrences.map((o) => ({
      _id: o._id,
      taskId: o.task?._id || null,
      // Prefer the snapshot taken at the moment of completion (preserves
      // the task exactly as it read then, even if since edited or
      // deleted); fall back to a live join for occurrences recorded
      // before this snapshot existed.
      taskName: o.taskTitle || o.task?.work || "(Task definition no longer available)",
      taskDescription: o.taskDescription || o.task?.description || "",
      category: o.category,
      occurrenceDate: o.occurrenceDate,
      farmerName,
      status: o.status,
      remarks: o.remarks,
      photoProofUrl: o.photoProofUrl,
      submittedAt: o.submittedAt,
      submittedBy: o.submittedBy?.name || "",
    }));

    res.json({
      success: true,
      records,
    });
  } catch (error) {
    console.error("Get Task Occurrence History Error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to fetch task history.",
    });
  }
};

// ── Photo Proof images ─────────────────────────────────────────────────────
// GET /uploads/tasks/:file -- reached only when the file is no longer on
// the server's disk (express.static serves it first while it exists). The
// image is sent from the copy saved on its occurrence, under the same URL
// the record has always used (photoProofUrl). Public like the rest of
// /uploads and the profile pictures, because <img> tags cannot send the
// login token; only the image is returned.
exports.serveTaskProofImage = async (req, res) => {
  try {
    const file = String(req.params.file || "");
    if (!/^taskproof-[\w.-]+$/.test(file)) {
      return res.status(404).json({ success: false, message: "Image not found." });
    }
    const occurrence = await TaskOccurrence.findOne({ photoProofUrl: `/uploads/tasks/${file}` })
      .select("+photoProofImage")
      .lean();
    return sendStoredImage(res, occurrence?.photoProofImage);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ success: false, message: "Unable to load image." });
  }
};

// Once per server start: copies every Photo Proof whose file is still on
// disk but has no database copy yet into its occurrence, so it survives the
// next redeploy. Files already wiped cannot be recovered; their records are
// left as they are (the details view shows that the photo is unavailable).
// No file and no other field is changed.
exports.migrateTaskProofImages = async () => {
  const pending = await TaskOccurrence.find({
    photoProofUrl: /^\/uploads\/tasks\//,
    $or: [{ photoProofImage: { $exists: false } }, { "photoProofImage.size": { $in: [0, null] } }],
  }).select("photoProofUrl occurrenceDate");
  let imported = 0;
  let missing = 0;
  const unrecoverable = [];
  for (const occ of pending) {
    const file = path.join(__dirname, "..", occ.photoProofUrl.replace(/^\/+/, ""));
    let buffer = null;
    try { buffer = fs.readFileSync(file); } catch { buffer = null; }
    const contentType = detectImageType(buffer);
    if (!contentType) { missing += 1; unrecoverable.push(occ); continue; }
    await TaskOccurrence.updateOne(
      { _id: occ._id },
      { $set: { photoProofImage: { data: buffer, contentType, size: buffer.length } } }
    );
    imported += 1;
  }
  if (imported || missing) {
    console.log(`Task photo proofs: ${imported} saved to the database, ${missing} file(s) already missing from disk.`);
  }
  // Same list on every start (they cannot be recovered, and their records
  // are deliberately kept): name them so they can be checked by hand.
  if (unrecoverable.length) {
    console.log(
      "Task photo proofs not recoverable (no file on this server and no database copy; records kept, " +
        "the photo shows as unavailable): " +
        unrecoverable.map((o) => `${o._id} ${o.occurrenceDate || ""} ${o.photoProofUrl}`).join("; ")
    );
  }
  return { imported, missing, unrecoverable: unrecoverable.map((o) => String(o._id)) };
};
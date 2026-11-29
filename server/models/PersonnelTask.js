const mongoose = require("mongoose");

const personnelTaskSchema = new mongoose.Schema(
  {
    personnel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Personnel",
      required: true,
    },

    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    // Primary = recurring daily responsibility (reappears every PH calendar
    // day until deactivated). Secondary = one-off special assignment with a
    // due date (single lifetime completion, same proof+remarks mechanism).
    // Existing records created before this field existed default to
    // "Secondary" so they are never mistaken for an infinitely-recurring
    // Primary task during migration.
    category: {
      type: String,
      enum: ["Primary", "Secondary"],
      default: "Secondary",
    },

    // Whether the Owner still wants this task definition to keep producing
    // daily/occurrence records. Deactivating a task (instead of deleting it)
    // stops new occurrences from being generated while preserving every
    // historical occurrence already recorded.
    active: {
      type: Boolean,
      default: true,
    },

    module: {
      type: String,
      default: "",
      trim: true,
    },

    work: {
      type: String,
      required: true,
      trim: true,
    },

    description: {
      type: String,
      default: "",
      trim: true,
    },

    assignedDate: {
      type: Date,
      default: Date.now,
    },

    // Optional calendar deadline. Never applicable to Primary tasks (they
    // are perpetually recurring, so a due date would be meaningless) --
    // the backend forces this to null whenever a task's effective category
    // is (or becomes) Primary. Optional for Secondary tasks: the Owner may
    // leave it unset. Never auto-completes or deletes a task when it
    // elapses -- completion still always requires the Farmer's own Proof
    // of Completion submission.
    dueDate: {
      type: Date,
      default: null,
    },

    // Legacy field from an earlier redesign round, where it replaced Due
    // Date entirely for Secondary tasks as a plain day-count. No longer
    // written to or read by any current form -- superseded by
    // `estimatedDuration` (a distinct concept: how long the task is
    // expected to take, not a deadline) and the restored `dueDate` above.
    // Kept (not removed) only so historical records keep whatever value
    // they already had.
    durationDays: {
      type: Number,
      default: null,
      min: 1,
    },

    // Legacy: replaced by Task Time below. No longer written or shown;
    // kept only so records saved before the change keep their value.
    estimatedDuration: {
      value: { type: Number, default: null, min: 0.01 },
      unit: { type: String, enum: ["minutes", "hours"], default: "minutes" },
    },

    // Task Time: the exact time of day (Asia/Manila) the task should be
    // performed, like an alarm -- not a duration and not a time range.
    // Stored as 24-hour "HH:mm" (e.g. "06:00", "16:30"); shown as 12-hour
    // AM/PM. The reminder scheduler (utils/taskReminders.js) sends the
    // task's reminder when this time is reached. Replaces Estimated
    // Duration in every form; null only for tasks saved before it existed.
    taskTime: {
      type: String,
      default: null,
      match: /^([01]\d|2[0-3]):[0-5]\d$/,
    },

    // When the Task Time was last set. A reminder is only sent for a
    // scheduled moment at or after this, so creating a task (or moving its
    // time) after today's time has passed starts the reminders tomorrow
    // instead of firing at once.
    taskTimeSetAt: {
      type: Date,
      default: null,
    },

    // Philippine day (YYYY-MM-DD) of the last reminder sent for this task
    // (reminder scheduling information; the notification's sourceId is the
    // actual duplicate guard).
    lastReminderDay: {
      type: String,
      default: null,
    },
    // Modification history: one entry per save that actually changed the
    // task (old and new values side by side). Entries are only ever
    // appended -- never edited or removed -- so previous Task Times, Due
    // Dates, names and assignments stay on record. An AuditLog copy (prev /
    // next) is written with every entry as well.
    changeHistory: {
      type: [
        {
          _id: false,
          changedAt: { type: Date, default: Date.now },
          changedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
          changedByName: { type: String, default: "" },
          changedByRole: { type: String, default: "" },
          changes: [
            {
              _id: false,
              field: { type: String, default: "" },
              label: { type: String, default: "" },
              from: { type: String, default: "" },
              to: { type: String, default: "" },
            },
          ],
          previous: { type: mongoose.Schema.Types.Mixed, default: null },
          updated: { type: mongoose.Schema.Types.Mixed, default: null },
        },
      ],
      default: [],
    },

    completedDate: {
      type: Date,
      default: null,
    },

    status: {
      type: String,
      enum: [
        "Pending",
        "Completed",
        "Archived",
      ],
      default: "Pending",
    },

    remarks: {
      type: String,
      default: "",
      trim: true,
    },
    linkedPersonalTodo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PersonalTodo",
      default: null,
    },
    archived: {
      type: Boolean,
      default: false,
    },

   archivedAt: {
      type: Date,
      default: null,
    },

    archivedBy: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// The task scheduler's per-minute lookup of tasks that have a Task Time.
personnelTaskSchema.index({ archived: 1, active: 1, taskTime: 1 });

module.exports = mongoose.model(
  "PersonnelTask",
  personnelTaskSchema
);
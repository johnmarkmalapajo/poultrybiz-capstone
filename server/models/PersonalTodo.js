const mongoose = require("mongoose");

const personalTodoSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    title: {
      type: String,
      required: true,
      trim: true,
    },

    description: {
      type: String,
      default: "",
    },

    type: {
      type: String,
      default: "Records",
    },

    dueDate: {
      type: Date,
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

    status: {
      type: String,
      enum: ["Pending", "Completed"],
      default: "Pending",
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
personalTodoSchema.index({ archived: 1, status: 1, taskTime: 1 });

module.exports = mongoose.model("PersonalTodo", personalTodoSchema);
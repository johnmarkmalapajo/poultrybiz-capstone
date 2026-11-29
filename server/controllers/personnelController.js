const mongoose = require("mongoose");
const Personnel = require("../models/Personnel");
const { resolveHealthOption } = require("./healthOptionController");
const User = require("../models/User");
const Archive = require("../models/Archive");
const { createAuditLog } = require("./auditController");
const { createArchiveEntry } = require("./archiveController");
const { assertNoDependencies } = require("./dependencyController");
const PersonnelTask = require("../models/PersonnelTask");
const TaskOccurrence = require("../models/TaskOccurrence");
const { phToday } = require("../utils/dateGuard");
const { formatTaskTime } = require("../utils/taskReminders");
const Attendance = require("../models/Attendance");

exports.createPersonnel = async (req, res) => {
  try {
    const existing = await Personnel.findOne({
      user: req.body.user,
    });

    if (existing) {
      return res.status(400).json({
        message: "Personnel record already exists.",
      });
    }

    const record = await Personnel.create(req.body);

    const populated = await Personnel.findById(record._id).populate("user");

    res.status(201).json(populated);
  } catch (err) {
    res.status(400).json({
      message: err.message,
    });
  }
};

exports.getAllPersonnel = async (req, res) => {
  try {
    const existingPersonnelUserIds = await Personnel.distinct("user");
    const usersMissingPersonnel = await User.find({
      _id: { $nin: existingPersonnelUserIds },
      status: { $ne: "Archived" },
    });

    if (usersMissingPersonnel.length > 0) {
      await Personnel.insertMany(
        usersMissingPersonnel.map((u) => ({
          user: u._id,
          position: u.role === "Owner" ? "Owner" : "",
          shiftHours: "",
          status: "Active",
          dateHired: u.createdAt || new Date(),
          assignedWork: "",
          remarks: "",
        }))
      );
    }

    const records = await Personnel.find({
      archived: false,
    })
      .populate("user")
      .sort({ createdAt: -1 });

    res.json(records);
  } catch (err) {
    res.status(500).json({
      message: err.message,
    });
  }
};

exports.getPersonnel = async (req, res) => {
  try {
    const record = await Personnel.findById(req.params.id).populate({
      path: "user",
      select: "name email phone address avatar role status",
    });

    if (!record) {
      return res.status(404).json({
        message: "Personnel record not found.",
      });
    }

    const targetRole = record.user?.role || "";
    const isTargetOwner = targetRole === "Owner";
    const isOwnRecord = String(record.user?._id) === String(req.user.id);
    if (req.user.role !== "Owner" && isTargetOwner && !isOwnRecord) {
      return res.status(403).json({
        message: "You can only view your own record.",
      });
    }

    res.json(record);
  } catch (err) {
    res.status(500).json({
      message: err.message,
    });
  }
};

exports.updatePersonnel = async (req, res) => {
  try {
    const existing = await Personnel.findById(req.params.id).populate("user");

    if (!existing) {
      return res.status(404).json({
        message: "Personnel record not found.",
      });
    }

    const targetRole = existing.user?.role || "";
    const requesterRole = req.user.role;

    if (requesterRole !== "Owner") {
      return res.status(403).json({
        message: "You don't have permission to edit this record.",
      });
    }

    // Only the employment fields of the Edit Personnel form. The linked
    // account (user) -- and with it the account's role and permissions --
    // can never be changed from here.
    const EDITABLE = ["position", "shiftHours", "status", "dateHired", "assignedWork", "remarks"];
    const updates = {};
    for (const key of EDITABLE) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }
    if (targetRole === "Owner") {
      delete updates.position;
    }

    // Position = the employee's job title (one of the saved Personnel
    // Positions), never an account role. A position typed in elsewhere is
    // added to the saved list, in the list's spelling.
    if (updates.position !== undefined) {
      const position = String(updates.position ?? "").trim().replace(/\s+/g, " ");
      if (!position) {
        return res.status(400).json({ message: "Position is required." });
      }
      if (position.toLowerCase() === "owner") {
        return res.status(400).json({ message: "\"Owner\" is reserved for the farm owner and can't be assigned." });
      }
      updates.position = await resolveHealthOption("personnelPosition", position);
    }

    const record = await Personnel.findByIdAndUpdate(
      req.params.id,
      updates,
      {
        returnDocument: "after",
        runValidators: true,
      }
    ).populate("user");

    if (!record) {
      return res.status(404).json({
        message: "Personnel record not found.",
      });
    }
    await createAuditLog({
      user: req.user.name,
      role: req.user.role,
      module: "Personnel",
      action: "Edited",
      description: `Updated personnel status of '${record.user?.name || record.fullName || "Personnel"}' to '${record.status}'.`,
    });

    res.json(record);
  } catch (err) {
    res.status(400).json({
      message: err.message,
    });
  }
};

exports.archivePersonnel = async (req, res) => {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const record = await Personnel.findById(req.params.id).populate("user").session(session);

      if (!record) {
        throw Object.assign(new Error("Personnel record not found."), { status: 404 });
      }

      const targetRole = record.user?.role || "";

      if (targetRole === "Owner") {
        throw Object.assign(new Error("The Owner's record can't be archived."), { status: 403 });
      }

      if (req.user.role !== "Owner") {
        throw Object.assign(new Error("You don't have permission to archive this record."), { status: 403 });
      }

      record.archived = true;
      record.archivedAt = new Date();
      await record.save({ session });

      if (record.user?._id) {
        await User.findByIdAndUpdate(
          record.user._id,
          {
            archived: true,
            archivedAt: new Date(),
            archivedBy: req.user.name,
          },
          { session }
        );

        await Archive.create([{
          module: "Users",
          moduleKey: "users",
          recordId: record.user._id,
          recordName: record.user?.name,
          archivedBy: req.user.name,
          archivedAt: new Date(),
          payload: record.user.toObject(),
        }], { session });
      }

      await createArchiveEntry({
        module: "Personnel & Manpower",
        moduleKey: "pb_personnel",
        recordId: record._id,
        recordName: record.user?.name || record.position || "Personnel",
        archivedBy: req.user.name,
        payload: record.toObject(),
      });

      await createAuditLog({
        user: req.user.name,
        role: req.user.role,
        module: "Personnel",
        action: "Archived",
        description: `Archived personnel record for '${record.user?.name || "Personnel"}' — their login access was revoked.`,
      });
    });

    res.json({
      message: "Personnel archived successfully.",
    });
  } catch (err) {
    res.status(err.status || 500).json({
      message: err.status ? err.message : err.message,
    });
  } finally {
    session.endSession();
  }
};

exports.restorePersonnel = async (req, res) => {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const record = await Personnel.findById(req.params.id).populate("user").session(session);

      if (!record) {
        throw Object.assign(new Error("Personnel record not found."), { status: 404 });
      }

      if (req.user.role !== "Owner") {
        throw Object.assign(new Error("Only the Owner can restore personnel records."), { status: 403 });
      }

      record.archived = false;
      record.archivedAt = null;
      await record.save({ session });

      if (record.user?._id) {
        await User.findByIdAndUpdate(
          record.user._id,
          {
            archived: false,
            archivedAt: null,
            archivedBy: null,
          },
          { session }
        );

        await Archive.findOneAndDelete(
          { moduleKey: "users", recordId: record.user._id },
          { session }
        );
      }

      await Archive.findOneAndDelete(
        { moduleKey: "pb_personnel", recordId: record._id },
        { session }
      );

      await createAuditLog({
        user: req.user.name,
        role: req.user.role,
        module: "Personnel",
        action: "Restored",
        description: `Restored personnel record for '${record.user?.name || "Personnel"}' — their login access was reinstated.`,
      });
    });

    res.json({
      message: "Personnel restored successfully.",
    });
  } catch (err) {
    res.status(err.status || 500).json({
      message: err.message,
    });
  } finally {
    session.endSession();
  }
};

exports.deletePersonnel = async (req, res) => {
  try {
    if (req.user.role !== "Owner") {
      return res.status(403).json({
        message: "Only the Owner can permanently delete a personnel record.",
      });
    }

    const block = await assertNoDependencies("personnel", req.params.id);
    if (block) {
      return res.status(409).json(block);
    }

    const record = await Personnel.findByIdAndDelete(req.params.id);

    if (!record) {
      return res.status(404).json({
        message: "Personnel record not found.",
      });
    }

    await Archive.findOneAndDelete({
      moduleKey: "pb_personnel",
      recordId: record._id,
    });

    res.json({
      message: "Personnel deleted successfully.",
    });
  } catch (err) {
    res.status(500).json({
      message: err.message,
    });
  }
};

exports.getAllAssignedTasks = async (req, res) => {
  try {
    const tasks = await PersonnelTask.find()
      .populate({
        path: "personnel",
        populate: {
          path: "user",
          select: "name role",
        },
      })
      .sort({ createdAt: -1 });

    // The Owner sees every task; a Farmer only the tasks assigned to their
    // own Personnel record -- never another Farmer's.
    const visibleTasks =
      req.user.role === "Owner"
        ? tasks
        : tasks.filter((task) => String(task.personnel?.user?._id) === String(req.user.id));

    // Completion of an assigned task is recorded on its occurrence (Proof of
    // Completion), not on the task: a Primary task is done for the day when
    // today's occurrence is Completed; a one-off Secondary task when its
    // single occurrence is (same rule as getPersonnelTasks). Read-only
    // lookup -- no occurrence is created here. Used by the To Do status.
    const today = phToday();
    const occurrences = visibleTasks.length
      ? await TaskOccurrence.find({ task: { $in: visibleTasks.map((t) => t._id) } })
          .select("task occurrenceDate status")
          .sort({ occurrenceDate: 1 })
          .lean()
      : [];
    const occurrenceStatusFor = (task) => {
      const own = occurrences.filter((o) => String(o.task) === String(task._id));
      const occ = task.category === "Primary"
        ? own.find((o) => o.occurrenceDate === today)
        : own[0];
      return occ?.status || null;
    };

    const result = visibleTasks.map((task) => ({
      _id: task._id,

      personnelId: task.personnel?._id,
      farmerId: task.personnel?.user?._id,
      farmerName: task.personnel?.user?.name || "Unknown",
      assignedBy: task.assignedBy,

      title: task.work,
      description: task.description,
      type: task.module || "Records",

      // The Owner To Do page splits rows into Primary/Secondary tabs and
      // shows the Activate/Deactivate toggle from these two fields; without
      // them every task looked like an Active Secondary task there, and a
      // deactivated task could never be reactivated from that page.
      category: task.category || "Secondary",
      active: task.active !== false,
      taskTime: task.taskTime || null,
      taskTimeLabel: formatTaskTime(task.taskTime) || null,
      changeHistory: task.changeHistory || [],
      dateCreated: task.createdAt,

      assignedDate: task.assignedDate,
      dueDate: task.dueDate,
      status: task.status,
      occurrenceStatus: occurrenceStatusFor(task),
      remarks: task.remarks,
      createdAt: task.createdAt,

      archived: task.archived,
      archivedAt: task.archivedAt,
      archivedBy: task.archivedBy,

      linkedPersonalTodo: task.linkedPersonalTodo,
    }));

    res.json(result);
  } catch (err) {
    res.status(500).json({
      message: err.message,
    });
  }
};

exports.getPersonnelAttendance = async (req, res) => {
  try {
    const attendance = await Attendance.find({
      personnel: req.params.id,
    }).sort({ date: -1 });

    res.json({
      records: attendance,
    });
  } catch (err) {
    res.status(500).json({
      message: err.message,
    });
  }
};
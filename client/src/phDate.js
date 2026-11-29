// Philippine calendar date helpers.
// "Today" must always be the date in Asia/Manila, no matter what timezone the
// user's phone or laptop is set to, and without going through UTC (which
// shifts the date by a day during part of every Philippine day).

const PH_DATE_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Manila",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

// Returns today's Philippine date as "YYYY-MM-DD" (the value format that
// <input type="date"> expects).
export const phToday = () => PH_DATE_FORMAT.format(new Date());

// Whole calendar days from one "YYYY-MM-DD" date to another. Both are plain
// calendar dates, so the browser's timezone and daylight-saving rules cannot
// shift the result. Returns null when either date is missing or invalid.
export const phDaysBetween = (startDay, endDay) => {
  const s = String(startDay || "").slice(0, 10);
  const e = String(endDay || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(e)) return null;
  const diff = Math.round((Date.parse(`${e}T00:00:00Z`) - Date.parse(`${s}T00:00:00Z`)) / 86400000);
  return Number.isNaN(diff) ? null : Math.max(0, diff);
};
// ── Task Time ─────────────────────────────────────────────────────────────
// A task's Task Time is the exact time of day (Asia/Manila) it should be
// done -- like an alarm, not a duration. Saved as 24-hour "HH:mm"; always
// shown as 12-hour with AM/PM.
export const TASK_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// "06:00" -> "6:00 AM", "16:30" -> "4:30 PM"; "" when there is no time.
export const formatTaskTime = (hm) => {
  if (!hm || !TASK_TIME_RE.test(hm)) return "";
  const [h, m] = hm.split(":").map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

// "HH:mm" <-> the picker's { hour: "1".."12", minute: "00".."59", period }.
export const taskTimeParts = (hm) => {
  if (!hm || !TASK_TIME_RE.test(hm)) return { hour: "", minute: "", period: "AM" };
  const [h, m] = hm.split(":").map(Number);
  return { hour: String(h % 12 === 0 ? 12 : h % 12), minute: String(m).padStart(2, "0"), period: h < 12 ? "AM" : "PM" };
};
export const taskTimeFromParts = ({ hour, minute, period }) => {
  const h12 = Number(hour);
  if (!hour || minute === "" || minute == null || !(h12 >= 1 && h12 <= 12)) return "";
  const h24 = (h12 % 12) + (period === "PM" ? 12 : 0);
  return `${String(h24).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
};

// A Due Date as its calendar day ("YYYY-MM-DD"), as saved from the picker.
export const dueDayOf = (value) => {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
};

// For a table cell / details: "6:00 AM", or "—" for an older task saved
// before Task Time existed.
export const taskTimeCell = (hm) => formatTaskTime(hm) || "—";
import { useLanguage } from "../i18n/LanguageContext";
import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { FiCheck, FiChevronLeft, FiChevronRight, FiFilter } from "react-icons/fi";
import {
  PieChart, Pie, Cell, Tooltip,
  LineChart, Line, XAxis, YAxis, CartesianGrid, ResponsiveContainer
} from "recharts";
import PageLayout from "../components/PageLayout";
import Card, { Icons } from "../components/Card";
import { useUser } from "../hooks/useUser";
import { getDashboardSummary } from "../api/dashboard";
import { listHealthRecords } from "../api/healthRecord";
import { listEggRecords } from "../api/eggRecord";
import { listFlocks } from "../api/flockProfile";
import {
  refresh as refreshNotifs, getCached as getCachedNotifs,
  subscribe as subscribeNotifs, getLastError as getNotifsError,
} from "../notifStore";
import {
  refreshPersonalTodos, getCachedPersonalTodos, updatePersonalTodoById,
  getCurrentUser as getTodoUser, subscribe as subscribeTodos,
  refreshMyTasksToday, getCachedPrimaryTasks, getCachedSecondaryTasks,
} from "../todoStore";
import ProofOfCompletionModal from "../components/ProofOfCompletionModal";
import { formatTaskTime } from "../phDate";
import "./EggRecord.css";
import "./Dashboard.css";
import "./ToDo.css";
import { sortBatchIds } from "../hooks/useTableSort";

const EGG_COLORS = ["#f5d76e","#f5a623","#f0a070","#d4a0e0","#a0c4f0","#70b8d4","#a0d4b0"];
const EGG_LABELS = ["Large","Extra Large","Medium","Jumbo","Small","Peewee","Crack"];
const EGG_KEYS   = ["large","extraLarge","medium","jumbo","small","peewee","crack"];

const EMPTY = {
  flock:      { currentFlockSize: 0, productiveRate: 0, mortalityRate: 0, mortalityToday: 0 },
  eggs:       { totalEggsToday: 0, sizeDistribution: {}, dailyTrend: [] },
  financials: { salesRevenue: 0, totalExpenses: 0, netProfitLoss: 0 },
  feed:       { feedStockKg: 0, feedConsumedToday: 0, feedLowStock: false, feedCriticalStock: false },
  health:     { sickChickens: 0, underTreatment: 0, vaccinationDue: 0 },
  equipment:  { operationalEquipment: 0, maintenanceDueEquipment: 0 },
};

// Production (Culling) and Mortality alerts computed on the server
// (dashboard summary -> alerts). They stay on the Dashboard while their
// condition is active, whether or not the notification was read.
const FLOCK_ALERT_TITLES = new Set(["Culling Alert", "Culling Recommended", "Mortality Alert"]);

function formatAlertDateTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-PH", {
    timeZone: "Asia/Manila", year: "numeric", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  });
}

function shapeData(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return EMPTY;
  return {
    ...EMPTY,
    ...d,
    alerts:     Array.isArray(d.alerts) ? d.alerts : [],
    kpis:       d.kpis && typeof d.kpis === "object" ? d.kpis : {},
    flock:      { ...EMPTY.flock,      ...(d.flock      || {}) },
    eggs:       { ...EMPTY.eggs,       ...(d.eggs       || {}) },
    financials: { ...EMPTY.financials, ...(d.financials || {}) },
    feed:       { ...EMPTY.feed,       ...(d.feed       || {}) },
    health:     { ...EMPTY.health,     ...(d.health     || {}) },
    equipment:  { ...EMPTY.equipment,  ...(d.equipment  || {}) },
  };
}

function SkeletonCard() {
  return (
    <div className="dash-card skel-card">
      <div className="skel skel-icon" />
      <div className="dash-card-info">
        <div className="skel skel-value" />
        <div className="skel skel-label" />
      </div>
    </div>
  );
}

function SkeletonPie() {
  return (
    <div className="pie-wrap">
      <div className="skel skel-circle" />
      <div className="pie-legend">
        {[...Array(4)].map((_, i) => (
          <div className="legend-row" key={i}>
            <div className="skel skel-dot" />
            <div className="skel skel-line" style={{ width: "70%" }} />
          </div>
        ))}
      </div>
    </div>
  );
}

function SkeletonLine() {
  return <div className="skel skel-chart" />;
}

function SkeletonRows({ count = 3 }) {
  return (
    <div className="skel-rows">
      {[...Array(count)].map((_, i) => (
        <div className="skel skel-line" key={i} style={{ width: `${85 - i * 10}%` }} />
      ))}
    </div>
  );
}

const CHART_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const CHART_SIZE_KEYS = ["peewee", "small", "medium", "large", "extraLarge", "jumbo"];
const CHART_FILTER_DEFAULTS = { period: "all", year: "All", month: "All", week: "", dateFrom: "", dateTo: "", batchId: "All" };

const chartToday = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

const chartIsoWeek = (dateStr) => {
  const d = new Date(dateStr);
  if (isNaN(d)) return "";
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayNum = (target.getDay() + 6) % 7;
  target.setDate(target.getDate() - dayNum + 3);
  const firstThursday = new Date(target.getFullYear(), 0, 4);
  const weekNum = 1 + Math.round(((target - firstThursday) / 86400000 - 3 + ((firstThursday.getDay() + 6) % 7)) / 7);
  return `${target.getFullYear()}-W${String(weekNum).padStart(2, "0")}`;
};

const chartMatchesPeriod = (date, f) => {
  const d = new Date(date);
  const recYear = isNaN(d) ? null : String(d.getFullYear());
  const recMonth = isNaN(d) ? null : CHART_MONTHS[d.getMonth()];
  if (f.period === "all") return true;
  if (f.period === "today") return date === chartToday();
  if (f.period === "week") return !!f.week && chartIsoWeek(date) === f.week;
  if (f.period === "month") return f.year !== "All" && f.month !== "All" && recYear === f.year && recMonth === f.month;
  if (f.period === "year") return f.year !== "All" && recYear === f.year;
  if (f.period === "custom") return (!f.dateFrom || date >= f.dateFrom) && (!f.dateTo || date <= f.dateTo);
  return true;
};

const chartMatchesFilters = (record, f) =>
  (f.batchId === "All" || record.batchId === f.batchId) && chartMatchesPeriod(record.date, f);

const chartPeriodLabel = (f, tr = (x) => x) => {
  let period = tr("All Records");
  if (f.period === "today") period = tr("Today");
  else if (f.period === "week" && f.week) period = f.week;
  else if (f.period === "month" && f.month !== "All" && f.year !== "All") period = `${tr(f.month)} ${f.year}`;
  else if (f.period === "year" && f.year !== "All") period = f.year;
  else if (f.period === "custom" && (f.dateFrom || f.dateTo)) period = `${f.dateFrom || "—"} – ${f.dateTo || "—"}`;
  return `${period} · ${f.batchId === "All" ? tr("All Batches") : `${tr("Batch")} ${f.batchId}`}`;
};

function ChartFilter({ filters, onApply, dates, batches }) {
  const { t: tr } = useLanguage();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(filters);
  const [error, setError] = useState("");
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onClick = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  const uniq = (vals) => [...new Set(vals.filter(Boolean))];
  const yearOptions = uniq(
    dates.map((date) => { const d = new Date(date); return isNaN(d) ? null : String(d.getFullYear()); })
  ).sort((a, b) => b - a);
  const monthOptions = uniq(
    dates
      .filter((date) => draft.year === "All" || String(new Date(date).getFullYear()) === draft.year)
      .map((date) => { const d = new Date(date); return isNaN(d) ? null : CHART_MONTHS[d.getMonth()]; })
  ).sort((a, b) => CHART_MONTHS.indexOf(a) - CHART_MONTHS.indexOf(b));

  const handleChange = (key, value) => setDraft((f) => ({ ...f, [key]: value }));
  const openPanel = () => { setDraft(filters); setError(""); setOpen((s) => !s); };
  const clearFilters = () => { setDraft(CHART_FILTER_DEFAULTS); setError(""); onApply(CHART_FILTER_DEFAULTS); };
  const applyFilters = () => {
    if (draft.period === "custom") {
      const today = chartToday();
      if (draft.dateFrom && draft.dateFrom > today) { setError(tr("Start date cannot be a future date.")); return; }
      if (draft.dateTo && draft.dateTo > today) { setError(tr("End date cannot be a future date.")); return; }
      if (draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo) { setError(tr("Start date cannot be later than end date.")); return; }
    }
    setError("");
    onApply(draft);
    setOpen(false);
  };

  const activeFilterCount =
    (filters.period !== "all" ? 1 : 0) +
    (filters.batchId !== "All" ? 1 : 0);

  return (
    <div className="egg-filter-wrap chart-filter-wrap" ref={wrapRef}>
      <button type="button" className="egg-toolbar-btn" onClick={openPanel}>
        <FiFilter /> {tr("Filter")}
        {activeFilterCount > 0 && <span className="egg-filter-count">{activeFilterCount}</span>}
      </button>

      {open && (
        <div className="egg-filter-dropdown">
          <div className="egg-filter-dropdown-header">
            <span>{tr("Filter Records")}</span>
          </div>

          <div className="egg-filter-section-label">{tr("Date Filter")}</div>
          <div className="egg-filter-row">
            <div className="egg-filter-group">
              <label className="egg-filter-label">{tr("Date Period")}</label>
              <select
                className="egg-filter-select"
                value={draft.period}
                onChange={(e) => handleChange("period", e.target.value)}
              >
                <option value="all">{tr("All Records")}</option>
                <option value="today">{tr("Today")}</option>
                <option value="week">{tr("Week")}</option>
                <option value="month">{tr("Month")}</option>
                <option value="year">{tr("Year")}</option>
                <option value="custom">{tr("Custom Range")}</option>
              </select>
            </div>

            {draft.period === "week" && (
              <div className="egg-filter-group">
                <label className="egg-filter-label">{tr("Week")}</label>
                <input
                  type="week"
                  className="egg-filter-select"
                  value={draft.week}
                  onChange={(e) => handleChange("week", e.target.value)}
                />
              </div>
            )}

            {draft.period === "month" && (
              <div className="egg-filter-group">
                <label className="egg-filter-label">{tr("Month")}</label>
                <select
                  className="egg-filter-select"
                  value={draft.month}
                  onChange={(e) => handleChange("month", e.target.value)}
                >
                  <option value="All">{tr("Select Month")}</option>
                  {monthOptions.map((opt) => (
                    <option key={opt} value={opt}>{tr(opt)}</option>
                  ))}
                </select>
              </div>
            )}

            {(draft.period === "month" || draft.period === "year") && (
              <div className="egg-filter-group">
                <label className="egg-filter-label">{tr("Year")}</label>
                <select
                  className="egg-filter-select"
                  value={draft.year}
                  onChange={(e) => handleChange("year", e.target.value)}
                >
                  <option value="All">{tr("Select Year")}</option>
                  {yearOptions.map((opt) => (
                    <option key={opt} value={opt}>{tr(opt)}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {draft.period === "custom" && (
            <div className="egg-filter-group">
              <label className="egg-filter-label">{tr("Start Date / End Date")}</label>
              <div className="egg-filter-date-range">
                <input type="date" className="egg-filter-select" value={draft.dateFrom}
                  max={draft.dateTo || chartToday()}
                  onChange={(e) => handleChange("dateFrom", e.target.value)} aria-label={tr("From date")} />
                <span>{tr("to")}</span>
                <input type="date" className="egg-filter-select" value={draft.dateTo}
                  min={draft.dateFrom || undefined} max={chartToday()}
                  onChange={(e) => handleChange("dateTo", e.target.value)} aria-label={tr("To date")} />
              </div>
            </div>
          )}

          <div className="egg-filter-section-label">{tr("Filters")}</div>
          <div className="egg-filter-row">
            <div className="egg-filter-group">
              <label className="egg-filter-label">{tr("Batch ID")}</label>
              <select
                className="egg-filter-select"
                value={draft.batchId}
                onChange={(e) => handleChange("batchId", e.target.value)}
              >
                <option value="All">{tr("All Batches")}</option>
                {batches.map((opt) => (
                  <option key={opt} value={opt}>{tr(opt)}</option>
                ))}
              </select>
            </div>
          </div>

          {error && <p className="chart-filter-error">{error}</p>}

          <div className="egg-filter-actions">
            <button type="button" className="egg-filter-clear" onClick={clearFilters}>{tr("Clear All")}</button>
            <button type="button" className="egg-filter-apply" onClick={applyFilters}>{tr("Apply")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

const CAL_WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];
// Linggo, Lunes, Martes, Miyerkules, Huwebes, Biyernes, Sabado
const CAL_WEEKDAYS_TL = ["L", "L", "M", "M", "H", "B", "S"];

const calDayKey = (value) => {
  if (!value) return "";
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
};

const calLocalKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function buildScheduleIndex(records) {
  const index = {};
  records.forEach((r) => {
    if (r.archived) return;
    const isDiagnosis = r.recordType === "Diagnosis";
    const own = Array.isArray(r.schedules) ? r.schedules : [];
    const source = own.length ? own : !isDiagnosis && r.nextSchedule ? [r.nextSchedule] : [];
    [...new Set(source.map(calDayKey).filter(Boolean))].forEach((day) => {
      (index[day] = index[day] || []).push({
        key: `${r._id}-${day}`,
        id: r._id,
        kind: isDiagnosis ? "diagnosis" : "treatment",
        title: isDiagnosis
          ? `Diagnosis ${r.diagnosisCode || ""}`.trim()
          : `${r.recordType}${r.vaccineOrDrug ? `: ${r.vaccineOrDrug}` : ""}`,
        detail: isDiagnosis
          ? [r.batchId && `Batch ${r.batchId}`, r.vetDiagnosis || r.presumptiveDiagnosis].filter(Boolean).join(" · ")
          : [r.batchId && `Batch ${r.batchId}`, r.medicationCode].filter(Boolean).join(" · "),
      });
    });
  });
  return index;
}

function FarmScheduleCalendar() {
  const { t: tr, language } = useLanguage();
  const calLocale = language === "Filipino" ? "fil-PH" : "en-US";
  const navigate = useNavigate();
  const todayKey = calLocalKey(new Date());
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selected, setSelected] = useState(todayKey);
  const [index, setIndex] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const load = () =>
      listHealthRecords()
        .then((json) => {
          if (!active) return;
          const list = Array.isArray(json) ? json : json?.records || json?.data || [];
          setIndex(buildScheduleIndex(list));
          setError("");
        })
        .catch((err) => {
          if (active) setError(tr(err?.message || "Couldn't load farm schedules."));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    load();
    window.addEventListener("pb_data_changed", load);
    return () => {
      active = false;
      window.removeEventListener("pb_data_changed", load);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const leading = new Date(year, monthIndex, 1).getDay();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const cells = [
    ...Array(leading).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => calLocalKey(new Date(year, monthIndex, i + 1))),
  ];

  const changeMonth = (step) => setMonth(new Date(year, monthIndex + step, 1));
  const selectedItems = index[selected] || [];
  const selectedLabel = new Date(`${selected}T00:00:00`).toLocaleDateString(calLocale, {
    month: "short", day: "numeric", year: "numeric",
  });

  const openRecord = (item) =>
    navigate(`/records/health?tab=${item.kind === "diagnosis" ? "diagnosis" : "vaccination"}&view=${item.id}`);

  return (
    <div className="cal-card">
      <div className="cal-head">
        <h3 className="cal-title">{tr("Calendar")}</h3>
        <div className="cal-nav">
          <button type="button" onClick={() => changeMonth(-1)} aria-label={tr("Previous month")}><FiChevronLeft /></button>
          <span>{month.toLocaleDateString(calLocale, { month: "short", year: "numeric" })}</span>
          <button type="button" onClick={() => changeMonth(1)} aria-label={tr("Next month")}><FiChevronRight /></button>
        </div>
      </div>

      {error && <p className="card-empty">{error}</p>}

      <div className="cal-grid">
        {(language === "Filipino" ? CAL_WEEKDAYS_TL : CAL_WEEKDAYS).map((d, i) => <span className="cal-weekday" key={`${d}-${i}`}>{d}</span>)}
        {cells.map((day, i) => {
          if (!day) return <span key={`blank-${i}`} />;
          const items = index[day] || [];
          const kinds = [...new Set(items.map((item) => item.kind))];
          return (
            <button
              type="button"
              key={day}
              className={`cal-day${day === todayKey ? " today" : ""}${day === selected ? " selected" : ""}`}
              onClick={() => setSelected(day)}
              aria-label={`${day}${items.length ? `, ${items.length} schedule${items.length > 1 ? "s" : ""}` : ""}`}
            >
              <span className="cal-num">{Number(day.slice(8))}</span>
              {kinds.length > 0 && (
                <span className="cal-dots">
                  {kinds.map((kind) => <i key={kind} className={`cal-dot ${kind}`} />)}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="cal-legend">
        <span><i className="cal-dot diagnosis" /> {tr("Diagnosis")}</span>
        <span><i className="cal-dot treatment" /> {tr("Medication/Vaccination")}</span>
      </div>

      <div className="cal-day-list">
        <p className="cal-day-label">{selectedLabel}</p>
        {loading ? (
          <SkeletonRows count={2} />
        ) : selectedItems.length === 0 ? (
          <p className="card-empty">{tr("No schedules on this date.")}</p>
        ) : selectedItems.map((item) => (
          <button type="button" className={`cal-item ${item.kind}`} key={item.key} onClick={() => openRecord(item)}>
            <span className="cal-item-text">
              <strong>{item.title}</strong>
              {item.detail && <small>{item.detail}</small>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Dashboard() {
  const [data, setData]       = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [initialLoad, setInitialLoad] = useState(true);  const [error, setError]     = useState("");

  const [tasks, setTasks]     = useState([]);
  const [tasksLoading, setTasksLoading] = useState(true);

  const [alerts, setAlerts]   = useState([]);
  const [alertsLoading, setAlertsLoading] = useState(true);

  const { user, role, canSeeFinancials } = useUser();
  const isFarmer = role === "Farmer";
  const navigate = useNavigate();
  const TODO_LIMIT = 3;
  const { t: tr } = useLanguage();
  const ALERT_LIMIT = 4;
  const isNewUser = localStorage.getItem("isNewUser") === "true";
  const todoUser = getTodoUser({ id: "me", userId: "me", name: "You" });

  const ALL_CARDS = [
    { title: "Current Flock Size",              kpi: "currentFlockSize", value: data.flock?.currentFlockSize ?? 0, icon: Icons.flock,      iconBg: "#fff3e0", ownerOnly: false },
    { title: "Sales Revenue",                   kpi: "salesRevenue", value: data.financials?.salesRevenue ?? 0, icon: Icons.revenue,   iconBg: "#fff8e1", ownerOnly: true },
    { title: "Total Eggs Today",                kpi: "totalEggsToday", value: data.eggs?.totalEggsToday ?? 0,     icon: Icons.eggs,      iconBg: "#fffde7", ownerOnly: false },
    { title: "Total Expenses",                  kpi: "totalExpenses", value: data.financials?.totalExpenses ?? 0, icon: Icons.expenses, iconBg: "#fdecea", ownerOnly: true },
    { title: "Entire Flock Productive Rate",    kpi: "productiveRate", value: data.flock?.productiveRate ?? 0,    icon: Icons.productive, iconBg: "#f3e5f5", ownerOnly: false },
    { title: "Net Profit / Loss",               kpi: "netProfitLoss", value: data.financials?.netProfitLoss ?? 0, icon: Icons.profit,   iconBg: "#ede7f6", ownerOnly: true },
    { title: "Mortality Rate (%)",              kpi: "mortalityRate", value: data.flock?.mortalityRate ?? 0,     icon: Icons.mortality,  iconBg: "#e8f5e9", ownerOnly: false },
    { title: "Feed Stock (kg)",                 kpi: "feedStockKg", value: data.feed?.feedStockKg ?? 0,        icon: Icons.feed,       iconBg: "#fff8e1", ownerOnly: false },
  ];
  const visibleCards = ALL_CARDS.filter((card) => !card.ownerOnly || canSeeFinancials);

  const validComparison = (c) => {
    if (!c || c.available !== true) return undefined;
    const numbers = [c.today, c.yesterday, c.diff];
    if (!numbers.every((n) => typeof n === "number" && Number.isFinite(n))) return undefined;
    if (c.pct != null && !Number.isFinite(c.pct)) return { ...c, pct: null };
    return c;
  };

  const fetchDashboard = async () => {
    setLoading(true);
    setError("");
    try {
      const json = await getDashboardSummary();
      const payload = json?.data ?? json;
      if (!payload?.kpis || !Object.keys(payload.kpis).length) {
        console.warn("PoultryBiz Dashboard: the /api/v1/dashboard response has no \"kpis\" comparison data. The backend serving this page is older than the KPI update — redeploy or restart it.");
      }
      setData(shapeData(payload));
    } catch (err) {
      setData(EMPTY);
      setError(tr(err?.message || "Couldn't load dashboard data."));
    } finally {
      setLoading(false);
      setInitialLoad(false);
    }
  };

  const fetchAlerts = async () => {
    setAlertsLoading(true);
    await refreshNotifs(role);
    setAlertsLoading(false);
  };
  useEffect(() => {
    const update = () => {
      const seen = new Set();
      const list = getCachedNotifs(role)
        // Culling / Mortality alerts are listed from the server's active
        // alert list instead (read status never hides or resolves them).
        .filter((n) => !n.read && n.type === "alert" && !FLOCK_ALERT_TITLES.has(n.title))
        .sort((a, b) => new Date(b.dateTime || 0) - new Date(a.dateTime || 0))
        .filter((n) => {
          const key = `${n.title}|${n.description || ""}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .map((n) => ({ id: n.id, type: "danger", message: n.title }));
      setAlerts(list);
      if (getNotifsError()) setAlertsLoading(false);
    };
    fetchAlerts().then(update);
    return subscribeNotifs(update);
  }, [role]);

  // Builds the Dashboard To Do widget's row list. For a Farmer this merges
  // their own Primary + Secondary tasks (completion status comes from each
  // task's own occurrence, not from the task definition) with their
  // personal todos; the Owner Dashboard's To Do visibility is unchanged --
  // it only ever showed the Owner's own personal todos, same as before.
  //
  // Only tasks that are not yet Completed are included here -- this is the
  // same persisted `status` field the actual To Do module's Pending /
  // Completed / Overdue tabs read (see AdminTodo/FarmerTodo), so a task
  // completed from either the Dashboard or the To Do module disappears from
  // this widget everywhere, on the very next cache refresh, with no
  // separate Dashboard-only record or query. An Overdue task (raw status
  // "Overdue", or a Pending personal task whose due date already passed)
  // still counts as not-completed and stays visible here.
  const buildDashboardTasks = () => {
    const personal = getCachedPersonalTodos()
      .filter((t) => !t.archived && t.status !== "Completed")
      .map((t) => ({ _id: t._id, title: t.title, dueDate: t.dueDate, taskTime: t.taskTime, status: t.status, kind: "personal", raw: t }));

    if (!isFarmer) return personal;

    const primary = getCachedPrimaryTasks()
      .filter((t) => (t.occurrence?.status || "Pending") !== "Completed")
      .map((t) => ({
        _id: t._id, title: t.title, dueDate: null, taskTime: t.taskTime,
        status: t.occurrence?.status || "Pending", kind: "primary", task: t, occurrence: t.occurrence,
      }));
    const secondary = getCachedSecondaryTasks()
      .filter((t) => (t.occurrence?.status || "Pending") !== "Completed")
      .map((t) => ({
        _id: t._id, title: t.title, dueDate: t.dueDate, taskTime: t.taskTime,
        status: t.occurrence?.status || "Pending", kind: "secondary", task: t, occurrence: t.occurrence,
      }));

    // Primary/Secondary first so a Farmer's assigned work is front and
    // center, personal todos after.
    return [...primary, ...secondary, ...personal];
  };

  const fetchTasks = async () => {
    setTasksLoading(true);
    await Promise.all([
      refreshPersonalTodos(todoUser.userId),
      isFarmer ? refreshMyTasksToday() : Promise.resolve(),
    ]);
    setTasksLoading(false);
  };
  useEffect(() => {
    const update = () => {
      setTasks(buildDashboardTasks());
    };
    fetchTasks().then(update);
    return subscribeTodos(update);
  }, [todoUser.userId, isFarmer]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fetchDashboard();
    const refresh = () => fetchDashboard();
    window.addEventListener("pb_data_changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("pb_data_changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [confirmComplete, setConfirmComplete] = useState(null);
  const [proofTarget, setProofTarget] = useState(null); // { task, occurrence }
  const [taskError, setTaskError] = useState("");

  // Nothing here is applied until the request actually succeeds -- the row
  // only disappears once `updatePersonalTodoById` has updated the real
  // record and refreshed the shared cache (which also re-renders the To Do
  // module, if it's mounted). On failure the task's status was never
  // touched, so there's nothing to roll back -- we just surface the error.
  const doToggle = async (t) => {
    setTaskError("");
    try {
      await updatePersonalTodoById(t._id, { status: t.status === "Completed" ? "Pending" : "Completed" }, todoUser.userId);
    } catch (err) {
      setTaskError(tr(err?.message || "Couldn't update this task. Please try again."));
    }
  };

  // Clicking Done opens the exact same required Proof of Completion modal
  // used on the To Do page -- there is no separate completion workflow for
  // Dashboard tasks. Personal todos (unrelated, pre-existing functionality)
  // keep their own simple confirm-and-toggle flow.
  const toggleTask = (t) => {
    if (t.kind === "primary" || t.kind === "secondary") {
      if (t.status !== "Completed") setProofTarget({ task: t.task, occurrence: t.occurrence });
      return;
    }
    if (t.status !== "Completed") {
      setConfirmComplete(t);
    } else {
      doToggle(t);
    }
  };

  const [pieFilters, setPieFilters] = useState(() => {
    const now = new Date();
    return { ...CHART_FILTER_DEFAULTS, period: "month", year: String(now.getFullYear()), month: CHART_MONTHS[now.getMonth()] };
  });
  const [trendFilters, setTrendFilters] = useState(() => ({
    ...CHART_FILTER_DEFAULTS, period: "week", week: chartIsoWeek(chartToday()),
  }));

  const [eggRecords, setEggRecords] = useState([]);
  const [eggLoading, setEggLoading] = useState(true);
  const [eggError, setEggError] = useState("");

  useEffect(() => {
    let active = true;
    const load = () =>
      listEggRecords()
        .then((json) => {
          if (!active) return;
          const list = json?.records || (Array.isArray(json) ? json : []);
          setEggRecords(
            list
              .filter((r) => !r.isArchived && r.collectionDate)
              .map((r) => ({ ...r, date: String(r.collectionDate).slice(0, 10) }))
          );
          setEggError("");
        })
        .catch((err) => {
          if (active) setEggError(tr(err?.message || "Couldn't load egg records."));
        })
        .finally(() => {
          if (active) setEggLoading(false);
        });
    load();
    window.addEventListener("pb_data_changed", load);
    return () => {
      active = false;
      window.removeEventListener("pb_data_changed", load);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [batchOptions, setBatchOptions] = useState([]);

  useEffect(() => {
    let active = true;
    listFlocks()
      .then((json) => {
        if (!active) return;
        const list = Array.isArray(json) ? json : json?.records || json?.flocks || json?.data || [];
        setBatchOptions(sortBatchIds(list.filter((f) => !f.isArchived).map((f) => f.batchId), list));
      })
      .catch(() => {
        if (active) setBatchOptions([]);
      });
    return () => {
      active = false;
    };
  }, []);

  const eggDates = eggRecords.map((r) => r.date);

  const dailyTrend = Object.values(
    eggRecords
      .filter((r) => chartMatchesFilters(r, trendFilters))
      .reduce((acc, r) => {
        const row = acc[r.date] || (acc[r.date] = { date: r.date, count: 0 });
        row.count += Number(r.totalEggs) || 0;
        return acc;
      }, {})
  ).sort((a, b) => a.date.localeCompare(b.date));

  const rangeSizes = {}; let rangeTotal = 0;
  eggRecords
    .filter((r) => chartMatchesFilters(r, pieFilters))
    .forEach((r) => {
      CHART_SIZE_KEYS.forEach((k) => {
        const v = Number(r[k]) || 0;
        rangeSizes[k] = (rangeSizes[k] || 0) + v;
        rangeTotal += v;
      });
    });
  const pieData = EGG_LABELS.map((name, i) => ({
    name: tr(name),
    value: rangeTotal > 0 ? +(((rangeSizes[EGG_KEYS[i]] || 0) / rangeTotal) * 100).toFixed(1) : 0,
  }));

  const hasPieData = pieData.some((d) => d.value > 0);
  const flockAlerts = Array.isArray(data.alerts) ? data.alerts : [];

  return (
    // Role badge beside the title: the signed-in account's own role, read
    // from the user record that AuthGate re-verifies with the server on
    // every load (so it is never stale after logout / login). The system has
    // exactly two roles, Owner and Farmer -- shown as they are.
    <PageLayout
      breadcrumbItems={[{ label: "DASHBOARD" }]}
      titleBadge={role ? tr(role) : null}
      className="dash-page"
    >
      <div className="dash-header">
        <div>
          <h2 className="title">
            {isNewUser ? tr("Welcome,") : tr("Welcome back,")} {user?.name || tr("User")}!
          </h2>
          <p className="subtitle">
            {isNewUser
              ? tr("Let's get your farm set up!")
              : tr("Here's what's happening in your farm today")}
          </p>
        </div>

        {/* Loading indicator for the automatic data loads (first load, window
            focus, pb_data_changed). It sits in the greeting row so it takes no
            row of its own and never shifts the page when it appears. */}
        {loading && (
          <span style={{
            fontSize: "12px", fontWeight: "600", color: "var(--text-second, #6b6457)",
            background: "var(--gold-light, #fdf3e3)",
            padding: "4px 14px", borderRadius: "20px",
          }}>
            {tr("Loading dashboard...")}
          </span>
        )}
      </div>

      {}
      {error && (
        <div style={{
          background: "var(--red-bg, #fdf0f0)", borderRadius: "8px", padding: "10px 16px",
          color: "var(--red, #d94f4f)", fontSize: "12px",
        }}>
          {error}
        </div>
      )}

      {}
      <div className={`cards ${!canSeeFinancials ? "cards-row" : ""}`}>
        {initialLoad
          ? visibleCards.map((card) => <SkeletonCard key={card.title} />)
          : visibleCards.map((card) => (
              <Card
                key={card.title}
                title={tr(card.title)}
                value={card.value}
                icon={card.icon}
                iconBg={card.iconBg}
                status={data.kpis?.[card.kpi]?.status}
                comparison={validComparison(data.kpis?.[card.kpi]?.comparison)}
              />
            ))}
      </div>

      {}
      <div className="bottom">
        <div className="charts-col">

          {}
          <div className="chart-card">
            <div className="chart-header">
              <div className="chart-heading">
                <span className="chart-title">{tr("Latest Egg Size Distribution")}</span>
                <span className="chart-period">{chartPeriodLabel(pieFilters, tr)}</span>
              </div>
              <ChartFilter filters={pieFilters} onApply={setPieFilters} dates={eggDates} batches={batchOptions} />
            </div>
            {eggError && <p className="chart-filter-error">{eggError}</p>}
            {eggLoading ? (
              <SkeletonPie />
            ) : !hasPieData ? (
              <p className="chart-empty">
                {tr("No egg data for this period yet.")}
              </p>
            ) : (
              <div className="pie-wrap">
                <div className="pie-chart-box">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={pieData} cx="50%" cy="50%"
                        innerRadius="61%" outerRadius="98%"
                        dataKey="value" startAngle={90} endAngle={-270}>
                        {pieData.map((_, i) => <Cell key={i} fill={EGG_COLORS[i]} />)}
                      </Pie>
                      <Tooltip formatter={(v) => `${v}%`} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="pie-legend">
                  {EGG_LABELS.map((label, i) => (
                    <div className="legend-row" key={label}>
                      <span className="legend-dot" style={{ background: EGG_COLORS[i] }} />
                      <span className="legend-label">{tr(label)}</span>
                      <span className="legend-pct">{pieData[i].value}%</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {}
          <div className="chart-card">
            <div className="chart-header">
              <div className="chart-heading">
                <span className="chart-title">{tr("Daily Egg Harvest Trend")}</span>
                <span className="chart-period">{chartPeriodLabel(trendFilters, tr)}</span>
              </div>
              <ChartFilter filters={trendFilters} onApply={setTrendFilters} dates={eggDates} batches={batchOptions} />
            </div>
            {eggError && <p className="chart-filter-error">{eggError}</p>}
            {eggLoading ? (
              <SkeletonLine />
            ) : dailyTrend.length === 0 ? (
              <p className="chart-empty">
                {tr("No egg harvest data for this period yet.")}
              </p>
            ) : (
              <div className="line-wrap">
                <div className="line-chart-box">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={dailyTrend}
                    margin={{ top: 6, right: 12, bottom: 0, left: -18 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
                    <XAxis dataKey="date" tick={{ fontSize: 10 }} tickMargin={4} interval="preserveStartEnd" minTickGap={8} />
                    <YAxis tick={{ fontSize: 10 }} width={44} allowDecimals={false} />
                    <Tooltip />
                    <Line type="monotone" dataKey="count"
                      stroke="#4a90d9" strokeWidth={2}
                      dot={{ r: 3 }} activeDot={{ r: 5 }} />
                  </LineChart>
                </ResponsiveContainer>
                </div>
                <div className="trend-table">
                  {dailyTrend.map((row) => (
                    <div className="trend-row" key={row.date}>
                      <span className="trend-date">{row.date}</span>
                      <span className="trend-count">{row.count}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

        </div>

        {}
        <div className="right-col">
          <FarmScheduleCalendar />

          <div className="todo-card">
            <h3 className="todo-title">{tr("To Do")}</h3>
            {taskError && <p className="todo-task-error">{taskError}</p>}
            <div className="todo-header-row">
              <span /><span>{tr("Due Date")}</span><span>{tr("Task")}</span>
            </div>
            {tasksLoading ? (
              <SkeletonRows count={3} />
            ) : tasks.length === 0 ? (
              <p className="card-empty">{tr("No personal tasks yet.")}</p>
            ) : tasks.slice(0, TODO_LIMIT).map((t) => {
              const done = t.status === "Completed";
              const isAssigned = t.kind === "primary" || t.kind === "secondary";
              return (
                <div className="todo-row" key={`${t.kind}-${t._id}`}>
                  <span
                    className={`todo-check ${done ? "checked" : ""} ${done && isAssigned ? "todo-check-readonly" : ""}`}
                    onClick={() => toggleTask(t)}
                    title={done ? (isAssigned ? tr("Completed — Proof of Completion submitted") : tr("Mark as pending")) : tr("Mark as done")}
                  >
                    {done && <FiCheck />}
                  </span>
                  {/* Due Date, in the same YYYY-MM-DD format as the To Do
                      tables. Primary tasks recur daily and never have one. */}
                  <span className="todo-date" data-label={tr("Due Date")}>
                    {t.kind !== "primary" && t.dueDate ? String(t.dueDate).split("T")[0] : "—"}
                  </span>
                  <span className={`todo-task ${done ? "done" : ""}`}>
                    {t.title}
                    {formatTaskTime(t.taskTime) && <span className="dash-task-time" title={tr("Task Time")}>{formatTaskTime(t.taskTime)}</span>}
                    {isAssigned && <span className={`poc-category-tag poc-${t.kind}`} style={{ marginLeft: 8 }}>{tr(t.kind === "primary" ? "Primary" : "Secondary")}</span>}
                  </span>
                </div>
              );
            })}
            {tasks.length > TODO_LIMIT && (
              <button className="dash-see-all" onClick={() => navigate(role === "Farmer" ? "/todo" : "/owner/todo")}>
                {tr("See More")}
              </button>
            )}
          </div>

          <div className="alert-card">
            <h3 className="alert-title">{tr("Alert")}</h3>
            {flockAlerts.map((a) => (
              <div
                className="alert-row flock-alert-row"
                key={a.id}
                onClick={() => navigate("/notifications")}
                title={tr("Open Notifications")}
              >
                <span className={`alert-icon ${a.severity === "critical" ? "danger" : "warning"}`}>
                  {a.severity === "critical" ? "🔺" : "🔶"}
                </span>
                <span className="alert-msg flock-alert-msg">
                  <strong>{tr(a.type)}</strong>
                  <span className="flock-alert-detail">
                    {tr("Batch")} {a.batchId} · {tr(a.rateLabel)}: {a.rate}%
                    {a.type === "Mortality Alert"
                      ? ` (${a.totalMortality}/${a.initialPopulation})`
                      : a.monitoringDay
                        ? ` · ${tr("Monitoring Day")} ${a.monitoringDay}/5`
                        : ""}
                  </span>
                  <span className="flock-alert-date">{formatAlertDateTime(a.generatedAt)}</span>
                </span>
              </div>
            ))}
            {alertsLoading && flockAlerts.length === 0 ? (
              <SkeletonRows count={2} />
            ) : alertsLoading ? null : alerts.length === 0 ? (
              flockAlerts.length > 0 ? null :
              <p className="alert-empty">{tr("No critical alerts at this time.")}</p>
            ) : alerts.slice(0, ALERT_LIMIT).map((a) => (
              <div className="alert-row" key={a.id}>
                <span className={`alert-icon ${a.type}`}>{a.type === "danger" ? "🔺" : "🔶"}</span>
                <span className="alert-msg">{tr(a.message)}</span>
              </div>
            ))}
            {alerts.length > ALERT_LIMIT && (
              <button className="dash-see-all" onClick={() => navigate("/notifications")}>
                {tr("See All")}
              </button>
            )}
          </div>
        </div>
      </div>

      {confirmComplete && (
        <div className="todo-confirm-overlay" onClick={() => setConfirmComplete(null)}>
          <div className="todo-confirm-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="todo-confirm-title">{tr("Mark this task as completed?")}</h3>
            <p className="todo-confirm-message">{tr("The task status will be changed to Completed.")}</p>
            <div className="todo-confirm-actions">
              <button className="todo-confirm-cancel" onClick={() => setConfirmComplete(null)}>{tr("Cancel")}</button>
              <button className="todo-btn-save" onClick={() => { doToggle(confirmComplete); setConfirmComplete(null); }}>{tr("Mark as Completed")}</button>
            </div>
          </div>
        </div>
      )}

      {proofTarget && (
        <ProofOfCompletionModal
          task={proofTarget.task}
          occurrence={proofTarget.occurrence}
          onClose={() => setProofTarget(null)}
          onSubmitted={() => setTasks(buildDashboardTasks())}
        />
      )}
    </PageLayout>
  );
}

export default Dashboard;
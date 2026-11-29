import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import {
  FiPlus,
  FiSearch,
  FiFilter,
  FiEdit2,
  FiArchive,
  FiGrid,
  FiPackage,
  FiUsers,
  FiLayers,
  FiMaximize,
} from "react-icons/fi";
import PageLayout from "../components/PageLayout";
import { useUser } from "../hooks/useUser";
import ExportMenu from "../components/ExportMenu";
import "./FeedConsumption.css";
import { useArchiveConfirm } from "../hooks/useArchiveConfirm";
import ArchiveConfirmModal from "../components/ArchiveConfirmModal";
import { listFeedConsumption } from "../api/feedConsumption";
import { listFlocks } from "../api/flockProfile";
import { getFarmInfo } from "../api/profile";
import { useTableSort, sortIndicator, sortBatchIds } from "../hooks/useTableSort";
import { usePagination } from "../hooks/usePagination";
import TablePagination, { TableSection, TableScroll } from "../components/TablePagination";
import { feedQuantityToKg, entryBatchIds, batchShareKg } from "../hooks/useFeedStock";
import { useLanguage } from "../i18n/LanguageContext";

const FEED_TYPE_OPTIONS = ["Grower Feed", "Layer Feed"];

/**
 * Batch ID cell. One batch: shown as is. Several batches (one entry fed
 * them all): the first Batch ID plus "+N more", so the column keeps its
 * width and the row its height. The full list of Batch IDs (IDs only -- no
 * quantities) opens in a tooltip:
 *   - mouse: on hover; the pointer can move from "+N more" into the tooltip
 *     (closing waits a moment, and is cancelled when the pointer arrives),
 *     and the list scrolls with the wheel / trackpad;
 *   - touch: tap "+N more" to open / close, swipe inside the list to scroll;
 *   - keyboard: Tab to it to open, Esc to close.
 * The tooltip is rendered on <body> with fixed positioning, so the table's
 * scroll container, cards and overflow settings can never clip it. It follows
 * the cell when the page / table scrolls; scrolling the list itself never
 * closes it.
 */
const TIP_CLOSE_DELAY_MS = 180;

function BatchIdsCell({ record }) {
  const { t: tr } = useLanguage();
  const ids = entryBatchIds(record);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const anchorRef = useRef(null);
  const tipRef = useRef(null);
  const pointerRef = useRef("mouse");
  const pressingRef = useRef(false); // focus came from a click / tap, not the keyboard
  const closeTimer = useRef(null);

  const cancelClose = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const closeSoon = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpen(false), TIP_CLOSE_DELAY_MS);
  };
  useEffect(() => cancelClose, []);

  // Place the tooltip under the Batch ID (above it if there is no room
  // below), kept inside the window; re-placed when the page or table moves.
  useEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const a = anchorRef.current?.getBoundingClientRect();
      const tip = tipRef.current;
      if (!a || !tip) return;
      // The cell scrolled out of view: nothing to point at any more.
      if (a.bottom < 0 || a.top > window.innerHeight || a.right < 0 || a.left > window.innerWidth) {
        setOpen(false);
        return;
      }
      const w = tip.offsetWidth;
      const h = tip.offsetHeight;
      const gap = 6;
      const top = a.bottom + gap + h > window.innerHeight && a.top - gap - h > 0 ? a.top - gap - h : a.bottom + gap;
      const left = Math.min(Math.max(8, a.left), window.innerWidth - w - 8);
      setPos({ top, left });
    };
    place();

    // Scrolling INSIDE the tooltip's list must not move or close it; any
    // other scroll (page, table) just moves it along with the cell.
    const onScroll = (e) => {
      if (tipRef.current && e.target instanceof Node && tipRef.current.contains(e.target)) return;
      place();
    };
    const outside = (e) => {
      if (!anchorRef.current?.contains(e.target) && !tipRef.current?.contains(e.target)) setOpen(false);
    };
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  if (ids.length <= 1) return <>{ids[0] || record.batchId || "—"}</>;

  const show = () => {
    cancelClose();
    if (open) return;
    setPos(null);
    setOpen(true);
  };
  // Focus moving between "+N more" and the tooltip keeps it open.
  const onBlurAny = (e) => {
    const next = e.relatedTarget;
    if (next && (anchorRef.current?.contains(next) || tipRef.current?.contains(next))) return;
    closeSoon();
  };

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className="fc-batch-more"
        aria-expanded={open}
        aria-label={`${tr("Batch IDs")}: ${ids.join(", ")}`}
        onPointerDown={(e) => { pointerRef.current = e.pointerType; pressingRef.current = true; }}
        onPointerEnter={(e) => { if (e.pointerType === "mouse") show(); }}
        onPointerLeave={(e) => { if (e.pointerType === "mouse") closeSoon(); }}
        onFocus={() => { if (!pressingRef.current) show(); }}
        onBlur={onBlurAny}
        onClick={() => {
          pressingRef.current = false;
          // Mouse: hovering already shows it. Touch / pen: a tap toggles it.
          if (pointerRef.current === "mouse") show();
          else if (open) setOpen(false);
          else show();
        }}
      >
        <span className="fc-batch-first">{ids[0]}</span>
        <span className="fc-batch-badge">+{ids.length - 1} {tr("more")}</span>
      </button>

      {open &&
        createPortal(
          <div
            ref={tipRef}
            role="tooltip"
            tabIndex={-1}
            className="fc-batch-tooltip"
            style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 }}
            onPointerEnter={(e) => { if (e.pointerType === "mouse") cancelClose(); }}
            onPointerLeave={(e) => { if (e.pointerType === "mouse") closeSoon(); }}
            onBlur={onBlurAny}
          >
            <div className="fc-batch-tooltip-title">
              {ids.length} {tr("batches")}
            </div>
            <ul className="fc-batch-tooltip-list">
              {ids.map((id) => (
                <li key={id}>{id}</li>
              ))}
            </ul>
          </div>,
          document.body
        )}
    </>
  );
}

export default function FeedConsumption() {
  const { t: tr } = useLanguage();
  const navigate = useNavigate();
  const { canEdit, canArchive } = useUser();

  const {
    pending: archivePending,
    requestArchive,
    cancelArchive,
    confirmArchive,
  } = useArchiveConfirm();

  const [search, setSearch] = useState("");
  const [records, setRecords] = useState([]);
  const [flocks, setFlocks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [farmInfo, setFarmInfo] = useState({
    farmName: "",
    farmLocation: "",
    farmContact: "",
    farmEmail: "",
    farmLogo: "",
  });

  const loadFeedConsumption = async () => {
    try {
      const json = await listFeedConsumption();

      const list =
        json.data ||
        json.records ||
        (Array.isArray(json) ? json : []);

      setRecords(list.map((r) => ({ ...r, date: r.date ? String(r.date).slice(0, 10) : r.date })));
      setError("");
    } catch (err) {
      setRecords([]);
      setError(
        tr(err?.message ||
          "Couldn't load feed consumption records.")
      );
    }
  };

  const loadFlocks = async () => {
    try {
      const data = await listFlocks();

      setFlocks(
        Array.isArray(data)
          ? data
          : data.records ||
              data.data ||
              data.flocks ||
              []
      );
    } catch {
      setFlocks([]);
    }
  };

  const loadFarmInfo = async () => {
    try {
      const data = await getFarmInfo();

      setFarmInfo(data);
    } catch {
      setFarmInfo({
        farmName: "",
        farmLocation: "",
        farmContact: "",
        farmEmail: "",
        farmLogo: "",
      });
    }
  };

  useEffect(() => {
    const loadInitialData = async () => {
      setLoading(true);

      await Promise.all([
        loadFeedConsumption(),
        loadFlocks(),
        loadFarmInfo(),
      ]);

      setLoading(false);
    };

    loadInitialData();

    const handleDataChanged = () => {
      loadFeedConsumption();
      loadFlocks();
      loadFarmInfo();
    };

    window.addEventListener(
      "pb_data_changed",
      handleDataChanged
    );

    return () => {
      window.removeEventListener(
        "pb_data_changed",
        handleDataChanged
      );
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [showFilter, setShowFilter] = useState(false);

  const defaultFilters = { batchId: "All", feedType: "All", period: "all", year: "All", month: "All", week: "", dateFrom: "", dateTo: "" };
  const [filters, setFilters] = useState(defaultFilters);
  const [draft, setDraft] = useState(defaultFilters);
  const [filterApplied, setFilterApplied] = useState(false);

  const filterRef = useRef(null);


  useEffect(() => {
    const handle = (e) => {
      if (
        filterRef.current &&
        !filterRef.current.contains(e.target)
      ) {
        setShowFilter(false);
      }
    };

    document.addEventListener("mousedown", handle);

    return () =>
      document.removeEventListener(
        "mousedown",
        handle
      );
  }, []);

  const handleFilterChange = (key, value) => {
    setDraft((current) => ({
      ...current,
      [key]: value,
    }));
  };

  const clearFilters = () => {
    setDraft(defaultFilters);
    setFilters(defaultFilters);
    setFilterApplied(false);
  };

  const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  const todayStr = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  };

  const isoWeekOf = (dateStr) => {
    const d = new Date(dateStr);
    if (isNaN(d)) return "";
    const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const dayNum = (target.getDay() + 6) % 7;
    target.setDate(target.getDate() - dayNum + 3);
    const firstThursday = new Date(target.getFullYear(), 0, 4);
    const weekNum = 1 + Math.round(((target - firstThursday) / 86400000 - 3 + ((firstThursday.getDay() + 6) % 7)) / 7);
    return `${target.getFullYear()}-W${String(weekNum).padStart(2, "0")}`;
  };

  const matchesDatePeriod = (r, f) => {
    if (f.period === "all") return true;
    const raw = r.date || "";
    const d = new Date(raw);
    const recYear = isNaN(d) ? null : String(d.getFullYear());
    const recMonth = isNaN(d) ? null : MONTH_NAMES[d.getMonth()];
    if (f.period === "today") return raw === todayStr();
    if (f.period === "week") return !!f.week && isoWeekOf(raw) === f.week;
    if (f.period === "month") return f.year !== "All" && f.month !== "All" && recYear === f.year && recMonth === f.month;
    if (f.period === "year") return f.year !== "All" && recYear === f.year;
    if (f.period === "custom") return (!f.dateFrom || raw >= f.dateFrom) && (!f.dateTo || raw <= f.dateTo);
    return true;
  };

  const applyFilters = () => {
    if (draft.period === "custom") {
      const today = todayStr();
      if (draft.dateFrom && draft.dateFrom > today) { setError(tr("Start date cannot be a future date.")); return; }
      if (draft.dateTo && draft.dateTo > today) { setError(tr("End date cannot be a future date.")); return; }
      if (draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo) { setError(tr("Start date cannot be later than end date.")); return; }
    }
    setError("");
    setFilters(draft);
    setFilterApplied(true);
    setShowFilter(false);
  };
  const openFilterPanel = () => { setDraft(filters); setShowFilter((s) => !s); };

  const activeFilterCount =
    (filterApplied && filters.period !== "all" ? 1 : 0) +
    (filterApplied && filters.batchId !== "All" ? 1 : 0) +
    (filterApplied && filters.feedType !== "All" ? 1 : 0);

  const uniq = (values) => [
    ...new Set(values.filter(Boolean)),
  ];

  // Every batch on any entry (a multi-batch entry lists all of its batches).
  const batchOptions = sortBatchIds(records.flatMap(entryBatchIds), flocks);

  const yearOptions = uniq(
    records.map((r) => { const d = new Date(r.date || ""); return isNaN(d) ? null : String(d.getFullYear()); })
  ).sort((a, b) => b - a);

  const monthOptions = uniq(
    records
      .filter((r) => draft.year === "All" || String(new Date(r.date || "").getFullYear()) === draft.year)
      .map((r) => { const d = new Date(r.date || ""); return isNaN(d) ? null : MONTH_NAMES[d.getMonth()]; })
  ).sort((a, b) => MONTH_NAMES.indexOf(a) - MONTH_NAMES.indexOf(b));

  const filtered = records.filter((record) => {
    const matchSearch = entryBatchIds(record).some((id) =>
      id.toLowerCase().includes(search.toLowerCase())
    );

    const matchBatch =
      !filterApplied ||
      filters.batchId === "All" ||
      entryBatchIds(record).includes(filters.batchId);

    const matchType =
      !filterApplied ||
      filters.feedType === "All" ||
      record.feedType === filters.feedType;

    const matchDate =
      !filterApplied || matchesDatePeriod(record, filters);

    return (
      matchSearch &&
      matchBatch &&
      matchType &&
      matchDate
    );
  });

  const {
    sortColumn,
    sortDirection,
    cycleSort,
    sortData,
  } = useTableSort();

  const sortAccessor = (row, column) => {
    if (column === "date") return row.date || "";
    if (column === "batchId") return row.batchId || "";
    if (column === "feedType") return row.feedType || "";

    if (column === "quantityConsumed") {
      return Number(row.quantityConsumed) || 0;
    }

    return "";
  };

  const sorted = sortData(
    filtered,
    sortAccessor
  );

  const pager = usePagination(sorted.length);

  useEffect(() => {
    pager.setPage(1);
  }, [search, filterApplied, filters]);

  const pageRows = sorted.slice(
    pager.startIndex,
    pager.endIndex
  );

  const totalRecords = filtered.length;

  // Filtered to one batch: count only that batch's share of multi-batch
  // entries. Otherwise each entry's total, once.
  const batchFilterOn = filterApplied && filters.batchId !== "All";
  const totalConsumed = filtered.reduce(
    (sum, record) =>
      sum +
      (batchFilterOn
        ? batchShareKg(record, filters.batchId)
        : feedQuantityToKg(
            record.quantityConsumed,
            record.quantityUnit || "kg",
            record.sackWeightKg
          )),
    0
  );

  const batchesFed = uniq(
    filtered.flatMap(entryBatchIds)
  ).length;

  const feedTypesUsed = uniq(
    filtered.map((record) => record.feedType)
  ).length;

  const statCardSpanLabel = (() => {
    if (!filterApplied || filters.period === "all") return "All Records";
    if (filters.period === "today") return "Today";
    if (filters.period === "week" && filters.week) return filters.week;
    if (filters.period === "month" && filters.month !== "All" && filters.year !== "All") return `${filters.month} ${filters.year}`;
    if (filters.period === "year" && filters.year !== "All") {
      return filters.year === String(new Date().getFullYear()) ? "This Year" : `Year ${filters.year}`;
    }
    if (filters.period === "custom" && (filters.dateFrom || filters.dateTo)) {
      return `${filters.dateFrom || "—"} – ${filters.dateTo || "—"}`;
    }
    return "All Records";
  })();

  const selectedFlock =
    filters.batchId !== "All"
      ? flocks.find(
          (flock) =>
            flock.batchId === filters.batchId
        )
      : null;

  const breedsInView = uniq(
    filtered.flatMap(entryBatchIds).map(
      (id) =>
        flocks.find(
          (flock) =>
            flock.batchId === id
        )?.breed
    )
  );

  const breedLabel = selectedFlock
    ? selectedFlock.breed || "—"
    : breedsInView.length === 1
      ? breedsInView[0]
      : breedsInView.length > 1
        ? "Various"
        : "—";

  const periodLabel = statCardSpanLabel;

  const exportMeta = {
    farmName: farmInfo.farmName,
    location: farmInfo.farmLocation,
    contact: farmInfo.farmContact,
    email: farmInfo.farmEmail,
    logoUrl: farmInfo.farmLogo
      ? farmInfo.farmLogo.startsWith("http")
        ? farmInfo.farmLogo
        : `${import.meta.env.VITE_API_URL || "http://localhost:5000"}${farmInfo.farmLogo}`
      : "",
    period: periodLabel,
    fields: [
      ...(filters.batchId !== "All"
        ? [
            {
              label: "Batch ID",
              value: filters.batchId,
            },
          ]
        : []),
      ...(breedLabel !== "—"
        ? [
            {
              label: "Breed",
              value: breedLabel,
            },
          ]
        : []),
      ...(filters.feedType !== "All"
        ? [
            {
              label: "Feed Type",
              value: filters.feedType,
            },
          ]
        : []),
    ],
  };

  const exportSummary = filtered.length
    ? [
        {
          label: "Total Records",
          value: String(totalRecords),
        },
        {
          label: "Total Consumed",
          value: `${totalConsumed} kg`,
        },
        {
          label: "Batches Fed",
          value: String(batchesFed),
        },
        {
          label: "Feed Types Used",
          value: String(feedTypesUsed),
        },
      ]
    : [];

  const exportColumns = [
    {
      key: "date",
      label: "Date",
    },
    {
      key: "batchId",
      label: "Batch ID",
    },
    {
      key: "feedType",
      label: "Feed Type",
    },
    {
      key: "quantityConsumed",
      label: "Quantity Consumed",
    },
    {
      key: "notes",
      label: "Notes",
    },
  ];

  const exportRows = filtered.map((record) => ({
    date: record.date
      ? new Date(record.date)
          .toISOString()
          .split("T")[0]
      : "—",

    batchId: record.batchId || "—",

    feedType: record.feedType || "—",

    quantityConsumed: `${record.quantityConsumed ?? 0} ${
      String(
        record.quantityUnit || "kg"
      )
        .toLowerCase()
        .includes("sack")
        ? "sacks"
        : "kg"
    }`,

    notes: record.notes || "—",
  }));

  return (
    <PageLayout
      background="#f7f6f3"
      color="#1e1c18"
      breadcrumbItems={[
        {
          label: "INVENTORY",
          path: "/inventory",
        },
        {
          label: "FEED CONSUMPTION",
        },
      ]}
    >
      <div className="fc-toolbar">
        <button
          className="fc-add-btn"
          onClick={() =>
            navigate(
              "/inventory/feed-consumption/add"
            )
          }
        >
          <FiPlus />{tr("Add Feed Consumption")}</button>

        <div className="fc-toolbar-right">
          <div className="fc-search-box">
            <FiSearch />

            <input
              type="text"
              placeholder={tr("Search...")}
              value={search}
              onChange={(e) =>
                setSearch(e.target.value)
              }
            />
          </div>

          <div className="fc-btn-group">
            <div
              className="fc-filter-wrap"
              ref={filterRef}
            >
              <button
                className="fc-toolbar-btn"
                onClick={openFilterPanel}
              >
                <FiFilter />{tr("Filter")}{activeFilterCount > 0 && (
                  <span className="fc-filter-count">
                    {activeFilterCount}
                  </span>
                )}
              </button>

              {showFilter && (
                <div className="fc-filter-dropdown">
                  <div className="fc-filter-dropdown-header">
                    <span>{tr("Filter Records")}</span>
                  </div>

                  <div className="fc-filter-section-label">{tr("Date Filter")}</div>
                  <div className="fc-filter-row">
                    <div className="fc-filter-group">
                      <label className="fc-filter-label">{tr("Date Period")}</label>
                      <select
                        className="fc-filter-select"
                        value={draft.period}
                        onChange={(e) => handleFilterChange("period", e.target.value)}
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
                      <div className="fc-filter-group">
                        <label className="fc-filter-label">{tr("Week")}</label>
                        <input
                          type="week"
                          className="fc-filter-select"
                          value={draft.week}
                          onChange={(e) => handleFilterChange("week", e.target.value)}
                        />
                      </div>
                    )}

                    {draft.period === "month" && (
                      <div className="fc-filter-group">
                        <label className="fc-filter-label">{tr("Month")}</label>
                        <select
                          className="fc-filter-select"
                          value={draft.month}
                          onChange={(e) => handleFilterChange("month", e.target.value)}
                        >
                          <option value="All">{tr("Select Month")}</option>
                          {monthOptions.map((opt) => (
                            <option key={opt} value={opt}>{tr(opt)}</option>
                          ))}
                        </select>
                      </div>
                    )}

                    {(draft.period === "month" || draft.period === "year") && (
                      <div className="fc-filter-group">
                        <label className="fc-filter-label">{tr("Year")}</label>
                        <select
                          className="fc-filter-select"
                          value={draft.year}
                          onChange={(e) => handleFilterChange("year", e.target.value)}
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
                    <div className="fc-filter-group">
                      <label className="fc-filter-label">{tr("Start Date / End Date")}</label>
                      <div className="fc-filter-date-range">
                        <input
                          type="date"
                          className="fc-filter-select"
                          value={draft.dateFrom}
                          max={draft.dateTo || todayStr()}
                          onChange={(e) => handleFilterChange("dateFrom", e.target.value)}
                          aria-label={tr("From date")}
                        />
                        <span>{tr("to")}</span>
                        <input
                          type="date"
                          className="fc-filter-select"
                          value={draft.dateTo}
                          min={draft.dateFrom || undefined}
                          max={todayStr()}
                          onChange={(e) => handleFilterChange("dateTo", e.target.value)}
                          aria-label={tr("To date")}
                        />
                      </div>
                    </div>
                  )}

                  <div className="fc-filter-section-label">{tr("Filters")}</div>
                  <div className="fc-filter-group">
                    <label className="fc-filter-label">{tr("Batch ID")}</label>

                    <select
                      className="fc-filter-select"
                      value={draft.batchId}
                      onChange={(e) =>
                        handleFilterChange(
                          "batchId",
                          e.target.value
                        )
                      }
                    >
                      <option value="All">{tr("All Batches")}</option>

                      {batchOptions.map((option) => (
                        <option
                          key={option}
                          value={option}
                        >
                          {option}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="fc-filter-group">
                    <label className="fc-filter-label">{tr("Feed Type")}</label>

                    <select
                      className="fc-filter-select"
                      value={draft.feedType}
                      onChange={(e) =>
                        handleFilterChange(
                          "feedType",
                          e.target.value
                        )
                      }
                    >
                      <option value="All">{tr("All Feed Types")}</option>

                      {FEED_TYPE_OPTIONS.map(
                        (option) => (
                          <option
                            key={option}
                            value={option}
                          >
                            {option}
                          </option>
                        )
                      )}
                    </select>
                  </div>

                  <div className="fc-filter-actions">
                    <button className="fc-filter-clear" onClick={clearFilters}>{tr("Clear All")}</button>
                    <button className="fc-filter-apply" onClick={applyFilters}>{tr("Apply")}</button>
                  </div>
                </div>
              )}
            </div>

            <ExportMenu
              rows={exportRows}
              columns={exportColumns}
              name="feed-consumption"
              title={tr("Feed Consumption Report")}
              meta={exportMeta}
              pdfExtra={{
                period: exportMeta.period,
                summary: exportSummary,
                hideApprovalAndTagline: true,
              }}
              moduleLabel="Feed Consumption"
              enablePreview
              filters={{
                ...(filters.batchId !== "All"
                  ? {
                      "Batch ID":
                        filters.batchId,
                    }
                  : {}),

                ...(filters.feedType !== "All"
                  ? {
                      "Feed Type":
                        filters.feedType,
                    }
                  : {}),

                ...(filterApplied && filters.period !== "all"
                  ? {
                      "Report Period":
                        periodLabel,
                    }
                  : {}),
              }}
              className="fc-toolbar-btn"
            />
          </div>
        </div>
      </div>

      {error && (
        <div
          className="fc-active-filters"
          style={{ color: "#d94f4f" }}
        >
          {error}
        </div>
      )}

      <div className="fc-stats-grid">
        <div className="fc-stat-card">
          <div className="fc-stat-icon gold">
            <FiGrid />
          </div>

          <div>
            <h3>{totalRecords}</h3>
            <p>{tr("Total Records")}</p>
            <span>{statCardSpanLabel}</span>
          </div>
        </div>

        <div className="fc-stat-card">
          <div className="fc-stat-icon green">
            <FiPackage />
          </div>

          <div>
            <h3>
              {Number(totalConsumed.toFixed(2))}{" "}{tr("kg")}</h3>
            <p>{tr("Total Consumed")}</p>
            <span>{statCardSpanLabel}</span>
          </div>
        </div>

        <div className="fc-stat-card">
          <div className="fc-stat-icon blue">
            <FiUsers />
          </div>

          <div>
            <h3>{batchesFed}</h3>
            <p>{tr("Batches Fed")}</p>
            <span>{statCardSpanLabel}</span>
          </div>
        </div>

        <div className="fc-stat-card">
          <div className="fc-stat-icon red">
            <FiLayers />
          </div>

          <div>
            <h3>{feedTypesUsed}</h3>
            <p>{tr("Feed Types Used")}</p>
            <span>{statCardSpanLabel}</span>
          </div>
        </div>
      </div>

      <TableSection className="fc-table-wrapper">
        <TableScroll>
        <table className="fc-table">
          <thead>
            <tr>
              <th
                className="fc-sortable-th"
                onClick={() =>
                  cycleSort("date")
                }
              >{tr("Date")}{sortIndicator(
                  "date",
                  sortColumn,
                  sortDirection
                )}
              </th>

              <th
                className="fc-sortable-th"
                onClick={() =>
                  cycleSort("batchId")
                }
              >{tr("Batch ID")}{sortIndicator(
                  "batchId",
                  sortColumn,
                  sortDirection
                )}
              </th>

              <th
                className="fc-sortable-th"
                onClick={() =>
                  cycleSort("feedType")
                }
              >{tr("Feed Type")}{sortIndicator(
                  "feedType",
                  sortColumn,
                  sortDirection
                )}
              </th>

              <th
                className="fc-sortable-th"
                onClick={() =>
                  cycleSort(
                    "quantityConsumed"
                  )
                }
              >{tr("Quantity Consumed")}{sortIndicator(
                  "quantityConsumed",
                  sortColumn,
                  sortDirection
                )}
              </th>

              <th>{tr("Notes")}</th>
              <th>{tr("Actions")}</th>
            </tr>
          </thead>

          <tbody>
            {loading ? (
              <tr>
                <td
                  colSpan="6"
                  className="fc-empty-state"
                >{tr("Loading feed consumption...")}</td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td
                  colSpan="6"
                  className="fc-empty-state"
                >
                  <div className="fc-empty-content">
                    <FiMaximize />

                    <h3>{tr("No feed consumption records found")}</h3>

                    <p>{tr("Click Add Feed Consumption to record your first entry.")}</p>

                    <button
                      className="fc-empty-add-btn"
                      onClick={() =>
                        navigate(
                          "/inventory/feed-consumption/add"
                        )
                      }
                    >
                      <FiPlus />{tr("Add Feed Consumption")}</button>
                  </div>
                </td>
              </tr>
            ) : (
              pageRows.map((record) => (
                <tr
                  key={
                    record._id ||
                    record.id
                  }
                >
                  <td>
                    {record.date
                      ? new Date(record.date)
                          .toISOString()
                          .split("T")[0]
                      : ""}
                  </td>

                  <td>
                    <BatchIdsCell record={record} />
                  </td>

                  <td>{record.feedType}</td>

                  <td>
                    <strong>
                      {record.quantityConsumed}{" "}
                      {String(
                        record.quantityUnit ||
                          "kg"
                      )
                        .toLowerCase()
                        .includes("sack")
                        ? "sacks"
                        : "kg"}
                    </strong>
                  </td>

                  <td>{record.notes}</td>

                  <td>
                    <div className="fc-actions">
                      {canEdit && (
                        <button
                          className="fc-btn-edit"
                          title={tr("Edit")}
                          onClick={() =>
                            navigate(
                              `/inventory/feed-consumption/edit/${
                                record._id ||
                                record.id
                              }`
                            )
                          }
                        >
                          <FiEdit2 />
                        </button>
                      )}

                      {canArchive && (
                        <button
                          className="fc-btn-archive"
                          onClick={() =>
                            requestArchive({
                              module:
                                "Feed Consumption",
                              moduleKey:
                                "pb_feed_consumption",
                              record,
                              name:
                                record.feedType ||
                                record.batchId,
                            })
                          }
                          title={tr("Archive")}
                        >
                          <FiArchive />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>

        </TableScroll>
        <TablePagination
          currentPage={pager.page}
          totalPages={pager.totalPages}
          pageSize={pager.rowsPerPage}
          totalRecords={pager.totalItems}
          startIndex={pager.startIndex}
          endIndex={pager.endIndex}
          onPageChange={pager.setPage}
          onPageSizeChange={pager.setRowsPerPage}
        />
      </TableSection>

      <ArchiveConfirmModal
        pending={archivePending}
        onCancel={cancelArchive}
        onConfirm={confirmArchive}
      />
    </PageLayout>
  );
}
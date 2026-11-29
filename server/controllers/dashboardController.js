const Flock = require("../models/Flock");
const EggRecord = require("../models/EggRecord");
const SalesRecord = require("../models/SalesRecord");
const ExpenseRecord = require("../models/ExpenseRecord");
const FeedConsumption = require("../models/FeedConsumption");
const HealthRecord = require("../models/HealthRecord");
const Equipment = require("../models/Equipment");
const { getFeedStockSummary, consumptionRecordKg, round2 } = require("../utils/feedStock");
const MortalityRecord = require("../models/MortalityRecord");
const { sendServerError } = require("../utils/dbStatus");
const { phToday, addDays } = require("../utils/dateGuard");
const { evaluateFlockAlerts, FLOCK_ALERT_THRESHOLDS } = require("./notificationController");
const { productionStatusForRate } = require("./eggRecordController");

const FINANCIAL_ROLES = ["Owner"];

const DAY_MS = 24 * 60 * 60 * 1000;

function phDayRange(day) {
  const start = new Date(`${day}T00:00:00.000Z`);
  return { start, end: new Date(start.getTime() + DAY_MS - 1) };
}

function todayRange() {
  return phDayRange(phToday());
}

const phMidnight = (day) => new Date(`${day}T00:00:00.000+08:00`);

exports.getDashboardSummary = async (req, res) => {
  try {
    const { start: todayStart, end: todayEnd } = todayRange();
    const canSeeFinancials = FINANCIAL_ROLES.includes(req.user?.role);

    const thirtyDaysAgo = new Date(todayStart);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 29);

    const sevenDaysOut = new Date(todayEnd);
    sevenDaysOut.setDate(sevenDaysOut.getDate() + 7);

    const [
      flockRows,
      eggTodayRows,
      eggTrendRows,
      financials,
      feedStock,
      feedConsumedTodayRecords,
      healthCounts,
      equipmentCounts,
    ] = await Promise.all([
      Flock.aggregate([
        { $match: { isArchived: false } },
        {
          $group: {
            _id: null,
            currentFlockSize: { $sum: "$currentQuantity" },
            avgMortalityRate: { $avg: "$mortalityRate" },
            mortalityToday: {
              $sum: { $cond: [{ $gte: ["$updatedAt", phMidnight(phToday())] }, "$totalMortality", 0] },
            },
          },
        },
      ]),

      EggRecord.aggregate([
        {
          $match: {
            isArchived: false,
            collectionDate: { $gte: todayStart, $lte: todayEnd },
          },
        },
        {
          $group: {
            _id: null,
            totalEggsToday: { $sum: "$totalEggs" },
            peewee: { $sum: "$peewee" },
            small: { $sum: "$small" },
            medium: { $sum: "$medium" },
            large: { $sum: "$large" },
            extraLarge: { $sum: "$extraLarge" },
            jumbo: { $sum: "$jumbo" },
            crack: { $sum: "$crackedEggs" },
          },
        },
      ]),

      EggRecord.aggregate([
        { $match: { isArchived: false, collectionDate: { $gte: thirtyDaysAgo } } },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", date: "$collectionDate" } },
            count: { $sum: "$totalEggs" },
            sizes: {
              $push: {
                peewee: "$peewee", small: "$small", medium: "$medium",
                large: "$large", extraLarge: "$extraLarge", jumbo: "$jumbo",
              },
            },
          },
        },
        { $sort: { _id: 1 } },
      ]),

      canSeeFinancials
        ? Promise.all([
            SalesRecord.aggregate([
              { $match: { isArchived: false } },
              { $group: { _id: null, revenue: { $sum: "$grandTotal" } } },
            ]),
            ExpenseRecord.aggregate([
              { $match: { isArchived: false } },
              { $group: { _id: null, expenses: { $sum: "$amount" } } },
            ]),
          ])
        : Promise.resolve(null),

      getFeedStockSummary(),
      FeedConsumption.find({
        archived: false,
        date: { $gte: todayStart, $lte: todayEnd },
      }).lean(),

      Promise.all([
        HealthRecord.countDocuments({
          archived: false,
          recordType: "Diagnosis",
          date: { $gte: todayStart, $lte: todayEnd },
        }),
        HealthRecord.countDocuments({
          archived: false,
          recordType: { $in: ["Medication", "Vitamin Administration"] },
          date: { $gte: todayStart, $lte: todayEnd },
        }),
        HealthRecord.countDocuments({
          archived: false,
          nextSchedule: { $gte: todayStart, $lte: sevenDaysOut },
          // Each record type counts only its OWN schedules: Diagnosis records
          // without Diagnosis schedules (old values copied from
          // Medication/Vaccination) are excluded.
          $or: [
            { recordType: { $ne: "Diagnosis" } },
            { "schedules.0": { $exists: true } },
          ],
        }),
      ]),

      Promise.all([
        Equipment.countDocuments({ archived: false, condition: { $in: ["Good", "Fair"] } }),
        Equipment.countDocuments({ archived: false, condition: "Poor" }),
      ]),
    ]);

    const flock = flockRows[0] || {};
    const eggToday = eggTodayRows[0] || {};
    const eggTotalForSizes = ["peewee", "small", "medium", "large", "extraLarge", "jumbo"]
      .reduce((sum, k) => sum + (eggToday[k] || 0), 0);

    const dailyTrend = eggTrendRows.map((row) => {
      const sizes = { peewee: 0, small: 0, medium: 0, large: 0, extraLarge: 0, jumbo: 0 };
      (row.sizes || []).forEach((s) => {
        sizes.peewee += s.peewee || 0;
        sizes.small += s.small || 0;
        sizes.medium += s.medium || 0;
        sizes.large += s.large || 0;
        sizes.extraLarge += s.extraLarge || 0;
        sizes.jumbo += s.jumbo || 0;
      });
      return { date: row._id, count: row.count, sizes };
    });

    const trackedFeedStock = feedStock.filter((s) => s.purchasedKg > 0);
    const feedStockKg = round2(trackedFeedStock.reduce((sum, s) => sum + s.availableKg, 0));
    const feedConsumedToday = round2(
      feedConsumedTodayRecords.reduce((sum, r) => sum + consumptionRecordKg(r), 0)
    );
    const [sickChickens, underTreatment, vaccinationDue] = healthCounts;
    const [operationalEquipment, maintenanceDueEquipment] = equipmentCounts;

    const payload = {
      flock: {
        currentFlockSize: flock.currentFlockSize || 0,
        productiveRate: eggTotalForSizes && flock.currentFlockSize
          ? Number(((eggTotalForSizes / flock.currentFlockSize) * 100).toFixed(2))
          : 0,
        mortalityRate: Number((flock.avgMortalityRate || 0).toFixed(2)),
        mortalityToday: flock.mortalityToday || 0,
      },
      eggs: {
        totalEggsToday: eggToday.totalEggsToday || 0,
        sizeDistribution: eggTotalForSizes
          ? {
              peewee: pct(eggToday.peewee, eggTotalForSizes),
              small: pct(eggToday.small, eggTotalForSizes),
              medium: pct(eggToday.medium, eggTotalForSizes),
              large: pct(eggToday.large, eggTotalForSizes),
              extraLarge: pct(eggToday.extraLarge, eggTotalForSizes),
              jumbo: pct(eggToday.jumbo, eggTotalForSizes),
            }
          : {},
        dailyTrend,
      },
      feed: {
        feedStockKg,
        feedConsumedToday,
        feedLowStock: trackedFeedStock.some((s) => s.isLow),
        feedCriticalStock: trackedFeedStock.some((s) => s.isOut),
        feedLowStockTypes: trackedFeedStock.filter((s) => s.isLow).map((s) => s.feedType),
      },
      health: { sickChickens, underTreatment, vaccinationDue },
      equipment: { operationalEquipment, maintenanceDueEquipment },
    };

    // Active Culling / Mortality alerts, from the same evaluation that
    // creates their notifications (so the two stay in sync). Shown to Owner
    // and Farmer. PoultryBiz has no flock-to-Farmer assignment, so every
    // Farmer works the whole farm and sees every batch's alerts. A failure
    // here must not break the rest of the Dashboard.
    try {
      payload.alerts = await evaluateFlockAlerts();
    } catch (alertErr) {
      console.error("Dashboard flock alerts error:", alertErr);
      payload.alerts = [];
    }

    if (canSeeFinancials) {
      const [[salesRow], [expenseRow]] = financials;
      const revenue = salesRow?.revenue || 0;
      const expenses = expenseRow?.expenses || 0;
      payload.financials = {
        salesRevenue: revenue,
        totalExpenses: expenses,
        netProfitLoss: revenue - expenses,
      };
    }

    try {
      payload.kpis = await buildKpis({ payload, feedStock: trackedFeedStock, canSeeFinancials });
    } catch (kpiErr) {
      console.error("Dashboard KPI comparison error:", kpiErr);
      payload.kpis = {};
    }

    res.json({ success: true, data: payload });
  } catch (err) {
    return sendServerError(res, err, "Dashboard summary error", "Couldn't load dashboard data.");
  }
};

function pct(value, total) {
  return total > 0 ? Number((((value || 0) / total) * 100).toFixed(1)) : 0;
}

const EPSILON = 0.005;

function status(level, label, note = "") {
  return { level, label, note };
}

const NEUTRAL = (note = "") => status("neutral", "", note);

const finite = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);

function compare(currentValue, previousValue, { unit, betterWhen, period, basis = "", note = "", pctAllowed = true, tone: forcedTone }) {
  const current = round2(finite(currentValue));
  const previous = round2(finite(previousValue));
  const diff = round2(current - previous);
  const direction = diff > EPSILON ? "up" : diff < -EPSILON ? "down" : "flat";
  const rawPct = pctAllowed && previous > 0 ? (diff / previous) * 100 : null;
  const pct = rawPct !== null && Number.isFinite(rawPct) ? round2(rawPct) : null;
  let tone = "neutral";
  if (direction !== "flat") {
    if (forcedTone) tone = forcedTone;
    else if (betterWhen === "higher") tone = direction === "up" ? "good" : "bad";
    else if (betterWhen === "lower") tone = direction === "down" ? "good" : "bad";
  }
  return { available: true, today: current, yesterday: previous, diff, pct, unit, direction, tone, betterWhen, period, basis, note };
}

const noPrevious = (note) => ({ available: false, reason: "noPrevious", note });
const noCurrent = (note) => ({ available: false, reason: "noCurrent", note });

const sumSizes = (r) =>
  (r.peewee || 0) + (r.small || 0) + (r.medium || 0) + (r.large || 0) + (r.extraLarge || 0) + (r.jumbo || 0);

const PRODUCTION_LEVEL = { Excellent: "normal", Good: "normal", Monitor: "warning", Critical: "critical" };
const LEVEL_LABEL = { normal: "NORMAL", warning: "WARNING", critical: "CRITICAL" };

const dayStart = (day) => new Date(`${day}T00:00:00.000Z`);
const dayEnd = (day) => new Date(dayStart(day).getTime() + DAY_MS - 1);
const phDayOfInstant = (value) =>
  value ? new Date(new Date(value).getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) : "";
const flockStartDay = (f) =>
  f.dateAcquired ? new Date(f.dateAcquired).toISOString().slice(0, 10) : phDayOfInstant(f.createdAt);
const flockArchivedDay = (f) => (f.isArchived ? phDayOfInstant(f.archivedAt) : "");
const existedOn = (f, day) => {
  const start = flockStartDay(f);
  const archived = flockArchivedDay(f);
  return Boolean(start) && start <= day && (!f.isArchived || (Boolean(archived) && archived > day));
};

function monthToDatePeriods(today) {
  const [y, m, d] = today.split("-").map(Number);
  const pad = (n) => String(n).padStart(2, "0");
  const prevY = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  const prevMonthDays = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate();
  const prevEndDay = Math.min(d, prevMonthDays);
  return {
    current: { start: `${y}-${pad(m)}-01`, end: today },
    previous: { start: `${prevY}-${pad(prevM)}-01`, end: `${prevY}-${pad(prevM)}-${pad(prevEndDay)}` },
  };
}

async function sumBetween(Model, dateField, amountField, startDay, endDay) {
  const [row] = await Model.aggregate([
    { $match: { isArchived: false, [dateField]: { $gte: dayStart(startDay), $lte: dayEnd(endDay) } } },
    { $group: { _id: null, total: { $sum: `$${amountField}` }, count: { $sum: 1 } } },
  ]);
  return { total: finite(row?.total), count: row?.count || 0 };
}

async function buildKpis({ payload, feedStock, canSeeFinancials }) {
  const today = phToday();
  const yesterday = addDays(today, -1);
  const t = phDayRange(today);
  const periods = monthToDatePeriods(today);
  const periodLabel = { kind: "range", start: periods.previous.start, end: periods.previous.end };

  const previousEgg = await EggRecord.findOne({ isArchived: false, collectionDate: { $lt: t.start } })
    .sort({ collectionDate: -1 })
    .select("collectionDate")
    .lean();
  const prevEggDay = previousEgg ? new Date(previousEgg.collectionDate).toISOString().slice(0, 10) : "";

  const [eggRows, flocks, mortalityRecords, feedRecordDays] = await Promise.all([
    EggRecord.find({
      isArchived: false,
      collectionDate: { $in: [t.start, ...(prevEggDay ? [dayStart(prevEggDay)] : [])] },
    })
      .select("batchId collectionDate totalEggs birdsAtCollection peewee small medium large extraLarge jumbo")
      .lean(),
    Flock.find({})
      .select("batchId status currentQuantity quantityPurchased mortalityRate isArchived dateAcquired createdAt archivedAt")
      .lean(),
    MortalityRecord.find({ archived: false, date: { $lte: t.end } })
      .select("batchId date numberOfMortality autoGeneratedFromCulling")
      .lean(),
    Promise.all([
      require("../models/FeedInventory").distinct("date", { archived: false, date: { $lte: t.end } }),
      FeedConsumption.distinct("date", { archived: false, date: { $lte: t.end } }),
    ]),
  ]);

  const kpis = {};
  const mortalityDay = (r) => new Date(r.date).toISOString().slice(0, 10);

  const flockEvents = new Set();
  for (const f of flocks) {
    const started = flockStartDay(f);
    if (started && started <= today) flockEvents.add(started);
    const archived = flockArchivedDay(f);
    if (archived && archived <= today) flockEvents.add(archived);
  }
  for (const r of mortalityRecords) flockEvents.add(mortalityDay(r));
  const lastFlockChange = [...flockEvents].sort().pop();

  if (!lastFlockChange) {
    kpis.currentFlockSize = { status: NEUTRAL(), comparison: noPrevious("No flock records yet") };
  } else {
    const before = (f) => existedOn(f, addDays(lastFlockChange, -1));
    const changeMortality = mortalityRecords.filter((r) => mortalityDay(r) >= lastFlockChange);
    const diedByBatch = new Map();
    for (const r of changeMortality) diedByBatch.set(r.batchId, (diedByBatch.get(r.batchId) || 0) + (r.numberOfMortality || 0));
    const existedBefore = flocks.filter(before);
    if (!existedBefore.length) {
      kpis.currentFlockSize = { status: NEUTRAL(), comparison: noPrevious("No earlier flock size recorded") };
    } else {
      const previousSize = existedBefore.reduce((sum, f) => sum + (f.currentQuantity || 0) + (diedByBatch.get(f.batchId) || 0), 0);
      const deaths = changeMortality.filter((r) => !r.autoGeneratedFromCulling).reduce((s, r) => s + (r.numberOfMortality || 0), 0);
      const culled = changeMortality.filter((r) => r.autoGeneratedFromCulling).reduce((s, r) => s + (r.numberOfMortality || 0), 0);
      const added = flocks.filter((f) => flockStartDay(f) >= lastFlockChange && !f.isArchived).length;
      const archived = flocks.filter((f) => f.isArchived && flockArchivedDay(f) >= lastFlockChange).length;
      const reasons = [];
      if (added) reasons.push(`${added} new batch${added === 1 ? "" : "es"} added`);
      if (deaths) reasons.push(`${deaths} bird${deaths === 1 ? "" : "s"} died`);
      if (culled) reasons.push(`${culled} bird${culled === 1 ? "" : "s"} culled`);
      if (archived) reasons.push(`${archived} batch${archived === 1 ? "" : "es"} archived`);
      const diff = payload.flock.currentFlockSize - previousSize;
      const tone = diff > 0 ? (added ? "good" : "neutral") : diff < 0 ? (deaths ? "bad" : "neutral") : "neutral";
      kpis.currentFlockSize = {
        status: NEUTRAL(),
        comparison: compare(payload.flock.currentFlockSize, previousSize, {
          unit: "birds",
          betterWhen: "context",
          tone,
          period: { kind: "day", day: addDays(lastFlockChange, -1) },
          basis: "Flock size before the latest recorded change",
          note: reasons.join(", "),
        }),
      };
    }
  }

  const byDay = { [today]: new Map(), ...(prevEggDay ? { [prevEggDay]: new Map() } : {}) };
  for (const r of eggRows) {
    const day = new Date(r.collectionDate).toISOString().slice(0, 10);
    if (!byDay[day]) continue;
    const cur = byDay[day].get(r.batchId) || { eggs: 0, sizes: 0, birds: 0 };
    cur.eggs += r.totalEggs || 0;
    cur.sizes += sumSizes(r);
    cur.birds += r.birdsAtCollection || 0;
    byDay[day].set(r.batchId, cur);
  }
  const todayBatches = byDay[today];
  const yesterdayBatches = prevEggDay ? byDay[prevEggDay] : new Map();
  const activeBatchIds = new Set(flocks.filter((f) => !f.isArchived && f.status === "Active").map((f) => f.batchId));
  const expected = [...yesterdayBatches.keys()].filter((b) => activeBatchIds.has(b));
  const missingToday = expected.filter((b) => !todayBatches.has(b));
  const complete = todayBatches.size > 0 && missingToday.length === 0;
  const sumOf = (map, keys, field) => keys.reduce((s, k) => s + (map.get(k)?.[field] || 0), 0);
  const dayPeriod = prevEggDay === yesterday ? { kind: "yesterday", day: yesterday } : { kind: "day", day: prevEggDay };

  let productionStatus;
  if (!todayBatches.size) {
    productionStatus = status("neutral", "", "No egg records yet today");
  } else if (!complete) {
    productionStatus = status("neutral", "", `${todayBatches.size} of ${todayBatches.size + missingToday.length} batches recorded today`);
  } else {
    const rateStatus = productionStatusForRate(payload.flock.productiveRate);
    const level = PRODUCTION_LEVEL[rateStatus] || "neutral";
    productionStatus = status(level, LEVEL_LABEL[level] || "", `Production: ${rateStatus}`);
  }

  let eggComparison;
  if (!yesterdayBatches.size) eggComparison = noPrevious("No earlier egg records");
  else if (!todayBatches.size) eggComparison = noCurrent("No egg records yet today");
  else if (complete) {
    eggComparison = compare(payload.eggs.totalEggsToday, sumOf(yesterdayBatches, [...yesterdayBatches.keys()], "eggs"), {
      unit: "eggs",
      betterWhen: "higher",
      period: dayPeriod,
      basis: "All batches, today vs the previous production day",
    });
  } else {
    const common = [...todayBatches.keys()].filter((b) => yesterdayBatches.has(b));
    eggComparison = common.length
      ? compare(sumOf(todayBatches, common, "eggs"), sumOf(yesterdayBatches, common, "eggs"), {
          unit: "eggs",
          betterWhen: "higher",
          period: dayPeriod,
          basis: `Same ${common.length} batch${common.length === 1 ? "" : "es"} recorded on both days`,
          note: `${missingToday.length} batch${missingToday.length === 1 ? "" : "es"} not yet recorded today`,
        })
      : noPrevious("Today's batches have no earlier egg records");
  }
  kpis.totalEggsToday = { status: productionStatus, comparison: eggComparison };

  const flockSizeAt = (day) => {
    return flocks
      .filter((f) => existedOn(f, day))
      .reduce((sum, f) => {
        const laterDeaths = mortalityRecords
          .filter((r) => r.batchId === f.batchId && mortalityDay(r) > day)
          .reduce((s, r) => s + (r.numberOfMortality || 0), 0);
        return sum + (f.currentQuantity || 0) + laterDeaths;
      }, 0);
  };

  let rateComparison;
  const flockSizeYesterday = prevEggDay ? flockSizeAt(prevEggDay) : 0;
  if (!yesterdayBatches.size) rateComparison = noPrevious("No earlier egg records");
  else if (!todayBatches.size) rateComparison = noCurrent("No egg records yet today");
  else if (!complete) {
    rateComparison = noCurrent(`Waiting for ${missingToday.length} more batch record${missingToday.length === 1 ? "" : "s"} today`);
  } else if (flockSizeYesterday <= 0) rateComparison = noPrevious("No flock size recorded on the previous production day");
  else {
    const yesterdaySizes = sumOf(yesterdayBatches, [...yesterdayBatches.keys()], "sizes");
    rateComparison = compare(payload.flock.productiveRate, (yesterdaySizes / flockSizeYesterday) * 100, {
      unit: "pts",
      betterWhen: "higher",
      period: dayPeriod,
      basis: "Same formula both days (eggs by size ÷ flock size)",
    });
  }
  kpis.productiveRate = { status: productionStatus, comparison: rateComparison };

  const mortalityThreshold = FLOCK_ALERT_THRESHOLDS.MORTALITY_ALERT_RATE;
  const liveFlocks = flocks.filter((f) => !f.isArchived);
  const mortalityAlerts = (payload.alerts || []).filter((a) => a.type === "Mortality Alert");
  let mortalityStatus;
  if (!liveFlocks.length) mortalityStatus = NEUTRAL("No flocks yet");
  else if (payload.flock.mortalityRate >= mortalityThreshold) {
    mortalityStatus = status("critical", "CRITICAL", `At or above the ${mortalityThreshold}% alert level`);
  } else if (mortalityAlerts.length) {
    const batches = [...new Set(mortalityAlerts.map((a) => a.batchId).filter(Boolean))];
    mortalityStatus = status(
      "warning",
      "WARNING",
      batches.length ? `Batch ${batches.join(", ")} at or above ${mortalityThreshold}%` : `A batch is at or above ${mortalityThreshold}%`
    );
  } else {
    mortalityStatus = status("normal", "NORMAL", `Below the ${mortalityThreshold}% alert level`);
  }
  const snapshotDay = periods.previous.end;
  const flocksThen = flocks.filter((f) => existedOn(f, snapshotDay) && (f.quantityPurchased || 0) > 0);
  const ratesThen = flocksThen.map((f) => {
    const later = mortalityRecords
      .filter((r) => r.batchId === f.batchId && mortalityDay(r) > snapshotDay)
      .reduce((s, r) => s + (r.numberOfMortality || 0), 0);
    return Math.max(0, finite(f.mortalityRate) - (later / f.quantityPurchased) * 100);
  });
  kpis.mortalityRate = {
    status: mortalityStatus,
    comparison: ratesThen.length
      ? compare(payload.flock.mortalityRate, ratesThen.reduce((a, b) => a + b, 0) / ratesThen.length, {
          unit: "pts",
          betterWhen: "lower",
          period: { kind: "day", day: snapshotDay },
          basis: "Average batch mortality rate now vs the same point last month",
        })
      : noPrevious("No flocks at the same point last month"),
  };

  let feedStatus;
  if (!feedStock.length) feedStatus = NEUTRAL("No feed stock recorded");
  else if (feedStock.some((s) => s.isOut)) {
    feedStatus = status("critical", "CRITICAL", `Out of stock: ${feedStock.filter((s) => s.isOut).map((s) => s.feedType).join(", ")}`);
  } else if (feedStock.some((s) => s.isLow)) {
    feedStatus = status("warning", "WARNING", `Low stock: ${feedStock.filter((s) => s.isLow).map((s) => s.feedType).join(", ")}`);
  } else {
    feedStatus = status("normal", "NORMAL", "Above the low-stock threshold");
  }
  const feedDays = [...new Set([...feedRecordDays[0], ...feedRecordDays[1]].map((d) => new Date(d).toISOString().slice(0, 10)))].sort();
  const lastFeedChange = feedDays.pop();
  if (!lastFeedChange) {
    kpis.feedStockKg = { status: feedStatus, comparison: noPrevious("No feed records yet") };
  } else {
    const before = (await getFeedStockSummary({ before: dayStart(lastFeedChange) })).filter((s) => s.purchasedKg > 0);
    if (!before.length) {
      kpis.feedStockKg = { status: feedStatus, comparison: noPrevious("No earlier stock level recorded") };
    } else {
      const prevByKey = new Map(before.map((s) => [s.feedKey, s]));
      const crossedDown = feedStock.filter((s) => (s.isLow || s.isOut) && !(prevByKey.get(s.feedKey)?.isLow) && prevByKey.has(s.feedKey));
      const recovered = feedStock.filter((s) => !s.isLow && prevByKey.get(s.feedKey)?.isLow);
      const diff = payload.feed.feedStockKg - before.reduce((sum, s) => sum + s.availableKg, 0);
      let tone = "neutral";
      let note = "";
      if (diff < 0 && crossedDown.length) {
        tone = "bad";
        note = `${crossedDown.map((s) => s.feedType).join(", ")} fell to the low-stock level`;
      } else if (diff > 0 && recovered.length) {
        tone = "good";
        note = `${recovered.map((s) => s.feedType).join(", ")} restocked above the low-stock level`;
      } else if (diff > 0) note = "Restocked";
      else if (diff < 0) note = "Used, still above the low-stock level";
      kpis.feedStockKg = {
        status: feedStatus,
        comparison: compare(payload.feed.feedStockKg, before.reduce((sum, s) => sum + s.availableKg, 0), {
          unit: "kg",
          betterWhen: "context",
          tone,
          period: { kind: "day", day: addDays(lastFeedChange, -1) },
          basis: "Stock before the latest feed record",
          note,
        }),
      };
    }
  }

  if (canSeeFinancials) {
    const [salesCur, salesPrev, salesBefore, expCur, expPrev, expBefore] = await Promise.all([
      sumBetween(SalesRecord, "dateOfSale", "grandTotal", periods.current.start, periods.current.end),
      sumBetween(SalesRecord, "dateOfSale", "grandTotal", periods.previous.start, periods.previous.end),
      SalesRecord.countDocuments({ isArchived: false, dateOfSale: { $lt: dayStart(periods.current.start) } }),
      sumBetween(ExpenseRecord, "date", "amount", periods.current.start, periods.current.end),
      sumBetween(ExpenseRecord, "date", "amount", periods.previous.start, periods.previous.end),
      ExpenseRecord.countDocuments({ isArchived: false, date: { $lt: dayStart(periods.current.start) } }),
    ]);
    const basis = "This month so far vs the same days last month";
    const farmStart = flocks.map(flockStartDay).filter(Boolean).sort()[0] || "";
    const farmRunning = Boolean(farmStart) && farmStart <= periods.previous.end;
    const zeroNote = (row, what) => (row.count ? "" : `No ${what} recorded in the previous period`);
    kpis.salesRevenue = {
      status: NEUTRAL(),
      comparison: salesBefore || farmRunning
        ? compare(salesCur.total, salesPrev.total, { unit: "peso", betterWhen: "higher", period: periodLabel, basis, note: zeroNote(salesPrev, "sales") })
        : noPrevious("No sales history yet"),
    };
    kpis.totalExpenses = {
      status: NEUTRAL(),
      comparison: expBefore || farmRunning
        ? compare(expCur.total, expPrev.total, { unit: "peso", betterWhen: "lower", period: periodLabel, basis, note: zeroNote(expPrev, "expenses") })
        : noPrevious("No expense history yet"),
    };
    const netCur = salesCur.total - expCur.total;
    const netPrev = salesPrev.total - expPrev.total;
    kpis.netProfitLoss = {
      status:
        payload.financials.netProfitLoss < 0
          ? status("warning", "WARNING", "Net loss overall")
          : status("normal", "NORMAL", "Net profit overall"),
      comparison:
        salesBefore || expBefore || farmRunning
          ? compare(netCur, netPrev, {
              unit: "peso",
              betterWhen: "higher",
              period: periodLabel,
              basis: "Net (sales − expenses) this month so far vs the same days last month",
              pctAllowed: netCur > 0 && netPrev > 0,
              note: salesPrev.count || expPrev.count ? "" : "No sales or expenses recorded in the previous period",
            })
          : noPrevious("No sales or expense history yet"),
    };
  }

  kpis.meta = { today, yesterday, timezone: "Asia/Manila", currentPeriod: periods.current, previousPeriod: periods.previous };
  return kpis;
}
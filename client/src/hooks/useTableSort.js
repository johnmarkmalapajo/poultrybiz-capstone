import { useState } from "react";

// useTableSort — generic sortable-column behavior for any table.
// Clicking a column cycles: default -> ascending -> descending -> default.
// No separate "Sort" button; the header itself is the control.
//
// Usage:
//   const { sortColumn, sortDirection, cycleSort, sortData } = useTableSort();
//   const rows = sortData(filteredRows, (row, col) => row[col]);
//   <th onClick={() => cycleSort("title")}>{sortIndicator("title", sortColumn, sortDirection)} Title</th>
export function useTableSort() {
  const [sortColumn, setSortColumn] = useState(null);
  const [sortDirection, setSortDirection] = useState(null); // "asc" | "desc" | null

  const cycleSort = (column) => {
    if (sortColumn !== column) {
      setSortColumn(column);
      setSortDirection("asc");
    } else if (sortDirection === "asc") {
      setSortDirection("desc");
    } else if (sortDirection === "desc") {
      setSortColumn(null);
      setSortDirection(null);
    } else {
      setSortDirection("asc");
    }
  };

  // accessor(row, column) -> the comparable value for that row/column.
  // Never mutates the input array. Never drops rows — only reorders them,
  // so it's always safe to apply after search/filter without losing data.
  const sortData = (data, accessor) => {
    if (!sortColumn || !sortDirection || !data?.length) return data || [];
    const copy = [...data];
    copy.sort((a, b) => {
      const av = accessor(a, sortColumn);
      const bv = accessor(b, sortColumn);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      let cmp;
      if (typeof av === "number" && typeof bv === "number") {
        cmp = av - bv;
      } else {
        cmp = String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: "base" });
      }
      return sortDirection === "asc" ? cmp : -cmp;
    });
    return copy;
  };

  return { sortColumn, sortDirection, cycleSort, sortData };
}

// Small text indicator for a sortable header — "" (not sorted), "▲" (asc),
// "▼" (desc). Kept as plain text (not an icon component) so it's trivial
// to drop into any existing <th> without a new dependency.
export function sortIndicator(column, sortColumn, sortDirection) {
  if (column !== sortColumn) return "";
  return sortDirection === "asc" ? " ▲" : sortDirection === "desc" ? " ▼" : "";
}
// ── Batch ID order (shared by every Batch ID dropdown / filter) ───────────
// Batch IDs are generated as F-001, F-002, … (server flockController
// generateBatchId: highest number + 1), so the number IS the batch's
// creation sequence. Options are listed oldest -> newest:
//   * same prefix ("F-", "BATCH-", …): by the number, numerically
//     (F-2 before F-10 -- never the text order F-10, F-2);
//   * different formats (e.g. older hand-typed IDs): by the flock's
//     creation date when the flock list is given, otherwise by prefix;
//   * no number at all: by creation date when known, then text.
// Only the order changes -- the IDs themselves are never altered.
const BATCH_ID_PARTS = /^(.*?)(\d+)\s*$/;
const batchIdParts = (id) => {
  const text = String(id ?? "").trim();
  const m = text.match(BATCH_ID_PARTS);
  return m ? { prefix: m[1].toUpperCase(), seq: Number(m[2]), text } : { prefix: text.toUpperCase(), seq: null, text };
};
const naturalCompare = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

export function compareBatchIds(a, b, createdAtById = null) {
  const pa = batchIdParts(a);
  const pb = batchIdParts(b);
  if (pa.seq != null && pb.seq != null && pa.prefix === pb.prefix && pa.seq !== pb.seq) {
    return pa.seq - pb.seq;
  }
  const ta = createdAtById?.get(pa.text);
  const tb = createdAtById?.get(pb.text);
  if (ta != null && tb != null && ta !== tb) return ta - tb;
  return naturalCompare(pa.text, pb.text);
}

// Unique, non-empty Batch IDs in that order. `flocks` (optional) is the
// Flock Profile list ({ batchId, createdAt }), used only to order IDs of
// different formats by when their batch was created.
export function sortBatchIds(ids, flocks = null) {
  let createdAtById = null;
  if (Array.isArray(flocks) && flocks.length) {
    createdAtById = new Map();
    for (const f of flocks) {
      const t = f?.batchId && f.createdAt ? new Date(f.createdAt).getTime() : NaN;
      if (!Number.isNaN(t)) createdAtById.set(String(f.batchId).trim(), t);
    }
  }
  const unique = [...new Set((ids || []).filter(Boolean).map((id) => String(id)))];
  return unique.sort((a, b) => compareBatchIds(a, b, createdAtById));
}
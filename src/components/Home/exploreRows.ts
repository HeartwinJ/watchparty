/** Explore rows on the client (pure): de-duplication across rows and paging */

/** A row keeps its repeats rather than shrinking below this many titles */
export const ROW_MIN_ITEMS = 8;

/**
 * Leaves out titles an earlier row already shows (rows are in order on the page), unless that would leave a row
 * with fewer than ROW_MIN_ITEMS. Rows that aren't loaded yet are left as they are; loaded empty rows are dropped.
 */
export function dedupeRows(rows: ExploreRow[]): ExploreRow[] {
  const shown = new Set<string>();
  const out: ExploreRow[] = [];
  for (const row of rows) {
    if (row.items === null) {
      out.push(row);
      continue;
    }
    const fresh = row.items.filter((i) => !shown.has(i.id));
    const items =
      fresh.length >= ROW_MIN_ITEMS && fresh.length < row.items.length
        ? fresh
        : row.items;
    items.forEach((i) => shown.add(i.id));
    if (items.length) {
      out.push(items === row.items ? row : { ...row, items });
    }
  }
  return out;
}

/** A row with its next page added (titles it already has are skipped) */
export function appendPage(row: ExploreRow, page: ExploreRowPage): ExploreRow {
  const have = new Set((row.items ?? []).map((i) => i.id));
  return {
    ...row,
    items: [...(row.items ?? []), ...page.items.filter((i) => !have.has(i.id))],
    next: page.next,
  };
}

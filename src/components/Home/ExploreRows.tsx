import React, { useCallback, useEffect, useRef, useState } from "react";
import { fetchExploreRow } from "../../api/explore";
import { appendPage, dedupeRows } from "./exploreRows";
import { Row, SkeletonCards, useInView } from "./Row";
import { TitleCard, type CardTitle } from "./TitleCard";

/**
 * Explore's rows under Home's own rows: the ones GET /explore sent with items show right away, the others load as
 * they come near the viewport, and every row loads its next page near its end. Titles an earlier row shows are left
 * out (dedupeRows); empty rows and rows that fail to load are hidden.
 */
export const ExploreRows = ({
  rows: initial,
  onOpen,
}: {
  rows: ExploreRow[];
  onOpen: (title: CardTitle) => void;
}) => {
  const [rows, setRows] = useState(initial);
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const loading = useRef(new Set<string>());

  useEffect(() => setRows(initial), [initial]);

  const load = useCallback((row: ExploreRow) => {
    if (row.next === null || loading.current.has(row.id)) {
      return;
    }
    loading.current.add(row.id);
    fetchExploreRow(row.id, row.next)
      .then((page) =>
        setRows((prev) =>
          prev.map((r) => (r.id === row.id ? appendPage(r, page) : r)),
        ),
      )
      .catch((e) => {
        console.warn("[explore]", e);
        // A row that never loaded is hidden; one that did just stops growing
        if (row.items === null) {
          setFailed((prev) => new Set(prev).add(row.id));
        } else {
          setRows((prev) =>
            prev.map((r) => (r.id === row.id ? { ...r, next: null } : r)),
          );
        }
      })
      .finally(() => loading.current.delete(row.id));
  }, []);

  return (
    <>
      {dedupeRows(rows.filter((r) => !failed.has(r.id))).map((row) => (
        <ExploreRowView key={row.id} row={row} onLoad={load} onOpen={onOpen} />
      ))}
    </>
  );
};

const ExploreRowView = ({
  row,
  onLoad,
  onOpen,
}: {
  row: ExploreRow;
  onLoad: (row: ExploreRow) => void;
  onOpen: (title: CardTitle) => void;
}) => {
  const [ref, inView] = useInView<HTMLElement>("400px");
  useEffect(() => {
    if (inView && row.items === null) {
      onLoad(row);
    }
  }, [inView, row, onLoad]);
  return (
    <Row
      id={`row-${row.id.replace(/[^a-z0-9-]/gi, "-")}`}
      title={row.title}
      sectionRef={ref}
      onNearEnd={row.items && row.next !== null ? () => onLoad(row) : undefined}
    >
      {row.items === null ? (
        <SkeletonCards count={8} />
      ) : (
        row.items.map((item) => (
          <TitleCard key={item.id} title={item} onOpen={onOpen} />
        ))
      )}
    </Row>
  );
};

import React, { useEffect, useMemo, useState } from "react";
import { Button, Loader } from "@mantine/core";
import { IconLink, IconPlayerPlayFilled } from "@tabler/icons-react";
import {
  createDebouncedSearch,
  searchTitles,
  type SearchResults as Results,
  type TitleRef,
} from "../../api/addons";
import { parseSearchInput } from "../../utils/searchInput";
import { TitleCard, type CardTitle } from "./TitleCard";
import rows from "./Rows.module.css";
import styles from "./Home.module.css";

type Load =
  | { status: "idle" }
  | { status: "loading"; q: string }
  | { status: "error"; q: string }
  | { status: "ready"; q: string; results: Results };

const GROUPS: { key: keyof Results; label: string }[] = [
  { key: "movies", label: "Movies" },
  { key: "series", label: "Series" },
  { key: "anime", label: "Anime" },
];

const asCard = (t: TitleRef): CardTitle => ({
  id: t.id,
  kind: t.kind,
  type: t.type,
  name: t.name,
  year: t.year,
  poster: t.poster,
});

/**
 * What Home shows while the top bar's search has something in it: a pasted link gets "Watch this link" (a room
 * playing it); anything else searches titles (/addon/search, debounced) in Movies / Series / Anime.
 */
export const SearchResults = ({
  value,
  onOpen,
  onWatchLink,
  startingLink,
}: {
  value: string;
  onOpen: (title: CardTitle) => void;
  onWatchLink: (url: string) => void;
  startingLink: boolean;
}) => {
  const input = parseSearchInput(value);
  const [load, setLoad] = useState<Load>({ status: "idle" });
  const search = useMemo(() => createDebouncedSearch(searchTitles, 300), []);
  const q = input.kind === "query" ? input.q : "";

  useEffect(() => {
    if (!q) {
      search.cancel();
      setLoad({ status: "idle" });
      return;
    }
    setLoad((prev) =>
      prev.status === "ready" ? prev : { status: "loading", q },
    );
    search.run(
      q,
      (results) => setLoad({ status: "ready", q, results }),
      () => setLoad({ status: "error", q }),
    );
  }, [q, search]);
  useEffect(() => () => search.cancel(), [search]);

  if (input.kind === "link") {
    return (
      <section className={styles.results} aria-label="Pasted link">
        <div className={styles.linkCard}>
          <span className={styles.linkIcon} aria-hidden="true">
            <IconLink size={20} />
          </span>
          <div className={styles.linkInfo}>
            <strong>Watch this link</strong>
            <span className={styles.linkUrl}>
              {input.label && (
                <span className={styles.badge}>{input.label}</span>
              )}
              {input.url}
            </span>
          </div>
          <Button
            leftSection={<IconPlayerPlayFilled size={16} />}
            loading={startingLink}
            onClick={() => onWatchLink(input.url)}
          >
            Watch
          </Button>
        </div>
        <p className={styles.hint}>
          Opens a room playing it. YouTube, HLS, DASH and video files work.
        </p>
      </section>
    );
  }

  if (input.kind === "empty") {
    return (
      <section className={styles.results} aria-live="polite">
        <p className={styles.hint}>
          Keep typing to search movies, series and anime.
        </p>
      </section>
    );
  }

  const results = load.status === "ready" ? load.results : null;
  const total = results
    ? GROUPS.reduce((n, g) => n + results[g.key].length, 0)
    : 0;
  return (
    <section
      className={styles.results}
      aria-label={`Results for ${q}`}
      aria-busy={load.status === "loading"}
    >
      {load.status === "loading" && (
        <div className={styles.hint} role="status">
          <Loader size="xs" /> Searching…
        </div>
      )}
      {load.status === "error" && (
        <p className={styles.hint} role="alert">
          Search isn't working right now. Try again in a moment.
        </p>
      )}
      {results && total === 0 && (
        <p className={styles.hint} role="status">
          Nothing found for “{load.status === "ready" ? load.q : q}”.
        </p>
      )}
      {results &&
        GROUPS.filter((g) => results[g.key].length).map((g) => (
          <div key={g.key} className={styles.resultGroup}>
            <h2>{g.label}</h2>
            <ul className={rows.grid}>
              {results[g.key].map((t) => (
                <TitleCard key={t.id} title={asCard(t)} onOpen={onOpen} grid />
              ))}
            </ul>
          </div>
        ))}
    </section>
  );
};

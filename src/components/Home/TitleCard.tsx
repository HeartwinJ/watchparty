import React, { useState } from "react";
import { IconStarFilled } from "@tabler/icons-react";
import { avatarColor } from "../Avatar/avatar";
import styles from "./Rows.module.css";

/** A title Home can show: an Explore item or a search result */
export type CardTitle = Pick<
  ExploreItem,
  "id" | "kind" | "type" | "name" | "year" | "poster"
> &
  Partial<Pick<ExploreItem, "rating" | "genres">>;

const KIND_LABEL: Record<ExploreItem["kind"], string> = {
  movie: "Movie",
  series: "Series",
  anime: "Anime",
};

/** "2021 · Anime · 7.4" for screen readers and the card's second line */
export function titleFacts(t: CardTitle): string[] {
  return [
    t.year ? String(t.year) : null,
    KIND_LABEL[t.kind] ?? null,
    t.rating ? t.rating.toFixed(1) : null,
  ].filter((x): x is string => x !== null);
}

/** A poster (lazy) or, when there is none or it fails, the title's initial on a colour from its id */
export const Poster = ({
  src,
  name,
  seed,
  className,
}: {
  src: string | null;
  name: string;
  seed: string;
  className?: string;
}) => {
  const [failed, setFailed] = useState(false);
  return (
    <span
      className={`${styles.poster} ${className ?? ""}`}
      style={{ "--g": avatarColor(seed) } as React.CSSProperties}
      aria-hidden="true"
    >
      {src && !failed ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className={styles.initial}>
          {name.trim().charAt(0).toUpperCase() || "?"}
        </span>
      )}
    </span>
  );
};

/** A poster card in an Explore row or the search results; opens the title's details */
export const TitleCard = ({
  title,
  onOpen,
  grid = false,
}: {
  title: CardTitle;
  onOpen: (title: CardTitle) => void;
  /** In a wrapping grid (search results) instead of a row */
  grid?: boolean;
}) => {
  const facts = titleFacts(title);
  return (
    <li className={grid ? styles.gridItem : styles.posterItem}>
      <button
        type="button"
        className={styles.titleCard}
        onClick={() => onOpen(title)}
        aria-label={`${title.name}, ${facts.join(", ")}`}
      >
        <Poster src={title.poster} name={title.name} seed={title.id} />
        <span className={styles.titleName}>{title.name}</span>
        <span className={styles.titleFacts}>
          {title.year && <span>{title.year}</span>}
          {title.rating ? (
            <span className={styles.rating}>
              <IconStarFilled size={10} aria-hidden="true" />
              {title.rating.toFixed(1)}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
};

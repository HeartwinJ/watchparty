import React, { useEffect, useRef, useState } from "react";
import { Button } from "@mantine/core";
import {
  IconBookmark,
  IconBookmarkFilled,
  IconChevronLeft,
  IconChevronRight,
  IconInfoCircle,
  IconPlayerPlayFilled,
  IconStarFilled,
} from "@tabler/icons-react";
import { getMeta } from "../../api/addons";
import {
  HERO_INTERVAL_MS,
  shouldAutoAdvance,
  swipeDirection,
  wrapIndex,
} from "./carousel";
import type { WatchLater } from "../../utils/watchLaterList";
import styles from "./Hero.module.css";

type Art = Pick<ExploreHeroItem, "background" | "logo" | "description">;

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(
    () =>
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

function useTabHidden() {
  const [hidden, setHidden] = useState(
    () => document.visibilityState === "hidden",
  );
  useEffect(() => {
    const on = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return hidden;
}

/**
 * Home's hero: five taste picks (GET /explore's `hero`) with their background art, logo (or name), year, genres,
 * rating and a short description, and Watch / Watch later / More info. Moves on every 8 s, except while the pointer
 * or keyboard focus is in it, under prefers-reduced-motion or in a hidden tab; swipes on touch screens; dots and
 * arrows to pick a slide. Missing art comes from /addon/meta, only for the slide on screen and the next one.
 */
export const HeroCarousel = ({
  items,
  onWatch,
  onMoreInfo,
  watchLater,
}: {
  /** null while loading */
  items: ExploreHeroItem[] | null;
  onWatch: (item: ExploreHeroItem) => void;
  onMoreInfo: (item: ExploreHeroItem) => void;
  watchLater: WatchLater;
}) => {
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [art, setArt] = useState<Record<string, Art>>({});
  const asked = useRef(new Set<string>());
  const touch = useRef<{ x: number; y: number } | null>(null);
  const reducedMotion = usePrefersReducedMotion();
  const hidden = useTabHidden();
  const count = items?.length ?? 0;
  const current = items && count ? items[wrapIndex(index, count)] : null;

  const auto = shouldAutoAdvance({
    count,
    paused: hovered || focused,
    reducedMotion,
    hidden,
  });
  useEffect(() => {
    if (!auto) {
      return;
    }
    const t = setTimeout(
      () => setIndex((i) => wrapIndex(i + 1, count)),
      HERO_INTERVAL_MS,
    );
    return () => clearTimeout(t);
  }, [auto, index, count]);

  // Art the list didn't have: the slide on screen and the next one
  useEffect(() => {
    if (!items || !count) {
      return;
    }
    for (const item of [
      items[wrapIndex(index, count)],
      items[wrapIndex(index + 1, count)],
    ]) {
      if ((item.background && item.logo) || asked.current.has(item.id)) {
        continue;
      }
      asked.current.add(item.id);
      getMeta(item.kind, item.id)
        .then((m) =>
          setArt((prev) => ({
            ...prev,
            [item.id]: {
              background: m.background || null,
              logo: m.logo || null,
              description: m.description || null,
            },
          })),
        )
        .catch(() => {});
    }
  }, [items, index, count]);

  if (items === null) {
    return (
      <section
        className={styles.hero}
        aria-label="Picks for you"
        aria-busy="true"
      >
        <div className={styles.skeleton} />
      </section>
    );
  }
  if (!current) {
    return null;
  }

  const extra = art[current.id];
  const background = current.background || extra?.background || null;
  const logo = current.logo || extra?.logo || null;
  const description = current.description || extra?.description || null;
  const go = (to: number) => setIndex(wrapIndex(to, count));
  const saved = watchLater.available && watchLater.has(current.id);
  const facts = [
    current.year ? String(current.year) : null,
    current.genres.slice(0, 3).join(", ") || null,
  ].filter(Boolean);

  return (
    <section
      className={styles.hero}
      aria-roledescription="carousel"
      aria-label="Picks for you"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
      onTouchStart={(e) => {
        const t = e.touches[0];
        touch.current = t ? { x: t.clientX, y: t.clientY } : null;
      }}
      onTouchEnd={(e) => {
        const start = touch.current;
        const t = e.changedTouches[0];
        touch.current = null;
        if (start && t) {
          const dir = swipeDirection(t.clientX - start.x, t.clientY - start.y);
          if (dir) {
            go(index + dir);
          }
        }
      }}
    >
      <div
        key={current.id}
        className={styles.slide}
        role="group"
        aria-roledescription="slide"
        aria-label={`${wrapIndex(index, count) + 1} of ${count}: ${current.name}`}
      >
        <div className={styles.art} aria-hidden="true">
          {background && (
            <img
              className={styles.backdrop}
              src={background}
              alt=""
              referrerPolicy="no-referrer"
            />
          )}
          <div className={styles.scrim} />
        </div>
        <div className={styles.content}>
          {logo ? (
            <h2 className={styles.logoHeading}>
              <img
                className={styles.logo}
                src={logo}
                alt={current.name}
                referrerPolicy="no-referrer"
              />
            </h2>
          ) : (
            <h2 className={styles.name}>{current.name}</h2>
          )}
          <div className={styles.facts}>
            {facts.map((f) => (
              <span key={f}>{f}</span>
            ))}
            {current.rating ? (
              <span className={styles.rating}>
                <IconStarFilled size={12} aria-hidden="true" />
                {current.rating.toFixed(1)}
              </span>
            ) : null}
          </div>
          {description && <p className={styles.description}>{description}</p>}
          <div className={styles.actions}>
            <Button
              size="md"
              leftSection={<IconPlayerPlayFilled size={16} />}
              onClick={() => onWatch(current)}
              aria-label={`Watch ${current.name}`}
            >
              Watch
            </Button>
            {watchLater.available && (
              <Button
                size="md"
                variant="default"
                leftSection={
                  saved ? (
                    <IconBookmarkFilled size={16} />
                  ) : (
                    <IconBookmark size={16} />
                  )
                }
                onClick={() => watchLater.toggle(current)}
                aria-pressed={saved}
                aria-label={`Watch later: ${current.name}`}
              >
                Watch later
              </Button>
            )}
            <Button
              size="md"
              variant="default"
              leftSection={<IconInfoCircle size={16} />}
              onClick={() => onMoreInfo(current)}
              aria-label={`More info about ${current.name}`}
            >
              More info
            </Button>
          </div>
        </div>
      </div>
      {count > 1 && (
        <>
          <button
            type="button"
            className={`${styles.arrow} ${styles.prev}`}
            onClick={() => go(index - 1)}
            aria-label="Previous pick"
          >
            <IconChevronLeft size={22} />
          </button>
          <button
            type="button"
            className={`${styles.arrow} ${styles.next}`}
            onClick={() => go(index + 1)}
            aria-label="Next pick"
          >
            <IconChevronRight size={22} />
          </button>
          <div className={styles.dots}>
            {items.map((item, i) => (
              <button
                key={item.id}
                type="button"
                className={styles.dot}
                aria-label={`Show ${item.name}`}
                aria-current={
                  i === wrapIndex(index, count) ? "true" : undefined
                }
                onClick={() => go(i)}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
};

import React, { useCallback, useEffect, useRef, useState } from "react";
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import styles from "./Rows.module.css";

/** True once the element is within `rootMargin` of the viewport (always true without IntersectionObserver) */
export function useInView<T extends Element>(
  rootMargin = "300px",
): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    const el = ref.current;
    if (inView || !el) {
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [inView, rootMargin]);
  return [ref, inView];
}

/** How close (px) to the end of a row its next page loads */
const NEAR_END_PX = 600;

/**
 * One of Home's horizontal rows: a heading, a list that scrolls sideways with snap points (swipe on touch, arrow
 * buttons on desktop, the page itself never scrolls sideways), and `onNearEnd` to load more.
 */
export const Row = ({
  id,
  title,
  meta,
  children,
  onNearEnd,
  className,
  sectionRef,
}: {
  id: string;
  title: React.ReactNode;
  /** Beside the heading: "2 of 3 rooms" */
  meta?: React.ReactNode;
  children: React.ReactNode;
  onNearEnd?: () => void;
  className?: string;
  sectionRef?: React.Ref<HTMLElement>;
}) => {
  const listRef = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  const headingId = `${id}-title`;

  const update = useCallback(() => {
    const el = listRef.current;
    if (!el) {
      return;
    }
    const start = el.scrollLeft <= 4;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
    setEdges((prev) =>
      prev.start === start && prev.end === end ? prev : { start, end },
    );
    if (
      onNearEnd &&
      el.scrollLeft + el.clientWidth >= el.scrollWidth - NEAR_END_PX
    ) {
      onNearEnd();
    }
  }, [onNearEnd]);

  useEffect(() => {
    update();
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      return;
    }
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [update, children]);

  const scroll = (dir: 1 | -1) => {
    const el = listRef.current;
    el?.scrollBy?.({ left: dir * el.clientWidth * 0.85, behavior: "smooth" });
  };

  return (
    <section
      ref={sectionRef}
      id={id}
      aria-labelledby={headingId}
      className={`${styles.rowSection} ${className ?? ""}`}
    >
      <div className={styles.rowHead}>
        <h2 id={headingId}>{title}</h2>
        {meta && <span className={styles.rowMeta}>{meta}</span>}
      </div>
      <div className={styles.rowBody}>
        <button
          type="button"
          className={`${styles.arrow} ${styles.arrowPrev}`}
          onClick={() => scroll(-1)}
          hidden={edges.start}
          aria-hidden="true"
          tabIndex={-1}
        >
          <IconChevronLeft size={22} />
        </button>
        <ul
          ref={listRef}
          className={styles.row}
          onScroll={update}
          aria-label={typeof title === "string" ? title : undefined}
        >
          {children}
        </ul>
        <button
          type="button"
          className={`${styles.arrow} ${styles.arrowNext}`}
          onClick={() => scroll(1)}
          hidden={edges.end}
          aria-hidden="true"
          tabIndex={-1}
        >
          <IconChevronRight size={22} />
        </button>
      </div>
    </section>
  );
};

/** Placeholders while a row loads */
export const SkeletonCards = ({
  count = 6,
  wide = false,
}: {
  count?: number;
  wide?: boolean;
}) => (
  <>
    {Array.from({ length: count }, (_, i) => (
      <li
        key={i}
        className={wide ? styles.wideItem : styles.posterItem}
        aria-hidden="true"
      >
        <span className={wide ? styles.skeletonWide : styles.skeletonPoster} />
      </li>
    ))}
  </>
);

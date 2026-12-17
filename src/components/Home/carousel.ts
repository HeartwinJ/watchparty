/** The hero carousel's timing and gestures (pure) */

/** Auto-advance interval */
export const HERO_INTERVAL_MS = 8000;
/** Horizontal travel (px) that counts as a swipe */
export const SWIPE_MIN_PX = 40;

export const wrapIndex = (i: number, count: number) =>
  count > 0 ? ((i % count) + count) % count : 0;

/**
 * Whether the carousel moves on by itself: more than one slide, not paused (hover or keyboard focus inside it), no
 * reduced-motion preference and a visible tab.
 */
export function shouldAutoAdvance(s: {
  count: number;
  paused: boolean;
  reducedMotion: boolean;
  hidden: boolean;
}): boolean {
  return s.count > 1 && !s.paused && !s.reducedMotion && !s.hidden;
}

/** A touch gesture: 1 (next) for a swipe left, -1 (previous) for a swipe right, 0 for a tap or a vertical scroll */
export function swipeDirection(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.2) {
    return 0;
  }
  return dx < 0 ? 1 : -1;
}

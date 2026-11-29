// Mid-play stall detection for the <video>: drives `state.buffering` (the buffering spinner, the sync status, the
// drift controller backing off and the ready check). Browsers often report a stall late or not at all (Chromium
// estimates `buffered` from the bytes downloaded for plain `src=` playback, so the picture can freeze for a second or
// two before `waiting` fires), so a playhead that stops moving counts too.

/** How often usePlayer samples the <video> */
export const STALL_POLL_MS = 250;
/** `waiting` or no data at the playhead must last this long before it counts, so short hiccups don't flash it */
export const WAITING_DELAY_MS = 400;
/** A playhead that hasn't moved for this long while it should play counts as stalled, whatever the browser says */
export const FROZEN_MS = 600;
/** Movement smaller than this (seconds) is noise */
const MOVE_EPSILON = 0.001;

export interface StallSample {
  /** The room plays and so does the element (not paused or ended) */
  shouldPlay: boolean;
  /** The element fired `waiting` and hasn't recovered (`playing`/`canplay`) yet */
  waiting: boolean;
  /** readyState under HAVE_FUTURE_DATA: nothing to play from the playhead */
  noData: boolean;
  /** currentTime */
  time: number;
  /**
   * Whether a frozen playhead counts: off while the first load, in hidden tabs, at speed 0, right at the end and for
   * screen/file shares (their MediaStream clock doesn't say anything about frames)
   */
  watchTime: boolean;
}

/** Turns samples of the <video> into "is buffering" (pure; `now` in ms) */
export class StallDetector {
  private stallSince: number | null = null;
  private lastTime: number | null = null;
  private movedAt = 0;

  update(sample: StallSample, now: number): boolean {
    if (!sample.shouldPlay) {
      this.reset();
      return false;
    }
    if (
      this.lastTime === null ||
      Math.abs(sample.time - this.lastTime) > MOVE_EPSILON
    ) {
      // Moving (or a seek): the frozen clock starts over
      this.lastTime = sample.time;
      this.movedAt = now;
    }
    const frozen = sample.watchTime && now - this.movedAt >= FROZEN_MS;
    if (sample.waiting || sample.noData) {
      this.stallSince ??= now;
    } else {
      this.stallSince = null;
    }
    const reported =
      this.stallSince !== null && now - this.stallSince >= WAITING_DELAY_MS;
    return reported || frozen;
  }

  reset() {
    this.stallSince = null;
    this.lastTime = null;
    this.movedAt = 0;
  }
}

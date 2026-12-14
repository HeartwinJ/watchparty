// The skip tracker shared by SponsorBlock (YouTube, sponsorBlock.ts) and episode segments (intros/recaps/credits of
// catalog episodes, episodeSegments.ts): the current video's segments, which were skipped a moment ago and which
// someone chose to watch. Pure and in memory only.

/** A second report of the same segment within this time is the other viewers reaching it too (ms) */
export const SEGMENT_SKIP_COOLDOWN_MS = 5000;

/** What REC:sponsorSegments / REC:episodeSegments carry */
export interface SegmentsSnapshot<S> {
  video: string;
  segments: S[];
  unskipped: string[];
}

/**
 * The current video's segments and what happened to them: which were skipped a moment ago (so the other viewers'
 * reports don't skip twice) and which someone chose to watch (never skipped again for this video). `idOf` names a
 * segment (SponsorBlock's UUID, an episode segment's id).
 */
export class SegmentSkipTracker<S extends { start: number; end: number }> {
  protected video: string | null = null;
  protected segments: S[] = [];
  private unskipped = new Set<string>();
  private recent = new Map<string, number>();
  private idOf: (s: S) => string;

  constructor(idOf: (s: S) => string) {
    this.idOf = idOf;
  }

  /** A host change: forget everything and wait for `video`'s segments */
  reset(video: string | null) {
    this.video = video;
    this.segments = [];
    this.unskipped.clear();
    this.recent.clear();
  }

  /** Segments arrived for `video`. False when the room has moved on to another video. */
  load(video: string | null, segments: S[]): boolean {
    if (video !== this.video) {
      return false;
    }
    this.segments = segments;
    return true;
  }

  get loaded(): boolean {
    return this.segments.length > 0;
  }

  /** The segment named `id`, if the current video has it */
  find(id: string): S | undefined {
    return this.segments.find((s) => this.idOf(s) === id);
  }

  /** REC:*Segments: null when the video has no segments (or they haven't arrived) */
  snapshot(): SegmentsSnapshot<S> | null {
    if (!this.video || !this.segments.length) {
      return null;
    }
    return {
      video: this.video,
      segments: this.segments,
      unskipped: [...this.unskipped],
    };
  }

  /**
   * A report that a player reached `id`: the segment to skip, or null (unknown, not `allowed`, chosen to watch, or
   * just skipped). `evenIfUnskipped`: someone asked for this skip by hand, so watching it earlier doesn't matter.
   */
  skipIf(
    id: string,
    allowed: (s: S) => boolean,
    now = Date.now(),
    evenIfUnskipped = false,
  ): S | null {
    const seg = this.find(id);
    if (
      !seg ||
      !allowed(seg) ||
      (this.unskipped.has(id) && !evenIfUnskipped) ||
      now - (this.recent.get(id) ?? -Infinity) < SEGMENT_SKIP_COOLDOWN_MS
    ) {
      return null;
    }
    this.recent.set(id, now);
    return seg;
  }

  /** Someone wants to watch `id` after all: the segment (to seek back to its start), or null if unknown */
  undo(id: string): S | null {
    const seg = this.find(id);
    if (!seg) {
      return null;
    }
    this.unskipped.add(id);
    return seg;
  }
}

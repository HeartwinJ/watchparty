// SponsorBlock (room setting `sponsorBlock`, see server/sponsorBlock.ts): which segments this player skips, what the
// seek bar marks, the settings' labels and the "Skipped sponsor" notice. Pure, so it's tested without a room.

/** Mirrors SPONSOR_CATEGORIES in server/sponsorBlock.ts, with the settings' labels */
export const SPONSOR_CATEGORY_LABELS: Record<SponsorCategory, string> = {
  sponsor: "Sponsors",
  selfpromo: "Self-promotion",
  interaction: "Like & subscribe reminders",
  intro: "Intros",
  outro: "Endcards & credits",
  preview: "Previews & recaps",
  hook: "Hooks & greetings",
  filler: "Filler & tangents",
  music_offtopic: "Non-music in music videos",
};

/** The notice's name for one skipped segment ("Skipped sponsor") */
const SKIPPED_NAMES: Record<SponsorCategory, string> = {
  sponsor: "sponsor",
  selfpromo: "self-promotion",
  interaction: "reminder",
  intro: "intro",
  outro: "endcard",
  preview: "preview",
  hook: "hook",
  filler: "filler",
  music_offtopic: "non-music part",
};

export const SPONSOR_CATEGORIES = Object.keys(
  SPONSOR_CATEGORY_LABELS,
) as SponsorCategory[];

/** Mirrors DEFAULT_SPONSOR_CATEGORIES in server/sponsorBlock.ts */
export const DEFAULT_SPONSOR_CATEGORIES: SponsorCategory[] = [
  "sponsor",
  "selfpromo",
  "interaction",
];

/** How long the "Skipped sponsor · Undo" notice stays up */
export const SPONSOR_SKIP_NOTICE_MS = 8000;
/** Don't report the same segment again within this time (the server ignores repeats anyway) */
export const SPONSOR_REPORT_COOLDOWN_MS = 3000;
/** Closer than this to a segment's end, playing on is as good as skipping */
const END_SLACK_SEC = 0.75;

/** The segments the room skips for the current video: enabled categories, minus the ones someone chose to watch */
export function activeSponsorSegments(
  info: SponsorSegmentsInfo | null,
  categories: readonly SponsorCategory[] | undefined,
  video: string,
): SponsorSegment[] {
  if (!info || info.video !== video || !categories?.length) {
    return [];
  }
  return info.segments.filter(
    (s) => categories.includes(s.category) && !info.unskipped.includes(s.uuid),
  );
}

/** The segment the player is in at `time` (seconds), if there's enough of it left to skip */
export function sponsorSegmentAt(
  segments: readonly SponsorSegment[],
  time: number,
): SponsorSegment | undefined {
  if (!Number.isFinite(time)) {
    return undefined;
  }
  return segments.find((s) => time >= s.start && time < s.end - END_SLACK_SEC);
}

/** "Skipped sponsor (0:32)" */
export function sponsorSkipText(info: SponsorSkipInfo): string {
  const seconds = Math.max(1, Math.round(info.end - info.start));
  const m = Math.floor(seconds / 60);
  const length = `${m}:${String(seconds % 60).padStart(2, "0")}`;
  return `Skipped ${SKIPPED_NAMES[info.category] ?? "segment"} (${length})`;
}

/** The settings summary: "Off", "Sponsors", "Sponsors, Intros and 2 more" */
export function describeSponsorCategories(
  categories: readonly SponsorCategory[] | undefined,
): string {
  const labels = SPONSOR_CATEGORIES.filter((c) => categories?.includes(c)).map(
    (c) => SPONSOR_CATEGORY_LABELS[c],
  );
  if (!labels.length) {
    return "off";
  }
  if (labels.length <= 2) {
    return labels.join(" and ").toLowerCase();
  }
  return `${labels.slice(0, 2).join(", ")} and ${labels.length - 2} more`.toLowerCase();
}

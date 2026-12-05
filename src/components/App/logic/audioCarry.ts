/**
 * Remembering the audio language a viewer picked for a show, so the next episode plays in it too (pure apart from the
 * storage it's given; useConvert applies it through decidePlayback's `preferLanguage`). Per device: a series from
 * AIOStreams is remembered by its show id in localStorage, plain links (no metadata, so we can't tell which show they
 * belong to) only for this page, from one link to the next. Movies are never remembered.
 */
import { normalizeLanguage } from "./playback";
import { showId } from "./subtitleCarry";

export const AUDIO_PREFS_KEY = "wp-audio-lang";
/** Shows remembered per device (the oldest are dropped) */
export const MAX_AUDIO_PREFS = 50;

/** One remembered choice: the show it's for (null = a plain link) and its language code from the file */
export interface AudioPref {
  show: string | null;
  lang: string;
}

type Stored = Record<string, { lang: string; at: number }>;

/** The key a video's choice is remembered under: its show, null for a plain link, undefined for a movie */
export function audioPrefShow(
  meta: VideoMeta | null,
): string | null | undefined {
  if (!meta) {
    return null;
  }
  return meta.type === "movie" ? undefined : (showId(meta) ?? undefined);
}

function readStored(storage: Storage | undefined): Stored {
  try {
    const raw = storage?.getItem(AUDIO_PREFS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Stored = {};
    for (const [show, v] of Object.entries(parsed)) {
      if (
        v &&
        typeof v === "object" &&
        typeof v.lang === "string" &&
        typeof v.at === "number"
      ) {
        out[show] = { lang: v.lang, at: v.at };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Remembers `lang` for the video with `meta`; returns the page's choice for the next plain link (or null when nothing
 * is remembered: a movie, or a track without a known language).
 */
export function rememberAudioLanguage(opts: {
  meta: VideoMeta | null;
  lang: string;
  storage: Storage | undefined;
  now: number;
}): AudioPref | null {
  const { meta, storage, now } = opts;
  const lang = normalizeLanguage(opts.lang);
  const show = audioPrefShow(meta);
  if (!lang || show === undefined) {
    return null;
  }
  if (show !== null) {
    const stored = readStored(storage);
    stored[show] = { lang, at: now };
    const kept = Object.entries(stored)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_AUDIO_PREFS);
    try {
      storage?.setItem(
        AUDIO_PREFS_KEY,
        JSON.stringify(Object.fromEntries(kept)),
      );
    } catch {
      // Not persisted (private mode or full): still kept for this page below
    }
  }
  return { show, lang };
}

/** The language to prefer for the video with `meta`: what was picked for its show, else the page's last plain link pick */
export function preferredAudioLanguage(opts: {
  meta: VideoMeta | null;
  /** The page's last choice (rememberAudioLanguage's result) */
  last: AudioPref | null;
  storage: Storage | undefined;
}): string | null {
  const { meta, last, storage } = opts;
  const show = audioPrefShow(meta);
  if (show === undefined) {
    return null;
  }
  if (show === null) {
    return last?.show === null ? last.lang : null;
  }
  return (
    readStored(storage)[show]?.lang ?? (last?.show === show ? last.lang : null)
  );
}

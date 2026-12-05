import { describe, expect, it } from "vitest";
import {
  AUDIO_PREFS_KEY,
  MAX_AUDIO_PREFS,
  audioPrefShow,
  preferredAudioLanguage,
  rememberAudioLanguage,
} from "./audioCarry";

const meta = (id: string, type = "series"): VideoMeta =>
  ({
    source: "aiostreams",
    type,
    id,
    imdbId: null,
    season: null,
    episode: null,
    title: "T",
    episodeTitle: null,
    poster: null,
    bingeGroup: null,
  }) as VideoMeta;

class MemStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}
const mem = () => new MemStorage() as unknown as Storage;

describe("audioPrefShow", () => {
  it("is the show for series and anime, null for plain links, undefined for movies", () => {
    expect(audioPrefShow(meta("tt1:2:3"))).toBe("tt1");
    expect(audioPrefShow(meta("kitsu:4:5", "anime"))).toBe("kitsu:4");
    expect(audioPrefShow(null)).toBeNull();
    expect(audioPrefShow(meta("tt1", "movie"))).toBeUndefined();
  });
});

describe("remember / prefer", () => {
  it("remembers per show and normalizes the code", () => {
    const storage = mem();
    const last = rememberAudioLanguage({
      meta: meta("tt1:1:1"),
      lang: "CHI",
      storage,
      now: 1,
    });
    expect(last).toEqual({ show: "tt1", lang: "zho" });
    expect(
      preferredAudioLanguage({ meta: meta("tt1:1:2"), last: null, storage }),
    ).toBe("zho");
    expect(
      preferredAudioLanguage({ meta: meta("tt2:1:2"), last, storage }),
    ).toBeNull();
    expect(
      preferredAudioLanguage({ meta: meta("tt1", "movie"), last, storage }),
    ).toBeNull();
    expect(preferredAudioLanguage({ meta: null, last, storage })).toBeNull();
  });

  it("ignores unknown languages and movies", () => {
    const storage = mem();
    for (const lang of ["und", "", "mul"]) {
      expect(
        rememberAudioLanguage({ meta: meta("tt1:1:1"), lang, storage, now: 1 }),
      ).toBeNull();
    }
    expect(
      rememberAudioLanguage({
        meta: meta("tt1", "movie"),
        lang: "eng",
        storage,
        now: 1,
      }),
    ).toBeNull();
    expect(storage.getItem(AUDIO_PREFS_KEY)).toBeNull();
  });

  it("keeps plain link picks in memory only", () => {
    const storage = mem();
    const last = rememberAudioLanguage({
      meta: null,
      lang: "jpn",
      storage,
      now: 1,
    });
    expect(last).toEqual({ show: null, lang: "jpn" });
    expect(storage.getItem(AUDIO_PREFS_KEY)).toBeNull();
    expect(preferredAudioLanguage({ meta: null, last, storage })).toBe("jpn");
  });

  it("falls back to the page's pick when storage fails", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    } as unknown as Storage;
    const last = rememberAudioLanguage({
      meta: meta("tt1:1:1"),
      lang: "ger",
      storage: broken,
      now: 1,
    });
    expect(
      preferredAudioLanguage({ meta: meta("tt1:1:2"), last, storage: broken }),
    ).toBe("deu");
    expect(
      preferredAudioLanguage({
        meta: meta("tt1:1:2"),
        last,
        storage: undefined,
      }),
    ).toBe("deu");
  });

  it("keeps the newest shows and survives junk in storage", () => {
    const storage = mem();
    storage.setItem(
      AUDIO_PREFS_KEY,
      JSON.stringify({ x: { lang: 1 }, y: null }),
    );
    for (let i = 0; i < MAX_AUDIO_PREFS + 5; i++) {
      rememberAudioLanguage({
        meta: meta(`tt${i}:1:1`),
        lang: "fre",
        storage,
        now: i,
      });
    }
    const stored = JSON.parse(storage.getItem(AUDIO_PREFS_KEY)!);
    expect(Object.keys(stored)).toHaveLength(MAX_AUDIO_PREFS);
    expect(stored.tt0).toBeUndefined();
    expect(stored[`tt${MAX_AUDIO_PREFS + 4}`]).toEqual({
      lang: "fra",
      at: MAX_AUDIO_PREFS + 4,
    });
    for (const raw of ["not json", "[1]", "null"]) {
      storage.setItem(AUDIO_PREFS_KEY, raw);
      expect(
        preferredAudioLanguage({ meta: meta("tt0:1:1"), last: null, storage }),
      ).toBeNull();
    }
  });
});

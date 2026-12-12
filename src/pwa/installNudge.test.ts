import { describe, expect, it } from "vitest";
import {
  NUDGE_KEY,
  NUDGE_SNOOZE_MS,
  decideInstallNudge,
  isIosSafari,
  readNudgeStore,
  writeNudgeStore,
  type NudgeInput,
} from "./installNudge";

const base: NudgeInput = {
  standalone: false,
  promptAvailable: true,
  iosSafari: false,
  stored: {},
  now: 1_000_000_000_000,
  room: null,
};

describe("decideInstallNudge", () => {
  it("offers the browser's prompt, or iOS instructions", () => {
    expect(decideInstallNudge(base)).toBe("prompt");
    expect(
      decideInstallNudge({ ...base, promptAvailable: false, iosSafari: true }),
    ).toBe("ios");
    expect(decideInstallNudge({ ...base, promptAvailable: false })).toBe(
      "none",
    );
  });

  it("never shows when installed", () => {
    expect(decideInstallNudge({ ...base, standalone: true })).toBe("none");
    expect(decideInstallNudge({ ...base, stored: { installed: true } })).toBe(
      "none",
    );
  });

  it("waits 30 days after Not now", () => {
    const dismissedAt = base.now - NUDGE_SNOOZE_MS + 1;
    expect(decideInstallNudge({ ...base, stored: { dismissedAt } })).toBe(
      "none",
    );
    expect(
      decideInstallNudge({
        ...base,
        stored: { dismissedAt: base.now - NUDGE_SNOOZE_MS },
      }),
    ).toBe("prompt");
  });

  it("never over a playing video or for a ghost", () => {
    expect(
      decideInstallNudge({ ...base, room: { playing: true, ghost: false } }),
    ).toBe("none");
    expect(
      decideInstallNudge({ ...base, room: { playing: false, ghost: true } }),
    ).toBe("none");
    expect(
      decideInstallNudge({ ...base, room: { playing: false, ghost: false } }),
    ).toBe("prompt");
  });
});

describe("isIosSafari", () => {
  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
  const ipad =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
  it("is Safari on iPhone and iPad", () => {
    expect(isIosSafari(iphone, 5)).toBe(true);
    expect(isIosSafari(ipad, 5)).toBe(true);
  });
  it("isn't desktop Safari, other iOS browsers or in-app views", () => {
    expect(isIosSafari(ipad, 0)).toBe(false);
    expect(
      isIosSafari(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1",
        5,
      ),
    ).toBe(false);
    expect(
      isIosSafari(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/121.0 Mobile/15E148 Safari/605.1.15",
        5,
      ),
    ).toBe(false);
    expect(
      isIosSafari(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0",
        5,
      ),
    ).toBe(false);
    expect(
      isIosSafari(
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
        5,
      ),
    ).toBe(false);
  });
});

describe("nudge storage", () => {
  it("round-trips and ignores junk", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    };
    expect(readNudgeStore(storage)).toEqual({});
    writeNudgeStore(storage, { dismissedAt: 5, installed: true });
    expect(readNudgeStore(storage)).toEqual({
      dismissedAt: 5,
      installed: true,
    });
    map.set(NUDGE_KEY, '{"dismissedAt":"x","installed":1}');
    expect(readNudgeStore(storage)).toEqual({});
    map.set(NUDGE_KEY, "not json");
    expect(readNudgeStore(storage)).toEqual({});
    map.set(NUDGE_KEY, "3");
    expect(readNudgeStore(storage)).toEqual({});
  });
  it("survives blocked storage", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readNudgeStore(blocked)).toEqual({});
    expect(() => writeNudgeStore(blocked, { installed: true })).not.toThrow();
  });
});

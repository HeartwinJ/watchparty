import { describe, expect, it } from "vitest";
import {
  introToPreload,
  sharesMediaCache,
  shouldStartPreload,
} from "./introPreload";

const intro = { start: 40, end: 130 };

describe("introPreload", () => {
  it("knows the browsers whose videos share their downloads", () => {
    const like = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36";
    expect(sharesMediaCache(`${like} Chrome/140.0 Safari/537.36`)).toBe(true);
    expect(sharesMediaCache(`${like} HeadlessChrome/140.0`)).toBe(true);
    expect(sharesMediaCache("Mozilla/5.0 Gecko/20100101 Firefox/140.0")).toBe(
      true,
    );
    expect(sharesMediaCache("Version/18.0 Safari/605.1.15")).toBe(false);
    // Chrome and Firefox on iOS are WebKit
    expect(sharesMediaCache("CriOS/140.0 Mobile Safari/604.1")).toBe(false);
    expect(sharesMediaCache("FxiOS/140.0 Mobile Safari/605.1.15")).toBe(false);
  });

  it("starts looking 25 s before the intro and lets go a little after its end", () => {
    expect(introToPreload([intro], 14)).toBeUndefined();
    expect(introToPreload([intro], 15)).toBe(intro);
    expect(introToPreload([intro], 134)).toBe(intro);
    expect(introToPreload([intro], 135)).toBeUndefined();
  });

  it("lets the player load first", () => {
    const ahead = (end: number) => [{ start: 0, end }];
    expect(shouldStartPreload(intro, 20, ahead(25))).toBe(false);
    expect(shouldStartPreload(intro, 20, ahead(28))).toBe(true);
    // Everything up to the intro is enough
    expect(shouldStartPreload(intro, 38, ahead(40))).toBe(true);
    expect(shouldStartPreload(intro, 41, ahead(41.2))).toBe(false);
    expect(shouldStartPreload(intro, 41, ahead(42))).toBe(true);
    // Already there, or already past it
    expect(
      shouldStartPreload(intro, 20, [...ahead(40), { start: 129, end: 140 }]),
    ).toBe(false);
    expect(shouldStartPreload(intro, 131, ahead(131))).toBe(false);
  });
});

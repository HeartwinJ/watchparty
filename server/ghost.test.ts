import { describe, expect, it } from "vitest";
import {
  GHOST_ALLOWED_EVENTS,
  isGhostConnection,
  parseGhostSpectate,
  wantsVisible,
} from "./ghost.ts";

describe("ghost spectate helpers", () => {
  it("parses GHOST_SPECTATE", () => {
    for (const v of [true, "true", "TRUE", " 1 ", "yes", "on"]) {
      expect(parseGhostSpectate(v)).toBe(true);
    }
    for (const v of [false, "", "false", "0", "no", undefined, 1]) {
      expect(parseGhostSpectate(v)).toBe(false);
    }
  });

  it("reads the visible flag from the handshake query", () => {
    expect(wantsVisible({ visible: "1" })).toBe(true);
    expect(wantsVisible({ visible: "true" })).toBe(true);
    expect(wantsVisible({ visible: "0" })).toBe(false);
    expect(wantsVisible({})).toBe(false);
    expect(wantsVisible(undefined)).toBe(false);
  });

  it("is a ghost only as the enabled platform owner, not hosting, not asking to be visible", () => {
    const base = {
      enabled: true,
      platformOwner: true,
      userId: "admin",
      hostUserId: "bob",
      visible: false,
    };
    expect(isGhostConnection(base)).toBe(true);
    expect(isGhostConnection({ ...base, hostUserId: null })).toBe(true);
    expect(isGhostConnection({ ...base, enabled: false })).toBe(false);
    expect(isGhostConnection({ ...base, platformOwner: false })).toBe(false);
    expect(isGhostConnection({ ...base, platformOwner: "true" })).toBe(false);
    expect(isGhostConnection({ ...base, visible: true })).toBe(false);
    expect(isGhostConnection({ ...base, hostUserId: "admin" })).toBe(false);
  });

  it("allows only reads", () => {
    expect([...GHOST_ALLOWED_EVENTS]).toEqual([
      "CMD:askHost",
      "CMD:historyList",
    ]);
  });
});

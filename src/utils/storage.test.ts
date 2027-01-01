import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { breakStorage } from "../test/browserFakes";
import { deviceStorage } from "./storage";

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("deviceStorage", () => {
  it("saves on the device", () => {
    expect(deviceStorage.getItem("name")).toBeNull();
    deviceStorage.setItem("name", "sam");
    expect(window.localStorage.getItem("name")).toBe("sam");
    expect(deviceStorage.getItem("name")).toBe("sam");
  });

  it("with storage full the new value counts while the page is open, not the old saved one", () => {
    deviceStorage.setItem("name", "sam");
    const saved = window.localStorage;
    const roomAgain = breakStorage("full");
    deviceStorage.setItem("name", "alex");
    expect(deviceStorage.getItem("name")).toBe("alex");
    expect(saved.getItem("name")).toBe("sam");
    // Room again: saved like before
    roomAgain();
    deviceStorage.setItem("name", "kim");
    expect(window.localStorage.getItem("name")).toBe("kim");
    expect(deviceStorage.getItem("name")).toBe("kim");
  });

  it("with storage blocked values last as long as the page", () => {
    breakStorage("blocked");
    expect(deviceStorage.getItem("blocked")).toBeNull();
    deviceStorage.setItem("blocked", "1");
    expect(deviceStorage.getItem("blocked")).toBe("1");
  });
});

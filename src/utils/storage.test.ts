import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceStorage } from "./storage";

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const refuse = (name: string) => () => {
  throw new DOMException("refused", name);
};

describe("deviceStorage", () => {
  it("saves on the device", () => {
    expect(deviceStorage.getItem("name")).toBeNull();
    deviceStorage.setItem("name", "sam");
    expect(window.localStorage.getItem("name")).toBe("sam");
    expect(deviceStorage.getItem("name")).toBe("sam");
  });

  it("with storage full the new value counts while the page is open, not the old saved one", () => {
    deviceStorage.setItem("name", "sam");
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(refuse("QuotaExceededError"));
    deviceStorage.setItem("name", "alex");
    expect(deviceStorage.getItem("name")).toBe("alex");
    // Room again: saved like before
    full.mockRestore();
    deviceStorage.setItem("name", "kim");
    expect(window.localStorage.getItem("name")).toBe("kim");
    expect(deviceStorage.getItem("name")).toBe("kim");
  });

  it("with storage blocked values last as long as the page", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(
      refuse("SecurityError") as never,
    );
    expect(deviceStorage.getItem("blocked")).toBeNull();
    deviceStorage.setItem("blocked", "1");
    expect(deviceStorage.getItem("blocked")).toBe("1");
  });
});

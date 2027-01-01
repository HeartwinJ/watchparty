// The guard against real requests (setup.ts): refused, and reported to the running test
import { expect, it } from "vitest";
// @ts-expect-error the client tsconfig has no Node types
import http from "node:http";
import { takeRefusedRequests } from "./setup";

it("refuses every kind of request and says which", async () => {
  await expect(fetch("http://localhost:8080/ping")).rejects.toThrow(
    "GET http://localhost:8080/ping",
  );
  expect(() => new XMLHttpRequest().open("POST", "/login")).toThrow(
    "POST /login",
  );
  expect(() => new WebSocket("ws://localhost:8080/room")).toThrow("WebSocket");
  expect(navigator.sendBeacon("/bye")).toBe(false);
  expect(() => http.get("http://127.0.0.1:8080/")).toThrow("127.0.0.1:8080");
  expect(takeRefusedRequests()).toEqual([
    "GET http://localhost:8080/ping",
    "POST /login (XMLHttpRequest)",
    "ws://localhost:8080/room (WebSocket)",
    "/bye (sendBeacon)",
    "127.0.0.1:8080 (socket)",
  ]);
});

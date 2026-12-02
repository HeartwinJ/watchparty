import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigate = vi.fn();
vi.mock("../../router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../router")>()),
  navigate: (...args: unknown[]) => navigate(...args),
}));
type Handler = (url: string, init?: RequestInit) => Response;
let handler: Handler;
const apiFetch = vi.fn(async (url: string, init?: RequestInit) =>
  handler(url, init),
);
vi.mock("../../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/api")>()),
  apiFetch: (url: string, init?: RequestInit) => apiFetch(url, init),
}));

const { ResetPassword } = await import("./ResetPassword");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const renderPage = () =>
  render(
    <MantineProvider env="test">
      <ResetPassword token="tok" />
    </MantineProvider>,
  );

let postStatus = 200;
beforeEach(() => {
  postStatus = 200;
  handler = (_url, init) =>
    init?.method === "POST"
      ? json({}, postStatus)
      : json({ state: "valid", username: "alex" });
  apiFetch.mockClear();
  navigate.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const fill = (a: string, b = a) => {
  fireEvent.change(screen.getByLabelText("New password"), {
    target: { value: a },
  });
  fireEvent.change(screen.getByLabelText("Repeat it"), {
    target: { value: b },
  });
  fireEvent.submit(screen.getByText("Set password").closest("form")!);
};

describe("ResetPassword", () => {
  it("sets a new password and sends them to log in", async () => {
    renderPage();
    expect(await screen.findByText("alex")).toBeTruthy();
    fill("short");
    expect(await screen.findByText("Use at least 8 characters.")).toBeTruthy();
    fill("long enough", "different one");
    expect(await screen.findByText("The passwords don't match.")).toBeTruthy();
    fill("long enough");
    expect(await screen.findByText("Password changed")).toBeTruthy();
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/passwordReset/tok",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ password: "long enough" }),
      }),
    );
    fireEvent.click(screen.getByText("Log in"));
    expect(navigate).toHaveBeenCalledWith("/");
  });

  it.each([
    [400, "Use at least 8 characters."],
    [500, "Couldn't reach the server. Check your connection and reload."],
  ])("shows a %s inline", async (status, message) => {
    postStatus = status;
    renderPage();
    await screen.findByText("alex");
    fill("long enough");
    expect(await screen.findByText(message)).toBeTruthy();
  });

  it.each([
    [404, "This link doesn't work. Ask for a new one."],
    [429, "Too many tries. Wait a few minutes and reload the page."],
  ])("gives up on a %s when submitting", async (status, message) => {
    postStatus = status;
    renderPage();
    await screen.findByText("alex");
    fill("long enough");
    expect(await screen.findByText(message)).toBeTruthy();
  });

  it.each([
    [json({ state: "used" }, 404), "already used"],
    [json({ state: "expired" }, 404), "expired"],
    [json({}, 429), "Too many tries"],
    [json({}, 500), "Couldn't reach the server"],
  ])("explains a link that doesn't work", async (response, text) => {
    handler = () => response;
    renderPage();
    expect(await screen.findByText("Can't reset the password")).toBeTruthy();
    expect(screen.getByText(new RegExp(text))).toBeTruthy();
  });

  it("ignores a late answer after unmounting", async () => {
    let resolve!: (r: Response) => void;
    apiFetch.mockImplementationOnce(
      () => new Promise<Response>((r) => (resolve = r)),
    );
    const { unmount } = renderPage();
    unmount();
    resolve(json({ state: "valid", username: "x" }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
  });

  it("ignores a late failure after unmounting", async () => {
    let reject!: (e: Error) => void;
    apiFetch.mockImplementationOnce(
      () => new Promise<Response>((_r, j) => (reject = j)),
    );
    const { unmount } = renderPage();
    unmount();
    reject(new Error("offline"));
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
  });
});

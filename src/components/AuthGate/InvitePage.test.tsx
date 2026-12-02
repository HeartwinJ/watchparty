import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";

vi.mock("../../utils/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/auth")>()),
  checkInvite: vi.fn(),
  acceptInvite: vi.fn(),
}));
const navigate = vi.fn();
vi.mock("../../router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../router")>()),
  navigate: (...a: unknown[]) => navigate(...a),
}));

import { acceptInvite, checkInvite } from "../../utils/auth";
import { InvitePage, validateSignup } from "./InvitePage";

const mockedCheck = vi.mocked(checkInvite);
const mockedAccept = vi.mocked(acceptInvite);

const renderPage = (onDone = vi.fn()) => {
  render(
    <MantineProvider>
      <InvitePage token="tok" onDone={onDone} />
    </MantineProvider>,
  );
  return onDone;
};

const fill = (username: string, password: string) => {
  fireEvent.change(screen.getByLabelText("Username", { selector: "input" }), {
    target: { value: username },
  });
  fireEvent.change(screen.getByLabelText("Password", { selector: "input" }), {
    target: { value: password },
  });
};
const submit = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("validateSignup", () => {
  it("checks the username and password like the server", () => {
    expect(validateSignup("sam", "long enough")).toEqual({});
    expect(validateSignup(" sam.k-1_ ", "12345678")).toEqual({});
    expect(validateSignup("ab", "short").username).toMatch(/3–32/);
    expect(validateSignup("sam!", "x").password).toBe("At least 8 characters.");
  });
});

describe("InvitePage", () => {
  it("creates the account and signs in", async () => {
    mockedCheck.mockResolvedValue("valid");
    mockedAccept.mockResolvedValue("ok");
    const onDone = renderPage();
    expect(await screen.findByText("You're invited")).toBeTruthy();
    fill(" sam ", "long-enough");
    await submit();
    expect(mockedAccept).toHaveBeenCalledWith("tok", "sam", "long-enough");
    expect(onDone).toHaveBeenCalled();
  });

  it("checks the form before asking the server", async () => {
    mockedCheck.mockResolvedValue("valid");
    renderPage();
    await screen.findByText("You're invited");
    fill("x", "short");
    await submit();
    expect(screen.getByText("At least 8 characters.")).toBeTruthy();
    expect(mockedAccept).not.toHaveBeenCalled();
    // Typing clears the error
    fill("sam", "short!");
    expect(screen.queryByText("At least 8 characters.")).toBeNull();
  });

  it.each([
    ["username_taken", "That username is taken. Try another one."],
    ["invalid_username", /3–32 characters/],
    ["invalid_password", "At least 8 characters."],
    ["rate_limited", /Too many attempts/],
    ["error", /Couldn't create the account/],
  ] as const)("shows %s", async (result, text) => {
    mockedCheck.mockResolvedValue("valid");
    mockedAccept.mockResolvedValue(result);
    const onDone = renderPage();
    await screen.findByText("You're invited");
    fill("sam", "long-enough");
    await submit();
    expect(screen.getByText(text)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("switches to the dead-link card when the invite was used meanwhile", async () => {
    mockedCheck.mockResolvedValue("valid");
    mockedAccept.mockResolvedValue("used");
    renderPage();
    await screen.findByText("You're invited");
    fill("sam", "long-enough");
    await submit();
    expect(screen.getByText("This invite was already used")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
    expect(navigate).toHaveBeenCalledWith("/");
  });

  it.each([
    ["expired", "This invite has expired"],
    ["not_found", "This invite doesn't work"],
  ] as const)("explains a %s link", async (status, title) => {
    mockedCheck.mockResolvedValue(status);
    renderPage();
    expect(await screen.findByText(title)).toBeTruthy();
  });

  it("offers a retry when the server can't be reached", async () => {
    mockedCheck.mockResolvedValueOnce("error");
    mockedCheck.mockResolvedValueOnce("valid");
    renderPage();
    expect(await screen.findByText("Couldn't reach the server")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(await screen.findByText("You're invited")).toBeTruthy();
    expect(mockedCheck).toHaveBeenCalledTimes(2);
  });
});

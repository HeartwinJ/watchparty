import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HomeSearch } from "./HomeSearch";

const Harness = ({ initial = "" }: { initial?: string }) => {
  const [value, setValue] = useState(initial);
  return (
    <MantineProvider env="test">
      <HomeSearch value={value} onChange={setValue} />
      <output>{value}</output>
    </MantineProvider>
  );
};
const field = () =>
  screen.getByRole("searchbox", {
    name: "Search movies, shows and anime, or paste a link",
  }) as HTMLInputElement;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("HomeSearch", () => {
  it("phones: the icon opens the field, which closes again when left empty", () => {
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
      cb();
      return 0;
    });
    const { container } = render(<Harness />);
    const expanded = () => container.querySelector("[data-expanded]") !== null;
    expect(expanded()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(expanded()).toBe(true);
    expect(document.activeElement).toBe(field());
    fireEvent.blur(field());
    expect(expanded()).toBe(false);
  });

  it("Esc and × clear it", () => {
    render(<Harness initial="heat" />);
    expect(field().value).toBe("heat");
    fireEvent.keyDown(field(), { key: "a" });
    fireEvent.blur(field());
    expect(field().value).toBe("heat");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(field().value).toBe("");
    fireEvent.change(field(), { target: { value: "ronin" } });
    expect(screen.getByText("ronin", { selector: "output" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(field().value).toBe("");
  });
});

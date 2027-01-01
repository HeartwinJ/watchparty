// The app's dialogs and drawers give the focus back when they're closed while still opening: the real Mantine with its
// transitions (env="test" skips them, and with them the problem).
import { act, render, screen, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { isModalOpen } from "../App/shell/shortcuts";
import { Drawer, Modal } from "./Dialog";

type Shell = React.ComponentType<{
  opened: boolean;
  onClose: () => void;
  children: React.ReactNode;
}>;
const shells: [string, Shell][] = [
  ["Modal", (p) => <Modal {...p} />],
  ["Drawer", (p) => <Drawer {...p} />],
  [
    "Modal.Root",
    ({ children, ...p }) => (
      <Modal.Root {...p}>
        <Modal.Content>{children}</Modal.Content>
      </Modal.Root>
    ),
  ],
  [
    "a palette, which drops its content as it closes",
    ({ children, ...p }) => (
      <Modal.Root {...p}>
        <Modal.Content>{p.opened && children}</Modal.Content>
      </Modal.Root>
    ),
  ],
];

function Page({ Shell }: { Shell: Shell }) {
  const [opened, setOpened] = useState(false);
  return (
    <MantineProvider>
      <button onClick={() => setOpened(true)}>Open</button>
      <button>Elsewhere</button>
      <Shell opened={opened} onClose={() => setOpened(false)}>
        <input aria-label="Name" data-autofocus />
      </Shell>
    </MantineProvider>
  );
}
const button = (name: string) => screen.getByRole("button", { name });
const gone = () =>
  waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const escape = () =>
  act(() => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });

describe.each(shells)("%s", (_name, Shell) => {
  it("closed before it took the focus: the focus stays on the button that opened it", async () => {
    render(<Page Shell={Shell} />);
    button("Open").focus();
    // Esc the moment the dialog is there, before Mantine's focus trap runs (a timer)
    const closed = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        if (document.querySelector("[role=dialog]")) {
          observer.disconnect();
          escape();
          resolve();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    act(() => button("Open").click());
    await closed;
    await gone();
    expect(document.activeElement).toBe(button("Open"));
  });

  it("closed later: the focus goes in, and back to the button", async () => {
    render(<Page Shell={Shell} />);
    button("Open").focus();
    act(() => button("Open").click());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Name")),
    );
    escape();
    await gone();
    expect(document.activeElement).toBe(button("Open"));
  });

  it("counts as closed while it fades out, so / works right after Esc", async () => {
    render(<Page Shell={Shell} />);
    act(() => button("Open").click());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Name")),
    );
    expect(isModalOpen()).toBe(true);
    escape();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(isModalOpen()).toBe(false);
    act(() => button("Open").click());
    expect(isModalOpen()).toBe(true);
    escape();
    await gone();
  });

  it("doesn't pull the focus back from where the person moved it while it closed", async () => {
    render(<Page Shell={Shell} />);
    button("Open").focus();
    act(() => button("Open").click());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Name")),
    );
    escape();
    act(() => button("Elsewhere").focus());
    await gone();
    expect(document.activeElement).toBe(button("Elsewhere"));
  });
});

it("every dialog of the app uses these, not Mantine's own", () => {
  const sources = import.meta.glob<string>("../../**/*.tsx", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  expect(Object.keys(sources).length).toBeGreaterThan(50);
  const own = Object.keys(sources).filter((path) =>
    /import \{[^}]*\b(Modal|Drawer)\b[^}]*\} from "@mantine\/core"/.test(
      sources[path],
    ),
  );
  // This folder ("as MantineModal") and the theme's own test
  expect(own.sort()).toEqual(["../../theme/theme.test.tsx", "./Dialog.tsx"]);
});

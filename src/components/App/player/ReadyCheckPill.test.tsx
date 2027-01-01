// Who the room is waiting for.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadyCheckPill } from "./ReadyCheckPill";

afterEach(cleanup);

const wrap = (ui: React.ReactElement) =>
  render(<MantineProvider env="test">{ui}</MantineProvider>);

describe("ReadyCheckPill", () => {
  it("renders nothing unless a check is active", () => {
    wrap(
      <ReadyCheckPill
        state={{ active: false, waitingFor: [] }}
        nameMap={{}}
        pictureMap={{}}
        clientId="me"
        onSkip={() => {}}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("names who it waits for and resumes", () => {
    const onSkip = vi.fn();
    const outer = vi.fn();
    render(
      <MantineProvider env="test">
        <div onClick={outer}>
          <ReadyCheckPill
            state={{ active: true, waitingFor: ["bob", "me"] }}
            nameMap={{ bob: "Bob" }}
            pictureMap={{ bob: "https://example.com/b.png" }}
            clientId="me"
            onSkip={onSkip}
          />
        </div>
      </MantineProvider>,
    );
    expect(screen.getByRole("status").textContent).toContain("Waiting for");
    expect(screen.getByRole("status").textContent).toContain("Bob");
    fireEvent.click(screen.getByRole("button", { name: "Resume now" }));
    expect(onSkip).toHaveBeenCalled();
    // The click doesn't reach the player underneath
    expect(outer).not.toHaveBeenCalled();
  });

  it("says Getting ready with nobody left", () => {
    wrap(
      <ReadyCheckPill
        state={{ active: true, waitingFor: [] }}
        nameMap={{}}
        pictureMap={{}}
        clientId="me"
        onSkip={() => {}}
      />,
    );
    expect(screen.getByText("Getting ready…")).toBeTruthy();
  });
});

// How far converting a video in the browser has got.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it } from "vitest";
import { ConvertStatus } from "../picker/ConvertStatus";

afterEach(cleanup);

const wrap = (ui: React.ReactElement) =>
  render(<MantineProvider env="test">{ui}</MantineProvider>);

describe("ConvertStatus", () => {
  it("renders nothing without a status", () => {
    wrap(<ConvertStatus status={null} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the label with the reason in a tooltip", async () => {
    wrap(
      <ConvertStatus
        status={{
          label: "Converting · 34% buffered",
          progress: 0.34,
          heavy: true,
          reason: "HEVC video",
        }}
      />,
    );
    const pill = screen.getByRole("status");
    expect(pill.textContent).toContain("Converting · 34% buffered");
    await act(async () => {
      fireEvent.mouseEnter(pill);
    });
    expect(
      await screen.findByText(
        "HEVC video. The video is re-encoded on this device.",
      ),
    ).toBeTruthy();
  });
});

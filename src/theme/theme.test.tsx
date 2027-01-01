import { cleanup, render, screen } from "@testing-library/react";
import { MantineProvider, Modal } from "@mantine/core";
import { afterEach, expect, it } from "vitest";
import { theme } from "./theme";

afterEach(cleanup);

it("names the close button of every dialog", () => {
  render(
    <MantineProvider theme={theme} env="test">
      <Modal opened onClose={() => {}} title="Settings">
        Text
      </Modal>
    </MantineProvider>,
  );
  expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
});

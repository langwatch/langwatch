/**
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ContentPrivacy } from "@langwatch/trace-contract";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

vi.mock("../../../behavior/trace-host.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTraceHost: () => ({ hasPermission: () => false }),
}));

import { ContentPrivacyMarkers } from "../content-privacy-markers.tsx";
import { PrivacyDroppedNotice } from "../privacy-dropped-notice.tsx";

const visible = { state: "visible", visibleTo: null } as const;
const dropped = { state: "dropped", visibleTo: null } as const;
const allVisible: ContentPrivacy = {
  input: visible,
  output: visible,
  system: visible,
  tools: visible,
};

describe("<ContentPrivacyMarkers />", () => {
  describe("given a privacy rule drops tool calls", () => {
    describe("when the marker is hovered", () => {
      /** @scenario "The drawer marks dropped tool calls as hidden, not as never stored" */
      it("reads as hidden and never as not stored", async () => {
        renderWithDesignSystem(
          <ContentPrivacyMarkers privacy={{ ...allVisible, tools: dropped }} />,
        );

        await userEvent.hover(screen.getByText("Tool calls hidden"));

        expect(
          await screen.findByText("A privacy rule drops tool calls, so they are not shown here."),
        ).toBeInTheDocument();
        expect(screen.queryByText(/not stored/)).not.toBeInTheDocument();
      });
    });
  });

  describe("given a privacy rule drops input", () => {
    describe("when the markers render", () => {
      it("reads as not stored", () => {
        renderWithDesignSystem(
          <ContentPrivacyMarkers privacy={{ ...allVisible, input: dropped }} />,
        );

        expect(screen.getByText("Input not stored")).toBeInTheDocument();
      });
    });
  });
});

describe("<PrivacyDroppedNotice />", () => {
  describe("given a privacy rule drops tool calls", () => {
    describe("when the notice renders", () => {
      /** @scenario "The trace summary notice never says dropped tool calls were removed before storage" */
      it("says the content is not shown, without claiming removal", () => {
        renderWithDesignSystem(<PrivacyDroppedNotice categories={["input", "tools"]} />);

        expect(
          screen.getByText(
            "A privacy rule drops input and tool calls, so they are not shown here.",
          ),
        ).toBeInTheDocument();
        expect(screen.queryByText(/stored/)).not.toBeInTheDocument();
      });
    });
  });
});

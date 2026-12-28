/**
 * @vitest-environment jsdom
 * Traces-overview card labels figures with their window; avoids curves with
 * too few daily readings. Its link opens Dashboards where the reader has them.
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, render, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const period = { daysDifference: 1 };
const setRelativePeriod = vi.fn();
vi.mock("../../../../elements/analytics/period-selector.tsx", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePeriodSelector: () => ({ ...period, setRelativePeriod }),
}));

vi.mock("../../../../../behavior/lent-peers.tsx", () => ({
  CustomGraph: ({
    emptyState,
    input,
  }: {
    emptyState?: React.ReactNode;
    input?: { graphType?: string; excludeOrigins?: string[] };
  }) => (
    <div
      data-testid={input?.graphType === "line" ? "traces-overview-trend" : "traces-overview-graph"}
      data-exclude-origins={(input?.excludeOrigins ?? []).join(",")}
    >
      {emptyState}
    </div>
  ),
}));

import {
  ProjectHomeHostProvider,
  ProjectHomeHost,
  type ProjectHomeProject,
} from "../../../../../model/project-home-host.ts";
import { TracesOverview } from "../traces-overview.tsx";

class StubProjectHomeHost extends ProjectHomeHost {
  constructor(private readonly dashboards?: boolean) {
    super();
  }
  project(): ProjectHomeProject | undefined {
    return { id: "project-1", name: "My Project", slug: "my-project" };
  }
  override isDashboardsEnabled(): boolean | undefined {
    return this.dashboards;
  }
  organization() {
    return undefined;
  }
  currentUser() {
    return undefined;
  }
  isLoading(): boolean {
    return false;
  }
  hasPermission(): boolean {
    return true;
  }
  langyVisibility() {
    return { show: false, isResolving: false };
  }
  canAskLangy(): boolean {
    return false;
  }
  deployment() {
    return { isSaaS: false, isDevelopment: false };
  }
  reducedMotion(): boolean {
    return false;
  }
  navigate(): void {}
}

function renderWithProviders(ui: React.ReactElement, host = new StubProjectHomeHost()) {
  return render(
    <DesignSystemProvider forcedTheme="light">
      <ProjectHomeHostProvider value={host}>{ui}</ProjectHomeHostProvider>
    </DesignSystemProvider>,
  );
}

describe("<TracesOverview /> presentation", () => {
  afterEach(() => {
    cleanup();
    period.daysDifference = 1;
    setRelativePeriod.mockClear();
  });

  /** @scenario "The home figures leave out Langy's own turns" */
  it("leaves Langy's own turns out of the figures", () => {
    renderWithProviders(<TracesOverview />);

    expect(screen.getByTestId("traces-overview-graph").getAttribute("data-exclude-origins")).toBe(
      "langy",
    );
  });

  describe("given the View dashboards link", () => {
    const linkFor = (dashboards: boolean | undefined) => {
      renderWithProviders(<TracesOverview />, new StubProjectHomeHost(dashboards));
      return screen.getByRole("link", { name: "View dashboards" }).getAttribute("href");
    };

    /** @scenario "View dashboards opens Dashboards where the reader has them" */
    it("opens the project's Dashboards when they are on for the reader", () => {
      expect(linkFor(true)).toBe("/my-project/dashboards");
    });

    /** @scenario "View dashboards opens analytics where the reader has no Dashboards" */
    it.each([
      { case: "Dashboards are off", dashboards: false },
      { case: "the flag has not answered", dashboards: void 0 },
    ])("opens analytics when $case", ({ dashboards }) => {
      expect(linkFor(dashboards)).toBe("/my-project/analytics");
    });
  });

  describe("given too few readings to draw a shape", () => {
    /** @scenario A window too short to have a trend does not draw one */
    it("draws no curve through one or two points", () => {
      for (const days of [1, 2, 3]) {
        period.daysDifference = days;
        renderWithProviders(<TracesOverview />);

        expect(screen.queryByTestId("traces-overview-trend")).toBeNull();
        expect(screen.queryByText(/Show the trend/)).toBeNull();
        cleanup();
      }
    });
  });

  describe("given a window with room for a trend", () => {
    /** @scenario Every figure says what window it covers */
    it("names the window on the control that opens the chart", () => {
      period.daysDifference = 7;
      renderWithProviders(<TracesOverview />);

      expect(
        screen.getByRole("button", { name: "Show the trend over the last 7 days" }),
      ).toBeDefined();
    });
  });

  /** @scenario Every figure says what window it covers */
  it("always states the window the figures cover", () => {
    period.daysDifference = 7;
    renderWithProviders(<TracesOverview />);

    expect(screen.getByText("Last 7 days")).toBeDefined();
  });
});

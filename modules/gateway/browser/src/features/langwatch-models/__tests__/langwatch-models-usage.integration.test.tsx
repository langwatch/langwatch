import { UiProcedureRefusal } from "@langwatch/browser/testing-transport";
/**
 * @vitest-environment jsdom
 * Spec: modules/gateway/specs/langwatch-models-usage.feature
 */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeGatewayHost } from "../../../testing.tsx";
import LangWatchModelsUsageScreen from "../ui/sections/langwatch-models-usage.screen.tsx";
import { type ProcedureAnswer, renderModelsScreen } from "./support/models-test-providers.tsx";
import { SwitchingOrganization } from "./support/switching-organization.tsx";

const READ = {
  coverage: "organization",
  totalUsd: "0.875",
  totalCalls: 42,
  byDay: [
    { day: "2026-12-12", model: "langwatch/instant-preview", usd: "0.25", calls: 30 },
    { day: "2026-12-12", model: "langwatch/pii-redaction-1", usd: "0.5", calls: 2 },
    { day: "2026-12-14", model: "langwatch/evals-preview", usd: "0.125", calls: 10 },
  ],
  byModel: [
    {
      model: "langwatch/instant-preview",
      calls: 30,
      volume: { unit: "input_tokens", amount: 1_200_000 },
      usd: "0.25",
    },
    {
      model: "langwatch/pii-redaction-1",
      calls: 2,
      volume: { unit: "characters", amount: 96_100 },
      usd: "0.5",
    },
    {
      model: "langwatch/evals-preview",
      calls: 10,
      volume: { unit: "input_tokens", amount: 5_000 },
      usd: "0.125",
    },
  ],
  byProject: [
    { projectId: "proj-1", name: "Web App", calls: 40, usd: "0.75" },
    { projectId: "proj-2", name: "Batch jobs", calls: 2, usd: "0.125" },
  ],
};

const EMPTY = { ...READ, totalUsd: "0", totalCalls: 0, byDay: [], byModel: [], byProject: [] };

function answering(data: unknown): ProcedureAnswer {
  return ({ path }) => {
    if (path === "gatewayUsage.langwatchModels") return data;
    throw new Error(`unexpected ${path}`);
  };
}

function open({
  answer = answering(READ),
  query = {},
  organization,
  deployment,
}: {
  deployment?: { isSaas: boolean; appBaseUrl: string };
  answer?: ProcedureAnswer;
  query?: Record<string, string>;
  organization?: null;
} = {}) {
  return renderModelsScreen({
    screen: <LangWatchModelsUsageScreen />,
    answer,
    host: fakeGatewayHost({
      permissions: ["gatewayUsage:view"],
      query,
      ...(deployment === void 0 ? {} : { deployment }),
      ...(organization === void 0 ? {} : { organization }),
    }),
  });
}

function usageInputs(calls: readonly { path: string; input: unknown }[]) {
  return calls
    .filter((call) => call.path === "gatewayUsage.langwatchModels")
    .map((call) => call.input as { organizationId: string; fromDay: string; toDay: string });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("given an administrator opens Models usage", () => {
  /** @scenario "Usage is shown by model, by project and by day" */
  it("shows spend, calls, the chart and both tables", async () => {
    open();

    expect(await screen.findByText("Spend")).toBeVisible();
    expect(screen.getByText("42")).toBeVisible();
    expect(screen.getByTestId("models-usage-chart")).toHaveTextContent(
      "Daily spend by model over 30 days, with usage on 2",
    );
    const byModel = within(screen.getByRole("region", { name: "Usage by model" }));
    expect(byModel.getByText("1.2M input tokens")).toBeVisible();
    expect(byModel.getByText("96,100 characters")).toBeVisible();
    expect(byModel.getByText("30")).toBeVisible();
    const byProject = within(screen.getByRole("region", { name: "Usage by project" }));
    expect(byProject.getByText("Web App")).toBeVisible();
    expect(byProject.getByText("Batch jobs")).toBeVisible();
  });

  /** @scenario "The By model table keeps USD in view on a narrow screen" */
  it("heads By model with Model, Calls and USD and puts the volume under the model name", async () => {
    open();

    await screen.findByText("Spend");
    const byModel = within(screen.getByRole("region", { name: "Usage by model" }));
    expect(byModel.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Model",
      "Calls",
      "USD",
    ]);
    const row = byModel.getByText("1.2M input tokens").closest("tr");
    expect(row).toHaveTextContent("langwatch/instant-preview");
    expect(row).toHaveTextContent("0.25");
  });

  /** @scenario "A refused read says the grant is missing, without the range chips" */
  it("names the missing grant and hides the range chips when the read is refused", async () => {
    open({
      answer: () => {
        throw new UiProcedureRefusal("permission_denied", 403, { permission: "gatewayUsage:view" });
      },
    });

    expect(await screen.findByText("You don't have access to this panel")).toBeVisible();
    expect(screen.getByText(/Missing permission: gatewayUsage:view/)).toBeVisible();
    expect(screen.queryByRole("group", { name: "Time range" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  /** @scenario "The footnote says days are UTC and what the invoice counts" */
  it("says days are in UTC and that free, credit-paid and pre-billing usage is not invoiced", async () => {
    open();

    const note = await screen.findByTestId("models-usage-footnote");
    expect(note).toHaveTextContent("Days are in UTC.");
    expect(note).toHaveTextContent(
      "free usage, usage paid from prepaid credits and usage from before billing started are not invoiced",
    );
    expect(note).not.toHaveTextContent("projects you have access to");
  });

  /** @scenario "A member is told they see their own projects" */
  it("tells a member the figures cover the projects they have access to", async () => {
    open({ answer: answering({ ...READ, coverage: "visible_projects" }) });

    expect(await screen.findByTestId("models-usage-footnote")).toHaveTextContent(
      "You see the projects you have access to.",
    );
  });

  /** @scenario "A self-hosted install shows the cloud-only line and reads no usage" */
  it("shows the cloud-only line and reads nothing on a self-hosted install", async () => {
    const rendered = open({ deployment: { isSaas: false, appBaseUrl: "https://app.example" } });

    expect(await screen.findByText(/available on LangWatch cloud/)).toBeVisible();
    expect(screen.queryByRole("group", { name: "Time range" })).toBeNull();
    expect(screen.queryByText("Spend")).toBeNull();
    expect(rendered.calls).toEqual([]);
  });

  /** @scenario "A period with no usage says so" */
  it("says there is no usage in the period", async () => {
    open({ answer: answering(EMPTY) });

    expect(await screen.findByText("No usage in this period")).toBeVisible();
    expect(screen.queryByTestId("models-usage-chart")).toBeNull();
  });

  /** @scenario "With no organization yet the page shows skeletons, not an empty or failed state" */
  it("shows skeletons, and no empty or failed state, before the organization is known", async () => {
    const rendered = open({ organization: null });

    expect(screen.getByTestId("gateway-list-skeleton")).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText("No usage in this period")).toBeNull();
    expect(screen.queryByText("Failed to load usage")).toBeNull();
    expect(rendered.calls).toHaveLength(0);
  });

  /** @scenario "Usage waits until the organization in the address is selected" */
  it("draws no usage of the organization left behind while ?org is still to be applied", async () => {
    const rendered = renderModelsScreen({
      screen: (
        <SwitchingOrganization>
          <LangWatchModelsUsageScreen />
        </SwitchingOrganization>
      ),
      answer: answering(READ),
      host: fakeGatewayHost({ permissions: ["gatewayUsage:view"], query: { org: "new-co" } }),
    });

    // The answer comes at once; only the switch is slow.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByTestId("gateway-list-skeleton")).toBeVisible();
    expect(screen.queryByText(/USD/)).toBeNull();
    expect(rendered.calls).toHaveLength(0);

    await userEvent.click(screen.getByText("switch lands"));
    expect(await screen.findByText("0.875 USD")).toBeVisible();
  });

  /** @scenario "While the read is on its way the page shows skeletons" */
  it("shows skeletons and no figure while the read has not answered", () => {
    open({ answer: () => new Promise(() => undefined) });

    expect(screen.getByTestId("gateway-list-skeleton")).toBeVisible();
    expect(screen.queryByText("Spend")).toBeNull();
    expect(screen.queryByText("No usage in this period")).toBeNull();
  });

  /** @scenario "A failed read can be retried" */
  it("offers a retry that reads the usage again", async () => {
    const user = userEvent.setup();
    let isFailing = true;
    const rendered = open({
      answer: (call) => {
        if (isFailing) throw new Error("down");
        return answering(READ)(call);
      },
    });

    expect(await screen.findByText("Failed to load usage")).toBeVisible();
    isFailing = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Spend")).toBeVisible();
    expect(usageInputs(rendered.calls).length).toBeGreaterThanOrEqual(2);
  });
});

describe("given spend of very different sizes", () => {
  /** A box as wide as its text at the size it is really drawn, which jsdom does not lay out. */
  const CHARACTER_WIDTH = 0.62;
  const widthOf = (element: Element) => {
    const size = Number.parseFloat(getComputedStyle(element).fontSize) || 16;
    return (element.textContent ?? "").length * size * CHARACTER_WIDTH;
  };
  const axisLabels = () => [
    ...screen
      .getByTestId("models-usage-chart")
      .querySelectorAll<SVGTextElement>(
        ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value",
      ),
  ];

  /** @scenario "Every axis label is shown whole, whatever the size of the spend" */
  it.each([
    ["one call under a millionth of a dollar", "0.000000928"],
    ["a few millionths of a dollar", "0.000007"],
    ["thousands of dollars", "1234567.89"],
  ])("shows every axis label whole for %s", async (_, usd) => {
    const bounds = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        if (this.matches(".recharts-responsive-container")) return new DOMRect(0, 0, 640, 240);
        if (this.matches(".recharts-legend-wrapper")) return new DOMRect(0, 0, 640, 24);
        return new DOMRect(0, 0, widthOf(this), 12);
      });
    const day = { day: "2026-12-12", model: "langwatch/instant-preview", usd, calls: 3 };
    open({ answer: answering({ ...READ, totalUsd: usd, byDay: [day] }) });

    await screen.findByText("Spend per day, in USD");
    await waitFor(() => expect(axisLabels().length).toBeGreaterThan(2));
    for (const label of axisLabels()) {
      expect(label).toHaveStyle({ fontSize: "11px" });
      expect(label).toHaveAttribute("text-anchor", "end");
      // The chart rounds its axis to a whole pixel.
      expect(Number(label.getAttribute("x")) - widthOf(label)).toBeGreaterThan(-1);
    }
    expect(screen.getByTestId("models-usage-chart").querySelector(".recharts-label")).toBeNull();
    bounds.mockRestore();
  });
});

describe("given the range of the page", () => {
  /** @scenario "The default range is the last 30 days" */
  it("reads the last 30 days, ending today, when the address names no range", async () => {
    const rendered = open();

    await screen.findByText("Spend");
    expect(usageInputs(rendered.calls)).toEqual([
      { organizationId: "org-1", fromDay: "2026-11-15", toDay: "2026-12-14" },
    ]);
  });

  /** @scenario "A range the address does not know reads as the default" */
  it("reads an unknown range as the last 30 days", async () => {
    const rendered = open({ query: { range: "forever" } });

    await screen.findByText("Spend");
    expect(usageInputs(rendered.calls)[0]?.fromDay).toBe("2026-11-15");
  });

  /** @scenario "Changing the range reads that window and keeps it in the address" */
  it("writes the range to the address and reads the new window under its own key", async () => {
    const user = userEvent.setup();
    const rendered = open();
    await screen.findByText("Spend");

    await user.click(screen.getByRole("button", { name: "Last 7 days" }));

    await waitFor(() => expect(usageInputs(rendered.calls)).toHaveLength(2));
    expect(rendered.host.recording.queries.at(-1)?.next).toEqual({ range: "7d" });
    expect(usageInputs(rendered.calls)[1]).toEqual({
      organizationId: "org-1",
      fromDay: "2026-12-08",
      toDay: "2026-12-14",
    });
    expect(rendered.host.recording.navigations).toEqual([]);
  });

  /** @scenario "Changing the range keeps the organization still to be applied" */
  it("keeps ?org and other parameters when the range changes while the switch is pending", async () => {
    const user = userEvent.setup();
    const rendered = renderModelsScreen({
      screen: (
        <SwitchingOrganization>
          <LangWatchModelsUsageScreen />
        </SwitchingOrganization>
      ),
      answer: answering(READ),
      host: fakeGatewayHost({
        permissions: ["gatewayUsage:view"],
        query: { org: "new-co", tab: "models" },
      }),
    });

    await user.click(screen.getByRole("button", { name: "Last 7 days" }));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(rendered.host.recording.queries.at(-1)?.next).toEqual({
      org: "new-co",
      tab: "models",
      range: "7d",
    });
    expect(screen.queryByText(/USD/)).toBeNull();
    expect(rendered.calls).toHaveLength(0);
  });
});

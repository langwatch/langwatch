/**
 * @vitest-environment jsdom
 * The Usage page's LangWatch models card over the real tRPC client and the test transport.
 * @see specs/licensing/usage-page.feature
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { billingApi } from "../../../behavior/billing-api.ts";
import { UsageModelsSection } from "../usage-models-section.tsx";

afterEach(cleanup);

type Call = { path: string; input: unknown };
type Allowance = { budgetUsd: number; remainingUsd: number } | null;

const USAGE = (totalUsd: string, coverage = "organization") => ({
  coverage,
  totalUsd,
  totalCalls: 3,
  byDay: [],
  byModel: [],
  byProject: [],
});

/** Opens the section with each read answered as the test says; a thrown error fails that read. */
function open({
  spend = () => USAGE("12.5"),
  allowance = () => ({ allowance: { budgetUsd: 1, remainingUsd: 0.62 } as Allowance }),
}: {
  spend?: () => unknown;
  allowance?: () => unknown;
} = {}) {
  const calls: Call[] = [];
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
  });
  const transport = answeringUiTransport(async (call) => {
    calls.push(call);
    try {
      if (call.path === "gatewayUsage.langwatchModels") return spend();
      if (call.path === "instantEval.freeAllowance") return allowance();
    } catch (error) {
      if (error instanceof UiProcedureRefusal) throw error;
      throw new UiProcedureRefusal("INTERNAL_SERVER_ERROR", 500);
    }
    throw new Error(`unexpected ${call.path}`);
  });
  renderWithDesignSystem(
    <billingApi.Provider client={transport} queryClient={queryClient}>
      <UsageModelsSection organizationId="org-1" />
    </billingApi.Provider>,
  );
  return { calls };
}

describe("the LangWatch models card on the usage page", () => {
  /** @scenario "The month's spend on LangWatch models is shown in dollars" */
  it("shows the month's spend in dollars, read for this organization over this month", async () => {
    const { calls } = open();

    expect(await screen.findByTestId("usage-models-spent")).toHaveTextContent("12.50 USD");
    const read = calls.find((call) => call.path === "gatewayUsage.langwatchModels");
    expect(read).toBeDefined();
    expect(read?.input).toMatchObject({ organizationId: "org-1" });
    const { fromDay, toDay } = (read as Call).input as { fromDay: string; toDay: string };
    expect(fromDay.endsWith("-01")).toBe(true);
    expect(fromDay.slice(0, 7)).toBe(toDay.slice(0, 7));
  });

  /** @scenario "A new organization that has spent nothing sees zero spend and the whole free allowance" */
  it("shows zero spend and the whole allowance for a new organization", async () => {
    open({
      spend: () => USAGE("0"),
      allowance: () => ({ allowance: { budgetUsd: 1, remainingUsd: 1 } }),
    });

    expect(await screen.findByTestId("usage-models-spent")).toHaveTextContent("0.00 USD");
    expect(await screen.findByTestId("usage-models-allowance")).toHaveTextContent(
      "1.00 of 1.00 USD left",
    );
  });

  /** @scenario "A used free allowance shows what is left of it" */
  it("shows what is left of a used allowance", async () => {
    open();

    expect(await screen.findByTestId("usage-models-allowance")).toHaveTextContent(
      "0.62 of 1.00 USD left",
    );
    expect(screen.getByText("One-off free allowance")).toBeVisible();
  });

  /** @scenario "An organization with no free allowance shows no allowance row" */
  it("leaves the allowance row out when the organization has none", async () => {
    const { calls } = open({ allowance: () => ({ allowance: null }) });

    await screen.findByTestId("usage-models-spent");
    await waitFor(() =>
      expect(calls.some((call) => call.path === "instantEval.freeAllowance")).toBe(true),
    );
    // Let the answer to the allowance read land before looking for a row it must not draw.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText("One-off free allowance")).toBeNull();
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });

  /** @scenario "A spend that cannot be read is not shown as zero" */
  it("says the spend could not be read, shows no figure and keeps the allowance", async () => {
    open({
      spend: () => {
        throw new Error("down");
      },
    });

    expect(await screen.findByText("Spend this month could not be read just now.")).toBeVisible();
    expect(screen.queryByTestId("usage-models-spent")).toBeNull();
    expect(screen.queryByText(/0\.00 USD/)).toBeNull();
    expect(await screen.findByTestId("usage-models-allowance")).toHaveTextContent(
      "0.62 of 1.00 USD left",
    );
  });

  /** @scenario "A spend that cannot be read is not shown as zero" */
  it("reads the spend again from Retry", async () => {
    let isFailing = true;
    open({
      spend: () => {
        if (isFailing) throw new Error("down");
        return USAGE("3.25");
      },
    });
    await screen.findByText("Spend this month could not be read just now.");

    isFailing = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry spend this month" }));

    expect(await screen.findByTestId("usage-models-spent")).toHaveTextContent("3.25 USD");
  });

  /** @scenario "A free allowance that cannot be read is said, not left out silently" */
  it("says the allowance could not be read and keeps the spend", async () => {
    open({
      allowance: () => {
        throw new Error("down");
      },
    });

    expect(await screen.findByText("The free allowance could not be read just now.")).toBeVisible();
    expect(await screen.findByTestId("usage-models-spent")).toHaveTextContent("12.50 USD");
  });

  /** @scenario "A reader without access to model usage sees no card" */
  it("shows no card to a reader refused both reads", async () => {
    const refuse = () => {
      throw new UiProcedureRefusal("FORBIDDEN", 403);
    };
    const { calls } = open({ spend: refuse, allowance: refuse });

    await waitFor(() => expect(calls).toHaveLength(2));
    await waitFor(() => expect(screen.queryByTestId("usage-models-card")).toBeNull());
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });

  /** @scenario "A reader who sees only some projects is told the spend covers those" */
  it("says a partial spend is for the projects the reader can access", async () => {
    open({ spend: () => USAGE("1.5", "visible_projects") });

    await screen.findByTestId("usage-models-spent");
    expect(screen.getByText(/for the projects you can access/)).toBeVisible();
  });

  /** @scenario "An organization without the Models release sees no spend row and no error" */
  it("treats a 404 from the spend read like a refusal: no spend row, no error, allowance kept", async () => {
    open({
      spend: () => {
        throw new UiProcedureRefusal("NOT_FOUND", 404);
      },
    });

    expect(await screen.findByTestId("usage-models-allowance")).toBeVisible();
    expect(screen.queryByText(/Spent this month/)).toBeNull();
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  });

  /** @scenario "A paid organization refused the spend sees no empty card" */
  it("shows no card when the spend is refused and the organization has no allowance", async () => {
    const { calls } = open({
      spend: () => {
        throw new UiProcedureRefusal("FORBIDDEN", 403);
      },
      allowance: () => ({ allowance: null }),
    });

    await waitFor(() => expect(calls).toHaveLength(2));
    await waitFor(() => expect(screen.queryByTestId("usage-models-card")).toBeNull());
    expect(screen.queryByText("LangWatch models")).toBeNull();
  });

  /** @scenario "An organization without the Models release sees no spend row and no error" */
  it("shows no card when the spend read is 404 and there is no allowance", async () => {
    const { calls } = open({
      spend: () => {
        throw new UiProcedureRefusal("NOT_FOUND", 404);
      },
      allowance: () => ({ allowance: null }),
    });

    await waitFor(() => expect(calls).toHaveLength(2));
    await waitFor(() => expect(screen.queryByTestId("usage-models-card")).toBeNull());
  });

  /** @scenario "The Usage page shows a monthly maximum as one that starts again" */
  it("shows a monthly maximum as one that starts again, and names no free allowance", async () => {
    open({
      allowance: () => ({ allowance: { budgetUsd: 50, remainingUsd: 20, isMonthly: true } }),
    });

    expect(await screen.findByText("Monthly maximum")).toBeVisible();
    expect(screen.getByTestId("usage-models-allowance")).toHaveTextContent(
      "20.00 of 50.00 USD left",
    );
    expect(screen.getByText(/Starts again on the 1st of next month \(UTC\)/)).toBeVisible();
    expect(screen.getByText(/Includes what the monthly maximum covered/)).toBeVisible();
    expect(screen.getByTestId("usage-models-card")).not.toHaveTextContent(/free|one-off/i);
  });

  /** @scenario "The free allowance is a one-off and the spend includes what it covered" */
  it("calls the allowance one-off and says the spend includes what it covered", async () => {
    open();

    expect(await screen.findByText("One-off free allowance")).toBeVisible();
    expect(screen.getByText(/Not renewed each month/)).toBeVisible();
    expect(
      screen.getByText(/Includes what the free allowance covered, not money owed/),
    ).toBeVisible();
  });

  /** @scenario "The spend is called not owed only for an organization on the free allowance" */
  it("does not say the spend is not owed when the allowance cannot be read or there is none", async () => {
    open({
      allowance: () => {
        throw new Error("down");
      },
    });
    await screen.findByTestId("usage-models-spent");
    expect(screen.queryByText(/not money owed/)).toBeNull();
    cleanup();

    open({ allowance: () => ({ allowance: null }) });
    await screen.findByTestId("usage-models-spent");
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText(/not money owed/)).toBeNull();
  });
});

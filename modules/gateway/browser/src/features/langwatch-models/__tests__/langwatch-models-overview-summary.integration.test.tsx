import { UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import "@testing-library/jest-dom/vitest";
/**
 * @vitest-environment jsdom
 * Spec: modules/gateway/specs/langwatch-models-overview.feature
 */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { fakeGatewayHost } from "../../../testing.tsx";
import LangWatchModelsOverviewScreen from "../ui/sections/langwatch-models-overview.screen.tsx";
import { renderModelsScreen } from "./support/models-test-providers.tsx";
import { CLOUD, READ, answers, open } from "./support/overview-fixtures.tsx";
import { SwitchingOrganization } from "./support/switching-organization.tsx";

afterEach(cleanup);

describe("given the summary strip", () => {
  /** @scenario "The free allowance is shown when the organization has one" */
  it("says what it is free for, with what is left of what", async () => {
    open();

    const tile = await screen.findByText("0.62 of 1.00 USD left");
    expect(tile).toBeVisible();
    expect(screen.getByText("Free for Instant, Evals and Judge")).toBeVisible();
  });

  /** @scenario "No allowance shows nothing" */
  it("leaves the allowance out when the organization has none", async () => {
    open({ answer: answers({ allowance: null }) });

    await screen.findByText("Spent this month");
    await waitFor(() => expect(screen.queryByText("Free for Instant, Evals and Judge")).toBeNull());
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });

  /** @scenario "A failed allowance read is left out, not shown as zero" */
  it("leaves a failed allowance out with one line and still shows the rest", async () => {
    open({
      answer: (call) => {
        if (call.path === "instantEval.freeAllowance") throw new Error("down");
        return answers()(call);
      },
    });

    expect(await screen.findByText("The free allowance could not be read just now.")).toBeVisible();
    await waitFor(() => expect(screen.queryByText("Free for Instant, Evals and Judge")).toBeNull());
    expect(await screen.findByText("Spent this month")).toBeVisible();
    expect(screen.getByTestId("hosted-models")).toBeVisible();
  });

  /** @scenario "Month spend that cannot be read is not zero" */
  it("leaves the month's spend out with one line, not a zero", async () => {
    open({
      answer: (call) => {
        if (call.path === "gatewayUsage.langwatchModels") throw new Error("down");
        return answers()(call);
      },
    });

    expect(await screen.findByText("Spend this month could not be read just now.")).toBeVisible();
    expect(screen.queryByText("Spent this month")).toBeNull();
    await waitFor(() => expect(screen.queryByText(/\$0\.00|USD 0/)).toBeNull());
  });

  /** @scenario "A failed month spend read can be retried in place" */
  it("offers a Retry beside the spend line that reads the spend again", async () => {
    let isFailing = true;
    const rendered = open({
      answer: (call) => {
        if (isFailing && call.path === "gatewayUsage.langwatchModels") throw new Error("down");
        return answers()(call);
      },
    });
    await screen.findByText("Spend this month could not be read just now.");
    const allowanceReads = rendered.calls.filter((c) => c.path === "instantEval.freeAllowance");

    isFailing = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry spend" }));

    expect(await screen.findByText("12.50 USD")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(rendered.calls.filter((c) => c.path === "instantEval.freeAllowance")).toEqual(
      allowanceReads,
    );
  });

  /** @scenario "A failed free allowance read can be retried in place" */
  it("offers a Retry beside the allowance line that reads the allowance again", async () => {
    let isFailing = true;
    open({
      answer: (call) => {
        if (isFailing && call.path === "instantEval.freeAllowance") throw new Error("down");
        return answers()(call);
      },
    });
    await screen.findByText("The free allowance could not be read just now.");

    isFailing = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry allowance" }));

    expect(await screen.findByText("0.62 of 1.00 USD left")).toBeVisible();
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });

  /** @scenario "Each Retry says what it retries" */
  it("labels the two Retry buttons apart when both reads fail", async () => {
    open({
      answer: () => {
        throw new Error("down");
      },
    });

    expect(await screen.findByRole("button", { name: "Retry spend" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry allowance" })).toBeVisible();
  });

  /** @scenario "A refused read is a missing grant, not a failure to retry" */
  it("names the missing grant and offers no Retry when the spend read is refused", async () => {
    open({
      answer: (call) => {
        if (call.path === "gatewayUsage.langwatchModels") {
          throw new UiProcedureRefusal("permission_denied", 403, {
            permission: "gatewayUsage:view",
          });
        }
        return answers()(call);
      },
    });

    expect(await screen.findByText("You don't have access to this panel")).toBeVisible();
    expect(screen.getByText(/Missing permission: gatewayUsage:view/)).toBeVisible();
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(screen.getByTestId("hosted-models")).toBeVisible();
  });

  /** @scenario "A refused allowance read names its own grant" */
  it("names the organization grant, offers no Retry and keeps the spend when the allowance read is refused", async () => {
    open({
      answer: (call) => {
        if (call.path === "instantEval.freeAllowance") {
          throw new UiProcedureRefusal("permission_denied", 403, {
            permission: "organization:view",
          });
        }
        return answers()(call);
      },
    });

    expect(await screen.findByText(/Missing permission: organization:view/)).toBeVisible();
    expect(await screen.findByText("12.50 USD")).toBeVisible();
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  });

  /** @scenario "Both reads refused name every missing grant" */
  it("names both grants when the two reads are refused for different ones", async () => {
    open({
      answer: (call) => {
        const permission =
          call.path === "instantEval.freeAllowance" ? "organization:view" : "gatewayUsage:view";
        throw new UiProcedureRefusal("permission_denied", 403, { permission });
      },
    });

    expect(await screen.findByText(/Missing permission: gatewayUsage:view/)).toBeVisible();
    expect(screen.getByText(/Missing permission: organization:view/)).toBeVisible();
  });

  /** @scenario "Two refusals that name no grant each show their notice" */
  it("shows a notice for each read when neither refusal names its grant", async () => {
    open({
      answer: () => {
        throw new UiProcedureRefusal("permission_denied", 403);
      },
    });

    await screen.findAllByText("You don't have access to this panel");
    expect(screen.getAllByText("You don't have access to this panel")).toHaveLength(2);
  });

  /** @scenario "Both reads refused name every missing grant" */
  it("shows one notice when both reads are refused for the same grant", async () => {
    open({
      answer: () => {
        throw new UiProcedureRefusal("permission_denied", 403, { permission: "gatewayUsage:view" });
      },
    });

    await screen.findByText(/Missing permission: gatewayUsage:view/);
    expect(screen.getAllByText(/Missing permission/)).toHaveLength(1);
  });

  /** @scenario "A failed refetch hides the month's old figure" */
  it("drops the old month figure when a later read fails", async () => {
    let down = false;
    const rendered = open({
      answer: (call) => {
        if (down && call.path === "gatewayUsage.langwatchModels") throw new Error("down");
        return answers()(call);
      },
    });
    await screen.findByText("12.50 USD");

    down = true;
    await rendered.queryClient.refetchQueries({ queryKey: [["gatewayUsage", "langwatchModels"]] });

    expect(await screen.findByText("Spend this month could not be read just now.")).toBeVisible();
    expect(screen.queryByText("12.50 USD")).toBeNull();
  });

  it("reads the month's usage once, for whole UTC days, from the first of the month", async () => {
    const rendered = open();

    await screen.findByText("Spent this month");
    const usageCalls = rendered.calls.filter(
      (call) => call.path === "gatewayUsage.langwatchModels",
    );
    expect(usageCalls).toHaveLength(1);
    const input = usageCalls[0]?.input as {
      organizationId: string;
      fromDay: string;
      toDay: string;
    };
    expect(input.organizationId).toBe("org-1");
    expect(input.fromDay).toMatch(/^\d{4}-\d{2}-01$/);
    expect(input.toDay >= input.fromDay).toBe(true);
  });
});

describe("given a state that is not known yet", () => {
  /** @scenario "With no organization yet the strip shows skeletons, not failures" */
  it("shows skeletons and no could-not-be-read line before the organization is known", async () => {
    const rendered = open({ organization: null });

    expect(screen.getAllByText(/Spent this month|Free for Instant, Evals and Judge/)).toHaveLength(
      2,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(rendered.calls).toHaveLength(0);
  });

  /** @scenario "Figures wait until the organization in the address is selected" */
  it("draws no figure of the organization left behind while ?org is still to be applied", async () => {
    const rendered = renderModelsScreen({
      screen: (
        <SwitchingOrganization>
          <LangWatchModelsOverviewScreen />
        </SwitchingOrganization>
      ),
      answer: answers(),
      flags: { release_langwatch_models_api: true },
      host: fakeGatewayHost({
        permissions: ["gatewayUsage:view"],
        query: { org: "new-co" },
        deployment: CLOUD,
      }),
    });
    const strip = within(screen.getByTestId("models-summary-strip"));

    // The answers come at once; only the switch is slow.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(strip.queryByText(/USD/)).toBeNull();
    expect(strip.getAllByText(/Spent this month|Free for Instant, Evals and Judge/)).toHaveLength(
      2,
    );
    expect(screen.queryByTestId("models-quickstart-tabs")).toBeNull();
    expect(rendered.calls).toHaveLength(0);

    fireEvent.click(screen.getByText("switch lands"));
    expect(await strip.findByText("12.50 USD")).toBeVisible();
    expect(await strip.findByText("0.62 of 1.00 USD left")).toBeVisible();
    expect(await screen.findByTestId("models-quickstart-tabs")).toBeVisible();
  });

  /** @scenario "A member's month spend says it covers their projects" */
  it("tells a member the month's spend covers their projects only", async () => {
    open({
      answer: (call) =>
        call.path === "gatewayUsage.langwatchModels"
          ? { ...READ, coverage: "visible_projects" }
          : answers()(call),
    });

    expect(await screen.findByTestId("models-spend-partial-note")).toHaveTextContent(
      "covers the projects you have access to",
    );
  });

  it("says nothing of coverage to an administrator", async () => {
    open();

    await screen.findByText("Spent this month");
    expect(screen.queryByTestId("models-spend-partial-note")).toBeNull();
  });
});

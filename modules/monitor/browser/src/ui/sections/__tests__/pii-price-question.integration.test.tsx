/**
 * @vitest-environment jsdom
 * When moving a deploy label to PII detection asks for the price.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import { PiiPriceQuestion } from "../pii-price-question.tsx";

type Read = { data?: unknown[]; isError: boolean; isFetchedAfterMount: boolean };

const lists = vi.hoisted(() => ({ monitors: {} as Read, guardrails: {} as Read }));

vi.mock("@langwatch/gateway-client", () => ({
  gatewayClient: { gatewayGuardrails: { list: { useQuery: () => lists.guardrails } } },
}));

vi.mock("../../../behavior/monitor-api.ts", () => {
  const answer = (data: unknown) => ({
    useQuery: () => ({ data, isLoading: false, isError: false, refetch: vi.fn() }),
  });
  return {
    monitorApi: {
      useUtils: () => ({}),
      monitors: {
        getAllForProject: { useQuery: () => lists.monitors },
        getPiiCheckTerms: answer({
          kind: "not_accepted",
          monthlyMaximumNanoUsd: 100_000_000_000,
          pausedUntil: null,
        }),
        acceptPiiChecksPrice: { useMutation: () => ({ isPending: false, mutateAsync: vi.fn() }) },
      },
      evaluations: { availableEvaluators: answer({ "presidio/pii_detection": {} }) },
      plan: { getActivePlan: answer({ type: "FREE" }) },
      currency: { billedCurrency: answer("USD"), detectCurrency: answer("USD") },
    },
  };
});

const read = (...data: unknown[]): Read => ({ data, isError: false, isFetchedAfterMount: true });
const follower = (over: Record<string, unknown> = {}) => ({
  id: "use-1",
  evaluatorId: "eval-1",
  evaluatorLabel: "production",
  enabled: true,
  usesMonitor: false,
  ...over,
});

/** A member who is no admin moves production, in an organization that accepted no price. */
function moveProduction() {
  const onConfirm = vi.fn();
  renderWithMonitorHost(
    <PiiPriceQuestion
      projectId="proj-1"
      movedLabels={{ evaluatorId: "eval-1", labels: ["production"] }}
      onConfirm={onConfirm}
      onClose={vi.fn()}
    />,
    new FakeMonitorHost({
      scope: { organizationId: "org-1" },
      grants: new Set(["evaluations:manage", "organization:view"]),
    }),
  );
  return onConfirm;
}

beforeEach(() => {
  lists.monitors = read();
  lists.guardrails = read();
});

describe("given a deploy label that is about to move to PII detection", () => {
  /** @scenario "A label asks the price only where something follows it" */
  it.each([
    { who: "an online evaluation", monitors: [follower()], guardrails: [] },
    { who: "a gateway guardrail", monitors: [], guardrails: [follower()] },
  ])("asks when $who follows it", async ({ monitors, guardrails }) => {
    lists.monitors = read(...monitors);
    lists.guardrails = read(...guardrails);
    const onConfirm = moveProduction();

    expect(await screen.findByTestId("pii-price-dialog")).toHaveTextContent(
      "Ask an organization admin to accept the price.",
    );
    expect(onConfirm).not.toHaveBeenCalled();
  });

  /** @scenario "A label asks the price only where something follows it" */
  it.each([
    { what: "without any use", uses: [] },
    { what: "with uses at the latest version", uses: [follower({ evaluatorLabel: null })] },
    { what: "with uses at another label", uses: [follower({ evaluatorLabel: "staging" })] },
    { what: "with uses of another evaluator", uses: [follower({ evaluatorId: "eval-2" })] },
  ])("moves it for a member who is no admin, $what", async ({ uses }) => {
    lists.monitors = read(...uses);
    lists.guardrails = read(...uses);
    const onConfirm = moveProduction();

    await waitFor(() => expect(onConfirm).toHaveBeenCalledExactlyOnceWith({}));
    expect(screen.queryByTestId("pii-price-dialog")).toBeNull();
  });

  /** @scenario "A label asks the price only where something follows it" */
  it("moves it when only a paused evaluation follows it", async () => {
    lists.monitors = read(follower({ enabled: false }));
    const onConfirm = moveProduction();

    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
  });

  /** @scenario "A label asks the price only where something follows it" */
  it.each(["monitors", "guardrails"] as const)("asks when the %s list fails", async (list) => {
    lists[list] = { isError: true, isFetchedAfterMount: true };
    const onConfirm = moveProduction();

    expect(await screen.findByTestId("pii-price-dialog")).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  /** @scenario "A label asks the price only where something follows it" */
  it("waits for both lists before it moves or asks", () => {
    lists.guardrails = { data: [], isError: false, isFetchedAfterMount: false };
    const onConfirm = moveProduction();

    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByTestId("pii-price-dialog")).toBeNull();
  });
});

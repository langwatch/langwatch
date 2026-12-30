/**
 * @vitest-environment jsdom
 * What monitor says above another module's guardrails that detect PII.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import { PiiGuardrailsNotice } from "../pii-guardrails-notice.tsx";

const state = vi.hoisted(() => ({
  terms: {
    kind: "charged",
    monthlyMaximumNanoUsd: 100_000_000_000 as number | null,
    usedNanoUsd: 0 as number | null,
    pausedUntil: null as number | null,
  },
  unavailable: undefined as Record<string, unknown> | undefined,
  plan: {} as { data?: { type: string }; isLoading?: boolean },
  billed: {} as { data?: { currency: string | null } },
}));

vi.mock("../../../behavior/monitor-api.ts", () => ({
  monitorApi: {
    monitors: {
      getPiiCheckTerms: { useQuery: () => ({ data: state.terms, isError: false }) },
    },
    evaluations: {
      availableEvaluators: {
        useQuery: () => ({
          data: { "presidio/pii_detection": { unavailable: state.unavailable } },
          isError: false,
        }),
      },
    },
    plan: {
      getActivePlan: {
        useQuery: (_input: unknown, { enabled }: { enabled: boolean }) =>
          enabled ? state.plan : {},
      },
    },
    currency: {
      billedCurrency: { useQuery: () => state.billed },
      detectCurrency: { useQuery: () => ({ data: { currency: "USD" } }) },
    },
  },
}));

const show = ({ mayReadPlan = true } = {}) =>
  renderWithMonitorHost(
    <PiiGuardrailsNotice projectId="proj-1" />,
    new FakeMonitorHost({
      scope: { organizationId: "org-1" },
      grants: new Set([
        "evaluations:view",
        "cost:view",
        ...(mayReadPlan ? ["organization:view"] : []),
      ]),
    }),
  );

const OLDER_RUN_SIMPLE_CHECK =
  "Older guardrails run the free simple check. Our PII model also finds names and places it misses. Newer ones check nothing and let everything through, also those that fail closed.";

const CHARGED = {
  kind: "charged",
  monthlyMaximumNanoUsd: 100_000_000_000,
  usedNanoUsd: 0,
  pausedUntil: null,
};

beforeEach(() => {
  state.terms = { ...CHARGED };
  state.unavailable = undefined;
  state.plan = { data: { type: "GROWTH_SEAT_USD_MONTHLY" } };
  state.billed = {};
});

describe("given guardrails that detect PII", () => {
  /** @scenario "The guardrail list says when PII checks need a price or are paused" */
  it("offers the price while no admin accepted it", () => {
    state.terms = { ...CHARGED, kind: "not_accepted" };
    show();

    expect(screen.getByTestId("pii-guardrails-notice")).toHaveTextContent(
      "The price of PII detection is not accepted yet.",
    );
    expect(screen.getByTestId("pii-confirm-price")).toBeInTheDocument();
  });

  /** @scenario "The guardrail list says when PII checks need a price or are paused" */
  it.each([
    { usedNanoUsd: 100_400_000_000, says: "used $100.40 of its $100 monthly maximum" },
    { usedNanoUsd: null, says: "reached its monthly maximum" },
  ])("says until when they let everything through once $says", ({ usedNanoUsd, says }) => {
    state.terms = { ...CHARGED, usedNanoUsd, pausedUntil: Date.UTC(2027, 0, 1, 12) };
    show();

    expect(screen.getByTestId("pii-guardrails-notice")).toHaveTextContent(
      `Your organization ${says} for PII checks. They start again on 1 January. Until then, guardrails that detect PII check nothing and let everything through, also those that fail closed.`,
    );
  });

  /** @scenario "The guardrail list says why PII detection cannot run on this server" */
  it.each([
    {
      where: "on a self-hosted server without the licence",
      kind: "licensed",
      says: "Something is missing. Add it. Until then, guardrails that detect PII check nothing and let everything through, also those that fail closed.",
    },
    {
      where: "in an organization without the plan",
      kind: "charged",
      says: OLDER_RUN_SIMPLE_CHECK,
    },
  ])("says what guardrails do $where", ({ kind, says }) => {
    state.terms = { ...CHARGED, kind };
    state.unavailable = { reason: "Something is missing.", howToEnable: "Add it." };
    show();

    expect(screen.getByTestId("pii-guardrails-notice").textContent).toBe(says);
  });

  /** @scenario "The guardrail list says why PII detection cannot run on this server" */
  it("tells a member who may not upgrade whom to ask", () => {
    state.unavailable = { reason: "It needs a plan.", howToEnable: "Upgrade.", upgrade: true };
    show();

    expect(screen.getByTestId("pii-guardrails-notice").textContent).toBe(
      `${OLDER_RUN_SIMPLE_CHECK} Ask an organization admin about upgrading your plan.`,
    );
  });

  /** @scenario "The guardrail list says when PII checks need a price or are paused" */
  it("names the price where older guardrails run the simple check until it is accepted", () => {
    state.terms = { ...CHARGED, kind: "not_accepted" };
    state.unavailable = {
      reason: "The price is not accepted.",
      howToEnable: "Accept it.",
      link: { label: "Data privacy", href: "/settings/data-privacy" },
    };
    show();

    expect(screen.getByTestId("pii-guardrails-notice").textContent).toBe(
      `${OLDER_RUN_SIMPLE_CHECK} PII detection costs $0.50 per 1M characters it reads. Ask an organization admin to switch it on.`,
    );
  });

  /** @scenario "PII checks paused at the monthly maximum say until when" */
  it.each([
    {
      organization: "with a euro subscription",
      plan: { data: { type: "GROWTH_SEAT_EUR_MONTHLY" } },
      says: "used €85.34 of its €85 monthly maximum",
    },
    {
      organization: "that billing says pays in euros",
      plan: { data: { type: "ENTERPRISE" } },
      billed: { data: { currency: "EUR" } },
      says: "used €85.34 of its €85 monthly maximum",
    },
    {
      organization: "whose currency billing does not know",
      plan: { data: { type: "ENTERPRISE" } },
      billed: { data: { currency: null } },
      says: "reached its monthly maximum",
    },
    {
      organization: "whose plan is still read",
      plan: { isLoading: true },
      says: "reached its monthly maximum",
    },
    {
      organization: "whose plan cannot be read",
      plan: {},
      says: "reached its monthly maximum",
    },
    {
      organization: "whose plan the reader may not see",
      plan: { data: { type: "GROWTH_SEAT_EUR_MONTHLY" } },
      mayReadPlan: false,
      says: "reached its monthly maximum",
    },
  ])("tells an organization $organization that it $says", ({ says, mayReadPlan, ...reads }) => {
    state.plan = reads.plan;
    state.billed = reads.billed ?? {};
    state.terms = {
      ...CHARGED,
      usedNanoUsd: 100_400_000_000,
      pausedUntil: Date.UTC(2027, 0, 1, 12),
    };
    show({ mayReadPlan });

    expect(screen.getByTestId("pii-guardrails-notice")).toHaveTextContent(
      `Your organization ${says} for PII checks. They start again on 1 January.`,
    );
  });

  /** @scenario "The guardrail list says when PII checks need a price or are paused" */
  it.each(["charged", "kept_free", "licensed"])("says nothing under %s", (kind) => {
    state.terms = { ...CHARGED, kind };
    show();

    expect(screen.queryByTestId("pii-guardrails-notice")).toBeNull();
  });
});

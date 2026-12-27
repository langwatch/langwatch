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
}));

vi.mock("../../../behavior/monitor-api.ts", () => ({
  monitorApi: {
    monitors: {
      getPiiCheckTerms: { useQuery: () => ({ data: state.terms, isError: false }) },
    },
  },
}));

const show = (options: ConstructorParameters<typeof FakeMonitorHost>[0] = {}) =>
  renderWithMonitorHost(<PiiGuardrailsNotice projectId="proj-1" />, new FakeMonitorHost(options));

const CHARGED = {
  kind: "charged",
  monthlyMaximumNanoUsd: 100_000_000_000,
  usedNanoUsd: 0,
  pausedUntil: null,
};

beforeEach(() => {
  state.terms = { ...CHARGED };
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
      `Your organization ${says} for PII checks. They start again on 1 January. Until then guardrails that detect PII check nothing and let everything through, also those that fail closed.`,
    );
  });

  /** @scenario "The guardrail list says when PII checks need a price or are paused" */
  it.each([
    { kind: "charged", piiPriced: true },
    { kind: "licensed", piiPriced: false },
    { kind: "not_accepted", piiPriced: false },
  ])("says nothing under $kind with a price: $piiPriced", ({ kind, piiPriced }) => {
    state.terms = { ...CHARGED, kind };
    show({ piiPriced });

    expect(screen.queryByTestId("pii-guardrails-notice")).toBeNull();
  });
});

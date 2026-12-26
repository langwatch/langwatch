/** @vitest-environment jsdom */
/**
 * What a new version is assumed to start while the gateway guardrails are not known.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@langwatch/gateway-client", () => ({
  gatewayClient: {
    gatewayGuardrails: { list: { useQuery: () => ({ data: undefined }) } },
  },
}));

import { useGatewayGuardrails } from "../use-gateway-guardrails.ts";

const PII = { evaluatorType: "presidio/pii_detection", settings: {} };
const LLM_JUDGE = {
  evaluatorType: "langevals/llm_boolean",
  settings: { model: "openai/gpt-5", prompt: "Is {{output}} polite?" },
};
const versionOf = (version: number, config: unknown) => ({
  id: `version_${version}`,
  version,
  type: "evaluator",
  config,
});

describe("given gateway guardrails that could not be read", () => {
  const mayStartPii = ({
    movedLabels,
    versions = [versionOf(2, PII), versionOf(1, LLM_JUDGE)],
  }: {
    movedLabels: string[];
    versions?: ReturnType<typeof versionOf>[];
  }) =>
    renderHook(() =>
      useGatewayGuardrails({ projectId: "project_1", enabled: true }),
    ).result.current.mayStartPii({
      evaluatorId: "evaluator_1",
      isPii: true,
      movedLabels,
      versions,
      labels: [{ label: "production", version: 1 }],
    });

  /** @scenario "The evaluator page asks the price when it cannot read the gateway guardrails" */
  it("may start PII detection at a label that moves from another judge", () => {
    expect(mayStartPii({ movedLabels: ["production"] })).toBe(true);
  });

  /** @scenario "The evaluator page asks the price when it cannot read the gateway guardrails" */
  it("starts nothing when the latest version detected PII and no label moves", () => {
    expect(mayStartPii({ movedLabels: [] })).toBe(false);
  });

  /** @scenario "The evaluator page asks the price when it cannot read the gateway guardrails" */
  it("may start PII detection when the versions could not be read either", () => {
    expect(mayStartPii({ movedLabels: [], versions: [] })).toBe(true);
  });
});

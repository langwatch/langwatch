/**
 * @vitest-environment jsdom
 * @see modules/workflow/specs/workflow-publish-impact.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PublishImpact } from "../publish-impact.tsx";

const reads = vi.hoisted(() => ({
  evaluators: [] as { id: string; name: string; workflowVersionId?: string | null }[],
  monitors: [] as Record<string, unknown>[],
  guardrails: { data: undefined as unknown, isError: false },
  versions: {} as Record<string, unknown>,
}));

const answered = (data: unknown) => ({ data, isLoading: false, isError: false });

vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: {
    evaluators: {
      listByWorkflow: { useQuery: () => answered(reads.evaluators) },
    },
    useQueries: (
      build: (t: {
        evaluators: { listVersions: (input: { evaluatorId: string }) => string };
      }) => string[],
    ) =>
      build({ evaluators: { listVersions: (input) => input.evaluatorId } }).map((id) =>
        answered(reads.versions[id]),
      ),
  },
}));

vi.mock("@langwatch/monitor-client", () => ({
  monitorClient: {
    monitors: { getAllForProject: { useQuery: () => answered(reads.monitors) } },
  },
}));

vi.mock("@langwatch/gateway-client", () => ({
  gatewayClient: {
    gatewayGuardrails: {
      list: {
        useQuery: () => ({
          data: reads.guardrails.data,
          isLoading: false,
          isError: reads.guardrails.isError,
        }),
      },
    },
  },
}));

const monitor = (id: string, evaluatorId: string, executionMode = "ON_MESSAGE") => ({
  id,
  name: `Monitor ${id}`,
  enabled: true,
  executionMode,
  evaluatorId,
  evaluatorLabel: null,
});

function renderImpact() {
  return renderWithDesignSystem(
    <PublishImpact
      workflowId="workflow_1"
      projectId="proj-1"
      workflowVersions={[
        { id: "wv_1", version: "1" },
        { id: "wv_2", version: "2" },
      ]}
    />,
  );
}

afterEach(() => {
  cleanup();
  reads.evaluators = [];
  reads.monitors = [];
  reads.guardrails = { data: undefined, isError: false };
  reads.versions = {};
});

describe("<PublishImpact />", () => {
  describe("when online evaluations and guardrails follow the workflow", () => {
    /** @scenario "The Publish dialog lists the online evaluations and guardrails the new version changes" */
    it("lists them under what publishing changes", () => {
      reads.evaluators = [{ id: "eval_1", name: "Judge", workflowVersionId: null }];
      reads.monitors = [monitor("m1", "eval_1"), monitor("m2", "eval_1", "AS_GUARDRAIL")];
      reads.guardrails = {
        data: [{ id: "g1", name: "PII gate", evaluatorId: "eval_1", archivedAt: null }],
        isError: false,
      };

      renderImpact();

      const changes = screen.getByTestId("publish-impact-changes");
      expect(
        within(changes).getByText("Publishing changes these online evaluations and guardrails"),
      ).toBeInTheDocument();
      expect(within(changes).getByText("Monitor m1")).toBeInTheDocument();
      expect(within(changes).getByText("Monitor m2")).toBeInTheDocument();
      expect(within(changes).getByText("PII gate")).toBeInTheDocument();
      expect(screen.queryByTestId("publish-impact-unaffected")).not.toBeInTheDocument();
    });
  });

  describe("when the evaluator is pinned", () => {
    /** @scenario "The Publish dialog lists pinned online evaluations and guardrails as not affected" */
    it("lists them as not affected with the version each stays on", () => {
      reads.evaluators = [{ id: "eval_1", name: "Judge", workflowVersionId: "wv_1" }];
      reads.monitors = [monitor("m1", "eval_1")];
      reads.guardrails = {
        data: [{ id: "g1", name: "PII gate", evaluatorId: "eval_1", archivedAt: null }],
        isError: false,
      };

      renderImpact();

      const unaffected = screen.getByTestId("publish-impact-unaffected");
      expect(within(unaffected).getByText("Not affected")).toBeInTheDocument();
      expect(
        within(screen.getByTestId("publish-impact-monitor:m1")).getByText("Stays on version 1"),
      ).toBeInTheDocument();
      expect(
        within(screen.getByTestId("publish-impact-gateway-guardrail:g1")).getByText(
          "Stays on version 1",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("publish-impact-changes")).not.toBeInTheDocument();
    });
  });

  describe("when the person may not read gateway guardrails", () => {
    /** @scenario "A guardrail read the person may not make leaves guardrails out of the Publish dialog" */
    it("lists the monitors and leaves guardrails out", () => {
      reads.evaluators = [{ id: "eval_1", name: "Judge", workflowVersionId: null }];
      reads.monitors = [monitor("m1", "eval_1")];
      reads.guardrails = { data: undefined, isError: true };

      renderImpact();

      expect(screen.getByText("Monitor m1")).toBeInTheDocument();
      expect(screen.queryByText("PII gate")).not.toBeInTheDocument();
    });
  });

  it("renders nothing when nothing runs the workflow", () => {
    reads.evaluators = [{ id: "eval_1", name: "Judge", workflowVersionId: null }];

    renderImpact();

    expect(screen.queryByTestId("publish-impact")).not.toBeInTheDocument();
  });
});

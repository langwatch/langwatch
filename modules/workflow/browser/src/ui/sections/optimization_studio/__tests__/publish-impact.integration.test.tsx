/**
 * @vitest-environment jsdom
 * @see modules/workflow/specs/workflow-publish-impact.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PublishImpact } from "../publish-impact.tsx";

const reads = vi.hoisted(() => ({
  monitors: {
    data: [] as Record<string, unknown>[] | undefined,
    isLoading: false,
    isError: false,
    refetch: (() => undefined) as () => unknown,
  },
  guardrails: {
    data: undefined as unknown,
    isLoading: false,
    isError: false,
    error: null as unknown,
    refetch: (() => undefined) as () => unknown,
  },
}));

vi.mock("@langwatch/monitor-client", () => ({
  monitorClient: {
    monitors: { getAllForProject: { useQuery: () => reads.monitors } },
  },
}));

vi.mock("@langwatch/gateway-client", () => ({
  gatewayClient: {
    gatewayGuardrails: { list: { useQuery: () => reads.guardrails } },
  },
}));

function evaluator(workflowVersionId: string | null) {
  return { type: "workflow", workflowId: "workflow_1", workflowVersionId, archivedAt: null };
}

const monitor = ({
  id,
  workflowVersionId = null,
  executionMode = "ON_MESSAGE",
}: {
  id: string;
  workflowVersionId?: string | null;
  executionMode?: string;
}) => ({
  id,
  name: `Monitor ${id}`,
  enabled: true,
  executionMode,
  level: "trace",
  evaluatorId: "eval_1",
  evaluator: evaluator(workflowVersionId),
});

function answerMonitors(data: Record<string, unknown>[]) {
  reads.monitors = { ...reads.monitors, data, isLoading: false, isError: false };
}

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
  reads.monitors = { data: [], isLoading: false, isError: false, refetch: () => undefined };
  reads.guardrails = {
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    refetch: () => undefined,
  };
});

describe("<PublishImpact />", () => {
  describe("when online evaluations and guardrails follow the workflow", () => {
    /** @scenario "The Publish dialog lists the online evaluations and guardrails the new version changes" */
    it("lists them under what publishing changes", () => {
      answerMonitors([monitor({ id: "m1" }), monitor({ id: "m2", executionMode: "AS_GUARDRAIL" })]);
      reads.guardrails = {
        ...reads.guardrails,
        data: [{ id: "g1", name: "PII gate", evaluatorId: "eval_1", archivedAt: null }],
        isLoading: false,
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
      answerMonitors([
        monitor({ id: "m1", workflowVersionId: "wv_1" }),
        monitor({ id: "gm", workflowVersionId: "wv_1", executionMode: "AS_GUARDRAIL" }),
      ]);
      reads.guardrails = {
        ...reads.guardrails,
        data: [{ id: "g1", name: "PII gate", evaluatorId: "eval_1", archivedAt: null }],
        isLoading: false,
        isError: false,
      };

      renderImpact();

      const unaffected = screen.getByTestId("publish-impact-unaffected");
      expect(within(unaffected).getByText("Not affected")).toBeInTheDocument();
      expect(
        within(screen.getByTestId("publish-impact-monitor:m1")).getByText("Stays on version 1"),
      ).toBeInTheDocument();
      expect(
        within(screen.getByTestId("publish-impact-gateway-guardrail:g1:gm")).getByText(
          "Stays on version 1",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("publish-impact-changes")).not.toBeInTheDocument();
    });
  });

  describe("when the person may not read gateway guardrails", () => {
    /** @scenario "A guardrail read the person may not make leaves guardrails out of the Publish dialog" */
    it("lists the monitors and leaves guardrails out", () => {
      answerMonitors([monitor({ id: "m1" })]);
      reads.guardrails = {
        ...reads.guardrails,
        isError: true,
        error: { data: { code: "FORBIDDEN", httpStatus: 403 } },
      };

      renderImpact();

      expect(screen.getByText("Monitor m1")).toBeInTheDocument();
      expect(screen.queryByText("PII gate")).not.toBeInTheDocument();
      expect(screen.queryByTestId("publish-impact-error")).not.toBeInTheDocument();
    });

    /** @scenario "A guardrail read refused after an earlier answer drops the guardrails it showed" */
    it("leaves out the guardrails an earlier read returned", () => {
      answerMonitors([monitor({ id: "m1", executionMode: "AS_GUARDRAIL" })]);
      reads.guardrails = {
        ...reads.guardrails,
        data: [{ id: "g1", name: "PII gate", evaluatorId: "eval_1", archivedAt: null }],
        isError: true,
        error: { data: { code: "FORBIDDEN", httpStatus: 403 } },
      };

      renderImpact();

      expect(screen.getByText("Monitor m1")).toBeInTheDocument();
      expect(screen.queryByText("PII gate")).not.toBeInTheDocument();
      expect(screen.queryByTestId("publish-impact-error")).not.toBeInTheDocument();
    });
  });

  describe("when the gateway guardrails cannot be read for another reason", () => {
    /** @scenario "The Publish dialog offers a retry when it cannot read the gateway guardrails" */
    it("says so and reads the guardrails again on Retry", () => {
      const refetch = vi.fn();
      answerMonitors([monitor({ id: "m1" })]);
      reads.guardrails = {
        ...reads.guardrails,
        isError: true,
        error: { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } },
        refetch,
      };

      renderImpact();

      expect(screen.getByTestId("publish-impact-error")).toBeInTheDocument();
      expect(screen.queryByText("Monitor m1")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId("publish-impact-retry"));
      expect(refetch).toHaveBeenCalledOnce();
    });
  });

  describe("when the online evaluations are still being read", () => {
    /** @scenario "The Publish dialog says it is checking while it reads the online evaluations" */
    it("says it is checking", () => {
      reads.monitors = { ...reads.monitors, data: undefined, isLoading: true };

      renderImpact();

      expect(screen.getByTestId("publish-impact-loading")).toHaveTextContent(
        "Checking online evaluations and guardrails",
      );
    });
  });

  describe("when the online evaluations cannot be read", () => {
    /** @scenario "The Publish dialog offers a retry when it cannot read the online evaluations" */
    it("says so and reads them again on Retry", () => {
      const refetch = vi.fn();
      reads.monitors = { data: undefined, isLoading: false, isError: true, refetch };

      renderImpact();

      expect(screen.getByTestId("publish-impact-error")).toBeInTheDocument();
      fireEvent.click(screen.getByTestId("publish-impact-retry"));
      expect(refetch).toHaveBeenCalledOnce();
    });
  });

  it("renders nothing when nothing runs the workflow", () => {
    answerMonitors([]);

    renderImpact();

    expect(screen.queryByTestId("publish-impact")).not.toBeInTheDocument();
  });
});

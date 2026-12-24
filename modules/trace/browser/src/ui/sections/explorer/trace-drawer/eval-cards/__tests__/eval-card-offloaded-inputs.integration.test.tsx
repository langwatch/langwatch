/**
 * Evaluation inputs that were too large to keep whole reach the drawer as a preview.
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const getEvaluationInputsUseQueryMock = vi.hoisted(() => vi.fn());

vi.mock("../../../../../../behavior/trace-api.ts", () => ({
  api: {
    evaluations: {
      getEvaluationInputs: { useQuery: getEvaluationInputsUseQueryMock },
    },
  },
}));

vi.mock("../../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "project_test" },
    organization: {},
    team: undefined,
    isFetching: false,
  }),
}));

vi.mock("../../../../../../behavior/explorer/use-trace-query-args.ts", () => ({
  useTraceQueryArgs: () => ({ projectId: "project_test", tenantId: null }),
}));

import { EvalCard } from "../eval-card.tsx";
import type { EvalEntry } from "../utils.ts";

const PREVIEW = '{"input":"the start of a very long prompt';

/** What evaluation stores in place of inputs whose object store write failed. */
const offloadFailedMarker = {
  __lw_stored_object: {
    id: "",
    sizeBytes: 2_000_000,
    sha256: null,
    preview: PREVIEW,
    truncatedPreview: true,
    offloadFailed: true,
  },
};

const baseEval: EvalEntry = {
  name: "Toxicity",
  score: true,
  scoreType: "boolean",
  status: "pass",
  evaluationId: "eval-1",
};

function answerWith(data: unknown) {
  getEvaluationInputsUseQueryMock.mockImplementation(
    (_input: unknown, opts: { enabled?: boolean }) => ({
      data: opts?.enabled ? data : undefined,
      isLoading: false,
    }),
  );
}

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("EvalCard given an evaluation whose inputs are kept only as a preview", () => {
  describe("when the card's details are expanded", () => {
    /** @scenario "Inputs kept only as a preview show the preview with a notice" */
    it("shows the notice and the preview, never the marker key", () => {
      answerWith({ previewOnly: true, preview: PREVIEW, truncated: true });

      renderWithDesignSystem(<EvalCard eval_={baseEval} />);
      fireEvent.click(screen.getByText("Show details"));

      expect(screen.getByText("Inputs too large, preview only")).toBeInTheDocument();
      expect(screen.getByText(`${PREVIEW}…`)).toBeInTheDocument();
      expect(screen.queryByText("__lw_stored_object")).not.toBeInTheDocument();
      expect(screen.queryByText("previewOnly")).not.toBeInTheDocument();
    });

    /** @scenario "Inputs kept only as a preview show the preview with a notice" */
    it("shows the preview when an older server answers the raw marker", () => {
      answerWith(offloadFailedMarker);

      renderWithDesignSystem(<EvalCard eval_={baseEval} />);
      fireEvent.click(screen.getByText("Show details"));

      expect(screen.getByText("Inputs too large, preview only")).toBeInTheDocument();
      expect(screen.getByText(`${PREVIEW}…`)).toBeInTheDocument();
      expect(screen.queryByText("__lw_stored_object")).not.toBeInTheDocument();
    });
  });
});

describe("EvalCard given a verdict list that carries the offload marker as inputs", () => {
  describe("when the card's details are expanded", () => {
    /** @scenario "A verdict list that carries an offload marker asks for the inputs instead" */
    it("asks evaluation for the inputs and shows what it answers", () => {
      answerWith({ input: "the resolved prompt" });

      renderWithDesignSystem(<EvalCard eval_={{ ...baseEval, inputs: offloadFailedMarker }} />);
      fireEvent.click(screen.getByText("Show details"));

      expect(getEvaluationInputsUseQueryMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ evaluationId: "eval-1" }),
        expect.objectContaining({ enabled: true }),
      );
      expect(screen.getByText("the resolved prompt")).toBeInTheDocument();
      expect(screen.queryByText("__lw_stored_object")).not.toBeInTheDocument();
    });

    /** @scenario "A verdict list that carries an offload marker asks for the inputs instead" */
    it("keeps the list's preview when asking for the inputs fails", () => {
      getEvaluationInputsUseQueryMock.mockReturnValue({
        data: undefined,
        isLoading: false,
        isError: true,
      });

      renderWithDesignSystem(<EvalCard eval_={{ ...baseEval, inputs: offloadFailedMarker }} />);
      fireEvent.click(screen.getByText("Show details"));

      expect(screen.getByText("Inputs too large, preview only")).toBeInTheDocument();
      expect(screen.queryByText("No inputs recorded")).not.toBeInTheDocument();
    });
  });
});

describe("EvalCard given ordinary inputs whose fields look like a preview", () => {
  describe("when the card's details are expanded", () => {
    /** @scenario "Inputs already present are shown without an extra request" */
    it("shows them as inputs, not as a preview", () => {
      answerWith(undefined);

      renderWithDesignSystem(
        <EvalCard
          eval_={{
            ...baseEval,
            inputs: { previewOnly: true, preview: "abc", truncated: false },
          }}
        />,
      );
      fireEvent.click(screen.getByText("Show details"));

      expect(screen.getByText("previewOnly")).toBeInTheDocument();
      expect(screen.queryByText("Inputs too large, preview only")).not.toBeInTheDocument();
    });

    /** @scenario "Inputs already present are shown without an extra request" */
    it("keeps a record that holds the marker key beside other fields as inputs", () => {
      answerWith(undefined);

      renderWithDesignSystem(
        <EvalCard
          eval_={{
            ...baseEval,
            inputs: { __lw_stored_object: { note: "user data" }, question: "kept" },
          }}
        />,
      );
      fireEvent.click(screen.getByText("Show details"));

      expect(screen.getByText("kept")).toBeInTheDocument();
      expect(screen.queryByText("Inputs too large, preview only")).not.toBeInTheDocument();
    });
  });
});

/** What a batch item's run stores in place of its inputs (ADR-267). */
const batchItemMarker = {
  __lw_stored_object: {
    id: "",
    sizeBytes: 40,
    sha256: null,
    preview: '{"input":"what is the refund policy?"}',
    truncatedPreview: false,
    batchItem: {
      monitorId: "monitor-1",
      traceId: "trace-1",
      conversationId: null,
      periodStartMs: 1_700_000_000_000,
      periodEndMs: 1_700_003_600_000,
    },
  },
};

describe("EvalCard given a batch-level result that stored only its preview", () => {
  describe("when the card's details are expanded", () => {
    /** @scenario "A batch-level result shows the inputs read again from its trace" */
    it("asks evaluation for the inputs and shows them in full", () => {
      answerWith({ input: "what is the refund policy? and the rest of the trace" });

      renderWithDesignSystem(<EvalCard eval_={{ ...baseEval, inputs: batchItemMarker }} />);
      fireEvent.click(screen.getByText("Show details"));

      expect(getEvaluationInputsUseQueryMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ evaluationId: "eval-1" }),
        expect.objectContaining({ enabled: true }),
      );
      expect(
        screen.getByText("what is the refund policy? and the rest of the trace"),
      ).toBeInTheDocument();
      expect(screen.queryByText("__lw_stored_object")).not.toBeInTheDocument();
    });

    /** @scenario "A batch-level result shows the inputs read again from its trace" */
    it("shows the preview when the server answers only the stored marker", () => {
      answerWith(batchItemMarker);

      renderWithDesignSystem(<EvalCard eval_={{ ...baseEval, inputs: batchItemMarker }} />);
      fireEvent.click(screen.getByText("Show details"));

      expect(screen.getByText('{"input":"what is the refund policy?"}')).toBeInTheDocument();
      expect(screen.queryByText("__lw_stored_object")).not.toBeInTheDocument();
      expect(screen.queryByText("batchItem")).not.toBeInTheDocument();
    });
  });
});

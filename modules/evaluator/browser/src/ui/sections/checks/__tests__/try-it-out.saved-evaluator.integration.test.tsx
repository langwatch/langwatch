// @vitest-environment jsdom

/**
 * "Try it out" names the saved evaluator its settings come from, and says why a sample was refused.
 * @see modules/evaluator/specs/retired-evaluators.feature, specs/auth/sign-up-screening.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { useForm } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { runEvaluation, traces } = vi.hoisted(() => ({
  runEvaluation: vi.fn(),
  traces: [
    {
      trace_id: "trace-1",
      project_id: "proj-1",
      timestamps: { started_at: 0, inserted_at: 0, updated_at: 0 },
      metadata: {},
      input: { value: "Hi" },
      output: { value: "Hello" },
      spans: [],
    },
  ],
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "proj-1", slug: "proj-1" } }),
}));
vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => ({ openDrawer: vi.fn() }),
}));
vi.mock("@langwatch/browser-host/period-selector", () => ({
  PeriodSelector: () => null,
  usePeriodSelector: () => ({
    period: { startDate: new Date(0), endDate: new Date(1) },
    mode: "relative",
    setPeriod: vi.fn(),
    setRelativePeriod: vi.fn(),
  }),
}));
vi.mock("../../analytics/use-filter-params.ts", () => ({
  useFilterParams: () => ({ filterParams: { projectId: "proj-1" } }),
}));
vi.mock("../../analytics/filters/filter-toggle.tsx", () => ({ FilterToggle: () => null }));
vi.mock("../../../../behavior/lent-peers.tsx", () => ({ FilterSidebar: () => null }));
vi.mock("../../../../behavior/lent-workflow.tsx", () => ({
  HoverableBigText: ({ children }: { children: ReactNode }) => <>{children}</>,
  RedactedField: () => null,
}));
vi.mock("../../../../behavior/evaluator-api.ts", () => ({
  evaluatorApi: {
    traces: {
      getSampleTraces: {
        useQuery: () => ({ data: traces, isLoading: false, isFetching: false, refetch: vi.fn() }),
      },
    },
    evaluations: { runEvaluation: { useMutation: () => ({ mutate: runEvaluation }) } },
  },
}));

import type { CheckConfigFormData } from "../check-config-form.tsx";
import { TryItOut } from "../try-it-out.tsx";

const JUDGE = "langevals/llm_boolean";

function Panel({ checkType }: { checkType: string }) {
  const form = useForm<CheckConfigFormData>({
    defaultValues: {
      name: "Check",
      checkType,
      sample: 1,
      preconditions: [],
      settings: {},
      mappings: { mapping: {}, expansions: [] },
    },
  });
  const savedEvaluator = { checkType: JUDGE, id: "evaluator-1", version: 2 };
  return <TryItOut form={form} savedEvaluator={savedEvaluator} />;
}

beforeEach(() => {
  runEvaluation.mockReset();
});
afterEach(() => cleanup());

describe("<TryItOut/>", () => {
  /** @scenario "A moved check tried out on samples names its saved evaluator" */
  it("runs a sample with the saved evaluator and the version it runs", async () => {
    renderWithDesignSystem(<Panel checkType={JUDGE} />);
    await userEvent.click(screen.getByRole("button", { name: /Run on samples/ }));

    await waitFor(() => expect(runEvaluation).toHaveBeenCalledTimes(1));
    expect(runEvaluation.mock.calls[0]?.[0]).toMatchObject({
      evaluatorType: JUDGE,
      evaluatorId: "evaluator-1",
      evaluatorVersion: 2,
    });
  });

  /** @scenario "A moved check tried out on samples names its saved evaluator" */
  it("names no saved evaluator once another check is picked", async () => {
    renderWithDesignSystem(<Panel checkType="langevals/basic" />);
    await userEvent.click(screen.getByRole("button", { name: /Run on samples/ }));

    await waitFor(() => expect(runEvaluation).toHaveBeenCalledTimes(1));
    expect(runEvaluation.mock.calls[0]?.[0]).not.toHaveProperty("evaluatorId");
  });

  /** @scenario "Every screen a held person can be refused on shows the held message" */
  it("says in the sample's row that the account is being reviewed, never the code", async () => {
    const code = "account_under_review";
    const refusal = Object.assign(new Error(code), {
      data: { error: { code, meta: {}, httpStatus: 403, fault: "customer", retryable: false } },
    });
    runEvaluation.mockImplementation(
      (_input: unknown, { onError }: { onError: (error: Error) => void }) => onError(refusal),
    );
    renderWithDesignSystem(<Panel checkType={JUDGE} />);
    await userEvent.click(screen.getByRole("button", { name: /Run on samples/ }));

    expect(await screen.findByText(/We're checking your account/)).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(code))).not.toBeInTheDocument();
  });
});

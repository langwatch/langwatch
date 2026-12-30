/**
 * @vitest-environment jsdom
 * Spec: modules/evaluator/specs/evaluator-versioning.feature
 */

import type { PiiPriceQuestionProps } from "@langwatch/monitor-client";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@langwatch/browser-host/lent", () => ({
  useLent: () =>
    function PriceQuestion({ movedLabels, onConfirm, onClose }: PiiPriceQuestionProps) {
      return (
        <div data-testid="pii-price-question">
          <p>{`${movedLabels?.evaluatorId}: ${movedLabels?.labels.join()}`}</p>
          <button onClick={() => onConfirm({})}>Switch on</button>
          <button onClick={onClose}>Not now</button>
        </div>
      );
    },
}));

import { EvaluatorHistoryPanel } from "../evaluator-history-panel.tsx";
import { renderWithEvaluatorHost } from "./testing.tsx";

const calls = vi.hoisted(() => ({
  versionsFailed: false,
  assignLabel: vi.fn(async (input: unknown) => input),
  removeLabel: vi.fn(async () => undefined),
  invalidateVersions: vi.fn(async () => undefined),
}));

const versions = vi.hoisted(() => {
  const ada = { id: "user_ada", name: "Ada", email: "ada@example.com" };
  const row = (version: number, labels: string[], commitMessage: string | null) => ({
    id: `version_${version}`,
    evaluatorId: "eval_1",
    projectId: "proj-1",
    version,
    name: "Answer relevancy",
    type: "evaluator",
    config: {} as Record<string, unknown>,
    workflowId: null,
    commitMessage,
    authorId: ada.id,
    authorKind: "user",
    author: ada,
    createdAt: new Date("2026-08-01T00:00:00Z"),
    labels,
  });
  return {
    versions: [row(2, [], "Raise the threshold"), row(1, ["production"], null)],
    labels: [
      {
        label: "production",
        versionId: "version_1",
        version: 1,
        updatedAt: new Date("2026-08-01T00:00:00Z"),
        updatedById: "user_ada",
      },
    ],
    availableLabels: ["production", "staging"],
  };
});

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ closeDrawer: () => undefined }),
}));

vi.mock("@langwatch/evaluator-client", () => {
  const mutation = (spy: (input: never) => Promise<unknown>) => ({
    useMutation: () => ({ mutateAsync: spy, isPending: false }),
  });
  return {
    evaluatorClient: {
      useUtils: () => ({
        evaluators: { listVersions: { invalidate: calls.invalidateVersions } },
      }),
      evaluators: {
        getHistory: { useQuery: () => ({ data: [], isLoading: false, isError: false }) },
        listVersions: {
          useQuery: () =>
            calls.versionsFailed
              ? { data: undefined, isLoading: false, isError: true }
              : { data: versions, isLoading: false, isError: false },
        },
        assignLabel: mutation(calls.assignLabel),
        removeLabel: mutation(calls.removeLabel),
      },
    },
  };
});

afterEach(() => {
  cleanup();
  calls.versionsFailed = false;
  for (const row of versions.versions) row.config = {};
});

describe("the evaluator history drawer", () => {
  /** @scenario "The evaluator drawer shows versions and opens the deploy dialog" */
  it("lists the versions newest first and deploys staging to a version", async () => {
    renderWithEvaluatorHost(
      <EvaluatorHistoryPanel evaluatorId="eval_1" evaluatorName="Answer relevancy" />,
    );

    const list = await screen.findByTestId("evaluator-versions");
    expect(
      within(list)
        .getAllByText(/^v\d$/)
        .map((node) => node.textContent),
    ).toEqual(["v2", "v1"]);
    expect(within(list).getByText("production")).toBeInTheDocument();
    expect(within(list).getByText("Raise the threshold")).toBeInTheDocument();
    expect(within(list).getAllByText(/^Ada ·/)).toHaveLength(2);

    await userEvent.click(screen.getByRole("button", { name: "Deploy" }));
    const dialog = await screen.findByRole("dialog");
    for (const label of ["latest", "production", "staging"]) {
      expect(within(dialog).getByText(label)).toBeInTheDocument();
    }

    await userEvent.click(within(dialog).getAllByRole("combobox")[1]!);
    await userEvent.click(await screen.findByRole("option", { name: /v2/ }));
    await userEvent.click(screen.getByTestId("evaluator-deploy-save"));

    await waitFor(() =>
      expect(calls.assignLabel).toHaveBeenCalledWith({
        projectId: "proj-1",
        evaluatorId: "eval_1",
        label: "staging",
        version: 2,
      }),
    );
    expect(calls.removeLabel).not.toHaveBeenCalled();
    expect(calls.invalidateVersions).toHaveBeenCalled();
  });

  /** @scenario "The deploy dialog adds a custom label and refuses a reserved one" */
  it("adds a custom label, refuses a reserved one and cancels with Escape", async () => {
    calls.assignLabel.mockClear();
    renderWithEvaluatorHost(
      <EvaluatorHistoryPanel evaluatorId="eval_1" evaluatorName="Answer relevancy" />,
    );
    await screen.findByTestId("evaluator-versions");
    await userEvent.click(screen.getByRole("button", { name: "Deploy" }));
    const dialog = await screen.findByRole("dialog");

    await userEvent.click(within(dialog).getByRole("button", { name: "+ Add label" }));
    await userEvent.type(within(dialog).getByPlaceholderText(/label name/i), "2");
    expect(within(dialog).getByText(/numbers pick versions/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Add" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    expect(within(dialog).queryByPlaceholderText(/label name/i)).not.toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "+ Add label" }));
    await userEvent.type(within(dialog).getByPlaceholderText(/label name/i), "canary{Enter}");
    expect(within(dialog).getByText("canary")).toBeInTheDocument();
    await userEvent.click(within(dialog).getAllByRole("combobox").at(-1)!);
    await userEvent.click(await screen.findByRole("option", { name: /v1/ }));
    await userEvent.click(screen.getByTestId("evaluator-deploy-save"));

    await waitFor(() =>
      expect(calls.assignLabel).toHaveBeenCalledWith({
        projectId: "proj-1",
        evaluatorId: "eval_1",
        label: "canary",
        version: 1,
      }),
    );
  });

  /** @scenario "The deploy dialog adds a custom label and refuses a reserved one" */
  it("drops a label name left half typed once the dialog saves", async () => {
    renderWithEvaluatorHost(
      <EvaluatorHistoryPanel evaluatorId="eval_1" evaluatorName="Answer relevancy" />,
    );
    await screen.findByTestId("evaluator-versions");
    await userEvent.click(screen.getByRole("button", { name: "Deploy" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "+ Add label" }));
    await userEvent.type(within(dialog).getByPlaceholderText(/label name/i), "half");
    await userEvent.click(screen.getByTestId("evaluator-deploy-save"));

    await waitFor(() =>
      expect(screen.queryByPlaceholderText(/label name/i)).not.toBeInTheDocument(),
    );
    await userEvent.click(screen.getByRole("button", { name: "Deploy" }));
    await screen.findByTestId("evaluator-deploy-save");
    expect(screen.queryByPlaceholderText(/label name/i)).not.toBeInTheDocument();
  });

  /** @scenario "A failed label save shows the registered error and reads the labels again" */
  it("shows the registered copy for a refused label and reads the labels again", async () => {
    calls.assignLabel.mockRejectedValueOnce({
      code: "evaluator_version_not_found",
      httpStatus: 404,
      meta: {},
    });
    calls.invalidateVersions.mockClear();
    renderWithEvaluatorHost(
      <EvaluatorHistoryPanel evaluatorId="eval_1" evaluatorName="Answer relevancy" />,
    );
    await screen.findByTestId("evaluator-versions");
    await userEvent.click(screen.getByRole("button", { name: "Deploy" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getAllByRole("combobox")[1]!);
    await userEvent.click(await screen.findByRole("option", { name: /v2/ }));
    await userEvent.click(screen.getByTestId("evaluator-deploy-save"));

    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toMatch(/^That evaluator version doesn't exist/);
    expect(alert.textContent).not.toContain("evaluator_version_not_found");
    expect(calls.invalidateVersions).toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  /** Moves production from v1 to v2 and presses Save. */
  const moveProduction = async () => {
    calls.assignLabel.mockClear();
    renderWithEvaluatorHost(
      <EvaluatorHistoryPanel evaluatorId="eval_1" evaluatorName="Answer relevancy" />,
    );
    await screen.findByTestId("evaluator-versions");
    await userEvent.click(screen.getByRole("button", { name: "Deploy" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getAllByRole("combobox")[0]!);
    await userEvent.click(await screen.findByRole("option", { name: /v2/ }));
    await userEvent.click(screen.getByTestId("evaluator-deploy-save"));
  };
  const PII = { evaluatorType: "presidio/pii_detection" };

  /** @scenario "The deploy dialog says which guardrail a label move would stop" */
  it("names the guardrail and the label when the move is refused", async () => {
    calls.assignLabel.mockRejectedValueOnce({
      code: "evaluator_guardrails_stopped",
      httpStatus: 409,
      meta: { evaluatorId: "eval_1", guardrails: ["Block refunds"], label: "production" },
    });
    await moveProduction();

    const dialog = await screen.findByRole("dialog");
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      'The guardrail Block refunds runs this evaluator at the label "production"',
    );
    expect(alert).toHaveTextContent("choose another label for it");
    expect(screen.getByTestId("evaluator-deploy-save")).toBeInTheDocument();
  });

  /** @scenario "Moving a deploy label to PII detection asks for the price" */
  it("asks the price before a label moves to PII detection, and moves it on the yes", async () => {
    versions.versions[0]!.config = PII;
    await moveProduction();

    expect(await screen.findByTestId("pii-price-question")).toHaveTextContent("eval_1: production");
    expect(calls.assignLabel).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText("Switch on"), { pointerEventsCheck: 0 });

    await waitFor(() =>
      expect(calls.assignLabel).toHaveBeenCalledWith(
        expect.objectContaining({ label: "production", version: 2 }),
      ),
    );
  });

  /** @scenario "Moving a deploy label to PII detection asks for the price" */
  it("moves no label and keeps the dialog open when the member says not now", async () => {
    versions.versions[0]!.config = PII;
    await moveProduction();
    await userEvent.click(await screen.findByText("Not now"), { pointerEventsCheck: 0 });

    expect(screen.queryByTestId("pii-price-question")).toBeNull();
    expect(calls.assignLabel).not.toHaveBeenCalled();
    expect(screen.getByTestId("evaluator-deploy-save")).toBeInTheDocument();
  });

  /** @scenario "Closing the deploy dialog drops a label move that is still asked about" */
  it("moves no label once the deploy dialog is closed with the price still asked", async () => {
    versions.versions[0]!.config = PII;
    await moveProduction();
    const question = await screen.findByTestId("pii-price-question");
    const yes = within(question.parentElement!).getByText("Switch on");
    fireEvent.click(screen.getByRole("button", { name: "Cancel", hidden: true }));

    await waitFor(() => expect(screen.queryByTestId("pii-price-question")).toBeNull());
    fireEvent.click(yes);
    expect(calls.assignLabel).not.toHaveBeenCalled();
  });

  /** @scenario "Moving a deploy label to PII detection asks for the price" */
  it("asks nothing when the label's version detects PII already", async () => {
    for (const row of versions.versions) row.config = PII;
    await moveProduction();

    await waitFor(() => expect(calls.assignLabel).toHaveBeenCalledOnce());
    expect(screen.queryByTestId("pii-price-question")).toBeNull();
  });

  /** @scenario "The evaluator drawer says when its versions fail to load" */
  it("says the versions failed to load and offers no Deploy action", async () => {
    calls.versionsFailed = true;
    renderWithEvaluatorHost(
      <EvaluatorHistoryPanel evaluatorId="eval_1" evaluatorName="Answer relevancy" />,
    );

    expect(await screen.findByText("Failed to load versions.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Deploy" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("evaluator-versions")).not.toBeInTheDocument();
  });
});

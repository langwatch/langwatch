/**
 * @vitest-environment jsdom
 * @see modules/evaluator/specs/evaluator-workflow-version.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkflowVersionNotice } from "../workflow-version-notice.tsx";

const calls = vi.hoisted(() => ({
  useWorkflowVersion: vi.fn(),
  followLatestWorkflowVersion: vi.fn(),
  invalidate: vi.fn(async () => undefined),
}));

vi.mock("@langwatch/browser-host/toaster", () => ({ toaster: { create: vi.fn() } }));
vi.mock("@langwatch/browser-host/errors", () => ({ showErrorToast: vi.fn() }));

vi.mock("@langwatch/evaluator-client", () => {
  const mutation = (spy: (input: unknown) => void) => ({
    useMutation: () => ({ mutate: spy, isPending: false }),
  });
  const invalidator = { invalidate: calls.invalidate };
  return {
    evaluatorClient: {
      useUtils: () => ({
        evaluators: { getById: invalidator, getAll: invalidator, listVersions: invalidator },
      }),
      evaluators: {
        useWorkflowVersion: mutation(calls.useWorkflowVersion),
        followLatestWorkflowVersion: mutation(calls.followLatestWorkflowVersion),
      },
    },
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const scope = { evaluatorId: "eval_1", projectId: "proj-1" };

describe("<WorkflowVersionNotice />", () => {
  describe("when the evaluator follows the published version", () => {
    /** @scenario "Staying on a version pins the evaluator" */
    it("pins the published version when the person ticks stay on version", async () => {
      renderWithDesignSystem(
        <WorkflowVersionNotice
          notice={{ kind: "following", published: "2", publishedId: "workflow_1_v2" }}
          {...scope}
        />,
      );

      const pin = screen.getByRole("checkbox", { name: "Stay on version 2" });
      expect(pin).not.toBeChecked();
      expect(
        screen.getByText("Uses the latest published version. Publishing a new version changes it."),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("workflow-version-notice")).not.toBeInTheDocument();

      await userEvent.click(screen.getByText("Stay on version 2"));

      await waitFor(() =>
        expect(calls.useWorkflowVersion).toHaveBeenCalledWith({
          id: "eval_1",
          projectId: "proj-1",
          workflowVersionId: "workflow_1_v2",
        }),
      );
      expect(calls.followLatestWorkflowVersion).not.toHaveBeenCalled();
    });
  });

  describe("when the evaluator is pinned to an older version", () => {
    const notice = {
      kind: "pinned",
      pinned: "1",
      published: "2",
      publishedId: "workflow_1_v2",
      update: "newer",
    } as const;

    /** @scenario "Unticking stay on version unpins the evaluator" */
    it("unpins the evaluator when the person unticks stay on version", async () => {
      renderWithDesignSystem(<WorkflowVersionNotice notice={notice} {...scope} />);

      expect(screen.getByRole("checkbox", { name: "Stay on version 1" })).toBeChecked();
      expect(screen.getByText("Publishing a new version does not change it.")).toBeInTheDocument();

      await userEvent.click(screen.getByText("Stay on version 1"));

      await waitFor(() =>
        expect(calls.followLatestWorkflowVersion).toHaveBeenCalledWith({
          id: "eval_1",
          projectId: "proj-1",
        }),
      );
      expect(calls.useWorkflowVersion).not.toHaveBeenCalled();
    });

    it("offers to use the newer published version", async () => {
      renderWithDesignSystem(<WorkflowVersionNotice notice={notice} {...scope} />);

      expect(screen.getByText("A newer workflow version is available")).toBeInTheDocument();
      await userEvent.click(screen.getByTestId("workflow-version-notice-use"));

      expect(calls.useWorkflowVersion).toHaveBeenCalledWith({
        id: "eval_1",
        projectId: "proj-1",
        workflowVersionId: "workflow_1_v2",
      });
    });
  });

  it("renders nothing when there is no notice", () => {
    const { container } = renderWithDesignSystem(
      <WorkflowVersionNotice notice={{ kind: "none" }} {...scope} />,
    );
    expect(container.querySelector("[data-testid='workflow-version-pin']")).toBeNull();
  });
});

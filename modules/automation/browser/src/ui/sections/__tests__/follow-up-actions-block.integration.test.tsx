/**
 * @vitest-environment jsdom
 * The follow-up actions row automation lends the online evaluation editor: ticks open settings
 * with defaults, saved actions fold to a summary, and the registered save writes the whole set.
 */
import type { OnlineEvaluationSavedHandler } from "@langwatch/monitor-client";
import type { EvaluatorTracesMappingProps } from "@langwatch/trace-client";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({
  followUps: [] as Record<string, unknown>[] | undefined,
  refetchFails: false,
  refetchGate: undefined as Promise<void> | undefined,
  slack: [] as { id: string; name: string; kind: string }[],
  datasets: [] as { id: string; name: string; columnTypes?: { name: string; type: string }[] }[],
  queues: [] as { id: string; name: string }[],
  members: [] as { user: { id: string; name: string } }[],
  save: vi.fn(),
  testFire: vi.fn(),
  count: 0,
  privacy: { hidesVariables: false, hidesInput: false, hidesOutput: false },
  setTriggerById: vi.fn(),
  invalidateTriggerById: vi.fn(),
}));

vi.mock("../../../behavior/automation-api.ts", () => {
  const settled = (data: unknown) => ({
    data,
    isLoading: false,
    isError: false,
    isFetching: false,
    isFetchedAfterMount: true,
    refetch: vi.fn(),
  });
  const api = {
    automation: {
      findFollowUpActions: {
        useQuery: () => ({
          ...settled(reads.followUps),
          refetch: async () => {
            await reads.refetchGate;
            if (reads.refetchFails) throw new Error("offline");
            return { data: reads.followUps };
          },
        }),
      },
      getFollowUpPrivacy: {
        useQuery: () => settled(reads.privacy),
      },
      countFollowUpActions: { useQuery: () => settled({ count: reads.count }) },
      saveFollowUpActions: { useMutation: () => ({ mutateAsync: reads.save, isPending: false }) },
      testFireTemplate: { useMutation: () => ({ mutate: reads.testFire, isPending: false }) },
    },
    annotation: { getQueues: { useQuery: () => settled(reads.queues) } },
    organization: {
      getOrganizationWithMembersAndTheirTeams: {
        useQuery: () => settled({ members: reads.members }),
      },
    },
    useUtils: () => ({
      automation: {
        findFollowUpActions: { setData: vi.fn(), getData: () => reads.followUps },
        countFollowUpActions: { setData: vi.fn() },
        getTriggers: { invalidate: vi.fn() },
        getTriggerById: { setData: reads.setTriggerById, invalidate: reads.invalidateTriggerById },
      },
    }),
  };
  const slackApi = {
    slackIntegration: {
      list: { useQuery: () => settled({ connections: reads.slack }) },
    },
  };
  return { api, automationApi: api, slackApi };
});

// Trace's mapping editor, stood in by one picker per column over the same props.
vi.mock("../../../behavior/lent-peers.tsx", () => ({
  TracesMapping: ({
    targetFields,
    traceMapping,
    matchedResultFields = [],
    setTraceMapping,
  }: EvaluatorTracesMappingProps) => {
    const mapping = traceMapping?.mapping ?? {};
    const reported = useRef(false);
    useEffect(() => {
      if (!reported.current) setTraceMapping?.({ mapping, expansions: [] });
      reported.current = true;
    });
    return targetFields.map((field) => (
      <select
        key={field}
        aria-label={`Value for ${field}`}
        value={[mapping[field]?.source, mapping[field]?.key].filter(Boolean).join(":")}
        onChange={({ target }) => {
          const [source = "", key = ""] = target.value.split(":");
          const entry = { source, key } as (typeof mapping)[string];
          setTraceMapping?.({ mapping: { ...mapping, [field]: entry }, expansions: [] });
        }}
      >
        <option value="">None</option>
        {matchedResultFields.map(({ key, label }) => (
          <option key={key} value={`matched_result:${key}`}>
            {label}
          </option>
        ))}
        <option value="trace_id">trace_id</option>
      </select>
    ));
  },
}));

// The real dataset client, answered by withPeerReads, in place of the setup file's empty list.
vi.unmock("@langwatch/dataset-client");

import { buildScoreRule, printScoreStatement } from "../../../model/follow-up-statement.ts";
import { fakeAutomationHost, renderWithAutomationHost } from "../../../testing.tsx";
import { FollowUpActionsBlock } from "../follow-up-actions-block.tsx";
import { FollowUpDeleteNote } from "../follow-up-delete-note.tsx";
import { FollowUpReplicateNote, followUpReplicateWords } from "../follow-up-replicate-note.tsx";
import { withPeerReads } from "./peer-reads.fixture.tsx";

const EDITOR = ["triggers:update", "triggers:delete"];

const MONITOR = "monitor_1";

const slackOnFail = {
  id: "trigger-1",
  name: "Refunds: alert on fail",
  action: "SEND_SLACK_MESSAGE",
  query: `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Passed = 0`,
  matchPlan: null,
  monitorId: MONITOR,
  customGraphId: null,
  actionParams: { slackIntegrationId: "slack-1" },
  notificationCadence: "15min_digest",
  active: true,
};

const SCORE_QUERY = `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Score < 2`;

const editedElsewhere = {
  ...slackOnFail,
  id: "trigger-2",
  name: "Expensive fails",
  query: `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Passed = 0 AND CostUsd > 1`,
};

function renderBlock(
  {
    monitorId,
    showIssues = false,
    permissions = EDITOR,
    isBatch = false,
    leaveBatch,
    scoreRange,
    answers,
  }: {
    monitorId?: string;
    showIssues?: boolean;
    permissions?: readonly string[];
    isBatch?: boolean;
    leaveBatch?: { label: string; onFix: () => void };
    scoreRange?: { min: number; max: number };
    answers?: "score" | "verdict" | "unknown";
  } = {
    monitorId: MONITOR,
  },
) {
  const registered: {
    save: OnlineEvaluationSavedHandler | undefined;
    blocked: boolean;
    changed: boolean;
  } = { save: undefined, blocked: false, changed: false };
  const host = fakeAutomationHost({ permissions });
  const block = ({ range = scoreRange, read = answers } = {}) =>
    withPeerReads({
      reads: { datasets: reads.datasets },
      element: (
        <FollowUpActionsBlock
          projectId="proj-1"
          monitorId={monitorId}
          registerSave={(save: OnlineEvaluationSavedHandler | undefined) => {
            registered.save = save;
          }}
          showIssues={showIssues}
          isBatch={isBatch}
          leaveBatch={leaveBatch}
          scoreRange={range}
          answers={read === "unknown" ? undefined : read}
          variables={["input", "output"]}
          onBlockedChange={(blocked: boolean) => {
            registered.blocked = blocked;
          }}
          onChangedChange={(changed: boolean) => {
            registered.changed = changed;
          }}
        />
      ),
    });
  const { rerender } = renderWithAutomationHost(block(), { host });
  const setScoreRange = (range: { min: number; max: number }) => rerender(block({ range }));
  const setAnswers = (read: "score" | "verdict" | "unknown") => rerender(block({ read }));
  return { registered, host, setScoreRange, setAnswers };
}

describe("FollowUpActionsBlock", () => {
  beforeEach(() => {
    reads.followUps = [];
    reads.privacy = { hidesVariables: false, hidesInput: false, hidesOutput: false };
    reads.refetchFails = false;
    reads.refetchGate = undefined;
    reads.slack = [{ id: "slack-1", name: "#refunds", kind: "INCOMING_WEBHOOK" }];
    reads.datasets = [{ id: "ds-1", name: "Refund fails" }];
    reads.queues = [{ id: "q-1", name: "Refund review" }];
    reads.members = [{ user: { id: "u-1", name: "Sam" } }];
    reads.save.mockReset();
    reads.save.mockResolvedValue([]);
    reads.testFire.mockReset();
    reads.setTriggerById.mockReset();
    reads.invalidateTriggerById.mockReset();
  });
  afterEach(cleanup);

  describe("given an evaluation with no follow-up actions", () => {
    /** @scenario "A ticked follow-up action that is not saved counts as an unsaved change" */
    it("counts a ticked action as changed, and an unticked one as not", async () => {
      const { registered } = renderBlock();
      expect(registered.changed).toBe(false);
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      expect(registered.changed).toBe(true);
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      expect(registered.changed).toBe(false);
    });

    /** @scenario "A ticked follow-up action that is not saved counts as an unsaved change" */
    it.each([
      { fitted: "the score line", answers: "score" as const },
      { fitted: "the batch alert", isBatch: true },
    ])("counts no change once a tick is undone where the row fitted $fitted", async (props) => {
      reads.followUps = [slackOnFail];
      const { registered } = renderBlock({ monitorId: MONITOR, ...props });
      expect(registered.changed).toBe(false);
      const alert = () => screen.getByRole("checkbox", { name: "Send alert" });
      await userEvent.click(alert());
      expect(registered.changed).toBe(true);
      await userEvent.click(alert());
      expect(registered.changed).toBe(false);
    });

    /** @scenario "A ticked follow-up action that is not saved counts as an unsaved change" */
    it("stores no fitted line with an edit of another action", async () => {
      reads.followUps = [slackOnFail];
      const { registered } = renderBlock({ monitorId: MONITOR, answers: "score" });
      const label = () => screen.getByRole("checkbox", { name: "Add a label" });
      await userEvent.click(label());
      await userEvent.type(screen.getByRole("textbox", { name: "Label name" }), "low");
      expect(registered.changed).toBe(true);
      await userEvent.click(label());
      expect(registered.changed).toBe(false);
    });

    /** @scenario "Ticking Send alert opens its settings with defaults" */
    it("opens one line with Send to, every fail grouped every 15 minutes and Send a test", async () => {
      renderBlock();
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));

      const settings = screen.getByRole("group", { name: "Send alert settings" });
      expect(within(settings).getByRole("combobox", { name: "Send to" })).toHaveValue(
        "slack:slack-1",
      );
      expect(within(settings).getByRole("combobox", { name: "When" })).toHaveValue("every_fail");
      expect(within(settings).getByRole("combobox", { name: "Grouped" })).toHaveValue(
        "15min_digest",
      );
      expect(within(settings).getByRole("button", { name: "Send a test" })).toBeEnabled();
    });

    /** @scenario "Send a test says why it is off" */
    it("describes a Send a test that cannot send with what the alert misses", async () => {
      reads.slack = [];
      renderBlock();
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      const send = screen.getByRole("button", { name: "Send a test" });
      expect(send).toBeDisabled();
      expect(send).toHaveAccessibleDescription(/Add an email address\./);
    });

    /** @scenario "Add to dataset picks a dataset" */
    it("offers the project's datasets once Add to dataset is ticked", async () => {
      renderBlock();
      await userEvent.click(screen.getByRole("checkbox", { name: "Add to dataset" }));

      const settings = screen.getByRole("group", { name: "Add to dataset settings" });
      const picker = within(settings).getByRole("combobox", { name: "Add to" });
      expect(
        await within(picker).findByRole("option", { name: "Refund fails" }),
      ).toBeInTheDocument();
    });

    /** @scenario "Add a label names the label and saves it over the failing results" */
    it("saves an ADD_LABEL action on every fail that comes off on a pass", async () => {
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("checkbox", { name: "Add a label" }));
      await userEvent.type(screen.getByRole("textbox", { name: "Label name" }), "needs-review");
      expect(
        screen.getByRole("checkbox", { name: "Take it off when a later result passes" }),
      ).toBeChecked();

      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.save.mock.calls[0]?.[0].actions).toEqual([
        expect.objectContaining({
          kind: "save",
          action: "ADD_LABEL",
          query: `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Passed = 0`,
          actionParams: { label: "needs-review", removeOnPass: true },
        }),
      ]);
    });

    /** @scenario "Add to annotation queue sends every failing result to a person or a queue" */
    it("saves an annotation queue action on every fail once a queue is picked", async () => {
      const { registered } = renderBlock({ monitorId: MONITOR, showIssues: true });
      await userEvent.click(screen.getByRole("checkbox", { name: "Add to annotation queue" }));
      await waitFor(() => expect(registered.blocked).toBe(true));
      expect(screen.getByRole("alert")).toHaveTextContent("Pick a person or a queue.");

      const settings = screen.getByRole("group", { name: "Add to annotation queue settings" });
      await userEvent.click(within(settings).getByRole("combobox"));
      expect(await screen.findByRole("option", { name: /Sam/ })).toBeInTheDocument();
      await userEvent.click(screen.getByRole("option", { name: /Refund review/ }));
      await waitFor(() => expect(registered.blocked).toBe(false));
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.save.mock.calls[0]?.[0].actions).toEqual([
        expect.objectContaining({
          kind: "save",
          name: "Refunds: failures to review",
          action: "ADD_TO_ANNOTATION_QUEUE",
          query: `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Passed = 0`,
          actionParams: { annotators: [{ id: "queue-q-1", name: "Refund review" }] },
        }),
      ]);
    });

    it("keeps the label on a later pass once that is unticked", async () => {
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("checkbox", { name: "Add a label" }));
      await userEvent.type(screen.getByRole("textbox", { name: "Label name" }), "refund-fail");
      await userEvent.click(
        screen.getByRole("checkbox", { name: "Take it off when a later result passes" }),
      );

      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.save.mock.calls[0]?.[0].actions[0].actionParams).toEqual({
        label: "refund-fail",
        removeOnPass: false,
      });
    });

    /** @scenario "A ticked action without a destination is marked next to it on Save" */
    it("blocks the editor and marks Add to dataset when no dataset is picked", async () => {
      const { registered } = renderBlock({ monitorId: MONITOR, showIssues: true });
      await userEvent.click(screen.getByRole("checkbox", { name: "Add to dataset" }));
      await userEvent.click(screen.getByRole("button", { name: "Done" }));

      await waitFor(() => expect(registered.blocked).toBe(true));
      const issue = screen.getByRole("alert");
      expect(issue).toHaveTextContent("Add to dataset: Pick a dataset.");
      expect(screen.getByRole("checkbox", { name: "Add to dataset" })).toHaveAttribute(
        "aria-describedby",
        issue.id,
      );
      expect(reads.save).not.toHaveBeenCalled();
    });

    /** @scenario "A just ticked action shows no issue before Save" */
    it("shows no issue on a just ticked alert until Save, while still blocking", async () => {
      reads.slack = [];
      const { registered } = renderBlock({ monitorId: MONITOR });
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      const emails = screen.getByRole("textbox", { name: "Email addresses" });
      await userEvent.clear(emails);

      await waitFor(() => expect(registered.blocked).toBe(true));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getAllByText(/Add an email address/)).toEqual([
        screen.getByTestId("send-test-reason"),
      ]);
      const alert = screen.getByRole("checkbox", { name: "Send alert" });
      expect(alert).not.toHaveAttribute("aria-describedby");
      expect(alert).not.toBeInvalid();
    });

    /** @scenario "A just ticked action shows no issue before Save" */
    it("shows the alert's issue next to it once Save was pressed", async () => {
      reads.slack = [];
      const { registered } = renderBlock({ monitorId: MONITOR, showIssues: true });
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await userEvent.clear(screen.getByRole("textbox", { name: "Email addresses" }));

      await waitFor(() => expect(registered.blocked).toBe(true));
      const issue = await screen.findByRole("alert");
      expect(issue).toHaveTextContent("Add an email address");
      expect(screen.getByRole("checkbox", { name: "Send alert" })).toHaveAttribute(
        "aria-describedby",
        issue.id,
      );
    });

    it("unblocks the editor once the dataset is picked", async () => {
      const { registered } = renderBlock({ monitorId: MONITOR, showIssues: true });
      await userEvent.click(screen.getByRole("checkbox", { name: "Add to dataset" }));
      await waitFor(() => expect(registered.blocked).toBe(true));

      await screen.findByRole("option", { name: "Refund fails" });
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Add to" }), "ds-1");

      await waitFor(() => expect(registered.blocked).toBe(false));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("blocks on a ticked label with no name", async () => {
      const { registered } = renderBlock({ monitorId: MONITOR, showIssues: true });
      await userEvent.click(screen.getByRole("checkbox", { name: "Add a label" }));

      await waitFor(() => expect(registered.blocked).toBe(true));
      expect(screen.getByRole("alert")).toHaveTextContent("Add a label:");
    });

    /** @scenario "Saving the evaluation saves the block after it" */
    it("saves one every-fail action for the evaluation once it has saved", async () => {
      reads.slack = [];
      const { registered } = renderBlock({});
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await userEvent.type(
        screen.getByRole("textbox", { name: "Email addresses" }),
        "ops@acme.com",
      );

      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.save).toHaveBeenCalledWith({
        projectId: "proj-1",
        monitorId: MONITOR,
        actions: [
          expect.objectContaining({
            kind: "save",
            action: "SEND_EMAIL",
            query: `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Passed = 0`,
            actionParams: { members: ["ops@acme.com"] },
            notificationCadence: "15min_digest",
          }),
        ],
        seen: [],
      });
    });

    /** @scenario "A new evaluation whose follow-up save failed keeps the ticked actions" */
    it("opens the saved evaluation with the ticked alert after its save was refused", async () => {
      reads.slack = [];
      reads.save.mockRejectedValueOnce(new Error("refused"));
      const first = renderBlock({});
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await userEvent.type(
        screen.getByRole("textbox", { name: "Email addresses" }),
        "ops@acme.com",
      );
      await waitFor(() => expect(first.registered.save).toBeDefined());
      await expect(
        first.registered.save?.({ monitorId: "monitor_new", name: "Refunds" }),
      ).rejects.toThrow("refused");
      cleanup();

      renderBlock({ monitorId: "monitor_new" });
      expect(screen.getByRole("checkbox", { name: "Send alert" })).toBeChecked();
      expect(screen.getByRole("button", { name: "Change Send alert" })).toHaveTextContent(
        "ops@acme.com",
      );
    });

    /** @scenario "A switch that failed after removing the old alert saves the alert again" */
    it("writes the restored alert anew once the failed switch removed the stored one", async () => {
      reads.followUps = [slackOnFail];
      reads.save.mockImplementationOnce(async () => {
        reads.followUps = [];
        throw new Error("refused");
      });
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("button", { name: "Change Send alert" }));
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "When" }), "rate");
      await waitFor(() => expect(registered.save).toBeDefined());
      await expect(registered.save?.({ monitorId: MONITOR, name: "Refunds" })).rejects.toThrow(
        "refused",
      );

      await userEvent.selectOptions(screen.getByRole("combobox", { name: "When" }), "every_fail");
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      const actions = reads.save.mock.calls[1]?.[0].actions;
      expect(actions).toEqual([
        expect.objectContaining({ kind: "save", action: "SEND_SLACK_MESSAGE" }),
      ]);
      expect(actions[0]).not.toHaveProperty("triggerId");
    });

    /** @scenario "A switch that failed after removing the old alert saves the alert again" */
    it("takes the alert the failed save wrote, and reads the live set first after a failed read", async () => {
      const written = { ...slackOnFail, id: "trigger-9" };
      reads.followUps = [slackOnFail];
      reads.save.mockImplementationOnce(async () => {
        reads.followUps = [written];
        throw new Error("refused");
      });
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("button", { name: "Change Send alert" }));
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Grouped" }), "immediate");
      await waitFor(() => expect(registered.save).toBeDefined());
      await expect(registered.save?.({ monitorId: MONITOR, name: "Refunds" })).rejects.toThrow(
        "refused",
      );
      await act(async () => {});

      reads.refetchFails = true;
      reads.save.mockRejectedValueOnce(new Error("refused again"));
      await expect(registered.save?.({ monitorId: MONITOR, name: "Refunds" })).rejects.toThrow(
        "refused again",
      );
      await act(async () => {});
      await expect(registered.save?.({ monitorId: MONITOR, name: "Refunds" })).rejects.toThrow(
        "offline",
      );
      expect(reads.save).toHaveBeenCalledTimes(2);

      reads.refetchFails = false;
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.save.mock.calls[1]?.[0].actions).toEqual([
        expect.objectContaining({ kind: "save", triggerId: "trigger-9" }),
      ]);
      expect(reads.save.mock.calls[2]?.[0].actions).toEqual([
        expect.objectContaining({ kind: "save", triggerId: "trigger-9" }),
      ]);
    });

    /** @scenario "A switch that failed after removing the old alert saves the alert again" */
    it("does not skip clearing every tick after a failed save left an alert live", async () => {
      reads.slack = [];
      const written = {
        ...slackOnFail,
        id: "trigger-new",
        action: "SEND_EMAIL",
        actionParams: { members: ["ops@acme.com"] },
      };
      reads.save.mockImplementationOnce(async () => {
        reads.followUps = [written];
        throw new Error("label refused");
      });
      reads.refetchFails = true;
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await userEvent.type(
        screen.getByRole("textbox", { name: "Email addresses" }),
        "ops@acme.com",
      );
      await userEvent.click(screen.getByRole("checkbox", { name: "Add a label" }));
      await userEvent.type(screen.getByRole("textbox", { name: "Label name" }), "needs-review");
      await waitFor(() => expect(registered.save).toBeDefined());
      await expect(registered.save?.({ monitorId: MONITOR, name: "Refunds" })).rejects.toThrow(
        "label refused",
      );
      await act(async () => {});

      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await userEvent.click(screen.getByRole("checkbox", { name: "Add a label" }));
      await expect(registered.save?.({ monitorId: MONITOR, name: "Refunds" })).rejects.toThrow(
        "offline",
      );
      reads.refetchFails = false;
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.save).toHaveBeenCalledTimes(2);
      expect(reads.save.mock.calls[1]?.[0].actions).toEqual([]);
    });

    /** @scenario "A switch that failed after removing the old alert saves the alert again" */
    it("keeps an edit typed while the save waits for the live read", async () => {
      reads.save.mockRejectedValueOnce(new Error("refused"));
      reads.refetchFails = true;
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("checkbox", { name: "Add a label" }));
      await userEvent.type(screen.getByRole("textbox", { name: "Label name" }), "needs-review");
      await waitFor(() => expect(registered.save).toBeDefined());
      await expect(registered.save?.({ monitorId: MONITOR, name: "Refunds" })).rejects.toThrow(
        "refused",
      );
      await act(async () => {});

      reads.refetchFails = false;
      let release = () => {};
      reads.refetchGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const saving = registered.save?.({ monitorId: MONITOR, name: "Refunds" });
      await userEvent.type(screen.getByRole("textbox", { name: "Label name" }), "-later");
      release();
      await saving;
      await act(async () => {});

      expect(screen.getByRole("textbox", { name: "Label name" })).toHaveValue("needs-review-later");
    });

    /** @scenario "The pass rate line takes a fractional value typed one key at a time" */
    it("keeps 99.5 as typed and saves the rule under 99.5%", async () => {
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "When" }), "rate");
      const line = screen.getByRole("textbox", { name: "Pass rate line, percent" });
      await userEvent.clear(line);
      await userEvent.type(line, "99.5");

      expect(line).toHaveValue("99.5");
      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });
      expect(reads.save.mock.calls[0]?.[0].actions).toEqual([
        expect.objectContaining({ valueAlert: expect.objectContaining({ threshold: 0.995 }) }),
      ]);
    });

    /** @scenario "The alert offers the average score beside the pass rate" */
    it("saves an average score alert under its line over its window", async () => {
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "When" }), "score");
      const line = screen.getByRole("textbox", { name: "Average score line" });
      await userEvent.clear(line);
      await userEvent.type(line, "0.7");
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "over" }), "1440");

      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });
      expect(reads.save.mock.calls[0]?.[0].actions).toEqual([
        expect.objectContaining({
          query: expect.stringContaining("avg(Score) AS value"),
          valueAlert: expect.objectContaining({ operator: "lt", threshold: 0.7, timePeriod: 1440 }),
        }),
      ]);
    });

    /** @scenario "A windowed alert offers 7 days and says how many results it needs" */
    it("saves a pass rate alert over 7 days and reads it back", async () => {
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "When" }), "rate");
      const settings = screen.getByRole("group", { name: "Send alert settings" });
      expect(settings).toHaveTextContent("with at least 20 results");
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "over" }), "7 days");
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });
      const { query, valueAlert } = reads.save.mock.calls[0]![0].actions[0];
      expect(valueAlert).toMatchObject({ timePeriod: 10_080, minResults: 20 });
      cleanup();

      const actionParams = { ...slackOnFail.actionParams, ...valueAlert };
      reads.followUps = [{ ...slackOnFail, query, actionParams }];
      renderBlock();
      expect(screen.getByRole("button", { name: "Change Send alert" })).toHaveTextContent(
        "pass rate under 90% over 7 days",
      );
    });

    /** @scenario "The average score line follows the judge's range until it is typed" */
    it("starts the line inside the judge's range and moves it until it is typed", async () => {
      const { setScoreRange } = renderBlock({ scoreRange: { min: 1, max: 5 } });
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "When" }), "score");
      const line = () => screen.getByRole("textbox", { name: "Average score line" });
      expect(line()).toHaveValue("3");

      setScoreRange({ min: 0, max: 10 });
      expect(line()).toHaveValue("5");
      await userEvent.clear(line());
      await userEvent.type(line(), "7");
      setScoreRange({ min: 1, max: 5 });
      expect(line()).toHaveValue("7");
    });

    /** @scenario "A score judge says below which score a result counts as a fail" */
    it("shows one line for the actions on a fail and writes it in place of Passed = 0", async () => {
      reads.followUps = [slackOnFail];
      const { registered, setScoreRange } = renderBlock({
        monitorId: MONITOR,
        scoreRange: { min: 1, max: 5 },
        answers: "score",
      });
      await userEvent.click(screen.getByRole("checkbox", { name: "Add a label" }));
      await userEvent.type(screen.getByRole("textbox", { name: "Label name" }), "low");
      const line = () => screen.getByRole("textbox", { name: "Counts as a fail below" });
      expect(line()).toHaveValue("3");
      setScoreRange({ min: 0, max: 10 });
      expect(line()).toHaveValue("5");
      await userEvent.clear(line());
      await userEvent.type(line(), "2");
      setScoreRange({ min: 1, max: 5 });
      expect(line()).toHaveValue("2");

      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });
      const query = `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Score < 2`;
      expect(reads.save.mock.calls[0]?.[0].actions).toEqual([
        expect.objectContaining({ triggerId: "trigger-1", query }),
        expect.objectContaining({ action: "ADD_LABEL", query }),
      ]);
    });

    /** @scenario "A score judge says below which score a result counts as a fail" */
    it("shows no line for a judge that answers with pass or fail", async () => {
      renderBlock({ monitorId: MONITOR, answers: "verdict" });
      await userEvent.click(screen.getByRole("checkbox", { name: "Add a label" }));
      expect(screen.queryByTestId("follow-up-fail-line")).not.toBeInTheDocument();
    });

    /** @scenario "A score line goes with the score judge it was set for" */
    it("drops the line when PII detection or code takes a score judge's place", async () => {
      const { registered, setAnswers } = renderBlock({ monitorId: MONITOR, answers: "score" });
      await userEvent.click(screen.getByRole("checkbox", { name: "Add a label" }));
      await userEvent.type(screen.getByRole("textbox", { name: "Label name" }), "low");
      expect(screen.getByTestId("follow-up-fail-line")).toBeInTheDocument();

      setAnswers("unknown");
      expect(screen.queryByTestId("follow-up-fail-line")).not.toBeInTheDocument();
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });
      expect(reads.save.mock.calls[0]?.[0].actions).toEqual([
        expect.objectContaining({ action: "ADD_LABEL", query: slackOnFail.query }),
      ]);
    });

    /** @scenario "A score line goes with the score judge it was set for" */
    it("drops a saved line of a score judge, and keeps one saved with a code judge", async () => {
      reads.followUps = [{ ...slackOnFail, query: SCORE_QUERY }];
      const scored = renderBlock({ monitorId: MONITOR, answers: "score" });
      scored.setAnswers("unknown");
      expect(screen.queryByTestId("follow-up-fail-line")).not.toBeInTheDocument();
      cleanup();

      const coded = renderBlock({ monitorId: MONITOR, answers: "unknown" });
      const line = () => screen.getByRole("textbox", { name: "Counts as a fail below" });
      expect(line()).toHaveValue("2");
      coded.setAnswers("verdict");
      expect(screen.queryByTestId("follow-up-fail-line")).not.toBeInTheDocument();
      coded.setAnswers("unknown");
      expect(line()).toHaveValue("2");
    });

    /** @scenario "The average score line follows the judge's range until it is typed" */
    it("keeps a saved line when the judge's range changes", async () => {
      reads.followUps = [
        {
          ...slackOnFail,
          query: printScoreStatement(MONITOR),
          notificationCadence: "immediate",
          actionParams: {
            slackIntegrationId: "slack-1",
            ...buildScoreRule({ threshold: 2, windowMinutes: 1440 }),
          },
        },
      ];
      const { setScoreRange } = renderBlock({
        monitorId: MONITOR,
        scoreRange: { min: 1, max: 5 },
      });
      await userEvent.click(screen.getByRole("button", { name: "Change Send alert" }));
      const line = () => screen.getByRole("textbox", { name: "Average score line" });
      expect(line()).toHaveValue("2");

      setScoreRange({ min: 0, max: 10 });
      expect(line()).toHaveValue("2");
    });

    /** @scenario "The average score line starts inside the judge's range" */
    it("starts a batch's average score line inside the judge's range", async () => {
      renderBlock({ monitorId: MONITOR, isBatch: true, scoreRange: { min: 1, max: 5 } });
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      const when = screen.getByRole("combobox", { name: "When a batch settles and" });
      await userEvent.selectOptions(when, "average_score");
      expect(screen.getByDisplayValue("3")).toBeInTheDocument();
    });

    /** @scenario "Clearing every tick of a held draft saves nothing and forgets the draft" */
    it("opens with nothing ticked once the held draft was saved with every tick cleared", async () => {
      reads.slack = [];
      reads.save.mockRejectedValueOnce(new Error("refused"));
      const first = renderBlock({});
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await userEvent.type(
        screen.getByRole("textbox", { name: "Email addresses" }),
        "ops@acme.com",
      );
      await waitFor(() => expect(first.registered.save).toBeDefined());
      await expect(
        first.registered.save?.({ monitorId: "monitor_held", name: "Refunds" }),
      ).rejects.toThrow("refused");
      cleanup();

      const second = renderBlock({ monitorId: "monitor_held" });
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await second.registered.save?.({ monitorId: "monitor_held", name: "Refunds" });
      cleanup();

      renderBlock({ monitorId: "monitor_held" });
      expect(screen.getByRole("checkbox", { name: "Send alert" })).not.toBeChecked();
      expect(reads.save).toHaveBeenCalledTimes(1);
    });

    it("saves nothing when no action is ticked", async () => {
      const { registered } = renderBlock();
      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });
      expect(reads.save).not.toHaveBeenCalled();
    });
  });

  describe("given saved follow-up actions", () => {
    /** @scenario "A saved action shows a grey summary until opened" */
    it("ticks Send alert and summarises where it goes and when", () => {
      reads.followUps = [slackOnFail];
      renderBlock();

      expect(screen.getByRole("checkbox", { name: "Send alert" })).toBeChecked();
      expect(screen.getByRole("button", { name: "Change Send alert" })).toHaveTextContent(
        "#refunds · every fail, grouped every 15 min",
      );
      expect(screen.queryByRole("group", { name: "Send alert settings" })).not.toBeInTheDocument();
    });

    /** @scenario "An action edited on the Automations page links there" */
    it("shows a statement it cannot draw with its name and an Edit in Automations link", () => {
      reads.followUps = [editedElsewhere];
      renderBlock();

      const row = screen.getByTestId("follow-up-undrawn");
      expect(row).toHaveTextContent("Expensive fails");
      expect(within(row).getByRole("link", { name: "Edit in Automations" })).toHaveAttribute(
        "href",
        "/web-app/automations/automations?drawer.open=automationStatement&drawer.automationId=trigger-2",
      );
      expect(screen.getByRole("checkbox", { name: "Send alert" })).not.toBeChecked();
    });

    it("keeps an undrawn action and rewrites the drawn one on save", async () => {
      reads.followUps = [slackOnFail, editedElsewhere];
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("button", { name: "Change Send alert" }));
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Grouped" }), "immediate");
      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.save.mock.calls[0]?.[0].actions).toEqual([
        { kind: "keep", triggerId: "trigger-2" },
        expect.objectContaining({ kind: "save", triggerId: "trigger-1" }),
      ]);
    });

    /** @scenario "Saving the evaluation with the follow-up actions unchanged sends nothing" */
    it("does not call saveFollowUpActions when nothing in the row changed", async () => {
      reads.followUps = [slackOnFail, editedElsewhere];
      const { registered } = renderBlock();
      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds renamed" });
      expect(reads.save).not.toHaveBeenCalled();
    });

    /** @scenario "A member who cannot edit automations sees the follow-up actions read-only" */
    it("draws the ticks disabled and registers no save without triggers:update", async () => {
      reads.followUps = [slackOnFail];
      const { registered } = renderBlock({ monitorId: MONITOR, permissions: ["triggers:view"] });

      const tick = screen.getByRole("checkbox", { name: "Send alert" });
      expect(tick).toBeChecked();
      expect(tick).toBeDisabled();
      expect(screen.queryByRole("button", { name: "Change Send alert" })).not.toBeInTheDocument();
      expect(screen.getByTestId("follow-up-Send alert")).toHaveTextContent(
        "#refunds · every fail, grouped every 15 min",
      );
      expect(registered.save).toBeUndefined();
    });

    /** @scenario "A member who cannot edit automations sees the follow-up actions read-only" */
    it("says below which score a result fails, with nothing to edit", async () => {
      reads.followUps = [{ ...slackOnFail, query: SCORE_QUERY }];
      renderBlock({ monitorId: MONITOR, permissions: ["triggers:view"], answers: "score" });

      expect(screen.getByTestId("follow-up-fail-line")).toHaveTextContent(
        "Counts as a fail below 2",
      );
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    });

    /** @scenario "A member who cannot edit automations sees the follow-up actions read-only" */
    it("keeps the stored line when the judge changes to one that may not score", async () => {
      reads.followUps = [{ ...slackOnFail, query: SCORE_QUERY }];
      const { setAnswers } = renderBlock({
        monitorId: MONITOR,
        permissions: ["triggers:view"],
        answers: "score",
      });
      setAnswers("unknown");
      expect(screen.getByTestId("follow-up-fail-line")).toHaveTextContent(
        "Counts as a fail below 2",
      );
    });

    /** @scenario "A review action naming someone who left asks for another" */
    it("blocks the save on a saved review action whose person left", async () => {
      reads.members = [];
      reads.followUps = [
        {
          ...slackOnFail,
          action: "ADD_TO_ANNOTATION_QUEUE",
          actionParams: { annotators: [{ id: "user-u-1", name: "Sam" }] },
        },
      ];
      const { registered } = renderBlock({ monitorId: MONITOR, showIssues: true });
      await waitFor(() => expect(registered.blocked).toBe(true));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "No longer here: Sam. Pick another person or queue.",
      );
    });

    /** @scenario "A member who cannot edit automations sees the follow-up actions read-only" */
    it("shows the stored alert, not a batch replacement, when the draft moves to batch level", async () => {
      reads.followUps = [slackOnFail];
      renderBlock({ monitorId: MONITOR, permissions: ["triggers:view"], isBatch: true });

      expect(await screen.findByTestId("follow-up-Send alert")).toHaveTextContent(
        "#refunds · every fail, grouped every 15 min",
      );
    });

    /** @scenario "Saving the evaluation keeps an action's stored name" */
    it("re-saves a changed action under the name it was stored with", async () => {
      reads.followUps = [{ ...slackOnFail, name: "Page the refunds team" }];
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("button", { name: "Change Send alert" }));
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Grouped" }), "immediate");
      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.save.mock.calls[0]?.[0].actions).toEqual([
        expect.objectContaining({ triggerId: "trigger-1", name: "Page the refunds team" }),
      ]);
    });

    /** @scenario "Send a test from a saved alert repeats its stored webhook settings" */
    it("sends the stored method, headers and body with the alert's id", async () => {
      reads.followUps = [
        {
          ...slackOnFail,
          action: "SEND_WEBHOOK",
          actionParams: {
            url: "https://hook.acme.com",
            method: "PUT",
            headers: { Authorization: "__kept__" },
            bodyTemplate: "{{trace_id}}",
          },
        },
      ];
      renderBlock();
      await userEvent.click(screen.getByRole("button", { name: "Change Send alert" }));
      await userEvent.click(screen.getByRole("button", { name: "Send a test" }));

      expect(reads.testFire.mock.calls[0]?.[0]).toMatchObject({
        automationId: "trigger-1",
        webhookDestination: {
          url: "https://hook.acme.com",
          method: "PUT",
          headers: { Authorization: "__kept__" },
          bodyTemplate: "{{trace_id}}",
        },
      });
    });

    describe("when its dataset has columns", () => {
      const columnsOf = (...names: string[]) => names.map((name) => ({ name, type: "string" }));
      const FAILS = `SELECT TraceId, Passed, Score, Label, Reason FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Passed = 0`;
      const toDataset = (actionParams: Record<string, unknown>) => ({
        ...slackOnFail,
        id: "trigger-3",
        action: "ADD_TO_DATASET",
        query: FAILS,
        actionParams: { datasetId: "ds-1", ...actionParams },
      });
      const valueOf = (column: string) =>
        screen.getByRole("combobox", { name: `Value for ${column}` });
      const savedMapping = () =>
        reads.save.mock.calls[0]?.[0].actions[0].actionParams.datasetMapping.mapping;

      /** @scenario "A picked dataset shows what fills each of its columns" */
      it("starts each column on the value of its name and saves that", async () => {
        reads.datasets = [
          {
            id: "ds-1",
            name: "Fails",
            columnTypes: columnsOf("trace_id", "input", "reason", "notes"),
          },
        ];
        const { registered } = renderBlock();
        await userEvent.click(screen.getByRole("checkbox", { name: "Add to dataset" }));
        await screen.findByRole("option", { name: "Fails" });
        await userEvent.selectOptions(screen.getByRole("combobox", { name: "Add to" }), "ds-1");

        expect(valueOf("trace_id")).toHaveValue("trace_id");
        expect(valueOf("input")).toHaveValue("matched_result:input");
        expect(valueOf("reason")).toHaveValue("matched_result:Reason");
        expect(valueOf("notes")).toHaveValue("");

        await registered.save?.({ monitorId: MONITOR, name: "Refunds" });
        expect(savedMapping()).toEqual({
          trace_id: { source: "trace_id", key: "", subkey: "" },
          input: { source: "matched_result", key: "input", subkey: "" },
          reason: { source: "matched_result", key: "Reason", subkey: "" },
          notes: { source: "", key: "", subkey: "" },
        });
      });

      /** @scenario "A column takes another value of the evaluation or a field of the trace" */
      it("saves the value picked for a column and keeps the others", async () => {
        reads.datasets = [{ id: "ds-1", name: "Fails", columnTypes: columnsOf("input", "notes") }];
        const input = { source: "metadata", key: "question" };
        reads.followUps = [toDataset({ datasetMapping: { mapping: { input }, expansions: [] } })];
        const { registered } = renderBlock();
        await userEvent.click(screen.getByRole("button", { name: "Change Add to dataset" }));
        await waitFor(() => expect(valueOf("notes")).toBeInTheDocument());
        expect(
          within(valueOf("notes"))
            .getAllByRole("option")
            .map((option) => option.textContent),
        ).toEqual(["None", "Passed", "Score", "Label", "Reason", "input", "output", "trace_id"]);

        await userEvent.selectOptions(valueOf("notes"), "Reason");
        await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

        expect(savedMapping()).toEqual({
          input,
          notes: { source: "matched_result", key: "Reason" },
        });
      });

      /** @scenario "A column says why it stays empty in a project with restricted data" */
      it.each([
        {
          name: "hidden output",
          privacy: { hidesVariables: true, hidesInput: false, hidesOutput: true },
          lines: [
            "Some data is restricted in this project. " +
              "These columns stay empty: input, reason, answer. These can miss a part: steps.",
          ],
        },
        {
          name: "a restricted attribute",
          privacy: { hidesVariables: true, hidesInput: false, hidesOutput: false },
          lines: [
            "Some data is restricted in this project. " +
              "These columns stay empty: input. These can miss a part: steps.",
          ],
        },
        {
          name: "no rule",
          privacy: { hidesVariables: false, hidesInput: false, hidesOutput: false },
          lines: [],
        },
      ])("names the columns in a project with $name", async (given) => {
        reads.privacy = given.privacy;
        const names = ["input", "reason", "answer", "steps", "trace_id"];
        reads.datasets = [{ id: "ds-1", name: "Fails", columnTypes: columnsOf(...names) }];
        const mapping = {
          input: { source: "matched_result", key: "input" },
          reason: { source: "matched_result", key: "Reason" },
          answer: { source: "output" },
          steps: { source: "spans" },
          trace_id: { source: "trace_id" },
        };
        reads.followUps = [toDataset({ datasetMapping: { mapping, expansions: [] } })];
        renderBlock();
        await userEvent.click(screen.getByRole("button", { name: "Change Add to dataset" }));
        await waitFor(() => expect(valueOf("input")).toBeInTheDocument());

        const lines = screen.queryAllByTestId("follow-up-restricted-columns");
        expect(lines.map((line) => line.textContent)).toEqual(given.lines);

        for (const column of ["input", "reason", "answer", "steps"]) {
          await userEvent.selectOptions(valueOf(column), "Score");
        }
        expect(screen.queryByTestId("follow-up-restricted-columns")).toBeNull();
      });

      /** @scenario "A saved dataset action with no mapping names its empty columns too" */
      it("names the empty columns of an action saved with no mapping", async () => {
        reads.privacy = { hidesVariables: true, hidesInput: false, hidesOutput: true };
        reads.datasets = [
          { id: "ds-1", name: "Fails", columnTypes: columnsOf("TraceId", "passed", "output") },
        ];
        reads.followUps = [toDataset({})];
        renderBlock();
        await userEvent.click(screen.getByRole("button", { name: "Change Add to dataset" }));

        expect(await screen.findByTestId("follow-up-restricted-columns")).toHaveTextContent(
          "Some data is restricted in this project. These columns stay empty: output.",
        );
      });

      /** @scenario "A saved dataset action with no mapping shows what it fills today" */
      it("shows the columns an action without a mapping fills, as no change", async () => {
        reads.datasets = [
          {
            id: "ds-1",
            name: "Fails",
            columnTypes: columnsOf("TraceId", "passed", "output", "timestamp"),
          },
        ];
        reads.followUps = [toDataset({})];
        const { registered } = renderBlock();
        await userEvent.click(screen.getByRole("button", { name: "Change Add to dataset" }));
        await waitFor(() => expect(valueOf("TraceId")).toHaveValue("trace_id"));

        expect(valueOf("passed")).toHaveValue("matched_result:Passed");
        expect(valueOf("output")).toHaveValue("matched_result:output");
        expect(valueOf("timestamp")).toHaveValue("");
        expect(registered.changed).toBe(false);
      });

      /** @scenario "A dataset whose columns are all empty asks for a value" */
      it("blocks the save while no column takes a value", async () => {
        reads.datasets = [{ id: "ds-1", name: "Fails", columnTypes: columnsOf("notes") }];
        const { registered } = renderBlock({ monitorId: MONITOR, showIssues: true });
        await userEvent.click(screen.getByRole("checkbox", { name: "Add to dataset" }));
        await screen.findByRole("option", { name: "Fails" });
        await userEvent.selectOptions(screen.getByRole("combobox", { name: "Add to" }), "ds-1");

        expect(screen.getByTestId("follow-up-dataset-issue")).toHaveTextContent(
          "Add to dataset: Pick a value for at least one column.",
        );
        expect(registered.blocked).toBe(true);

        await userEvent.selectOptions(valueOf("notes"), "Reason");
        expect(registered.blocked).toBe(false);
      });
    });

    /** @scenario "Picking another dataset keeps the sample rate" */
    it("keeps the sample rate and drops the old mapping when the dataset changes", async () => {
      reads.datasets = [
        { id: "ds-1", name: "Refund fails" },
        { id: "ds-2", name: "Other fails" },
      ];
      reads.followUps = [
        {
          ...slackOnFail,
          id: "trigger-3",
          action: "ADD_TO_DATASET",
          query: `SELECT TraceId, Passed, Score, Label, Reason FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Passed = 0`,
          actionParams: { datasetId: "ds-1", sampleRate: 0.1, datasetMapping: { mapping: {} } },
        },
      ];
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("button", { name: "Change Add to dataset" }));
      await screen.findByRole("option", { name: "Other fails" });
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Add to" }), "ds-2");
      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.save.mock.calls[0]?.[0].actions).toEqual([
        expect.objectContaining({ actionParams: { datasetId: "ds-2", sampleRate: 0.1 } }),
      ]);
    });

    /** @scenario "Saving follow-up actions refreshes each automation's own read" */
    it("puts each saved action in its own read and drops the removed one's", async () => {
      reads.followUps = [slackOnFail, editedElsewhere];
      const kept = { ...slackOnFail, name: "Refunds: alert on fail (saved)" };
      reads.save.mockResolvedValue([kept]);
      const { registered } = renderBlock();
      await userEvent.click(screen.getByRole("button", { name: "Change Send alert" }));
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Grouped" }), "immediate");
      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.setTriggerById).toHaveBeenCalledWith(
        { projectId: "proj-1", triggerId: "trigger-1" },
        kept,
      );
      expect(reads.invalidateTriggerById).toHaveBeenCalledWith({
        projectId: "proj-1",
        triggerId: "trigger-2",
      });
    });
  });

  describe("given a batch-level evaluation", () => {
    /** @scenario "At batch level the alert offers the batch conditions and saves a batch alert" */
    it("sets up only the alert on the batch results and saves its batch rule", async () => {
      reads.slack = [];
      const onLeave = vi.fn();
      const { registered } = renderBlock({
        monitorId: MONITOR,
        isBatch: true,
        leaveBatch: { label: "Switch to traces", onFix: onLeave },
      });
      expect(screen.getByRole("checkbox", { name: "Add to dataset" })).toBeDisabled();
      expect(screen.getByRole("checkbox", { name: "Add a label" })).toBeDisabled();
      expect(screen.getByRole("checkbox", { name: "Add to annotation queue" })).toBeDisabled();
      await userEvent.hover(
        screen.getByRole("group", { name: /^Add a label\. This works on one/ }),
      );
      await userEvent.click(await screen.findByRole("button", { name: "Switch to traces" }));
      expect(onLeave).toHaveBeenCalledOnce();
      await userEvent.click(screen.getByRole("checkbox", { name: "Send alert" }));
      await userEvent.type(
        screen.getByRole("textbox", { name: "Email addresses" }),
        "ops@acme.com",
      );

      const when = screen.getByRole("combobox", { name: "When a batch settles and" });
      expect(when).toHaveValue("pass_rate");
      expect(
        within(when)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual([
        "the pass rate is under",
        "the average score is under",
        "fewer are judged than",
        "the batch stops early",
      ]);
      expect(screen.getByRole("textbox", { name: "Pass rate line, percent" })).toHaveValue("90");
      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.save.mock.calls[0]?.[0].actions).toEqual([
        expect.objectContaining({
          name: "Refunds: batch alert",
          action: "SEND_EMAIL",
          valueAlert: expect.objectContaining({
            operator: "lt",
            threshold: 0.9,
            batch: { metric: "pass_rate" },
          }),
        }),
      ]);
    });

    /** @scenario "An alert saved at another level becomes a batch alert when the evaluation moves to batch level" */
    it("saves a stored every-fail alert as a batch alert that replaces it", async () => {
      reads.followUps = [slackOnFail];
      const { registered } = renderBlock({ monitorId: MONITOR, isBatch: true });

      expect(screen.getByRole("button", { name: "Change Send alert" })).toHaveTextContent(
        "a batch's pass rate under 90%",
      );
      await waitFor(() => expect(registered.save).toBeDefined());
      await registered.save?.({ monitorId: MONITOR, name: "Refunds" });

      expect(reads.save.mock.calls[0]?.[0].actions).toEqual([
        expect.objectContaining({
          replaces: "trigger-1",
          name: "Refunds: batch alert",
          valueAlert: expect.objectContaining({ batch: { metric: "pass_rate" } }),
        }),
      ]);
    });
  });
});

describe("FollowUpDeleteNote", () => {
  afterEach(cleanup);

  /** @scenario "The delete confirmation counts the follow-up actions that go with it" */
  it("says how many follow-up actions are deleted with the evaluation", () => {
    reads.count = 2;
    renderWithAutomationHost(<FollowUpDeleteNote projectId="proj-1" monitorId={MONITOR} />, {
      host: fakeAutomationHost(),
    });
    expect(screen.getByTestId("follow-up-delete-note")).toHaveTextContent(
      "Its 2 follow-up actions are deleted with it.",
    );
  });

  it("says nothing when there are none", () => {
    reads.count = 0;
    renderWithAutomationHost(<FollowUpDeleteNote projectId="proj-1" monitorId={MONITOR} />, {
      host: fakeAutomationHost(),
    });
    expect(screen.queryByTestId("follow-up-delete-note")).not.toBeInTheDocument();
  });
});

describe("FollowUpReplicateNote", () => {
  afterEach(cleanup);

  function renderNote() {
    renderWithAutomationHost(<FollowUpReplicateNote projectId="proj-1" monitorId={MONITOR} />, {
      host: fakeAutomationHost(),
    });
  }

  /** @scenario "The replicate prompt says which follow-up actions stay in this project" */
  it("names the actions that use this project's destinations", () => {
    const words = followUpReplicateWords([
      { action: "SEND_WEBHOOK" },
      { action: "ADD_LABEL" },
      { action: "ADD_TO_DATASET" },
    ]);
    expect(words).toBe(
      "1 follow-up action uses this project's Slack, dataset or queue, so it stays here.",
    );
    expect(words).not.toMatch(/of its/);
  });

  it("says nothing when every action is copied", () => {
    reads.followUps = [{ id: "t-1", action: "SEND_EMAIL" }];
    renderNote();
    expect(screen.queryByTestId("follow-up-replicate-note")).not.toBeInTheDocument();
  });
});

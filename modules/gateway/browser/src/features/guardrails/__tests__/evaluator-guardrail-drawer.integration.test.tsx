/**
 * @vitest-environment jsdom
 * A guardrail made on an evaluator at a label, from the guardrails page and from a virtual key.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type { GatewayGuardrailEvaluator } from "@langwatch/gateway-contract";
import type { AppErrorCode } from "@langwatch/handled-error/app-codes";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeGatewayHost, renderWithGatewayHost } from "../../../testing.tsx";

const state = vi.hoisted(() => ({
  evaluators: [] as unknown[],
  attachments: [] as unknown[],
  guardrails: [] as unknown[],
  /** What the reads fail with: the version at a label, and the key read again before attaching. */
  labelError: null as unknown,
  keyError: null as unknown,
  isLabelLoading: false,
  retryLabel: vi.fn(),
  readListAgain: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  updateKey: vi.fn(),
}));

vi.mock("../../../behavior/gateway-api.ts", () => {
  const reads: Record<string, (input: never) => unknown> = {
    "gatewayGuardrails.list": () => state.guardrails,
    "gatewayGuardrails.evaluators": () => state.evaluators,
    "gatewayGuardrails.evaluatorAtLabel": ({ evaluatorId }: { evaluatorId: string }) =>
      (state.evaluators as { id: string }[]).find(({ id }) => id === evaluatorId),
    "monitors.getAllForProject": () => [
      {
        enabled: true,
        executionMode: "AS_GUARDRAIL",
        evaluatorId: "ev-monitored",
        name: "Monitored check",
        slug: "monitored-check",
      },
    ],
    "virtualKeys.get": () => ({
      config: { guardrailAttachments: state.attachments },
      revision: "7",
      scopes: [{ scopeType: "PROJECT", scopeId: "proj-1" }],
    }),
  };
  const writes: Record<string, unknown> = {
    "gatewayGuardrails.create": state.create,
    "gatewayGuardrails.update": state.update,
    "virtualKeys.update": state.updateKey,
  };
  const node = (path: string[]): unknown =>
    new Proxy(
      {},
      {
        get(_target, property) {
          if (typeof property !== "string") return undefined;
          if (property === "useQuery") {
            return (input: never) => {
              const name = path.join(".");
              const data = reads[name]?.(input);
              const isLabel = name === "gatewayGuardrails.evaluatorAtLabel";
              const error = isLabel ? state.labelError : null;
              const isLoading = isLabel && state.isLabelLoading;
              return {
                data: error || isLoading ? undefined : data,
                isLoading,
                isError: !!error,
                error,
                // A refetch that fails still hands back what was read before.
                refetch: async () => {
                  if (isLabel) state.retryLabel();
                  return { data, error: name === "virtualKeys.get" ? state.keyError : null };
                },
              };
            };
          }
          if (property === "useMutation") {
            const mutateAsync = (writes[path.join(".")] ?? vi.fn()) as (
              input: unknown,
            ) => Promise<unknown>;
            return (on?: { onSuccess?: () => void; onError?: (error: unknown) => void }) => ({
              mutate: (input: unknown) => mutateAsync(input).then(on?.onSuccess, on?.onError),
              mutateAsync,
              isPending: false,
            });
          }
          const utils: Record<string, unknown> = {
            fetch: async (input: never) => reads[path.join(".")]?.(input),
            invalidate: state.readListAgain,
            useUtils: () => node([]),
          };
          return utils[property] ?? node([...path, property]);
        },
      },
    );

  return { api: node([]) };
});

import { GuardrailDrawer } from "../../../ui/sections/gateway/gateway-guardrails.screen.tsx";
import { GuardrailAttachmentsSection } from "../ui/sections/guardrail-attachments-section.tsx";

const evaluator = (
  row: Partial<GatewayGuardrailEvaluator> & { id: string; name: string },
): GatewayGuardrailEvaluator => ({
  slug: row.id,
  engineKind: "decision",
  isExactCheck: false,
  detectsPii: false,
  refusal: null,
  labels: [],
  fields: [
    { name: "input", isOptional: true },
    { name: "output", isOptional: true },
  ],
  ...row,
});

const SEEN_AT = "2026-12-24T10:00:00.000Z";

const THEIRS_AT = "2026-12-24T11:00:00.000Z";

const savedGuardrail = (row: object) => ({
  id: "gr-1",
  name: "Tone check",
  description: null,
  evaluatorId: "ev-tone",
  evaluatorLabel: null,
  variables: { input: "input" },
  usesMonitor: false,
  direction: "PRE",
  failureMode: "FAIL_CLOSED",
  updatedAt: SEEN_AT,
  ...row,
});

const hostWith = (guardrailsNameEvaluators: boolean) =>
  fakeGatewayHost({
    permissions: ["gatewayGuardrails:manage", "gatewayGuardrails:attach"],
    guardrailsNameEvaluators,
  });

function openDrawer({
  virtualKeyId,
  guardrailId,
  isEditorOn = true,
}: { virtualKeyId?: string; guardrailId?: string; isEditorOn?: boolean } = {}) {
  const onClose = vi.fn();
  renderWithGatewayHost(
    <GuardrailDrawer
      guardrailId={guardrailId}
      virtualKeyId={virtualKeyId}
      projectId="proj-1"
      onClose={onClose}
    />,
    { host: hostWith(isEditorOn) },
  );
  return { onClose, user: userEvent.setup() };
}

/** A failed read as tRPC hands it over, with the code the server named. */
const failure = (code: AppErrorCode) =>
  Object.assign(new Error(code), {
    data: { error: { code, httpStatus: 404, meta: {}, reasons: [] } },
  });

/** Someone else's edit: the next save is refused, and only a list read again shows it. */
function editedByAnother(row: object) {
  state.update.mockRejectedValueOnce(failure("gateway_guardrail_changed"));
  state.readListAgain.mockImplementation(async () => {
    state.guardrails = [savedGuardrail({ ...row, name: "Theirs", updatedAt: THEIRS_AT })];
  });
}

const field = (name: string) => screen.findByTestId(`gateway-guardrail-${name}`);

describe("the guardrail drawer on evaluators", () => {
  beforeEach(() => {
    state.create.mockReset();
    state.updateKey.mockReset();
    state.update.mockReset();
    state.update.mockImplementation(async (input: object) => input);
    state.create.mockImplementation(async (input: object) => ({ id: "gr-new", ...input }));
    state.updateKey.mockResolvedValue({});
    state.retryLabel.mockReset();
    state.readListAgain.mockReset();
    state.attachments = [];
    state.guardrails = [];
    state.labelError = null;
    state.keyError = null;
    state.isLabelLoading = false;
    state.evaluators = [
      evaluator({ id: "ev-tone", name: "Tone" }),
      evaluator({
        id: "ev-code",
        name: "Order rules",
        engineKind: "code",
        labels: ["production"],
        fields: [
          { name: "question", isOptional: false },
          { name: "answer", isOptional: false },
        ],
      }),
      evaluator({
        id: "ev-exact",
        name: "Exact match",
        engineKind: "specialised",
        isExactCheck: true,
      }),
      evaluator({
        id: "ev-llm",
        name: "Long judge",
        engineKind: "llm_judge",
        refusal: "llm_judge",
      }),
      evaluator({
        id: "ev-query",
        name: "Slow query",
        engineKind: "query",
        refusal: "deterministic",
      }),
    ];
  });
  afterEach(cleanup);

  describe("when the editor flag is on", () => {
    /** @scenario "The drawer offers what runs on the gateway and shows why the others cannot be picked" */
    it("offers the judges and disables the query under its reason", async () => {
      openDrawer();

      expect(await screen.findByRole("option", { name: "Tone" })).toBeEnabled();
      expect(
        screen.getByRole("option", { name: "Long judge (LLM judge, after the model call only)" }),
      ).toBeEnabled();
      expect(screen.getByRole("option", { name: "Slow query (deterministic)" })).toBeDisabled();
      expect(
        screen.getByRole("group", { name: "Does not run on the gateway" }),
      ).toBeInTheDocument();
    });

    /** @scenario "The drawer saves the evaluator, the label and the variables" */
    it("creates the guardrail at the label, its variables read from the input", async () => {
      const { user, onClose } = openDrawer();

      await user.type(await field("name"), "Order check");
      await user.selectOptions(await field("evaluator"), "ev-code");
      await user.selectOptions(await field("label"), "production");
      await user.selectOptions(await field("failure-mode"), "FAIL_OPEN");
      await user.click(await field("submit"));

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(state.create).toHaveBeenCalledWith({
        projectId: "proj-1",
        name: "Order check",
        description: null,
        evaluatorId: "ev-code",
        evaluatorLabel: "production",
        variables: { question: "input", answer: "input" },
        direction: "PRE",
        failureMode: "FAIL_OPEN",
      });
      expect(state.updateKey).not.toHaveBeenCalled();
    });

    /** @scenario "The drawer names a variable that has nothing to read" */
    it("asks for the unmapped variable and sends nothing", async () => {
      const { user } = openDrawer();

      await user.type(await field("name"), "Order check");
      await user.selectOptions(await field("evaluator"), "ev-code");
      await user.selectOptions(await field("direction"), "POST");
      await user.selectOptions(await field("variable-question"), "input");
      await user.click(await field("submit"));

      expect(await screen.findByText("Choose what answer reads.")).toBeInTheDocument();
      expect(screen.queryByText("Choose what question reads.")).not.toBeInTheDocument();
      expect(state.create).not.toHaveBeenCalled();
    });

    /** @scenario "A guardrail made from a virtual key is attached to it" */
    it("keeps the key's guardrail and turns the new one on beside it", async () => {
      state.attachments = [{ direction: "pre", guardrailIds: ["gr-old"] }];
      const { user, onClose } = openDrawer({ virtualKeyId: "vk-1" });

      await user.type(await field("name"), "Tone check");
      await user.selectOptions(await field("evaluator"), "ev-tone");
      await user.click(await field("submit"));

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(state.updateKey).toHaveBeenCalledWith({
        organizationId: "org-1",
        id: "vk-1",
        seenRevision: "7",
        config: {
          guardrailAttachments: [{ direction: "pre", guardrailIds: ["gr-old", "gr-new"] }],
        },
      });
    });

    /** @scenario "A guardrail that could not be turned on for its key can be tried again" */
    it("keeps the drawer open and turns on the guardrail it already created", async () => {
      state.updateKey.mockRejectedValueOnce(new Error("the key is busy"));
      const { user, onClose } = openDrawer({ virtualKeyId: "vk-1" });
      await user.type(await field("name"), "Tone check");
      await user.selectOptions(await field("evaluator"), "ev-tone");
      await user.click(await field("submit"));

      expect(await screen.findByText("The guardrail was created")).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "Turn on for this key" }));

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(state.create).toHaveBeenCalledTimes(1);
      expect(state.updateKey).toHaveBeenCalledTimes(2);
    });

    /** @scenario "A key that cannot be read again keeps the guardrails it has" */
    it("writes nothing to the key when its refresh fails", async () => {
      state.keyError = new Error("offline");
      const { user } = openDrawer({ virtualKeyId: "vk-1" });

      await user.type(await field("name"), "Tone check");
      await user.selectOptions(await field("evaluator"), "ev-tone");
      await user.click(await field("submit"));

      expect(await screen.findByText("The guardrail was created")).toBeInTheDocument();
      expect(state.updateKey).not.toHaveBeenCalled();
    });

    /** @scenario "The drawer offers only exact checks on streamed chunks" */
    it("disables the streamed chunk for a judge and for code, and explains one already chosen", async () => {
      const { user } = openDrawer();
      await user.type(await field("name"), "Tone check");
      await user.selectOptions(await field("direction"), "STREAM_CHUNK");
      await user.selectOptions(await field("evaluator"), "ev-tone");

      expect(screen.getByRole("option", { name: "On each streamed chunk" })).toBeDisabled();
      expect(await screen.findByText(/too slow for streamed chunks/)).toBeInTheDocument();
      await user.click(await field("submit"));
      expect(state.create).not.toHaveBeenCalled();

      await user.selectOptions(await field("evaluator"), "ev-code");
      expect(screen.getByRole("option", { name: "On each streamed chunk" })).toBeDisabled();
      await user.selectOptions(await field("evaluator"), "ev-exact");
      expect(screen.getByRole("option", { name: "On each streamed chunk" })).toBeEnabled();
    });

    /** @scenario "The drawer offers an LLM judge after the model call alone" */
    it("saves an LLM judge once it is set to run after the model call", async () => {
      const { user } = openDrawer();
      await user.type(await field("name"), "Long check");
      await user.selectOptions(await field("evaluator"), "ev-llm");

      expect(screen.getByRole("option", { name: "Before the model call" })).toBeDisabled();
      expect(screen.getByRole("option", { name: "On each streamed chunk" })).toBeDisabled();
      expect(await screen.findByText(/too slow before the model call/)).toBeInTheDocument();
      await user.click(await field("submit"));
      expect(state.create).not.toHaveBeenCalled();

      await user.selectOptions(await field("direction"), "POST");
      expect(screen.queryByText(/too slow before the model call/)).not.toBeInTheDocument();
      await user.click(await field("submit"));
      expect(state.create).toHaveBeenCalledWith(
        expect.objectContaining({ evaluatorId: "ev-llm", direction: "POST" }),
      );
    });

    /** @scenario "The drawer tells a missing label from one it could not read" */
    it.each([
      ["evaluator_version_not_found", "No version of the evaluator has this label.", 0],
      ["service_unavailable", "Couldn't read the version at this label.", 1],
    ] as const)("on %s says: %s", async (code, message, retries) => {
      state.labelError = failure(code);
      const { user } = openDrawer();

      await user.selectOptions(await field("evaluator"), "ev-code");
      await user.selectOptions(await field("label"), "production");

      expect(await screen.findByText(message)).toBeInTheDocument();
      for (const retry of screen.queryAllByRole("button", { name: "Try again" })) {
        await user.click(retry);
      }
      expect(state.retryLabel).toHaveBeenCalledTimes(retries);
    });

    /** @scenario "The drawer sends only what was changed" */
    it("changes the failure mode of a guardrail whose label moved to an LLM judge", async () => {
      state.guardrails = [
        {
          id: "gr-1",
          name: "Long check",
          description: "Kept",
          evaluatorId: "ev-llm",
          evaluatorLabel: null,
          variables: { input: "input" },
          usesMonitor: false,
          direction: "PRE",
          failureMode: "FAIL_CLOSED",
          updatedAt: SEEN_AT,
        },
      ];
      const { user, onClose } = openDrawer({ guardrailId: "gr-1" });
      await field("failure-mode");
      // Read again with someone else's edit: the save still names the row the form was filled from.
      state.guardrails = [
        {
          ...(state.guardrails[0] as object),
          name: "Theirs",
          updatedAt: "2026-12-24T11:00:00.000Z",
        },
      ];

      await user.selectOptions(await field("failure-mode"), "FAIL_OPEN");
      await user.click(await field("submit"));

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(state.update).toHaveBeenCalledWith({
        id: "gr-1",
        projectId: "proj-1",
        seenUpdatedAt: SEEN_AT,
        failureMode: "FAIL_OPEN",
      });
    });

    /** @scenario "A refused edit opens again on the guardrail as it is now" */
    it("saves over the other person's version once it was opened again", async () => {
      state.guardrails = [savedGuardrail({})];
      editedByAnother({});
      const { user, onClose } = openDrawer({ guardrailId: "gr-1" });
      await user.selectOptions(await field("failure-mode"), "FAIL_OPEN");
      await user.click(await field("submit"));

      await waitFor(() => expect(state.readListAgain).toHaveBeenCalledTimes(1));
      expect(onClose).not.toHaveBeenCalled();
      cleanup();
      openDrawer({ guardrailId: "gr-1" });
      expect(await field("name")).toHaveValue("Theirs");
      await user.selectOptions(await field("failure-mode"), "FAIL_OPEN");
      await user.click(await field("submit"));

      await waitFor(() => expect(state.update).toHaveBeenCalledTimes(2));
      expect(state.update).toHaveBeenLastCalledWith({
        id: "gr-1",
        projectId: "proj-1",
        seenUpdatedAt: THEIRS_AT,
        failureMode: "FAIL_OPEN",
      });
    });

    /** @scenario "The drawer stays open while it saves" */
    it("cannot be closed until the key has the guardrail", async () => {
      let answer: (key: object) => void = () => {};
      state.updateKey.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const { user, onClose } = openDrawer({ virtualKeyId: "vk-1" });
      await user.type(await field("name"), "Tone check");
      await user.selectOptions(await field("evaluator"), "ev-tone");
      await user.click(await field("submit"));

      await waitFor(() => expect(screen.getByRole("button", { name: "Close" })).toBeDisabled());
      await user.keyboard("{Escape}");
      expect(onClose).not.toHaveBeenCalled();

      answer({});
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    /** @scenario "A changed label is saved with the variables it was checked with" */
    it("sends the evaluator, the label, the variables and the direction together", async () => {
      state.guardrails = [
        {
          id: "gr-1",
          name: "Order check",
          description: null,
          evaluatorId: "ev-code",
          evaluatorLabel: "production",
          variables: { question: "input", answer: "input" },
          usesMonitor: false,
          direction: "PRE",
          failureMode: "FAIL_CLOSED",
          updatedAt: SEEN_AT,
        },
      ];
      const { user, onClose } = openDrawer({ guardrailId: "gr-1" });

      await user.selectOptions(await field("label"), "");
      await user.click(await field("submit"));

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(state.update).toHaveBeenCalledWith({
        id: "gr-1",
        projectId: "proj-1",
        seenUpdatedAt: SEEN_AT,
        evaluatorId: "ev-code",
        evaluatorLabel: null,
        variables: { question: "input", answer: "input" },
        direction: "PRE",
      });
    });

    /** @scenario "The drawer says when an evaluator reads nothing of the call" */
    it("explains an evaluator with no variable the call can fill", async () => {
      state.evaluators = [evaluator({ id: "ev-empty", name: "Empty", fields: [] })];
      const { user } = openDrawer();
      await user.type(await field("name"), "Empty check");
      await user.selectOptions(await field("evaluator"), "ev-empty");
      await user.click(await field("submit"));

      expect(
        await screen.findByText(
          "This version has no variable that reads the call. Choose another evaluator.",
        ),
      ).toBeInTheDocument();
      expect(state.create).not.toHaveBeenCalled();
    });

    /** @scenario "Save waits for the version at the label" */
    it("disables the button while the version at the label is read", async () => {
      state.isLabelLoading = true;
      const { user } = openDrawer();
      await user.selectOptions(await field("evaluator"), "ev-code");
      expect(await field("submit")).toBeEnabled();

      await user.selectOptions(await field("label"), "production");

      expect(await field("submit")).toBeDisabled();
    });

    /** @scenario "A saved variable the evaluator no longer has can be removed" */
    it("shows the variable the version no longer has and saves without it", async () => {
      state.guardrails = [
        {
          id: "gr-1",
          name: "Order check",
          description: null,
          evaluatorId: "ev-code",
          evaluatorLabel: null,
          variables: { question: "input", answer: "input", retired: "input" },
          usesMonitor: false,
          direction: "PRE",
          failureMode: "FAIL_CLOSED",
          updatedAt: SEEN_AT,
        },
      ];
      const { user, onClose } = openDrawer({ guardrailId: "gr-1" });

      await user.click(await screen.findByRole("button", { name: "Remove retired" }));
      await user.click(await field("submit"));

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(state.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: "gr-1", variables: { question: "input", answer: "input" } }),
      );
    });

    /** @scenario "The virtual key page opens the drawer for that key" */
    it("opens the drawer for the key from its page", async () => {
      const host = hostWith(true);
      renderWithGatewayHost(
        <GuardrailAttachmentsSection
          organizationId="org-1"
          vkId="vk-1"
          projectId="proj-1"
          projectSlug="web-app"
          attachments={state.attachments as never}
          revision="7"
          canAttach
          onSaved={vi.fn(async () => {})}
        />,
        { host },
      );

      await userEvent.setup().click(screen.getByRole("button", { name: "Add guardrail" }));

      expect(host.recording.drawerOpens).toEqual([
        { drawer: "gatewayGuardrail", params: { virtualKeyId: "vk-1", projectId: "proj-1" } },
      ]);
    });
  });

  describe("when the editor flag is off", () => {
    /** @scenario "With the editor flag off the drawer is the one on monitors" */
    it("lists the evaluators with a guardrail monitor and no labels", async () => {
      openDrawer({ isEditorOn: false });

      expect(await screen.findByRole("option", { name: /Monitored check/ })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: "Tone" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("gateway-guardrail-label")).not.toBeInTheDocument();
    });

    /** @scenario "An edit of a guardrail made on a monitor names the version it was filled from" */
    it("keeps naming the version it was opened on, and the new one once opened again", async () => {
      const onMonitor = { usesMonitor: true, evaluatorId: "ev-monitored" };
      state.guardrails = [savedGuardrail(onMonitor)];
      editedByAnother(onMonitor);
      state.update.mockRejectedValueOnce(failure("gateway_guardrail_changed"));
      const { user, onClose } = openDrawer({ guardrailId: "gr-1", isEditorOn: false });
      await user.type(await field("name"), " on requests");
      await user.click(await field("submit"));
      await waitFor(() => expect(state.readListAgain).toHaveBeenCalledTimes(1));
      await user.click(await field("submit"));
      await waitFor(() => expect(state.readListAgain).toHaveBeenCalledTimes(2));
      expect(onClose).not.toHaveBeenCalled();
      cleanup();
      openDrawer({ guardrailId: "gr-1", isEditorOn: false });
      await user.click(await field("submit"));

      await waitFor(() => expect(state.update).toHaveBeenCalledTimes(3));
      expect(state.update.mock.calls.map(([sent]) => sent.seenUpdatedAt)).toEqual([
        SEEN_AT,
        SEEN_AT,
        THEIRS_AT,
      ]);
    });
  });
});

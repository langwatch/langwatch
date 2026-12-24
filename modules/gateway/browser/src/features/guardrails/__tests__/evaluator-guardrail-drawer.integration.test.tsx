/**
 * @vitest-environment jsdom
 * A guardrail made on an evaluator at a label, from the guardrails page and from a virtual key.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type { GatewayGuardrailEvaluator } from "@langwatch/gateway-contract";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeGatewayHost, renderWithGatewayHost } from "../../../testing.tsx";

const state = vi.hoisted(() => ({
  evaluators: [] as unknown[],
  attachments: [] as unknown[],
  create: vi.fn(),
  updateKey: vi.fn(),
}));

vi.mock("../../../behavior/gateway-api.ts", () => {
  const reads: Record<string, (input: never) => unknown> = {
    "gatewayGuardrails.list": () => [],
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
    "virtualKeys.get": () => ({ config: { guardrailAttachments: state.attachments } }),
  };
  const writes: Record<string, unknown> = {
    "gatewayGuardrails.create": state.create,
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
              const data = reads[path.join(".")]?.(input);
              return {
                data,
                isLoading: false,
                isError: false,
                error: null,
                refetch: async () => ({ data, error: null }),
              };
            };
          }
          if (property === "useMutation") {
            const mutateAsync = writes[path.join(".")] ?? vi.fn();
            return () => ({ mutate: mutateAsync, mutateAsync, isPending: false });
          }
          if (property === "invalidate") return vi.fn();
          if (property === "useUtils") return () => node([]);
          return node([...path, property]);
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
  refusal: null,
  labels: [],
  fields: [
    { name: "input", isOptional: true },
    { name: "output", isOptional: true },
  ],
  ...row,
});

const hostWith = (guardrailsNameEvaluators: boolean) =>
  fakeGatewayHost({
    permissions: ["gatewayGuardrails:manage", "gatewayGuardrails:attach"],
    guardrailsNameEvaluators,
  });

function openDrawer({
  virtualKeyId,
  isEditorOn = true,
}: { virtualKeyId?: string; isEditorOn?: boolean } = {}) {
  const onClose = vi.fn();
  renderWithGatewayHost(
    <GuardrailDrawer virtualKeyId={virtualKeyId} projectId="proj-1" onClose={onClose} />,
    { host: hostWith(isEditorOn) },
  );
  return { onClose, user: userEvent.setup() };
}

const field = (name: string) => screen.findByTestId(`gateway-guardrail-${name}`);

describe("the guardrail drawer on evaluators", () => {
  beforeEach(() => {
    state.create.mockReset();
    state.updateKey.mockReset();
    state.create.mockImplementation(async (input: object) => ({ id: "gr-new", ...input }));
    state.updateKey.mockResolvedValue({});
    state.attachments = [];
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
        id: "ev-llm",
        name: "Long judge",
        engineKind: "llm_judge",
        refusal: "llm_judge",
      }),
    ];
  });
  afterEach(cleanup);

  describe("when the editor flag is on", () => {
    /** @scenario "The drawer offers fast engines and shows why the others cannot be picked" */
    it("offers the decision judge and disables the LLM judge under its reason", async () => {
      openDrawer();

      expect(await screen.findByRole("option", { name: "Tone" })).toBeEnabled();
      expect(screen.getByRole("option", { name: "Long judge (LLM judge)" })).toBeDisabled();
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
        config: {
          guardrailAttachments: [{ direction: "pre", guardrailIds: ["gr-old", "gr-new"] }],
        },
      });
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
          canAttach
          onSaved={vi.fn()}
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
  });
});

/**
 * @vitest-environment jsdom
 * The price of PII detection, asked before a guardrail that names its evaluator starts it.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import {
  type PiiGuardrailsNoticeProps,
  PiiGuardrailsNoticeToken,
  type PiiPriceQuestionProps,
} from "@langwatch/monitor-client";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeGatewayHost, renderWithGatewayHost } from "../../../testing.tsx";

/** Monitor's question as it lends it, without monitor's own reads. */
function PriceQuestionDouble({ onConfirm, onClose }: PiiPriceQuestionProps) {
  return (
    <div data-testid="pii-price-question">
      <button onClick={() => onConfirm({})}>Switch on</button>
      <button onClick={onClose}>Not now</button>
    </div>
  );
}

function NoticeDouble({ projectId }: PiiGuardrailsNoticeProps) {
  return <p data-testid="pii-guardrails-notice">{projectId}</p>;
}

vi.mock("@langwatch/browser-host/lent", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useLent: (token: unknown) =>
    token === PiiGuardrailsNoticeToken ? NoticeDouble : PriceQuestionDouble,
}));
vi.mock("../../../ui/sections/gateway-layout.tsx", () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
const state = vi.hoisted(() => ({
  evaluators: [] as unknown[],
  guardrails: [] as unknown[],
  /** By label, whether the version there detects personal data. */
  atLabel: {} as Record<string, boolean>,
  /** What a read on save answers; undefined answers as the list and the labels do. */
  onSave: undefined as ((input: { evaluatorId: string }) => boolean) | undefined,
  create: vi.fn(),
  update: vi.fn(),
}));

vi.mock("../../../behavior/gateway-api.ts", () => {
  const read = (data: () => unknown) => ({
    useQuery: () => ({
      data: data(),
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    }),
  });
  const mutation = (send: (input: unknown) => Promise<unknown>) => ({
    useMutation: () => ({ mutate: send, mutateAsync: send, isPending: false }),
  });
  return {
    api: {
      useUtils: () => ({
        gatewayGuardrails: {
          list: { invalidate: vi.fn() },
          evaluatorAtLabel: {
            fetch: async (input: { evaluatorId: string; label: string | null }) =>
              evaluator(input.evaluatorId, (state.onSave ?? detectsPiiAt)(input)),
          },
        },
      }),
      gatewayGuardrails: {
        list: read(() => state.guardrails),
        evaluators: read(() => state.evaluators),
        evaluatorAtLabel: {
          useQuery: (
            { evaluatorId, label }: { evaluatorId: string; label: string | null },
            { enabled }: { enabled: boolean },
          ) => ({
            data:
              enabled && label !== null
                ? evaluator(evaluatorId, state.atLabel[label] === true)
                : undefined,
            isLoading: false,
            isError: false,
            error: null,
            refetch: vi.fn(),
          }),
        },
        create: mutation(state.create),
        update: mutation(state.update),
        archive: mutation(vi.fn()),
      },
      monitors: { getAllForProject: read(() => []) },
      virtualKeys: { get: read(() => undefined), update: mutation(vi.fn()) },
    },
  };
});

import GuardrailsPage, {
  GuardrailDrawer,
} from "../../../ui/sections/gateway/gateway-guardrails.screen.tsx";

const evaluator = (id: string, detectsPii: boolean) => ({
  id,
  name: id,
  slug: id,
  engineKind: detectsPii ? "specialised" : "decision",
  detectsPii,
  refusal: null,
  labels: Object.keys(state.atLabel),
  fields: [{ name: "input", isOptional: true }],
});

const detectsPiiAt = ({ evaluatorId, label }: { evaluatorId: string; label: string | null }) =>
  label === null
    ? (state.evaluators as ReturnType<typeof evaluator>[]).some(
        ({ id, detectsPii }) => id === evaluatorId && detectsPii,
      )
    : state.atLabel[label] === true;

const guardrail = (row: object = {}) => ({
  id: "gr-1",
  name: "Block PII",
  description: null,
  evaluatorId: "ev-pii",
  evaluatorLabel: null,
  variables: { input: "input" },
  usesMonitor: false,
  direction: "PRE",
  failureMode: "FAIL_CLOSED",
  archivedAt: null,
  updatedAt: "2026-12-26T10:00:00.000Z",
  ...row,
});

const PROJECT = { id: "proj-1", name: "web-app", slug: "web-app", teamId: "team-1" };
const host = () =>
  fakeGatewayHost({
    permissions: ["gatewayGuardrails:manage"],
    project: PROJECT,
    guardrailsNameEvaluators: true,
  });

async function openDrawer(guardrailId?: string) {
  const onClose = vi.fn();
  renderWithGatewayHost(
    <GuardrailDrawer guardrailId={guardrailId} projectId="proj-1" onClose={onClose} />,
    { host: host() },
  );
  // The drawer takes the focus after it opens, which would end typing that started before it.
  const drawer = await screen.findByRole("dialog");
  await waitFor(() => expect(drawer).toContainElement(document.activeElement as HTMLElement));
  return { onClose, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

const field = (name: string) => screen.findByTestId(`gateway-guardrail-${name}`);

beforeEach(() => {
  for (const write of [state.create, state.update]) write.mockReset();
  state.create.mockImplementation(async (input: object) => ({ id: "gr-new", ...input }));
  state.update.mockImplementation(async (input: object) => input);
  state.atLabel = {};
  state.onSave = undefined;
  state.evaluators = [evaluator("ev-pii", true), evaluator("ev-tone", false)];
  state.guardrails = [];
});
afterEach(cleanup);

describe("given the guardrail drawer", () => {
  /** @scenario "The drawer shows the price before a guardrail starts PII detection" */
  it("asks the price of a new one, and saves it on a yes", async () => {
    const { user, onClose } = await openDrawer();
    await user.type(await field("name"), "Block PII");
    await user.selectOptions(await field("evaluator"), "ev-pii");
    await user.click(await field("submit"));

    expect(await screen.findByTestId("pii-price-question")).toBeInTheDocument();
    expect(state.create).not.toHaveBeenCalled();
    await user.click(screen.getByText("Switch on"));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(state.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ evaluatorId: "ev-pii" }),
    );
  });

  /** @scenario "The drawer shows the price before a guardrail starts PII detection" */
  it("asks the price of one moved to it, and saves the edit on a yes", async () => {
    state.guardrails = [guardrail({ evaluatorId: "ev-tone" })];
    const { user } = await openDrawer("gr-1");
    await user.selectOptions(await field("evaluator"), "ev-pii");
    await user.click(await field("submit"));
    await screen.findByTestId("pii-price-question");
    expect(state.update).not.toHaveBeenCalled();
    await user.click(screen.getByText("Switch on"));

    await waitFor(() =>
      expect(state.update).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: "gr-1", evaluatorId: "ev-pii" }),
      ),
    );
  });

  /** @scenario "The drawer shows the price before a guardrail starts PII detection" */
  it("writes nothing and stays open when the member says not now", async () => {
    const { user, onClose } = await openDrawer();
    await user.type(await field("name"), "Block PII");
    await user.selectOptions(await field("evaluator"), "ev-pii");
    await user.click(await field("submit"));
    await user.click(await screen.findByText("Not now"));

    expect(screen.queryByTestId("pii-price-question")).toBeNull();
    expect(state.create).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(await field("name")).toHaveValue("Block PII");
  });

  describe("when the label's version detects personal data and the latest does not", () => {
    beforeEach(() => {
      state.atLabel = { production: true };
      state.evaluators = [evaluator("ev-moved", false)];
    });

    /** @scenario "The drawer asks the price by the version at the label" */
    it("asks the price of a new guardrail at the label", async () => {
      const { user } = await openDrawer();
      await user.type(await field("name"), "Block PII");
      await user.selectOptions(await field("evaluator"), "ev-moved");
      await user.selectOptions(await field("label"), "production");
      await user.click(await field("submit"));

      await screen.findByTestId("pii-price-question");
      expect(state.create).not.toHaveBeenCalled();
    });

    /** @scenario "The drawer asks the price by the version at the label" */
    it("asks the price when only the label changes", async () => {
      state.guardrails = [guardrail({ evaluatorId: "ev-moved" })];
      const { user } = await openDrawer("gr-1");
      await user.selectOptions(await field("label"), "production");
      await user.click(await field("submit"));

      await screen.findByTestId("pii-price-question");
      expect(state.update).not.toHaveBeenCalled();
    });
  });

  describe("when the evaluator changed after the drawer read it", () => {
    const pickAndSave = async (evaluatorId: string) => {
      const { user, onClose } = await openDrawer();
      await user.type(await field("name"), "Block PII");
      await user.selectOptions(await field("evaluator"), evaluatorId);
      await user.click(await field("submit"));
      return onClose;
    };

    /** @scenario "The drawer reads the evaluator again before it decides about the price" */
    it("asks the price of one that detects personal data now", async () => {
      state.onSave = () => true;
      await pickAndSave("ev-tone");

      await screen.findByTestId("pii-price-question");
      expect(state.create).not.toHaveBeenCalled();
    });

    /** @scenario "The drawer reads the evaluator again before it decides about the price" */
    it("asks nothing of one that no longer does", async () => {
      state.onSave = () => false;
      const onClose = await pickAndSave("ev-pii");

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(state.create).toHaveBeenCalledOnce();
    });

    /** @scenario "The drawer reads the evaluator again before it decides about the price" */
    it("asks the price of an edit whose guardrail no longer detects it", async () => {
      state.guardrails = [guardrail({ evaluatorId: "ev-old" })];
      state.evaluators = [evaluator("ev-pii", true), evaluator("ev-old", true)];
      state.onSave = ({ evaluatorId }) => evaluatorId === "ev-pii";
      const { user } = await openDrawer("gr-1");
      await user.selectOptions(await field("evaluator"), "ev-pii");
      await user.click(await field("submit"));

      await screen.findByTestId("pii-price-question");
      expect(state.update).not.toHaveBeenCalled();
    });

    /** @scenario "The drawer reads the evaluator again before it decides about the price" */
    it("asks the price when it cannot be read again", async () => {
      state.onSave = () => {
        throw new Error("offline");
      };
      await pickAndSave("ev-tone");

      await screen.findByTestId("pii-price-question");
      expect(state.create).not.toHaveBeenCalled();
    });
  });

  /** @scenario "The drawer asks no price for other edits" */
  it.each([
    { from: null, to: "production" },
    { from: "production", to: "staging" },
  ])("asks nothing when a PII guardrail moves from $from to $to", async ({ from, to }) => {
    state.atLabel = { production: true, staging: true };
    state.evaluators = [evaluator("ev-pii", true)];
    state.guardrails = [guardrail({ evaluatorLabel: from })];
    const { user, onClose } = await openDrawer("gr-1");
    await user.selectOptions(await field("label"), to);
    await user.click(await field("submit"));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(state.update.mock.calls[0]?.[0]).toMatchObject({ evaluatorLabel: to });
  });

  /** @scenario "The drawer asks no price for other edits" */
  it("asks nothing for a decision judge", async () => {
    const { user, onClose } = await openDrawer();
    await user.type(await field("name"), "Tone");
    await user.selectOptions(await field("evaluator"), "ev-tone");
    await user.click(await field("submit"));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(state.create).toHaveBeenCalledOnce();
  });

  /** @scenario "The drawer asks no price for other edits" */
  it("asks nothing when a PII guardrail is renamed", async () => {
    state.guardrails = [guardrail()];
    const { user, onClose } = await openDrawer("gr-1");
    await user.type(await field("name"), " now");
    await user.click(await field("submit"));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(state.update.mock.calls[0]?.[0]).toMatchObject({ name: "Block PII now" });
  });
});

describe("given the guardrails list", () => {
  /** @scenario "The guardrail list says when PII checks need a price or are paused" */
  it("shows monitor's notice once when a guardrail detects PII itself", () => {
    state.guardrails = [
      guardrail({ detectsPii: true }),
      guardrail({ id: "gr-2", name: "Block more", detectsPii: true }),
      guardrail({ id: "gr-3", name: "Tone", evaluatorId: "ev-tone", detectsPii: false }),
    ];
    renderWithGatewayHost(<GuardrailsPage />, { host: host() });

    expect(screen.getByTestId("pii-guardrails-notice")).toHaveTextContent("proj-1");
  });

  /** @scenario "The guardrail list says when PII checks need a price or are paused" */
  it("shows no notice when none does", () => {
    state.guardrails = [guardrail({ evaluatorId: "ev-tone", detectsPii: false })];
    renderWithGatewayHost(<GuardrailsPage />, { host: host() });

    expect(screen.getByText("Block PII")).toBeInTheDocument();
    expect(screen.queryByTestId("pii-guardrails-notice")).toBeNull();
  });
});

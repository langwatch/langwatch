/**
 * @vitest-environment jsdom
 * The price of PII detection on a guardrail that names its evaluator: in the drawer and the list.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import {
  type PiiPriceConfirmProps,
  PiiPriceConfirmToken,
  type PiiPriceQuestionProps,
} from "@langwatch/monitor-client";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeGatewayHost, renderWithGatewayHost } from "../../../testing.tsx";

/** Monitor's question and button as it lends them, without monitor's own reads. */
function PriceQuestionDouble({ onConfirm, onClose }: PiiPriceQuestionProps) {
  return (
    <div data-testid="pii-price-question">
      <button onClick={() => onConfirm({ confirmsPiiPrice: true })}>Switch on</button>
      <button onClick={onClose}>Not now</button>
    </div>
  );
}
function PriceConfirmDouble({ name, onConfirm }: PiiPriceConfirmProps) {
  return (
    <button type="button" onClick={onConfirm}>
      {`Confirm the price of ${name}`}
    </button>
  );
}

vi.mock("@langwatch/browser-host/lent", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useLent: (token: unknown) =>
    token === PiiPriceConfirmToken ? PriceConfirmDouble : PriceQuestionDouble,
}));
vi.mock("../../../ui/sections/gateway-layout.tsx", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));

const state = vi.hoisted(() => ({
  evaluators: [] as unknown[],
  guardrails: [] as unknown[],
  create: vi.fn(),
  update: vi.fn(),
  confirmPiiPrice: vi.fn(),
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
      useUtils: () => ({ gatewayGuardrails: { list: { invalidate: vi.fn() } } }),
      gatewayGuardrails: {
        list: read(() => state.guardrails),
        evaluators: read(() => state.evaluators),
        evaluatorAtLabel: read(() => undefined),
        create: mutation(state.create),
        update: mutation(state.update),
        confirmPiiPrice: mutation(state.confirmPiiPrice),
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
  labels: [],
  fields: [{ name: "input", isOptional: true }],
});

const guardrail = (row: object = {}) => ({
  id: "gr-1",
  name: "Block PII",
  description: null,
  evaluatorId: "ev-pii",
  evaluatorLabel: null,
  variables: { input: "input" },
  usesMonitor: false,
  detectsPii: true,
  piiPriceConfirmedAt: null,
  direction: "PRE",
  failureMode: "FAIL_CLOSED",
  archivedAt: null,
  updatedAt: "2026-12-26T10:00:00.000Z",
  ...row,
});

const PROJECT = { id: "proj-1", name: "web-app", slug: "web-app", teamId: "team-1" };
const MANAGE = ["gatewayGuardrails:manage"];

const host = (permissions: readonly string[] = MANAGE) =>
  fakeGatewayHost({ permissions, project: PROJECT, guardrailsNameEvaluators: true });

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
const offers = () => screen.queryAllByRole("button", { name: /^Confirm the price of/ });

beforeEach(() => {
  for (const write of [state.create, state.update, state.confirmPiiPrice]) write.mockReset();
  state.create.mockImplementation(async (input: object) => ({ id: "gr-new", ...input }));
  state.update.mockImplementation(async (input: object) => input);
  state.confirmPiiPrice.mockResolvedValue({});
  state.evaluators = [evaluator("ev-pii", true), evaluator("ev-tone", false)];
  state.guardrails = [];
});
afterEach(cleanup);

describe("given the guardrail drawer", () => {
  /** @scenario "The drawer shows the price before a guardrail starts PII detection" */
  it("asks the price of a new one, and sends the yes with it", async () => {
    const { user, onClose } = await openDrawer();
    await user.type(await field("name"), "Block PII");
    await user.selectOptions(await field("evaluator"), "ev-pii");
    await user.click(await field("submit"));

    expect(await screen.findByTestId("pii-price-question")).toBeInTheDocument();
    expect(state.create).not.toHaveBeenCalled();
    await user.click(screen.getByText("Switch on"));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(state.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ evaluatorId: "ev-pii", confirmsPiiPrice: true }),
    );
  });

  /** @scenario "The drawer shows the price before a guardrail starts PII detection" */
  it("asks the price of one moved to it, and sends the yes with the edit", async () => {
    state.guardrails = [guardrail({ evaluatorId: "ev-tone", detectsPii: false })];
    const { user } = await openDrawer("gr-1");
    await user.selectOptions(await field("evaluator"), "ev-pii");
    await user.click(await field("submit"));
    await user.click(await screen.findByText("Switch on"));

    await waitFor(() =>
      expect(state.update).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: "gr-1", evaluatorId: "ev-pii", confirmsPiiPrice: true }),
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

  /** @scenario "The drawer asks no price for other edits" */
  it("asks nothing for a decision judge", async () => {
    const { user, onClose } = await openDrawer();
    await user.type(await field("name"), "Tone");
    await user.selectOptions(await field("evaluator"), "ev-tone");
    await user.click(await field("submit"));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(state.create.mock.calls[0]?.[0]).not.toHaveProperty("confirmsPiiPrice");
  });

  /** @scenario "The drawer asks no price for other edits" */
  it("asks nothing when a PII guardrail is renamed", async () => {
    state.guardrails = [guardrail()];
    const { user, onClose } = await openDrawer("gr-1");
    await user.type(await field("name"), " now");
    await user.click(await field("submit"));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(state.update.mock.calls[0]?.[0]).toMatchObject({ name: "Block PII now" });
    expect(state.update.mock.calls[0]?.[0]).not.toHaveProperty("confirmsPiiPrice");
  });

  /** @scenario "A PII guardrail without a yes offers its price again" */
  it("offers the price of one without a yes, and keeps the yes alone", async () => {
    state.guardrails = [guardrail()];
    const { user, onClose } = await openDrawer("gr-1");
    await user.click(await screen.findByText("Confirm the price of Block PII"));

    expect(state.confirmPiiPrice).toHaveBeenCalledExactlyOnceWith({
      projectId: "proj-1",
      id: "gr-1",
    });
    expect(state.update).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("given the guardrails list", () => {
  /** @scenario "A PII guardrail without a yes offers its price again" */
  it("offers the price only on the PII guardrail without a yes", async () => {
    state.guardrails = [
      guardrail(),
      guardrail({ id: "gr-2", name: "Agreed", piiPriceConfirmedAt: "2026-12-26T10:00:00.000Z" }),
      guardrail({ id: "gr-3", name: "On a monitor", usesMonitor: true, detectsPii: false }),
      guardrail({ id: "gr-4", name: "Tone", evaluatorId: "ev-tone", detectsPii: false }),
    ];
    renderWithGatewayHost(<GuardrailsPage />, { host: host() });

    expect(offers()).toHaveLength(1);
    await userEvent.setup().click(screen.getByText("Confirm the price of Block PII"));
    expect(state.confirmPiiPrice).toHaveBeenCalledExactlyOnceWith({
      projectId: "proj-1",
      id: "gr-1",
    });
  });

  /** @scenario "A PII guardrail without a yes offers its price again" */
  it("offers nothing to a member who may not manage guardrails", () => {
    state.guardrails = [guardrail()];
    renderWithGatewayHost(<GuardrailsPage />, { host: host([]) });

    expect(screen.getByText("Block PII")).toBeInTheDocument();
    expect(offers()).toHaveLength(0);
  });
});

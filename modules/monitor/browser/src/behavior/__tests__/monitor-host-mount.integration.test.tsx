/**
 * @vitest-environment jsdom
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { getFlowCallbacks } from "@langwatch/browser-host/drawer";
import { AddDatasetRecordDrawerToken } from "@langwatch/trace-client";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useMonitorHost } from "../../model/monitor-host.ts";
import MonitorHostMount from "../monitor-host-mount.tsx";

const drawer = vi.hoisted(() => ({ openDrawer: vi.fn(), closeDrawer: vi.fn() }));
const billing = vi.hoisted(() => ({
  isSaaS: false,
  isFree: false,
  /** What Data privacy says of the free organization's price; undefined while it has not said. */
  financing: undefined as { kind: string } | undefined,
}));
const scopeHost = vi.hoisted(() => ({
  project: () => ({ id: "project-1", slug: "project-1" }),
  organization: () => ({ id: "organization-1" }),
}));
const onCreated = vi.fn();

vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => drawer,
}));
vi.mock("@langwatch/browser-host/capabilities", () => ({
  useUiHostServices: () => ({ session: {}, navigation: {}, route: {}, feedback: {} }),
  useUiCopyTargets: () => ({}),
  useUiScope: () => ({ scopeHost: () => scopeHost }),
  useUiDeployment: () => ({ isSaaS: billing.isSaaS }),
}));
vi.mock("@langwatch/browser-host/feature-flag", () => ({
  useUiFlags: () => ({
    flag: ({ name }: { name: string }) =>
      name === "release_pii_redaction_model_free" && billing.isFree,
  }),
}));

vi.mock("../monitor-api.ts", () => ({
  monitorApi: {
    dataPrivacy: {
      getSnapshot: {
        useQuery: (_input: unknown, { enabled }: { enabled: boolean }) => ({
          data: enabled && billing.financing ? { piiModelFinancing: billing.financing } : undefined,
        }),
      },
    },
  },
}));

function CreateButton() {
  const host = useMonitorHost();
  return (
    <button onClick={() => host.createEvaluator({ onCreated, inputs: ["input", "output"] })}>
      Create
    </button>
  );
}

function PricedReader() {
  return <span data-testid="priced">{String(useMonitorHost().isPiiPriced())}</span>;
}

const ROWS = [{ input: "Where is my order?", output: "It ships today." }];

function AddButton() {
  const host = useMonitorHost();
  return <button onClick={() => host.addToDataset(ROWS)}>Add</button>;
}

afterEach(() => vi.clearAllMocks());

describe("whether PII detection has a price", () => {
  /** @scenario "Where PII detection has no price it is switched on without a question" */
  it.each([
    { isSaaS: true, isFree: false, financing: undefined, isPriced: "true" },
    { isSaaS: true, isFree: true, financing: { kind: "financed" }, isPriced: "false" },
    { isSaaS: true, isFree: true, financing: { kind: "kept_free" }, isPriced: "false" },
    { isSaaS: false, isFree: false, financing: undefined, isPriced: "false" },
    { isSaaS: false, isFree: true, financing: undefined, isPriced: "false" },
  ])("is $isPriced on Cloud: $isSaaS, free: $isFree", ({ isPriced, ...where }) => {
    Object.assign(billing, where);
    render(
      <MonitorHostMount>
        <PricedReader />
      </MonitorHostMount>,
    );
    expect(screen.getByTestId("priced")).toHaveTextContent(isPriced);
  });

  /** @scenario "An organization on the free list that accepted the price is shown it" */
  it.each([
    { who: "an admin accepted the price", financing: { kind: "ended" } },
    { who: "Data privacy says LangWatch never paid", financing: { kind: "none" } },
    { who: "Data privacy has not answered", financing: undefined },
  ])("is true on the free list once $who", ({ financing }) => {
    Object.assign(billing, { isSaaS: true, isFree: true, financing });
    render(
      <MonitorHostMount>
        <PricedReader />
      </MonitorHostMount>,
    );
    expect(screen.getByTestId("priced")).toHaveTextContent("true");
  });
});

describe("adding rows to a dataset", () => {
  /** @scenario "The rows are kept while a dataset is made for them" */
  it("opens the drawer with the rows kept for the whole flow, out of the address", async () => {
    render(
      <MonitorHostMount>
        <AddButton />
      </MonitorHostMount>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(drawer.openDrawer).toHaveBeenCalledWith(
      AddDatasetRecordDrawerToken,
      { isFromRows: true },
      { resetStack: true },
    );
    expect(getFlowCallbacks(AddDatasetRecordDrawerToken)?.readRows?.()).toBe(ROWS);
  });
});

describe("creating an evaluator from the editor", () => {
  /** @scenario "A new workflow evaluator reads what the query selects" */
  it("tells the workflow step what the evaluation gives its judge", async () => {
    render(
      <MonitorHostMount>
        <CreateButton />
      </MonitorHostMount>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    const step = getFlowCallbacks("workflowSelectorForEvaluator");
    const readInputs = step?.readInputs as (() => readonly string[]) | undefined;
    expect(readInputs?.()).toEqual(["input", "output"]);
  });

  /** @scenario "An evaluator created from the editor comes back picked" */
  /** @scenario "A workflow evaluator created from the editor does not leave it" */
  it.each([
    ["evaluatorEditor", "onSave"],
    ["codeEvaluatorEditor", "onSave"],
    ["workflowSelectorForEvaluator", "onCreated"],
  ])("closes the steps and hands over what %s saved", async (step, callback) => {
    render(
      <MonitorHostMount>
        <CreateButton />
      </MonitorHostMount>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(drawer.openDrawer).toHaveBeenCalledWith("evaluatorCategorySelector", undefined, {
      resetStack: true,
    });

    const handOver = getFlowCallbacks(step)?.[callback] as (saved: { id: string }) => unknown;
    expect(handOver({ id: "evaluator_1" })).toBe(true);
    expect(drawer.closeDrawer).toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith("evaluator_1");
  });
});

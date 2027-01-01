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
}));
vi.mock("@langwatch/browser-host/feature-flag", () => ({
  useUiFlags: () => ({ flag: () => false }),
}));

function CreateButton() {
  const host = useMonitorHost();
  return (
    <button onClick={() => host.createEvaluator({ onCreated, inputs: ["input", "output"] })}>
      Create
    </button>
  );
}

const ROWS = [{ input: "Where is my order?", output: "It ships today." }];

function AddButton() {
  const host = useMonitorHost();
  return <button onClick={() => host.addToDataset(ROWS)}>Add</button>;
}

afterEach(() => vi.clearAllMocks());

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

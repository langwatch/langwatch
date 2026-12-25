/**
 * @vitest-environment jsdom
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import { getFlowCallbacks } from "@langwatch/browser-host/drawer";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useMonitorHost } from "../../model/monitor-host.ts";
import MonitorHostMount from "../monitor-host-mount.tsx";

const drawer = vi.hoisted(() => ({ openDrawer: vi.fn(), closeDrawer: vi.fn() }));
const onCreated = vi.fn();

vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => drawer,
}));
vi.mock("@langwatch/browser-host/capabilities", () => ({
  useUiHostServices: () => ({ session: {}, navigation: {}, route: {}, feedback: {} }),
  useUiCopyTargets: () => ({}),
  useUiScope: () => ({ scopeHost: () => undefined }),
}));
vi.mock("@langwatch/browser-host/feature-flag", () => ({ useUiFlags: () => ({}) }));

function CreateButton() {
  const host = useMonitorHost();
  return (
    <button onClick={() => host.createEvaluator({ onCreated, inputs: ["input", "output"] })}>
      Create
    </button>
  );
}

afterEach(() => vi.clearAllMocks());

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

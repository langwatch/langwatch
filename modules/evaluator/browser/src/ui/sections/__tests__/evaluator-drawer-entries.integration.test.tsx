/**
 * @vitest-environment jsdom
 * @see modules/evaluator/specs/evaluator-pages.feature
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const address = vi.hoisted(() => ({
  pathname: "",
  params: {} as Record<string, string>,
  stack: 1,
  callbacks: {} as Record<string, Record<string, unknown> | undefined>,
  flag: undefined as boolean | undefined,
  replaced: [] as string[],
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawerParams: () => address.params,
  getDrawerStack: () => Array.from({ length: address.stack }, () => ({ drawer: "x", params: {} })),
  getFlowCallbacks: (drawer: string) => address.callbacks[drawer],
}));
vi.mock("@langwatch/browser-host/feature-flag", () => ({
  useUiFlags: () => ({ flag: () => address.flag }),
}));
vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({
    pathname: address.pathname,
    replace: (href: string) => address.replaced.push(href),
  }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "proj-1", slug: "web-app" } }),
}));
const Drawer = vi.hoisted(() => () => "the old drawer");
vi.mock("../evaluator-history-panel.tsx", () => ({ EvaluatorHistoryPanel: Drawer }));
vi.mock("../evaluators/evaluator-editor-drawer.tsx", () => ({ EvaluatorEditorDrawer: Drawer }));
vi.mock("../evaluators/code-evaluator-editor-drawer.tsx", () => ({
  CodeEvaluatorEditorDrawer: Drawer,
}));
vi.mock("../evaluators/evaluator-category-selector-drawer.tsx", () => ({
  EvaluatorCategorySelectorDrawer: Drawer,
}));
vi.mock("../evaluators/workflow-selector-for-evaluator-drawer.tsx", () => ({
  WorkflowSelectorForEvaluatorDrawer: Drawer,
}));

import {
  CodeEvaluatorEditorEntry,
  EvaluatorCategorySelectorEntry,
  EvaluatorEditorEntry,
  EvaluatorHistoryEntry,
  WorkflowSelectorForEvaluatorEntry,
} from "../evaluator-drawer-entries.tsx";

const evaluatorId = "evaluator_1";

function expectDrawer() {
  expect(screen.getByText("the old drawer")).toBeInTheDocument();
  expect(address.replaced).toEqual([]);
  cleanup();
}

beforeEach(() => {
  Object.assign(address, {
    pathname: "/web-app/evaluators",
    params: {},
    stack: 1,
    callbacks: {},
    flag: true,
    replaced: [],
  });
});
afterEach(cleanup);

describe("the evaluator drawer addresses", () => {
  /** @scenario "An evaluator drawer opened on its own lands on the page" */
  it("goes to the page from the evaluators, traces and online evaluations pages", async () => {
    for (const page of ["evaluators", "traces", "online-evaluations"]) {
      address.pathname = `/web-app/${page}`;
      address.replaced = [];
      render(<EvaluatorEditorEntry open evaluatorId={evaluatorId} />);
      await waitFor(() => expect(address.replaced).toEqual(["/web-app/evaluators/evaluator_1"]));
      expect(screen.queryByText("the old drawer")).toBeNull();
      cleanup();
    }
  });

  it.each([
    [<EvaluatorCategorySelectorEntry key="a" open />, "/web-app/evaluators/new"],
    [<CodeEvaluatorEditorEntry key="b" open />, "/web-app/evaluators/new?kind=code"],
    [<WorkflowSelectorForEvaluatorEntry key="c" open />, "/web-app/evaluators/new?kind=workflow"],
    [
      <EvaluatorHistoryEntry key="d" evaluatorId={evaluatorId} evaluatorName="Polite" />,
      "/web-app/evaluators/evaluator_1",
    ],
  ])("leads each drawer to its page %#", async (entry, page) => {
    render(entry);
    await waitFor(() => expect(address.replaced).toEqual([page]));
  });

  /** @scenario "A drawer another screen waits for stays a drawer" */
  it("stays a drawer over the workbench, over a drawer and for a waiting screen", () => {
    address.pathname = "/web-app/experiments/workbench/check";
    render(<EvaluatorEditorEntry open evaluatorId={evaluatorId} />);
    expectDrawer();

    address.pathname = "/web-app/traces";
    address.stack = 2;
    render(<EvaluatorEditorEntry open evaluatorId={evaluatorId} />);
    expectDrawer();

    address.stack = 1;
    address.callbacks = { evaluatorEditor: { onSave: () => true } };
    render(<EvaluatorCategorySelectorEntry open />);
    expectDrawer();
  });

  /** @scenario "Without the flag every evaluator drawer opens as before" */
  it("opens the drawer without the flag, and nothing until the flag answers", () => {
    address.flag = false;
    render(<EvaluatorEditorEntry open evaluatorId={evaluatorId} />);
    expectDrawer();

    address.flag = undefined;
    render(<EvaluatorEditorEntry open evaluatorId={evaluatorId} />);
    expect(screen.queryByText("the old drawer")).toBeNull();
    expect(address.replaced).toEqual([]);
  });
});

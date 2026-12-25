/** @see modules/evaluator/specs/evaluator-pages.feature */
import { describe, expect, it, vi } from "vitest";

import { allStaticCommands } from "../model/command-catalogue.ts";
import { handleCommandSelect } from "../model/command-select-handlers.ts";

function pick({ hasEvaluatorPages }: { hasEvaluatorPages: boolean }) {
  const command = allStaticCommands.find((entry) => entry.id === "action-new-evaluation");
  const go = vi.fn();
  const openDrawer = vi.fn();
  const close = vi.fn();
  handleCommandSelect({
    cmd: command!,
    projectSlug: "web-app",
    ctx: { go, newTab: false, close },
    addRecentItem: vi.fn(),
    openDrawer,
    openDrawerByToken: vi.fn(),
    hasEvaluatorPages,
  });
  expect(close).toHaveBeenCalled();
  return { go, openDrawer };
}

describe("the command bar's new evaluation command", () => {
  /** @scenario "New Evaluator in Quick Search opens the page" */
  it("opens the page where evaluators have pages, and the drawer elsewhere", () => {
    const withPages = pick({ hasEvaluatorPages: true });
    expect(withPages.go).toHaveBeenCalledWith("/web-app/evaluators/new");
    expect(withPages.openDrawer).not.toHaveBeenCalled();

    const without = pick({ hasEvaluatorPages: false });
    expect(without.openDrawer).toHaveBeenCalledWith("evaluatorCategorySelector");
    expect(without.go).not.toHaveBeenCalled();
  });
});

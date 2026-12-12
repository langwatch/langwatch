/**
 * @vitest-environment jsdom
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ScenarioHookResult } from "@langwatch/scenario-contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { SetupBand, TeardownBand } from "../run-hook-bands.tsx";

afterEach(cleanup);

const STATE = {
  project: { id: "project_1", name: "Langy test" },
  traces: ["trace_1", "trace_2"],
};

function renderSetup(result: ScenarioHookResult) {
  renderWithDesignSystem(<SetupBand result={result} />);
}

function renderTeardown(result: ScenarioHookResult) {
  renderWithDesignSystem(<TeardownBand result={result} />);
}

describe("<SetupBand/>", () => {
  describe("given a setup that returned state", () => {
    /** @scenario "Setup's state shows as JSON you can fold and copy" */
    it("shows the state as indented JSON with a fold toggle on every non-empty object and array", () => {
      renderSetup({ status: "ok", durationMs: 400, state: STATE });

      const block = screen.getByTestId("hook-setup-state");
      expect(block).toHaveTextContent('"name": "Langy test"');
      expect(
        within(block)
          .getAllByRole("button", { name: /^Fold / })
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual(["Fold value", "Fold project", "Fold traces"]);
    });

    /** @scenario "Setup's state shows as JSON you can fold and copy" */
    it("hides the project's fields when the project is folded", async () => {
      const user = userEvent.setup();
      renderSetup({ status: "ok", durationMs: 400, state: STATE });

      await user.click(screen.getByRole("button", { name: "Fold project" }));

      const block = screen.getByTestId("hook-setup-state");
      expect(block).not.toHaveTextContent("Langy test");
      expect(block).toHaveTextContent("trace_1");
    });

    /** @scenario "Setup's state shows as JSON you can fold and copy" */
    it("copies the state as JSON indented by two spaces", async () => {
      const user = userEvent.setup();
      renderSetup({ status: "ok", durationMs: 400, state: STATE });

      await user.click(screen.getByRole("button", { name: "Copy handoff state" }));

      await waitFor(async () =>
        expect(await navigator.clipboard.readText()).toBe(JSON.stringify(STATE, null, 2)),
      );
    });
  });

  describe("given a setup whose state holds a 250-character string", () => {
    /** @scenario "A long string in the state shows in full" */
    it("shows the whole string", () => {
      const prompt = "a".repeat(250);
      renderSetup({ status: "ok", durationMs: 400, state: { prompt } });

      expect(screen.getByTestId("hook-setup-state")).toHaveTextContent(`"prompt": "${prompt}"`);
    });
  });

  describe("given a setup whose state holds entities", () => {
    /** @scenario "Setup lists what it created, linking in a new tab" */
    it("lists one row per entity and links only the one with a url, in a new tab", () => {
      renderSetup({
        status: "ok",
        durationMs: 400,
        state: {
          project: { id: "project_1", name: "Langy test", url: "https://app.example.com/p/1" },
          traces: [{ id: "trace_1" }, { id: "trace_2" }],
        },
      });

      const list = screen.getByRole("list", { name: "Created" });
      expect(
        within(list)
          .getAllByRole("listitem")
          .map((row) => row.textContent),
      ).toEqual(["projectLangy test", "tracestrace_1", "tracestrace_2"]);
      const links = within(list).getAllByRole("link");
      expect(links).toHaveLength(1);
      expect(links[0]).toHaveTextContent("Langy test");
      expect(links[0]).toHaveAttribute("href", "https://app.example.com/p/1");
      expect(links[0]).toHaveAttribute("target", "_blank");
      expect(links[0]).toHaveAttribute("rel", "noopener noreferrer");
    });
  });

  describe("given a setup whose state holds no entities", () => {
    /** @scenario 'Setup that created no entities shows no "Created" list' */
    it("shows no Created list", () => {
      renderSetup({ status: "ok", durationMs: 400, state: { order_id: "42" } });

      expect(screen.queryByRole("list", { name: "Created" })).toBeNull();
      expect(screen.getByTestId("hook-setup-state")).toHaveTextContent("42");
    });
  });

  describe("given a setup whose state was over 64 KiB", () => {
    /** @scenario "A state over 64 KiB shows the note and no JSON" */
    it("shows the note and no JSON or Created list", () => {
      renderSetup({ status: "ok", durationMs: 400, stateTooLarge: true });

      expect(screen.getByTestId("hook-band-setup")).toHaveTextContent(
        "The state was over 64 KiB, so the run keeps no copy of it.",
      );
      expect(screen.queryByTestId("hook-setup-state")).toBeNull();
      expect(screen.queryByRole("list", { name: "Created" })).toBeNull();
    });
  });

  describe("given a setup with a state whose changes were over a limit", () => {
    /** @scenario "Hook changes over a limit show the note" */
    it("shows the note, not the no-changes note or the hint, and folds the state", () => {
      renderSetup({ status: "ok", durationMs: 400, state: STATE, changesTooLarge: true });

      const band = screen.getByTestId("hook-band-setup");
      expect(band).toHaveTextContent(
        "Setup's changes were over a limit, so the run keeps no copy of them.",
      );
      expect(band).not.toHaveTextContent("Setup reported no changes.");
      expect(screen.queryByTestId("hook-setup-asks-for-changes")).toBeNull();
      expect(screen.queryByRole("list", { name: "Created" })).toBeNull();
      expect(screen.getByRole("button", { name: /Handoff state/ })).toBeInTheDocument();
      expect(screen.queryByTestId("hook-setup-state")).toBeNull();
    });
  });
});

describe("<TeardownBand/>", () => {
  describe("given a teardown whose changes were over a limit", () => {
    /** @scenario "Hook changes over a limit show the note" */
    it("shows the note", () => {
      renderTeardown({ status: "ok", durationMs: 200, changesTooLarge: true });

      expect(screen.getByTestId("hook-band-teardown")).toHaveTextContent(
        "Teardown's changes were over a limit, so the run keeps no copy of them.",
      );
    });
  });

  describe("given a teardown that succeeded and returned an object", () => {
    const returned = { archivedProjects: ["project_1"], errors: [] };

    /** @scenario "Teardown's returned object shows as JSON you can fold and copy" */
    it("shows it as foldable JSON and copies it as JSON indented by two spaces", async () => {
      const user = userEvent.setup();
      renderTeardown({ status: "ok", durationMs: 200, returned });

      const block = screen.getByTestId("hook-teardown-returned");
      expect(block).toHaveTextContent('"archivedProjects": [');
      expect(within(block).getByRole("button", { name: "Fold archivedProjects" })).toBeVisible();

      await user.click(screen.getByRole("button", { name: "Copy returned by teardown" }));

      await waitFor(async () =>
        expect(await navigator.clipboard.readText()).toBe(JSON.stringify(returned, null, 2)),
      );
    });
  });

  describe("given a teardown that succeeded", () => {
    /** @scenario "Only a teardown that succeeded shows the summary line" */
    it("sums up what it returned in one line above the returned object", () => {
      renderTeardown({
        status: "ok",
        durationMs: 200,
        returned: { keptTraces: ["trace_1", "trace_2"] },
      });

      const summary = screen.getByTestId("hook-teardown-summary");
      expect(summary).toHaveTextContent("keptTraces 2");
      const block = screen.getByTestId("hook-teardown-returned");
      expect(
        summary.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });
  });

  describe("given a teardown that failed", () => {
    /** @scenario "Only a teardown that succeeded shows the summary line" */
    it("shows no summary line and keeps its warning", () => {
      renderTeardown({
        status: "failed",
        durationMs: 3100,
        state: { order_id: "order 42" },
        error: "RuntimeError: order locked",
      });

      expect(screen.queryByTestId("hook-teardown-summary")).toBeNull();
      expect(screen.getByTestId("hook-teardown-state")).toHaveTextContent("order 42");
      expect(screen.getByTestId("hook-band-teardown")).toHaveTextContent(
        "Test data may be left behind.",
      );
    });
  });
});

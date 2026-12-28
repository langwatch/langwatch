/**
 * @vitest-environment jsdom
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AddOverrideDrawer, type RetentionEditTarget } from "../add-override-drawer.tsx";

const Wrapper = ({ children }: { children: React.ReactNode }) => (
  <DesignSystemProvider forcedTheme="light">{children}</DesignSystemProvider>
);

const available = { projects: [{ id: "proj-1" }] };

const scopePicker = () => <div data-testid="scope-chip-picker" />;

function renderDrawer(props: Partial<React.ComponentProps<typeof AddOverrideDrawer>>) {
  return render(
    <Wrapper>
      <AddOverrideDrawer
        open
        onClose={() => {}}
        available={available}
        currentProjectId="proj-1"
        isPlatformAdmin={false}
        isSaving={false}
        onSave={() => {}}
        scopePicker={scopePicker}
        {...props}
      />
    </Wrapper>,
  );
}

// Menu-content gating is covered exhaustively by the pure buildRetentionMenuItems
// unit test; these cases lock the drawer-level behaviors that only exist once
// rendered (default switch state, grandfather Save-guard).
describe("AddOverrideDrawer plan-gated behavior", () => {
  afterEach(cleanup);

  describe("when a new policy is created", () => {
    /** @scenario "Saving a policy from the editor never rewrites stored data by itself" */
    it("hands over only the scopes and the period, with no switch to rewrite stored data", () => {
      const onSave = vi.fn();
      // Add mode defaults the scope to the current project and the retention to
      // the default preset, so Create is enabled without further input.
      renderDrawer({ onSave });
      expect(screen.queryByText("Apply this change to existing data")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Create" }));

      expect(onSave).toHaveBeenCalledTimes(1);
      expect(Object.keys(onSave.mock.calls[0]?.[0] ?? {}).toSorted()).toEqual([
        "retentionDays",
        "scopes",
      ]);
      // A new policy opens on "30 days", not the shortest one-week preset.
      expect(onSave.mock.calls[0]?.[0]).toMatchObject({ retentionDays: 35 });
    });
  });

  describe("when a non-admin edits a keep-forever value a platform admin set", () => {
    const legacyTarget: RetentionEditTarget = {
      scope: { scopeType: "ORGANIZATION", scopeId: "org-1" },
      scopeName: "Acme",
      retentionDays: 0,
    };

    /** @scenario "A grandfathered value is shown but never silently changed" */
    it("surfaces it as read-only 'current (legacy)' and refuses to save it until changed", () => {
      const onSave = vi.fn();
      renderDrawer({ editTarget: legacyTarget, onSave });
      // The label shows in both the selected-value readout and the option list,
      // so assert at least one occurrence rather than a unique match.
      expect(screen.getAllByText("Current: keep forever (legacy)").length).toBeGreaterThan(0);
      // Grandfathering: never coerce or silently shorten. Save is clickable, says why it
      // cannot save the read-only legacy value, and never reaches onSave.
      const save = screen.getByRole("button", { name: "Save changes" });
      expect((save as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(save);

      expect(onSave).not.toHaveBeenCalled();
      expect(screen.getByText(/isn't available on your plan/)).toBeTruthy();
    });
  });

  describe("when a paid org edits a stored custom value", () => {
    const threeWeeksTarget: RetentionEditTarget = {
      scope: { scopeType: "ORGANIZATION", scopeId: "org-1" },
      scopeName: "Acme",
      retentionDays: 21,
    };

    /** @scenario "A paid organization can save a custom retention" */
    it("prefills the custom field in weeks and saves the same days", () => {
      const onSave = vi.fn();
      renderDrawer({ editTarget: threeWeeksTarget, onSave });

      expect(screen.queryByText(/\(legacy\)/)).toBeNull();
      expect((screen.getByPlaceholderText("e.g. 8") as HTMLInputElement).value).toBe("3");
      expect(screen.getByText("Stored as 21 days.")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0]?.[0]).toMatchObject({ retentionDays: 21 });
    });
  });

  describe("when a paid org edits a stored 91-day value", () => {
    const threeMonthsTarget: RetentionEditTarget = {
      scope: { scopeType: "ORGANIZATION", scopeId: "org-1" },
      scopeName: "Acme",
      retentionDays: 91,
    };

    /** @scenario "A paid organization sees the full menu and a custom value" */
    it("shows it as the 90 days preset and saves it instead of refusing it as legacy", () => {
      const onSave = vi.fn();
      renderDrawer({ editTarget: threeMonthsTarget, onSave });

      expect(screen.queryByText(/\(legacy\)/)).toBeNull();
      expect(screen.getAllByText("90 days").length).toBeGreaterThan(0);

      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0]?.[0]).toMatchObject({
        retentionDays: 91,
      });
    });
  });

  describe("when a reader without billing access enters a custom length on a plan that bills storage", () => {
    const fourteenWeeksTarget: RetentionEditTarget = {
      scope: { scopeType: "ORGANIZATION", scopeId: "org-1" },
      scopeName: "Acme",
      retentionDays: 98,
    };

    /** @scenario "A reader without subscription:manage cannot save a custom length that bills storage" */
    it("refuses a custom length over the included 91 days and saves one inside it", () => {
      const onSave = vi.fn();
      renderDrawer({ editTarget: fourteenWeeksTarget, billedLocked: true, onSave });

      expect((screen.getByPlaceholderText("e.g. 8") as HTMLInputElement).value).toBe("14");
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      expect(onSave).not.toHaveBeenCalled();
      expect(screen.getByText(/adds storage to your bill/)).toBeTruthy();

      fireEvent.change(screen.getByPlaceholderText("e.g. 8"), { target: { value: "12" } });
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0]?.[0]).toMatchObject({ retentionDays: 84 });
    });

    /** @scenario "A reader without subscription:manage cannot save a custom length that bills storage" */
    it("refuses a stored billed preset too, instead of sending a save the server refuses", () => {
      const onSave = vi.fn();
      renderDrawer({
        editTarget: { ...fourteenWeeksTarget, retentionDays: 371 },
        billedLocked: true,
        maxRetentionDays: 371,
        onSave,
      });

      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

      expect(onSave).not.toHaveBeenCalled();
      expect(screen.getByText(/adds storage to your bill/)).toBeTruthy();
    });
  });

  describe("when a paid cloud plan below Enterprise caps retention at one year", () => {
    const target = (retentionDays: number): RetentionEditTarget => ({
      scope: { scopeType: "ORGANIZATION", scopeId: "org-1" },
      scopeName: "Acme",
      retentionDays,
    });

    /** @scenario "The editor refuses a custom length longer than the plan allows" */
    it("refuses a custom two years, naming the plan's longest length", () => {
      const onSave = vi.fn();
      renderDrawer({ editTarget: target(98), maxRetentionDays: 371, onSave });

      fireEvent.change(screen.getByPlaceholderText("e.g. 8"), { target: { value: "104" } });
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

      expect(onSave).not.toHaveBeenCalled();
      expect(screen.getByText(/between 7 and 371 days on your plan/)).toBeTruthy();
    });

    /** @scenario "The editor refuses a custom length longer than the plan allows" */
    it("shows a stored five years as a read-only legacy entry, never coercing it", () => {
      const onSave = vi.fn();
      renderDrawer({ editTarget: target(1827), maxRetentionDays: 371, onSave });

      expect(screen.getAllByText("Current: 1827 days (legacy)").length).toBeGreaterThan(0);
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      expect(onSave).not.toHaveBeenCalled();
    });
  });
});

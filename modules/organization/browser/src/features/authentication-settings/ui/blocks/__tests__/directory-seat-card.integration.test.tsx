/**
 * @vitest-environment jsdom
 * The seat new directory members land on: Full by default, Lite on an admin's choice.
 * @see specs/licensing/seat-limit-at-provisioning.feature
 */
import "@testing-library/jest-dom/vitest";
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { DirectorySeat } from "@langwatch/organization-contract";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DirectorySeatCard } from "../directory-seat-card.tsx";

afterEach(cleanup);

function renderCard({ directorySeat }: { directorySeat: DirectorySeat }) {
  const onSave = vi.fn();
  render(
    <DesignSystemProvider>
      <DirectorySeatCard directorySeat={directorySeat} saving={false} onSave={onSave} />
    </DesignSystemProvider>,
  );
  return { onSave };
}

describe("given an organisation admin on the authentication settings", () => {
  /** @scenario "An admin chooses the seat for new directory members on the authentication settings" */
  it("shows Full and saves Lite once chosen", async () => {
    const { onSave } = renderCard({ directorySeat: "FULL" });

    expect(screen.getByText("Seat for new directory members")).toBeInTheDocument();
    expect(screen.getByTestId("directory-seat-FULL")).toBeChecked();
    expect(screen.getByTestId("directory-seat-save")).toBeDisabled();

    const user = userEvent.setup();
    await user.click(screen.getByText("Lite Member seat"));
    await user.click(screen.getByTestId("directory-seat-save"));

    expect(onSave).toHaveBeenCalledWith("LITE");
  });

  it("offers nothing to save while the stored seat stays selected", () => {
    renderCard({ directorySeat: "LITE" });

    expect(screen.getByTestId("directory-seat-LITE")).toBeChecked();
    expect(screen.getByTestId("directory-seat-save")).toBeDisabled();
  });
});

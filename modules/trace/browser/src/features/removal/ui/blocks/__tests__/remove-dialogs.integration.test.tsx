/**
 * The remove dialogs: the confirm stays off until the word matches, and each says usage stays.
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { BILLING_LINE_MANY, BILLING_LINE_ONE } from "../../../model/removal-copy.ts";
import { ArchiveTracesDialog } from "../archive-traces-dialog.tsx";
import { EraseTracesDialog } from "../erase-traces-dialog.tsx";

afterEach(cleanup);

function renderErase({ word, count = 1 }: { word: string; count?: number }) {
  const onConfirm = vi.fn();
  renderWithDesignSystem(
    <EraseTracesDialog
      open
      title={
        count === 1 ? "Delete this trace forever (GDPR)?" : `Delete ${count} traces forever (GDPR)?`
      }
      lead="It disappears from every view and export now."
      billingLine={count === 1 ? BILLING_LINE_ONE : BILLING_LINE_MANY}
      confirmationWord={word}
      loading={false}
      onClose={vi.fn()}
      onConfirm={onConfirm}
    />,
  );
  return { onConfirm };
}

const confirmButton = () => screen.getByTestId("erase-confirm");
const confirmationInput = () => screen.getByTestId("erase-confirmation-input");

describe("given the Delete forever (GDPR) dialog for one trace", () => {
  /** @scenario "The confirm button stays off until the confirmation word matches" */
  it("keeps the confirm off until delete is typed, then files with the reference", async () => {
    const user = userEvent.setup();
    const { onConfirm } = renderErase({ word: "delete" });

    expect(confirmButton()).toBeDisabled();
    await user.type(confirmationInput(), "delet");
    expect(confirmButton()).toBeDisabled();

    await user.type(screen.getByPlaceholderText("e.g. the person's request ID"), "DSR-2291");
    await user.type(confirmationInput(), "e");
    expect(confirmButton()).toBeEnabled();

    await user.click(confirmButton());
    expect(onConfirm).toHaveBeenCalledWith({ reference: "DSR-2291" });
  });
});

describe("given the Delete forever (GDPR) dialog for user ID cust_8812", () => {
  /** @scenario "Erasing a person is confirmed by typing their user ID" */
  it("turns the confirm on only once the user ID itself is typed", async () => {
    const user = userEvent.setup();
    renderErase({ word: "cust_8812", count: 1284 });

    await user.type(confirmationInput(), "delete");
    expect(confirmButton()).toBeDisabled();

    await user.clear(confirmationInput());
    await user.type(confirmationInput(), "cust_8812");
    expect(confirmButton()).toBeEnabled();
  });
});

describe("when a remove dialog is shown", () => {
  /** @scenario "Every remove dialog says removed traces stay on usage and the invoice" */
  it("says the traces stay on usage and the invoice, in the archive and the erase dialogs", () => {
    renderWithDesignSystem(
      <ArchiveTracesDialog
        open
        count={3}
        eraseAt={null}
        loading={false}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByText("Archive 3 traces?")).toBeInTheDocument();
    expect(screen.getByText(BILLING_LINE_MANY)).toBeInTheDocument();
    cleanup();

    renderErase({ word: "delete", count: 2 });
    expect(screen.getByText(BILLING_LINE_MANY)).toBeInTheDocument();
  });

  it("says it for a single trace in the singular", () => {
    renderWithDesignSystem(
      <ArchiveTracesDialog
        open
        count={1}
        eraseAt={Date.UTC(2027, 2, 2, 12)}
        loading={false}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByText("Archive this trace?")).toBeInTheDocument();
    expect(screen.getByText(/erased on Mar 2, 2027/)).toBeInTheDocument();
    expect(screen.getByText(BILLING_LINE_ONE)).toBeInTheDocument();
  });
});

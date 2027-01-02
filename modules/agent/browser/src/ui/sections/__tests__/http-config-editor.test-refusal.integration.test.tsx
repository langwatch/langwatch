/**
 * @vitest-environment jsdom
 * @see specs/auth/sign-up-screening.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HttpConfigEditor } from "../http-config-editor.tsx";

afterEach(() => cleanup());

describe("the HTTP config editor's test tab", () => {
  /** @scenario "Every screen a held person can be refused on shows the held message" */
  it("words a refusal the server named by its code", async () => {
    renderWithDesignSystem(
      <HttpConfigEditor
        url="https://agent.example.com"
        onUrlChange={vi.fn()}
        method="POST"
        onMethodChange={vi.fn()}
        bodyTemplate="{}"
        onBodyTemplateChange={vi.fn()}
        outputPath="$.output"
        onOutputPathChange={vi.fn()}
        auth={{ type: "none" }}
        onAuthChange={vi.fn()}
        headers={[]}
        onHeadersChange={vi.fn()}
        onTest={async () => ({ success: false, errorCode: "account_under_review" })}
      />,
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Test" }));
    fireEvent.click(screen.getByRole("tab", { name: "Test" }));

    fireEvent.click(await screen.findByRole("button", { name: "Send Request" }));

    expect(await screen.findByText("We're checking your account")).toBeVisible();
    expect(screen.queryByText(/account_under_review/)).toBeNull();
  });
});

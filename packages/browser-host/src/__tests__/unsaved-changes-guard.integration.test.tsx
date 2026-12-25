/**
 * @vitest-environment jsdom
 * Spec: modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import { UnsavedChangesGuard } from "../unsaved-changes-guard.tsx";

const page = { hasChanges: false };

function renderPages() {
  const router = createMemoryRouter(
    [
      { path: "/list", element: <p>the list</p> },
      {
        path: "/editor",
        element: (
          <>
            <p>the editor</p>
            <UnsavedChangesGuard hasUnsavedChanges={() => page.hasChanges} stepParams={["type"]} />
          </>
        ),
      },
    ],
    { initialEntries: ["/list", "/editor"], initialIndex: 1 },
  );
  renderWithDesignSystem(<RouterProvider router={router} />);
  return router;
}

/** Whether the browser would ask before unloading the page. */
function asksBeforeReload(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

afterEach(cleanup);

describe("given a page with unsaved changes", () => {
  /** @scenario "Leaving the editor with unsaved changes asks first" */
  it.each(["a link", "the back button"])("asks when the member leaves by %s", async (way) => {
    page.hasChanges = true;
    const router = renderPages();
    const leave = () =>
      act(() => (way === "a link" ? router.navigate("/list") : router.navigate(-1)));

    await leave();
    expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();
    expect(asksBeforeReload()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByText("Discard unsaved changes?")).toBeNull());
    expect(router.state.location.pathname).toBe("/editor");

    await leave();
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/list"));
  });

  it("does not ask for a change of query alone, as a drawer makes", async () => {
    page.hasChanges = true;
    const router = renderPages();
    await act(() => router.navigate("/editor?drawer.open=traceV2Details"));
    expect(router.state.location.search).toBe("?drawer.open=traceV2Details");
  });

  /** @scenario "Leaving a new evaluator that was started asks first" */
  it("asks for a change of query that leaves the page's step", async () => {
    page.hasChanges = true;
    const router = renderPages();
    await act(() => router.navigate("/editor?type=exact_match"));
    expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();
    expect(router.state.location.search).toBe("");
  });
});

describe("given a page with nothing changed", () => {
  /** @scenario "Leaving the editor with nothing changed asks nothing" */
  it("leaves at once, and the browser does not ask on a reload", async () => {
    page.hasChanges = false;
    const router = renderPages();
    expect(asksBeforeReload()).toBe(false);
    await act(() => router.navigate("/list"));
    expect(router.state.location.pathname).toBe("/list");
  });
});

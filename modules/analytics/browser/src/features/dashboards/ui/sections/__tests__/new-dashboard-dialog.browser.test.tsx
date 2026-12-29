/**
 * The New dashboard dialog in real Chromium on a phone and a laptop: jsdom lays nothing out.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { DashboardProduct } from "@langwatch/dashboard-contract";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { StubAnalyticsHost } from "../../../../../testing.tsx";
import { renderDashboards } from "../../../__tests__/render-dashboards.test-helpers.tsx";
import { NewDashboardDialog } from "../new-dashboard-dialog.tsx";

afterEach(cleanup);

/** Longer than the dialog on a phone, so a name that does not fit would show. */
const PROJECT = "Storefront product recommendations, all regions and languages";

const WINDOWS = [
  { device: "a phone", width: 390, height: 844 },
  { device: "a laptop", width: 1280, height: 800 },
] as const;

const PLACES: readonly { place: string; product: DashboardProduct; choices: number }[] = [
  { place: "in a project", product: "llm-ops", choices: 3 },
  { place: "at the top of Dashboards", product: null, choices: 2 },
];

const CASES = WINDOWS.flatMap((size) => PLACES.map((place) => ({ ...size, ...place })));

const rect = (element: Element) => element.getBoundingClientRect();

/** Whether `inner` is within `outer`; half a pixel is rounding. */
function isInside({ inner, outer }: { inner: DOMRect; outer: DOMRect }) {
  return (
    inner.left >= outer.left - 0.5 &&
    inner.right <= outer.right + 0.5 &&
    inner.top >= outer.top - 0.5 &&
    inner.bottom <= outer.bottom + 0.5
  );
}

/** Opens the dialog at a window size and waits until its opening motion has come to rest. */
async function openDialog({
  product,
  width,
  height,
}: {
  product: DashboardProduct;
  width: number;
  height: number;
}) {
  await page.viewport(width, height);
  const made: unknown[] = [];
  renderDashboards({
    element: (
      <NewDashboardDialog
        product={product}
        takenNames={[]}
        projectName={PROJECT}
        organizationName="Acme Retail"
        mayShare
        isCreating={false}
        onCreate={(input) => {
          made.push(input);
          return Promise.resolve(true);
        }}
        onClose={() => undefined}
      />
    ),
    host: new StubAnalyticsHost(),
  });
  const dialog = await screen.findByRole("dialog", { name: "New dashboard" });
  await waitFor(() =>
    expect(
      dialog.getAnimations({ subtree: true }).filter(({ playState }) => playState === "running"),
    ).toEqual([]),
  );
  return { dialog, made };
}

describe.each(CASES)("the New dashboard dialog $place on $device", (at) => {
  /** @scenario "The New dashboard dialog fits a phone and a laptop" */
  it(`holds every field, choice and button inside a ${at.width}px window`, async () => {
    const { dialog } = await openDialog(at);
    const controls = [
      screen.getByRole("textbox", { name: "Name" }),
      screen.getByRole("textbox", { name: "Product" }),
      ...screen.getAllByRole("radio").map((radio) => radio.closest("label") ?? radio),
      screen.getByRole("button", { name: "Cancel" }),
      screen.getByRole("button", { name: "Create" }),
    ];

    expect(controls).toHaveLength(4 + at.choices);
    const outer = rect(dialog);
    expect(isInside({ inner: outer, outer: new DOMRect(0, 0, at.width, at.height) })).toBe(true);
    const outside = controls.filter((control) => !isInside({ inner: rect(control), outer }));
    expect(outside.map((control) => control.textContent)).toEqual([]);
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(at.width);
  });

  /** @scenario "The New dashboard dialog fits a phone and a laptop" */
  it("picks another choice and makes the dashboard with a click", async () => {
    const { made } = await openDialog(at);

    await userEvent.click(screen.getByText("Everyone in Acme Retail"));
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() =>
      expect(made).toEqual([
        { name: "Untitled dashboard 1", scope: "ORGANIZATION", homeProduct: at.product },
      ]),
    );
  });
});

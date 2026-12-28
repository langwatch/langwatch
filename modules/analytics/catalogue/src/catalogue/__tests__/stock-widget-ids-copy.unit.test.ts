/**
 * The process package labels a widget's failures by its stock widget from a committed copy of
 * the ids (it cannot depend on this package). This test keeps that copy equal to the catalogue.
 * Regenerate it with `pnpm test -u <this file>`.
 * @see modules/dashboard/specs/dashboards-telemetry.feature
 */

import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { IMPLEMENTED_WIDGET_IDS } from "../index.ts";

const COPY = fileURLToPath(
  new URL("../../../../process/src/rules/lwql-stock-widget-ids.generated.json", import.meta.url),
);

describe("given the stock widget ids the process package labels widget failures by", () => {
  /** @scenario "Telemetry: the server's stock widget ids match the catalogue" */
  it("keeps the committed copy equal to the catalogue's widgets with code", async () => {
    await expect(`${JSON.stringify(IMPLEMENTED_WIDGET_IDS, null, 1)}\n`).toMatchFileSnapshot(COPY);
  });
});

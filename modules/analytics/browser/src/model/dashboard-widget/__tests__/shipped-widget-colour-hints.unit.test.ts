import {
  BOARD_TEMPLATES,
  IMPLEMENTED_WIDGET_IDS,
  implementedWidget,
} from "@langwatch/analytics-catalogue";
import { describe, expect, it } from "vitest";

import { rawColourHints } from "../widget-colour-hints.ts";

const shipped = [
  ...IMPLEMENTED_WIDGET_IDS.flatMap((id) => implementedWidget(id) ?? []),
  ...BOARD_TEMPLATES.flatMap((template) => template.widgets),
];

describe("the widget code the catalogue ships", () => {
  describe("given every catalogue and template widget that has code", () => {
    /** @scenario "The shipped widget code raises no colour hint" */
    it("finds no hard-coded colour in any of them", () => {
      expect(shipped.length).toBeGreaterThan(0);
      for (const { key, definition } of shipped) {
        expect(rawColourHints(definition.code), key).toEqual([]);
      }
    });
  });
});

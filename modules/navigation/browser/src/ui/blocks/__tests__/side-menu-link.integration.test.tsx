/**
 * @vitest-environment jsdom
 * Spec: modules/navigation/specs/product-sidebars.feature
 */

import { system } from "@langwatch/design-system/system";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import { LuSettings } from "react-icons/lu";
import { afterEach, describe, expect, it } from "vitest";

import { WithStubNavigationHost } from "../../../testing.tsx";
import { SideMenuLink } from "../side-menu-link.tsx";

/** Every stylesheet rule the page holds, as the text the browser parsed. */
function injectedCss(): string {
  return Array.from(document.querySelectorAll("style"))
    .map((style) => style.textContent ?? "")
    .join("\n");
}

/** The hover rules written for any of the element's generated classes. */
function hoverRulesFor({ element }: { element: HTMLElement }): string[] {
  const classes = Array.from(element.classList);
  return injectedCss()
    .split("}")
    .filter((rule) => rule.includes("hover") && classes.some((name) => rule.includes(`.${name}`)));
}

/** The element's own style rules, outside the recipes' layer, which they outrank in both modes. */
function ownRulesFor({ element }: { element: HTMLElement }): string {
  const classes = Array.from(element.classList);
  return injectedCss()
    .split("}")
    .filter((rule) => classes.some((name) => rule.trim().startsWith(`.${name}{`)))
    .join("}");
}

/** What a colour token resolves to in one mode: its own value there, or the one both share. */
function shownColour({ token, mode }: { token: string; mode: "light" | "dark" }): string {
  const found = system.tokens.getByName(token);
  const { conditions } = found?.extensions ?? {};
  const value = String(conditions?.[`_${mode}`] ?? conditions?.base ?? found?.value);
  const [, alias] = /^\{(.+)\}$/.exec(value) ?? [];
  return alias ? shownColour({ token: alias, mode }) : value;
}

afterEach(() => {
  cleanup();
});

describe("a sidebar entry", () => {
  describe("when the pointer rests on it", () => {
    /** @scenario A sidebar entry underlines under the pointer */
    it("underlines, as the link recipe's plain variant does", () => {
      renderWithDesignSystem(
        <WithStubNavigationHost>
          <SideMenuLink icon={<LuSettings />} label="Members" href="/settings/members" />
        </WithStubNavigationHost>,
      );

      const entry = screen.getByRole("link", { name: "Members" });
      expect(entry).toHaveAttribute("href", "/settings/members");
      expect(hoverRulesFor({ element: entry }).join("}")).toMatch(/text-decoration:\s*underline/);
    });
  });

  describe("when it carries a count", () => {
    /** @scenario "A count in the sidebar reads in white" */
    it("writes the count in white on deep green", () => {
      renderWithDesignSystem(
        <WithStubNavigationHost>
          <SideMenuLink icon={<LuSettings />} label="Dashboard" href="/ops" badgeNumber={3} />
        </WithStubNavigationHost>,
      );

      const css = ownRulesFor({ element: screen.getByText("3") });
      expect(css).toContain(";color:var(--chakra-colors-green-contrast);");
      expect(css).toContain(";background-color:var(--chakra-colors-green-700);");
    });

    /** @scenario "A count in the sidebar reads in white" */
    it.each(["light", "dark"] as const)("reads white on deep green in %s mode", (mode) => {
      expect(shownColour({ token: "colors.green.contrast", mode })).toBe("white");
      expect(shownColour({ token: "colors.green.700", mode })).toBe("#276749");
    });
  });
});

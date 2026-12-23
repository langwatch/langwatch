/**
 * The public page about coding agents says who can look inside a personal project.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PERSONAL_PROJECTS_VIEWER_LABEL } from "@langwatch/authorization";
import { describe, expect, it } from "vitest";

const page = readFileSync(
  fileURLToPath(new URL("../../../../../../docs/coding-agents/privacy.mdx", import.meta.url)),
  "utf8",
);

describe("given the coding agents privacy page", () => {
  /** @scenario "PP54 The public privacy page says who can look" */
  it("says who can look, and what is recorded", () => {
    expect(page).toContain("other members cannot look inside it");
    expect(page).toContain("administrators included, unless your organization has overseer access");
    expect(page).toContain("It is off by default. Only LangWatch can turn it on");
    expect(page).toContain("to one person at a time, by name");
    expect(page).toContain("Only you can change, create, share or delete what is inside.");
    expect(page).toContain("No other role or access opens your project.");
    expect(page).toContain("Looks are recorded in your organization's");
    expect(page).toContain("You can see the recorded looks yourself");
  });

  /** @scenario "PP54 The public privacy page says who can look" */
  it("sends no member to the audit log, and does not use the permission's screen name", () => {
    expect(page).not.toMatch(/you can read the (audit )?log/i);
    expect(page).not.toContain(PERSONAL_PROJECTS_VIEWER_LABEL);
  });
});

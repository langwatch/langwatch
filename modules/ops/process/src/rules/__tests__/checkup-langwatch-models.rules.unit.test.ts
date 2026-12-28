/**
 * @vitest-environment node
 * The LangWatch models rows: pass when available, else not checked with one reason and its fix.
 */
import { CHECKUP_DOCS } from "@langwatch/ops-contract";
import { describe, expect, it } from "vitest";

import {
  langWatchJudgeVerdict,
  langWatchManagedModelsVerdict,
} from "../checkup-langwatch-models.rules.ts";

describe("langWatchJudgeVerdict", () => {
  /** @scenario "The LangWatch Instant Evals judge row says whether this organization can judge with LangWatch's model, and the one reason it cannot" */
  it("passes when available and otherwise reads not checked with the reason's own fix", () => {
    expect(langWatchJudgeVerdict("available")).toMatchObject({ outcome: "verified" });

    const license = langWatchJudgeVerdict("not_in_license");
    expect(license).toMatchObject({ outcome: "unchecked", docsPath: CHECKUP_DOCS.connect });
    expect(license.outcome !== "verified" && license.fix).toContain("Settings, License");

    const off = langWatchJudgeVerdict("switched_off");
    expect(off).toMatchObject({ outcome: "unchecked", docsPath: CHECKUP_DOCS.connect });
    expect(off.outcome !== "verified" && off.fix).toContain("Settings, Connect");

    const operator = langWatchJudgeVerdict("ask_operator");
    expect(operator).toMatchObject({ outcome: "unchecked", docsPath: CHECKUP_DOCS.connect });
    expect(operator.outcome !== "verified" && operator.fix).toMatch(
      /^Ask whoever runs the install/,
    );

    const disconnected = langWatchJudgeVerdict("not_connected");
    expect(disconnected).toMatchObject({ outcome: "unchecked", docsPath: CHECKUP_DOCS.connect });
    expect(disconnected.outcome !== "verified" && disconnected.fix).toMatch(
      /^Whoever runs the install turns Connect on/,
    );
  });
});

describe("langWatchManagedModelsVerdict", () => {
  /** @scenario "The LangWatch managed models row says whether this organization can use LangWatch's managed models, and the one reason it cannot" */
  it("passes when available and otherwise reads not checked with the reason's own fix", () => {
    expect(langWatchManagedModelsVerdict("available")).toMatchObject({ outcome: "verified" });

    const license = langWatchManagedModelsVerdict("not_in_license");
    expect(license).toMatchObject({ outcome: "unchecked", docsPath: CHECKUP_DOCS.connect });
    expect(license.outcome !== "verified" && license.fix).toContain("Settings, License");

    const off = langWatchManagedModelsVerdict("switched_off");
    expect(off).toMatchObject({ outcome: "unchecked", docsPath: CHECKUP_DOCS.connect });
    expect(off.outcome !== "verified" && off.fix).toContain("Settings, Connect");

    const disconnected = langWatchManagedModelsVerdict("not_connected");
    expect(disconnected).toMatchObject({ outcome: "unchecked", docsPath: CHECKUP_DOCS.connect });
    expect(disconnected.outcome !== "verified" && disconnected.fix).toMatch(
      /^Whoever runs the install turns Connect on/,
    );
  });
});

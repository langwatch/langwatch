// @vitest-environment jsdom
// Spec: packages/design-system/specs/judge-engine-mark.feature

import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  JUDGE_ENGINE_MARK_KINDS,
  JudgeEngineMark,
} from "../src/components/brand/judge-engine-mark.tsx";
import { renderWithDesignSystem } from "../src/testing/index.tsx";

afterEach(cleanup);

describe("JudgeEngineMark", () => {
  /** @scenario "Every engine draws its own mark" */
  it("draws a different hidden icon per engine", () => {
    const { container } = renderWithDesignSystem(
      <>
        {JUDGE_ENGINE_MARK_KINDS.map((kind) => (
          <JudgeEngineMark key={kind} kind={kind} />
        ))}
      </>,
    );
    const marks = [...container.querySelectorAll("[data-engine]")];
    expect(marks).toHaveLength(JUDGE_ENGINE_MARK_KINDS.length);
    expect(marks.every((mark) => mark.getAttribute("aria-hidden") === "true")).toBe(true);
    expect(new Set(marks.map((mark) => mark.querySelector("svg")?.innerHTML)).size).toBe(
      marks.length,
    );
  });
});

/**
 * The engine tiles while Langy's change to How to judge is marked, kept and undone, laid out by
 * real Chromium: it drops a size container inside a fieldset that gets a child as a layered
 * style rule arrives.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { EditorSection } from "../../elements/editor-section.tsx";
import { LangyLight } from "../../elements/langy-light.tsx";
import { type EngineKind, EnginePicker } from "../engine-picker.tsx";

afterEach(cleanup);

function MarkedJudge({ next }: { next: EngineKind }) {
  const [engine, setEngine] = useState<"llm_judge" | EngineKind>("llm_judge");
  const [isLit, setLit] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          addLayeredRule();
          setEngine(next);
          setLit(true);
        }}
      >
        Langy writes
      </button>
      <LangyLight
        mark={{ isLit, keep: () => setLit(false), undo: () => setLit(false) }}
        label="how to judge"
        words="Langy changed how to judge"
        testId="langy-judge"
      >
        <EditorSection number={2} title="How to judge" testId="how-to-judge">
          <EnginePicker value={engine} onChange={vi.fn()} />
          <textarea key={String(isLit)} defaultValue={isLit ? "new" : "old"} />
        </EditorSection>
      </LangyLight>
    </>
  );
}

/** As the first Keep and Undo button does in a built page, where rules are inserted one by one. */
function addLayeredRule() {
  const style = document.querySelector<HTMLStyleElement>("style[data-layered]");
  style?.sheet?.insertRule("@layer recipes { .first-of-its-kind { display: flex; } }");
}

const tileHeight = () => screen.getByTestId("engine-code").getBoundingClientRect().height;
const frame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

/** @scenario "The kinds of judge stay in view while Langy's change is marked" */
it.each([
  { next: "decision", press: "Keep how to judge" },
  { next: "code", press: "Undo how to judge" },
] as const)(
  "keeps the tiles drawn when Langy picks $next, then on $press",
  async ({ next, press }) => {
    renderWithDesignSystem(
      <div style={{ width: 430 }}>
        <style data-layered />
        <MarkedJudge next={next} />
      </div>,
    );
    await frame();
    expect(tileHeight()).toBeGreaterThan(50);

    // Twice: the first time, the buttons' own styles still arrive as new style elements.
    for (let round = 0; round < 2; round++) {
      fireEvent.click(screen.getByRole("button", { name: "Langy writes" }));
      await frame();
      expect(tileHeight()).toBeGreaterThan(50);

      fireEvent.click(screen.getByRole("button", { name: press }));
      await frame();
      expect(tileHeight()).toBeGreaterThan(50);
    }
  },
);

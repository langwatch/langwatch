/**
 * @vitest-environment jsdom
 * The determinate bar over the table while an Instant Eval run judges.
 * @see specs/traces-v2/instant-eval-search.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import { describe, expect, it, vi } from "vitest";

import {
  InstantEvalProgressBar,
  instantEvalProgressCopy,
  instantEvalProgressPercent,
} from "../instant-eval-progress.tsx";

const wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <DesignSystemProvider forcedTheme="light">{children}</DesignSystemProvider>
);

describe("given a run with total 10,000, progress 3,200 and 412 matched", () => {
  describe("when the progress bar renders", () => {
    /** @scenario "A determinate bar reads the run's counters" */
    it("reads the counters with a Stop button, at 32 percent", () => {
      const onStop = vi.fn();
      render(
        <InstantEvalProgressBar
          judged={3_200}
          total={10_000}
          matched={412}
          question="the user is annoyed"
          phase="judging"
          onStop={onStop}
        />,
        { wrapper },
      );
      expect(screen.getByText("Judging 3,200 / 10,000 · 412 matched")).toBeInTheDocument();
      expect(instantEvalProgressPercent({ judged: 3_200, total: 10_000 })).toBe(32);
      fireEvent.click(screen.getByRole("button", { name: "Stop judging" }));
      expect(onStop).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A stopped run is read until its numbers hold still" */
    it("says it is stopping, with Stop disabled, once the run was asked to stop", () => {
      const onStop = vi.fn();
      render(
        <InstantEvalProgressBar
          judged={500}
          total={1_354}
          matched={72}
          question="the user is annoyed"
          phase="stopping"
          onStop={onStop}
        />,
        { wrapper },
      );
      expect(screen.getByText("Stopping 500 / 1,354 · 72 matched")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Stop judging" })).toBeDisabled();
      expect(
        instantEvalProgressCopy({
          judged: 920,
          total: 1_354,
          matched: 127,
          phase: "settling",
        }),
      ).toBe("Reading the last verdicts 920 / 1,354 · 127 matched");
    });

    it("says the total is still being counted before the run has one", () => {
      expect(instantEvalProgressCopy({ judged: 0, total: null, matched: 0 })).toBe(
        "Judging 0 / … · 0 matched",
      );
      expect(instantEvalProgressPercent({ judged: 0, total: null })).toBeNull();
    });
  });
});

describe("given a narrow screen", () => {
  describe("when the progress bar renders with a long question", () => {
    /** @scenario "The progress counters stay on one line on a narrow screen" */
    it("keeps the counters on one line and lets the question wrap below instead of squeezing them", () => {
      render(
        <InstantEvalProgressBar
          judged={412}
          total={1_234_567}
          matched={37}
          question="about the user being annoyed by the wait for an answer"
          phase="judging"
          onStop={vi.fn()}
        />,
        { wrapper },
      );
      const counters = screen.getByText("Judging 412 / 1,234,567 · 37 matched");
      expect(getComputedStyle(counters).whiteSpace).toBe("nowrap");
      expect(getComputedStyle(counters.parentElement as HTMLElement).flexWrap).toBe("wrap");
    });
  });
});

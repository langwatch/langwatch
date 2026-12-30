/**
 * The run's results log: a dark terminal screen whose every entry names its role.
 * @vitest-environment jsdom
 * @see modules/scenario/specs/run-results-log.feature
 */
import { getRawColorValue } from "@langwatch/design-system/color-mode";
import {
  installTestColourVariables,
  renderWithDesignSystem,
  type TestColourVariables,
} from "@langwatch/design-system/testing";
import {
  SimulationRunStatus,
  type SimulationRunResult,
  SimulationVerdict,
} from "@langwatch/scenario-contract";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CONSOLE_COLORS,
  LOG_ROLES,
  STATUS_COLOR_MAP,
  VERDICT_COLOR_MAP,
} from "../../../../model/simulation-console/constants.ts";
import { RunTurnSeparator } from "../../../sections/simulations/run-turn-separator.tsx";
import { SimulationConsole } from "../simulation-console.tsx";

// The separator reads its project and the turn's trace over the network; with no trace it
// renders the bare line and label, which is all these tests read.
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1" } }),
}));
vi.mock("../../../../behavior/simulations/use-turn-trace.ts", () => ({
  useTurnTrace: () => ({ data: undefined }),
}));
vi.mock("../../../../behavior/use-trace-details-drawer.ts", () => ({
  useTraceDetailsDrawer: () => ({ openTraceDetailsDrawer: () => undefined }),
}));

const MODES = ["light", "dark"] as const;

const SCORED_RUN: SimulationRunResult = {
  verdict: SimulationVerdict.FAILURE,
  metCriteria: ["greets the user"],
  unmetCriteria: ["offers a refund"],
  reasoning: "The agent never offered the refund.",
};

// The serialized error the scenario SDK stores for a self-signed certificate.
const CERT_ERROR_RUN: SimulationRunResult = {
  verdict: SimulationVerdict.FAILURE,
  metCriteria: [],
  unmetCriteria: [],
  error: JSON.stringify({
    name: "Error",
    message:
      "[UserSimulatorAgent] AI_RetryError: Failed after 3 attempts. Last error: Cannot connect to API: self-signed certificate in certificate chain",
    stack: "Error: [UserSimulatorAgent] AI_RetryError...",
  }),
};

/** WCAG 2.x linearised value of one 8-bit sRGB channel of a hex colour. */
function channel(hex: string, start: number): number {
  const ratio = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
  return ratio <= 0.04045 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.x relative luminance of an opaque colour. */
function luminance(colour: string): number {
  const named: Record<string, string> = { white: "#ffffff", black: "#000000" };
  const hex = (named[colour.toLowerCase()] ?? colour).replace(
    /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i,
    "#$1$1$2$2$3$3",
  );
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`Expected an opaque hex colour: ${colour}`);
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}

/** WCAG 2.x contrast ratio between two tokens, in whichever mode the variables are in. */
function contrast(foreground: string, background: string): number {
  const a = luminance(getRawColorValue(foreground));
  const b = luminance(getRawColorValue(background));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The log entry holding `element`. */
function lineHolding(element: HTMLElement): HTMLElement {
  const line = element.closest<HTMLElement>("[data-log-role]");
  if (!line) throw new Error(`No log line holds "${element.textContent ?? ""}"`);
  return line;
}

/** The log entry holding `text`. */
function lineOf(text: string | RegExp): HTMLElement {
  return lineHolding(screen.getByText(text));
}

/** The tag printed in a log entry's gutter. */
function tagOf(line: HTMLElement): string | null {
  return line.firstElementChild?.textContent ?? null;
}

describe("the run results log", () => {
  let colours: TestColourVariables | undefined;

  afterEach(() => {
    cleanup();
    colours?.dispose();
    colours = undefined;
  });

  describe("given a run that finished", () => {
    /** @scenario "The results log is a dark screen in a mono font" */
    it("sits on the terminal screen in the mono font", () => {
      renderWithDesignSystem(
        <SimulationConsole status={SimulationRunStatus.SUCCESS} results={SCORED_RUN} />,
      );

      const log = screen.getByTestId("simulation-console");
      expect(log).toHaveStyle({
        background: "var(--chakra-colors-terminal-bg)",
        color: "var(--chakra-colors-terminal-fg)",
        fontFamily: "var(--chakra-fonts-mono)",
      });
    });
  });

  describe("when the app is in light mode or in dark mode", () => {
    /** @scenario "The log's screen stays dark in light and dark mode" */
    it("resolves the log's screen to the same near-black in both modes", () => {
      colours = installTestColourVariables({ mode: "light" });
      const light = getRawColorValue(CONSOLE_COLORS.consoleBg);
      colours.setMode("dark");
      const dark = getRawColorValue(CONSOLE_COLORS.consoleBg);

      expect(dark).toBe(light);
      expect(luminance(light)).toBeLessThan(0.01);
    });
  });

  describe("given a run the judge scored with one met and one unmet criterion", () => {
    /** @scenario "The run's summary and the judge's criteria name their role" */
    it("tags the status as run and every judge entry as judge", () => {
      renderWithDesignSystem(
        <SimulationConsole status={SimulationRunStatus.FAILED} results={SCORED_RUN} />,
      );

      expect(tagOf(lineOf("Status:"))).toBe("run");
      expect(tagOf(lineOf(/Met criteria \(1\)/))).toBe("judge");
      expect(tagOf(lineOf(/Unmet criteria \(1\)/))).toBe("judge");
      expect(tagOf(lineOf("Reasoning:"))).toBe("judge");
    });
  });

  describe("given a run that failed with a handled error that has a hint", () => {
    /** @scenario "An error and its hint name their role" */
    it("tags the error as error and its hint as warn", () => {
      renderWithDesignSystem(
        <SimulationConsole status={SimulationRunStatus.ERROR} results={CERT_ERROR_RUN} />,
      );

      expect(tagOf(lineOf("Secure connection failed"))).toBe("error");
      const hint = screen.getByTestId("scenario-handled-error-hint");
      expect(tagOf(lineHolding(hint))).toBe("warn");
    });
  });

  describe("given each role tag colour and each status colour of the log", () => {
    const logColours = [
      ...Object.values(LOG_ROLES).map((role) => role.color),
      ...Object.values(STATUS_COLOR_MAP),
      ...Object.values(VERDICT_COLOR_MAP),
      CONSOLE_COLORS.consoleText,
      CONSOLE_COLORS.keyText,
    ];

    /** @scenario "Every colour in the log meets WCAG AA on the log's screen" */
    it.each(MODES)("reads at 4.5:1 or more on the log's screen in %s mode", (mode) => {
      colours = installTestColourVariables({ mode });
      for (const colour of new Set(logColours)) {
        expect.soft(contrast(colour, CONSOLE_COLORS.consoleBg), colour).toBeGreaterThanOrEqual(4.5);
      }
    });
  });

  describe("given a conversation turn with a separator", () => {
    /** @scenario "A turn separator's label meets WCAG AA on the run view" */
    it("reads its Turn label at 4.5:1 or more on the run view in light and dark mode", () => {
      renderWithDesignSystem(<RunTurnSeparator index={2} traceId="trace-1" />);
      expect(screen.getByText("Turn 2")).toHaveStyle({ color: "var(--chakra-colors-fg-subtle)" });

      colours = installTestColourVariables({ mode: "light" });
      for (const mode of MODES) {
        colours.setMode(mode);
        // The run drawer body and the standalone run page both sit on bg.card.
        expect.soft(contrast("fg.subtle", "bg.card"), mode).toBeGreaterThanOrEqual(4.5);
      }
    });
  });
});

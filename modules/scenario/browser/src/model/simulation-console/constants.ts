import {
  SimulationRunStatus as ScenarioRunStatus,
  SimulationVerdict as Verdict,
} from "@langwatch/scenario-contract";

/**
 * The results log is a terminal screen: the design system's `terminal.*` palette is the same
 * dark screen in both colour modes, and each of these reads at 4.5:1 or more on `terminal.bg`.
 */
export const CONSOLE_COLORS = {
  consoleBg: "terminal.bg",
  titleBarBg: "terminal.frame",
  border: "terminal.border",
  consoleText: "terminal.fg",
  keyText: "terminal.faint",
  successColor: "terminal.green",
  failureColor: "terminal.red",
  warningColor: "terminal.yellow",
  infoColor: "terminal.blue",
} as const;

/** One colour of the results log. */
export type ConsoleColor = (typeof CONSOLE_COLORS)[keyof typeof CONSOLE_COLORS];

/** Who wrote a line of the results log. */
export type LogRole = "run" | "judge" | "error" | "warning";

/**
 * Each role's tag and colour. The tag is printed on the line, so a role never leans on colour
 * alone; the colours come from the terminal palette, so they pass AA on the log's screen.
 */
export const LOG_ROLES: Record<LogRole, { tag: string; color: string }> = {
  run: { tag: "run", color: "terminal.faint" },
  judge: { tag: "judge", color: "terminal.magenta" },
  error: { tag: "error", color: "terminal.red" },
  warning: { tag: "warn", color: "terminal.yellow" },
};

export const STATUS_DISPLAY_TEXT_MAP: Record<ScenarioRunStatus, string> = {
  [ScenarioRunStatus.SUCCESS]: "SUCCESS",
  [ScenarioRunStatus.ERROR]: "ERROR",
  [ScenarioRunStatus.CANCELLED]: "CANCELLED",
  [ScenarioRunStatus.IN_PROGRESS]: "IN PROGRESS",
  [ScenarioRunStatus.PENDING]: "PENDING",
  [ScenarioRunStatus.FAILED]: "FAILED",
  [ScenarioRunStatus.STALLED]: "STALLED",
  [ScenarioRunStatus.QUEUED]: "QUEUED",
  [ScenarioRunStatus.RUNNING]: "RUNNING",
  [ScenarioRunStatus.PENDING_EVALUATION]: "EVALUATING",
};

/** The status word's colour while the run has no verdict yet. */
export const STATUS_COLOR_MAP: Record<ScenarioRunStatus, ConsoleColor> = {
  [ScenarioRunStatus.SUCCESS]: CONSOLE_COLORS.successColor,
  [ScenarioRunStatus.FAILED]: CONSOLE_COLORS.failureColor,
  [ScenarioRunStatus.ERROR]: CONSOLE_COLORS.failureColor,
  [ScenarioRunStatus.CANCELLED]: CONSOLE_COLORS.failureColor,
  [ScenarioRunStatus.IN_PROGRESS]: CONSOLE_COLORS.warningColor,
  [ScenarioRunStatus.PENDING]: CONSOLE_COLORS.warningColor,
  [ScenarioRunStatus.STALLED]: CONSOLE_COLORS.warningColor,
  [ScenarioRunStatus.QUEUED]: CONSOLE_COLORS.infoColor,
  [ScenarioRunStatus.RUNNING]: CONSOLE_COLORS.warningColor,
  [ScenarioRunStatus.PENDING_EVALUATION]: CONSOLE_COLORS.warningColor,
};

/** The verdict word's colour once the judge has ruled. */
export const VERDICT_COLOR_MAP: Record<Verdict, ConsoleColor> = {
  [Verdict.SUCCESS]: CONSOLE_COLORS.successColor,
  [Verdict.FAILURE]: CONSOLE_COLORS.failureColor,
  [Verdict.INCONCLUSIVE]: CONSOLE_COLORS.warningColor,
};

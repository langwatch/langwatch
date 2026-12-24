/**
 * Pure folds behind the online evaluation proof functions (ADR-202 platform functions): evaluation
 * alert fires bucketed by trace age at send time, and evaluator version coverage per type.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import { DAY_MS } from "./staff-access-function.rules.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

export type FireLagFigures = {
  fires: number;
  under5Minutes: number;
  from5To60Minutes: number;
  over1Hour: number;
  from1To24Hours: number;
  over24Hours: number;
  traceNotFound: number;
};

export type FireLagFire = Readonly<{
  projectId: string;
  triggerId: string;
  traceId: string;
  firedAt: number;
}>;

export const emptyFireLagFigures = (): FireLagFigures => ({
  fires: 0,
  under5Minutes: 0,
  from5To60Minutes: 0,
  over1Hour: 0,
  from1To24Hours: 0,
  over24Hours: 0,
  traceNotFound: 0,
});

/** One fire counted into `figures` by its trace's age at send time; no start reads as not found. */
export function addFireLag({
  figures,
  firedAt,
  startedAt,
}: {
  figures: FireLagFigures;
  firedAt: number;
  startedAt: number | undefined;
}): void {
  figures.fires += 1;
  if (startedAt === undefined) {
    figures.traceNotFound += 1;
    return;
  }
  const age = firedAt - startedAt;
  if (age < 5 * MINUTE_MS) figures.under5Minutes += 1;
  else if (age < HOUR_MS) figures.from5To60Minutes += 1;
  else {
    figures.over1Hour += 1;
    if (age < DAY_MS) figures.from1To24Hours += 1;
    else figures.over24Hours += 1;
  }
}

export type FireLagFold = {
  totals: FireLagFigures;
  days: (FireLagFigures & { day: number })[];
  projects: (FireLagFigures & { projectId: string; triggers: number })[];
};

/** Every fire bucketed overall, per UTC day of its send and per project. */
export function foldFireLag({
  fires,
  startOf,
}: {
  fires: readonly FireLagFire[];
  /** The trace's start (epoch ms) by project and trace id; undefined when not found. */
  startOf: (fire: FireLagFire) => number | undefined;
}): FireLagFold {
  const totals = emptyFireLagFigures();
  const days = new Map<number, FireLagFigures & { day: number }>();
  const projects = new Map<
    string,
    FireLagFigures & { projectId: string; triggerIds: Set<string> }
  >();
  for (const fire of fires) {
    const startedAt = startOf(fire);
    const dayStart = Math.floor(fire.firedAt / DAY_MS) * DAY_MS;
    const day = days.get(dayStart) ?? { day: dayStart, ...emptyFireLagFigures() };
    const project = projects.get(fire.projectId) ?? {
      projectId: fire.projectId,
      triggerIds: new Set<string>(),
      ...emptyFireLagFigures(),
    };
    project.triggerIds.add(fire.triggerId);
    for (const figures of [totals, day, project]) {
      addFireLag({ figures, firedAt: fire.firedAt, startedAt });
    }
    days.set(dayStart, day);
    projects.set(fire.projectId, project);
  }
  return {
    totals,
    days: [...days.values()].toSorted((a, b) => a.day - b.day),
    projects: [...projects.values()].map(({ triggerIds, ...project }) => ({
      ...project,
      triggers: triggerIds.size,
    })),
  };
}

export type VersionCoverageRow = {
  evaluatorType: string;
  runs: number;
  versionedRuns: number;
  unversionedRuns: number;
  evaluators: number;
  versionedEvaluators: number;
  mixedEvaluators: number;
};

/** Stored types merged under their plain word, so every type that may not leave sums as "other". */
export function foldVersionCoverage({
  types,
  plainTypeOf,
}: {
  types: readonly VersionCoverageRow[];
  plainTypeOf: (stored: string) => string;
}): VersionCoverageRow[] {
  const merged = new Map<string, VersionCoverageRow>();
  for (const type of types) {
    const evaluatorType = plainTypeOf(type.evaluatorType);
    const row = merged.get(evaluatorType) ?? {
      evaluatorType,
      runs: 0,
      versionedRuns: 0,
      unversionedRuns: 0,
      evaluators: 0,
      versionedEvaluators: 0,
      mixedEvaluators: 0,
    };
    row.runs += type.runs;
    row.versionedRuns += type.versionedRuns;
    row.unversionedRuns += type.unversionedRuns;
    row.evaluators += type.evaluators;
    row.versionedEvaluators += type.versionedEvaluators;
    row.mixedEvaluators += type.mixedEvaluators;
    merged.set(evaluatorType, row);
  }
  return [...merged.values()];
}

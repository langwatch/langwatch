// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** What one person's weekly email says: the rows' input read off the week, and the email's props. */
import type { DigestTemplateId } from "@langwatch/enterprise-digest-contract";
import type { UsageStats } from "@langwatch/entitlement-contract";
import type {
  DigestTracesWeekProps,
  DigestWeekEvaluator,
  DigestWeekFoldedRow,
  DigestWeekProps,
  DigestWeekRow,
} from "@langwatch/mail";

import type { DigestArm } from "./digest-arm.rules.ts";
import {
  type DigestFoldedRow,
  type DigestRow,
  type DigestRowCounts,
  type DigestRowsEvaluator,
  type DigestRowsInput,
  type DigestRowsMode,
  type DigestRowsProject,
  selectDigestRows,
  tracedProjectsBusiestFirst,
} from "./digest-rows.rules.ts";
import {
  BASELINE_WEEKS,
  daysUntilNextMonth,
  nextMonthLabel,
  type OutcomeCounts,
  type ProjectWeek,
  type ProjectWeekState,
  userWeekTotals,
  type UserWeekState,
  weekLabel,
  weeksBefore,
} from "./digest-week.rules.ts";

/** Either version's props (ADR-004), typed by `@langwatch/mail`'s own props types. */
export type DigestTemplateProps =
  | Readonly<{ templateId: "digest-week"; props: DigestWeekProps }>
  | Readonly<{ templateId: "digest-traces-week"; props: DigestTracesWeekProps }>;

/** A visible project's name and the slug its links are built on, read when the email is built. */
export type DigestProjectName = Readonly<{ name: string; slug: string }>;

/** The month's count against a finite plan limit; null when the plan has none to press on. */
export type PlanUsage = Readonly<{ used: number; limit: number }>;

/** One organization's finished week as one reader may see it: their projects' folds and their own. */
export type OrganizationWeek = Readonly<{
  organizationId: string;
  isoWeek: string;
  /** Read for an admin alone, since only an admin is shown the plan row. */
  planUsage: PlanUsage | null;
  /** Each project's fold for the week. */
  projects: readonly ProjectWeek[];
  /** Each project's folds for the weeks before it, as far back as the baseline reads. */
  history: readonly ProjectWeekState[];
  /** Each visible project's traces the week before; a project absent from it failed that read. */
  previousTraces: ReadonlyMap<string, number>;
  /** The reader's own coding-agent fold; no other member's is ever read into their week. */
  codingAgents: UserWeekState | null;
}>;

/** What every link into the app carries, beside the campaign, version and arm, for PostHog. */
const DIGEST_LINK_TAGS = { utm_source: "langwatch", utm_medium: "email" } as const;

/** The weekly send's campaign, or a staff test's, whose clicks count for neither version. */
export type DigestCampaign = "weekly-digest" | "weekly-digest-test";

/**
 * Where a link's tags come from (ADR-004): the send's campaign, the email's version, and the
 * person's arm, which clicks are compared by: an A person with no traced project gets the feed.
 */
type DigestLinkSource = Readonly<{
  campaign: DigestCampaign;
  templateId: DigestTemplateId;
  arm: DigestArm;
}>;

/**
 * A link into the app tagged with its send's campaign, the email's version and the person's arm
 * (ADR-004), its query and #fragment kept. Opt-out and preferences links never come through here.
 */
export function withDigestTags({
  url,
  campaign,
  templateId,
  arm,
}: DigestLinkSource & { url: string }): string {
  const hashAt = url.indexOf("#");
  const address = hashAt === -1 ? url : url.slice(0, hashAt);
  const fragment = hashAt === -1 ? "" : url.slice(hashAt);
  const tags = new URLSearchParams({
    ...DIGEST_LINK_TAGS,
    utm_campaign: campaign,
    utm_content: templateId,
    utm_term: arm,
  });
  return `${address}${address.includes("?") ? "&" : "?"}${tags.toString()}${fragment}`;
}

/** A path on the deployment's origin, tagged as `withDigestTags` tags it. */
type AppLink = (path?: string) => string;

const appLinks =
  ({ baseUrl, ...source }: DigestLinkSource & { baseUrl: string }): AppLink =>
  (path = "") =>
    withDigestTags({ url: `${baseUrl}${path}`, ...source });

/** Multiplied before dividing, so 900 of 1,000 reads exactly 90. */
const percentOf = ({ part, whole }: { part: number; whole: number }): number =>
  whole > 0 ? (part * 100) / whole : 0;

/**
 * A person's week in one organization: the `DigestSend` row's id, so only the first claim of it
 * lands, the send aggregate's id, and the send an unsubscribe records it came from. The
 * organization is part of it, so a person in three organizations has three distinct sends.
 */
export function digestSendKey({
  userId,
  organizationId,
  isoWeek,
}: {
  userId: string;
  organizationId: string;
  isoWeek: string;
}): string {
  return `${userId}:${organizationId}:${isoWeek}`;
}

/** The idempotency key a member's week is sent under: a retry is not a second email. */
export function digestMessageId(week: Parameters<typeof digestSendKey>[0]): string {
  return `digest:${digestSendKey(week)}`;
}

/** An uncapped plan reports its limit as MAX_SAFE_INTEGER (entitlement's contract). */
export function derivePlanUsage(
  usage: Pick<UsageStats, "currentMonthMessagesCount" | "maxMonthlyUsageLimit">,
): PlanUsage | undefined {
  const limit = usage.maxMonthlyUsageLimit;
  if (usage.currentMonthMessagesCount === null || limit <= 0 || limit >= Number.MAX_SAFE_INTEGER) {
    return undefined;
  }
  return { used: usage.currentMonthMessagesCount, limit };
}

const NO_COUNTS: DigestRowCounts = { total: 0, failed: 0 };
const NO_OUTCOMES: OutcomeCounts = { runs: 0, passed: 0, failed: 0 };

const addCounts = (left: DigestRowCounts, right: DigestRowCounts): DigestRowCounts => ({
  total: left.total + right.total,
  failed: left.failed + right.failed,
});

/** Scenarios count every run; a run that neither passed nor failed still ran. */
const runsOf = ({ runs, failed }: OutcomeCounts): DigestRowCounts => ({ total: runs, failed });

/** Evals count only checks that passed or failed; a skipped one checked nothing. */
const checksOf = ({ passed, failed }: OutcomeCounts): DigestRowCounts => ({
  total: passed + failed,
  failed,
});

// Own keys only: an evaluator named `constructor` must not read the prototype's.
const outcomesOf = (record: Readonly<Record<string, OutcomeCounts>>, key: string) =>
  (Object.hasOwn(record, key) ? record[key] : undefined) ?? NO_OUTCOMES;

/** The project's folds for the four weeks before the sent one; a week with none is absent. */
function baselineFoldsOf({
  week,
  projectId,
}: {
  week: OrganizationWeek;
  projectId: string;
}): ProjectWeekState[] {
  const before = new Set(weeksBefore({ isoWeek: week.isoWeek, count: BASELINE_WEEKS }));
  return week.history.filter((fold) => fold.projectId === projectId && before.has(fold.isoWeek));
}

/** Each evaluator that ran this week or in the baseline: its checks, the baseline's summed. */
function evaluatorsOf({
  project,
  baseline,
}: {
  project: ProjectWeek;
  baseline: readonly ProjectWeekState[];
}): DigestRowsEvaluator[] {
  const types = new Set([
    ...Object.keys(project.evaluators),
    ...baseline.flatMap((fold) => Object.keys(fold.evaluators)),
  ]);
  return [...types].map((evaluatorType) => ({
    evaluatorType,
    week: checksOf(outcomesOf(project.evaluators, evaluatorType)),
    baseline: baseline
      .map((fold) => checksOf(outcomesOf(fold.evaluators, evaluatorType)))
      .reduce(addCounts, NO_COUNTS),
  }));
}

const evaluationRunsOf = (folds: readonly ProjectWeekState[]): number =>
  folds
    .flatMap((fold) => Object.values(fold.evaluators))
    .reduce((total, counts) => total + counts.runs, 0);

/** What the row rules read for one member of the organization. */
export function digestRowsInput({
  week,
  admin,
  mode,
}: {
  week: OrganizationWeek;
  admin: boolean;
  mode: DigestRowsMode;
}): DigestRowsInput {
  return {
    mode,
    admin,
    plan: week.planUsage,
    codingAgentSessions: week.codingAgents ? userWeekTotals(week.codingAgents).sessions : 0,
    projects: week.projects.map((project): DigestRowsProject => {
      const baseline = baselineFoldsOf({ week, projectId: project.projectId });
      return {
        projectId: project.projectId,
        traces: project.traces,
        previousTraces: week.previousTraces.get(project.projectId) ?? null,
        scenarios: runsOf(project.scenarios),
        scenarioBaseline: baseline
          .map((fold) => runsOf(fold.scenarios))
          .reduce(addCounts, NO_COUNTS),
        evaluators: evaluatorsOf({ project, baseline }),
        evaluationRuns: evaluationRunsOf([project, ...baseline]),
      };
    }),
  };
}

const CUSTOM: DigestWeekEvaluator = { kind: "custom" };

/**
 * A catalogue evaluator named from its type (`ragas/faithfulness` reads "faithfulness"); a
 * custom or workflow one is custom, since its type carries an id rather than a name.
 */
export function evaluatorOf(evaluatorType: string): DigestWeekEvaluator {
  const [family = "", ...rest] = evaluatorType.split("/");
  if (rest.length === 0 || ["custom", "evaluators", "workflow"].includes(family)) return CUSTOM;
  const name = rest.join(" ").replaceAll(/[_-]+/g, " ").trim();
  return name ? { kind: "catalogue", name } : CUSTOM;
}

type RowContext = Readonly<{
  week: OrganizationWeek;
  projects: ReadonlyMap<string, DigestProjectName>;
  link: AppLink;
  now: number;
}>;

/** A row's props, or none when what it shows cannot be read, such as a plan with no usage. */
function foldableMailRows({
  row,
  context,
}: {
  row: DigestFoldedRow;
  context: RowContext;
}): DigestWeekFoldedRow[] {
  const { week, projects, link, now } = context;
  if (row.kind === "plan") {
    const usage = week.planUsage;
    if (!usage) return [];
    return [
      {
        kind: "plan",
        used: usage.used,
        limit: usage.limit,
        daysLeft: daysUntilNextMonth(now),
        resetsOn: nextMonthLabel(now),
        url: link("/settings/usage"),
        upgradeUrl: link("/settings/subscription"),
      },
    ];
  }
  if (row.kind === "coding") {
    return week.codingAgents ? codingRows({ user: week.codingAgents, link }) : [];
  }
  const project = projects.get(row.projectId);
  if (!project) return [];
  if (row.kind === "traces") {
    const fold = week.projects.find(({ projectId }) => projectId === row.projectId);
    return fold ? [tracesRow({ week, fold, project, link })] : [];
  }
  return [projectRow({ row, project, link })];
}

function projectRow({
  row,
  project,
  link,
}: {
  row: Extract<DigestFoldedRow, { kind: "scenarios" | "evals" | "quiet" | "setup" }>;
  project: DigestProjectName;
  link: AppLink;
}): DigestWeekFoldedRow {
  const projectUrl = (path: string) => link(`/${project.slug}${path}`);
  switch (row.kind) {
    case "scenarios":
      return {
        kind: "scenarios",
        direction: row.direction,
        projectName: project.name,
        runs: row.week.total,
        failed: row.week.failed,
        baselineFailurePercent: percentOf({ part: row.baseline.failed, whole: row.baseline.total }),
        url: projectUrl("/simulations/scenarios"),
      };
    case "evals":
      return {
        kind: "evals",
        direction: row.direction,
        projectName: project.name,
        evaluator: evaluatorOf(row.evaluatorType),
        checks: row.week.total,
        failed: row.week.failed,
        baselinePassPercent: percentOf({
          part: row.baseline.total - row.baseline.failed,
          whole: row.baseline.total,
        }),
        url: projectUrl("/online-evaluations"),
      };
    case "quiet":
      return {
        kind: "quiet",
        projectName: project.name,
        previousTraces: row.previousTraces,
        url: projectUrl("/traces"),
      };
    case "setup":
      return { kind: "setup", projectName: project.name, url: projectUrl("/online-evaluations") };
  }
}

/** The reader's own coding agents: counts only, never what they cost. */
function codingRows({ user, link }: { user: UserWeekState; link: AppLink }): DigestWeekFoldedRow[] {
  const totals = userWeekTotals(user);
  if (totals.sessions === 0) return [];
  const [topRepository] = Object.entries(user.repositories).toSorted(
    ([, left], [, right]) => right - left,
  );
  return [
    {
      kind: "coding",
      sessions: totals.sessions,
      tokens: totals.tokens,
      ...(totals.commits > 0 ? { commits: totals.commits } : {}),
      ...(totals.pullRequests > 0 ? { pullRequests: totals.pullRequests } : {}),
      ...(topRepository && topRepository[1] > 0
        ? { topRepository: { name: topRepository[0] } }
        : {}),
      sessionsAtLeast: totals.sessionsAtLeast,
      totalsAtLeast: totals.totalsAtLeast,
      url: link(),
    },
  ];
}

function tracesRow({
  week,
  fold,
  project,
  link,
}: {
  week: OrganizationWeek;
  fold: ProjectWeek;
  project: DigestProjectName;
  link: AppLink;
}): DigestWeekFoldedRow {
  const previous = week.previousTraces.get(fold.projectId);
  const [topModel] = Object.entries(fold.models).toSorted(([, left], [, right]) => right - left);
  return {
    kind: "traces",
    projectName: project.name,
    traces: fold.traces,
    ...(previous === undefined ? {} : { previousTraces: previous }),
    errors: fold.errors,
    costUsd: fold.costUsd,
    p95Milliseconds: Math.round(fold.p95Ms),
    ...(topModel ? { topModel: { name: topModel[0], traces: topModel[1] } } : {}),
    url: link(`/${project.slug}/traces`),
  };
}

function mailRows({ row, context }: { row: DigestRow; context: RowContext }): DigestWeekRow[] {
  if (row.kind !== "new") return foldableMailRows({ row, context });
  const project = context.projects.get(row.projectId);
  if (!project) return [];
  return [
    {
      kind: "new",
      projectName: project.name,
      url: context.link(`/${project.slug}/simulations/scenarios`),
    },
  ];
}

/**
 * The person's email for one organization (`@langwatch/mail` digest-week.tsx), its links built
 * on the deployment's origin; none when no row but New has something to say, so nothing is sent.
 * A project with no name is left out before the rows are picked, so the cap never counts a row
 * that cannot be shown.
 */
export function buildDigestWeekProps({
  week: readWeek,
  admin,
  mode,
  organizationName,
  projects,
  baseUrl,
  campaign,
  arm,
  preferencesUrl,
  now,
}: {
  week: OrganizationWeek;
  admin: boolean;
  mode: DigestRowsMode;
  organizationName: string | null;
  projects: ReadonlyMap<string, DigestProjectName>;
  baseUrl: string;
  campaign: DigestCampaign;
  /** The reader's arm, tagged on every link whichever version they get. */
  arm: DigestArm;
  /** The email-preferences page the footer link opens. */
  preferencesUrl: string;
  now: number;
}): DigestWeekProps | undefined {
  const week: OrganizationWeek = {
    ...readWeek,
    projects: readWeek.projects.filter(({ projectId }) => projects.has(projectId)),
  };
  const selection = selectDigestRows(digestRowsInput({ week, admin, mode }));
  const link = appLinks({ baseUrl, campaign, arm, templateId: "digest-week" });
  const context: RowContext = { week, projects, link, now };
  const rows = selection.shown.flatMap((row) => mailRows({ row, context }));
  if (!rows.some((row) => row.kind !== "new")) return undefined;
  const withTraces = week.projects.filter(({ traces }) => traces > 0);
  return {
    weekLabel: weekLabel(week.isoWeek),
    preferencesUrl,
    organizationName,
    rows,
    folded: selection.folded.flatMap((row) => foldableMailRows({ row, context })),
    steadyEvals: selection.steadyEvals.map(({ evaluatorType, week: counts }) => ({
      evaluator: evaluatorOf(evaluatorType),
      passRatePercent: percentOf({ part: counts.total - counts.failed, whole: counts.total }),
    })),
    ...(withTraces.length > 1
      ? {
          organizationTraces: {
            traces: withTraces.reduce((total, { traces }) => total + traces, 0),
          },
        }
      : {}),
    everythingUrl: link(),
  };
}

/** How many top models and evaluators the simple stats email lists. */
const SIMPLE_STATS_TOP = 3;

/** Each evaluator's share of passed checks this week, custom ones together, most checked first. */
function passRatesOf(fold: ProjectWeek): DigestTracesWeekProps["evaluations"] {
  const byName = new Map<string, { evaluator: DigestWeekEvaluator; checks: DigestRowCounts }>();
  for (const [evaluatorType, outcomes] of Object.entries(fold.evaluators)) {
    const evaluator = evaluatorOf(evaluatorType);
    const key = evaluator.kind === "custom" ? "custom" : `catalogue:${evaluator.name}`;
    const checks = addCounts(byName.get(key)?.checks ?? NO_COUNTS, checksOf(outcomes));
    byName.set(key, { evaluator, checks });
  }
  return [...byName.values()]
    .filter(({ checks }) => checks.total > 0)
    .toSorted((left, right) => right.checks.total - left.checks.total)
    .slice(0, SIMPLE_STATS_TOP)
    .map(({ evaluator, checks }) => ({
      evaluator,
      passRatePercent: percentOf({ part: checks.total - checks.failed, whole: checks.total }),
    }));
}

/**
 * Version A's props (`@langwatch/mail` digest-traces-week.tsx, ADR-004): the reader's busiest
 * visible project's week, the project the feed's traces row is about, its links built on the
 * deployment's origin; none when no named project had a trace this week.
 */
export function buildDigestTracesWeekProps({
  week,
  organizationName,
  projects,
  baseUrl,
  campaign,
  arm,
  preferencesUrl,
}: {
  week: OrganizationWeek;
  organizationName: string | null;
  projects: ReadonlyMap<string, DigestProjectName>;
  baseUrl: string;
  campaign: DigestCampaign;
  arm: DigestArm;
  /** The email-preferences page the footer link opens. */
  preferencesUrl: string;
}): DigestTracesWeekProps | undefined {
  const [busiest] = tracedProjectsBusiestFirst(
    week.projects
      .filter(({ projectId }) => projects.has(projectId))
      .map((fold) => ({ fold, traces: fold.traces, scenarios: runsOf(fold.scenarios) })),
  );
  const project = busiest ? projects.get(busiest.fold.projectId) : undefined;
  if (!busiest || !project) return undefined;
  const { fold } = busiest;
  const previous = week.previousTraces.get(fold.projectId);
  const link = appLinks({ baseUrl, campaign, arm, templateId: "digest-traces-week" });
  return {
    weekLabel: weekLabel(week.isoWeek),
    preferencesUrl,
    organizationName,
    projectName: project.name,
    traces: fold.traces,
    ...(previous === undefined ? {} : { previousTraces: previous }),
    errors: fold.errors,
    costUsd: fold.costUsd,
    tokens: Math.round(fold.tokens),
    p50Milliseconds: Math.round(fold.p50Ms),
    p95Milliseconds: Math.round(fold.p95Ms),
    topModels: Object.entries(fold.models)
      .toSorted(([, left], [, right]) => right - left)
      .slice(0, SIMPLE_STATS_TOP)
      .map(([name, traces]) => ({ name, traces })),
    evaluations: passRatesOf(fold),
    tracesUrl: link(`/${project.slug}/traces`),
  };
}

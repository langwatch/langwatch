// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * What a member's weekly email says: the rows' input read off the week's folds, and the props
 * `@langwatch/mail`'s digest-week and digest-traces-week templates are rendered with, parsed by
 * their own schemas, every link into the app tagged with the version (ADR-004).
 * @see enterprise/modules/digest/specs/digest.feature
 */
import { mailTemplates } from "@langwatch/mail";
import { describe, expect, it } from "vitest";

import {
  buildDigestTracesWeekProps,
  buildDigestWeekProps,
  derivePlanUsage,
  type DigestProjectName,
  digestRowsInput,
  evaluatorOf,
  type OrganizationWeek,
  withDigestTags,
} from "../digest-email.rules.ts";
import {
  emptyProjectWeek,
  emptyUserWeek,
  type ProjectWeek,
  type UserWeekState,
} from "../digest-week.rules.ts";

const fold = (overrides: Partial<ProjectWeek>): ProjectWeek => ({
  ...emptyProjectWeek(),
  traces: 0,
  errors: 0,
  tokens: 0,
  costUsd: 0,
  p50Ms: 0,
  p95Ms: 0,
  models: {},
  projectId: "project-1",
  organizationId: "org-1",
  isoWeek: "2026-W46",
  ...overrides,
});

/** The week of the member `propsFor` builds for, five coding-agent sessions by default. */
const userFold = (overrides: Partial<UserWeekState>): UserWeekState => ({
  ...emptyUserWeek(),
  userId: "u",
  organizationId: "org-1",
  isoWeek: "2026-W46",
  sessions: ["s1", "s2", "s3", "s4", "s5"],
  ...overrides,
});

/** One converged metric series, as the fold keeps it. */
const series = (metric: string, value: number) => ({ metric, type: null, value });

const BASE = "https://app.example.test";
const PREFERENCES = `${BASE}/settings/profile#email-preferences`;
/** Inside 2026-W47: the plan's count starts again on Dec 1. */
const NOW = Date.parse("2026-11-16T09:00:00Z");
const NAMES = new Map<string, DigestProjectName>([
  ["project-1", { name: "Support bot", slug: "support-bot" }],
]);
const TAGS = "utm_source=langwatch&utm_medium=email&utm_campaign=weekly-digest";
/** A link into the app as the feed's rules build it, for a feed-arm reader. */
const feedLink = (path = "") => `${BASE}${path}?${TAGS}&utm_content=digest-week&utm_term=feed`;
const statsLink = (path = "") =>
  `${BASE}${path}?${TAGS}&utm_content=digest-traces-week&utm_term=simple-stats`;
/** Two named projects, so the busier of them is the one picked. */
const statsProjects = (): ReadonlyMap<string, DigestProjectName> =>
  new Map<string, DigestProjectName>([
    ...NAMES,
    ["project-2", { name: "Order search", slug: "order-search" }],
  ]);

const template = mailTemplates.find((candidate) => candidate.id === "digest-week");
const statsTemplate = mailTemplates.find((candidate) => candidate.id === "digest-traces-week");

function propsFor({
  week: organizationWeek,
  admin = false,
  projects = NAMES,
}: {
  week: OrganizationWeek;
  admin?: boolean;
  projects?: ReadonlyMap<string, DigestProjectName>;
}) {
  const props = buildDigestWeekProps({
    week: organizationWeek,
    admin,
    mode: "auto",
    organizationName: "Acme",
    projects,
    baseUrl: BASE,
    campaign: "weekly-digest",
    arm: "feed",
    preferencesUrl: PREFERENCES,
    now: NOW,
  });
  // The template's own schema refuses a wrong shape.
  if (props) template?.schema.parse(props);
  return props;
}

const codingRowOf = (props: ReturnType<typeof propsFor>) =>
  props?.rows.find((row) => row.kind === "coding");

function week(overrides: Partial<OrganizationWeek> = {}): OrganizationWeek {
  return {
    organizationId: "org-1",
    isoWeek: "2026-W46",
    planUsage: { used: 100, limit: 1_000 },
    projects: [],
    history: [],
    previousTraces: new Map(),
    codingAgents: null,
    ...overrides,
  };
}

describe("derivePlanUsage()", () => {
  describe("when the plan is uncapped", () => {
    it("has no usage to press on", () => {
      const uncapped = {
        currentMonthMessagesCount: 5,
        maxMonthlyUsageLimit: Number.MAX_SAFE_INTEGER,
      };

      expect(derivePlanUsage(uncapped)).toBeUndefined();
    });
  });

  describe("when the count is unknown", () => {
    it("has no usage to press on", () => {
      const unknown = { currentMonthMessagesCount: null, maxMonthlyUsageLimit: 1_000 };

      expect(derivePlanUsage(unknown)).toBeUndefined();
    });
  });
});

describe("buildDigestWeekProps()", () => {
  describe("when the busiest project traced 1,200 times, up from 1,000 last week", () => {
    const busy = week({
      projects: [
        fold({
          traces: 1_200,
          errors: 12,
          costUsd: 3.5,
          p95Ms: 2_400.4,
          models: { "gpt-5": 700, "claude-sonnet": 500 },
        }),
      ],
      previousTraces: new Map([["project-1", 1_000]]),
    });

    it("shows its traces row with the top model and links built on the origin", () => {
      const props = propsFor({ week: busy });

      expect(props?.rows.find((row) => row.kind === "traces")).toEqual({
        kind: "traces",
        projectName: "Support bot",
        traces: 1_200,
        previousTraces: 1_000,
        errors: 12,
        costUsd: 3.5,
        p95Milliseconds: 2_400,
        topModel: { name: "gpt-5", traces: 700 },
        url: feedLink("/support-bot/traces"),
      });
      expect(props).toMatchObject({
        weekLabel: "Nov 9 to 15",
        preferencesUrl: PREFERENCES,
        organizationName: "Acme",
        everythingUrl: feedLink(),
      });
    });

    /** @scenario "A row whose project has no name is left out of the email" */
    it("sends nothing when the only project's name cannot be read", () => {
      expect(propsFor({ week: busy, projects: new Map() })).toBeUndefined();
    });

    /** @scenario "A row whose project has no name is left out of the email" */
    it("leaves unnamed projects out before the cap, so they take no named project's place", () => {
      const unnamedQuiet = ["a", "b", "c", "d", "e"].map((id) => `unnamed-${id}`);
      const crowded = week({
        planUsage: null,
        projects: [...busy.projects, ...unnamedQuiet.map((projectId) => fold({ projectId }))],
        previousTraces: new Map(unnamedQuiet.map((projectId) => [projectId, 500])),
      });

      const props = propsFor({ week: crowded });

      expect(props?.rows.map((row) => row.kind)).toContain("traces");
      expect([...(props?.rows ?? []), ...(props?.folded ?? [])]).not.toContainEqual(
        expect.objectContaining({ kind: "quiet" }),
      );
    });
  });

  describe("when an admin's organization is at 90% of its plan", () => {
    it("shows the plan row with the count, the limit and when it resets", () => {
      const props = propsFor({
        week: week({ planUsage: { used: 900, limit: 1_000 } }),
        admin: true,
      });

      expect(props?.rows).toEqual([
        {
          kind: "plan",
          used: 900,
          limit: 1_000,
          daysLeft: 15,
          resetsOn: "Dec 1",
          url: feedLink("/settings/usage"),
          upgradeUrl: feedLink("/settings/subscription"),
        },
      ]);
    });
  });

  describe("when a member had five coding-agent sessions", () => {
    const codingWeek = (user: UserWeekState) => week({ codingAgents: user });

    /** @scenario "A coding-agent row never shows cost" */
    it("shows every count the agent reported, and no cost", () => {
      const reported = userFold({
        series: {
          input: series("token_usage", 1_000.4),
          output: series("token_usage", 200),
          cost: series("cost_usage", 12.5),
          commits: series("commit", 4),
          pulls: series("pull_request", 2),
        },
        repositories: { "acme/api": 5 },
      });

      expect(codingRowOf(propsFor({ week: codingWeek(reported) }))).toEqual({
        kind: "coding",
        sessions: 5,
        tokens: 1_200,
        commits: 4,
        pullRequests: 2,
        topRepository: { name: "acme/api" },
        sessionsAtLeast: false,
        totalsAtLeast: false,
        url: feedLink(),
      });
    });

    /** @scenario "A coding-agent row never shows cost" */
    it("leaves out each optional count, and the repository, when none was reported", () => {
      const row = codingRowOf(propsFor({ week: codingWeek(userFold({})) }));

      for (const optional of ["commits", "pullRequests", "topRepository"]) {
        expect(row).not.toHaveProperty(optional);
      }
    });

    /** @scenario "A coding-agent week names the repository with the most sessions" */
    it("names the repository with the most sessions as the top one", () => {
      const repositories = { "acme/web": 1, "acme/api": 3, "acme/docs": 2 };

      expect(codingRowOf(propsFor({ week: codingWeek(userFold({ repositories })) }))).toMatchObject(
        { topRepository: { name: "acme/api" } },
      );
    });

    /** @scenario "A person's week past its series cap reads its totals as floors" */
    it("marks the totals as floors when the week dropped series past its cap", () => {
      const capped = userFold({ series: { input: series("token_usage", 2) }, seriesOverflow: 4 });

      expect(codingRowOf(propsFor({ week: codingWeek(capped) }))).toMatchObject({
        tokens: 2,
        totalsAtLeast: true,
      });
    });

    /** @scenario "A person with more sessions than the digest keeps sees the count shown as a floor" */
    it("marks the session count as a floor, apart from the totals, when sessions passed the cap", () => {
      const capped = userFold({ sessionOverflow: 1 });

      expect(codingRowOf(propsFor({ week: codingWeek(capped) }))).toMatchObject({
        sessions: 5,
        sessionsAtLeast: true,
        totalsAtLeast: false,
      });
    });
  });

  describe("when the week has nothing to say", () => {
    /** @scenario "A member whose week has nothing to show is sent nothing" */
    it("builds no props, so nothing is sent", () => {
      expect(propsFor({ week: week() })).toBeUndefined();
    });
  });
});

describe("digestRowsInput()", () => {
  describe("when a project has evals this week and in the four weeks before", () => {
    it("sums the baseline's checks per evaluator and counts every eval run", () => {
      const input = digestRowsInput({
        week: week({
          projects: [
            fold({
              evaluators: { "ragas/faithfulness": { runs: 12, passed: 9, failed: 1 } },
            }),
          ],
          history: [
            fold({
              isoWeek: "2026-W45",
              evaluators: { "ragas/faithfulness": { runs: 5, passed: 4, failed: 1 } },
            }),
            fold({
              isoWeek: "2026-W41",
              evaluators: { "ragas/faithfulness": { runs: 5, passed: 4, failed: 1 } },
            }),
          ],
        }),
        admin: false,
        mode: "auto",
      });

      expect(input.projects[0]).toMatchObject({
        evaluators: [
          {
            evaluatorType: "ragas/faithfulness",
            week: { total: 10, failed: 1 },
            baseline: { total: 5, failed: 1 },
          },
        ],
        evaluationRuns: 17,
        previousTraces: null,
      });
    });
  });
});

describe("evaluatorOf()", () => {
  it("names a catalogue evaluator from its type, and calls a custom or workflow one custom", () => {
    expect(evaluatorOf("ragas/faithfulness")).toEqual({ kind: "catalogue", name: "faithfulness" });
    expect(evaluatorOf("langevals/pii_detection")).toEqual({
      kind: "catalogue",
      name: "pii detection",
    });
    for (const custom of ["custom", "custom/evaluator_abc123", "workflow/wf_1"]) {
      expect(evaluatorOf(custom)).toEqual({ kind: "custom" });
    }
  });
});

describe("withDigestTags()", () => {
  const tags = `${TAGS}&utm_content=digest-week&utm_term=feed`;
  const tag = (url: string) =>
    withDigestTags({ url, campaign: "weekly-digest", templateId: "digest-week", arm: "feed" });

  /** @scenario "Links into LangWatch carry the email's version, and opt-out links do not" */
  it("adds the version's tags after any query the link had, and before its #fragment", () => {
    expect(tag(`${BASE}/support-bot/traces`)).toBe(`${BASE}/support-bot/traces?${tags}`);
    expect(tag(`${BASE}/traces?view=table`)).toBe(`${BASE}/traces?view=table&${tags}`);
    expect(tag(`${BASE}/settings#usage`)).toBe(`${BASE}/settings?${tags}#usage`);
    expect(tag(`${BASE}/traces?view=table#top`)).toBe(`${BASE}/traces?view=table&${tags}#top`);
  });

  /** @scenario "A staff test send's links carry the test campaign" */
  it("tags a staff test's link with the test campaign, keeping the version", () => {
    const tagged = withDigestTags({
      url: `${BASE}/support-bot/traces`,
      campaign: "weekly-digest-test",
      templateId: "digest-week",
      arm: "feed",
    });

    expect(tagged).toBe(
      `${BASE}/support-bot/traces?utm_source=langwatch&utm_medium=email` +
        "&utm_campaign=weekly-digest-test&utm_content=digest-week&utm_term=feed",
    );
  });

  /** @scenario "Links into LangWatch carry the email's version and the person's arm" */
  it("tags the person's arm as utm_term, apart from the email it is on", () => {
    const tagged = withDigestTags({
      url: `${BASE}/support-bot/traces`,
      campaign: "weekly-digest",
      templateId: "digest-week",
      arm: "simple-stats",
    });

    expect(new URL(tagged).searchParams.get("utm_term")).toBe("simple-stats");
    expect(new URL(tagged).searchParams.get("utm_content")).toBe("digest-week");
  });
});

describe("buildDigestTracesWeekProps()", () => {
  const statsFor = (organizationWeek: OrganizationWeek) => {
    const props = buildDigestTracesWeekProps({
      week: organizationWeek,
      organizationName: "Acme",
      projects: statsProjects(),
      baseUrl: BASE,
      campaign: "weekly-digest",
      arm: "simple-stats",
      preferencesUrl: PREFERENCES,
    });
    // The template's own schema refuses a wrong shape.
    if (props) statsTemplate?.schema.parse(props);
    return props;
  };

  describe("when two projects traced and the busier one ran four evals with checks", () => {
    const busy = week({
      projects: [
        fold({ projectId: "project-2", traces: 300 }),
        fold({
          traces: 1_200,
          errors: 12,
          tokens: 50_000.4,
          costUsd: 3.5,
          p50Ms: 400.6,
          p95Ms: 2_400.4,
          models: { "gpt-5": 700, "claude-sonnet": 500, "gpt-5-mini": 20, o4: 5 },
          // Unequal checks, so the order is the sort's; the fourth group falls past the top three.
          evaluators: {
            "ragas/faithfulness": { runs: 10, passed: 9, failed: 1 },
            "custom/evaluator_abc": { runs: 12, passed: 10, failed: 2 },
            "workflow/wf_1": { runs: 8, passed: 2, failed: 6 },
            "ragas/answer_relevancy": { runs: 8, passed: 6, failed: 2 },
            "langevals/toxicity": { runs: 5, passed: 5, failed: 0 },
            "langevals/tone": { runs: 3, passed: 0, failed: 0 },
          },
        }),
      ],
      previousTraces: new Map([["project-1", 1_000]]),
    });

    /** @scenario "A simple-stats person with a traced project is sent the simple stats email" */
    it("shows the busier project's week, the project the feed's traces row is about", () => {
      const feedTraces = propsFor({ week: busy, projects: statsProjects() })?.rows.find(
        (row) => row.kind === "traces",
      );

      expect(statsFor(busy)).toEqual({
        weekLabel: "Nov 9 to 15",
        preferencesUrl: PREFERENCES,
        organizationName: "Acme",
        projectName: "Support bot",
        traces: 1_200,
        previousTraces: 1_000,
        errors: 12,
        costUsd: 3.5,
        tokens: 50_000,
        p50Milliseconds: 401,
        p95Milliseconds: 2_400,
        topModels: [
          { name: "gpt-5", traces: 700 },
          { name: "claude-sonnet", traces: 500 },
          { name: "gpt-5-mini", traces: 20 },
        ],
        evaluations: [
          { evaluator: { kind: "custom" }, passRatePercent: 60 },
          { evaluator: { kind: "catalogue", name: "faithfulness" }, passRatePercent: 90 },
          { evaluator: { kind: "catalogue", name: "answer relevancy" }, passRatePercent: 75 },
        ],
        tracesUrl: statsLink("/support-bot/traces"),
      });
      expect(feedTraces).toMatchObject({ projectName: "Support bot" });
    });

    /** @scenario "A simple-stats person with a traced project is sent the simple stats email" */
    it("picks the busier project whichever order the week lists them in", () => {
      const busierFirst = { ...busy, projects: busy.projects.toReversed() };

      expect(busierFirst.projects[0]?.projectId).toBe("project-1");
      expect(statsFor(busierFirst)?.projectName).toBe("Support bot");
    });

    /** @scenario "Links into LangWatch carry the email's version, and opt-out links do not" */
    it("tags every app link in both emails with its version, and never the preferences", () => {
      const linksOf = (value: unknown): string[] => {
        if (typeof value === "string") return value.startsWith("http") ? [value] : [];
        if (typeof value !== "object" || value === null) return [];
        return Object.entries(value).flatMap(([key, inner]) =>
          key === "preferencesUrl" ? [] : linksOf(inner),
        );
      };
      const admin = { ...busy, planUsage: { used: 950, limit: 1_000 } };
      const feed = buildDigestWeekProps({
        week: admin,
        admin: true,
        mode: "every-row",
        organizationName: "Acme",
        projects: statsProjects(),
        baseUrl: BASE,
        campaign: "weekly-digest",
        arm: "feed",
        preferencesUrl: PREFERENCES,
        now: NOW,
      });
      const stats = statsFor(admin);

      expect(linksOf(feed).length).toBeGreaterThan(3);
      expect(linksOf(stats)).toEqual([statsLink("/support-bot/traces")]);
      for (const link of linksOf(feed)) {
        expect(link).toContain(`${TAGS}&utm_content=digest-week&utm_term=feed`);
      }
      for (const link of linksOf(stats)) {
        expect(link).toContain(`${TAGS}&utm_content=digest-traces-week&utm_term=simple-stats`);
      }
      expect(feed?.preferencesUrl).toBe(PREFERENCES);
      expect(stats?.preferencesUrl).toBe(PREFERENCES);
    });
  });

  describe("when the busiest project's evaluators only gave scores or labels", () => {
    /** @scenario "The simple stats email says when no evaluator recorded a pass or fail" */
    it("lists no pass rate, as none had a check to pass or fail", () => {
      const scoreOnly = week({
        projects: [
          fold({
            traces: 400,
            evaluators: {
              "ragas/faithfulness": { runs: 12, passed: 0, failed: 0 },
              "custom/evaluator_abc": { runs: 5, passed: 0, failed: 0 },
            },
          }),
        ],
      });

      expect(statsFor(scoreOnly)?.evaluations).toEqual([]);
    });
  });

  describe("when no project traced this week", () => {
    /** @scenario "A simple-stats person with no traced project is sent the feed" */
    it("builds no simple stats email", () => {
      const quiet = week({
        projects: [fold({})],
        previousTraces: new Map([["project-1", 500]]),
      });

      expect(statsFor(quiet)).toBeUndefined();
      expect(propsFor({ week: quiet })).toBeDefined();
    });
  });

  describe("when the only traced project has no name", () => {
    it("builds no simple stats email", () => {
      const unnamed = week({ projects: [fold({ projectId: "unnamed", traces: 40 })] });

      expect(statsFor(unnamed)).toBeUndefined();
    });
  });
});

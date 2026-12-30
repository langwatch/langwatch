/**
 * The report one install would send right now: the optional category switches
 * off whole, hostname on its own, and domains arrive as counts.
 * Spec: specs/self-hosting/connected-services/usage-report.feature
 */
import { HandledError } from "@langwatch/handled-error";
import { USAGE_FIELDS } from "@langwatch/ops-contract";
import { Temporal } from "@langwatch/time";
import { beforeEach, describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }));
vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => log,
}));

import {
  type UsageReportCollectInput,
  UsageReportCollectionService,
  type UsageReportPeers,
} from "../usage-report-collection.service.ts";
import { UsageReportWorld } from "./support/usage-report-peers.ts";

const NOW = Temporal.Instant.from("2026-09-21T12:00:00.000Z");
const INSTANCE_ID = "3f1c2b40-9a7e-4f2a-8f4c-6b1f0c2d9e77";
const at = (iso: string) => Temporal.Instant.from(iso);
const day = (iso: string) => Date.parse(iso);
const LICENSE: UsageReportCollectInput["license"] = {
  licenseKeySource: "embedded",
  licenseKeyFingerprint: "0123456789abcdef",
  licenseId: "lic-1",
  licenseVerified: true,
};

/** The refusal the ClickHouse client gives when the server does not answer. */
class ClickHouseUnavailable extends HandledError {
  constructor() {
    super("clickhouse_unavailable", "Database temporarily unavailable", { httpStatus: 503 });
  }
}

let state: UsageReportWorld;

function collector(peers = state.peers(), opsHealth?: { read: () => Promise<never> }) {
  return UsageReportCollectionService.create({
    peers,
    ...(opsHealth ? { opsHealth } : {}),
    deployment: () => ({
      version: "3.17.0",
      installMethod: "helm",
      chartVersion: undefined,
      environment: "production",
      hostname: "langwatch.acme.test",
    }),
  });
}

const input = (overrides: Partial<UsageReportCollectInput> = {}): UsageReportCollectInput => ({
  organizationIds: ["org-1"],
  instanceId: INSTANCE_ID,
  firstSeenAt: undefined,
  connected: false,
  license: LICENSE,
  now: NOW,
  ...overrides,
});

async function report(overrides: Partial<UsageReportCollectInput> = {}, peers = state.peers()) {
  return (await collector(peers).collect(input(overrides))).payload;
}

/** One row per figure in each project; each gateway row lands on its project's own day. */
function seedTwoOrganizations(): void {
  state.projectsByOrganization.set("org-1", ["project-1"]);
  state.projectsByOrganization.set("org-2", ["project-2"]);
  for (const projectId of ["project-1", "project-2"]) {
    for (const figure of ["traces", "scenario_runs", "spans", "instant_eval_runs"] as const) {
      state.rows.push({ projectId, figure, at: day("2026-09-20T00:00:00Z") });
    }
    state.rows.push({
      projectId,
      figure: "coding_agent_sessions",
      at: day("2026-04-01T00:00:00Z"),
    });
  }
  state.rows.push({
    projectId: "project-2",
    figure: "gateway",
    at: day("2026-02-01T00:00:00Z"),
    costUsd: 1.25,
  });
  state.rows.push({
    projectId: "project-1",
    figure: "gateway",
    at: day("2026-09-20T00:00:00Z"),
    costUsd: 1.25,
  });
}

beforeEach(() => {
  state = UsageReportWorld.create();
  state.projectsByOrganization.set("org-1", ["project-1"]);
});

describe("given an install with the report switched fully on", () => {
  describe("when the report is taken", () => {
    /** @scenario "Every field the report carries declares a category and a reason" */
    it("carries only fields the dictionary declares", async () => {
      const declared = new Set(USAGE_FIELDS.map((field) => field.key));

      const payload = await report({ firstSeenAt: at("2026-01-01T00:00:00Z") });

      expect(Object.keys(payload).filter((key) => !declared.has(key))).toEqual([]);
      expect(payload.first_seen_at).toBe("2026-01-01T00:00:00.000Z");
    });

    /** @scenario "The report names the install and not its organizations" */
    it("names the install by its minted identity and nothing else", async () => {
      const payload = await report();

      expect(payload.instance_id).toBe(INSTANCE_ID);
      expect(JSON.stringify(payload)).not.toContain("org-1");
    });

    /** @scenario "Company identity travels as aggregated domains, never an address" */
    it("carries the domains the database counted, and no address", async () => {
      state.emailDomains = { "acme.test": 2, "other.test": 1 };

      const payload = await report();

      expect(payload.user_email_domains).toEqual({ "acme.test": 2, "other.test": 1 });
      expect(JSON.stringify(payload)).not.toContain("@");
    });

    it("reports whether its license names a hosted service", async () => {
      expect((await report({ connected: true })).connected).toBe(true);
    });

    it("counts what ClickHouse holds for every organization it carries", async () => {
      seedTwoOrganizations();

      const payload = await report({ organizationIds: ["org-1", "org-2"] });

      expect(payload).toMatchObject({
        totalTraces: 2,
        totalScenarioEvents: 2,
        spans: 2,
        spans_7d: 2,
        spans_28d: 2,
        gateway_requests: 2,
        gateway_requests_28d: 1,
        gateway_spend_usd: 2.5,
        gateway_spend_usd_7d: 1.25,
        instant_eval_runs: 2,
        coding_agent_sessions: 2,
        coding_agent_sessions_28d: 0,
      });
    });

    /** @scenario "The ClickHouse figures are asked one owner and one window at a time" */
    it("never has two ClickHouse questions in flight at once", async () => {
      seedTwoOrganizations();
      const peers = state.peers();
      let inFlight = 0;
      let widest = 0;
      let asked = 0;
      const owners = [
        peers.traces,
        peers.scenarios,
        peers.instantEvals,
        peers.codingAgents,
        peers.gateway,
        peers.evaluations,
      ];
      for (const owner of owners) {
        const original = owner.countUsage.bind(owner);
        // @ts-expect-error the double wraps each owner's read to watch concurrency
        owner.countUsage = async (input: never) => {
          inFlight += 1;
          asked += 1;
          widest = Math.max(widest, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 1));
          try {
            return await original(input);
          } finally {
            inFlight -= 1;
          }
        };
      }

      await UsageReportCollectionService.create({
        peers,
        deployment: () => ({
          version: "3.17.0",
          installMethod: "helm",
          chartVersion: undefined,
          environment: "production",
          hostname: "langwatch.acme.test",
        }),
      }).collect({
        organizationIds: ["org-1", "org-2"],
        instanceId: INSTANCE_ID,
        firstSeenAt: undefined,
        connected: false,
        license: LICENSE,
        now: NOW,
      });

      // Three windows each; the online evaluations are asked over seven days alone.
      expect(asked).toBe((owners.length - 1) * 3 + 1);
      expect(widest).toBe(1);
    });

    it("dates each ClickHouse rung from the earliest organization, and null where none reached it", async () => {
      seedTwoOrganizations();

      const payload = await report({ organizationIds: ["org-1", "org-2"] });

      expect(payload.first_gateway_request_at).toBe("2026-02-01T00:00:00.000Z");
      expect(payload.first_coding_agent_session_at).toBe("2026-04-01T00:00:00.000Z");
      expect(payload.first_instant_eval_run_at).toBe("2026-09-20T00:00:00.000Z");
      expect(payload.first_langy_turn_at).toBeNull();
    });
  });
});

describe("given the owners of the deployment facts", () => {
  describe("when the report is taken", () => {
    it("names the sign-in, the storage and the mail as each owner answers them", async () => {
      state.authProvider = "auth0";
      state.mailProvider = "smtp";
      state.storageDestination = { kind: "s3", bucket: "langwatch-objects" };

      const payload = await report();

      expect(payload.auth_method).toBe("auth0");
      expect(payload.storage_backend).toBe("s3");
      expect(payload.email_configured).toBe(true);
    });

    it("leaves the sign-in out where this process composes no sign-in mode", async () => {
      state.authProvider = undefined;

      const payload = await report();

      expect(payload).not.toHaveProperty("auth_method");
      expect(payload.storage_backend).toBe("local");
      expect(payload.email_configured).toBe(false);
    });
  });
});

describe("given a customer who switched the optional category off", () => {
  describe("when the report is taken", () => {
    /** @scenario "Switching the optional category off removes it from the report" */
    it("still says which release runs and how big the install is", async () => {
      state.emailDomains = { "acme.test": 1 };

      const payload = await report({
        switches: { optional: false, hostname: false },
      });

      expect(payload.version).toBe("3.17.0");
      expect(payload.projects).toBe(1);
      expect(payload.user_email_domains).toBeUndefined();
      expect(payload.hostname).toBeUndefined();
      expect(payload.totalTraces).toBeUndefined();
      expect(payload.first_project_at).toBeUndefined();
    });
  });
});

describe("given a customer who switched hostname off and nothing else", () => {
  describe("when the report is taken", () => {
    /** @scenario "Hostname has a switch of its own" */
    it("keeps the rest of the optional category", async () => {
      state.emailDomains = { "acme.test": 1 };

      const payload = await report({
        switches: { optional: true, hostname: false },
      });

      expect(payload.hostname).toBeUndefined();
      expect(payload.user_email_domains).toEqual({ "acme.test": 1 });
    });
  });
});

describe("given a figure that is counted over time", () => {
  describe("when the report is taken", () => {
    /** @scenario "Counts are reported lifetime and over two windows" */
    it("carries it three times: lifetime, seven days and twenty-eight", async () => {
      const payload = await report();

      for (const key of [
        "annotations",
        "annotations_7d",
        "annotations_28d",
        "datasets",
        "datasets_7d",
        "datasets_28d",
        "totalTraces",
        "traces_7d",
        "traces_28d",
        "langy_users",
        "langy_active_users_7d",
        "langy_active_users_28d",
        "pull_requests",
        "pull_requests_7d",
        "pull_requests_28d",
      ]) {
        expect(payload, `${key} is missing`).toHaveProperty(key);
      }
    });
  });
});

describe("given an install with an organization and no project yet", () => {
  describe("when the report is taken", () => {
    it("still reports, without the figures a project would scope", async () => {
      state.projectsByOrganization.set("org-1", []);
      state.emailDomains = { "acme.test": 1 };

      const payload = await report();

      expect(payload.projects).toBe(0);
      expect(payload.user_email_domains).toEqual({ "acme.test": 1 });
      expect(payload.annotations).toBeUndefined();
      expect(payload.first_project_at).toBeUndefined();
    });
  });
});

describe("given an install carrying no organization", () => {
  describe("when the report is taken", () => {
    it("refuses, because there is nothing to report", async () => {
      await expect(report({ organizationIds: [] })).rejects.toThrow(
        "an install with no organization has nothing to report",
      );
    });
  });
});

describe("given an install with two organizations", () => {
  describe("when one organization's figures are taken", () => {
    it("counts that organization's projects and members only, and nothing install-wide", async () => {
      seedTwoOrganizations();
      state.emailDomains = { "acme.test": 2, "other.test": 1 };
      state.membersByOrganization.set("org-1", ["ada", "grace"]);
      state.membersByOrganization.set("org-2", ["kay"]);
      state.emailsByUser.set("ada", "ada@acme.test");
      state.emailsByUser.set("grace", "grace@acme.test");
      state.emailsByUser.set("kay", "kay@other.test");
      state.signedInUserIds.add("ada");
      state.signedInUserIds.add("kay");

      const payload = await collector().collectForOrganization({
        organizationId: "org-1",
        now: NOW,
      });

      expect(payload).toMatchObject({
        organizations: 1,
        projects: 1,
        totalTraces: 1,
        gateway_requests: 1,
        gateway_spend_usd: 1.25,
        active_users_28d: 1,
        user_email_domains: { "acme.test": 2 },
      });
      for (const key of ["instance_id", "version", "hostname", "auth_method", "storage_backend"]) {
        expect(payload).not.toHaveProperty(key);
      }
    });
  });
});

describe("given a process that composes ops health", () => {
  const OPS_HEALTH = {
    snapshot_at: "2026-09-21T11:59:00.000Z",
    failed_jobs_total: 4,
    queues: { "event-sourcing": { pending_jobs: 7, dead_letters: 2 } },
    pipelines: {},
    migrations: {},
  };
  const withOpsHealth = async (switches: UsageReportCollectInput["switches"]) => {
    const { payload } = await UsageReportCollectionService.create({
      peers: state.peers(),
      deployment: () => ({
        version: "3.17.0",
        installMethod: "helm",
        chartVersion: undefined,
        environment: "production",
        hostname: "langwatch.acme.test",
      }),
      opsHealth: { read: async () => OPS_HEALTH },
    }).collect({
      organizationIds: ["org-1"],
      instanceId: INSTANCE_ID,
      firstSeenAt: undefined,
      connected: false,
      license: LICENSE,
      now: NOW,
      switches,
    });
    return payload;
  };

  describe("when the report is taken with the optional category on", () => {
    /** @scenario "The report carries the install's ops health as counts" */
    it("carries it under ops_health", async () => {
      const payload = await withOpsHealth({
        optional: true,
        hostname: true,
      });

      expect(payload.ops_health).toEqual(OPS_HEALTH);
    });
  });

  describe("when the customer switched the optional category off", () => {
    /** @scenario "Ops health is part of the optional category" */
    it("leaves ops health out with the rest of the category", async () => {
      const payload = await withOpsHealth({
        optional: false,
        hostname: true,
      });

      expect(payload.ops_health).toBeUndefined();
      expect(payload.version).toBe("3.17.0");
    });
  });
});

describe("given an install whose ClickHouse owners each ask per project", () => {
  describe("when the report is taken", () => {
    it("asks the ClickHouse owners one at a time, one window at a time", async () => {
      seedTwoOrganizations();
      const peers = state.peers();
      let inFlight = 0;
      let mostInFlight = 0;
      const owners = ["traces", "scenarios", "instantEvals", "codingAgents", "gateway"] as const;
      for (const owner of owners) {
        const countUsage = peers[owner].countUsage.bind(peers[owner]);
        Object.assign(peers[owner], {
          countUsage: async (input: Parameters<typeof countUsage>[0]) => {
            inFlight += 1;
            mostInFlight = Math.max(mostInFlight, inFlight);
            await Promise.resolve();
            inFlight -= 1;
            return countUsage(input);
          },
        });
      }
      const service = UsageReportCollectionService.create({
        peers,
        deployment: () => ({
          version: "3.17.0",
          installMethod: "helm",
          chartVersion: undefined,
          environment: "production",
          hostname: "langwatch.acme.test",
        }),
      });

      const { payload } = await service.collect({
        organizationIds: ["org-1", "org-2"],
        instanceId: INSTANCE_ID,
        firstSeenAt: undefined,
        connected: false,
        license: LICENSE,
        now: NOW,
      });

      expect(mostInFlight).toBe(1);
      expect(payload).toMatchObject({ totalTraces: 2, gateway_requests: 2 });
    });
  });
});

describe("given an install whose online evaluations ran this week, one failing and one skipped", () => {
  beforeEach(() => {
    for (const row of [
      { at: "2026-09-20T00:00:00Z", engine: "llm_judge", ended: "failed" },
      { at: "2026-09-20T00:00:00Z", engine: "llm_judge", ended: "skipped" },
      { at: "2026-09-19T00:00:00Z", engine: "llm_judge" },
      { at: "2026-09-19T00:00:00Z", engine: "code" },
      { at: "2026-09-01T00:00:00Z", engine: "llm_judge", ended: "failed" },
    ] as const) {
      state.rows.push({
        ...row,
        projectId: "project-1",
        figure: "online_evaluations",
        at: Date.parse(row.at),
      });
    }
  });

  describe("when the report is taken", () => {
    /** @scenario "The report counts online evaluation runs and failures over seven days" */
    it("carries the week's runs, failures and skips, in all and per engine", async () => {
      expect(await report()).toMatchObject({
        online_evaluation_runs_7d: 3,
        online_evaluation_errors_7d: 1,
        online_evaluations_skipped_7d: 1,
        online_evaluations_by_engine_7d: {
          llm_judge: { runs: 2, errors: 1, skipped: 1 },
          code: { runs: 1, errors: 0, skipped: 0 },
        },
      });
    });
  });

  describe("when their count fails", () => {
    /** @scenario "A failed online evaluation count leaves only its own figures out" */
    it("still takes the report, without the counts, and logs the error's name alone", async () => {
      state.rows.push({
        projectId: "project-1",
        figure: "traces",
        at: day("2026-09-20T00:00:00Z"),
      });
      const timedOut = new Error("Timeout exceeded: SELECT 'customer text'");
      timedOut.name = "ClickHouseError";
      log.warn.mockClear();

      const payload = await report(
        {},
        { ...state.peers(), evaluations: { countUsage: () => Promise.reject(timedOut) } },
      );

      expect(payload).toMatchObject({ instance_id: INSTANCE_ID, totalTraces: 1, traces_7d: 1 });
      expect(Object.keys(payload).filter((key) => key.startsWith("online_evaluation"))).toEqual([]);
      expect(log.warn.mock.calls).toEqual([
        [{ count: "evaluations_7d", errorName: "ClickHouseError" }, expect.any(String)],
      ]);
    });
  });

  describe("when the customer switched the optional category off", () => {
    /** @scenario "The online evaluation counts are part of the optional category" */
    it("carries none of them", async () => {
      const payload = await report({ switches: { optional: false, hostname: true } });

      expect(Object.keys(payload).filter((key) => key.startsWith("online_evaluation"))).toEqual([]);
    });
  });
});

describe("given Instant Evals judged results in two organizations, one keeping its results", () => {
  describe("when the report is taken", () => {
    /** @scenario "Instant Evals judged results are counted only where results are kept" */
    it("counts the keeping organization's judged results, lifetime and windowed", async () => {
      state.projectsByOrganization.set("org-2", ["project-2"]);
      state.judgedResultsReleasedProjectIds.add("project-1");
      for (const [projectId, iso] of [
        ["project-1", "2026-09-20T00:00:00Z"],
        ["project-1", "2026-09-01T00:00:00Z"],
        ["project-1", "2026-07-01T00:00:00Z"],
        ["project-2", "2026-09-20T00:00:00Z"],
      ] as const) {
        state.rows.push({ projectId, figure: "instant_eval_judged_results", at: day(iso) });
      }

      const payload = await report({ organizationIds: ["org-1", "org-2"] });

      expect(payload).toMatchObject({
        instant_eval_judged_results: 3,
        instant_eval_judged_results_7d: 1,
        instant_eval_judged_results_28d: 2,
      });
    });
  });
});

describe("given an install where no organization keeps its Instant Evals results", () => {
  describe("when the report is taken", () => {
    /** @scenario "Instant Evals judged results are counted only where results are kept" */
    it("leaves the judged result figures out", async () => {
      state.rows.push({
        projectId: "project-1",
        figure: "instant_eval_judged_results",
        at: day("2026-09-20T00:00:00Z"),
      });

      const payload = await report();

      for (const key of [
        "instant_eval_judged_results",
        "instant_eval_judged_results_7d",
        "instant_eval_judged_results_28d",
      ]) {
        expect(payload).not.toHaveProperty(key);
      }
      expect(payload.instant_eval_judgments).toBe(0);
    });
  });
});

describe("given an install where one owner cannot answer its count", () => {
  const failing = () => Promise.reject(new TypeError("customer text"));
  const without = <K extends keyof UsageReportPeers>(owner: K): UsageReportPeers => {
    const peers = state.peers();
    const failed = { ...peers[owner], countUsage: failing, countUsageForMembers: failing };
    return { ...peers, [owner]: failed };
  };
  /** The figures each owner counts, and no other owner's. */
  const OWN_FIGURES = [
    ["organizations", ["teams", "users", "sso_provider", "first_member_at"]],
    ["projects", ["first_project_at", "active_projects_28d"]],
    ["users", ["user_email_domains"]],
    ["auth", ["active_users_28d"]],
    [
      "datasets",
      [
        "datasets",
        "datasets_7d",
        "datasets_28d",
        "datasetRecords",
        "dataset_records_7d",
        "dataset_records_28d",
        "batchEvaluations",
        "batch_evaluations_7d",
        "batch_evaluations_28d",
        "first_dataset_at",
        "first_evaluation_at",
      ],
    ],
    [
      "annotations",
      [
        "annotations",
        "annotations_7d",
        "annotations_28d",
        "annotationQueues",
        "annotationQueueItems",
        "annotationScores",
        "first_annotation_at",
      ],
    ],
    ["monitors", ["monitors", "monitors_7d", "monitors_28d", "first_monitor_at"]],
    ["experiments", ["experiments", "experiments_7d", "experiments_28d", "first_experiment_at"]],
    ["prompts", ["prompts", "prompts_7d", "prompts_28d", "first_prompt_at"]],
    ["workflows", ["workflows", "workflows_7d", "workflows_28d", "first_workflow_at"]],
    ["automations", ["triggers", "triggers_7d", "triggers_28d", "first_trigger_at"]],
    ["github", ["pull_requests", "pull_requests_7d", "pull_requests_28d"]],
    [
      "langy",
      [
        "langy_turns",
        "langy_turns_7d",
        "langy_turns_28d",
        "langy_users",
        "langy_active_users_7d",
        "langy_active_users_28d",
        "first_langy_turn_at",
      ],
    ],
    ["dashboards", ["customGraphs"]],
    ["modelProviders", ["model_providers", "first_model_provider_at"]],
    ["traces", ["totalTraces", "traces_7d", "traces_28d", "spans", "spans_7d", "spans_28d"]],
    ["scenarios", ["totalScenarioEvents", "scenario_runs_7d", "scenario_runs_28d"]],
    [
      "instantEvals",
      [
        "instant_eval_runs",
        "instant_eval_runs_7d",
        "instant_eval_runs_28d",
        "instant_eval_judgments",
        "instant_eval_judgments_7d",
        "instant_eval_judgments_28d",
        "first_instant_eval_run_at",
      ],
    ],
    [
      "codingAgents",
      [
        "coding_agent_sessions",
        "coding_agent_sessions_7d",
        "coding_agent_sessions_28d",
        "first_coding_agent_session_at",
      ],
    ],
    [
      "gateway",
      [
        "gateway_requests",
        "gateway_requests_7d",
        "gateway_requests_28d",
        "gateway_spend_usd",
        "gateway_spend_usd_7d",
        "gateway_spend_usd_28d",
        "first_gateway_request_at",
      ],
    ],
    [
      "evaluations",
      [
        "online_evaluation_runs_7d",
        "online_evaluation_errors_7d",
        "online_evaluations_skipped_7d",
        "online_evaluations_by_engine_7d",
      ],
    ],
  ] as const;

  describe("when the report is taken", () => {
    /** @scenario "A failed count leaves only its own figures out of the report" */
    it.each(OWN_FIGURES)(
      "goes without what %s counts, and carries every other figure",
      async (owner, own) => {
        const whole = await report();
        log.warn.mockClear();

        const payload = await report({}, without(owner));

        const missing = Object.keys(whole).filter((key) => !(key in payload));
        expect(missing.toSorted()).toEqual([...own].toSorted());
        expect(payload).toEqual(
          Object.fromEntries(
            Object.entries(whole).filter(([key]) => !new Set<string>(own).has(key)),
          ),
        );
        expect(log.warn).toHaveBeenCalled();
        for (const [fields] of log.warn.mock.calls) {
          expect(fields).toEqual({ count: expect.any(String), errorName: "TypeError" });
        }
      },
    );

    it("goes without the sign-in method when it cannot be read", async () => {
      const peers = state.peers();
      const auth = { ...peers.auth, resolveAuthProvider: failing };

      const { payload, missingCounts } = await collector({ ...peers, auth }).collect(input());

      expect(payload).not.toHaveProperty("auth_method");
      expect(payload).toMatchObject({ projects: 1, active_users_28d: 0, totalTraces: 0 });
      expect(missingCounts).toEqual(["auth_method"]);
    });

    it("goes without the ops health when it cannot be read", async () => {
      const failed = await collector(state.peers(), { read: failing }).collect(input());

      expect(failed.payload).toEqual(await report());
      expect(failed.missingCounts).toEqual(["ops_health"]);
    });

    /** @scenario "The report names each count it went without, once" */
    it("names the counts it went without once each, whatever stretch was lost", async () => {
      const peers = { ...without("gateway"), datasets: { countUsage: failing } };

      const { missingCounts } = await collector(peers).collect(input());

      expect(missingCounts).toEqual(["datasets", "gateway"]);
      expect((await collector().collect(input())).missingCounts).toEqual([]);
    });

    it("goes without the mail and the storage their owners cannot name", async () => {
      const payload = await report(
        {},
        {
          ...state.peers(),
          mail: { getMailDelivery: failing },
          storage: { getStorageDestination: failing },
        },
      );

      expect(payload).not.toHaveProperty("email_configured");
      expect(payload).not.toHaveProperty("storage_backend");
      expect(payload).toMatchObject({ totalTraces: 0, auth_method: "email" });
    });
  });

  describe("when one organization's figures are taken", () => {
    it.each(OWN_FIGURES)(
      "goes without what %s counts, and carries every other figure",
      async (owner, own) => {
        const read = (peers?: UsageReportPeers) =>
          collector(peers).collectForOrganization({ organizationId: "org-1", now: NOW });
        const whole = await read();

        const payload = await read(without(owner));

        const lost = new Set<string>(own);
        expect(
          Object.keys(whole)
            .filter((key) => lost.has(key))
            .toSorted(),
        ).toEqual([...own].toSorted());
        expect(payload).toEqual(
          Object.fromEntries(Object.entries(whole).filter(([key]) => !lost.has(key))),
        );
      },
    );

    /** @scenario "A failed member list leaves only the member figures out of an organization's report" */
    it("goes without the member figures alone when its members cannot be listed", async () => {
      const whole = await collector().collectForOrganization({ organizationId: "org-1", now: NOW });
      const peers = state.peers();
      const organizations = { ...peers.organizations, getAllMembers: failing };
      log.warn.mockClear();

      const payload = await collector({ ...peers, organizations }).collectForOrganization({
        organizationId: "org-1",
        now: NOW,
      });

      const { active_users_28d: activeUsers, user_email_domains: domains, ...others } = whole;
      expect([activeUsers, domains]).toEqual([0, {}]);
      expect(payload).toEqual(others);
      expect(log.warn.mock.calls).toEqual([
        [{ count: "members", errorName: "TypeError" }, expect.any(String)],
      ]);
    });
  });
});

describe("given an install whose lifetime gateway count takes too long", () => {
  describe("when the report is taken", () => {
    /** @scenario "A failed lifetime count keeps the windows that were counted" */
    it("carries both windows and leaves the lifetime figure and its first day out", async () => {
      state.rows.push({
        projectId: "project-1",
        figure: "gateway",
        at: day("2026-09-20T00:00:00Z"),
      });
      const peers = state.peers();
      const { countUsage } = peers.gateway;

      const payload = await report(
        {},
        {
          ...peers,
          gateway: {
            countUsage: (input) =>
              input.since === undefined ? Promise.reject(new Error("timeout")) : countUsage(input),
          },
        },
      );

      expect(payload).toMatchObject({ gateway_requests_7d: 1, gateway_requests_28d: 1 });
      expect(payload).not.toHaveProperty("gateway_requests");
      expect(payload).not.toHaveProperty("first_gateway_request_at");
    });
  });
});

describe("given a ClickHouse that does not answer", () => {
  const unavailable = new ClickHouseUnavailable();
  const overTimeLimit = Object.assign(
    new Error("Timeout exceeded: elapsed 25000 ms, maximum: 25000 ms."),
    { name: "ClickHouseError", code: "159", type: "TIMEOUT_EXCEEDED" },
  );
  const lifetimeOnly = (read: { since?: number }) => read.since === undefined;
  const askedWhen = async ({
    owner: failing,
    failure,
    fails = () => true,
  }: {
    owner: string;
    failure: Error;
    fails?: (read: { since?: number }) => boolean;
  }) => {
    const peers = state.peers();
    const asked: string[] = [];
    const watched = <T extends { countUsage: (read: never) => Promise<unknown> }>(
      owner: string,
      peer: T,
    ): T => ({
      ...peer,
      countUsage: (read: never) => {
        asked.push(owner);
        return owner === failing && fails(read) ? Promise.reject(failure) : peer.countUsage(read);
      },
    });
    const collected = await collector({
      ...peers,
      traces: watched("traces", peers.traces),
      scenarios: watched("scenarios", peers.scenarios),
      instantEvals: watched("instantEvals", peers.instantEvals),
      codingAgents: watched("codingAgents", peers.codingAgents),
      gateway: watched("gateway", peers.gateway),
      evaluations: watched("evaluations", peers.evaluations),
    }).collect(input());
    return { ...collected, asked };
  };

  describe("when the report is taken", () => {
    /** @scenario "A ClickHouse that does not answer is not asked again for the same report" */
    it("asks it nothing more, and names every count it still owed", async () => {
      const { payload, missingCounts, asked } = await askedWhen({
        owner: "scenarios",
        failure: unavailable,
      });

      expect(asked).toEqual(["traces", "traces", "traces", "scenarios"]);
      expect(missingCounts).toEqual([
        "coding_agents",
        "evaluations",
        "gateway",
        "instant_evals",
        "scenarios",
      ]);
      expect(payload).toMatchObject({ totalTraces: 0, datasets: 0 });
      expect(payload).not.toHaveProperty("gateway_requests");
    });

    /** @scenario "A count over its time limit does not stop the ClickHouse counts after it" */
    it("still asks the others when one count ran over its time limit", async () => {
      const { payload, missingCounts, asked } = await askedWhen({
        owner: "scenarios",
        failure: overTimeLimit,
      });

      expect(asked).toHaveLength(5 * 3 + 1);
      expect(missingCounts).toEqual(["scenarios"]);
      expect(payload).toMatchObject({ gateway_requests: 0, online_evaluation_runs_7d: 0 });
    });

    /** @scenario "A slow lifetime trace count leaves the rest of the report whole" */
    it("still asks its windows and every other owner when the lifetime trace count is slow", async () => {
      const { payload, missingCounts, asked } = await askedWhen({
        owner: "traces",
        failure: overTimeLimit,
        fails: lifetimeOnly,
      });

      expect(asked).toHaveLength(6 * 3 - 2);
      expect(missingCounts).toEqual(["traces"]);
      expect(payload).not.toHaveProperty("totalTraces");
      expect(payload).toMatchObject({
        traces_7d: 0,
        traces_28d: 0,
        totalScenarioEvents: 0,
        gateway_requests: 0,
      });
    });
  });
});

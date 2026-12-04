import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock createLangWatchApiClient so we can return controlled responses for every
// endpoint the status command queries. Status hits ~10 resources plus the
// attention sections (trace search POST, experiments GET) in parallel; we want
// a deterministic mix of success/failure per test.
const mockGET = vi.fn();
const mockPOST = vi.fn();
vi.mock("@/internal/api/client", () => ({
  createLangWatchApiClient: () => ({ GET: mockGET, POST: mockPOST }),
}));

vi.mock("../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({
    apiKey: "test-key",
    source: "env",
    endpoint: "https://app.langwatch.ai",
  })),
}));

import { statusCommand } from "../status";

// status renders its command cheat-sheet via buildProgram(), which reads the
// tsup-injected __CLI_VERSION__ build constant — stub it for the in-process
// test run (no bundler define under vitest).
(globalThis as Record<string, unknown>).__CLI_VERSION__ ??= "0.0.0-test";

class ProcessExitError extends Error {
  constructor(public code: number) {
    super(`process.exit(${code})`);
  }
}

const AGENT_ENV_VARS = [
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CURSOR_AGENT",
  "GITHUB_COPILOT",
  "AMAZON_Q",
  "LW_AGENT_MODE",
  "LANGWATCH_AGENT_MODE",
];

/** Force the human (table) output path: agent-mode env vars would flip the
 * output to compact JSON and skip the human rendering entirely. */
const clearAgentEnv = (): Record<string, string | undefined> => {
  const saved: Record<string, string | undefined> = {};
  for (const name of AGENT_ENV_VARS) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  return saved;
};

const restoreAgentEnv = (saved: Record<string, string | undefined>): void => {
  for (const name of Object.keys(saved)) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
};

const noExperiments = {
  experiments: [],
  pagination: { page: 1, pageSize: 50, totalHits: 0, hasMore: false },
};

/** A budget row with sane defaults — override just the field under test. */
const budgetFixture = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "bud_1",
  organization_id: "org_1",
  scope_type: "project",
  scope_id: "proj_1",
  name: "prod",
  description: null,
  window: "month",
  on_breach: "block",
  limit_usd: "100",
  spent_usd: "92",
  timezone: null,
  current_period_started_at: new Date().toISOString(),
  resets_at: new Date().toISOString(),
  last_reset_at: null,
  archived_at: null,
  created_at: new Date().toISOString(),
  ...overrides,
});

/** The budgets endpoint returns every scope dimension with live spend plus
 * the spend_available honesty flag; there is no VK/principal blind spot to
 * probe for anymore. */
const mockGatewayFetch = ({
  budgets = [] as unknown[],
  spendAvailable = true,
}: { budgets?: unknown[]; spendAvailable?: boolean } = {}) =>
  vi.fn().mockImplementation(async (input: unknown) => {
    const url = String(input);
    if (url.includes("/api/gateway/v1/budgets")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          // Mirrors the server: a page it could not total serves both spend
          // fields as null rather than a stale figure a caller could read as
          // real money (budget.dto.ts). The flag and the nulls always agree.
          data: spendAvailable
            ? budgets
            : budgets.map((budget) => ({
                ...(budget as Record<string, unknown>),
                spent_usd: null,
                spent_nano_usd: null,
              })),
          spend_available: spendAvailable,
        }),
      };
    }
    return { ok: true, status: 200, json: async () => [{ id: "1" }] };
  }) as unknown as typeof fetch;

/**
 * The budgets endpoint pages by cursor, serving one page per request. The scan
 * has to walk it: the at-risk list is a decision, not a display, so a breached
 * budget sitting behind the first page would turn into a green tick.
 */
const mockPagedGatewayFetch = (pages: unknown[][]) =>
  vi.fn().mockImplementation(async (input: unknown) => {
    const url = String(input);
    if (url.includes("/api/gateway/v1/budgets")) {
      const cursor = new URL(url).searchParams.get("cursor");
      const index = cursor === null ? 0 : Number(cursor);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: pages[index] ?? [],
          spend_available: true,
          next_cursor: index + 1 < pages.length ? String(index + 1) : null,
        }),
      };
    }
    return { ok: true, status: 200, json: async () => [{ id: "1" }] };
  }) as unknown as typeof fetch;

/** Routing mocks where every resource + attention section succeeds clean:
 * zero errored traces, no experiments, no budgets. */
const mockAllSuccess = (): void => {
  mockGET.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/v1/experiments")) {
      return { data: noExperiments, error: undefined, response: { status: 200 } };
    }
    return { data: [{ id: "1" }, { id: "2" }], error: undefined };
  });
  mockPOST.mockResolvedValue({
    data: { traces: [], pagination: { totalHits: 0 } },
    error: undefined,
    response: { status: 200 },
  });
  global.fetch = mockGatewayFetch();
};

describe("statusCommand", () => {
  let consoleLogSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let savedAgentEnv: Record<string, string | undefined>;
  const originalFetch = global.fetch;

  beforeEach(() => {
    // Cleared for the whole suite, not per-describe: these tests are routinely
    // run BY an agent, and an inherited CLAUDECODE would silently flip status
    // to compact JSON and skip every human-output assertion below.
    savedAgentEnv = clearAgentEnv();
    vi.clearAllMocks();
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new ProcessExitError((code as number) ?? 0);
    });
    consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    process.env.LANGWATCH_API_KEY = "test-key";
    process.env.LANGWATCH_ENDPOINT = "http://localhost:9876";
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    restoreAgentEnv(savedAgentEnv);
  });

  describe("when every resource fetch fails with 401", () => {
    beforeEach(() => {
      // openapi-fetch returns { error, response } on !ok, not { data }.
      mockGET.mockResolvedValue({
        data: undefined,
        error: { error: "Unauthorized", message: "Invalid API key" },
        response: { status: 401 } as Response,
      });
      mockPOST.mockResolvedValue({
        data: undefined,
        error: { error: "Unauthorized", message: "Invalid API key" },
        response: { status: 401 } as Response,
      });
      // suites/triggers/monitors/secrets (and the budgets section) use raw fetch.
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        json: async () => ({ error: "Unauthorized", message: "Invalid API key" }),
      }) as unknown as typeof fetch;
    });

    it("prints an auth-specific diagnostic", async () => {
      await expect(statusCommand()).rejects.toThrow(ProcessExitError);

      const combined = [
        ...consoleLogSpy.mock.calls.flat(),
        ...consoleErrorSpy.mock.calls.flat(),
      ].join("\n");

      // The user needs to know that (1) fetches failed, (2) the reason is auth,
      // and (3) what to do next. Without this they see a grid of "fetch failed".
      expect(combined).toContain("Could not fetch any project resources");
      expect(combined).toContain("Invalid API key");
      expect(combined).toContain("langwatch login");
    });

    it("exits with code 1 so scripts can detect the failure", async () => {
      await expect(statusCommand()).rejects.toMatchObject({ code: 1 });
    });

    it("machine output still exits 0 with every failure IN the document", async () => {
      // A machine caller must get a parseable document and a success exit even
      // when everything failed — the failures are data, not a crash.
      await statusCommand({ output: "json" });

      const doc = JSON.parse(consoleLogSpy.mock.calls[0]?.[0] as string);
      expect(doc.resources.evaluators.error).toContain("Invalid API key");
      expect(doc.attention.erroredTraces24h).toBeNull();
      expect(doc.attention.runningExperiments).toBeNull();
      expect(doc.attention.budgetsAtRisk).toBeNull();
      expect(Object.keys(doc.attention.errors)).toEqual(
        expect.arrayContaining(["erroredTraces24h", "runningExperiments", "budgetsAtRisk"]),
      );
    });
  });

  describe("when every resource fetch fails with 403", () => {
    beforeEach(() => {
      mockGET.mockResolvedValue({
        data: undefined,
        error: undefined,
        response: { ok: false, status: 403 } as Response,
      });
      mockPOST.mockResolvedValue({
        data: undefined,
        error: undefined,
        response: { ok: false, status: 403 } as Response,
      });
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        json: async () => ({}),
      }) as unknown as typeof fetch;
    });

    /** @scenario "langwatch status reads refusals as missing access, not an expired login" */
    it("says the key works but lacks access, and never tells the person to log in again", async () => {
      await expect(statusCommand()).rejects.toThrow(ProcessExitError);

      const combined = [
        ...consoleLogSpy.mock.calls.flat(),
        ...consoleErrorSpy.mock.calls.flat(),
      ].join("\n");

      expect(combined).toContain("lacks access to this project's resources");
      expect(combined).not.toContain("langwatch login");
    });
  });

  describe("when resource fetches fail with a mix of 401 and 403", () => {
    beforeEach(() => {
      mockGET.mockResolvedValue({
        data: undefined,
        error: { error: "Unauthorized", message: "Invalid API key" },
        response: { ok: false, status: 401 } as Response,
      });
      mockPOST.mockResolvedValue({
        data: undefined,
        error: undefined,
        response: { ok: false, status: 403 } as Response,
      });
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        json: async () => ({}),
      }) as unknown as typeof fetch;
    });

    it("tells the person to log in again, not that the key merely lacks access", async () => {
      await expect(statusCommand()).rejects.toThrow(ProcessExitError);

      const combined = [
        ...consoleLogSpy.mock.calls.flat(),
        ...consoleErrorSpy.mock.calls.flat(),
      ].join("\n");

      expect(combined).toContain("langwatch login");
      expect(combined).not.toContain("lacks access to this project's resources");
    });
  });

  describe("when every resource fetch fails with a non-auth status", () => {
    beforeEach(() => {
      mockGET.mockResolvedValue({
        data: undefined,
        error: { error: "ServiceUnavailable", message: "Backend down" },
        response: { status: 503 } as Response,
      });
      mockPOST.mockResolvedValue({
        data: undefined,
        error: { error: "ServiceUnavailable", message: "Backend down" },
        response: { status: 503 } as Response,
      });
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
        json: async () => ({ error: "ServiceUnavailable", message: "Backend down" }),
      }) as unknown as typeof fetch;
    });

    it("hints at LANGWATCH_API_KEY and reminds the user which endpoint is in use", async () => {
      await expect(statusCommand()).rejects.toThrow(ProcessExitError);

      const combined = [
        ...consoleLogSpy.mock.calls.flat(),
        ...consoleErrorSpy.mock.calls.flat(),
      ].join("\n");

      // When it's not auth (e.g. 503), we shouldn't falsely claim the key is
      // invalid — show the endpoint so the user can verify it instead.
      expect(combined).not.toContain("langwatch login");
      expect(combined).toContain("http://localhost:9876");
      expect(combined).toContain("LANGWATCH_API_KEY");
    });
  });

  describe("when network fails entirely (ECONNREFUSED)", () => {
    beforeEach(() => {
      const cause = Object.assign(new Error(""), { code: "ECONNREFUSED" });
      const err = Object.assign(new TypeError("fetch failed"), { cause });
      mockGET.mockRejectedValue(err);
      mockPOST.mockRejectedValue(err);
      global.fetch = vi.fn().mockRejectedValue(err) as unknown as typeof fetch;
    });

    it("surfaces ECONNREFUSED in the diagnostic", async () => {
      await expect(statusCommand()).rejects.toThrow(ProcessExitError);

      const combined = [
        ...consoleLogSpy.mock.calls.flat(),
        ...consoleErrorSpy.mock.calls.flat(),
      ].join("\n");

      expect(combined).toContain("ECONNREFUSED");
      expect(combined).toContain("http://localhost:9876");
    });
  });

  describe("when every resource fetch succeeds", () => {
    beforeEach(() => {
      mockAllSuccess();
    });

    it("prints the generated command cheat-sheet (resource groups, no plumbing)", async () => {
      await statusCommand();

      const out = consoleLogSpy.mock.calls.flat().join("\n");

      expect(out).toContain("Available CLI commands:");
      // Generated from the live catalog: groups with one-line descriptions.
      expect(out).toContain("langwatch trace");
      expect(out).toContain("Search and inspect traces");
      expect(out).toContain("langwatch virtual-keys");
      // CLI plumbing stays out of the resource summary.
      expect(out).not.toContain("langwatch login");
      expect(out).not.toContain("langwatch daemon");
      // Points at the full catalog instead of a hand-maintained list.
      expect(out).toContain("langwatch commands");
    });

    it("reports that nothing needs attention when all sections are clean", async () => {
      await statusCommand();

      const out = consoleLogSpy.mock.calls.flat().join("\n");
      expect(out).toContain("Needs Attention:");
      expect(out).toContain("nothing needs your attention");
    });
  });

  describe("when rendering the needs-attention sections", () => {
    it("flags errored traces, a running experiment and an at-risk budget", async () => {
      mockGET.mockImplementation(async (path: string) => {
        if (path.startsWith("/api/v1/experiments/runs")) {
          return {
            data: {
              runs: [
                {
                  experimentId: "exp_1",
                  runId: "run_1",
                  workflowVersion: null,
                  // No finishedAt/stoppedAt → still running.
                  timestamps: {
                    createdAt: 1,
                    updatedAt: 2,
                    finishedAt: null,
                    stoppedAt: null,
                  },
                  progress: 5,
                  total: 10,
                  summary: { evaluations: {} },
                },
              ],
              pagination: { page: 1, pageSize: 1, totalHits: 1, hasMore: false },
            },
            error: undefined,
            response: { status: 200 },
          };
        }
        if (path.startsWith("/api/v1/experiments")) {
          return {
            data: {
              experiments: [
                {
                  id: "exp_1",
                  slug: "eval-x",
                  name: "Eval X",
                  type: "EVALUATIONS_V3",
                  workflowId: null,
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                  runsCount: 3,
                  lastRunAt: new Date().toISOString(),
                },
              ],
              pagination: { page: 1, pageSize: 50, totalHits: 1, hasMore: false },
            },
            error: undefined,
            response: { status: 200 },
          };
        }
        return { data: [{ id: "1" }], error: undefined };
      });
      mockPOST.mockResolvedValue({
        data: { traces: [{ traceId: "t1" }], pagination: { totalHits: 7 } },
        error: undefined,
        response: { status: 200 },
      });
      global.fetch = mockGatewayFetch({ budgets: [budgetFixture()] });

      await statusCommand();

      const out = consoleLogSpy.mock.calls.flat().join("\n");
      expect(out).toContain("Needs Attention:");
      expect(out).toContain("7 traces errored in the last 24h");
      expect(out).toContain("langwatch trace search  (defaults to the last 7d)");
      expect(out).toContain('experiment "Eval X" is still running (5/10)');
      expect(out).toContain("langwatch experiment status eval-x --run-id run_1");
      expect(out).toContain('budget "prod" (month, project) at 92%');
      expect(out).toContain("blocks on breach");
      expect(out).not.toContain("nothing needs your attention");
    });

    it("soft-fails a single section (budgets 403) without breaking status", async () => {
      mockAllSuccess();
      const baseFetch = global.fetch;
      global.fetch = vi.fn().mockImplementation(async (input: unknown) => {
        const url = String(input);
        if (url.includes("/api/gateway/v1/budgets")) {
          // A project key without gatewayBudgets:view gets a 403 — that must
          // degrade the budgets section, not the whole status command.
          return {
            ok: false,
            status: 403,
            statusText: "Forbidden",
            json: async () => ({ error: "Forbidden" }),
            text: async () => JSON.stringify({ error: "Forbidden" }),
          };
        }
        return baseFetch(input as Parameters<typeof fetch>[0]);
      }) as unknown as typeof fetch;

      await statusCommand();

      const out = consoleLogSpy.mock.calls.flat().join("\n");
      // The failure is noted dimly, and the rest of status rendered fine —
      // but with a section down there is no green all-clear.
      expect(out).toContain("(could not check gateway budgets");
      expect(out).not.toContain("nothing needs your attention");
      expect(out).toContain("nothing flagged, but some checks did not run");
      expect(out).toContain("Resource Counts:");
    });

    it("marks the running-experiments scan incomplete when a candidate check fails", async () => {
      mockGET.mockImplementation(async (path: string) => {
        if (path.startsWith("/api/v1/experiments/runs")) {
          throw new Error("runs endpoint down");
        }
        if (path.startsWith("/api/v1/experiments")) {
          return {
            data: {
              experiments: [
                {
                  id: "exp_1",
                  slug: "eval-x",
                  name: "Eval X",
                  type: "EVALUATIONS_V3",
                  workflowId: null,
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                  runsCount: 1,
                  lastRunAt: new Date().toISOString(),
                },
              ],
              pagination: { page: 1, pageSize: 50, totalHits: 1, hasMore: false },
            },
            error: undefined,
            response: { status: 200 },
          };
        }
        return { data: [{ id: "1" }], error: undefined };
      });
      mockPOST.mockResolvedValue({
        data: { traces: [], pagination: { totalHits: 0 } },
        error: undefined,
        response: { status: 200 },
      });
      global.fetch = mockGatewayFetch();

      await statusCommand();

      const out = consoleLogSpy.mock.calls.flat().join("\n");
      // A candidate whose run-list call failed must NOT read as a green
      // all-clear: a running experiment may be hiding behind the failure.
      expect(out).not.toContain("nothing needs your attention");
      expect(out).toContain("nothing flagged, but some checks did not run");
      expect(out).toContain("could not check running experiments");
    });

    it("machine output carries the attention document + per-section errors map", async () => {
      mockAllSuccess();
      mockPOST.mockResolvedValue({
        data: { traces: [], pagination: { totalHits: 3 } },
        error: undefined,
        response: { status: 200 },
      });
      const baseFetch = global.fetch;
      global.fetch = vi.fn().mockImplementation(async (input: unknown) => {
        const url = String(input);
        if (url.includes("/api/gateway/v1/budgets")) {
          return {
            ok: false,
            status: 403,
            statusText: "Forbidden",
            json: async () => ({ error: "Forbidden" }),
            text: async () => JSON.stringify({ error: "Forbidden" }),
          };
        }
        return baseFetch(input as Parameters<typeof fetch>[0]);
      }) as unknown as typeof fetch;

      await statusCommand({ output: "json" });

      const doc = JSON.parse(consoleLogSpy.mock.calls[0]?.[0] as string);
      expect(doc.attention.erroredTraces24h).toBe(3);
      expect(doc.attention.runningExperiments).toEqual([]);
      // A failed section is null, with the reason in the errors map.
      expect(doc.attention.budgetsAtRisk).toBeNull();
      expect(typeof doc.attention.errors.budgetsAtRisk).toBe("string");
      expect(doc.attention.errors.budgetsAtRisk.length).toBeGreaterThan(0);
      expect(doc.attention.errors.erroredTraces24h).toBeUndefined();
      // The resource counts moved under `resources` but kept their shape.
      expect(doc.resources.evaluators).toEqual({ count: 2 });
    });
  });

  // Every one of these covers a way status used to print a green all-clear over
  // a scan it knew was partial — the failure mode the `errors` map exists to
  // prevent. The load-bearing assertion in each is the NEGATIVE one.
  describe("when guarding against false all-clear regressions", () => {
    const experimentFixture = (overrides: Record<string, unknown> = {}) => ({
      id: "exp_1",
      slug: "eval-x",
      name: "Eval X",
      type: "EVALUATIONS_V3",
      workflowId: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      runsCount: 3,
      lastRunAt: new Date().toISOString(),
      ...overrides,
    });

    /** A run with no finishedAt/stoppedAt — i.e. still running. */
    const runningRun = {
      runs: [
        {
          experimentId: "exp_1",
          runId: "run_1",
          workflowVersion: null,
          timestamps: { createdAt: 1, updatedAt: 2, finishedAt: null, stoppedAt: null },
          progress: 5,
          total: 10,
          summary: { evaluations: {} },
        },
      ],
      pagination: { page: 1, pageSize: 1, totalHits: 1, hasMore: false },
    };

    const mockExperiments = ({
      experiments,
      pagination,
      runs = runningRun,
    }: {
      experiments: unknown[];
      pagination: Record<string, unknown>;
      runs?: unknown;
    }): void => {
      mockGET.mockImplementation(async (path: string) => {
        if (path.startsWith("/api/v1/experiments/runs")) {
          return { data: runs, error: undefined, response: { status: 200 } };
        }
        if (path.startsWith("/api/v1/experiments")) {
          return {
            data: { experiments, pagination },
            error: undefined,
            response: { status: 200 },
          };
        }
        return { data: [{ id: "1" }], error: undefined };
      });
      mockPOST.mockResolvedValue({
        data: { traces: [], pagination: { totalHits: 0 } },
        error: undefined,
        response: { status: 200 },
      });
      global.fetch = mockGatewayFetch();
    };

    describe("when the experiment list is truncated by pagination", () => {
      it("records the unread experiments as a gap and withholds the all-clear", async () => {
        // `GET /api/v1/experiments` sorts by updatedAt, not lastRunAt — so a
        // running experiment can sit past the page boundary and never be seen.
        mockExperiments({
          experiments: [experimentFixture()],
          pagination: { page: 1, pageSize: 50, totalHits: 120, hasMore: true },
          runs: {
            runs: [
              {
                experimentId: "exp_1",
                runId: "run_1",
                workflowVersion: null,
                timestamps: {
                  createdAt: 1,
                  updatedAt: 2,
                  finishedAt: 3,
                  stoppedAt: null,
                },
                progress: 10,
                total: 10,
                summary: { evaluations: {} },
              },
            ],
            pagination: { page: 1, pageSize: 1, totalHits: 1, hasMore: false },
          },
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).toContain("of 120 experiments");
        expect(out).toContain("could not check running experiments");
        expect(out).not.toContain("nothing needs your attention");
      });
    });

    describe("when a running experiment last ran outside the 24h window", () => {
      it("surfaces the experiment that has been running for two days", async () => {
        // `running` has no bounded duration — a 48h-old lastRunAt on an
        // unfinished run is the most alarming state, not the least relevant.
        mockExperiments({
          experiments: [
            experimentFixture({
              lastRunAt: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
            }),
          ],
          pagination: { page: 1, pageSize: 50, totalHits: 1, hasMore: false },
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).toContain('experiment "Eval X" is still running (5/10)');
        expect(out).not.toContain("nothing needs your attention");
      });
    });

    describe("when a block budget has a zero limit", () => {
      it("reports the zero-limit budget as fully breached", async () => {
        mockAllSuccess();
        // A limit of 0 admits no spend at all: maximally breached, not 0%.
        global.fetch = mockGatewayFetch({
          budgets: [budgetFixture({ limit_usd: "0", spent_usd: "0", on_breach: "block" })],
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).toContain('budget "prod"');
        expect(out).toContain("at 100%");
        expect(out).toContain("blocks on breach");
        expect(out).not.toContain("nothing needs your attention");
      });
    });

    describe("when a budget's limit cannot be parsed", () => {
      it("records the unreadable budget rather than scoring it zero", async () => {
        mockAllSuccess();
        global.fetch = mockGatewayFetch({
          budgets: [budgetFixture({ name: "garbled", limit_usd: "n/a" })],
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).toContain("could not check gateway budgets");
        expect(out).toContain("garbled");
        expect(out).not.toContain("nothing needs your attention");
      });
    });

    describe("when spend could not be totalled", () => {
      it("treats null spend as unreadable, not as zero spent", async () => {
        mockAllSuccess();
        // The API sends null rather than a stale figure when spend_available
        // is false. `Number(null)` is 0, which is finite, so a null used to
        // score the budget at 0% and drop it out of the at-risk list looking
        // perfectly healthy.
        global.fetch = mockGatewayFetch({
          budgets: [
            budgetFixture({
              name: "untotalled",
              spent_usd: null,
              spent_nano_usd: null,
              on_breach: "block",
            }),
          ],
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).toContain("could not check gateway budgets");
        expect(out).toContain("untotalled");
        expect(out).not.toContain("nothing needs your attention");
      });
    });

    describe("when budgets live on the once-invisible scope dimensions", () => {
      it("scores a virtual-key-scoped budget like any other", async () => {
        mockAllSuccess();
        // Before #6261 the REST list hid virtual_key/principal scopes, so a
        // VK budget at 92% block was structurally invisible here. Now it is
        // a row like any other and must gate the tick.
        global.fetch = mockGatewayFetch({
          budgets: [budgetFixture({ scope_type: "virtual_key", scope_id: "vk_1" })],
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).toContain('budget "prod"');
        expect(out).toContain("at 92%");
        expect(out).not.toContain("nothing needs your attention");
      });

      it("compares group spend against the per-member allowance times members", async () => {
        mockAllSuccess();
        // `group` rows: limit_usd is per member, spent_usd sums the group.
        // $10/member x 2 members with $19 spent is 95%, not 190%.
        global.fetch = mockGatewayFetch({
          budgets: [
            budgetFixture({
              scope_type: "group",
              scope_id: "grp_1",
              limit_usd: "10",
              spent_usd: "19",
              member_count: 2,
            }),
          ],
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).toContain('budget "prod"');
        expect(out).toContain("at 95%");
        expect(out).not.toContain("nothing needs your attention");
      });

      it("reads a per-person template as a headcount, not as its anchor's total", async () => {
        mockAllSuccess();
        // `attributed_user` rows cap each end user separately. The template's
        // own spent_usd totals a bare anchor no debit lands on, so scoring it
        // like any other scope printed a confident 0% while three people were
        // being refused.
        global.fetch = mockGatewayFetch({
          budgets: [
            budgetFixture({
              name: "seat cap",
              scope_type: "attributed_user",
              scope_id: "vk_anchor",
              limit_usd: "1.00",
              spent_usd: "0",
              end_users_seen: 10,
              end_users_over: 3,
            }),
          ],
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).toContain('budget "seat cap"');
        expect(out).toContain("3 of 10 over cap, $1.00/person");
        expect(out).not.toContain("at 0%");
        expect(out).not.toContain("nothing needs your attention");
      });

      it("finds a breached budget the first page of the walk did not carry", async () => {
        mockAllSuccess();
        // Reading page one and stopping would print "nothing needs your
        // attention" while a block budget refuses every request.
        global.fetch = mockPagedGatewayFetch([
          [budgetFixture({ name: "quiet", spent_usd: "1" })],
          [budgetFixture({ name: "quieter", spent_usd: "2" })],
          [budgetFixture({ name: "breached", limit_usd: "100", spent_usd: "150" })],
        ]);

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).toContain('budget "breached"');
        expect(out).toContain("at 150%");
        expect(out).not.toContain("nothing needs your attention");
      });

      it("leaves a per-person template alone while nobody is over their cap", async () => {
        mockAllSuccess();
        // Ten people spending under their own cap is a healthy template. The
        // REST resource carries no per-person utilization, so there is nothing
        // honest to warn about until somebody crosses.
        global.fetch = mockGatewayFetch({
          budgets: [
            budgetFixture({
              name: "seat cap",
              scope_type: "attributed_user",
              limit_usd: "1.00",
              spent_usd: "0",
              end_users_seen: 10,
              end_users_over: 0,
            }),
          ],
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).not.toContain("seat cap");
        expect(out).toContain("nothing needs your attention");
      });

      it("carries the headcount pair into the machine document", async () => {
        mockAllSuccess();
        global.fetch = mockGatewayFetch({
          budgets: [
            budgetFixture({
              name: "seat cap",
              scope_type: "attributed_user",
              limit_usd: "1.00",
              spent_usd: "0",
              end_users_seen: 10,
              end_users_over: 3,
            }),
          ],
        });

        await statusCommand({ output: "json" });

        const doc = JSON.parse(consoleLogSpy.mock.calls[0]?.[0] as string);
        expect(doc.attention.budgetsAtRisk).toHaveLength(1);
        expect(doc.attention.budgetsAtRisk[0]).toMatchObject({
          scope: "attributed_user",
          endUsersSeen: 10,
          endUsersOver: 3,
        });
      });

      it("withholds utilization when the server could not total spend", async () => {
        mockAllSuccess();
        // spend_available: false means spent_usd is NOT real spend — a
        // healthy-looking 0% would be a lie, so the scan reports itself
        // incomplete and withholds the tick.
        global.fetch = mockGatewayFetch({
          budgets: [budgetFixture({ spent_usd: "0" })],
          spendAvailable: false,
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).toContain("could not check gateway budgets");
        expect(out).toContain("spend could not be totalled");
        expect(out).not.toContain("nothing needs your attention");
      });
    });

    describe("when many experiments have run but none is running now", () => {
      it("reaches the all-clear rather than reporting the candidate cap as a gap", async () => {
        // Every experiment that ever ran has a non-null lastRunAt, so "there
        // are more than 5 candidates" describes nearly every real project.
        // Treating that as an incomplete scan makes the ✓ unreachable.
        mockExperiments({
          experiments: Array.from({ length: 8 }, (_unused, index) =>
            experimentFixture({ id: `exp_${index}`, slug: `eval-${index}` }),
          ),
          pagination: { page: 1, pageSize: 50, totalHits: 8, hasMore: false },
          runs: {
            runs: [
              {
                experimentId: "exp_1",
                runId: "run_1",
                workflowVersion: null,
                timestamps: {
                  createdAt: 1,
                  updatedAt: 2,
                  finishedAt: 3,
                  stoppedAt: null,
                },
                progress: 10,
                total: 10,
                summary: { evaluations: {} },
              },
            ],
            pagination: { page: 1, pageSize: 1, totalHits: 1, hasMore: false },
          },
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).not.toContain("could not check running experiments");
        expect(out).toContain("nothing needs your attention");
      });

      it("still records the cap once the sample itself turns up a live run", async () => {
        // A running experiment in the top 5 IS evidence the untested tail may
        // hold more — the cap becomes a real gap again.
        mockExperiments({
          experiments: Array.from({ length: 8 }, (_unused, index) =>
            experimentFixture({ id: `exp_${index}`, slug: `eval-${index}` }),
          ),
          pagination: { page: 1, pageSize: 50, totalHits: 8, hasMore: false },
        });

        await statusCommand();

        const out = consoleLogSpy.mock.calls.flat().join("\n");
        expect(out).toContain("of 8 candidate experiments were checked");
        expect(out).not.toContain("nothing needs your attention");
      });
    });

    describe("when a section fetcher hangs", () => {
      it("times the section out instead of blocking status forever", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        try {
          mockAllSuccess();
          // The trace-search POST runs a ClickHouse COUNT over a 24h partition
          // and can hang indefinitely; allSettled would never settle.
          mockPOST.mockReturnValue(new Promise(() => undefined));

          const pending = statusCommand({ output: "json" });
          // Past the 30s section ceiling — the sections get a far higher one
          // than the cheap list endpoints, a ClickHouse COUNT being routinely
          // slower than the 5s that would have called a healthy backend hung.
          await vi.advanceTimersByTimeAsync(31_000);
          await pending;

          const doc = JSON.parse(consoleLogSpy.mock.calls[0]?.[0] as string);
          expect(doc.attention.erroredTraces24h).toBeNull();
          expect(doc.attention.errors.erroredTraces24h).toContain("timed out");
        } finally {
          vi.useRealTimers();
        }
      });
    });
  });
});

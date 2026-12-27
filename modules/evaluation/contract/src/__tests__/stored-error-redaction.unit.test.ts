/** Spec: modules/evaluation/specs/evaluation-service.feature */
import { describe, expect, it } from "vitest";

import { redactSecretFragments, SECRET_SHAPED_TEXT_RE2 } from "../evaluator-failure.ts";
import {
  redactStoredErrorTexts,
  type StoredErrorKeptCounts,
  type StoredErrorRedactionReport,
  type StoredErrorRows,
} from "../stored-error-redaction.ts";

interface Row {
  key: string;
  traceIds: string[];
  text: string;
  /** The first week when absent. */
  week?: number;
}

const weekOf = (row: Row): number => row.week ?? 1;

/** Each tenant's rows, keyed; a rewrite replaces the row in place. */
function rowsOf(seed: Record<string, Row[]>): StoredErrorRows<Row> & {
  tables: Record<string, Row[]>;
  rewrites: number;
} {
  const tables = structuredClone(seed);
  const store = {
    tables,
    rewrites: 0,
    async findTenantsWithSecretShapedErrors({ afterTenantId }: { afterTenantId: string }) {
      return Object.keys(tables)
        .filter((tenantId) => tenantId > afterTenantId)
        .toSorted();
    },
    async findWeeks({ tenantId, afterWeek }: { tenantId: string; afterWeek: number }) {
      const weeks = tables[tenantId]!.map(weekOf).filter((week) => week > afterWeek);
      return [...new Set(weeks)].toSorted((left, right) => left - right);
    },
    async findRowsWithSecretShapedErrors({
      tenantId,
      week,
      afterKey,
      limit,
    }: {
      tenantId: string;
      week: number;
      afterKey: string;
      limit: number;
    }) {
      const left = tables[tenantId]!.filter((row) => weekOf(row) === week && row.key > afterKey);
      const page = left.slice(0, limit);
      return { rows: page, nextKey: left.length > limit ? page.at(-1)!.key : null };
    },
    async rewriteErrorTexts({
      tenantId,
      row,
    }: {
      tenantId: string;
      row: Row;
      signal: AbortSignal;
    }) {
      store.rewrites += 1;
      tables[tenantId] = tables[tenantId]!.map((stored) =>
        stored.key === row.key && weekOf(stored) === weekOf(row) ? row : stored,
      );
      return "written" as const;
    },
    async eraseRows({ tenantId, rows }: { tenantId: string; rows: Row[] }) {
      const keys = new Set(rows.map((row) => row.key));
      tables[tenantId] = tables[tenantId]!.filter((stored) => !keys.has(stored.key));
    },
  };
  return store;
}

const redact = (row: Row): Row => ({ ...row, text: redactSecretFragments(row.text) });

const LEAKED = `401 Incorrect API key provided: sk-proj-${"abcd1234wxyz"}`;

const seed = {
  tenant_a: [
    { key: "a1", traceIds: ["trace_a1"], text: LEAKED },
    { key: "a2", traceIds: ["trace_a2"], text: "timed out" },
  ],
  tenant_b: [{ key: "b1", traceIds: ["trace_b1"], text: `Bearer ${"x".repeat(20)} rejected` }],
};

function sweep(
  rows: StoredErrorRows<Row>,
  { dryRun = false, resumeFrom = null as unknown } = {},
): Promise<StoredErrorRedactionReport> & {
  saved: StoredErrorRedactionReport[];
  logged: StoredErrorKeptCounts[];
} {
  const saved: StoredErrorRedactionReport[] = [];
  const logged: StoredErrorKeptCounts[] = [];
  const result = redactStoredErrorTexts({
    logKept: (kept) => void logged.push(kept),
    rows,
    redact,
    findErasedTraceIds: async () => [],
    dryRun,
    signal: new AbortController().signal,
    resumeFrom,
    save: async (report) => void saved.push(report),
  });
  return Object.assign(result, { saved, logged });
}

describe("redactStoredErrorTexts", () => {
  /** @scenario "Stored evaluator errors written before the fix are redacted by a background step" */
  it("rewrites every row holding a key once, and nothing on a second run", async () => {
    const rows = rowsOf(seed);

    const first = await sweep(rows);
    const second = await sweep(rows);

    expect(first.rowsRewritten).toBe(2);
    expect(rows.tables.tenant_a![0]!.text).toBe("401 Incorrect API key provided: [redacted]");
    expect(rows.tables.tenant_a![1]!.text).toBe("timed out");
    expect(second.rowsRewritten).toBe(0);
    expect(rows.rewrites).toBe(2);
  });

  it("writes nothing and saves no checkpoint on a dry run", async () => {
    const rows = rowsOf(seed);

    const run = sweep(rows, { dryRun: true });
    const report = await run;

    expect(report.rowsRewritten).toBe(2);
    expect(rows.rewrites).toBe(0);
    expect(run.saved).toEqual([]);
  });

  it("stops before a row a newer version keeps replacing, counting nothing for it", async () => {
    const rows = rowsOf(seed);
    const stale: StoredErrorRows<Row> = { ...rows, rewriteErrorTexts: async () => "replaced" };

    const run = sweep(stale);

    await expect(run).rejects.toMatchObject({ code: "stored_error_row_kept_changing" });
    expect(run.saved.at(-1)).toMatchObject({
      position: { tenantId: "tenant_a", week: 1, afterKey: "" },
      rowsRewritten: 0,
    });
    expect(rows.tables.tenant_a![0]!.text).toBe(LEAKED);
  });

  it("keeps going when one row after another is replaced once", async () => {
    const keys = ["k1", "k2", "k3", "k4", "k5"];
    const rows = rowsOf({ tenant_a: keys.map((key) => ({ key, traceIds: [], text: LEAKED })) });
    const refused = new Set<string>();
    let writtenSoFar = 0;
    // Each page re-read is stale on the next key in turn, never on the same key twice.
    const replacedOnceEach: StoredErrorRows<Row> = {
      ...rows,
      rewriteErrorTexts: async (params) => {
        const index = keys.indexOf(params.row.key);
        if (index > writtenSoFar || !refused.has(params.row.key)) {
          if (index === writtenSoFar) refused.add(params.row.key);
          return "replaced";
        }
        writtenSoFar += 1;
        return rows.rewriteErrorTexts(params);
      },
    };

    const report = await sweep(replacedOnceEach);

    expect(report.rowsRewritten).toBe(5);
  });

  it("passes a row no copy can replace and names it in the report", async () => {
    const rows = rowsOf(seed);
    const kept: StoredErrorRows<Row> = {
      ...rows,
      rewriteErrorTexts: async (params) =>
        params.row.key === "a1" ? "kept" : rows.rewriteErrorTexts(params),
    };

    const report = await sweep(kept);

    expect(rows.tables.tenant_a![0]!.text).toBe(LEAKED);
    expect(rows.tables.tenant_b![0]!.text).toBe("[redacted] rejected");
    expect(report.rowsRewritten).toBe(1);
    expect(report.rowsKept).toBe(1);
    expect(report.keptRows).toEqual([{ tenantId: "tenant_a", key: "a1" }]);
  });

  it("reads a replaced row again and redacts its newer version before moving past it", async () => {
    const rows = rowsOf(seed);
    const newer = `403 Incorrect API key provided: sk-proj-${"zzzz9999yyyy"}`;
    let replaced = false;
    // The first rewrite finds a newer version; a write from the old read is refused after that.
    const replacedOnce: StoredErrorRows<Row> = {
      ...rows,
      rewriteErrorTexts: async (params) => {
        if (params.row.key !== "a1") return rows.rewriteErrorTexts(params);
        if (!replaced) {
          replaced = true;
          rows.tables.tenant_a![0] = { key: "a1", traceIds: ["trace_a1"], text: newer };
          return "replaced";
        }
        if (!params.row.text.startsWith("403")) return "replaced";
        return rows.rewriteErrorTexts(params);
      },
    };

    const report = await sweep(replacedOnce);

    expect(rows.tables.tenant_a![0]!.text).toBe("403 Incorrect API key provided: [redacted]");
    expect(report.rowsRewritten).toBe(2);
  });

  it("starts no rewrite after the step is cancelled", async () => {
    const rows = rowsOf({
      tenant_a: [
        { key: "a1", traceIds: ["trace_a1"], text: LEAKED },
        { key: "a2", traceIds: ["trace_a2"], text: LEAKED },
      ],
    });
    const controller = new AbortController();
    const cancelledMidPage: StoredErrorRows<Row> = {
      ...rows,
      rewriteErrorTexts: async (params) => {
        controller.abort();
        return rows.rewriteErrorTexts(params);
      },
    };

    const run = redactStoredErrorTexts({
      logKept: () => undefined,
      rows: cancelledMidPage,
      redact,
      findErasedTraceIds: async () => [],
      dryRun: false,
      signal: controller.signal,
      resumeFrom: null,
      save: async () => undefined,
    });

    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(rows.rewrites).toBe(1);
  });

  /** @scenario "A run erased while the cleanup rewrites it stays erased" */
  it("deletes a written row whose trace was erased while the page was rewritten", async () => {
    const rows = rowsOf(seed);
    const erased: string[] = [];
    // The erasure marks trace_a1 once its row is written, after the delete missed the copy.
    const markedAfterWrite: StoredErrorRows<Row> = {
      ...rows,
      rewriteErrorTexts: async (params) => {
        if (params.row.key === "a1") erased.push("trace_a1");
        return rows.rewriteErrorTexts(params);
      },
    };

    const report = await redactStoredErrorTexts({
      logKept: () => undefined,
      rows: markedAfterWrite,
      redact,
      findErasedTraceIds: async ({ traceIds }) => traceIds.filter((id) => erased.includes(id)),
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => undefined,
    });

    expect(rows.tables.tenant_a!.map((row) => row.key)).toEqual(["a2"]);
    expect(rows.tables.tenant_b![0]!.text).toBe("[redacted] rejected");
    expect(report.rowsRewritten).toBe(1);
  });

  /** @scenario "A run erased while the cleanup rewrites it stays erased" */
  it("fails with the page's erasure check pending when the lookup fails, and runs it on retry", async () => {
    const rows = rowsOf(seed);
    const erased = ["trace_a1"];
    let lookupFails = true;
    const saved: StoredErrorRedactionReport[] = [];
    const run = (resumeFrom: unknown) =>
      redactStoredErrorTexts({
        logKept: () => undefined,
        rows,
        redact,
        findErasedTraceIds: async ({ traceIds }) => {
          if (lookupFails) throw new Error("the removal store cannot answer");
          return traceIds.filter((id) => erased.includes(id));
        },
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom,
        save: async (report) => void saved.push(report),
      });

    await expect(run(null)).rejects.toThrow("the removal store cannot answer");
    const stopped = saved.at(-1)!;
    expect(stopped.pendingErasureCheck).toMatchObject({
      tenantId: "tenant_a",
      writtenKeys: ["a1"],
    });
    expect(rows.tables.tenant_a!.map((row) => row.key)).toEqual(["a1", "a2"]);

    lookupFails = false;
    const report = await run(stopped);

    expect(rows.tables.tenant_a!.map((row) => row.key)).toEqual(["a2"]);
    expect(report.pendingErasureCheck).toBeNull();
    expect(report.rowsRewritten).toBe(1);
  });
  it("passes a tenant the router cannot place, names it, and sweeps the tenants after it", async () => {
    const rows = rowsOf(seed);
    const findRows = rows.findRowsWithSecretShapedErrors.bind(rows);
    rows.findRowsWithSecretShapedErrors = async (params) => {
      if (params.tenantId !== "tenant_a") return findRows(params);
      throw Object.assign(new Error('tenant "tenant_a" has no known organisation'), {
        name: "UnknownTenantError",
        tenantId: "tenant_a",
      });
    };

    const report = await sweep(rows);

    expect(report.tenantsSkipped).toBe(1);
    expect(report.skippedTenants).toEqual(["tenant_a"]);
    expect(report.rowsRewritten).toBe(1);
    expect(rows.tables.tenant_a![0]!.text).toBe(LEAKED);
    expect(rows.tables.tenant_b![0]!.text).toBe("[redacted] rejected");
  });

  /** @scenario "The stored-error cleanup keeps the erasure check of a tenant it passes" */
  it("keeps a pending erasure check of a tenant the router can no longer place, and fails to stay retryable", async () => {
    const rows = rowsOf(seed);
    rows.eraseRows = async () => {
      throw Object.assign(new Error("gone"), { name: "UnknownTenantError", tenantId: "tenant_a" });
    };
    const erasedOnlyOfTenantA = async ({
      tenantId,
      traceIds,
    }: {
      tenantId: string;
      traceIds: string[];
    }) => (tenantId === "tenant_a" ? traceIds : []);
    const resumeFrom: StoredErrorRedactionReport = {
      afterTenantId: "",
      inTenant: null,
      position: { tenantId: "tenant_a", week: 1, afterKey: "a1" },
      tenants: 0,
      rowsSeen: 2,
      rowsRewritten: 0,
      rowsKept: 0,
      keptRows: [],
      keptByTenant: [],
      tenantsSkipped: 0,
      skippedTenants: [],
      pendingErasureCheck: {
        tenantId: "tenant_a",
        rows: [{ key: "a1", traceIds: ["trace_a1"] }],
        writtenKeys: ["a1"],
        keptKeys: [],
      },
      unroutableErasureChecks: [],
    };

    const saved: StoredErrorRedactionReport[] = [];
    const run = (from: unknown) =>
      redactStoredErrorTexts({
        logKept: () => undefined,
        rows,
        redact,
        findErasedTraceIds: erasedOnlyOfTenantA,
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom: from,
        save: async (report) => void saved.push(report),
      });

    await expect(run(resumeFrom)).rejects.toMatchObject({
      code: "stored_error_erasure_checks_owed",
      tenantIds: ["tenant_a"],
    });
    const report = saved.at(-1)!;
    await expect(run(report)).rejects.toMatchObject({ code: "stored_error_erasure_checks_owed" });

    expect(report.skippedTenants).toEqual(["tenant_a"]);
    expect(report.tenants).toBe(2);
    expect(report.pendingErasureCheck).toBeNull();
    expect(report.unroutableErasureChecks).toEqual([resumeFrom.pendingErasureCheck]);
    expect(rows.tables.tenant_b![0]!.text).toBe("[redacted] rejected");
  });

  it("runs a kept erasure check once the tenant's route answers again", async () => {
    const rows = rowsOf(seed);
    const check = {
      tenantId: "tenant_a",
      rows: [{ key: "a1", traceIds: ["trace_a1"] }],
      writtenKeys: ["a1"],
    };
    const resumeFrom = {
      afterTenantId: "tenant_b",
      inTenant: null,
      tenants: 2,
      rowsSeen: 3,
      rowsRewritten: 1,
      tenantsSkipped: 1,
      skippedTenants: ["tenant_a"],
      unroutableErasureChecks: [check],
    };

    const report = await redactStoredErrorTexts({
      logKept: () => undefined,
      rows,
      redact,
      findErasedTraceIds: async ({ traceIds }) => traceIds.filter((id) => id === "trace_a1"),
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom,
      save: async () => undefined,
    });

    expect(rows.tables.tenant_a!.map((row) => row.key)).toEqual(["a2"]);
    expect(report.unroutableErasureChecks).toEqual([]);
  });

  /** @scenario "A cleanup run that fails while writing a page still checks that page for erased traces" */
  it("checks the copies of a page whose rewrite failed after writing, on retry", async () => {
    const rows = rowsOf({
      tenant_a: [
        { key: "a1", traceIds: ["trace_a1"], text: LEAKED },
        { key: "a2", traceIds: ["trace_a2"], text: LEAKED },
      ],
    });
    const rewrite = rows.rewriteErrorTexts.bind(rows);
    let failAfterWrite = true;
    const readBackFailed = new Error("read back failed");
    rows.rewriteErrorTexts = async (params) => {
      const outcome = await rewrite(params);
      if (failAfterWrite && params.row.key === "a1") throw readBackFailed;
      return outcome;
    };
    const saved: StoredErrorRedactionReport[] = [];
    const run = (resumeFrom: unknown) =>
      redactStoredErrorTexts({
        logKept: () => undefined,
        rows,
        redact,
        findErasedTraceIds: async ({ traceIds }) => traceIds.filter((id) => id === "trace_a1"),
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom,
        save: async (report) => void saved.push(report),
      });

    await expect(run(null)).rejects.toBe(readBackFailed);
    expect(rows.tables.tenant_a!.map((row) => row.key)).toEqual(["a1", "a2"]);
    failAfterWrite = false;
    const report = await run(saved.at(-1));

    expect(rows.tables.tenant_a!.map((row) => row.key)).toEqual(["a2"]);
    expect(report.pendingErasureCheck).toBeNull();
    expect(rows.tables.tenant_a![0]!.text).toBe("401 Incorrect API key provided: [redacted]");
  });

  it("fails on a routing refusal that names another tenant", async () => {
    const rows = rowsOf(seed);
    rows.findRowsWithSecretShapedErrors = async () => {
      throw Object.assign(new Error("other"), {
        name: "UnknownTenantError",
        tenantId: "elsewhere",
      });
    };

    await expect(sweep(rows)).rejects.toMatchObject({
      name: "UnknownTenantError",
      tenantId: "elsewhere",
    });
  });
});

describe("redactStoredErrorTexts, week by week", () => {
  const stopped = { afterTenantId: "", inTenant: null, tenants: 0, rowsSeen: 1, rowsRewritten: 0 };
  const severalWeeks = {
    tenant_a: [
      { key: "k1", week: 1, traceIds: [], text: LEAKED },
      { key: "k1", week: 2, traceIds: [], text: LEAKED },
      { key: "k2", week: 2, traceIds: [], text: LEAKED },
      { key: "k0", week: 3, traceIds: [], text: LEAKED },
    ],
  };
  const texts = (rows: ReturnType<typeof rowsOf>) =>
    rows.tables.tenant_a!.map((row) => (row.text === LEAKED ? "leaked" : "redacted"));

  /** @scenario "The stored-error cleanup resumes in the week it stopped in" */
  it("resumes after the last key it saved in its week, then sweeps the later weeks whole", async () => {
    const rows = rowsOf(severalWeeks);

    const report = await sweep(rows, {
      resumeFrom: { ...stopped, position: { tenantId: "tenant_a", week: 2, afterKey: "k1" } },
    });

    expect(texts(rows)).toEqual(["leaked", "leaked", "redacted", "redacted"]);
    expect(report.rowsRewritten).toBe(2);
    expect(report.tenants).toBe(1);
  });

  it("resumes with the next week when it stopped at a week's end", async () => {
    const rows = rowsOf(severalWeeks);

    await sweep(rows, {
      resumeFrom: { ...stopped, position: { tenantId: "tenant_a", week: 2, afterKey: null } },
    });

    expect(texts(rows)).toEqual(["leaked", "leaked", "leaked", "redacted"]);
  });

  /** @scenario "A cleanup half done by an older release sweeps its current tenant again" */
  it("sweeps the tenant of an older release's checkpoint from its first week, none before it", async () => {
    const clean = { key: "k3", week: 3, traceIds: [], text: redactSecretFragments(LEAKED) };
    const rows = rowsOf({
      tenant_a: [...severalWeeks.tenant_a, clean],
      a_done: [{ key: "d1", traceIds: [], text: LEAKED }],
    });

    const run = sweep(rows, {
      resumeFrom: {
        ...stopped,
        afterTenantId: "a_done",
        inTenant: { tenantId: "tenant_a", afterKey: "k1" },
        tenants: 1,
      },
    });
    const report = await run;

    expect(texts(rows)).toEqual(Array.from({ length: 5 }, () => "redacted"));
    expect([rows.rewrites, report.rowsRewritten]).toEqual([4, 4]);
    expect(rows.tables.a_done![0]!.text).toBe(LEAKED);
    expect(report.tenants).toBe(2);
    expect(run.saved.every((saved) => saved.inTenant === null)).toBe(true);
  });

  it("sweeps a week that started while the tenant was swept", async () => {
    const rows = rowsOf({ tenant_a: [{ key: "k1", week: 1, traceIds: [], text: LEAKED }] });
    const arriving: StoredErrorRows<Row> = {
      ...rows,
      rewriteErrorTexts: async (params) => {
        if (params.week === 1) {
          rows.tables.tenant_a!.push({ key: "k0", week: 2, traceIds: [], text: LEAKED });
        }
        return rows.rewriteErrorTexts(params);
      },
    };

    await sweep(arriving);

    expect(texts(rows)).toEqual(["redacted", "redacted"]);
  });

  it("saves its place after each page, and moves on past a page whose rows are gone", async () => {
    const keys = Array.from({ length: 250 }, (_, index) => `k${String(index).padStart(3, "0")}`);
    const rows = rowsOf({ tenant_a: keys.map((key) => ({ key, traceIds: [], text: LEAKED })) });
    // The first page's rows are erased between its key read and its row read.
    const erased: StoredErrorRows<Row> = {
      ...rows,
      findRowsWithSecretShapedErrors: async (params) => {
        const page = await rows.findRowsWithSecretShapedErrors(params);
        return params.afterKey === "" ? { ...page, rows: [] } : page;
      },
    };

    const run = sweep(erased);
    const report = await run;

    expect(run.saved[0]!.position).toEqual({ tenantId: "tenant_a", week: 1, afterKey: "k199" });
    expect(report.rowsRewritten).toBe(50);
  });
});

describe("redactStoredErrorTexts after a failed page", () => {
  /** @scenario "A cleanup run that fails partway through a page counts the rows it wrote, on retry" */
  it("saves the rows a failed page wrote before its failure, and counts them on retry", async () => {
    const rows = rowsOf({
      tenant_a: [
        { key: "a1", traceIds: ["trace_a1"], text: LEAKED },
        { key: "a2", traceIds: ["trace_a2"], text: LEAKED },
      ],
    });
    const rewrite = rows.rewriteErrorTexts.bind(rows);
    const writeFailed = new Error("write failed");
    let fail = true;
    rows.rewriteErrorTexts = async (params) => {
      if (fail && params.row.key === "a2") throw writeFailed;
      return rewrite(params);
    };
    const saved: StoredErrorRedactionReport[] = [];
    const run = (resumeFrom: unknown) =>
      redactStoredErrorTexts({
        logKept: () => undefined,
        rows,
        redact,
        findErasedTraceIds: async () => [],
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom,
        save: async (report) => void saved.push(report),
      });

    await expect(run(null)).rejects.toBe(writeFailed);
    const stopped = saved.at(-1)!;
    fail = false;
    const report = await run(stopped);

    expect(stopped.pendingErasureCheck?.writtenKeys).toEqual(["a1"]);
    expect(report.rowsRewritten).toBe(2);
  });

  it("keeps the rewrite's error when the checkpoint after it cannot be saved", async () => {
    const rows = rowsOf(seed);
    const writeFailed = new Error("write failed");
    const saveFailed = new Error("save failed");
    rows.rewriteErrorTexts = async () => {
      throw writeFailed;
    };
    let saves = 0;

    const run = redactStoredErrorTexts({
      logKept: () => undefined,
      rows,
      redact,
      findErasedTraceIds: async () => [],
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => {
        saves += 1;
        if (saves > 1) throw saveFailed;
      },
    });

    await expect(run).rejects.toMatchObject({
      name: "AggregateError",
      cause: writeFailed,
      errors: [writeFailed, saveFailed],
    });
  });

  /** @scenario "The stored-error cleanup reports the rows it kept per project" */
  it("reports the rows it kept by tenant when it finishes and when it fails, with no key", async () => {
    const keptRow = (key: string): Row => ({ key, traceIds: [], text: LEAKED });
    const rows = rowsOf({
      tenant_a: [keptRow("k1"), keptRow("k2")],
      tenant_b: [keptRow("k3")],
      tenant_c: [keptRow("k4")],
    });
    const keeping: StoredErrorRows<Row> = { ...rows, rewriteErrorTexts: async () => "kept" };
    const failing: StoredErrorRows<Row> = {
      ...rows,
      rewriteErrorTexts: async ({ tenantId }) => (tenantId === "tenant_c" ? "replaced" : "kept"),
    };
    const counts = [
      { tenantId: "tenant_a", rows: 2 },
      { tenantId: "tenant_b", rows: 1 },
    ];

    const failed = sweep(failing);
    await expect(failed).rejects.toMatchObject({ code: "stored_error_row_kept_changing" });
    const resumed = sweep(keeping, { resumeFrom: failed.saved.at(-1) });
    const report = await resumed;

    const all = [...counts, { tenantId: "tenant_c", rows: 1 }];
    expect(failed.logged).toEqual([{ rowsKept: 3, keptByTenant: counts }]);
    expect(resumed.logged).toEqual([{ rowsKept: 4, keptByTenant: all }]);
    expect(report.keptByTenant).toEqual(all);
  });

  /** @scenario "The stored-error cleanup reports the rows it kept per project" */
  it("names at most 100 projects in the checkpoint, and all of them in the log", async () => {
    const tenants = Array.from({ length: 101 }, (_, at) => `tenant_${String(at).padStart(3, "0")}`);
    const rows = rowsOf(
      Object.fromEntries(
        tenants.map((tenantId) => [tenantId, [{ key: "k1", traceIds: [], text: LEAKED }]]),
      ),
    );

    const run = sweep({ ...rows, rewriteErrorTexts: async () => "kept" });
    const report = await run;

    const counts = tenants.map((tenantId) => ({ tenantId, rows: 1 }));
    expect(report.rowsKept).toBe(101);
    expect(report.keptByTenant).toEqual(counts.slice(0, 100));
    expect(run.logged).toEqual([{ rowsKept: 101, keptByTenant: counts }]);
  });

  it("counts a kept row once when the page is read again from an earlier, replaced row", async () => {
    const row = (key: string): Row => ({ key, traceIds: [], text: LEAKED });
    const rows = rowsOf({ tenant_a: [row("a1"), row("b1"), row("c1"), row("d1")] });
    let replaced = false;
    const replacingOnce: StoredErrorRows<Row> = {
      ...rows,
      rewriteErrorTexts: async (params) => {
        if (params.row.key !== "b1") return "kept";
        if (replaced) return rows.rewriteErrorTexts(params);
        replaced = true;
        return "replaced";
      },
    };

    const report = await sweep(replacingOnce);

    expect(report.rowsKept).toBe(3);
    expect(report.keptRows.map(({ key }) => key)).toEqual(["a1", "c1", "d1"]);
    expect(report.rowsRewritten).toBe(1);
  });

  it("leaves a kept row out of the counts once its erasure check deleted it, on a retry too", async () => {
    const rows = rowsOf({
      tenant_a: [
        { key: "a1", traceIds: ["trace_a1"], text: LEAKED },
        { key: "a2", traceIds: ["trace_a2"], text: LEAKED },
      ],
    });
    let lookupFails = true;
    const saved: StoredErrorRedactionReport[] = [];
    const run = (resumeFrom: unknown) =>
      redactStoredErrorTexts({
        logKept: () => undefined,
        rows: { ...rows, rewriteErrorTexts: async () => "kept" },
        redact,
        findErasedTraceIds: async ({ traceIds }) => {
          if (lookupFails) throw new Error("the removal store cannot answer");
          return traceIds.filter((id) => id === "trace_a1");
        },
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom,
        save: async (report) => void saved.push(report),
      });

    await expect(run(null)).rejects.toThrow("the removal store cannot answer");
    const stopped = saved.at(-1)!;
    lookupFails = false;
    const report = await run(stopped);

    expect(stopped.rowsKept).toBe(0);
    expect(report.keptRows).toEqual([{ tenantId: "tenant_a", key: "a2" }]);
    expect(report.keptByTenant).toEqual([{ tenantId: "tenant_a", rows: 1 }]);
  });
});

describe("SECRET_SHAPED_TEXT_RE2", () => {
  const prefilter = new RegExp(SECRET_SHAPED_TEXT_RE2.replace("(?i)", ""), "i");

  it.each([
    `Incorrect API key provided: sk-proj-${"abcd1234wxyz"}`,
    `invalid x-api-key sk-ant-api03-${"abcdEFGH1234"}`,
    `API key not valid. AIzaSyA${"1234567890abcdef"}`,
    `token=${"ghp_abcdefgh12345678"}`,
    "Authorization: Bearer abc.def.ghi",
    `AKIA${"ABCDEFGHIJKLMNOP"} is not authorised`,
    "password: hunter2hunter2",
    `GET /v1/models?key=${"abcd1234".repeat(3)}`,
    `{"key": "${"abcd1234".repeat(3)}"}`,
    `Authorization: Basic ${"dXNlcjpw"}YXNzd29yZA==`,
  ])("finds every text the redaction changes: %s", (text) => {
    expect(redactSecretFragments(text)).not.toBe(text);
    expect(prefilter.test(text)).toBe(true);
  });
});

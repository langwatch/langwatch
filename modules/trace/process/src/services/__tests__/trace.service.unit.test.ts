import type { Authorization } from "@langwatch/authorization";
import type { SpanTreeNode, TraceFullRecord, TraceMatchSpans } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { TestModelProviderService } from "../../__tests__/support/model-provider.service.fake.ts";
import { TestTraceQueryClassification } from "../../__tests__/support/query-classification.fake.ts";
import { traceReadPorts } from "../../__tests__/support/trace-read-ports.fake.ts";
import {
  TraceQueryFieldValuesRepository,
  type TraceQueryFieldValuesInput,
  type TraceQueryFieldValuesResult,
} from "../../features/query/repositories/query-field-values.repository.ts";
import { TraceFullRecordRepository } from "../../repositories/trace-full-record.repository.ts";
import {
  TraceProjectedReadRepository,
  type TraceSpanSummaryRecord,
  type TraceSpanPage,
} from "../../repositories/trace-projected-read.repository.ts";
import { TraceSummaryReaderRepository } from "../../repositories/trace-summary-reader.repository.ts";
import { TraceService } from "../trace.service.ts";

const node: SpanTreeNode = {
  spanId: "span_1",
  parentSpanId: null,
  name: "llm",
  type: "llm",
  startTimeMs: 10,
  endTimeMs: 30,
  durationMs: 20,
  status: "ok",
  model: "model",
  toolName: null,
  cost: 0.2,
  inputTokens: 2,
  outputTokens: 2,
  cacheReadTokens: null,
  cacheCreationTokens: null,
  updatedAtMs: 30,
};

const treeProof = ownProof({ projectId: "project_1" });

const record = (value: SpanTreeNode): TraceSpanSummaryRecord => ({
  ...value,
  cost: value.cost ?? null,
  costInput: {
    attrs: {},
    promptTokens: value.inputTokens ?? null,
    completionTokens: value.outputTokens ?? null,
  },
});

class FakeTraceRepository extends TraceProjectedReadRepository {
  findEvaluationSpans(): Promise<[]> {
    return Promise.resolve([]);
  }

  findEvaluationEvents(): Promise<[]> {
    return Promise.resolve([]);
  }

  findEvaluationMatchSpans(): Promise<TraceMatchSpans> {
    return Promise.resolve({ spans: [], complete: true });
  }

  async findIngestLag(): Promise<null> {
    return null;
  }

  constructor(private readonly rows: TraceSpanSummaryRecord[] = [record(node)]) {
    super();
  }

  async listSummaryPage(input: {
    authorization: Authorization;
    traceId: string;
    limit: number;
  }): Promise<TraceSpanPage> {
    if (input.authorization !== treeProof || input.traceId !== "trace_1") {
      throw new Error("FakeTraceRepository received an unexpected trace scope");
    }
    return { rows: this.rows, hasMore: this.rows.length > 0 };
  }

  async findSummarySince(): Promise<TraceSpanSummaryRecord[]> {
    return this.rows;
  }
}

class EmptyQueryFieldValues extends TraceQueryFieldValuesRepository {
  async findAll(): Promise<TraceQueryFieldValuesResult> {
    return { values: [] };
  }
}

class CapturingSummaryReader extends TraceSummaryReaderRepository {
  readonly calls: { tenantId: string; traceId: string }[] = [];

  async findSummary(input: { tenantId: string; traceId: string }): Promise<null> {
    this.calls.push(input);
    return null;
  }
}

class FullRecords extends TraceFullRecordRepository {
  readonly calls: string[] = [];

  async get(): Promise<TraceFullRecord> {
    this.calls.push("trace");
    return {
      trace_id: "trace_1",
      project_id: "project_1",
      metadata: {},
      timestamps: { started_at: 1, inserted_at: 1 },
      spans: [],
    };
  }

  async findThread(): Promise<TraceFullRecord[]> {
    this.calls.push("thread");
    return [];
  }
}

const PROOF = ownProof({ projectId: "project_1" });

const service = (
  rows: SpanTreeNode[] = [node],
  queryFieldValues: TraceQueryFieldValuesRepository = new EmptyQueryFieldValues(),
) =>
  TraceService.create({
    repository: new FakeTraceRepository(rows.map(record)),
    modelProviders: new TestModelProviderService(),
    queryFieldValues,
    queryClassification: new TestTraceQueryClassification(),
    summaryReader: new CapturingSummaryReader(),
    ...traceReadPorts(),
  });

class CharacterizedQueryFieldValues extends TraceQueryFieldValuesRepository {
  readonly calls: TraceQueryFieldValuesInput[] = [];

  async findAll(input: TraceQueryFieldValuesInput): Promise<TraceQueryFieldValuesResult> {
    this.calls.push(input);

    if (input.facetKey === "model") {
      throw new Error("model facet unavailable");
    }

    if (input.facetKey === "status") {
      return {
        values: [{ value: "warning" }, { value: "custom" }],
      };
    }

    return { values: [] };
  }
}

describe("TraceService span-tree read", () => {
  it("delegates full internal records only through the named Trace port", async () => {
    const fullRecords = new FullRecords();
    const traceService = TraceService.create({
      repository: new FakeTraceRepository(),
      modelProviders: new TestModelProviderService(),
      queryFieldValues: new EmptyQueryFieldValues(),
      queryClassification: new TestTraceQueryClassification(),
      ...traceReadPorts(),
      summaryReader: new CapturingSummaryReader(),
      fullRecords,
    });

    await expect(
      traceService.getFullRecord({ tenantId: "project_1", traceId: "trace_1" }),
    ).resolves.toMatchObject({ trace_id: "trace_1" });
    await expect(
      traceService.getFullThread({ tenantId: "project_1", threadId: "thread_1" }),
    ).resolves.toEqual([]);
    expect(fullRecords.calls).toEqual(["trace", "thread"]);
  });

  it("looks up a summary through the Trace-owned projection reader", async () => {
    const summaryReader = new CapturingSummaryReader();
    const traceService = TraceService.create({
      repository: new FakeTraceRepository(),
      modelProviders: new TestModelProviderService(),
      queryFieldValues: new EmptyQueryFieldValues(),
      queryClassification: new TestTraceQueryClassification(),
      summaryReader,
      ...traceReadPorts(),
    });

    await expect(
      traceService.findSummary({ projectId: "project_1", traceId: "trace_1" }),
    ).resolves.toBeNull();
    expect(summaryReader.calls).toEqual([{ tenantId: "project_1", traceId: "trace_1" }]);
  });

  describe("given a trace that belongs to another project", () => {
    describe("when this project reads its span tree", () => {
      /** @scenario "A trace read is tenant scoped" */
      it("reads nothing back and offers no cursor to page on with", async () => {
        class TenantKeyedRepository extends TraceProjectedReadRepository {
          readonly seen: Authorization[] = [];

          findEvaluationSpans(): Promise<[]> {
            return Promise.resolve([]);
          }

          findEvaluationEvents(): Promise<[]> {
            return Promise.resolve([]);
          }

          findEvaluationMatchSpans(): Promise<TraceMatchSpans> {
            return Promise.resolve({ spans: [], complete: true });
          }

          async findIngestLag(): Promise<null> {
            return null;
          }

          async listSummaryPage(input: { authorization: Authorization }): Promise<TraceSpanPage> {
            this.seen.push(input.authorization);
            const rows = input.authorization === treeProof ? [record(node)] : [];
            return { rows, hasMore: rows.length > 0 };
          }

          async findSummarySince(): Promise<TraceSpanSummaryRecord[]> {
            return [];
          }
        }

        const repository = new TenantKeyedRepository();
        const otherProof = ownProof({ projectId: "project_2" });
        const traceService = TraceService.create({
          repository,
          modelProviders: new TestModelProviderService(),
          queryFieldValues: new EmptyQueryFieldValues(),
          queryClassification: new TestTraceQueryClassification(),
          summaryReader: new CapturingSummaryReader(),
          ...traceReadPorts(),
        });

        await expect(
          traceService.getSpanTreePage({
            authorization: otherProof,
            projectId: "project_2",
            traceId: "trace_1",
            limit: 1,
            canSeeCosts: true,
          }),
        ).resolves.toEqual({ nodes: [], nextCursor: null });
        // The read is fenced by the caller's proof, not by the trace id: a
        // trace id alone is not unique across tenants.
        expect(repository.seen).toEqual([otherProof]);
      });
    });
  });

  /** @scenario "A span tree is read page by page with the live response shape" */
  it("returns the complete characterized page and cursor", async () => {
    await expect(
      service().getSpanTreePage({
        authorization: treeProof,
        projectId: "project_1",
        traceId: "trace_1",
        limit: 1,
        canSeeCosts: true,
      }),
    ).resolves.toEqual({
      nodes: [node],
      nextCursor: { startTimeMs: 10, spanId: "span_1", ownerProjectId: null },
    });
  });

  describe("when the page ends on a span braided in from another project", () => {
    /** @scenario "Two projects holding the same span id show both spans" */
    it("names that span's owner in the cursor so the next page starts after it", async () => {
      const page = await service([{ ...node, ownerProjectId: "project_owner" }]).getSpanTreePage({
        authorization: treeProof,
        projectId: "project_1",
        traceId: "trace_1",
        limit: 1,
        canSeeCosts: true,
      });

      expect(page.nextCursor).toEqual({
        startTimeMs: 10,
        spanId: "span_1",
        ownerProjectId: "project_owner",
      });
    });
  });

  /** @scenario "A tree cost is withheld for a restricted viewer" */
  it("redacts cost without changing the rest of the node", async () => {
    const result = await service().getSpanTreePage({
      authorization: treeProof,
      projectId: "project_1",
      traceId: "trace_1",
      limit: 1,
      canSeeCosts: false,
    });
    expect(result.nodes[0]).toEqual({ ...node, cost: null });
  });

  /** @scenario "A span tree is read page by page with the live response shape" */
  it("preserves the live empty-page response when no spans are found", async () => {
    await expect(
      service([]).getSpanTreePage({
        authorization: treeProof,
        projectId: "project_1",
        traceId: "trace_1",
        limit: 1,
        canSeeCosts: true,
      }),
    ).resolves.toEqual({ nodes: [], nextCursor: null });
  });

  it("fails loudly if a repository claims another page without a cursor row", async () => {
    class InvalidTraceRepository extends TraceProjectedReadRepository {
      findEvaluationSpans(): Promise<[]> {
        return Promise.resolve([]);
      }

      findEvaluationEvents(): Promise<[]> {
        return Promise.resolve([]);
      }

      findEvaluationMatchSpans(): Promise<TraceMatchSpans> {
        return Promise.resolve({ spans: [], complete: true });
      }

      async findIngestLag(): Promise<null> {
        return null;
      }

      async listSummaryPage(): Promise<TraceSpanPage> {
        return { rows: [], hasMore: true };
      }

      async findSummarySince(): Promise<TraceSpanSummaryRecord[]> {
        return [];
      }
    }

    await expect(
      TraceService.create({
        repository: new InvalidTraceRepository(),
        modelProviders: new TestModelProviderService(),
        queryFieldValues: new EmptyQueryFieldValues(),
        queryClassification: new TestTraceQueryClassification(),
        summaryReader: new CapturingSummaryReader(),
        ...traceReadPorts(),
      }).getSpanTreePage({
        authorization: treeProof,
        projectId: "project_1",
        traceId: "trace_1",
        limit: 1,
        canSeeCosts: true,
      }),
    ).rejects.toThrow("span-summary page reported hasMore without any rows to key the cursor from");
  });

  /** @scenario "Cost fallback remains owned by one canonical implementation" */
  it("computes a missing cost through the full Model Provider service", async () => {
    const result = await TraceService.create({
      repository: new FakeTraceRepository([record({ ...node, cost: null })]),
      modelProviders: new TestModelProviderService(0.12),
      queryFieldValues: new EmptyQueryFieldValues(),
      queryClassification: new TestTraceQueryClassification(),
      summaryReader: new CapturingSummaryReader(),
      ...traceReadPorts(),
    }).getSpanTreePage({
      authorization: treeProof,
      projectId: "project_1",
      traceId: "trace_1",
      limit: 1,
      canSeeCosts: true,
    });

    expect(result.nodes[0]).toEqual({ ...node, cost: 0.12 });
  });

  /** @scenario "A live waterfall receives row-version updates" */
  it("preserves every live delta node field while pricing and gating costs", async () => {
    const priced = await TraceService.create({
      repository: new FakeTraceRepository([record({ ...node, cost: null })]),
      modelProviders: new TestModelProviderService(0.12),
      queryFieldValues: new EmptyQueryFieldValues(),
      queryClassification: new TestTraceQueryClassification(),
      summaryReader: new CapturingSummaryReader(),
      ...traceReadPorts(),
    }).getSpanTreeDelta({
      authorization: treeProof,
      projectId: "project_1",
      traceId: "trace_1",
      sinceUpdatedAtMs: 29,
      canSeeCosts: true,
    });

    expect(priced).toEqual([{ ...node, cost: 0.12 }]);

    const redacted = await service().getSpanTreeDelta({
      authorization: treeProof,
      projectId: "project_1",
      traceId: "trace_1",
      sinceUpdatedAtMs: 29,
      canSeeCosts: false,
    });
    expect(redacted).toEqual([{ ...node, cost: null }]);
  });
});

describe("TraceService query field catalogue", () => {
  /** @scenario "AI query prompts include live categorical examples" */
  it("merges live values before static values and degrades one failed facet", async () => {
    const fieldValues = new CharacterizedQueryFieldValues();
    const catalogue = await service([], fieldValues).buildQueryFieldCatalogue({
      input: { projectId: "project_1", timeRange: { from: 100, to: 200 } },
      authorization: PROOF,
    });

    expect(catalogue).toContain("- status (categorical): Status — e.g. warning, custom, error, ok");
    expect(catalogue).toContain("- model (categorical): Model");
    expect(catalogue).not.toContain("- model (categorical): Model — e.g.");
    expect(fieldValues.calls.length).toBeGreaterThan(1);
    expect(fieldValues.calls).toEqual(
      expect.arrayContaining([
        {
          projectId: "project_1",
          timeRange: { from: 100, to: 200 },
          authorization: PROOF,
          facetKey: "status",
          limit: 20,
          offset: 0,
        },
      ]),
    );
  });
});

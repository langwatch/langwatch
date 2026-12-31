import { createApiFixture } from "@langwatch/test-harness/api-fixture";
/**
 * The memory twin of the stored traces a background job walks.
 * @see modules/trace/specs/trace-candidates.feature
 */
import { RESERVED_CAUSALITY_DEPTH, type SpanInsertData } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { TraceRemovalRow } from "../../../features/removal/rules/trace-removal.rules.ts";
import { MemoryTraceCandidateRepository } from "../memory.trace-candidate.repository.ts";
import { MemoryTraceRemovalRepository } from "../memory.trace-removal.repository.ts";
import { MemoryTraceSpanStore } from "../memory.trace-span.store.ts";

const projectId = "project-1";
const range = { projectId, from: 0, to: 10_000 };

function candidatesOver(
  traces: readonly { traceId: string; at: number; attributes?: Record<string, unknown> }[],
) {
  const spans = MemoryTraceSpanStore.create();
  for (const { traceId, at, attributes = {} } of traces) {
    spans.put(
      createApiFixture<SpanInsertData>({
        tenantId: projectId,
        traceId,
        spanId: `span-${traceId}-${at}`,
        startTimeUnixMs: at,
        spanAttributes: attributes,
      }),
    );
  }
  const removals = MemoryTraceRemovalRepository.create();
  return { removals, candidates: MemoryTraceCandidateRepository.create({ spans, removals }) };
}

const idsOf = (rows: readonly { traceId: string }[]) => rows.map((row) => row.traceId);

describe("MemoryTraceCandidateRepository", () => {
  it("goes on after the last trace of a page, even on the same moment", async () => {
    const { candidates } = candidatesOver([
      { traceId: "a", at: 5 },
      { traceId: "b", at: 5 },
      { traceId: "c", at: 9 },
    ]);

    const [first] = await candidates.findPage({ ...range, limit: 1 });
    const [second] = await candidates.findPage({ ...range, limit: 1, before: first });
    const rest = await candidates.findPage({ ...range, limit: 9, before: second });

    expect(idsOf([first!, second!])).toEqual(["c", "b"]);
    expect(idsOf(rest)).toEqual(["a"]);
  });

  it("leaves out a removed trace and an evaluation's own run, and keeps the conversation", async () => {
    const { candidates, removals } = candidatesOver([
      { traceId: "kept", at: 1, attributes: { "gen_ai.conversation.id": "chat-1" } },
      { traceId: "own-run", at: 2, attributes: { [RESERVED_CAUSALITY_DEPTH]: "1" } },
      { traceId: "removed", at: 3 },
    ]);
    const row: TraceRemovalRow = {
      tenantId: projectId,
      traceId: "removed",
      state: "deleted",
      occurredAt: 3,
      removedAt: 4,
      removedByUserId: "user-1",
      eraseAt: null,
      requestId: "request-1",
      updatedAt: 4,
    };
    await removals.insertRows({ tenantId: projectId, rows: [row] });

    expect(await candidates.findPage({ ...range, limit: 9 })).toEqual([
      {
        traceId: "kept",
        occurredAt: 1,
        conversationId: "chat-1",
        isBlockedWithoutOutput: false,
      },
    ]);
    expect(await candidates.count(range)).toBe(1);
  });

  it("lists the traces whose latest vote is a thumbs down, the latest first", async () => {
    const spans = MemoryTraceSpanStore.create();
    const votes = [
      { traceId: "down", at: 5, vote: "-1" },
      { traceId: "changed", at: 6, vote: "-1" },
      { traceId: "changed", at: 7, vote: "1" },
      { traceId: "softened", at: 2, vote: "-1" },
      { traceId: "softened", at: 3, vote: "0.5" },
      { traceId: "again", at: 1, vote: "1" },
      { traceId: "again", at: 8, vote: "-1" },
      { traceId: "later", at: 20_000, vote: "-1" },
    ];
    for (const { traceId, at, vote } of votes) {
      spans.put(
        createApiFixture<SpanInsertData>({
          tenantId: projectId,
          traceId,
          spanId: `vote-${traceId}-${at}`,
          name: "langwatch.track_event",
          startTimeUnixMs: at,
          spanAttributes: {},
          events: [
            {
              name: "thumbs_up_down",
              timeUnixMs: at,
              attributes: { "event.metrics.vote": vote },
            },
          ],
        }),
      );
    }
    const removals = MemoryTraceRemovalRepository.create();
    const candidates = MemoryTraceCandidateRepository.create({ spans, removals });

    expect(await candidates.findThumbsDown({ ...range, limit: 9 })).toEqual(["again", "down"]);
    expect(await candidates.findThumbsDown({ ...range, limit: 1 })).toEqual(["again"]);
  });

  it("answers each prompt the range ran once, and none of a trace outside it", async () => {
    const naming = (id: string) => ({ "langwatch.prompt.id": id });
    const { candidates } = candidatesOver([
      { traceId: "a", at: 1, attributes: naming("greeting") },
      { traceId: "b", at: 2, attributes: naming("refund:3") },
      { traceId: "c", at: 3, attributes: naming("greeting") },
      { traceId: "none", at: 4 },
      { traceId: "later", at: 10_000, attributes: naming("later") },
    ]);

    expect(await candidates.findPromptIds(range)).toEqual(["greeting", "refund:3"]);
  });

  it("answers a prompt a trace of the range ran after the range ended", async () => {
    const attributes = { "langwatch.prompt.id": "slow" };
    const { candidates } = candidatesOver([
      { traceId: "long", at: 1 },
      { traceId: "long", at: 10_000, attributes },
    ]);

    expect(await candidates.findPromptIds(range)).toEqual(["slow"]);
    expect(await candidates.findPromptIds({ projectId, from: 2, to: 20_000 })).toEqual([]);
  });

  it("samples a trace by its id, whatever else is stored", async () => {
    const stored = Array.from({ length: 200 }, (_, at) => ({ traceId: `trace-${at}`, at }));
    const input = { ...range, everyNth: 5, limit: 1_000 };

    const before = idsOf(await candidatesOver(stored).candidates.findSample(input));
    const newer = [...stored, { traceId: "newer", at: 9_000 }];
    const after = idsOf(await candidatesOver(newer).candidates.findSample(input));

    expect(before.length).toBeGreaterThan(20);
    expect(before.length).toBeLessThan(60);
    expect(after.filter((traceId) => traceId !== "newer")).toEqual(before);
  });
});

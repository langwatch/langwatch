import { createHash } from "node:crypto";

import {
  TRACE_ERASURE_REFERENCE_MAX_LENGTH,
  TRACE_REMOVAL_EVENT_CHUNK_SIZE,
  TRACE_REMOVAL_MAX_TRACE_IDS,
  type TraceErasureRepeatAnswer,
  type TraceErasureRepeatInput,
} from "@langwatch/trace-contract";

import type {
  FinishedTraceErasure,
  TraceErasureRequestReader,
} from "../repositories/trace-erasure-request.repository.ts";
import type { TraceErasureStorageRepository } from "../repositories/trace-erasure-storage.repository.ts";
import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";
import {
  chunkTraceIds,
  erasureRequestLabel,
  TRACE_ERASURE_KSUID_RESOURCE,
} from "../rules/trace-removal.rules.ts";
import type { TraceRemovalCommandsService } from "./trace-removal-commands.service.ts";

/** The most reads of erased traces one call makes; an organization can have many projects. */
const MAX_PAGES = 50;

type TraceErasureRepeatServiceDeps = {
  removals: Pick<TraceRemovalRepository, "findErasedPage">;
  requests: Pick<TraceErasureRequestReader, "findFinished">;
  storage: Pick<TraceErasureStorageRepository, "countRows">;
  commands: TraceRemovalCommandsService;
};

/** One checked trace: the finished request that deleted it, and the rows it still has. */
type CheckedTrace = { projectId: string; traceId: string; requestId: string; rows: number };

/**
 * Finds what finished erasures left behind, one bounded part at a time, and files the same
 * erasure again as a new request, so every owner erases as it did the first time (ADR-217 §9).
 */
export class TraceErasureRepeatService {
  private constructor(private readonly deps: TraceErasureRepeatServiceDeps) {}

  static create(deps: TraceErasureRepeatServiceDeps): TraceErasureRepeatService {
    return new TraceErasureRepeatService(deps);
  }

  async repeatErasures({
    organizationId,
    projectId,
    start = false,
    everyTrace = false,
    cursor,
  }: TraceErasureRepeatInput): Promise<TraceErasureRepeatAnswer> {
    const finished = new Map(
      (await this.deps.requests.findFinished({ organizationId })).map((request) => [
        request.requestId,
        request,
      ]),
    );
    const projectIds = [...new Set([...finished.values()].flatMap((request) => request.projectIds))]
      .filter((id) => projectId === undefined || id === projectId)
      .toSorted();
    const { checked, nextCursor } = await this.check({ projectIds, finished, cursor });
    const repeated = everyTrace ? checked : checked.filter((trace) => trace.rows > 0);

    const requests: TraceErasureRepeatAnswer["requests"] = [];
    for (const [requestId, traces] of groupedBy(repeated, (trace) => trace.requestId)) {
      const original = finished.get(requestId);
      const repeatedAs = start && original ? await this.file({ original, traces }) : null;
      requests.push({ requestId, traces: traces.length, repeatedAs });
    }
    return {
      checkedTraces: checked.length,
      projects: leftoversByProject(checked),
      requests,
      nextCursor,
    };
  }

  /** The erased traces after the cursor, up to what one request may name. */
  private async check({
    projectIds,
    finished,
    cursor,
  }: {
    projectIds: readonly string[];
    finished: ReadonlyMap<string, FinishedTraceErasure>;
    cursor: string | undefined;
  }): Promise<{ checked: CheckedTrace[]; nextCursor: string | null }> {
    const from = positionOf(cursor);
    const checked: CheckedTrace[] = [];
    let read = 0;
    let pages = 0;
    for (const projectId of projectIds) {
      if (projectId < from.projectId) continue;
      let afterTraceId: string | null = projectId === from.projectId ? from.traceId : "";
      while (afterTraceId !== null) {
        const limit = Math.min(TRACE_REMOVAL_EVENT_CHUNK_SIZE, TRACE_REMOVAL_MAX_TRACE_IDS - read);
        if (limit === 0 || pages === MAX_PAGES) {
          return { checked, nextCursor: `${projectId}/${afterTraceId}` };
        }
        const page = await this.deps.removals.findErasedPage({
          tenantId: projectId,
          afterTraceId,
          limit,
        });
        pages += 1;
        read += page.length;
        const done = page.filter((trace) => finished.has(trace.requestId));
        checked.push(...(await this.withRows({ projectId, traces: done })));
        const last = page.at(-1);
        afterTraceId = last && page.length === limit ? last.traceId : null;
      }
    }
    return { checked, nextCursor: null };
  }

  private async withRows({
    projectId,
    traces,
  }: {
    projectId: string;
    traces: readonly { traceId: string; requestId: string }[];
  }): Promise<CheckedTrace[]> {
    if (traces.length === 0) return [];
    const rows = await this.deps.storage.countRows({
      tenantId: projectId,
      traceIds: traces.map((trace) => trace.traceId),
    });
    return traces.map((trace) => ({ projectId, ...trace, rows: rows.get(trace.traceId) ?? 0 }));
  }

  /** The time floor stays out: what is left may have arrived at any time. */
  private async file({
    original,
    traces,
  }: {
    original: FinishedTraceErasure;
    traces: readonly CheckedTrace[];
  }): Promise<string> {
    const requestId = repeatedRequestIdOf({ original, traces });
    const byProject = groupedBy(traces, (trace) => trace.projectId);
    await this.deps.commands.erasure.requestErasure.send({
      tenantId: original.organizationId,
      requestId,
      organizationId: original.organizationId,
      requestedByUserId: original.requestedByUserId,
      reference: repeatReferenceOf(original),
      subject: { kind: "traces", userId: null },
      source: original.source,
      projectIds: [...byProject.keys()],
      traceCount: traces.length,
      selected: [...byProject].flatMap(([projectId, inProject]) => {
        const chunks = chunkTraceIds(inProject.map((trace) => trace.traceId));
        return chunks.map((traceIds, index) => ({
          projectId,
          traceIds,
          chunk: { index, count: chunks.length },
        }));
      }),
    });
    return requestId;
  }
}

function positionOf(cursor: string | undefined): { projectId: string; traceId: string } {
  if (cursor === undefined) return { projectId: "", traceId: "" };
  const [projectId = "", ...traceId] = cursor.split("/");
  return { projectId, traceId: traceId.join("/") };
}

function leftoversByProject(
  checked: readonly CheckedTrace[],
): TraceErasureRepeatAnswer["projects"] {
  const left = checked.filter((trace) => trace.rows > 0);
  return [...groupedBy(left, (trace) => trace.projectId)].map(([projectId, traces]) => ({
    projectId,
    traces: traces.length,
    rows: traces.reduce((sum, trace) => sum + trace.rows, 0),
  }));
}

function groupedBy(
  traces: readonly CheckedTrace[],
  keyOf: (trace: CheckedTrace) => string,
): Map<string, CheckedTrace[]> {
  const groups = new Map<string, CheckedTrace[]>();
  for (const trace of traces) {
    const group = groups.get(keyOf(trace));
    if (group) group.push(trace);
    else groups.set(keyOf(trace), [trace]);
  }
  return groups;
}

/**
 * One id per finished request and traces, so two staff who start the same repeat file one request:
 * filing it again changes nothing. Once it marked the traces, a later repeat is of this request.
 */
function repeatedRequestIdOf({
  original,
  traces,
}: {
  original: FinishedTraceErasure;
  traces: readonly CheckedTrace[];
}): string {
  const named = traces.map(({ projectId, traceId }) => [projectId, traceId].join("/")).toSorted();
  const digest = createHash("sha256")
    .update(JSON.stringify([original.requestId, ...named]))
    .digest("hex");
  return `${TRACE_ERASURE_KSUID_RESOURCE}_${digest.slice(0, 32)}`;
}

/** Names the repeated request, and its own reference, where the history shows a reference. */
function repeatReferenceOf({ requestId, reference }: FinishedTraceErasure): string {
  const repeats = `Repeats ${erasureRequestLabel({ requestId })}`;
  const text = reference === null ? repeats : `${repeats}, ${reference}`;
  return text.slice(0, TRACE_ERASURE_REFERENCE_MAX_LENGTH);
}

/**
 * The erasure request's fold (ADR-217): status, timeline and per-owner progress, pure over the
 * request's events. A request is done only when every owner in TRACE_ERASURE_OWNERS erased every
 * chunk of every project, and the `completed` fact says so.
 */
import {
  TRACE_ERASURE_COMPLETED_EVENT_TYPE,
  TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE,
  TRACE_ERASURE_FAILED_EVENT_TYPE,
  TRACE_ERASURE_MARKING_FAILED_EVENT_TYPE,
  TRACE_ERASURE_MARKING_FINISHED_EVENT_TYPE,
  TRACE_ERASURE_OWNERS,
  TRACE_ERASURE_REQUESTED_EVENT_TYPE,
  TRACE_ERASURE_RETRIED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  ERASURE_MARKING_STEP,
  type ErasureTimelineEntry,
  type FiledProject,
  type TraceErasureMarkingCursor,
  type TraceErasureSource,
  type TraceErasureStatus,
  type TraceErasureSubjectKind,
} from "@langwatch/trace-contract";
import { z } from "zod";

import type { TraceErasureEvent } from "../eventing/trace-removal.events.ts";

export const TRACE_ERASURE_REQUEST_PROJECTION_NAME = "traceErasureRequest";
export const TRACE_ERASURE_REQUEST_PROJECTION_VERSION = "2026-12-02";

/** Owners that gave up on a chunk, and the chunk's traces so a retry can mark them again. */
const erasureChunkFailureSchema = z.object({
  owners: z.array(z.string()),
  reason: z.string(),
  traceIds: z.array(z.string()),
});
const erasureChunkProgressSchema = z.object({
  traceCount: z.number().int().nonnegative(),
  erasedBy: z.array(z.string()),
  failure: erasureChunkFailureSchema.nullable().optional(),
});
type ErasureChunkProgress = z.infer<typeof erasureChunkProgressSchema>;
const erasureProjectProgressSchema = z.object({
  chunkCount: z.number().int().nonnegative().nullable(),
  chunks: z.record(z.string(), erasureChunkProgressSchema),
  erasedLogged: z.boolean(),
  /** What filing counted here (#11118); absent on a request filed before it was recorded. */
  filed: z
    .object({
      traceCount: z.number().int().nonnegative(),
      window: z
        .object({ fromOccurredAt: z.number().int(), toOccurredAt: z.number().int() })
        .optional(),
      markedForPerson: z.number().int().nonnegative().optional(),
    })
    .optional(),
  /** Where marking stopped after its retries, so a retry goes on from there. */
  markingFailure: z
    .object({ nextChunkIndex: z.number().int().nonnegative(), afterTraceId: z.string() })
    .nullable()
    .optional(),
});
export const erasureProgressSchema = z.record(z.string(), erasureProjectProgressSchema);
type ErasureProjectProgress = z.infer<typeof erasureProjectProgressSchema>;
type ErasureProgress = z.infer<typeof erasureProgressSchema>;

export type TraceErasureRequestState = {
  requestId: string;
  organizationId: string;
  requestedByUserId: string;
  reference: string | null;
  subjectKind: TraceErasureSubjectKind;
  subjectUserId: string | null;
  source: TraceErasureSource;
  projectIds: string[];
  traceCount: number;
  erasedTraceCount: number;
  status: TraceErasureStatus;
  progress: ErasureProgress;
  timeline: ErasureTimelineEntry[];
  requestedAt: number;
  erasingStartedAt: number | null;
  finishedAt: number | null;
};

export function initialErasureRequestState(): TraceErasureRequestState {
  return {
    requestId: "",
    organizationId: "",
    requestedByUserId: "",
    reference: null,
    subjectKind: "traces",
    subjectUserId: null,
    source: "drawer",
    projectIds: [],
    traceCount: 0,
    erasedTraceCount: 0,
    status: "marked",
    progress: {},
    timeline: [],
    requestedAt: 0,
    erasingStartedAt: null,
    finishedAt: null,
  };
}

type EventOf<Type extends TraceErasureEvent["type"]> = Extract<TraceErasureEvent, { type: Type }>;

/** Folds one event; a repeated event changes nothing, so redelivery is harmless. */
export function applyErasureRequestEvent(
  state: TraceErasureRequestState,
  event: TraceErasureEvent,
): TraceErasureRequestState {
  switch (event.type) {
    case TRACE_ERASURE_REQUESTED_EVENT_TYPE:
      return applyRequested(state, event);
    case TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE:
      return applyMarked(state, event);
    case TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE:
      return applyErasingStarted(state, event);
    case TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE:
      return applyTracesErased(state, event);
    case TRACE_ERASURE_FAILED_EVENT_TYPE:
      return applyFailed(state, event);
    case TRACE_ERASURE_RETRIED_EVENT_TYPE:
      return applyRetried(state, event);
    case TRACE_ERASURE_MARKING_FINISHED_EVENT_TYPE:
      return applyMarkingFinished(state, event);
    case TRACE_ERASURE_MARKING_FAILED_EVENT_TYPE:
      return applyMarkingFailed(state, event);
    case TRACE_ERASURE_COMPLETED_EVENT_TYPE:
      return applyCompleted(state, event);
  }
}

function applyRequested(
  state: TraceErasureRequestState,
  event: EventOf<typeof TRACE_ERASURE_REQUESTED_EVENT_TYPE>,
): TraceErasureRequestState {
  const { data, occurredAt: at } = event;
  if (state.requestId === data.requestId) return state;
  return {
    ...state,
    requestId: data.requestId,
    organizationId: data.organizationId,
    requestedByUserId: data.requestedByUserId,
    reference: data.reference,
    subjectKind: data.subject.kind,
    subjectUserId: data.subject.userId,
    source: data.source,
    projectIds: [...data.projectIds],
    traceCount: data.traceCount,
    progress: withFiled({ progress: state.progress, filed: data.filed ?? [] }),
    requestedAt: at,
    timeline: withEntry(state.timeline, { at, kind: "requested" }),
  };
}

function withFiled({
  progress,
  filed,
}: {
  progress: ErasureProgress;
  filed: readonly FiledProject[];
}): ErasureProgress {
  return filed.reduce(
    (next, { projectId, traceCount, window, markedForPerson }) => ({
      ...next,
      [projectId]: {
        ...projectProgress(next, projectId),
        filed: { traceCount, window, markedForPerson },
      },
    }),
    progress,
  );
}

function applyMarked(
  state: TraceErasureRequestState,
  event: EventOf<typeof TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE>,
): TraceErasureRequestState {
  const { projectId, chunk, traceIds } = event.data;
  const project = projectProgress(state.progress, projectId);
  const key = String(chunk.index);
  const chunks = project.chunks[key]
    ? project.chunks
    : { ...project.chunks, [key]: { traceCount: traceIds.length, erasedBy: [] } };
  const chunkCount = chunk.count ?? project.chunkCount;
  return withReached({
    state: {
      ...state,
      progress: { ...state.progress, [projectId]: { ...project, chunkCount, chunks } },
    },
    at: event.occurredAt,
  });
}

function applyMarkingFinished(
  state: TraceErasureRequestState,
  event: EventOf<typeof TRACE_ERASURE_MARKING_FINISHED_EVENT_TYPE>,
): TraceErasureRequestState {
  const { projectId, chunkCount } = event.data;
  const project = projectProgress(state.progress, projectId);
  if (project.chunkCount !== null) return state;
  return withReached({
    state: {
      ...state,
      progress: { ...state.progress, [projectId]: { ...project, chunkCount } },
    },
    at: event.occurredAt,
  });
}

function applyMarkingFailed(
  state: TraceErasureRequestState,
  event: EventOf<typeof TRACE_ERASURE_MARKING_FAILED_EVENT_TYPE>,
): TraceErasureRequestState {
  const { projectId, nextChunkIndex, afterTraceId, reason } = event.data;
  const project = projectProgress(state.progress, projectId);
  if (state.status === "done" || project.chunkCount !== null) return state;
  return {
    ...state,
    status: "failed",
    progress: {
      ...state.progress,
      [projectId]: { ...project, markingFailure: { nextChunkIndex, afterTraceId } },
    },
    timeline: withFailure(state.timeline, {
      at: event.occurredAt,
      kind: "failed",
      projectId,
      owner: ERASURE_MARKING_STEP,
      detail: reason,
    }),
  };
}

/**
 * The status and timeline the progress has reached, always in the order marked, erasing, done. The
 * first pages are erased while later ones are still being marked, so erasing is read and logged
 * after every project is marked. The count is then the traces marked, which the filing estimated.
 */
function withReached({
  state,
  at,
}: {
  state: TraceErasureRequestState;
  at: number;
}): TraceErasureRequestState {
  if (state.status === "done") return state;
  const failed = hasFailure(state.progress);
  if (!isMarkingFinished(state)) return { ...state, status: failed ? "failed" : "marked" };
  const marked = withEntry(state.timeline, { at, kind: "marked" });
  const reached = { ...state, traceCount: countMarkedTraces(state.progress), timeline: marked };
  if (state.erasingStartedAt === null) return { ...reached, status: failed ? "failed" : "marked" };
  const markedAt = marked.find((entry) => entry.kind === "marked")?.at ?? at;
  return withProjectsErased({
    state: {
      ...reached,
      status: failed ? "failed" : "erasing",
      timeline: withEntry(marked, {
        at: Math.max(markedAt, state.erasingStartedAt),
        kind: "erasing_started",
      }),
    },
    at,
  });
}

/** Logs each project as erased once, when its last chunk is. */
function withProjectsErased({
  state,
  at,
}: {
  state: TraceErasureRequestState;
  at: number;
}): TraceErasureRequestState {
  const erased = state.projectIds.filter((projectId) => {
    const project = state.progress[projectId];
    return project !== undefined && !project.erasedLogged && isProjectErased(project);
  });
  if (erased.length === 0) return state;
  return {
    ...state,
    progress: {
      ...state.progress,
      ...Object.fromEntries(
        erased.map((projectId) => [
          projectId,
          { ...projectProgress(state.progress, projectId), erasedLogged: true },
        ]),
      ),
    },
    timeline: [
      ...state.timeline,
      ...erased.map((projectId) => ({ at, kind: "project_erased" as const, projectId })),
    ],
  };
}

function applyErasingStarted(
  state: TraceErasureRequestState,
  event: EventOf<typeof TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE>,
): TraceErasureRequestState {
  const at = event.occurredAt;
  return withReached({ state: { ...state, erasingStartedAt: earliest(state, at) }, at });
}

function applyTracesErased(
  state: TraceErasureRequestState,
  event: EventOf<typeof TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE>,
): TraceErasureRequestState {
  const at = event.occurredAt;
  const { projectId, owner, chunkIndex, erasedTraceCount } = event.data;
  const project = projectProgress(state.progress, projectId);
  const key = String(chunkIndex);
  const chunk = project.chunks[key] ?? { traceCount: erasedTraceCount, erasedBy: [] };
  if (chunk.erasedBy.includes(owner)) return state;
  const erasedChunk = withoutFailedOwner({
    chunk: { ...chunk, erasedBy: [...chunk.erasedBy, owner] },
    owner,
  });
  const updated = { ...project, chunks: { ...project.chunks, [key]: erasedChunk } };
  const progress = { ...state.progress, [projectId]: updated };
  return withReached({
    state: {
      ...state,
      erasingStartedAt: earliest(state, at),
      progress,
      erasedTraceCount: countErasedTraces(progress),
    },
    at,
  });
}

function applyFailed(
  state: TraceErasureRequestState,
  event: EventOf<typeof TRACE_ERASURE_FAILED_EVENT_TYPE>,
): TraceErasureRequestState {
  if (state.status === "done") return state;
  const { projectId, owner, chunkIndex, traceIds, reason } = event.data;
  const project = projectProgress(state.progress, projectId);
  const key = String(chunkIndex);
  const chunk = project.chunks[key] ?? { traceCount: traceIds.length, erasedBy: [] };
  if (chunk.erasedBy.includes(owner) || chunk.failure?.owners.includes(owner)) return state;
  const failure = {
    owners: [...(chunk.failure?.owners ?? []), owner],
    reason,
    traceIds: [...traceIds],
  };
  const at = event.occurredAt;
  // An owner that gave up had started, whether or not the started fact folded first.
  const reached = withReached({
    state: {
      ...state,
      erasingStartedAt: earliest(state, at),
      progress: {
        ...state.progress,
        [projectId]: { ...project, chunks: { ...project.chunks, [key]: { ...chunk, failure } } },
      },
    },
    at,
  });
  return {
    ...reached,
    timeline: withFailure(reached.timeline, {
      at,
      kind: "failed",
      projectId,
      owner,
      detail: reason,
    }),
  };
}

function applyRetried(
  state: TraceErasureRequestState,
  event: EventOf<typeof TRACE_ERASURE_RETRIED_EVENT_TYPE>,
): TraceErasureRequestState {
  if (state.status !== "failed") return state;
  const progress = (event.data.markings ?? []).reduce(
    withoutMarkingFailure,
    event.data.chunks.reduce(withoutFailure, state.progress),
  );
  const at = event.occurredAt;
  return withReached({
    state: { ...state, progress, timeline: [...state.timeline, { at, kind: "retried" }] },
    at,
  });
}

function applyCompleted(
  state: TraceErasureRequestState,
  event: EventOf<typeof TRACE_ERASURE_COMPLETED_EVENT_TYPE>,
): TraceErasureRequestState {
  if (state.status === "done") return state;
  const at = event.occurredAt;
  return {
    ...state,
    status: "done",
    finishedAt: at,
    erasedTraceCount: state.traceCount,
    timeline: withEntry(state.timeline, { at, kind: "done" }),
  };
}

function earliest({ erasingStartedAt }: TraceErasureRequestState, at: number): number {
  return Math.min(erasingStartedAt ?? at, at);
}

/** Clears one chunk's failure, as a retry that marks it again does. */
function withoutFailure(
  progress: ErasureProgress,
  { projectId, chunkIndex }: { projectId: string; chunkIndex: number },
): ErasureProgress {
  const project = progress[projectId];
  const key = String(chunkIndex);
  const chunk = project?.chunks[key];
  if (!project || !chunk) return progress;
  return {
    ...progress,
    [projectId]: { ...project, chunks: { ...project.chunks, [key]: { ...chunk, failure: null } } },
  };
}

/** Clears where one project's marking stopped, as a retry that goes on from there does. */
function withoutMarkingFailure(
  progress: ErasureProgress,
  { projectId }: { projectId: string },
): ErasureProgress {
  const project = progress[projectId];
  if (!project) return progress;
  return { ...progress, [projectId]: { ...project, markingFailure: null } };
}

function hasFailure(progress: ErasureProgress): boolean {
  return failedChunks({ progress }).length > 0 || failedMarkings({ progress }).length > 0;
}

/** Every project's traces are all marked: each chunk its count names is there. */
function isMarkingFinished(state: TraceErasureRequestState): boolean {
  if (state.projectIds.length === 0) return false;
  return state.projectIds.every((projectId) => {
    const project = state.progress[projectId];
    if (!project || project.chunkCount === null) return false;
    return Object.keys(project.chunks).length >= project.chunkCount;
  });
}

/** Every project of the request has all its chunks erased by every owner. */
export function isErasureComplete(state: TraceErasureRequestState): boolean {
  if (state.projectIds.length === 0) return false;
  return state.projectIds.every((projectId) => {
    const project = state.progress[projectId];
    return project !== undefined && isProjectErased(project);
  });
}

/** A failed chunk as the retry marks it again: where, its traces, and the owners that failed. */
type FailedErasureChunk = {
  projectId: string;
  traceIds: string[];
  chunk: { index: number; count?: number };
  owners: string[];
};

/** Every chunk some owner gave up on, in project then chunk order. */
export function failedChunks({ progress }: { progress: ErasureProgress }): FailedErasureChunk[] {
  const failed: FailedErasureChunk[] = [];
  for (const [projectId, project] of Object.entries(progress)) {
    for (const [key, chunk] of Object.entries(project.chunks)) {
      if (!chunk.failure || chunk.failure.owners.length === 0) continue;
      failed.push({
        projectId,
        traceIds: chunk.failure.traceIds,
        chunk: {
          index: Number(key),
          ...(project.chunkCount !== null && { count: project.chunkCount }),
        },
        owners: chunk.failure.owners,
      });
    }
  }
  return failed.toSorted(
    (a, b) => a.projectId.localeCompare(b.projectId) || a.chunk.index - b.chunk.index,
  );
}

/** Where each project's marking stopped, for a retry to go on from. */
export function failedMarkings({
  progress,
}: {
  progress: ErasureProgress;
}): TraceErasureMarkingCursor[] {
  return Object.entries(progress).flatMap(([projectId, { markingFailure }]) =>
    markingFailure ? [{ projectId, ...markingFailure }] : [],
  );
}

/** The number the next retry of this request carries: one more than the retries recorded. */
export function nextRetryNumber({ timeline }: { timeline: ErasureTimelineEntry[] }): number {
  return timeline.filter((entry) => entry.kind === "retried").length + 1;
}

/** What filing counted over every project, when each project's count was recorded. */
export type FiledTraceCount = { recorded: false } | { recorded: true; traceCount: number };

export function filedTraceCountOf(
  state: Pick<TraceErasureRequestState, "projectIds" | "progress">,
): FiledTraceCount {
  let traceCount = 0;
  for (const projectId of state.projectIds) {
    const filed = state.progress[projectId]?.filed;
    if (!filed) return { recorded: false };
    traceCount += filed.traceCount;
  }
  return { recorded: true, traceCount };
}

/** The traces one project marked in the chunks before `beforeChunk` that the record has seen. */
export function markedTraceCountOf({
  state,
  projectId,
  beforeChunk,
}: {
  state: Pick<TraceErasureRequestState, "progress">;
  projectId: string;
  beforeChunk: number;
}): number {
  const chunks = state.progress[projectId]?.chunks ?? {};
  return Object.entries(chunks)
    .filter(([index]) => Number(index) < beforeChunk)
    .reduce((sum, [, chunk]) => sum + chunk.traceCount, 0);
}

export function erasureProgressPercent(state: TraceErasureRequestState): number {
  if (state.status === "done") return 100;
  if (state.traceCount === 0) return 0;
  return Math.min(99, Math.floor((state.erasedTraceCount / state.traceCount) * 100));
}

function isProjectErased(project: ErasureProjectProgress): boolean {
  if (project.chunkCount === null) return false;
  for (let index = 0; index < project.chunkCount; index++) {
    const chunk = project.chunks[String(index)];
    if (!chunk || !TRACE_ERASURE_OWNERS.every((owner) => chunk.erasedBy.includes(owner))) {
      return false;
    }
  }
  return true;
}

function countMarkedTraces(progress: ErasureProgress): number {
  return Object.values(progress)
    .flatMap((project) => Object.values(project.chunks))
    .reduce((sum, chunk) => sum + chunk.traceCount, 0);
}

function countErasedTraces(progress: ErasureProgress): number {
  let total = 0;
  for (const project of Object.values(progress)) {
    for (const chunk of Object.values(project.chunks)) {
      if (TRACE_ERASURE_OWNERS.every((owner) => chunk.erasedBy.includes(owner))) {
        total += chunk.traceCount;
      }
    }
  }
  return total;
}

function withoutFailedOwner({
  chunk,
  owner,
}: {
  chunk: ErasureChunkProgress;
  owner: string;
}): ErasureChunkProgress {
  if (!chunk.failure) return chunk;
  const owners = chunk.failure.owners.filter((failed) => failed !== owner);
  return { ...chunk, failure: owners.length === 0 ? null : { ...chunk.failure, owners } };
}

/** One failure line per project between retries, so a chunk that fails twice logs once. */
function withFailure(
  timeline: ErasureTimelineEntry[],
  entry: ErasureTimelineEntry,
): ErasureTimelineEntry[] {
  for (let index = timeline.length - 1; index >= 0; index--) {
    const existing = timeline[index];
    if (existing?.kind === "retried") break;
    if (
      existing?.kind === "failed" &&
      existing.projectId === entry.projectId &&
      existing.owner === entry.owner
    ) {
      return timeline;
    }
  }
  return [...timeline, entry];
}

function projectProgress(progress: ErasureProgress, projectId: string): ErasureProjectProgress {
  return progress[projectId] ?? { chunkCount: null, chunks: {}, erasedLogged: false };
}

/** Each status change is logged once; a repeated fact leaves the timeline as it was. */
function withEntry(
  timeline: ErasureTimelineEntry[],
  entry: ErasureTimelineEntry,
): ErasureTimelineEntry[] {
  if (timeline.some((existing) => existing.kind === entry.kind)) return timeline;
  return [...timeline, entry];
}

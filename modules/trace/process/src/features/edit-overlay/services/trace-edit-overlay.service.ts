import { ValidationError } from "@langwatch/handled-error";
import type { Instant } from "@langwatch/time";
import {
  emptyTraceEditOverlayPatch,
  encodeSpanIOFromEditedText,
  parseTraceEditOverlayPatch,
  patchHasAnyEdit,
  TraceEditChangedMeanwhileError,
  type TraceEditOverlayDto,
  type TraceEditOverlayPatch,
  type TraceEditSpanPatch,
  traceEditOverlayPatchSchema,
} from "@langwatch/trace-contract";

import {
  type TraceEditOverlayRepository,
  type TraceEditOverlayRow,
} from "../repositories/trace-edit-overlay.repository.ts";

/**
 * The fields a suggestion can correct, on the trace itself or on one of its spans: the two that
 * hold a captured value a reviewer reads and can rewrite as text.
 */
type TraceEditIOField = "input" | "output";

/**
 * The version a caller read before deciding on a write: its `updatedAt`, or null when it read
 * none. A write given one is refused when the correction was saved again since.
 */
type AsRead = Readonly<{ asRead?: Instant | null }>;

/**
 * What is stored for a trace, with the version a write is checked against. `isUnreadable`: a
 * correction is stored that this build cannot interpret, so `overlay` is null.
 */
export type TraceEditStored = Readonly<{
  overlay: TraceEditOverlayDto | null;
  asRead: Instant | null;
  isUnreadable: boolean;
}>;

/**
 * What taking a corrected field back off did: nothing to take off, the whole correction gone,
 * or what remains.
 */
export type TraceEditRemoval =
  | Readonly<{ outcome: "absent" }>
  | Readonly<{ outcome: "cleared" }>
  | Readonly<{ outcome: "updated"; overlay: TraceEditOverlayDto }>;

/** Asked before a change to a stored correction is written; it throws to refuse the change. */
export type TraceEditCheck = (
  change: Readonly<{ stored: TraceEditOverlayPatch; next: TraceEditOverlayPatch }>,
) => Promise<void>;

/**
 * Reviewer corrections for a trace: read, replace, merge and remove. At most one correction per
 * trace, so every write is an upsert with `updatedBy` set to the current editor; a stored patch
 * this build cannot interpret reads as no correction, since a bad row must not fail a trace read.
 */
export class TraceEditOverlayService {
  private constructor(private readonly repository: TraceEditOverlayRepository) {}

  static create(repository: TraceEditOverlayRepository): TraceEditOverlayService {
    return new TraceEditOverlayService(repository);
  }

  async findByTraceId(target: {
    projectId: string;
    traceId: string;
  }): Promise<TraceEditOverlayDto | null> {
    const { overlay } = await this.readStored(target);

    return overlay;
  }

  /** The stored correction as a write must read it: one that no longer parses is still there. */
  async readStored({
    projectId,
    traceId,
  }: {
    projectId: string;
    traceId: string;
  }): Promise<TraceEditStored> {
    const row = await this.repository.findByProjectAndTrace({
      projectId,
      traceId,
    });
    if (!row) {
      return { overlay: null, asRead: null, isUnreadable: false };
    }

    const patch = parseTraceEditOverlayPatch(row.patch);

    return {
      overlay: patch ? toDto({ row, patch }) : null,
      asRead: row.updatedAt,
      isUnreadable: patch === null,
    };
  }

  /**
   * Corrections for a page of traces, keyed by trace id. Traces without a
   * correction, and rows whose patch no longer parses, are simply absent.
   */
  async getPatchesByTraceIds({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: string[];
  }): Promise<Map<string, TraceEditOverlayPatch>> {
    const rows = await this.repository.findAllByProjectAndTraces({
      projectId,
      traceIds,
    });
    const patches = new Map<string, TraceEditOverlayPatch>();
    for (const row of rows) {
      const patch = parseTraceEditOverlayPatch(row.patch);
      if (patch) {
        patches.set(row.traceId, patch);
      }
    }

    return patches;
  }

  async upsert({
    projectId,
    traceId,
    patch,
    userId,
    asRead,
  }: {
    projectId: string;
    traceId: string;
    patch: unknown;
    userId: string | null;
  } & AsRead): Promise<TraceEditOverlayDto> {
    const parsed = traceEditOverlayPatchSchema.safeParse(patch);
    if (!parsed.success) {
      throw ValidationError.fromZodError(parsed.error);
    }

    if (!patchHasAnyEdit(parsed.data)) {
      throw new ValidationError("A trace correction must change something.");
    }

    // Which of two entries counts would depend on the reader.
    const spanIds = new Set(parsed.data.spans.map((span) => span.spanId));
    if (spanIds.size !== parsed.data.spans.length) {
      throw new ValidationError("A trace correction can name each span only once.");
    }

    const write = { projectId, traceId, patch: parsed.data, userId };
    const row =
      asRead === undefined
        ? await this.repository.upsert(write)
        : await this.repository.upsertIfUnchanged({ ...write, updatedAt: asRead });

    return toDto({ row, patch: parsed.data });
  }

  /**
   * Records a corrected trace input or output without disturbing the rest of the correction, which
   * is what a suggestion on the trace's own field writes: the annotation stays the record of who
   * suggested what, the correction stays the current corrected truth for the whole trace.
   */
  async mergeTraceIOEdit({
    projectId,
    traceId,
    field,
    value,
    userId,
    asRead,
    check,
  }: {
    projectId: string;
    traceId: string;
    field: TraceEditIOField;
    value: string;
    userId: string | null;
    check?: TraceEditCheck;
  } & AsRead): Promise<TraceEditOverlayDto> {
    const current = await this.currentPatch({ projectId, traceId });

    const merged: TraceEditOverlayPatch = {
      ...current,
      trace: { ...current.trace, [field]: { value } },
    };
    if (patchHasAnyEdit(current)) await check?.({ stored: current, next: merged });

    return this.upsert({ projectId, traceId, patch: merged, userId, asRead });
  }

  /**
   * Takes a corrected trace input or output back off, leaving every other edit in place: only that
   * field's proposal is withdrawn, not span renames or deletions made elsewhere. When it was the
   * only edit the row goes with it, so withdrawal returns the trace to uncorrected.
   */
  async removeTraceIOEdit({
    projectId,
    traceId,
    field,
    userId,
    asRead,
    check,
  }: {
    projectId: string;
    traceId: string;
    field: TraceEditIOField;
    userId: string | null;
    check?: TraceEditCheck;
  } & AsRead): Promise<TraceEditRemoval> {
    const existing = await this.repository.findByProjectAndTrace({
      projectId,
      traceId,
    });
    if (!existing) {
      return { outcome: "absent" };
    }

    const current = parseTraceEditOverlayPatch(existing.patch);
    if (!current?.trace?.[field]) {
      return { outcome: "absent" };
    }

    const { [field]: _removed, ...remainingTraceEdits } = current.trace;
    const hasRemainingTraceEdits = Object.values(remainingTraceEdits).some(
      (value) => value !== undefined,
    );
    const next: TraceEditOverlayPatch = {
      ...current,
      ...(hasRemainingTraceEdits ? { trace: remainingTraceEdits } : { trace: void 0 }),
    };

    if (!patchHasAnyEdit(next)) {
      await this.clear({ projectId, traceId, asRead });

      return { outcome: "cleared" };
    }
    await check?.({ stored: current, next });

    return {
      outcome: "updated",
      overlay: await this.upsert({ projectId, traceId, patch: next, userId, asRead }),
    };
  }

  /**
   * Records a corrected span field without disturbing the rest of the correction. Text is encoded
   * with the same encoder the drawer uses, so a typed transcript round-trips as a transcript; a
   * value the correction already holds is the original the encoding reads.
   */
  async mergeSpanFieldEdit({
    projectId,
    traceId,
    spanId,
    field,
    text,
    userId,
    asRead,
    check,
  }: {
    projectId: string;
    traceId: string;
    spanId: string;
    field: TraceEditIOField;
    text: string;
    userId: string | null;
    check?: TraceEditCheck;
  } & AsRead): Promise<TraceEditOverlayDto> {
    const current = await this.currentPatch({ projectId, traceId });
    const existingSpan = current.spans.find((span) => span.spanId === spanId);

    const edited: TraceEditSpanPatch = {
      ...(existingSpan ?? { spanId }),
      [field]: encodeSpanIOFromEditedText({
        text,
        original: existingSpan?.[field] ?? null,
      }),
    };
    const merged: TraceEditOverlayPatch = {
      ...current,
      spans: existingSpan
        ? current.spans.map((span) => (span.spanId === spanId ? edited : span))
        : [...current.spans, edited],
    };
    if (patchHasAnyEdit(current)) await check?.({ stored: current, next: merged });

    return this.upsert({ projectId, traceId, patch: merged, userId, asRead });
  }

  /**
   * Takes a corrected span field back off, leaving every other edit in place. A span left with no
   * corrected field goes with it, and a correction left with no edits returns the trace to
   * uncorrected, so a withdrawn suggestion never leaves an inert row behind.
   */
  async removeSpanFieldEdit({
    projectId,
    traceId,
    spanId,
    field,
    userId,
    asRead,
    check,
  }: {
    projectId: string;
    traceId: string;
    spanId: string;
    field: TraceEditIOField;
    userId: string | null;
    check?: TraceEditCheck;
  } & AsRead): Promise<TraceEditRemoval> {
    const existing = await this.repository.findByProjectAndTrace({
      projectId,
      traceId,
    });
    if (!existing) {
      return { outcome: "absent" };
    }

    const current = parseTraceEditOverlayPatch(existing.patch);
    const existingSpan = current?.spans.find((span) => span.spanId === spanId);
    if (!current || existingSpan?.[field] === undefined) {
      return { outcome: "absent" };
    }

    const { [field]: _removed, ...remainingSpanEdits } = existingSpan;
    const spanKeepsEdits = Object.entries(remainingSpanEdits).some(
      ([key, value]) => key !== "spanId" && value !== undefined,
    );
    const next: TraceEditOverlayPatch = {
      ...current,
      spans: spanKeepsEdits
        ? current.spans.map((span) =>
            span.spanId === spanId ? (remainingSpanEdits as TraceEditSpanPatch) : span,
          )
        : current.spans.filter((span) => span.spanId !== spanId),
    };

    if (!patchHasAnyEdit(next)) {
      await this.clear({ projectId, traceId, asRead });

      return { outcome: "cleared" };
    }
    await check?.({ stored: current, next });

    return {
      outcome: "updated",
      overlay: await this.upsert({ projectId, traceId, patch: next, userId, asRead }),
    };
  }

  async delete({ projectId, traceId }: { projectId: string; traceId: string }): Promise<void> {
    await this.repository.delete({ projectId, traceId });
  }

  /**
   * Removes a correction as it was read; refused when someone else saved it since. One already
   * gone is what the caller asked for, so it succeeds without removing anything.
   */
  async deleteAsRead({
    projectId,
    overlay,
  }: {
    projectId: string;
    overlay: Pick<TraceEditOverlayDto, "traceId" | "updatedAt">;
  }): Promise<void> {
    const removed = await this.repository.deleteIfUnchanged({
      projectId,
      traceId: overlay.traceId,
      updatedAt: overlay.updatedAt,
    });
    if (removed) return;

    const current = await this.repository.findByProjectAndTrace({
      projectId,
      traceId: overlay.traceId,
    });
    if (current) throw new TraceEditChangedMeanwhileError();
  }

  /** Removes the row a withdrawn field left empty, only as it was read when that is given. */
  private async clear({
    projectId,
    traceId,
    asRead,
  }: { projectId: string; traceId: string } & AsRead): Promise<void> {
    if (asRead === undefined) {
      await this.repository.delete({ projectId, traceId });
      return;
    }

    if (asRead === null) throw new TraceEditChangedMeanwhileError();
    await this.deleteAsRead({ projectId, overlay: { traceId, updatedAt: asRead } });
  }

  /**
   * The trace's correction as a patch this build can merge onto. A row it
   * cannot interpret is replaced wholesale rather than merged into, the same way
   * it reads as no correction everywhere else.
   */
  private async currentPatch({
    projectId,
    traceId,
  }: {
    projectId: string;
    traceId: string;
  }): Promise<TraceEditOverlayPatch> {
    const existing = await this.repository.findByProjectAndTrace({
      projectId,
      traceId,
    });
    if (!existing) {
      return emptyTraceEditOverlayPatch();
    }

    return parseTraceEditOverlayPatch(existing.patch) ?? emptyTraceEditOverlayPatch();
  }
}

function toDto({
  row,
  patch,
}: {
  row: TraceEditOverlayRow;
  patch: TraceEditOverlayPatch;
}): TraceEditOverlayDto {
  return {
    traceId: row.traceId,
    patch,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

import {
  insightActedKindSchema,
  insightActionSchema,
  insightAudienceSchema,
  type InsightBoard,
  insightDraftSchema,
  type InsightEntry,
  insightFiledViaSchema,
  type InsightRecord,
  type InsightReplay,
  insightReplaySchema,
  insightToneSchema,
  insightTurnSourceSchema,
} from "@langwatch/insight-contract";
import type { Prisma } from "@langwatch/prisma-client/generated";
import { z } from "zod";

import type { InsightReaderState } from "../../eventing/insight-reader.projection.ts";

export type InsightRow = Prisma.InsightProjectionGetPayload<object>;
export type InsightReaderRow = Prisma.InsightReaderProjectionGetPayload<object>;

/** The pointer's four columns: a board with its name, and a widget only with both of its own. */
function boardField(insight: InsightRow): Pick<InsightEntry, "board"> {
  if (insight.boardId === null || insight.boardName === null) return { board: null };
  const widget =
    insight.widgetId !== null && insight.widgetName !== null
      ? { id: insight.widgetId, name: insight.widgetName }
      : null;
  return { board: { id: insight.boardId, name: insight.boardName, widget } };
}

function isJsonObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The window's columns and the JSON beside them; no window unless all three columns are set. */
function replayField(insight: InsightRow): Pick<InsightEntry, "replay"> {
  const { replayStart, replayEnd, replayGranularitySeconds } = insight;
  if (replayStart === null || replayEnd === null || replayGranularitySeconds === null) {
    return { replay: null };
  }
  const replay = insightReplaySchema.parse({
    period: null,
    parameters: {},
    ...(isJsonObject(insight.replayContext) ? insight.replayContext : {}),
    start: replayStart,
    end: replayEnd,
    granularitySeconds: replayGranularitySeconds,
  });
  return { replay };
}

const storedActionsSchema = z.array(insightActionSchema);

/** A row folded before the columns existed holds NULL in both: no action and no draft. */
function cardFields(insight: InsightRow): Pick<InsightEntry, "actions" | "draft"> {
  return {
    actions: insight.actions === null ? [] : storedActionsSchema.parse(insight.actions),
    draft: insight.draft === null ? null : insightDraftSchema.parse(insight.draft),
  };
}

/** NULL on a row folded before the column existed, or filed from a turn with no source. */
function turnSourceField(insight: InsightRow): Pick<InsightEntry, "turnSource"> {
  return {
    turnSource:
      insight.turnSource === null ? null : insightTurnSourceSchema.parse(insight.turnSource),
  };
}

type BoardColumns = Pick<InsightRow, "boardId" | "boardName" | "widgetId" | "widgetName">;

/** The pointer as the four columns that hold it. */
export function boardColumns(board: InsightBoard | null): BoardColumns {
  return {
    boardId: board?.id ?? null,
    boardName: board?.name ?? null,
    widgetId: board?.widget?.id ?? null,
    widgetName: board?.widget?.name ?? null,
  };
}

type ReplayContext = Pick<InsightReplay, "period" | "parameters" | "yLabel" | "xLabel">;

type ReplayColumns = Pick<InsightRow, "replayStart" | "replayEnd" | "replayGranularitySeconds"> & {
  replayContext: ReplayContext | null;
};

/** The JSON beside the window: the values in force, and the chart's titles when it has any. */
function replayContextOf({ period, parameters, yLabel, xLabel }: InsightReplay): ReplayContext {
  return {
    period,
    parameters,
    ...(yLabel ? { yLabel } : {}),
    ...(xLabel ? { xLabel } : {}),
  };
}

/**
 * The window as its three columns, with the values in force and the chart's titles as the JSON
 * beside them: a title is a key in that JSON, so it needs no column of its own.
 */
export function replayColumns(replay: InsightReplay | null): ReplayColumns {
  return {
    replayStart: replay?.start ?? null,
    replayEnd: replay?.end ?? null,
    replayGranularitySeconds: replay?.granularitySeconds ?? null,
    replayContext: replay ? replayContextOf(replay) : null,
  };
}

/**
 * `tone`, `filedVia` and `audience` are TEXT, so the read narrows them back; an unknown one
 * refuses loudly. A team row is nobody's; a person row with no owner column is its filer's.
 */
export function insightEntryFromRows({
  insight,
  reader,
}: {
  insight: InsightRow;
  reader: InsightReaderRow | undefined;
}): InsightEntry {
  const audience = insightAudienceSchema.parse(insight.audience);
  return {
    id: insight.id,
    title: insight.title,
    body: insight.body,
    tone: insightToneSchema.parse(insight.tone),
    topic: insight.topic,
    validDays: insight.validDays,
    lwql: insight.lwql,
    ...replayField(insight),
    source:
      insight.sourceConversationId !== null && insight.sourceMessageId !== null
        ? { conversationId: insight.sourceConversationId, messageId: insight.sourceMessageId }
        : null,
    ...turnSourceField(insight),
    ...boardField(insight),
    filedVia: insightFiledViaSchema.parse(insight.filedVia),
    audience,
    ownerUserId: audience === "team" ? null : (insight.ownerUserId ?? insight.filedByUserId),
    filedByUserId: insight.filedByUserId,
    findingKey: insight.findingKey,
    ...cardFields(insight),
    filedAt: insight.filedAt,
    renewedAt: insight.renewedAt,
    seenAt: reader?.seenAt ?? null,
    archivedAt: reader?.archivedAt ?? null,
    keptAt: reader?.keptAt ?? null,
    postponedUntil: reader?.postponedUntil ?? null,
  };
}

/** The insight with nobody's state on it, for a read that stands for no person. */
export function insightRecordFromRow(insight: InsightRow): InsightRecord {
  const {
    seenAt: _seenAt,
    archivedAt: _archivedAt,
    keptAt: _keptAt,
    postponedUntil: _postponedUntil,
    ...record
  } = insightEntryFromRows({ insight, reader: undefined });
  return record;
}

/** `actionKind` is TEXT, so the read narrows it back; NULL on a row of a reader who never acted. */
export function insightReaderStateFromRow(row: InsightReaderRow): InsightReaderState {
  return {
    seenAt: row.seenAt,
    archivedAt: row.archivedAt,
    keptAt: row.keptAt,
    postponedUntil: row.postponedUntil,
    postponedAt: row.postponedAt,
    actedAt: row.actedAt,
    actionKind: row.actionKind === null ? null : insightActedKindSchema.parse(row.actionKind),
    actionId: row.actionId,
  };
}

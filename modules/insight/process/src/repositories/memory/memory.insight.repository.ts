import {
  type InsightEntry,
  InsightNotFoundError,
  type InsightRecord,
  type InsightTurnSource,
} from "@langwatch/insight-contract";

import type { InsightState } from "../../eventing/insight.projection.ts";
import { insightTurnSourceKey } from "../../rules/insight-turn-source-key.rules.ts";
import type {
  InsightMemberState,
  InsightRepository,
  InsightTeamReaders,
} from "../insight.repository.ts";
import { InsightMemoryStore } from "./insight-memory.store.ts";

/** As the Postgres read narrows: a team row is nobody's, a person row with no owner its filer's. */
function ownerOf(state: InsightState): string | null {
  return state.audience === "team" ? null : (state.ownerUserId ?? state.filedByUserId);
}

/** The memory twin of `PrismaInsightRepository`, joining the same two row sets. */
export class MemoryInsightRepository implements InsightRepository {
  private constructor(private readonly rows: InsightMemoryStore) {}

  static create({ rows }: { rows: InsightMemoryStore }): MemoryInsightRepository {
    return new MemoryInsightRepository(rows);
  }

  async findForReader({
    projectId,
    userId,
    limit,
  }: {
    projectId: string;
    userId: string;
    limit: number;
  }): Promise<InsightEntry[]> {
    return this.newest({
      projectId,
      limit,
      matches: (record) => record.ownerUserId === userId,
    }).map((record) => this.entry({ projectId, record, userId }));
  }

  async getForReader({
    projectId,
    insightId,
    userId,
  }: {
    projectId: string;
    insightId: string;
    userId: string;
  }): Promise<InsightEntry> {
    const record = this.record({ projectId, insightId });
    const readable = record?.audience === "team" || record?.ownerUserId === userId;
    if (!record || !readable) throw new InsightNotFoundError(insightId);
    return this.entry({ projectId, record, userId });
  }

  async findTeamForReader({
    projectId,
    userId,
    limit,
  }: {
    projectId: string;
    userId: string;
    limit: number;
  }): Promise<InsightEntry[]> {
    return this.newest({ projectId, limit, matches: (record) => record.audience === "team" }).map(
      (record) => this.entry({ projectId, record, userId }),
    );
  }

  async findTeamReaders({
    projectId,
    insightIds,
    turnSource,
    limit,
  }: {
    projectId: string;
    insightIds?: readonly string[];
    turnSource?: InsightTurnSource;
    limit: number;
  }): Promise<InsightTeamReaders[]> {
    const sourceKey = turnSource && insightTurnSourceKey(turnSource);
    return this.newest({
      projectId,
      limit,
      matches: (record) =>
        record.audience === "team" &&
        (insightIds === undefined || insightIds.includes(record.id)) &&
        (sourceKey === undefined || this.sourceKeyOf(record) === sourceKey),
    }).map((record) => ({
      insightId: record.id,
      members: this.members({ projectId, insightId: record.id }),
    }));
  }

  async findTeamBySource({
    projectId,
    turnSource,
  }: {
    projectId: string;
    turnSource: InsightTurnSource;
  }): Promise<InsightRecord[]> {
    const sourceKey = insightTurnSourceKey(turnSource);
    return this.newest({
      projectId,
      limit: Number.POSITIVE_INFINITY,
      matches: (record) => record.audience === "team" && this.sourceKeyOf(record) === sourceKey,
    });
  }

  private sourceKeyOf(record: InsightRecord): string | null {
    return record.turnSource === null ? null : insightTurnSourceKey(record.turnSource);
  }

  private newest({
    projectId,
    limit,
    matches,
  }: {
    projectId: string;
    limit: number;
    matches: (record: InsightRecord) => boolean;
  }): InsightRecord[] {
    const prefix = `${projectId}:`;
    return [...this.rows.insights.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => this.record({ projectId, insightId: key.slice(prefix.length) }))
      .filter((record): record is InsightRecord => record !== undefined && matches(record))
      .toSorted((a, b) => b.filedAt - a.filedAt)
      .slice(0, limit);
  }

  private record({
    projectId,
    insightId,
  }: {
    projectId: string;
    insightId: string;
  }): InsightRecord | undefined {
    const state = this.rows.insights.get(
      InsightMemoryStore.insightKey({ projectId, insightId }),
    )?.state;
    return state && { id: insightId, ...state, ownerUserId: ownerOf(state) };
  }

  private entry({
    projectId,
    record,
    userId,
  }: {
    projectId: string;
    record: InsightRecord;
    userId: string;
  }): InsightEntry {
    const reader = this.rows.readers.get(
      InsightMemoryStore.readerKey({ projectId, insightId: record.id, userId }),
    )?.state;
    return {
      ...record,
      seenAt: reader?.seenAt ?? null,
      archivedAt: reader?.archivedAt ?? null,
      keptAt: reader?.keptAt ?? null,
      postponedUntil: reader?.postponedUntil ?? null,
    };
  }

  private members({
    projectId,
    insightId,
  }: {
    projectId: string;
    insightId: string;
  }): InsightMemberState[] {
    const prefix = InsightMemoryStore.readerKey({ projectId, insightId, userId: "" });
    return [...this.rows.readers.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, reader]) => ({ userId: key.slice(prefix.length), ...reader.state }))
      .toSorted((a, b) => (a.userId < b.userId ? -1 : Number(a.userId > b.userId)));
  }
}

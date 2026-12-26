import type { InsightEntry, InsightRecord, InsightTurnSource } from "@langwatch/insight-contract";

import type { InsightReaderState } from "../eventing/insight-reader.projection.ts";

/** One member's own state on a team insight. */
export interface InsightMemberState extends InsightReaderState {
  readonly userId: string;
}

/** A team insight and every member who did something on it; one who did nothing is absent. */
export interface InsightTeamReaders {
  readonly insightId: string;
  readonly members: InsightMemberState[];
}

/**
 * Reads over the two insight projections. A personal insight is read by its owner and nobody
 * else; a team insight by every reader of its project, each with their own state, and in no
 * personal feed (ADR-006, decisions 1, 4 and 11).
 */
export interface InsightRepository {
  /** The newest personal insights the reader owns in the project, each with their own state. */
  findForReader(input: {
    projectId: string;
    userId: string;
    limit: number;
  }): Promise<InsightEntry[]>;
  /**
   * One insight the reader may read, their own or the project's team insight, with their state.
   * Throws `InsightNotFoundError` for an id no insight has and for another person's insight alike.
   */
  getForReader(input: {
    projectId: string;
    insightId: string;
    userId: string;
  }): Promise<InsightEntry>;
  /** The project's newest team insights, each with the reader's own state. */
  findTeamForReader(input: {
    projectId: string;
    userId: string;
    limit: number;
  }): Promise<InsightEntry[]>;
  /**
   * The project's newest team insights the filters match, each with every member's own state.
   * A personal insight, or another project's, is left out like an id no insight has.
   */
  findTeamReaders(input: {
    projectId: string;
    insightIds?: readonly string[];
    turnSource?: InsightTurnSource;
    limit: number;
  }): Promise<InsightTeamReaders[]>;
  /** The project's team insights filed from this turn source, kind and ref matched exactly. */
  findTeamBySource(input: {
    projectId: string;
    turnSource: InsightTurnSource;
  }): Promise<InsightRecord[]>;
}

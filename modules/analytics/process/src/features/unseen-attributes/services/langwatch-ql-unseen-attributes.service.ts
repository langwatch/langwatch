import { type Instant, nowInstant } from "@langwatch/time";

import {
  clickHouseSqlParser,
  type LangWatchQLParser,
} from "../../../rules/langwatch-ql-parser.rules.ts";
import type { AnalyticsAttributeKeysRepository } from "../repositories/analytics-attribute-keys.repository.ts";
import { literalAttributeReads } from "../rules/langwatch-ql-attribute-reads.rules.ts";
import { emptyingKeysOf } from "../rules/langwatch-ql-emptying-keys.rules.ts";

/** Rows stamped ahead of the clock still count: the views would serve them. */
const CLOCK_AHEAD = { hours: 24 } as const;
/** More keys than any widget reads; past it the statement is not judged. */
const MAX_KEYS = 100;

type UnseenAttributesDependencies = Readonly<{
  attributeKeys: AnalyticsAttributeKeysRepository;
  parser?: LangWatchQLParser;
}>;

/** Finds the attribute keys the project no longer sends whose absence empties a statement. */
export class LangWatchQLUnseenAttributesService {
  static create({
    attributeKeys,
    parser = clickHouseSqlParser,
  }: UnseenAttributesDependencies): LangWatchQLUnseenAttributesService {
    return new LangWatchQLUnseenAttributesService(attributeKeys, parser);
  }

  private constructor(
    private readonly attributeKeys: AnalyticsAttributeKeysRepository,
    private readonly parser: LangWatchQLParser,
  ) {}

  /**
   * The unseen keys a filter requires, and those behind all that is shown when every one of them
   * is unseen. Empty on any doubt. A key read from two maps is unseen only when neither carries it.
   */
  async findUnseen(input: { projectId: string; sql: string; since: Instant }): Promise<string[]> {
    const parsed = this.parser.parse(input.sql);
    if (!parsed.ok) return [];
    const maps = literalAttributeReads(parsed.statements);
    const keys = [...new Set(maps.flatMap((read) => read.keys))];
    if (keys.length === 0 || keys.length > MAX_KEYS) return [];
    const { required, shown } = emptyingKeysOf(parsed.statements);
    if (required.length === 0 && shown.length === 0) return [];

    const carried = await this.attributeKeys.findCarriedKeys({
      projectId: input.projectId,
      maps,
      since: input.since,
      until: nowInstant().add(CLOCK_AHEAD),
    });
    const judged = new Map(carried.map((read) => [read.map, new Set(read.keys)]));
    if (maps.some(({ map }) => !judged.has(map))) return [];
    const seen = new Set(
      maps.flatMap(({ map, keys: asked }) => asked.filter((key) => judged.get(map)?.has(key))),
    );
    const isAllUnseen = shown.every((key) => !seen.has(key));
    const emptying = new Set([...required, ...(isAllUnseen ? shown : [])]);
    return keys.filter((key) => emptying.has(key) && !seen.has(key));
  }
}

/**
 * Redacts a batch of a project whose rule reads around patterns: what the model or the local rule
 * finds is masked, and the stretches read are billed. It never asks Presidio or Google DLP.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import type { PiiReadAround } from "@langwatch/data-privacy-contract";
import { formatPiiMarker, redactionMarkerRanges } from "@langwatch/redaction";
import { findStrictOnlyIds, subtractProtectedRanges } from "@langwatch/redaction/pii";

import { overlappingIn } from "../rules/covering-ranges.rules.ts";
import { readEscapedLineBreaks } from "../rules/escaped-line-breaks.rules.ts";
import {
  mergeOverlapping,
  NAME_AND_PLACE_ENTITIES,
  type PresidioFinding,
} from "../rules/pii-analysis.rules.ts";
import { readEscapedCharacters } from "../rules/pii-escaped-letters.rules.ts";
import { batchCharactersOf } from "../rules/pii-redaction-model.rules.ts";
import { maskRanges } from "../rules/pii-redaction-split.rules.ts";
import { spendRecordsOf } from "../rules/pii-span-calls.rules.ts";
import type { PiiReadAroundCountService } from "./pii-read-around-count.service.ts";
import type { PiiReadAroundService, ReadAroundResult } from "./pii-read-around.service.ts";
import type { PiiRedactionSpendService } from "./pii-redaction-spend.service.ts";
import type { PiiStretchModelService } from "./pii-stretch-model.service.ts";

type ReadAroundItem = Readonly<{
  text: string;
  /** A model, provider or tool name, in which nothing is a person or a place. */
  isNameExempt: boolean;
  recordKey?: string | undefined;
}>;

type ReadAroundBatch = Readonly<{
  items: readonly ReadAroundItem[];
  projectId: string;
  patterns: PiiReadAround["patterns"];
}>;

type RedactionDependencies = Readonly<{
  finder: Pick<PiiReadAroundService, "findPersonalData">;
  counts: Pick<PiiReadAroundCountService, "count">;
  model: Pick<PiiStretchModelService, "countRefused" | "countUnsent" | "routingOf">;
  spend: Pick<PiiRedactionSpendService, "countUnusedAnswer" | "record">;
}>;

type ModelRouting = Extract<
  Awaited<ReturnType<PiiStretchModelService["routingOf"]>>,
  { kind: "model" }
>;

const UNSENT_OUTCOMES = { over_limit: "daily_limit", unavailable: "daily_spend_unread" } as const;

export class PiiReadAroundRedactionService {
  static create(deps: RedactionDependencies): PiiReadAroundRedactionService {
    return new PiiReadAroundRedactionService(deps);
  }

  private constructor(private readonly deps: RedactionDependencies) {}

  /** Each item's text masked, or null where nothing was found; `recordKey` is all items' own. */
  async clear({
    items,
    projectId,
    patterns,
    entities,
    recordKey,
  }: ReadAroundBatch &
    Readonly<{
      entities?: readonly string[] | undefined;
      recordKey?: string | undefined;
    }>): Promise<(string | null)[]> {
    const texts = items.map(({ text }) => text);
    const routing = await this.deps.model.routingOf({ projectId });
    const organizationId = routing.kind === "model" ? routing.organizationId : undefined;
    const result = await this.deps.finder.findPersonalData({
      organizationId,
      projectId,
      entities,
      texts,
      isNameExempt: items.map((item) => item.isNameExempt),
      patterns,
      onLateAnswer: (callMs) => {
        if (routing.kind !== "model") return;
        const { priced } = routing;
        const call = { projectId, texts: [], callDurationsMs: [callMs], priced };
        this.deps.spend.countUnusedAnswer({ ...call, organizationId: routing.organizationId });
      },
    });
    if (routing.kind === "model") {
      await this.#account({ items, projectId, routing, result, recordKey });
    } else if (routing.refusal) {
      const stretches = [...result.billed.flat(), ...result.unanswered];
      const sizes = { texts: stretches.length, characters: batchCharactersOf(stretches) };
      this.deps.model.countRefused({ refusal: routing.refusal, projectId, ...sizes });
    }
    return items.map((item, index) => {
      const masked = maskedText({ item, findings: result.findings[index] ?? [] });
      return masked === item.text ? null : masked;
    });
  }

  /** What `clear` would read of the batch, as numbers; never throws and nothing waits for it. */
  count({ items, projectId, patterns }: ReadAroundBatch): void {
    void this.deps.counts.count({ projectId, texts: items.map(({ text }) => text), patterns });
  }

  /** Bills each record for its stretches the model answered, kept answers included. */
  async #account({
    items,
    projectId,
    routing: { organizationId, priced },
    result: { source, billed, unanswered, sentCharacters, callDurationsMs },
    recordKey,
  }: {
    items: readonly ReadAroundItem[];
    projectId: string;
    routing: ModelRouting;
    result: ReadAroundResult;
    recordKey: string | undefined;
  }): Promise<void> {
    const texts = billed.flat();
    const sizeOf = (stretches: readonly string[]) => ({
      organizationId,
      projectId,
      texts: stretches.length,
      characters: batchCharactersOf(stretches),
    });
    if (source === "over_limit" || source === "unavailable") {
      const outcome = UNSENT_OUTCOMES[source];
      this.deps.model.countUnsent({ ...sizeOf(unanswered), outcome });
    } else if (source === "model" && sentCharacters === 0) {
      this.deps.model.countUnsent({ ...sizeOf(texts), outcome: "held" });
    }
    if (texts.length === 0) {
      if (callDurationsMs.length === 0) return;
      const calls = { organizationId, projectId, texts, callDurationsMs, priced };
      return this.deps.spend.countUnusedAnswer(calls);
    }
    const recordKeys = billed.flatMap((stretches, index) =>
      stretches.map(() => items[index]?.recordKey ?? recordKey ?? ""),
    );
    const isOneRecord = new Set(recordKeys).size === 1;
    const input = isOneRecord
      ? { texts, recordKey: recordKeys[0] || undefined }
      : { texts, recordKeys };
    await Promise.all(
      spendRecordsOf({ input, callDurationsMs }).map((share) =>
        this.deps.spend.record({ organizationId, projectId, ...share, priced }),
      ),
    );
  }
}

/** The text with its findings and the identifiers only the analyzer knew masked, markers kept. */
function maskedText({
  item: { text, isNameExempt },
  findings,
}: {
  item: ReadAroundItem;
  findings: readonly PresidioFinding[];
}): string {
  const read = readEscapedCharacters(readEscapedLineBreaks(text));
  const ids = findStrictOnlyIds(read.text).map(({ entity, ...range }) => ({
    entity_type: entity,
    ...read.sourceOf(range),
    score: 1,
  }));
  const kept = isNameExempt
    ? findings.filter(({ entity_type }) => !NAME_AND_PLACE_ENTITIES.has(entity_type))
    : findings;
  const markersAt = overlappingIn(redactionMarkerRanges(text));
  const apart = [...kept, ...ids].flatMap((finding) =>
    subtractProtectedRanges(finding, markersAt(finding)).map((range) => ({ ...finding, ...range })),
  );
  const ranges = mergeOverlapping(apart);
  return maskRanges({ text, ranges, marker: formatPiiMarker });
}

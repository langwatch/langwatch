/**
 * The PII redaction model reading stretches under `pii.readAround`: its split calls, slots and
 * tries as a long span's, and one usage line and count per batch.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { placedTextFindings } from "../rules/pii-line-answers.rules.ts";
import {
  batchCharactersOf,
  errorDetailOf,
  PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
  SPLIT_RUN_RULES,
  splitRetryFieldsOf,
  usageCallOf,
} from "../rules/pii-redaction-model.rules.ts";
import {
  packCalls,
  piecePlacementOf,
  pieceTextOf,
  type SplitPiece,
  textPiecesOf,
} from "../rules/pii-redaction-split.rules.ts";
import type { StretchReader, StretchReading } from "./pii-read-around.service.ts";
import type { PiiRoutingRefusal } from "./pii-redaction-model-routing.service.ts";
import type {
  PiiRedactionModelUsageService,
  UsageCall,
} from "./pii-redaction-model-usage.service.ts";
import type { PiiRedactionSplitCallsService } from "./pii-redaction-split-calls.service.ts";

type StretchModelDependencies = Readonly<{
  splitCalls: Pick<PiiRedactionSplitCallsService, "run">;
  usage: Pick<
    PiiRedactionModelUsageService,
    "answered" | "countRefused" | "fellBack" | "routingOf" | "unsent"
  >;
}>;

/** Where a batch's stretches may go: the model, priced or not, or the local masks. */
export type StretchRouting =
  | Readonly<{ kind: "model"; organizationId: string; priced: boolean }>
  | Readonly<{ kind: "local_masks"; refusal?: PiiRoutingRefusal }>;

const UNPLACED = { kind: "unplaced" } as const;

export class PiiStretchModelService implements StretchReader {
  static create(deps: StretchModelDependencies): PiiStretchModelService {
    return new PiiStretchModelService(deps);
  }

  private constructor(private readonly deps: StretchModelDependencies) {}

  /** Every answer but the model means the local masks: a batch here never goes to Presidio. */
  async routingOf({ projectId }: { projectId: string }): Promise<StretchRouting> {
    const routing = await this.deps.usage.routingOf({ projectId, use: "traces_read_around" });
    if (routing.kind === "model") return routing;
    return routing.kind === "presidio"
      ? { kind: "local_masks" }
      : { kind: "local_masks", refusal: routing };
  }

  /** Counts a refused batch by its stretches, which are all the model would have read of it. */
  countRefused({
    refusal,
    ...batch
  }: {
    refusal: PiiRoutingRefusal;
    projectId: string;
    texts: number;
    characters: number;
  }): void {
    this.deps.usage.countRefused({ routing: refusal, ...batch });
  }

  /** Counts a batch no call was made for: all its answers kept, or the day's limit in the way. */
  countUnsent({
    outcome,
    ...batch
  }: {
    organizationId: string;
    projectId: string;
    texts: number;
    characters: number;
    outcome: "held" | "daily_limit" | "daily_spend_unread";
  }): void {
    const call = usageCallOf(batch);
    if (outcome !== "held") return this.deps.usage.fellBack({ call, outcome });
    this.deps.usage.unsent({
      line: { ...call, texts: 0, characters: 0, held: batch.texts },
      outcome,
    });
  }

  async read({
    organizationId,
    projectId,
    entities,
    texts,
    onLateAnswer,
  }: Parameters<StretchReader["read"]>[0]): Promise<StretchReading> {
    const pieces = texts.map((text, index) => placeablePiecesOf({ texts, text, index }));
    const calls = packCalls(pieces.flat());
    const call = usageCallOf({
      organizationId,
      projectId,
      texts: texts.length,
      characters: batchCharactersOf(texts),
      calls: calls.length,
    });
    if (calls.length === 0) {
      return { kind: "read", findings: texts.map(() => null), callDurationsMs: [] };
    }
    const startedAt = performance.now();
    const result = await this.deps.splitCalls.run({
      input: { texts, piiRedactionLevel: "STRICT", entities, projectId },
      calls,
      deadline: AbortSignal.timeout(PII_REDACTION_MODEL_SPAN_DEADLINE_MS),
      rules: SPLIT_RUN_RULES.redaction,
      queue: {
        organizationId,
        deadlineMs: PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
        startedAt,
      },
      reuseAnswers: false,
      onLateAnswer,
    });
    const durationMs = Math.round(performance.now() - startedAt);
    const line: UsageCall = { ...call, ...splitRetryFieldsOf(result) };
    if (result.kind === "failed") {
      const { reason, error, shed, unsent, callDurationsMs = [] } = result;
      const detail = reason === "error" ? errorDetailOf(error) : shed;
      this.deps.usage.fellBack({
        call: line,
        outcome: reason,
        durationMs,
        detail,
        level: "warn",
        error,
      });
      return unsent ? { kind: "failed", unsent } : { kind: "failed", callDurationsMs };
    }
    const findings = texts.map((text, index) => {
      const answers = result.answers.filter(({ piece }) => piece.text === index);
      const placed = answers.length === 0 ? UNPLACED : placedTextFindings({ text, answers });
      return placed.kind === "placed" ? placed.findings : null;
    });
    const found = findings.reduce((total, each) => total + (each?.length ?? 0), 0);
    this.deps.usage.answered({ line, findings: found, durationMs });
    return { kind: "read", findings, callDurationsMs: result.callDurationsMs };
  }
}

/** A text's pieces, or none when the model's offsets in one of them could not be read back. */
function placeablePiecesOf({
  texts,
  text,
  index,
}: {
  texts: readonly string[];
  text: string;
  index: number;
}): SplitPiece[] {
  const pieces = textPiecesOf({ text, index });
  const isPlaceable = pieces.every(
    (piece) => piece.whole || piecePlacementOf(pieceTextOf({ texts, piece })) === "placeable",
  );
  return isPlaceable ? pieces : [];
}

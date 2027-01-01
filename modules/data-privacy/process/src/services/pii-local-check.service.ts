import { setImmediate as nextTurn } from "node:timers/promises";

import {
  PII_MODEL_MAX_TEXT_CHARACTERS,
  type PiiLevel,
  type PiiLocalEvaluation,
  type PiiLocalEvaluationInput,
  PiiTextTooLongError,
} from "@langwatch/data-privacy-contract";
import { compilePiiExceptPatterns } from "@langwatch/redaction/pii";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { asksForNames, locallyMaskedText, NAME_SLICE } from "../rules/pii-local-check.rules.ts";
import { locallyEvaluated } from "../rules/pii-local-evaluation.rules.ts";
import { batchCharactersOf } from "../rules/pii-redaction-model.rules.ts";
import { PiiFirstUseService } from "./pii-first-use.service.ts";

/**
 * One result per text: its masked form, or null where it stays as it was. `mayHoldNames` when the
 * rule could not be read, as it may have asked for names nothing looked for.
 */
export type ClearedBatch = Readonly<{ texts: (string | null)[]; mayHoldNames: boolean }>;

/** The check this process makes of every text the PII redaction model did not answer. */
export class PiiLocalCheckService {
  static create(): PiiLocalCheckService {
    return new PiiLocalCheckService();
  }

  /** Splits Chinese, which has no spaces, into words. */
  private readonly segmenter = new Intl.Segmenter("zh", { granularity: "word" });
  private readonly firstUse = PiiFirstUseService.create();

  private constructor() {}

  /** The search for names gives the event loop a turn every 50,000 characters, over all texts. */
  async clear({
    items,
    options,
  }: {
    items: readonly {
      text: string;
      isNameExempt: boolean;
      attributeName?: string | undefined;
      /** The listed field this is one string of: its label, which the string has lost. */
      field?: string | undefined;
    }[];
    options: Readonly<{
      piiRedactionLevel: PIIRedactionLevel;
      entities?: readonly string[] | undefined;
      exceptPatterns?: readonly string[] | undefined;
      /** Set once a policy was read, so the native floor ran on these texts. */
      effectivePiiLevel?: PiiLevel | undefined;
      levelUnresolved?: true | undefined;
    }>;
  }): Promise<ClearedBatch> {
    const scope = {
      level: options.piiRedactionLevel,
      entities: options.entities,
      exceptions: compilePiiExceptPatterns(options.exceptPatterns ?? []),
      isStrictRule: options.effectivePiiLevel === "strict",
    };
    const hasNativeFloor = options.effectivePiiLevel !== undefined;
    const mayHoldNames = options.levelUnresolved === true && !asksForNames(scope);
    if (asksForNames(scope)) await this.firstUse.forLocalCheck({ segmenter: this.segmenter });
    const texts: (string | null)[] = [];
    let readSinceTurn = 0;
    for (const item of items) {
      const next = Math.min(item.text.length, NAME_SLICE);
      if (readSinceTurn > 0 && readSinceTurn + next > NAME_SLICE) {
        await nextTurn();
        readSinceTurn = 0;
      }
      readSinceTurn += item.text.length;
      const masked = await locallyMaskedText({
        item: { ...item, attributeName: item.attributeName ?? item.field },
        scope,
        hasNativeFloor,
        isPolicyUnread: options.levelUnresolved,
        segmenter: this.segmenter,
      });
      texts.push(masked === item.text ? null : masked);
    }
    return { texts, mayHoldNames };
  }

  /** One evaluator or guardrail text, with the length limit of the model's own check. */
  async evaluate({ text, entities }: PiiLocalEvaluationInput): Promise<PiiLocalEvaluation> {
    if (batchCharactersOf([text]) > PII_MODEL_MAX_TEXT_CHARACTERS) {
      throw new PiiTextTooLongError({ maxCharacters: PII_MODEL_MAX_TEXT_CHARACTERS });
    }
    await this.firstUse.forLocalCheck({ segmenter: this.segmenter });
    return locallyEvaluated({ text, entities, segmenter: this.segmenter });
  }
}

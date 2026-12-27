import type { PiiLevel } from "@langwatch/data-privacy-contract";
import { createLogger } from "@langwatch/observability";
import { compilePiiExceptPatterns } from "@langwatch/redaction/pii";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { asksForNames, locallyMaskedText } from "../rules/pii-local-check.rules.ts";

const logger = createLogger("langwatch:data-privacy:pii-local-check");

/**
 * One result per text: its masked form, or null where it stays as it was. `mayHoldNames` when only
 * this process checked them, which misses some names.
 */
export type ClearedBatch = Readonly<{ texts: (string | null)[]; mayHoldNames: boolean }>;

/** The check a deployment without Presidio makes in its own process, when no model answered. */
export class PiiLocalCheckService {
  static create({
    log = logger,
  }: { log?: { warn(message: string): void } } = {}): PiiLocalCheckService {
    return new PiiLocalCheckService(log);
  }

  private hasWarned = false;

  private constructor(private readonly log: { warn(message: string): void }) {}

  async clear({
    items,
    options,
  }: {
    items: readonly { text: string; isNameExempt: boolean }[];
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
    };
    const hasNativeFloor = options.effectivePiiLevel !== undefined;
    // An unread rule may have asked for names, so its texts are marked as if it had.
    const mayHoldNames = asksForNames(scope) || options.levelUnresolved === true;
    if (mayHoldNames) this.warnOnce();
    const texts: (string | null)[] = [];
    for (const item of items) {
      const masked = await locallyMaskedText({ item, scope, hasNativeFloor });
      texts.push(masked === item.text ? null : masked);
    }
    return { texts, mayHoldNames };
  }

  /** Said once per process: every such span carries its own mark. */
  private warnOnce(): void {
    if (this.hasWarned) return;
    this.hasWarned = true;
    this.log.warn(
      "names are checked in this process, which misses some: Presidio is not set up, and the PII redaction model is not set up or did not answer",
    );
  }
}

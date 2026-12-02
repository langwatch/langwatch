/**
 * One conversation's mapping from placeholders to values. Every redact call
 * sends the mapping so far, so a value seen on an earlier turn keeps its
 * placeholder, and merges the platform's answer back in.
 */
import {
  type PiiApiConfig,
  PiiApiService,
  type PiiChatMessage,
  type PiiLevel,
  type PiiRedactResponse,
} from "./pii-api.service";
import { restore, StreamRestorer } from "./restore";

/** The endpoint takes at most 1000 texts and 100,000 characters per call. */
const MAX_ITEMS = 1000;
const MAX_CHARACTERS = 90_000;

export interface PiiSessionOptions extends PiiApiConfig {
  level?: PiiLevel;
  mapping?: Record<string, string>;
  /** The `mappingId` of an earlier session, to continue it. */
  mappingId?: string;
  /** The transport, for tests or a shared client. */
  service?: Pick<PiiApiService, "redact">;
}

/** The platform answered, or a text was redacted, under another conversation's mapping. */
export class PiiMappingMismatchError extends Error {
  readonly code = "pii_mapping_mismatch";
}

export class PiiSession {
  readonly level: PiiLevel;
  private readonly values: Record<string, string>;
  private readonly service: Pick<PiiApiService, "redact">;
  private readonly known = new Map<string, string>();
  /** The id the platform gave this conversation's mapping, sent back on every call. */
  mappingId: string | undefined;

  constructor(options: PiiSessionOptions = {}) {
    this.level = options.level ?? "strict";
    this.values = { ...(options.mapping ?? {}) };
    this.mappingId = options.mappingId;
    this.service = options.service ?? new PiiApiService(options);
  }

  /** A copy of every placeholder this session handed out, with its value. */
  get mapping(): Record<string, string> {
    return { ...this.values };
  }

  /** Redact texts or chat messages, keeping the numbering of earlier calls. */
  async redact(input: {
    texts?: string[];
    messages?: PiiChatMessage[];
  }): Promise<PiiRedactResponse> {
    if (!input.texts && !input.messages) {
      throw new Error("Pass texts or messages to redact");
    }
    const result = await this.service.redact({
      ...input,
      level: this.level,
      ...(Object.keys(this.values).length > 0 ? { mapping: { ...this.values } } : {}),
      ...(this.mappingId ? { mappingId: this.mappingId } : {}),
    });
    if (this.mappingId && result.mappingId !== this.mappingId) {
      throw new PiiMappingMismatchError(
        "The PII redaction answer belongs to another conversation's mapping",
      );
    }
    Object.assign(this.values, result.mapping);
    if (result.mappingId) this.mappingId = result.mappingId;
    return { ...result, mapping: { ...this.values } };
  }

  /**
   * Redact a list of strings, answering them in the same order. A text this
   * session already redacted is answered from memory, so a growing
   * conversation history is only sent once.
   */
  async redactTexts(texts: string[]): Promise<string[]> {
    for (const batch of this.pending(texts)) {
      const redacted = (await this.redact({ texts: batch })).texts ?? [];
      batch.forEach((text, index) => {
        const answer = redacted[index];
        if (answer !== undefined) this.known.set(text, answer);
      });
    }
    return texts.map((text) => this.known.get(text) ?? text);
  }

  /**
   * Record that `original` redacts to `redacted`. The wrappers call this with
   * each restored model answer and the model's own text, so sending that
   * answer back in the history costs no call.
   */
  remember(original: string, redacted: string): void {
    if (original && original !== redacted) this.known.set(original, redacted);
  }

  /** Texts not redacted yet, in batches the endpoint accepts in one call. */
  private pending(texts: string[]): string[][] {
    const unique = [...new Set(texts.filter((text) => text && !this.known.has(text)))];
    const batches: string[][] = [];
    let batch: string[] = [];
    let size = 0;
    for (const text of unique) {
      if (batch.length > 0 && (batch.length >= MAX_ITEMS || size + text.length > MAX_CHARACTERS)) {
        batches.push(batch);
        batch = [];
        size = 0;
      }
      batch.push(text);
      size += text.length;
    }
    if (batch.length > 0) batches.push(batch);
    return batches;
  }

  /**
   * Put the real values back into text or any structure. Pass the `mappingId`
   * the text was redacted under to refuse restoring it with another
   * conversation's mapping.
   */
  restore<T>(value: T, options: { mappingId?: string } = {}): T {
    this.checkMappingId(options.mappingId);
    return restore(value, this.values);
  }

  /** A stream restorer reading this session's mapping as it grows. */
  streamRestorer(options: { json?: boolean; mappingId?: string } = {}): StreamRestorer {
    this.checkMappingId(options.mappingId);
    return new StreamRestorer(this.values, { json: options.json });
  }

  private checkMappingId(mappingId: string | undefined): void {
    if (mappingId !== undefined && mappingId !== this.mappingId) {
      throw new PiiMappingMismatchError(
        "This text was redacted under another conversation's mapping",
      );
    }
  }

  /**
   * Redact the string fields picked out by `slots` in one call and write the
   * answers back. Used by the wrappers to redact any message shape.
   */
  async redactSlots(slots: TextSlot[]): Promise<void> {
    const redacted = await this.redactTexts(slots.map((slot) => slot.text));
    slots.forEach((slot, index) => slot.set(redacted[index] ?? slot.text));
  }
}

export interface TextSlot {
  text: string;
  set: (value: string) => void;
}

export const createPiiSession = (options?: PiiSessionOptions): PiiSession =>
  new PiiSession(options);

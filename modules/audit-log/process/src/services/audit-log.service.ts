import {
  findAuditLogByTargetKindInputSchema,
  findAuditLogForOrganizationInputSchema,
  recordAuditLogCommandSchema,
  type AuditLogExportEntry,
  type AuditLogHistoryEntry,
  type AuditLogTargetEntry,
  type FindAuditLogByTargetKindInput,
  type FindAuditLogForOrganizationInput,
  type AuditLogJsonValue,
  type ListAuditLogEntityHistoryInput,
  type RecordAuditLogCommand,
  type RecordedAuditLogEntry,
  type RecordedSinceInput,
} from "@langwatch/audit-log-contract";
import { parse } from "@langwatch/ksuid";

import type { AuditLogRepository } from "../repositories/audit-log.repository.ts";

const AUDIT_KEY_RESOURCE = "audit";

const TRUNCATION_LENGTHS = [2048, 1024, 512, 256, 128] as const;

/** Stems (lowercase, letters only) that mark a key's value as secret wherever they appear. */
const SECRET_KEY_STEMS = [
  "password",
  "passwd",
  "passphrase",
  "secret",
  "token",
  "apikey",
  "accesskey",
  "privatekey",
  "signingkey",
  "encryptionkey",
  "backupcode",
  "authorization",
  "cookie",
  "credential",
  "hash",
] as const;

/** Last words that name, count or date a secret rather than carry it (apiKeyId, secretName). */
const DESCRIBING_LAST_WORDS = new Set([
  "id",
  "ids",
  "name",
  "names",
  "count",
  "type",
  "kind",
  "at",
]);

const REDACTED = "[redacted]";

/** The text as Postgres can hold it: a NUL and half of a surrogate pair read as U+FFFD. */
function storableText(text: string): string {
  return text.replace(/\p{Surrogate}/gu, "\uFFFD").replaceAll("\0", "\uFFFD");
}

/** A refused call is recorded too, so an entry carries whatever text its caller sent. */
function storable<T>(value: T): T {
  if (typeof value === "string") return storableText(value) as T;
  if (Array.isArray(value)) return value.map(storable) as T;
  if (value === null || typeof value !== "object") return value;

  // A key that reads as one already taken is numbered, so no argument replaces another. The last
  // number is kept per key: a caller can send thousands that read the same.
  const stored = new Map<string, unknown>();
  const lastNumbers = new Map<string, number>();
  for (const [key, item] of Object.entries(value)) {
    const text = storableText(key);
    let storedKey = text;
    let number = lastNumbers.get(text) ?? 1;
    while (stored.has(storedKey)) {
      number += 1;
      storedKey = `${text}${number}`;
    }
    lastNumbers.set(text, number);
    stored.set(storedKey, storable(item));
  }

  return Object.fromEntries(stored) as T;
}

export class AuditLogService {
  private constructor(
    private readonly repository: AuditLogRepository,
    private readonly maxArgsBytes: number,
  ) {}

  static create({
    repository,
    maxArgsBytes,
  }: {
    repository: AuditLogRepository;
    maxArgsBytes: number;
  }): AuditLogService {
    return new AuditLogService(repository, maxArgsBytes);
  }

  async record(command: RecordAuditLogCommand): Promise<RecordedAuditLogEntry> {
    const { idempotencyKey, occurredAt, ...given } = recordAuditLogCommandSchema.parse(command);
    const parsed = storable(given);
    const entry = {
      ...parsed,
      args:
        parsed.args === undefined
          ? undefined
          : AuditLogService.boundJson(AuditLogService.redact(parsed.args), this.maxArgsBytes),
      metadata: parsed.metadata === undefined ? undefined : AuditLogService.redact(parsed.metadata),
    };
    if (idempotencyKey === undefined) {
      if (occurredAt !== undefined)
        throw new Error("an audit moment comes with its idempotency key");
      return this.repository.create(entry);
    }
    // The key was minted when the producer committed, so the row keeps the action's moment.
    const key = parse(idempotencyKey);
    if (key.resource !== AUDIT_KEY_RESOURCE) {
      throw new Error(`an audit idempotency key is an "${AUDIT_KEY_RESOURCE}" KSUID`);
    }
    if (occurredAt !== undefined && Math.floor(occurredAt / 1000) !== key.timestamp) {
      throw new Error("an audit moment falls inside its idempotency key's second");
    }
    return this.repository.createOnce({
      entry,
      idempotencyKey,
      occurredAt: occurredAt ?? key.date.getTime(),
    });
  }

  /** Who, what and which target stay; only secret-bearing values are replaced. */
  private static redact(value: AuditLogJsonValue): AuditLogJsonValue {
    if (Array.isArray(value)) {
      return value.map((item) => AuditLogService.redact(item));
    }

    if (value === null || typeof value !== "object") {
      return value;
    }

    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        AuditLogService.isSecretEntry({ key, value: item })
          ? REDACTED
          : AuditLogService.redact(item),
      ]),
    );
  }

  private static isSecretEntry({ key, value }: { key: string; value: AuditLogJsonValue }): boolean {
    if (value === null || typeof value === "boolean") return false;
    const words = key
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    const lastWord = words.at(-1);
    if (lastWord !== undefined && DESCRIBING_LAST_WORDS.has(lastWord)) return false;
    const letters = words.join("").replace(/[^a-z]/g, "");
    // An LLM token count (maxTokens, prompt_tokens) is a number, never a credential.
    if (typeof value === "number" && letters.includes("tokens")) return false;
    return SECRET_KEY_STEMS.some((stem) => letters.includes(stem));
  }

  listEntityHistory(input: ListAuditLogEntityHistoryInput): Promise<AuditLogHistoryEntry[]> {
    return this.repository.findEntityHistory(input);
  }

  hasRecordedSince(input: RecordedSinceInput): Promise<boolean> {
    return this.repository.hasRecordedSince(input);
  }

  async findByTargetKind(input: FindAuditLogByTargetKindInput): Promise<AuditLogTargetEntry[]> {
    return this.repository.findByTargetKind(findAuditLogByTargetKindInputSchema.parse(input));
  }

  async findForOrganization(
    input: FindAuditLogForOrganizationInput,
  ): Promise<AuditLogExportEntry[]> {
    return this.repository.findForOrganization(findAuditLogForOrganizationInputSchema.parse(input));
  }

  private static truncateString(value: string, maxLength: number): string {
    // The cut can fall inside a surrogate pair, which leaves half of it behind.
    return value.length <= maxLength ? value : `${storableText(value.slice(0, maxLength))}...`;
  }

  private static truncateValue(
    value: AuditLogJsonValue,
    maxStringLength: number,
  ): AuditLogJsonValue {
    if (typeof value === "string") {
      return AuditLogService.truncateString(value, maxStringLength);
    }

    if (Array.isArray(value)) {
      return value.map((item) => AuditLogService.truncateValue(item, maxStringLength));
    }

    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          AuditLogService.truncateValue(item, maxStringLength),
        ]),
      );
    }

    return value;
  }

  private static boundJson(value: AuditLogJsonValue, maxBytes: number): AuditLogJsonValue {
    if (Buffer.byteLength(JSON.stringify(value), "utf8") <= maxBytes) {
      return value;
    }

    for (const length of TRUNCATION_LENGTHS) {
      const candidate = AuditLogService.truncateValue(value, length);
      if (Buffer.byteLength(JSON.stringify(candidate), "utf8") <= maxBytes) {
        return candidate;
      }
    }

    return { "...": "[truncated]" };
  }
}

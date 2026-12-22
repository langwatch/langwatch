/** Where an oversized evaluation input lives (ADR-172): kind, class, tenant, content hash. */
const EVALUATION_INPUTS_PREFIX = "evaluation-inputs";

/** The published retention classes in days; a project's retention rounds up to the next one. */
const EVALUATION_INPUT_RETENTION_CLASS_DAYS = [90, 180, 365, 730] as const;

const INDEFINITE_RETENTION_CLASS = "r-indefinite" as const;

export type EvaluationInputRetentionClass =
  | `r${(typeof EVALUATION_INPUT_RETENTION_CLASS_DAYS)[number]}`
  | typeof INDEFINITE_RETENTION_CLASS;

const SHA256_HEX = /^[a-f0-9]{64}$/u;
const CLASS_SEGMENT = "r(?:90|180|365|730|-indefinite)";

/** Zero days keeps data for ever, and so does a period beyond the longest class. */
export function retentionClassOf({
  retentionDays,
}: {
  retentionDays: number;
}): EvaluationInputRetentionClass {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return INDEFINITE_RETENTION_CLASS;
  const days = EVALUATION_INPUT_RETENTION_CLASS_DAYS.find((limit) => retentionDays <= limit);
  return days === undefined ? INDEFINITE_RETENTION_CLASS : `r${days}`;
}

export function evaluationInputKey({
  retentionClass,
  tenantId,
  sha256,
}: {
  retentionClass: EvaluationInputRetentionClass;
  tenantId: string;
  sha256: string;
}): string {
  return `${EVALUATION_INPUTS_PREFIX}/${retentionClass}/${tenantId}/${sha256}.json`;
}

/** Main-era objects sit at `<projectId>/<sha256>`, the address a stored object's bytes had. */
export function legacyEvaluationInputKey({
  tenantId,
  sha256,
}: {
  tenantId: string;
  sha256: string;
}): string {
  return `${tenantId}/${sha256}`;
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX.test(value);
}

/** Whether a key is one this tenant's inputs can have; a marker never names another project's. */
export function isEvaluationInputKeyOf({
  tenantId,
  key,
}: {
  tenantId: string;
  key: string;
}): boolean {
  const current = new RegExp(
    `^${EVALUATION_INPUTS_PREFIX}/${CLASS_SEGMENT}/${escapeRegExp(tenantId)}/[a-f0-9]{64}\\.json$`,
    "u",
  );
  const legacy = new RegExp(`^${escapeRegExp(tenantId)}/[a-f0-9]{64}$`, "u");
  return current.test(key) || legacy.test(key);
}

/**
 * The object a stored marker names: its own key when it is this tenant's, else main's address for
 * its hash. A preview-only marker (offload failed, or over the ceiling) names none.
 */
export function offloadedInputKeysOf({
  tenantId,
  key,
  sha256,
}: {
  tenantId: string;
  key: string;
  sha256: string;
}): string[] {
  if (key && isEvaluationInputKeyOf({ tenantId, key })) return [key];
  if (isSha256Hex(sha256)) return [legacyEvaluationInputKey({ tenantId, sha256 })];
  return [];
}

/** The first `previewBytes` of serialized inputs, and whether anything was cut. */
export function inputsPreviewOf({
  serialized,
  previewBytes,
}: {
  serialized: string;
  previewBytes: number;
}): { value: string; truncated: boolean } {
  if (Buffer.byteLength(serialized, "utf8") <= previewBytes) {
    return { value: serialized, truncated: false };
  }

  let head = serialized.slice(0, previewBytes);
  if (/[\uD800-\uDBFF]$/u.test(head)) head = head.slice(0, -1);
  const bytes = Buffer.from(head, "utf8");
  let end = Math.min(previewBytes, bytes.length);
  // Never cut inside a character: back off past its continuation bytes and its lead byte.
  while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  return { value: bytes.subarray(0, end).toString("utf8"), truncated: true };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

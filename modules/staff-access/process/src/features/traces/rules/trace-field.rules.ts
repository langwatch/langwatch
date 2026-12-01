/**
 * The fields trace functions read and answer (ADR-202, amendment 2026-12-01). A query names no
 * other field, and an answered value must have its field's shape or it is withheld.
 */
import { APP_ERROR_CODES } from "@langwatch/handled-error";

import { asKnownRoute, asKnownSpanName } from "./trace-span-name.rules.ts";

export const BROWSER_SERVICE = "langwatch-app-browser";

/** How a field compares: text takes equality, numbers and durations an order too. */
export type TraceFieldType = "text" | "number" | "duration" | "status";

export type TraceField = Readonly<{
  /** The one spelling sent to Tempo. */
  name: string;
  type: TraceFieldType;
  /** Stored text is a deployment fact, so a regular expression over it reveals no caller text. */
  takesRegex?: true;
  /** Tempo refuses to compare it with nil. */
  isIntrinsic?: true;
  /** One value per span or trace, so grouping by it groups nothing. */
  isUnique?: true;
  /** Tempo's `max`, `min`, `avg` and `sum` stages miss this attribute's own column. */
  isFilterOnly?: true;
  /** A literal compared with this field must already be an answerable value. */
  knownText?: (value: string) => string | undefined;
  /** The answerable form of a stored value, or undefined to withhold it. */
  answer: (value: string) => string | undefined;
}>;

const matching = (pattern: RegExp) => (value: string) => (pattern.test(value) ? value : undefined);
/** The ids LangWatch makes: a prefixed one, or a bare nanoid. Never a key, whatever wrote it. */
const ID = matching(/^(?:(?:project|organization|org)_[A-Za-z0-9_-]{1,40}|(?!sk[-_])[\w-]{21})$/);
const HEX_ID = matching(/^[0-9a-f]{1,32}$/i);
const STATUS = matching(/^(ok|error|unset)$/);
const HTTP_STATUS = matching(/^[1-5]\d\d$/);
const NUMERIC = matching(/^\d+(\.\d+)?([eE][+-]?\d+)?(ns|us|µs|ms|s|m|h)?$/);
/** The browser's own closed lists (packages/react-rum, apps/ui/vite/boot-report.ts). */
const NAVIGATION_TYPE = matching(/^(resolved|instant)$/);
const BOOT_OUTCOME = matching(/^(drawn|stalled|recovered|reloaded|hidden|abandoned)$/);
const SERVICE = matching(/^langwatch[a-z0-9-]{0,40}$/);

const ERROR_CODES = new Set<string>(APP_ERROR_CODES);
const ERROR_CLASS = /^[A-Z][A-Za-z]{1,60}(Error|Exception)$/;

/** A registered error code, an error class, or an HTTP status; never a message. */
export function asKnownErrorType(value: string): string | undefined {
  return ERROR_CODES.has(value) || ERROR_CLASS.test(value) ? value : HTTP_STATUS(value);
}

const FIELDS: readonly TraceField[] = [
  {
    name: "name",
    type: "text",
    isIntrinsic: true,
    knownText: asKnownSpanName,
    answer: asKnownSpanName,
  },
  { name: "duration", type: "duration", isIntrinsic: true, answer: NUMERIC },
  { name: "status", type: "status", isIntrinsic: true, answer: STATUS },
  { name: "trace:id", type: "text", isIntrinsic: true, isUnique: true, answer: HEX_ID },
  { name: "span:id", type: "text", isIntrinsic: true, isUnique: true, answer: HEX_ID },
  { name: "span:parentID", type: "text", isIntrinsic: true, isUnique: true, answer: HEX_ID },
  { name: "resource.service.name", type: "text", takesRegex: true, answer: SERVICE },
  { name: "span.http.route", type: "text", knownText: asKnownRoute, answer: asKnownRoute },
  { name: "span.http.status_code", type: "number", isFilterOnly: true, answer: HTTP_STATUS },
  { name: "span.http.response.status_code", type: "number", answer: HTTP_STATUS },
  { name: "span.langwatch.error.code", type: "text", answer: asKnownErrorType },
  { name: "span.error.type", type: "text", answer: asKnownErrorType },
  { name: "span.langwatch.navigation.type", type: "text", answer: NAVIGATION_TYPE },
  { name: "span.langwatch.boot.outcome", type: "text", answer: BOOT_OUTCOME },
  { name: "span.organization.id", type: "text", answer: ID },
  { name: "span.tenant.id", type: "text", answer: ID },
  { name: "span.project.id", type: "text", answer: ID },
  { name: "span.langwatch.project.id", type: "text", answer: ID },
  { name: "span.langwatch.tenant_id", type: "text", answer: ID },
];

const BY_SPELLING = new Map<string, TraceField>(
  FIELDS.flatMap((field) => spellingsOf(field.name).map((spelling) => [spelling, field] as const)),
);

/** `name` is also `span:name`; an attribute is also written without its scope. */
function spellingsOf(name: string): string[] {
  if (["name", "duration", "status"].includes(name)) return [name, `span:${name}`];
  const attribute = /^(?:span|resource)\.(.+)$/.exec(name)?.[1];
  return attribute === undefined ? [name] : [name, `.${attribute}`];
}

export const parseTraceField = (spelling: string): TraceField | undefined =>
  BY_SPELLING.get(spelling);

/** Every field's sent spelling. */
export const TRACE_FIELD_NAMES: readonly string[] = FIELDS.map((field) => field.name);

/** The fields read back from a search: every answered one, and the path the tenant check reads. */
export const TRACE_SELECTED_FIELDS: readonly string[] = [
  ...TRACE_FIELD_NAMES.filter(
    (name) => !["trace:id", "span:id", "duration"].includes(name),
  ),
  "span.url.path",
];

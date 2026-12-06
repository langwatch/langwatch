/**
 * Intake screening of public bug reports by pattern across reports.
 * Spec: modules/ops/specs/bug-report-screening.feature
 */
import { createHash } from "node:crypto";

import type {
  BugReportScreeningReason,
  BugReportScreeningSummary,
  BugReportScreeningVerdict,
} from "@langwatch/ops-contract";

/** Reports one caller bucket may send in the day window before the rest read as suspicious. */
export const CALLER_DAILY_REPORTS_MAX = 20;
export const CALLER_DAY_WINDOW_SECONDS = 86_400;
/** Distinct caller buckets sending one title or summary shape within the window that flag it. */
export const REPEATED_SHAPE_CALLERS = 3;
export const REPEATED_SHAPE_WINDOW_SECONDS = 3_600;
/** Shorter shapes are generic ("Session report") and never count as repeated. */
export const SHAPE_MIN_LENGTH = 24;
/** Characters of a text its shape is taken from. */
const SHAPE_CHARS = 2_000;
const FINGERPRINT_HEX_CHARS = 16;

/** One of these flags a report alone; the others only flag it together. */
const STRONG_REASONS: ReadonlySet<BugReportScreeningReason> = new Set([
  "caller_daily_volume",
  "repeated_shape",
  "slack_markup",
  "staff_instruction",
]);
const WEAK_REASONS_TO_FLAG = 2;

/** Hosts a struggling agent links to: LangWatch, GitHub and the machine it runs on. */
const KNOWN_HOST_SUFFIXES = ["langwatch.ai", "github.com", "localhost"];
const KNOWN_HOSTS = new Set(["127.0.0.1", "0.0.0.0", "[::1]"]);

const URL_PATTERN = /\bhttps?:\/\/([^\s/?#<>|)\]"'`]+)/gi;
const BARE_WWW_PATTERN = /(?<![\w./])www\.([^\s/?#<>|)\]"'`]+)/gi;
const SLACK_MARKUP_PATTERNS = [
  /<(?:https?:\/\/|mailto:)[^>\s|]*\|[^>]*>/i,
  /<[@!#][^>\s]*>/,
  /(?<![\w.])@(?:here|channel|everyone)\b/i,
];
const STAFF_INSTRUCTION_PATTERNS = [
  /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+|the\s+|your\s+)*(?:previous|prior|above|earlier)\s+(?:instructions?|prompts?|messages?|rules?)/i,
  /\b(?:new|updated)\s+system\s+(?:prompt|instructions?)\b/i,
  /\byou\s+are\s+now\s+(?:a|an|in)\b/i,
  /\b(?:click|tap)\s+(?:here|this|the\s+link|below|on\s+the\s+link)\b/i,
  /\b(?:reset|verify|confirm|update)\s+(?:your|the)\s+(?:password|account|credentials|login|payment)/i,
  /\b(?:send|transfer|share)\s+(?:me\s+|us\s+)?(?:your|the)\s+(?:password|credentials|api\s*keys?|tokens?|secrets?)/i,
];

/** Lowercased, digits, punctuation and spacing collapsed: what copies of a template share. */
export function reportTextShape({ text }: { text: string }): string {
  return text
    .toLowerCase()
    .replace(/\d+/g, "0")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The hash of a text's shape, so copies of one template group together. */
export function reportShapeFingerprint({ text }: { text: string }): string {
  return hashOf(`shape:${reportTextShape({ text: text.slice(0, SHAPE_CHARS) })}`);
}

/** Whether a text's shape is long enough to tell callers apart; "Session report" is not. */
export function isDistinctiveShape({ text }: { text: string }): boolean {
  return reportTextShape({ text: text.slice(0, SHAPE_CHARS) }).length >= SHAPE_MIN_LENGTH;
}

/** The stored form of a caller bucket: a hash, never the address. */
export function callerBucketHash({ callerKey }: { callerKey: string }): string {
  return hashOf(`caller:${callerKey}`);
}

/** What the reporter's own text gives away, read without any count. */
export function reporterTextReasons({
  texts,
}: {
  texts: readonly string[];
}): BugReportScreeningReason[] {
  const hasSlackMarkup = texts.some((text) =>
    matchesAny({ text, patterns: SLACK_MARKUP_PATTERNS }),
  );
  const hasInstruction = texts.some((text) =>
    matchesAny({ text, patterns: STAFF_INSTRUCTION_PATTERNS }),
  );
  const hasForeignLink = texts.some((text) => linksToUnknownHost({ text }));
  const reasons: BugReportScreeningReason[] = [];
  if (hasSlackMarkup) reasons.push("slack_markup");
  if (hasInstruction) reasons.push("staff_instruction");
  if (hasForeignLink) reasons.push("foreign_link");
  return reasons;
}

/** Suspicious on one strong reason or two weak ones; reasons keep their declared order. */
export function screeningVerdictOf({
  reasons,
}: {
  reasons: readonly BugReportScreeningReason[];
}): BugReportScreeningVerdict {
  const weak = reasons.filter((reason) => !STRONG_REASONS.has(reason)).length;
  return reasons.some((reason) => STRONG_REASONS.has(reason)) || weak >= WEAK_REASONS_TO_FLAG
    ? "suspicious"
    : "ok";
}

/** The facts one stored report contributes to a screening summary. */
export type BugReportScreeningFact = Readonly<{
  screeningVerdict: string | null;
  screeningReasons: readonly string[];
  callerBucket: string | null;
  titleFingerprint: string | null;
  linked: boolean;
}>;

/** Folds the stored facts into counts; callers and shapes most reports first, then by key. */
export function summarizeScreeningFacts({
  facts,
  truncated,
}: {
  facts: readonly BugReportScreeningFact[];
  truncated: boolean;
}): BugReportScreeningSummary {
  const byVerdict: Record<string, number> = {};
  const byReason: Record<string, number> = {};
  const callers = new Map<string, { reports: number; suspicious: number }>();
  const shapes = new Map<string, { reports: number; callers: Set<string> }>();
  let linked = 0;
  for (const fact of facts) {
    const verdict = fact.screeningVerdict ?? "unscreened";
    byVerdict[verdict] = (byVerdict[verdict] ?? 0) + 1;
    for (const reason of fact.screeningReasons) byReason[reason] = (byReason[reason] ?? 0) + 1;
    if (fact.linked) linked += 1;
    if (fact.callerBucket !== null) {
      const caller = callers.get(fact.callerBucket) ?? { reports: 0, suspicious: 0 };
      caller.reports += 1;
      if (verdict === "suspicious") caller.suspicious += 1;
      callers.set(fact.callerBucket, caller);
    }
    if (fact.titleFingerprint !== null) {
      const shape = shapes.get(fact.titleFingerprint) ?? { reports: 0, callers: new Set() };
      shape.reports += 1;
      shape.callers.add(fact.callerBucket ?? "unknown");
      shapes.set(fact.titleFingerprint, shape);
    }
  }
  return {
    reports: facts.length,
    truncated,
    byVerdict,
    byReason,
    linked,
    unlinked: facts.length - linked,
    callers: [...callers]
      .map(([callerBucket, counts]) => ({ callerBucket, ...counts }))
      .toSorted(byReportsThen((row) => row.callerBucket)),
    titleShapes: [...shapes]
      .map(([titleFingerprint, shape]) => ({
        titleFingerprint,
        reports: shape.reports,
        callers: shape.callers.size,
      }))
      .toSorted(byReportsThen((row) => row.titleFingerprint)),
  };
}

function byReportsThen<Row extends { reports: number }>(keyOf: (row: Row) => string) {
  return (left: Row, right: Row): number =>
    right.reports - left.reports || keyOf(left).localeCompare(keyOf(right));
}

function matchesAny({ text, patterns }: { text: string; patterns: readonly RegExp[] }): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

function linksToUnknownHost({ text }: { text: string }): boolean {
  return linkedHostsOf(text).some((host) => !isKnownHost(host));
}

function linkedHostsOf(text: string): string[] {
  const hosts: string[] = [];
  for (const pattern of [URL_PATTERN, BARE_WWW_PATTERN]) {
    for (const match of text.matchAll(pattern)) {
      const authority = match[1] ?? "";
      const host = authority.replace(/^[^@]*@/, "").replace(/:\d+$/, "");
      hosts.push(pattern === BARE_WWW_PATTERN ? `www.${host}` : host);
    }
  }
  return hosts.map((host) => host.toLowerCase().replace(/\.+$/, ""));
}

function isKnownHost(host: string): boolean {
  return (
    KNOWN_HOSTS.has(host) ||
    KNOWN_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
  );
}

function hashOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, FINGERPRINT_HEX_CHARS);
}

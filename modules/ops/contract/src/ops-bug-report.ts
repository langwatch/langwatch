/**
 * The support-inbox row, restated so no port, service or transport names the
 * generated client. Mirrors `packages/prisma-client/prisma/schema.prisma` and
 * moves with it.
 */

import type { Named } from "@langwatch/module";
import type { Instant } from "@langwatch/time";
import { z } from "zod";

/** A Json column's value, mirroring the generated client's own shape. */
export type BugReportJsonObject = { [Key in string]?: BugReportJsonValue };
export type BugReportJsonArray = BugReportJsonValue[];
export type BugReportJsonValue =
  | string
  | number
  | boolean
  | BugReportJsonObject
  | BugReportJsonArray
  | null;

export type BugReport = {
  id: string;
  createdAt: Instant;
  source: string;
  kind: string;
  title: string;
  summary: string | null;
  sessionData: string | null;
  sessionTruncated: boolean;
  agent: string | null;
  contactEmail: string | null;
  cliVersion: string | null;
  linkedProjectId: string | null;
  metadata: BugReportJsonValue | null;
  /** What intake screening decided; null on reports filed before screening existed. */
  screeningVerdict: BugReportScreeningVerdict | null;
  screeningReasons: BugReportScreeningReason[];
  /** A hash of the caller's rate-limit bucket, never the address itself. */
  callerBucket: string | null;
  /** A hash of the title's shape: lowercased, digits, punctuation and spacing collapsed. */
  titleFingerprint: string | null;
};

/**
 * Intake screening (spec: modules/ops/specs/bug-report-screening.feature). A suspicious report is
 * stored and answered like any other, but sends no Slack alert.
 */
export const BUG_REPORT_SCREENING_VERDICTS = ["ok", "suspicious"] as const;
export type BugReportScreeningVerdict = (typeof BUG_REPORT_SCREENING_VERDICTS)[number];

export const BUG_REPORT_SCREENING_REASONS = [
  "caller_daily_volume",
  "repeated_shape",
  "slack_markup",
  "staff_instruction",
  "call_to_action",
  "foreign_link",
  "no_linked_project",
] as const;
export type BugReportScreeningReason = (typeof BUG_REPORT_SCREENING_REASONS)[number];

/** The screening facts of the reports in a range, without any reporter text. */
export type BugReportScreeningSummary = {
  reports: number;
  /** True when the range held more reports than one read takes; counts cover the newest. */
  truncated: boolean;
  /** Keyed by verdict; reports filed before screening count as `unscreened`. */
  byVerdict: Record<string, number>;
  byReason: Record<string, number>;
  linked: number;
  unlinked: number;
  /** Most reports first. */
  callers: { callerBucket: string; reports: number; suspicious: number }[];
  /** Most reports first; `callers` counts distinct caller buckets. */
  titleShapes: { titleFingerprint: string; reports: number; callers: number }[];
};

/** The columns a filed report is written with. */
export type BugReportCreateInput = {
  source: string;
  kind: string;
  title: string;
  summary?: string | null;
  sessionData?: string | null;
  sessionTruncated?: boolean;
  agent?: string | null;
  contactEmail?: string | null;
  cliVersion?: string | null;
  linkedProjectId?: string | null;
  metadata?: BugReportJsonValue | null;
  screeningVerdict?: BugReportScreeningVerdict | null;
  screeningReasons?: BugReportScreeningReason[];
  callerBucket?: string | null;
  titleFingerprint?: string | null;
};

/**
 * The stored instant, as the time package models it. Nothing on the wire is
 * decided here: the row already carries a real instant, and this schema only
 * says which field it is.
 */
const bugReportInstantSchema = z.custom<Instant>((value) => value !== null && value !== undefined);

/**
 * One inbox row as the instance admin lists it, WITHOUT the stored transcript:
 * `sessionData` is the whole session a reporter attached, and carrying every
 * transcript on a page would be the listing's whole payload.
 */
const bugReportRowSchemaDefinition = z.object({
  id: z.string(),
  createdAt: bugReportInstantSchema,
  source: z.string(),
  kind: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  sessionTruncated: z.boolean(),
  agent: z.string().nullable(),
  contactEmail: z.string().nullable(),
  cliVersion: z.string().nullable(),
  linkedProjectId: z.string().nullable(),
  metadata: z.unknown(),
  screeningVerdict: z.enum(BUG_REPORT_SCREENING_VERDICTS).nullable(),
  screeningReasons: z.array(z.enum(BUG_REPORT_SCREENING_REASONS)),
  callerBucket: z.string().nullable(),
  titleFingerprint: z.string().nullable(),
});
export interface BugReportRowSchema extends Named<typeof bugReportRowSchemaDefinition> {}
export const bugReportRowSchema: BugReportRowSchema = bugReportRowSchemaDefinition;

/** One report in full, as opening it answers. */
const bugReportSchemaDefinition = z.object({
  ...bugReportRowSchema.shape,
  sessionData: z.string().nullable(),
});
export interface BugReportSchema extends Named<typeof bugReportSchemaDefinition> {}
export const bugReportSchema: BugReportSchema = bugReportSchemaDefinition;

/** One page of the inbox, with the count the pager renders. */
const bugReportListingSchemaDefinition = z.object({
  reports: bugReportRowSchema.array(),
  total: z.number(),
});
export interface BugReportListingSchema extends Named<typeof bugReportListingSchemaDefinition> {}
export const bugReportListingSchema: BugReportListingSchema = bugReportListingSchemaDefinition;
export type BugReportListing = z.infer<typeof bugReportListingSchema>;

/** One page of the inbox, newest first, optionally narrowed by a search term. */
const listBugReportsInputSchemaDefinition = z.object({
  page: z.number().int().min(0).default(0),
  pageSize: z.number().int().min(1).max(100).default(50),
  search: z.string().max(200).optional(),
});
export interface ListBugReportsInputSchema extends Named<
  typeof listBugReportsInputSchemaDefinition
> {}
export const listBugReportsInputSchema: ListBugReportsInputSchema =
  listBugReportsInputSchemaDefinition;
export type ListBugReportsInput = z.infer<typeof listBugReportsInputSchema>;

const bugReportIdInputSchemaDefinition = z.object({ id: z.string() });
export interface BugReportIdInputSchema extends Named<typeof bugReportIdInputSchemaDefinition> {}
export const bugReportIdInputSchema: BugReportIdInputSchema = bugReportIdInputSchemaDefinition;
export type BugReportIdInput = z.infer<typeof bugReportIdInputSchema>;

/**
 * The report a customer's coding agent posts, parsed by the intake route
 * so a rejection answers the bespoke body released CLI/MCP builds read.
 * Oversized is refused, not truncated into something unreadable.
 */
const submitBugReportSchemaDefinition = z
  .object({
    source: z.enum(["cli", "mcp"]),
    kind: z.enum(["summary", "full_session"]),
    title: z.string().trim().min(1).max(300),
    summary: z.string().max(200_000).optional(),
    sessionData: z.string().max(9_000_000).optional(),
    sessionTruncated: z.boolean().optional(),
    agent: z.string().max(100).optional(),
    contactEmail: z.string().max(320).optional(),
    cliVersion: z.string().max(50).optional(),
    metadata: z
      .record(z.string().max(200), z.union([z.string().max(2000), z.number(), z.boolean()]))
      .optional(),
  })
  .refine(
    (body) => (body.summary?.trim().length ?? 0) > 0 || (body.sessionData?.trim().length ?? 0) > 0,
    { message: "either summary or sessionData is required" },
  );
export interface SubmitBugReportSchema extends Named<typeof submitBugReportSchemaDefinition> {}
export const submitBugReportSchema: SubmitBugReportSchema = submitBugReportSchemaDefinition;
export type SubmitBugReport = z.infer<typeof submitBugReportSchema>;

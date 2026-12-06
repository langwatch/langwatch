import { createLogger } from "@langwatch/observability";
import {
  type BugReport,
  BugReportRateLimitedError,
  type SubmitBugReport,
} from "@langwatch/ops-contract";
import { redactReportText, redactSessionJsonl } from "@langwatch/redaction";

import type { BugReportNotifier } from "../app/ops.app.ts";
import type {
  BugReportRateLimitRepository,
  BugReportRepository,
} from "../repositories/bug-report.repository.ts";
import type { BugReportScreeningService } from "./bug-report-screening.service.ts";

const logger = createLogger("langwatch:bug-reports");

/**
 * Intake for the reports customers' coding agents send. Unauthenticated on
 * purpose: the reporter may be struggling because setup failed, so a report
 * must never require a working login. An API key only adds a project link.
 */

const RATE_LIMIT_WINDOW_SECONDS = 3600;
const RATE_LIMIT_MAX_PER_WINDOW = 10;
/** Slack alerts across every caller per window; past it reports are only stored. */
const ALERT_CAP_PER_WINDOW = 30;
const ALERT_CAP_KEY = "bug-report-alert:all";
/** Claimed once per window by the first refused alert, so a late count never loses the notice. */
const ALERT_CAP_NOTICE_KEY = "bug-report-alert-notice:all";
/** How long the stored report's response waits on the shared alert count before skipping. */
const ALERT_CAP_DEADLINE_MS = 500;

export class BugReportIntakeService {
  static create({
    reports,
    rateLimiter,
    notifier,
    screening,
  }: {
    reports: BugReportRepository;
    rateLimiter: BugReportRateLimitRepository;
    notifier: BugReportNotifier;
    screening: BugReportScreeningService;
  }): BugReportIntakeService {
    return new BugReportIntakeService({ reports, rateLimiter, notifier, screening });
  }

  private constructor(
    private readonly deps: {
      reports: BugReportRepository;
      rateLimiter: BugReportRateLimitRepository;
      notifier: BugReportNotifier;
      screening: BugReportScreeningService;
    },
  ) {}

  async submit({
    input,
    callerKey,
    linkedProjectId,
  }: {
    input: SubmitBugReport;
    /** Rate-limit bucket for the caller (nearest-hop IP; self-asserted). */
    callerKey: string;
    /** The project the door verified the reporter's key for; null files the report unlinked. */
    linkedProjectId: string | null;
  }): Promise<{ id: string }> {
    const limit = await this.deps.rateLimiter.consume({
      key: `bug-report:${callerKey}`,
      windowSeconds: RATE_LIMIT_WINDOW_SECONDS,
      max: RATE_LIMIT_MAX_PER_WINDOW,
    });
    if (!limit.allowed) {
      throw new BugReportRateLimitedError();
    }

    // Defense in depth: the CLI and MCP redact locally, but the endpoint is
    // public, so a direct POST could carry raw secrets into this cross-tenant,
    // admin-visible inbox. Pattern redaction re-runs here before persisting
    // (no env pass: environment literals are a client-side concern).
    const redacted = redactSubmission(input);
    const screening = await this.deps.screening.screen({
      callerKey,
      linked: linkedProjectId !== null,
      title: redacted.title,
      summary: redacted.summary,
      texts: screenedTextsOf({ input, redacted }),
    });

    const report = await this.deps.reports.create({
      data: {
        source: input.source,
        kind: input.kind,
        title: redacted.title,
        summary: redacted.summary,
        sessionData: redacted.sessionData,
        sessionTruncated: input.sessionTruncated ?? false,
        agent: input.agent,
        contactEmail: input.contactEmail,
        cliVersion: input.cliVersion,
        linkedProjectId,
        metadata: redacted.metadata,
        screeningVerdict: screening.verdict,
        screeningReasons: screening.reasons,
        callerBucket: screening.callerBucket,
        titleFingerprint: screening.titleFingerprint,
      },
    });

    logger.info(
      {
        reportId: report.id,
        source: report.source,
        kind: report.kind,
        agent: report.agent,
        linkedProjectId,
        screeningVerdict: screening.verdict,
        screeningReasons: screening.reasons,
      },
      "bug report received",
    );

    // A suspicious report is stored and answered like any other, but reaches no one.
    if (screening.verdict === "ok") await this.#alert({ report });

    return { id: report.id };
  }

  /**
   * Best-effort: the intake already succeeded, so nothing here may fail it. The cap reads only
   * the shared counts; when one is unreadable or late nothing is sent, since a local count would
   * let every process alert up to the cap again.
   */
  async #alert({ report }: { report: BugReport }): Promise<void> {
    try {
      const alerts = await this.#sharedWithinDeadline({
        key: ALERT_CAP_KEY,
        max: ALERT_CAP_PER_WINDOW,
      });
      if (alerts.allowed) {
        await this.deps.notifier.notify({ report });
        return;
      }
      const notice = await this.#sharedWithinDeadline({ key: ALERT_CAP_NOTICE_KEY, max: 1 });
      if (notice.allowed) {
        await this.deps.notifier.notifyAlertCapReached({
          cap: ALERT_CAP_PER_WINDOW,
          windowSeconds: RATE_LIMIT_WINDOW_SECONDS,
        });
      }
    } catch (error) {
      logger.warn({ error, reportId: report.id }, "bug report Slack alert skipped");
    }
  }

  async #sharedWithinDeadline({
    key,
    max,
  }: {
    key: string;
    max: number;
  }): Promise<Readonly<{ allowed: boolean; count: number }>> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`the shared count ${key} did not answer in time`)),
        ALERT_CAP_DEADLINE_MS,
      );
    });
    const shared = this.deps.rateLimiter.consumeShared({
      key,
      windowSeconds: RATE_LIMIT_WINDOW_SECONDS,
      max,
    });
    shared.catch(() => void 0);
    try {
      return await Promise.race([shared, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Reporter-written fields; the transcript is left out, where links and markup are ordinary. */
function screenedTextsOf({
  input,
  redacted,
}: {
  input: SubmitBugReport;
  redacted: ReturnType<typeof redactSubmission>;
}): string[] {
  return [
    redacted.title,
    redacted.summary ?? "",
    input.agent ?? "",
    input.cliVersion ?? "",
    input.contactEmail ?? "",
    ...Object.values(redacted.metadata ?? {}).filter((value) => typeof value === "string"),
  ].filter((text) => text.length > 0);
}

function redactSubmission(input: SubmitBugReport): {
  title: string;
  summary?: string;
  sessionData?: string;
  metadata?: Record<string, string | number | boolean>;
} {
  return {
    title: redactReportText({ text: input.title }).text,
    summary: input.summary ? redactReportText({ text: input.summary }).text : undefined,
    sessionData: input.sessionData
      ? redactSessionJsonl({ jsonl: input.sessionData }).text
      : undefined,
    metadata: input.metadata
      ? Object.fromEntries(
          Object.entries(input.metadata).map(([key, value]) => [
            key,
            typeof value === "string" ? redactReportText({ text: value }).text : value,
          ]),
        )
      : undefined,
  };
}

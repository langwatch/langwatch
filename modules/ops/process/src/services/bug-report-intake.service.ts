import { createLogger } from "@langwatch/observability";
import {
  type BugReport,
  BugReportRateLimitedError,
  type SubmitBugReport,
} from "@langwatch/ops-contract";
import { redactReportText, redactSessionJsonl } from "@langwatch/redaction";
import { nowEpochMs } from "@langwatch/time";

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
/** Slack alerts across every caller per clock-hour window; past it reports are only stored. */
const ALERT_CAP_PER_WINDOW = 30;
const ALERT_CAP_KEY = "bug-report-alert:all";
/** Claimed once per window by the first refused alert, so a late count never loses the notice. */
const ALERT_CAP_NOTICE_KEY = "bug-report-alert-notice:all";
type SharedCount = Readonly<{ allowed: boolean; count: number }>;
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
   * the shared counts, keyed by the clock hour so the notice claim shares the alert count's window.
   * An unreadable or late alert count sends nothing; a late notice claim still sends once it lands.
   */
  async #alert({ report }: { report: BugReport }): Promise<void> {
    const window = Math.floor(nowEpochMs() / (RATE_LIMIT_WINDOW_SECONDS * 1000));
    try {
      const alerts = await withinDeadline(
        this.#shared({ key: `${ALERT_CAP_KEY}:${window}`, max: ALERT_CAP_PER_WINDOW }),
      );
      if (alerts === "late") {
        logger.warn({ reportId: report.id }, "bug report alert count late, alert skipped");
        return;
      }
      if (alerts.allowed) {
        await this.deps.notifier.notify({ report });
        return;
      }
      const claim = this.#shared({ key: `${ALERT_CAP_NOTICE_KEY}:${window}`, max: 1 });
      const notice = await withinDeadline(claim);
      if (notice !== "late") {
        await this.#noticeIfClaimed({ notice });
        return;
      }
      claim
        .then((landed) => this.#noticeIfClaimed({ notice: landed }))
        .catch((error: unknown) => {
          logger.warn({ error, reportId: report.id }, "bug report late cap notice failed");
        });
    } catch (error) {
      logger.warn({ error, reportId: report.id }, "bug report Slack alert skipped");
    }
  }

  async #noticeIfClaimed({ notice }: { notice: SharedCount }): Promise<void> {
    if (!notice.allowed) return;
    await this.deps.notifier.notifyAlertCapReached({
      cap: ALERT_CAP_PER_WINDOW,
      windowSeconds: RATE_LIMIT_WINDOW_SECONDS,
    });
  }

  #shared({ key, max }: { key: string; max: number }): Promise<SharedCount> {
    const shared = this.deps.rateLimiter.consumeShared({
      key,
      windowSeconds: RATE_LIMIT_WINDOW_SECONDS,
      max,
    });
    shared.catch(() => void 0);
    return shared;
  }
}

/** The answer if it lands within the deadline; a rejection before it still throws. */
async function withinDeadline<Answer>(answer: Promise<Answer>): Promise<Answer | "late"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), ALERT_CAP_DEADLINE_MS);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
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

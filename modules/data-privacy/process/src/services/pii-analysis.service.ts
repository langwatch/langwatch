import type { PiiLevel } from "@langwatch/data-privacy-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import {
  analysisWindowsOf,
  type PiiClearing,
  presidioRequestsOf,
} from "../rules/pii-analysis.rules.ts";
import type { GoogleDlpRedactionService } from "./google-dlp-redaction.service.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";
import type { PiiRedactionModelService } from "./pii-redaction-model.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-analysis");

/**
 * The stable error line of a Presidio PII call (ADR-213), one per level, so a Strict fallback is
 * its own error signature and alert apart from levels that run Presidio by design.
 */
function presidioCalledMessage(level: string): string {
  return `PII check ran on Presidio at level ${level}`;
}

/** The way back to Presidio, off unless an operator turns it on. */
export const PRESIDIO_FALLBACK_FLAG = "ops_pii_presidio_fallback_enabled";

/** One error line per level per minute, carrying how many batches it stands for. */
const PRESIDIO_LOG_INTERVAL_MS = 60_000;

/** Where the Presidio error line goes: the module's logger, or a recorder in a test. */
type PresidioLogger = {
  error(fields: PresidioCallsLine, message: string): void;
};

/** The Presidio error line: the level in force and the batches since the last line. */
export type PresidioCallsLine = Readonly<{
  event: "pii_presidio_called";
  level: string;
  batches: number;
  projectId?: string | undefined;
}>;

/** The model did not take the batch and Presidio is not used here: this process checks it. */
export class PresidioNotUsedError extends Error {
  override readonly name = "PresidioNotUsedError";
}

/** Both analysis services behind the one seam the redaction passes call: main's adapter. */
export class PiiAnalysisService {
  static create(input: {
    dlp: GoogleDlpRedactionService;
    presidio: PresidioRedactionService;
    model: PiiRedactionModelService;
    metrics: Pick<PiiAnalysisMetricsOtelService, "presidioCalled">;
    featureFlags: Pick<FeatureFlagApi, "isEnabled">;
    log?: PresidioLogger;
    now?: () => number;
  }): PiiAnalysisService {
    return new PiiAnalysisService({
      ...input,
      log: input.log ?? logger,
      now: input.now ?? (() => nowInstant().epochMilliseconds),
    });
  }

  /** Per level: when its last error line went out, and the batches since. */
  readonly #presidioLines = new Map<string, { loggedAt: number; batches: number }>();

  private constructor(
    private readonly deps: {
      dlp: GoogleDlpRedactionService;
      presidio: PresidioRedactionService;
      model: PiiRedactionModelService;
      metrics: Pick<PiiAnalysisMetricsOtelService, "presidioCalled">;
      featureFlags: Pick<FeatureFlagApi, "isEnabled">;
      log: PresidioLogger;
      now: () => number;
    },
  ) {}

  clearGoogleDlp(input: {
    text: string;
    piiRedactionLevel: PIIRedactionLevel;
    exceptPatterns?: readonly string[];
    spareNamesAndPlaces?: boolean;
  }): Promise<PiiClearing> {
    return this.deps.dlp.clear(input);
  }

  /**
   * The model first for an organization routed to it whose effective PII level is strict. Throws
   * `PresidioNotUsedError` for everyone else and on failure, unless an operator went back to
   * Presidio, whose every call is counted and logged at error.
   */
  async clearPresidio(input: {
    texts: string[];
    piiRedactionLevel: PIIRedactionLevel;
    entities?: readonly string[] | undefined;
    projectId?: string | undefined;
    effectivePiiLevel?: PiiLevel | undefined;
    levelUnresolved?: true | undefined;
    spareNamesAndPlaces?: readonly boolean[] | undefined;
    /** Per text, the listed field's key it is the whole value of; read only by the model. */
    fields?: readonly (string | undefined)[] | undefined;
    recordKey?: string | undefined;
    /** Per text, its record's key, when the batch holds texts of several records. */
    recordKeys?: readonly string[] | undefined;
  }): Promise<(string | null)[]> {
    const cleared = await this.deps.model.findClearing(input);
    if (cleared) return cleared;
    if (!(await this.#isPresidioUsed())) {
      throw new PresidioNotUsedError("the texts are checked in this process");
    }

    if (input.texts.length > 0) {
      this.#presidioCalled({
        level: input.effectivePiiLevel ?? "unresolved",
        projectId: input.projectId,
      });
    }
    return this.#clearInWindows(input);
  }

  /**
   * Every character read: a text longer than one window goes as several and is joined back.
   * Each request has its own time cap, so a long text is not cut off while Presidio answers.
   */
  async #clearInWindows(input: {
    texts: string[];
    piiRedactionLevel: PIIRedactionLevel;
    entities?: readonly string[] | undefined;
    projectId?: string | undefined;
    spareNamesAndPlaces?: readonly boolean[] | undefined;
  }): Promise<(string | null)[]> {
    const windows = input.texts.flatMap((text, index) =>
      analysisWindowsOf(text).map((window) => ({ index, window })),
    );
    const joined = input.texts.map(() => ({ text: "", redacted: false }));
    for (const { start, end } of presidioRequestsOf(windows.map(({ window }) => window))) {
      const sent = windows.slice(start, end);
      const cleared = await this.deps.presidio.clear({
        ...input,
        texts: sent.map(({ window }) => window),
        spareNamesAndPlaces: sent.map(({ index }) => input.spareNamesAndPlaces?.[index] ?? false),
      });
      sent.forEach(({ index, window }, i) => {
        const whole = joined[index];
        if (!whole) return;
        const redacted = cleared[i] ?? null;
        whole.text += redacted ?? window;
        whole.redacted ||= redacted !== null;
      });
    }
    return joined.map(({ text, redacted }) => (redacted ? text : null));
  }

  /** An unreadable flag is off: the check in this process always answers. */
  async #isPresidioUsed(): Promise<boolean> {
    const isKept = await this.deps.featureFlags
      .isEnabled(PRESIDIO_FALLBACK_FLAG, { kind: "system" })
      .catch(() => false);
    return isKept && (await this.deps.presidio.isConfigured());
  }

  close(): Promise<void> {
    return this.deps.dlp.close();
  }

  /** Counted every time; logged at the first call of a level, then once a minute per level. */
  #presidioCalled({ level, projectId }: { level: string; projectId: string | undefined }): void {
    this.deps.metrics.presidioCalled(level);
    const now = this.deps.now();
    const line = this.#presidioLines.get(level);
    if (line && now - line.loggedAt < PRESIDIO_LOG_INTERVAL_MS) {
      line.batches += 1;
      return;
    }
    const batches = (line?.batches ?? 0) + 1;
    this.#presidioLines.set(level, { loggedAt: now, batches: 0 });
    this.deps.log.error(
      { event: "pii_presidio_called", level, batches, projectId },
      presidioCalledMessage(level),
    );
  }
}

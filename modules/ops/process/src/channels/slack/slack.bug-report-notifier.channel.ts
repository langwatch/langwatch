import { clipMrkdwn, escapeMrkdwn } from "@langwatch/internal-slack";
import type { BugReport } from "@langwatch/ops-contract";

import type { BugReportNotifier } from "../../app/ops.app.ts";

/**
 * Posts one Block Kit message. The deployment binds its own Slack Web API
 * client here; ops owns what the alert says.
 */
export interface OpsSlackAlertTransport {
  post(input: {
    token: string;
    channel: string;
    payload: { blocks: unknown[]; unfurl_links: false; unfurl_media: false };
    triggerName: string;
  }): Promise<void>;
}

interface SlackBugReportNotifierConfig {
  /** Bot token. Blank or absent makes the notifier a no-op. */
  botToken?: string | undefined;
  /** Destination channel; defaults to `#dev` the way the application did. */
  channel?: string | undefined;
  /** Public application origin the Cloud admin deep link is built from. */
  baseHost?: string | undefined;
}

const DEFAULT_CHANNEL = "#dev";
const DEFAULT_BASE_HOST = "https://app.langwatch.ai";

/**
 * Team alert for a new bug report. Active only where the bot token is
 * configured (production); silently a no-op everywhere else so intake never
 * depends on Slack being reachable or configured.
 */
export class SlackBugReportNotifierChannel implements BugReportNotifier {
  private constructor(
    private readonly transport: OpsSlackAlertTransport,
    private readonly config: SlackBugReportNotifierConfig,
  ) {}

  static create(input: {
    transport: OpsSlackAlertTransport;
    config: SlackBugReportNotifierConfig;
  }): SlackBugReportNotifierChannel {
    return new SlackBugReportNotifierChannel(input.transport, input.config);
  }

  async notify({ report }: { report: BugReport }): Promise<void> {
    const token = this.config.botToken;
    if (!token) return;
    const channel = this.config.channel ?? DEFAULT_CHANNEL;

    const base = (this.config.baseHost ?? DEFAULT_BASE_HOST).replace(/\/+$/, "");
    const adminUrl = `${base}/ops/cloud/bug-reports?report=${report.id}`;

    const summaryExcerpt = clipMrkdwn({
      text: (report.summary ?? "").trim().slice(0, 600),
      limit: 2999,
    });
    const facts = [
      `*Kind:* ${escapeMrkdwn(report.kind)}`,
      `*Source:* ${escapeMrkdwn(report.source)}`,
      report.agent ? `*Agent:* ${escapeMrkdwn(report.agent)}` : null,
      report.cliVersion ? `*CLI:* ${escapeMrkdwn(report.cliVersion)}` : null,
      `*Project:* ${escapeMrkdwn(report.linkedProjectId ?? "not linked")}`,
      report.contactEmail ? `*Contact:* ${escapeMrkdwn(report.contactEmail)}` : null,
    ]
      .filter(Boolean)
      .join("  \u2022  ");

    await this.transport.post({
      token,
      channel,
      payload: {
        unfurl_links: false,
        unfurl_media: false,
        blocks: [
          {
            type: "header",
            text: {
              type: "plain_text",
              text: `\ud83d\udcee New bug report: ${report.title}`.slice(0, 150),
              emoji: true,
            },
          },
          { type: "section", text: { type: "mrkdwn", text: facts } },
          ...(summaryExcerpt.length > 0
            ? [
                {
                  type: "section",
                  text: {
                    type: "mrkdwn",
                    text: `>${summaryExcerpt.replaceAll("\n", "\n>")}`,
                  },
                },
              ]
            : []),
          {
            type: "section",
            text: { type: "mrkdwn", text: `<${adminUrl}|Open in Cloud admin>` },
          },
          ...(report.agent || report.cliVersion || report.contactEmail
            ? [{ type: "context", elements: [{ type: "mrkdwn", text: UNVERIFIED_NOTE }] }]
            : []),
        ],
      },
      triggerName: "agent-report",
    });
  }

  async notifyAlertCapReached({
    cap,
    windowSeconds,
  }: {
    cap: number;
    windowSeconds: number;
  }): Promise<void> {
    const token = this.config.botToken;
    if (!token) return;
    const base = (this.config.baseHost ?? DEFAULT_BASE_HOST).replace(/\/+$/, "");
    const minutes = Math.round(windowSeconds / 60);
    const text =
      `${cap} bug reports were alerted in the last ${minutes} minutes. ` +
      `Further reports in this window are stored without an alert: ` +
      `<${base}/ops/cloud/bug-reports|see Cloud admin>`;

    await this.transport.post({
      token,
      channel: this.config.channel ?? DEFAULT_CHANNEL,
      payload: {
        unfurl_links: false,
        unfurl_media: false,
        blocks: [{ type: "section", text: { type: "mrkdwn", text } }],
      },
      triggerName: "agent-report-cap",
    });
  }
}

/** Shown under an alert whose reporter supplied any of these: the intake verifies none of them. */
const UNVERIFIED_NOTE = "Contact, agent and CLI are as reported, not verified.";

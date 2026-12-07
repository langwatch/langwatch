import { clipMrkdwn } from "@langwatch/internal-slack";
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
const FIELD_LIMIT = 200;
const TITLE_LIMIT = 150;
const SUMMARY_LIMIT = 600;

/**
 * Reporter text goes out as inline code: Slack neither links nor auto-links
 * inside code, so a hostile URL or bare domain can't be clicked. Slack has no
 * backtick escape, so backticks become apostrophes to keep the span closed.
 */
function inlineCode({ text, limit }: { text: string; limit: number }): string {
  const flat = text.replaceAll("`", "'").replace(/\s+/g, " ").trim();
  return "`" + clipMrkdwn({ text: flat, limit }) + "`";
}

function codeBlock({ text, limit }: { text: string; limit: number }): string {
  return "```\n" + clipMrkdwn({ text: text.replaceAll("`", "'"), limit }) + "\n```";
}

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

    const summary = (report.summary ?? "").trim().slice(0, SUMMARY_LIMIT);
    const field = (value: string) => inlineCode({ text: value, limit: FIELD_LIMIT });
    const facts = [
      `*Kind:* ${field(report.kind)}`,
      `*Source:* ${field(report.source)}`,
      report.agent ? `*Agent:* ${field(report.agent)}` : null,
      report.cliVersion ? `*CLI:* ${field(report.cliVersion)}` : null,
      `*Project:* ${field(report.linkedProjectId ?? "not linked")}`,
      report.contactEmail ? `*Contact:* ${field(report.contactEmail)}` : null,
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
              text: "\ud83d\udcee New bug report",
              emoji: true,
            },
          },
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `*Title:* ${inlineCode({ text: report.title, limit: TITLE_LIMIT })}`,
            },
          },
          { type: "section", text: { type: "mrkdwn", text: facts } },
          ...(summary.length > 0
            ? [
                {
                  type: "section",
                  text: { type: "mrkdwn", text: codeBlock({ text: summary, limit: 2900 }) },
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
      `The alert budget of ${cap} bug reports per ${minutes} minutes is used up. ` +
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

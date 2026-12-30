import { SlackWebApiClient, type SlackWebApiFetch } from "@langwatch/internal-slack";

import type { OpsSlackAlertTransport } from "../slack/slack.bug-report-notifier.channel.ts";

/** The request seam, injected so a suite never opens a socket. */
export type SlackAlertFetch = SlackWebApiFetch;

/** Posts the bug-report alert through the shared internal Slack Web API client. */
export class HttpSlackAlertChannel implements OpsSlackAlertTransport {
  private constructor(
    private readonly send: SlackAlertFetch | undefined,
    private readonly apiBase: string | undefined,
  ) {}

  static create({
    fetch: send,
    apiBase,
  }: { fetch?: SlackAlertFetch; apiBase?: string } = {}): HttpSlackAlertChannel {
    return new HttpSlackAlertChannel(send, apiBase);
  }

  async post({
    token,
    channel,
    payload,
    triggerName,
  }: Parameters<OpsSlackAlertTransport["post"]>[0]): Promise<void> {
    await SlackWebApiClient.create({
      token,
      apiBase: this.apiBase,
      fetch: this.send,
    }).postMessage({
      channel,
      payload,
      label: `Slack Web API dispatch for "${triggerName}"`,
    });
  }
}

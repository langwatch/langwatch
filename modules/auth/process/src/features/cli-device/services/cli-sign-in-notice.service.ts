/**
 * The mail a person gets after approving a device sign-in: what the request said it was, where it
 * came from, and where to sign the device out.
 * @see specs/ai-governance/cli-onboarding/device-approval-requester.feature
 */
import { codingAgentsPath } from "@langwatch/user-contract";

import type { CliSignInNoticeMailChannel } from "../../../channels/cli-sign-in-notice-mail.channel.ts";
import type { CliSignInNotice } from "./cli-device-flow.service.ts";

/** The origin a link is rooted at when the deployment names none, as the approval page uses. */
const LOCAL_ORIGIN = "http://localhost:5560";

/** The app as the request named it: never verified, so the wording stays the request's own. */
function appNameOf(notice: Pick<CliSignInNotice, "client">): string {
  return notice.client === "laze" ? "Laze" : "LangWatch CLI";
}

export class CliSignInNoticeService {
  static create(dependencies: {
    mail: CliSignInNoticeMailChannel;
    publicBaseUrl: () => string | undefined;
    reportError: (error: unknown) => void;
  }): CliSignInNoticeService {
    return new CliSignInNoticeService(dependencies);
  }

  private constructor(
    private readonly dependencies: {
      mail: CliSignInNoticeMailChannel;
      publicBaseUrl: () => string | undefined;
      reportError: (error: unknown) => void;
    },
  ) {}

  /** Sends the notice; a failure is reported, never thrown, so no approval waits on mail. */
  async notice(notice: CliSignInNotice): Promise<void> {
    const origin = (this.dependencies.publicBaseUrl() ?? LOCAL_ORIGIN).replace(/\/+$/, "");
    try {
      await this.dependencies.mail.sendNotice({
        to: notice.email,
        appName: appNameOf(notice),
        requestedFromAddress: notice.requester.address,
        requestedFromCountry: notice.requester.country,
        approvedAtMs: notice.approvedAtMs,
        reaches: notice.reaches,
        reachesLaterOrganizations: notice.reachesLaterOrganizations,
        devicesUrl: `${origin}${codingAgentsPath({ page: "configure", query: { tab: "devices" } })}`,
      });
    } catch (error) {
      this.dependencies.reportError(error);
    }
  }
}

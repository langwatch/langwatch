import type {
  ConnectDeploymentView,
  InstanceIdentityView,
  LicensingApi,
} from "@langwatch/enterprise-licensing-contract";
import { createLogger } from "@langwatch/observability";
import {
  INSTANCE_ID_NOT_MINTED,
  USAGE_REPORT_EVENT,
  USAGE_REPORT_SCHEMA_VERSION,
  type SelfHostedNotice,
  type UsageReportPreview,
  type UsageReportSwitches,
} from "@langwatch/ops-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { type Instant, Temporal } from "@langwatch/time";

import type { UsageReportChannel } from "../channels/usage-report.channel.ts";
import type {
  CloudLatestRelease,
  CloudLatestReleaseRepository,
} from "../repositories/cloud-latest-release.repository.ts";
import type { CloudNoticeRepository } from "../repositories/cloud-notice.repository.ts";
import { missingCountsOutcome } from "../rules/usage-report-outcome.rules.ts";
import { nextNoonUtc } from "../rules/usage-report-schedule.rules.ts";
import type { UsageReportCollectionService } from "./usage-report-collection.service.ts";

const logger = createLogger("langwatch:workers:usageStatsWorker");

/** Where the app host has always taken these statistics. */
export const USAGE_REPORT_APP_HOST_URL = "https://app.langwatch.ai/api/track_usage";

/** What the report needs from licensing, which holds the install's identity and Connect state. */
export type UsageReportInstall = Pick<
  LicensingApi,
  | "findInstanceIdentity"
  | "getInstanceId"
  | "getConnectDeployment"
  | "recordUsageReportOutcome"
  | "setUsageReportSwitches"
>;

/** Each switch a change names is an opt-out. */
export type UsageReportSwitchChange = Readonly<{
  optionalMetricsOptOut?: boolean;
  hostnameOptOut?: boolean;
}>;

type UsageReportSendOutcome =
  | "sent"
  | "refused"
  | "unreachable"
  | "switched_off"
  | "connect_disabled"
  | "no_organization";

interface UsageReportServiceDependencies {
  readonly collection: UsageReportCollectionService;
  readonly organizations: Pick<OrganizationApi, "listAllIds">;
  readonly channel: UsageReportChannel;
  readonly install: UsageReportInstall;
  readonly latestReleases: CloudLatestReleaseRepository;
  readonly notices: CloudNoticeRepository;
  /** DISABLE_USAGE_STATS. */
  readonly disabled: boolean;
  /** DISABLE_LANGWATCH_NOTICES: the reply's notices are never kept. */
  readonly noticesDisabled: boolean;
  readonly isSaas: boolean;
  readonly now: () => Instant;
}

/**
 * The daily usage report of a self-hosted install: one report for the whole
 * install, posted to the one host it already talks to, and the answer read
 * and written down so a refused report shows on the checkup page.
 */
export class UsageReportService {
  private constructor(private readonly deps: UsageReportServiceDependencies) {}

  static create(deps: UsageReportServiceDependencies): UsageReportService {
    return new UsageReportService(deps);
  }

  /** The connect host where a license here names a hosted service; the app host otherwise. */
  async getEndpoint(): Promise<string> {
    return endpointFor(await this.deps.install.getConnectDeployment());
  }

  async send(): Promise<UsageReportSendOutcome> {
    const { install, channel } = this.deps;
    if (this.deps.isSaas || this.deps.disabled) return "switched_off";
    const connect = await install.getConnectDeployment();
    // LANGWATCH_CONNECT_DISABLED proves the install calls LangWatch for nothing, this report too.
    if (!connect.permitted) {
      await this.forgetCloudReply();
      return "connect_disabled";
    }
    const { ids: organizationIds } = await this.deps.organizations.listAllIds();
    if (organizationIds.length === 0) return "no_organization";

    const instanceId = await install.getInstanceId();
    const [identity] = await install.findInstanceIdentity();
    try {
      const { payload, missingCounts } = await this.deps.collection.collect({
        organizationIds,
        instanceId,
        firstSeenAt: identity ? Temporal.Instant.from(identity.createdAt) : undefined,
        connected: connect.connected,
        license: connect,
        switches: switchesOf(identity),
        now: this.deps.now(),
      });
      const answer = await channel.post({
        endpoint: endpointFor(connect),
        body: { event: USAGE_REPORT_EVENT, ...payload },
      });
      if (answer.status < 200 || answer.status >= 300) {
        // Named by status: the body is whatever the host chose to say.
        logger.warn({ instanceId, status: answer.status }, "usage stats refused");
        await install.recordUsageReportOutcome({ error: `usage_report_refused_${answer.status}` });
        return "refused";
      }
      await install.recordUsageReportOutcome({});
      // Written second: the first write dates the report, and this one keeps that date.
      if (missingCounts.length > 0) {
        await install.recordUsageReportOutcome({ error: missingCountsOutcome(missingCounts) });
      }
      await this.deps.latestReleases.save(answer.latestRelease).catch((error: unknown) => {
        logger.warn({ instanceId, error }, "could not keep the latest release cloud named");
      });
      const kept = this.deps.noticesDisabled ? [] : answer.notices;
      await this.deps.notices.save(kept).catch((error: unknown) => {
        logger.warn({ instanceId, error }, "could not keep the notices cloud named");
      });
      logger.info({ instanceId }, "usage stats sent");
      return "sent";
    } catch (error) {
      logger.error({ instanceId, error }, "failed to send usage stats");
      await install
        .recordUsageReportOutcome({ error: "usage_report_unreachable" })
        .catch(() => undefined);
      return "unreachable";
    }
  }

  /** The newest release cloud last named; empty when this install does not report usage. */
  async findLatestRelease(): Promise<CloudLatestRelease[]> {
    if (this.deps.isSaas || this.deps.disabled) return [];
    return this.deps.latestReleases.find();
  }

  /** The notices cloud last named; empty when this install does not report usage. */
  async findNotices(): Promise<SelfHostedNotice[]> {
    if (this.deps.isSaas || this.deps.disabled || this.deps.noticesDisabled) return [];
    return this.deps.notices.find();
  }

  private async forgetCloudReply(): Promise<void> {
    await this.deps.latestReleases.save(null).catch(() => undefined);
    await this.deps.notices.save([]).catch(() => undefined);
  }

  /**
   * The exact report the install would send right now, from the collector the
   * sender calls. The page reads and never mints, so an install that has
   * never reported shows a placeholder identity.
   */
  async preview(): Promise<UsageReportPreview> {
    const now = this.deps.now();
    const [{ ids: organizationIds }, [identity], connect] = await Promise.all([
      this.deps.organizations.listAllIds(),
      this.deps.install.findInstanceIdentity(),
      this.deps.install.getConnectDeployment(),
    ]);
    const switches = switchesOf(identity);
    const { payload } =
      organizationIds.length === 0
        ? { payload: {} }
        : await this.deps.collection.collect({
            organizationIds,
            instanceId: identity?.instanceId ?? INSTANCE_ID_NOT_MINTED,
            firstSeenAt: identity ? Temporal.Instant.from(identity.createdAt) : undefined,
            connected: connect.connected,
            license: connect,
            switches,
            now,
          });

    return {
      payload: { event: USAGE_REPORT_EVENT, ...payload },
      switches,
      endpoint: endpointFor(connect),
      disabled: this.deps.disabled,
      schemaVersion: USAGE_REPORT_SCHEMA_VERSION,
      nextReportAt: this.deps.disabled
        ? null
        : Temporal.Instant.fromEpochMilliseconds(nextNoonUtc(now.epochMilliseconds)).toString({
            fractionalSecondDigits: 3,
          }),
    };
  }

  /**
   * One organization's own figures, for a caller who is not an install admin: no
   * install identity, destination, switches or schedule.
   */
  async previewForOrganization({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<UsageReportPreview> {
    const payload = await this.deps.collection.collectForOrganization({
      organizationId,
      now: this.deps.now(),
    });
    return {
      payload: { event: USAGE_REPORT_EVENT, ...payload },
      schemaVersion: USAGE_REPORT_SCHEMA_VERSION,
    };
  }

  /** Changes what the install reports, and answers the report as it now stands. */
  async setSwitches(input: UsageReportSwitchChange): Promise<UsageReportPreview> {
    await this.deps.install.setUsageReportSwitches(input);
    return this.preview();
  }
}

function endpointFor(connect: ConnectDeploymentView): string {
  if (!connect.permitted || !connect.connected) return USAGE_REPORT_APP_HOST_URL;
  return `${connect.licenseEndpoint}/v1/stats`;
}

function switchesOf(identity: InstanceIdentityView | undefined): UsageReportSwitches {
  return {
    optional: !identity?.optionalMetricsOptOut,
    hostname: !identity?.hostnameOptOut,
  };
}

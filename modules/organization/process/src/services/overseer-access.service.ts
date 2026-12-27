import type { AuthzApi } from "@langwatch/authz-contract";
import { overseerAccessRequestedNotice } from "@langwatch/internal-slack";
import type { Logger } from "@langwatch/observability";
import type { OverseerAccessStatus } from "@langwatch/organization-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { SignUpCardChannel } from "../channels/sign-up-card.channel.ts";
import type {
  OverseerAccessRequestRepository,
  OverseerAccessRequestRow,
} from "../repositories/overseer-access-request.repository.ts";

type Dependencies = Readonly<{
  requests: OverseerAccessRequestRepository;
  permissions: Pick<AuthzApi, "arePersonalProjectsOpen">;
  users: Pick<UserApi, "findById">;
  organizationName: (input: { organizationId: string }) => Promise<string>;
  /** LangWatch's own Slack, which SCIM's summaries use too; absent where none is configured. */
  staffSlack: Pick<SignUpCardChannel, "post"> | undefined;
  appUrl: string;
  /** Epoch milliseconds. */
  now: () => number;
  logger: Pick<Logger, "warn" | "error">;
}>;

/**
 * An organization's request for overseer access. It stores and tells; only LangWatch staff turn
 * access on. Spec: modules/organization/specs/overseer-access-request.feature
 */
export class OverseerAccessService {
  static create(dependencies: Dependencies): OverseerAccessService {
    return new OverseerAccessService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  async status({ organizationId }: { organizationId: string }): Promise<OverseerAccessStatus> {
    const { requests, users, staffSlack } = this.dependencies;
    if (await this.closeRequestIfOn({ organizationId })) return { status: "on" };
    const [request] = await requests.find({ organizationId });
    if (!request) return { status: "none" };
    const person = await users.findById({ id: request.requestedByUserId });
    return {
      status: "requested",
      requestedBy: person?.name?.trim() || person?.email || null,
      requestedAt: request.requestedAt,
      isStaffTold: request.staffNotifiedAt !== null,
      hasStaffChannel: staffSlack !== undefined,
    };
  }

  async request({
    organizationId,
    userId,
    reason,
  }: {
    organizationId: string;
    userId: string;
    reason: string | null;
  }): Promise<OverseerAccessStatus> {
    const { requests, now } = this.dependencies;
    if (await this.closeRequestIfOn({ organizationId })) return { status: "on" };
    await requests.recordIfAbsent({
      organizationId,
      requestedByUserId: userId,
      reason,
      at: now(),
    });
    const [request] = await requests.find({ organizationId });
    if (request?.staffNotifiedAt === null) await this.tellStaff(request);
    return this.status({ organizationId });
  }

  /**
   * Access being on answers the request, so none is left to stand in the way of a new one once it
   * is off. The audit log keeps who asked.
   */
  private async closeRequestIfOn({ organizationId }: { organizationId: string }): Promise<boolean> {
    const { permissions, requests } = this.dependencies;
    if (!(await permissions.arePersonalProjectsOpen({ organizationId }))) return false;
    await requests.delete({ organizationId });
    return true;
  }

  /** Never throws: the request is stored by now, and the next ask sends a notice that failed. */
  private async tellStaff({
    organizationId,
    requestedByUserId,
    reason,
  }: OverseerAccessRequestRow): Promise<void> {
    const { staffSlack, requests, users, organizationName, appUrl, now, logger } =
      this.dependencies;
    if (!staffSlack) {
      logger.warn({ organizationId }, "no staff Slack here; overseer access request only stored");
      return;
    }
    try {
      const [name, person] = await Promise.all([
        organizationName({ organizationId }),
        users.findById({ id: requestedByUserId }),
      ]);
      await staffSlack.post({
        message: overseerAccessRequestedNotice.render({
          props: {
            organizationId,
            organizationName: name,
            requesterName: person?.name,
            requesterEmail: person?.email,
            reason,
            appUrl,
          },
          origin: { environment: new URL(appUrl).host, sentAt: now() },
        }),
      });
      await requests.markStaffNotified({ organizationId, at: now() });
    } catch (error) {
      logger.error({ organizationId, error }, "staff were not told of an overseer access request");
    }
  }
}

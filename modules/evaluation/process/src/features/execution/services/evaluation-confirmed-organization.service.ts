import { isEmailUnconfigured, type NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";

/** The skip an unattended evaluation records for an organization nobody has confirmed. */
export const UNCONFIRMED_ORGANIZATION_SKIP_DETAILS =
  "Skipped: nobody in this organization has confirmed their email address yet. Confirm yours under Settings > Security, then new traces are evaluated.";

/**
 * Whether unattended evaluation may spend for a project: its organization holds a confirmed
 * member, or the installation sends no email (ADR-210 decisions 4 and 8). Read per run, so a
 * confirmation unlocks the next trace at once.
 */
export class EvaluationConfirmedOrganizationService {
  static create(peers: {
    projects: Pick<ProjectApi, "findOrganizationId">;
    organizations: Pick<OrganizationApi, "holdsConfirmedMember">;
    mail: Pick<NotificationService, "getMailDelivery">;
  }): EvaluationConfirmedOrganizationService {
    return new EvaluationConfirmedOrganizationService(peers);
  }

  private constructor(
    private readonly peers: {
      projects: Pick<ProjectApi, "findOrganizationId">;
      organizations: Pick<OrganizationApi, "holdsConfirmedMember">;
      mail: Pick<NotificationService, "getMailDelivery">;
    },
  ) {}

  async allowsUnattendedSpend({ projectId }: { projectId: string }): Promise<boolean> {
    if (isEmailUnconfigured({ mail: await this.peers.mail.getMailDelivery() })) return true;
    const organizationId = await this.peers.projects.findOrganizationId(projectId);
    // A project no organization owns has no confirmed member either.
    if (!organizationId) return false;
    return this.peers.organizations.holdsConfirmedMember({ organizationId });
  }
}

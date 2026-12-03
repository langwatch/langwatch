/**
 * What a CLI login approval stamps (ADR-212): one planned part per organization the reach
 * names, each with the selection its key is minted with at the exchange.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import { AggregateProjectHasNoCredentialError } from "@langwatch/api-key-contract";
import { CliDeviceFlowRefusedError, type CliLoginReach } from "@langwatch/auth-contract";
import type { FeatureFlagKey } from "@langwatch/feature-flag-contract";
import { isAggregateProjectKind } from "@langwatch/project-contract";
import { nowInstant } from "@langwatch/time";

import {
  cliLoginSelection,
  type CliLoginOrganization,
  type CliLoginPlannedPart,
} from "../rules/cli-login.rules.ts";
import type { CliBrowserSession, CliDeviceFlowCollaborators } from "./cli-device-flow.service.ts";
import type { CliDeviceKeysService } from "./cli-device-keys.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const GOVERNANCE_RELEASE_FLAG: FeatureFlagKey = "release_ui_ai_governance_enabled";

/** One OAuth refusal, in the two-field shape RFC 8628 clients parse. */
function refused(error: string, description: string, status: number): CliDeviceFlowRefusedError {
  return new CliDeviceFlowRefusedError({
    refusal: { error, error_description: description },
    httpStatus: status,
  });
}

/** Plans a login's parts, and names an organization the way a part carries it. */
export class CliDeviceLoginPlanService {
  static create({
    flow,
    keys,
  }: {
    flow: CliDeviceFlowCollaborators;
    keys: CliDeviceKeysService;
  }): CliDeviceLoginPlanService {
    return new CliDeviceLoginPlanService(flow, keys);
  }

  private constructor(
    private readonly flow: CliDeviceFlowCollaborators,
    private readonly keys: CliDeviceKeysService,
  ) {}

  /**
   * The parts an approval stamps: every organization the reach names that the person is an
   * active member of, each with the selection its key gets. Any refusal stamps nothing.
   */
  async planLogin({
    person,
    reach,
    managementRequested,
  }: {
    person: CliBrowserSession;
    reach: CliLoginReach;
    managementRequested: boolean;
  }): Promise<CliLoginPlannedPart[]> {
    if (reach.kind === "projects") {
      if (managementRequested) throw managementNeedsOrganization();
      return this.planProjects({ person, projectIds: reach.project_ids });
    }

    const organizationIds =
      reach.kind === "all"
        ? await this.flow.directory().listActiveOrganizationIds(person.id)
        : [...new Set(reach.organization_ids)];
    if (organizationIds.length === 0) {
      throw refused("forbidden", "You are not an active member of any organization", 403);
    }
    for (const organizationId of organizationIds) {
      const isMember = await this.flow
        .directory()
        .hasActiveMembership({ userId: person.id, organizationId });
      if (!isMember) {
        throw refused("forbidden", `Not a member of organization ${organizationId}`, 403);
      }
    }

    const management = managementRequested
      ? await this.managementByOrganization({ person, organizationIds })
      : new Map<string, string[]>();
    if (managementRequested && [...management.values()].every((held) => held.length === 0)) {
      throw refused(
        "management_not_permitted",
        "You hold no management permission in any of these organizations, so the CLI login " +
          "cannot include management access. Run `langwatch login` without --management.",
        403,
      );
    }

    const plan: CliLoginPlannedPart[] = [];
    for (const organizationId of organizationIds) {
      plan.push({
        ...(await this.organizationOf(organizationId)),
        selection: cliLoginSelection({
          organizationId,
          management: management.get(organizationId) ?? [],
        }),
      });
    }
    return plan;
  }

  private async planProjects({
    person,
    projectIds,
  }: {
    person: CliBrowserSession;
    projectIds: readonly string[];
  }): Promise<CliLoginPlannedPart[]> {
    const byOrganization = new Map<string, string[]>();
    for (const projectId of new Set(projectIds)) {
      const project = await this.flow.directory().findLiveProjectAnywhere(projectId);
      if (project === null) {
        throw refused("forbidden", "Project not found or unavailable", 403);
      }
      if (isAggregateProjectKind(project.kind)) {
        const refusal = new AggregateProjectHasNoCredentialError();
        throw refused(refusal.code, refusal.message, 403);
      }
      if (project.isPersonal && project.ownerUserId !== person.id) {
        throw refused(
          "personal_project_not_allowed",
          "Another user's personal project can't be part of your login.",
          400,
        );
      }
      const reaches =
        (await this.flow
          .directory()
          .hasActiveMembership({ userId: person.id, organizationId: project.organizationId })) &&
        (await this.flow.canViewProject({ userId: person.id, projectId: project.id }));
      if (!reaches) {
        throw refused("forbidden", `You do not have access to project ${project.slug}.`, 403);
      }
      byOrganization.set(project.organizationId, [
        ...(byOrganization.get(project.organizationId) ?? []),
        project.id,
      ]);
    }

    const plan: CliLoginPlannedPart[] = [];
    for (const [organizationId, ids] of byOrganization) {
      plan.push({
        ...(await this.organizationOf(organizationId)),
        selection: cliLoginSelection({ organizationId, projectIds: ids, management: [] }),
      });
    }
    return plan;
  }

  /** The management permissions held in each organization; none held is an empty list. */
  private async managementByOrganization({
    person,
    organizationIds,
  }: {
    person: CliBrowserSession;
    organizationIds: readonly string[];
  }): Promise<Map<string, string[]>> {
    const held = new Map<string, string[]>();
    for (const organizationId of organizationIds) {
      held.set(organizationId, await this.managementHeld({ userId: person.id, organizationId }));
    }
    return held;
  }

  async managementHeld({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<string[]> {
    try {
      return await this.keys.managementPermissionsHeld({ person: { id: userId }, organizationId });
    } catch (error) {
      if (error instanceof CliDeviceFlowRefusedError) return [];
      throw error;
    }
  }

  /**
   * Whether a login for all organizations may grow into one joined since: it has governance, and
   * the login is not older than that organization's session limit.
   */
  async canGrowInto({
    userId,
    organizationId,
    sessionAnchorMs,
  }: {
    userId: string;
    organizationId: string;
    sessionAnchorMs: number;
  }): Promise<boolean> {
    const maxDays = await this.flow.directory().maxSessionDurationDays(organizationId);
    if (maxDays > 0 && nowInstant().epochMilliseconds - sessionAnchorMs > maxDays * DAY_MS) {
      return false;
    }
    const person = await this.flow.directory().getPerson(userId);
    return this.flow
      .featureFlags()
      .isEnabled(GOVERNANCE_RELEASE_FLAG, {
        kind: "organization",
        userId,
        userEmail: person.email ?? undefined,
        organizationId,
      })
      .catch(() => true);
  }

  async organizationOf(organizationId: string): Promise<CliLoginOrganization> {
    const organization = await this.flow.directory().getOrganization(organizationId);
    return {
      organization_id: organization.id,
      organization_name: organization.name,
      organization_slug: organization.slug,
    };
  }
}

function managementNeedsOrganization(): CliDeviceFlowRefusedError {
  return refused(
    "management_needs_organization",
    "Management access applies to whole organizations. Pick all or some organizations, or run `langwatch login` without --management.",
    400,
  );
}

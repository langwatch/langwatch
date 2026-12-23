import type { PersonalProjectSwitches } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger, type Logger } from "@langwatch/observability";

/** On: the organization's admins oversee its personal projects, and may name other overseers. */
export const PERSONAL_PROJECTS_OVERSEER_FLAG = "personal_projects_overseer";

/**
 * What the operators' flag says about an organization's personal projects. While it cannot be read,
 * its last value read here for the organization stands; with none, it counts as off.
 */
export class AuthzPersonalProjectSwitchService {
  static create({
    flags,
    logger = createLogger("langwatch:authz:personal-projects"),
  }: {
    flags: Pick<FeatureFlagApi, "resolveEnabledState">;
    logger?: Logger;
  }): AuthzPersonalProjectSwitchService {
    return new AuthzPersonalProjectSwitchService(flags, logger);
  }

  private readonly lastRead = new Map<string, boolean>();

  private constructor(
    private readonly flags: Pick<FeatureFlagApi, "resolveEnabledState">,
    private readonly logger: Logger,
  ) {}

  async findSwitches({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<PersonalProjectSwitches> {
    return { isOpen: await this.isOverseerOn({ organizationId }) };
  }

  private async isOverseerOn({ organizationId }: { organizationId: string }): Promise<boolean> {
    const flag = PERSONAL_PROJECTS_OVERSEER_FLAG;
    const state = await this.flags.resolveEnabledState(flag, {
      kind: "organization",
      organizationId,
    });
    if (state !== "unreadable") {
      this.lastRead.set(organizationId, state === "on");
      return state === "on";
    }
    const last = this.lastRead.get(organizationId);
    if (last === undefined) {
      this.logger.warn(
        { organizationId, flag },
        "the personal projects flag is unreadable and was never read here; taking it as off",
      );
    }
    return last ?? false;
  }
}

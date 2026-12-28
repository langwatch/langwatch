import type { Logger } from "@langwatch/observability";

import type { OrganizationChannels } from "../channels/organization.channels.ts";
import type { PlacementRepository } from "../repositories/placement.repository.ts";

/** Why a new organization starts where it does, as the log says it. */
type OrganizationPlacementReason =
  | "switched_on"
  | "switched_off"
  | "no_placement"
  | "several_placements"
  | "unreadable";

/** The placement a new organization starts on, or null for the shared server. */
type OrganizationPlacementChoice = Readonly<{
  placementId: string | null;
  reason: OrganizationPlacementReason;
}>;

type OrganizationPlacementDependencies = Readonly<{
  placements: PlacementRepository;
  flags: OrganizationChannels["flags"];
  logger: Pick<Logger, "info" | "warn">;
}>;

function sharedServer(reason: OrganizationPlacementReason): OrganizationPlacementChoice {
  return { placementId: null, reason };
}

/**
 * Chooses the ClickHouse database a sign-up's organization starts on (ADR-293). Whatever keeps it
 * from one clear answer means the shared server: it never stops a sign-up.
 */
export class OrganizationPlacementService {
  static create(dependencies: OrganizationPlacementDependencies): OrganizationPlacementService {
    return new OrganizationPlacementService(dependencies);
  }

  private hasWarnedOfSeveral = false;

  private constructor(private readonly dependencies: OrganizationPlacementDependencies) {}

  async chooseForSignUp(): Promise<OrganizationPlacementChoice> {
    try {
      const placementIds = this.dependencies.placements.findPlacementIds();
      const [placementId] = placementIds;
      if (placementId === undefined) return sharedServer("no_placement");
      const isOn = await this.dependencies.flags.isEnabled(
        "release_new_organizations_on_placement",
        { kind: "system" },
      );
      if (!isOn) return sharedServer("switched_off");
      if (placementIds.length > 1) {
        this.warnOfSeveral({ placementIds });
        return sharedServer("several_placements");
      }
      return { placementId, reason: "switched_on" };
    } catch (error) {
      this.dependencies.logger.warn(
        { error },
        "the placement of a new organization could not be chosen; it starts on the shared server",
      );
      return sharedServer("unreadable");
    }
  }

  /** One line for every organization a sign-up created. */
  recordStarted({
    organizationId,
    choice: { placementId, reason },
  }: {
    organizationId: string;
    choice: OrganizationPlacementChoice;
  }): void {
    this.dependencies.logger.info(
      { organizationId, placement: placementId ?? "shared", reason },
      "a sign-up's organization started on its ClickHouse placement",
    );
  }

  /** Once per process: each organization's own line repeats the reason. */
  private warnOfSeveral({ placementIds }: { placementIds: readonly string[] }): void {
    if (this.hasWarnedOfSeveral) return;
    this.hasWarnedOfSeveral = true;
    this.dependencies.logger.warn(
      { placementIds },
      "new organizations start on the shared server: this process has more than one placement",
    );
  }
}

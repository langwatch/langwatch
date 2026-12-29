/** Who created each organization, recorded for those made before it was kept (ADR-223 v27). */
import type {
  FoundersPage,
  OrganizationMembershipRepository,
} from "../repositories/organization-membership.repository.ts";

export class OrganizationFounderService {
  static create(
    repository: Pick<OrganizationMembershipRepository, "recordFoundersPage">,
  ): OrganizationFounderService {
    return new OrganizationFounderService(repository);
  }

  private constructor(
    private readonly repository: Pick<OrganizationMembershipRepository, "recordFoundersPage">,
  ) {}

  recordFoundersPage(input: {
    afterOrganizationId: string | null;
    limit: number;
    dryRun: boolean;
  }): Promise<FoundersPage> {
    return this.repository.recordFoundersPage(input);
  }
}

/**
 * Where a person holds a paid seat: an enabled membership in an organization on a paid plan, as
 * the sign-up review hold reads it. The switch-off dialog names them.
 * Spec: specs/auth/sign-up-screening.feature
 */
import type { PaidSeat } from "@langwatch/organization-contract";

import type { OrganizationMembershipRepository } from "../repositories/organization-membership.repository.ts";

type PaidSeatDependencies = Readonly<{
  memberships: Pick<OrganizationMembershipRepository, "findMembershipStates">;
  plans: Readonly<{
    getActivePlan(input: { organizationId: string }): Promise<Readonly<{ free: boolean }>>;
  }>;
}>;

export class PaidSeatService {
  static create(dependencies: PaidSeatDependencies): PaidSeatService {
    return new PaidSeatService(dependencies);
  }

  private constructor(private readonly dependencies: PaidSeatDependencies) {}

  /** Each organization where the person's seat is enabled and the plan is not free. */
  async findPaidSeats({ userId }: Readonly<{ userId: string }>): Promise<PaidSeat[]> {
    const memberships = await this.dependencies.memberships.findMembershipStates({ userId });
    const enabled = memberships.filter((membership) => !membership.disabled);
    const plans = await Promise.all(
      enabled.map(({ organizationId }) =>
        this.dependencies.plans.getActivePlan({ organizationId }),
      ),
    );
    return enabled
      .filter((_, index) => plans[index]?.free === false)
      .map(({ organizationId, organizationName }) => ({ organizationId, organizationName }));
  }
}

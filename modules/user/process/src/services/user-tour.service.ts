/** Which short page tours a person has closed. Spec: modules/user/specs/user.feature */
import {
  userDismissTourInputSchema,
  type UserDismissedTours,
  type UserDismissTourInput,
  type UserIdInput,
  userIdInputSchema,
  userTourSchema,
} from "@langwatch/user-contract";

import type { UserRepository } from "../repositories/user.repository.ts";

type TourStore = Pick<UserRepository, "findDismissedTours" | "addDismissedTour">;

export class UserTourService {
  private constructor(private readonly repository: TourStore) {}

  static create({ repository }: { repository: TourStore }): UserTourService {
    return new UserTourService(repository);
  }

  /** The closed tours this release knows; a name from another release is left out. */
  async getDismissed(input: UserIdInput): Promise<UserDismissedTours> {
    const { id } = userIdInputSchema.parse(input);
    const stored = await this.repository.findDismissedTours(id);

    return { tours: userTourSchema.options.filter((tour) => stored.includes(tour)) };
  }

  async dismiss(input: UserDismissTourInput): Promise<UserDismissedTours> {
    const { id, tour } = userDismissTourInputSchema.parse(input);
    const stored = await this.repository.findDismissedTours(id);
    if (!stored.includes(tour)) await this.repository.addDismissedTour({ id, tour });

    return this.getDismissed({ id });
  }
}

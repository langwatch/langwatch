/** Which features may notify a person. Spec: specs/langy/langy-notifications.feature */
import {
  setUserNotificationPreferenceInputSchema,
  type SetUserNotificationPreferenceInput,
  type UserNotificationPreference,
  type UserNotificationPreferenceSaved,
  type UserNotificationTopicInput,
  userNotificationTopicInputSchema,
  userNotificationTopicSchema,
} from "@langwatch/user-contract";

import type { UserRepository } from "../repositories/user.repository.ts";

type PreferenceStore = Pick<
  UserRepository,
  "findNotificationPreferences" | "setNotificationPreference"
>;

export class UserNotificationPreferenceService {
  private constructor(private readonly repository: PreferenceStore) {}

  static create({
    repository,
  }: {
    repository: PreferenceStore;
  }): UserNotificationPreferenceService {
    return new UserNotificationPreferenceService(repository);
  }

  async getPreference(input: UserNotificationTopicInput): Promise<UserNotificationPreference> {
    const { id, topic } = userNotificationTopicInputSchema.parse(input);
    const stored = await this.repository.findNotificationPreferences(id);

    return { topic, choice: stored[topic] ?? null };
  }

  /** Saves one topic's choice, and says whether the person's browsers still serve any topic. */
  async setPreference(
    input: SetUserNotificationPreferenceInput,
  ): Promise<UserNotificationPreferenceSaved> {
    const { id, topic, choice } = setUserNotificationPreferenceInputSchema.parse(input);
    await this.repository.setNotificationPreference({ id, topic, choice });
    const stored = await this.repository.findNotificationPreferences(id);

    return {
      topic,
      choice,
      isAnyTopicEnabled: userNotificationTopicSchema.options.some(
        (known) => stored[known] === "enabled",
      ),
    };
  }
}

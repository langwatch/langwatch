/** Whether people's accounts still exist: the creator check of the personal-key rule. */
export interface GatewayUserDirectoryChannel {
  /**
   * Which of `userIds` still have an account, asked in one lookup; an absent id's account is
   * gone. A failed read throws, so an outage never reads as gone.
   */
  existingAccounts(input: { userIds: readonly string[] }): Promise<ReadonlySet<string>>;
}

/**
 * The people a suspend request names (ADR-209, decision 12), read through account suspension's
 * own preview so the request and its approval page see what the run will see.
 */
import {
  type AccountSuspensionApi,
  type AccountSuspensionPreviewList,
  AccountSuspensionUserNotFoundError,
} from "@langwatch/account-suspension-contract";
import { StaffSuspendSubjectWithoutEmailError } from "@langwatch/staff-access-contract";
import type { UserApi } from "@langwatch/user-contract";

/** The refusal a preview answers for an id that names nobody. */
const USER_NOT_FOUND = new AccountSuspensionUserNotFoundError().code;

type SubjectDeps = Readonly<{
  accountSuspensions: Pick<AccountSuspensionApi, "previewSuspension">;
  /** Where the approval reads each email, so a request is refused exactly when it cannot pass. */
  users: Pick<UserApi, "findById">;
}>;

export class StaffAccessSubjectService {
  private constructor(private readonly deps: SubjectDeps) {}

  static create(deps: SubjectDeps): StaffAccessSubjectService {
    return new StaffAccessSubjectService(deps);
  }

  /** What suspending each named person would change, for the owner's approval page. */
  async getPreviews({
    ownerUserId,
    userIds,
  }: {
    ownerUserId: string;
    userIds: readonly string[];
  }): Promise<AccountSuspensionPreviewList> {
    if (userIds.length === 0) return { accounts: [] };
    return this.deps.accountSuspensions.previewSuspension({
      actor: { type: "user", id: ownerUserId },
      userIds: [...userIds],
    });
  }

  /**
   * The email of each person named, read where the approval reads it. An id that names nobody, or
   * an account with no email for the approval to confirm, refuses the request whatever its preview
   * says; the run refuses an operator or the owner.
   * @throws {AccountSuspensionUserNotFoundError} when any id names nobody
   * @throws {StaffSuspendSubjectWithoutEmailError} when a named account has no email
   */
  async emailsOf({
    ownerUserId,
    userIds,
  }: {
    ownerUserId: string;
    userIds: readonly string[];
  }): Promise<string[]> {
    const { accounts } = await this.getPreviews({ ownerUserId, userIds });
    if (
      accounts.some((account) => account.outcome === "refused" && account.code === USER_NOT_FOUND)
    ) {
      throw new AccountSuspensionUserNotFoundError();
    }
    const people = await Promise.all(userIds.map((id) => this.deps.users.findById({ id })));
    return userIds.map((userId, index) => {
      const email = people[index]?.email;
      if (!email) throw new StaffSuspendSubjectWithoutEmailError({ userId });
      return email;
    });
  }
}

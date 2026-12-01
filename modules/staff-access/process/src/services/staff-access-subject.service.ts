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

/** The refusal a preview answers for an id that names nobody. */
const USER_NOT_FOUND = new AccountSuspensionUserNotFoundError().code;

type SubjectDeps = Readonly<{
  accountSuspensions: Pick<AccountSuspensionApi, "previewSuspension">;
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
   * The email (or id) of each person named. An id that names nobody, or an account with no email
   * for the approval to confirm, refuses the request; the run refuses an operator or the owner.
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
    return accounts.map((account) => {
      if (account.outcome === "previewed") {
        const email = account.preview.userEmail;
        if (email === null)
          throw new StaffSuspendSubjectWithoutEmailError({ userId: account.userId });
        return email;
      }
      if (account.code === USER_NOT_FOUND) throw new AccountSuspensionUserNotFoundError();
      return account.userId;
    });
  }
}

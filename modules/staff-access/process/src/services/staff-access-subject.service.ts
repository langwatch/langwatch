/**
 * The people a suspend request names (ADR-209, decision 12), read through account suspension's
 * own preview so the request and its approval page see what the run will see.
 */
import {
  type AccountSuspensionApi,
  type AccountSuspensionPreviewList,
  AccountSuspensionUserNotFoundError,
} from "@langwatch/account-suspension-contract";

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
   * The email (or id) of each person named. An id that names nobody refuses the request; an
   * operator or the owner is refused when the batch runs, by user id.
   * @throws {AccountSuspensionUserNotFoundError} when any id names nobody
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
      if (account.outcome === "previewed") return account.preview.userEmail ?? account.userId;
      if (account.code === USER_NOT_FOUND) throw new AccountSuspensionUserNotFoundError();
      return account.userId;
    });
  }
}

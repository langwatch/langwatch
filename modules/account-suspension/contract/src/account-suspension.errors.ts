/** Every refusal a suspension raises before it changes anything (ADR-209). */
import { HandledError, remediation } from "@langwatch/handled-error";

/** A platform operator is removed from the operators page first, never suspended. */
export class AccountSuspensionOperatorRefusedError extends HandledError {
  declare readonly code: "account_suspension_operator_refused";

  constructor() {
    super(
      "account_suspension_operator_refused",
      "A platform operator cannot be suspended. Remove their operator grant first.",
      { httpStatus: 403, fault: "customer", ...remediation("account_suspension_operator_refused") },
    );
    this.name = "AccountSuspensionOperatorRefusedError";
  }
}

export class AccountSuspensionSelfRefusedError extends HandledError {
  declare readonly code: "account_suspension_self_refused";

  constructor() {
    super("account_suspension_self_refused", "You cannot suspend your own account.", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("account_suspension_self_refused"),
    });
    this.name = "AccountSuspensionSelfRefusedError";
  }
}

export class AccountSuspensionUserNotFoundError extends HandledError {
  declare readonly code: "account_suspension_user_not_found";

  constructor() {
    super("account_suspension_user_not_found", "No account has this user id.", {
      httpStatus: 404,
      fault: "customer",
      ...remediation("account_suspension_user_not_found"),
    });
    this.name = "AccountSuspensionUserNotFoundError";
  }
}

export class AccountNotSuspendedError extends HandledError {
  declare readonly code: "account_not_suspended";

  constructor() {
    super("account_not_suspended", "This account has no open suspension.", {
      httpStatus: 409,
      fault: "customer",
      ...remediation("account_not_suspended"),
    });
    this.name = "AccountNotSuspendedError";
  }
}

/** An earlier lift is still restoring the account; it finishes before a new suspension. */
export class AccountSuspensionLiftUnfinishedError extends HandledError {
  declare readonly code: "account_suspension_lift_unfinished";

  constructor() {
    super(
      "account_suspension_lift_unfinished",
      "An earlier lift of this account has not finished. Lift it again first.",
      { httpStatus: 409, fault: "customer", ...remediation("account_suspension_lift_unfinished") },
    );
    this.name = "AccountSuspensionLiftUnfinishedError";
  }
}

/** What the passkey signed no longer holds: the person's suspension changed meanwhile. */
export class AccountSuspensionDecisionChangedError extends HandledError {
  declare readonly code: "account_suspension_decision_changed";

  constructor() {
    super(
      "account_suspension_decision_changed",
      "This account's suspension changed since you signed. Review it and sign again.",
      { httpStatus: 409, fault: "customer", ...remediation("account_suspension_decision_changed") },
    );
    this.name = "AccountSuspensionDecisionChangedError";
  }
}

/** The passkey signature is older than its five minutes, or names another moment. */
export class AccountSuspensionDecisionExpiredError extends HandledError {
  declare readonly code: "account_suspension_decision_expired";

  constructor() {
    super("account_suspension_decision_expired", "This confirmation ran out. Sign again.", {
      httpStatus: 400,
      fault: "customer",
      ...remediation("account_suspension_decision_expired"),
    });
    this.name = "AccountSuspensionDecisionExpiredError";
  }
}

/**
 * The sign-up card lane's failures (ADR-228): each carries a stable code the queue's retry and
 * the tests tell apart, whether a store or a Slack removal raised it.
 */
/** Why a card lane gives up a run for the queue to retry, told apart by code, not by words. */
export type SignUpCardErrorCode =
  | "sign_up_card_scrubbed"
  | "sign_up_card_messages_not_removed"
  | "sign_up_card_blocked_not_readable";

/** A card lane failure with a stable code; its words are for the log alone. */
export class SignUpCardError extends Error {
  readonly code: SignUpCardErrorCode;

  constructor({ code, message }: { code: SignUpCardErrorCode; message: string }) {
    super(message);
    this.name = "SignUpCardError";
    this.code = code;
  }

  /** A lane read the card before a scrub: the retry starts from the scrubbed row. */
  static scrubbedSinceRead({ cardKey }: { cardKey: string }): SignUpCardError {
    return new SignUpCardError({
      code: "sign_up_card_scrubbed",
      message: `Sign-up card ${cardKey} was scrubbed since its lane read it; retry`,
    });
  }

  /** Auth has not written a blocked sign-up's address yet: the retry reads it again. */
  static blockedNotReadable(): SignUpCardError {
    return new SignUpCardError({
      code: "sign_up_card_blocked_not_readable",
      message: "A blocked sign-up's address is not readable yet; retry",
    });
  }

  /** Messages of an erased card stayed in Slack: the run fails so its retry removes them. */
  static notRemoved({ count }: { count: number }): SignUpCardError {
    return new SignUpCardError({
      code: "sign_up_card_messages_not_removed",
      message: `${count} message(s) of an erased sign-up card were not removed`,
    });
  }
}

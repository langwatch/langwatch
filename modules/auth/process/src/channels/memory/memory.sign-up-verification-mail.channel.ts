import {
  type SignUpAccountExistsNotice,
  type SignUpVerificationLink,
  SignUpVerificationMailChannel,
} from "../sign-up-verification-mail.channel.ts";

/** Records each link and notice it is handed and sends nothing. */
export class MemorySignUpVerificationMailChannel extends SignUpVerificationMailChannel {
  static create(): MemorySignUpVerificationMailChannel {
    return new MemorySignUpVerificationMailChannel();
  }

  readonly sent: SignUpVerificationLink[] = [];
  readonly accountExistsNotices: SignUpAccountExistsNotice[] = [];

  private constructor() {
    super();
  }

  async sendVerificationLink(input: SignUpVerificationLink): Promise<void> {
    this.sent.push(input);
  }

  async sendAccountExistsNotice(input: SignUpAccountExistsNotice): Promise<void> {
    this.accountExistsNotices.push(input);
  }
}

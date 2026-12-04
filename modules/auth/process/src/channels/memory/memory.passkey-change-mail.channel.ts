import {
  type PasskeyChangeNotice,
  PasskeyChangeMailChannel,
} from "../passkey-change-mail.channel.ts";

/** Records each notice it is handed and sends nothing. */
export class MemoryPasskeyChangeMailChannel extends PasskeyChangeMailChannel {
  static create(): MemoryPasskeyChangeMailChannel {
    return new MemoryPasskeyChangeMailChannel();
  }

  readonly sent: PasskeyChangeNotice[] = [];

  private constructor() {
    super();
  }

  async sendPasskeyChange(notice: PasskeyChangeNotice): Promise<void> {
    this.sent.push(notice);
  }
}

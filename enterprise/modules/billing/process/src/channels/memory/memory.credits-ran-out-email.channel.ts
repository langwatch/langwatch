// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  CreditsRanOutEmailChannel,
  type CreditsRanOutEmail,
} from "../credits-ran-out-email.channel.ts";

/** Records each credits ran out email instead of sending it; a test may make sending fail. */
export class MemoryCreditsRanOutEmailChannel extends CreditsRanOutEmailChannel {
  readonly sent: { to: string; email: CreditsRanOutEmail }[] = [];
  #failure: Error | null = null;

  private constructor() {
    super();
  }

  static create(): MemoryCreditsRanOutEmailChannel {
    return new MemoryCreditsRanOutEmailChannel();
  }

  failWith(error: Error): void {
    this.#failure = error;
  }

  async send(input: { to: string; email: CreditsRanOutEmail }): Promise<void> {
    if (this.#failure) throw this.#failure;
    this.sent.push(input);
  }
}

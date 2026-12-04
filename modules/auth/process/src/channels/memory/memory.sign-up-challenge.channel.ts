import {
  SignUpChallengeChannel,
  type SignUpChallengeVerdict,
} from "../sign-up-challenge.channel.ts";

/** Cloudflare's published test secrets: each answers the same for any token it is sent. */
export const TURNSTILE_TEST_SECRETS = {
  alwaysPasses: "1x0000000000000000000000000000000AA",
  alwaysFails: "2x0000000000000000000000000000000AA",
} as const;

/**
 * Answers as siteverify does for Cloudflare's test secrets and records each token it was asked
 * about. A real secret cannot be checked without the network, so it fails closed here.
 */
export class MemorySignUpChallengeChannel extends SignUpChallengeChannel {
  readonly asked: (string | undefined)[] = [];

  private constructor(private readonly secretKey: string) {
    super();
  }

  static create({ secretKey }: { secretKey: string }): MemorySignUpChallengeChannel {
    return new MemorySignUpChallengeChannel(secretKey);
  }

  async verify({
    token,
  }: Readonly<{ token: string | undefined }>): Promise<SignUpChallengeVerdict> {
    this.asked.push(token);
    if (!token) return "missing";
    return this.secretKey === TURNSTILE_TEST_SECRETS.alwaysPasses ? "passed" : "failed";
  }
}

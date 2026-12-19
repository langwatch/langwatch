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
 * about, and from where. A real secret cannot be checked without the network, so it fails closed
 * here; `siteVerify: "down"` answers as an outage does.
 */
export class MemorySignUpChallengeChannel extends SignUpChallengeChannel {
  readonly asked: (string | undefined)[] = [];
  readonly askedFrom: (string | undefined)[] = [];

  private constructor(
    private readonly secretKey: string,
    private readonly siteVerify: "up" | "down",
  ) {
    super();
  }

  static create({
    secretKey,
    siteVerify = "up",
  }: {
    secretKey: string;
    siteVerify?: "up" | "down";
  }): MemorySignUpChallengeChannel {
    return new MemorySignUpChallengeChannel(secretKey, siteVerify);
  }

  async verify({
    token,
    remoteIp,
  }: Readonly<{
    token: string | undefined;
    remoteIp?: string | undefined;
  }>): Promise<SignUpChallengeVerdict> {
    this.asked.push(token);
    this.askedFrom.push(remoteIp);
    if (!token) return "missing";
    if (this.siteVerify === "down") return "unavailable";
    return this.secretKey === TURNSTILE_TEST_SECRETS.alwaysPasses ? "passed" : "failed";
  }
}

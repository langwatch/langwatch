import type { AuthApi } from "@langwatch/auth-contract";
import type { OrganizationHumanCheck } from "@langwatch/organization-contract";

import { HumanCheckChannel, type HumanCheckPurpose } from "../human-check.channel.ts";

/** Asks auth, which holds the Turnstile keys and calls Cloudflare's siteverify. */
export class HttpHumanCheckChannel extends HumanCheckChannel {
  private constructor(private readonly auth: Pick<AuthApi, "assertHumanCheckPassed">) {
    super();
  }

  static create({
    auth,
  }: {
    auth: Pick<AuthApi, "assertHumanCheckPassed">;
  }): HttpHumanCheckChannel {
    return new HttpHumanCheckChannel(auth);
  }

  assertPassed(
    input: OrganizationHumanCheck & Readonly<{ purpose: HumanCheckPurpose }>,
  ): Promise<void> {
    return this.auth.assertHumanCheckPassed(input);
  }
}

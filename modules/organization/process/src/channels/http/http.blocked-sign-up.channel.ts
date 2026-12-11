import type { AuthApi, BlockedSignUp } from "@langwatch/auth-contract";

import { BlockedSignUpChannel } from "../blocked-sign-up.channel.ts";

/** Asks auth, which keeps a refused address under its `blockId` for 24 hours. */
export class HttpBlockedSignUpChannel extends BlockedSignUpChannel {
  private constructor(private readonly auth: Pick<AuthApi, "findBlockedSignUp">) {
    super();
  }

  static create({ auth }: { auth: Pick<AuthApi, "findBlockedSignUp"> }): HttpBlockedSignUpChannel {
    return new HttpBlockedSignUpChannel(auth);
  }

  findBlockedSignUp(input: Readonly<{ blockId: string }>): Promise<BlockedSignUp[]> {
    return this.auth.findBlockedSignUp(input);
  }
}

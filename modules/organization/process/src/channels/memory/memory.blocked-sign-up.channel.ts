import type { BlockedSignUp } from "@langwatch/auth-contract";

import { BlockedSignUpChannel } from "../blocked-sign-up.channel.ts";

/** Answers from the refusals a test kept, by `blockId`; an unknown or expired one reads empty. */
export class MemoryBlockedSignUpChannel extends BlockedSignUpChannel {
  readonly kept = new Map<string, BlockedSignUp>();

  private constructor() {
    super();
  }

  static create(): MemoryBlockedSignUpChannel {
    return new MemoryBlockedSignUpChannel();
  }

  async findBlockedSignUp({ blockId }: Readonly<{ blockId: string }>): Promise<BlockedSignUp[]> {
    const kept = this.kept.get(blockId);
    return kept ? [kept] : [];
  }
}

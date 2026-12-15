/**
 * The memory card store with the faults the card-lane tests inject (ADR-228): a crash on a save,
 * a late read so two lanes race, and a step run right after a read (an erasure mid-lane).
 */
import type { SignUpCardState } from "../../../../rules/sign-up-card-state.rules.ts";
import type { SignUpCardRow } from "../../../sign-up-card.repository.ts";
import { MemorySignUpCardRepository } from "../../memory.sign-up-card.repository.ts";

export class FaultySignUpCardStore extends MemorySignUpCardRepository {
  /** Set, the next `save` throws once, as a crash after Slack's OK would. */
  failNextSave = false;
  /** Set, the save this many saves from now throws once. */
  failSaveIn: number | null = null;
  /** Each card read answers this late, so two syncs at once would race. */
  readDelayMs = 0;
  /** Set, it runs once right after the next card read: a test's erasure while a lane runs. */
  afterNextRead: (() => Promise<void>) | null = null;

  static override create(): FaultySignUpCardStore {
    return new FaultySignUpCardStore();
  }

  override async findCard({ cardKey }: { cardKey: string }): Promise<SignUpCardRow[]> {
    const read = await super.findCard({ cardKey });
    if (this.readDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.readDelayMs));
    const after = this.afterNextRead;
    this.afterNextRead = null;
    await after?.();
    return read;
  }

  override async save(input: {
    cardKey: string;
    state: SignUpCardState;
    postedLineKeys: readonly string[];
    pendingLineKey: string | null;
    slackChannel: string | null;
    slackTs: string | null;
    scrubs: number;
  }): Promise<boolean> {
    if (this.failSaveIn !== null && --this.failSaveIn === 0) {
      this.failSaveIn = null;
      this.failNextSave = true;
    }
    if (this.failNextSave) {
      this.failNextSave = false;
      throw Object.assign(new Error("save failed"), { code: "test_save_failed" });
    }
    return super.save(input);
  }
}

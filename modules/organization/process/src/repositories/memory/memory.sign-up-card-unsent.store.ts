/**
 * The memory twin of the card row's `unsent` column (ADR-228): events a card's lane still has to
 * receive, by card and then by event key, gone with the card.
 */
import type { SignUpCardEventRecordedData } from "@langwatch/organization-contract";

type Unsent = { cardKey: string; eventKey: string; data: SignUpCardEventRecordedData };

export class MemorySignUpCardUnsent {
  readonly #byCard = new Map<string, Map<string, SignUpCardEventRecordedData>>();

  keep({ cardKey, eventKey, data }: Unsent): void {
    this.#byCard.set(cardKey, new Map(this.#byCard.get(cardKey)).set(eventKey, data));
  }

  /** At most `limit` cards' worth, of the cards `live` answers for. */
  find({ limit, live }: { limit: number; live: (cardKey: string) => boolean }): Unsent[] {
    return [...this.#byCard.entries()]
      .filter(([cardKey]) => live(cardKey))
      .slice(0, limit)
      .flatMap(([cardKey, kept]) =>
        [...kept.entries()].map(([eventKey, data]) => ({ cardKey, eventKey, data })),
      );
  }

  clear({ cardKey, eventKey }: { cardKey: string; eventKey: string }): void {
    const kept = this.#byCard.get(cardKey);
    kept?.delete(eventKey);
    if (kept?.size === 0) this.#byCard.delete(cardKey);
  }

  drop({ cardKey }: { cardKey: string }): void {
    this.#byCard.delete(cardKey);
  }
}

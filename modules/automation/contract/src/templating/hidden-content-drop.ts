import { Drop } from "liquidjs";

/**
 * Metadata whose custom names were hidden, as a template reads it: a name that is not shown
 * prints the marker, at any depth. Listed or printed whole, it is the plain value.
 */
export class HiddenContentDrop extends Drop {
  readonly #marker: string;
  readonly #shown: Readonly<Record<string, unknown>> | undefined;

  constructor({ marker, shown }: { marker: string; shown?: Readonly<Record<string, unknown>> }) {
    super();
    this.#marker = marker;
    this.#shown = shown;
  }

  /** Liquid's read of any name: the shown value, else the marker, which can be read into again. */
  override liquidMethodMissing(key: string | number): unknown {
    const shown = this.#shown;
    if (shown && Object.hasOwn(shown, key) && shown[key] !== this.#marker) return shown[key];
    if (shown && key === "size") return Object.keys(shown).length;
    return new HiddenContentDrop({ marker: this.#marker });
  }

  /** What Liquid prints, compares and loops over. */
  valueOf(): unknown {
    return this.#shown ?? this.#marker;
  }

  /** What the `json` filter writes. */
  toJSON(): unknown {
    return this.valueOf();
  }
}

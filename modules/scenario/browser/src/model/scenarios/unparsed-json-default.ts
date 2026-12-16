/**
 * A JSON default whose text does not parse, held in the scenario form until it does. The form
 * refuses to save while a parameter holds one, so the text never saves as a string default.
 * @see specs/scenarios/scenario-run-parameters.feature
 */
export class UnparsedJsonDefault {
  // The index signature lets it stand where an object default goes in the form's own type.
  [key: string]: string;
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }
}

/** Whether a form value is a JSON default that does not parse yet. */
export function isUnparsedJsonDefault(value: unknown): value is UnparsedJsonDefault {
  return value instanceof UnparsedJsonDefault;
}

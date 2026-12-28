/** Made-up JSON objects around one person, the same ones for the same seed. */

const SIGNS = [
  "see order [12",
  "thanks :}",
  '"company":{',
  '\\"tool\\":{',
  "}]",
  '{"company":{"id":4}}',
];
const KEYS = ["company", "contact", "organization", "function", "tool", "user", "items"];

/** Numbers from 0 up to 1 (mulberry32). */
function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * `name` under "name" or "full_name", after another field, inside up to four objects, lists and
 * JSON strings whose other values hold brackets and quotes.
 */
export function nestedJsonAround({ name, seed }: { name: string; seed: number }): string {
  const random = randomOf(seed);
  const oneOf = (choices: readonly string[]) =>
    choices[Math.floor(random() * choices.length)] ?? "";
  const field = random() < 0.5 ? "name" : "full_name";
  let value: unknown = { note: oneOf(SIGNS), [field]: name };
  for (let depth = Math.floor(random() * 5); depth > 0; depth -= 1) {
    const kind = random();
    if (kind < 0.25) value = JSON.stringify(value);
    else if (kind < 0.45) value = [oneOf(SIGNS), value];
    value = { title: oneOf(SIGNS), [oneOf(KEYS)]: value, reply: oneOf(SIGNS) };
  }
  return JSON.stringify(value);
}

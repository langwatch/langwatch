/**
 * The object that holds a place of a JSON text.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */

const BRACKET = /[{}[\]]/g;
/** Enough for the key an object is the value of. */
const REACH = 80;

/**
 * What a text says up to the object or list around each place, its bracket included, asked in
 * order: `"company":{` for the "name" in `"company":{"id":3,"name":"Morgan Stanley"}`.
 */
export function jsonOwnersOf(text: string): (at: number) => string {
  const brackets = text.matchAll(BRACKET);
  const open: number[] = [];
  let next = brackets.next();
  return (at) => {
    for (; !next.done && next.value.index < at; next = brackets.next()) {
      if (/[{[]/.test(next.value[0])) open.push(next.value.index);
      else open.pop();
    }
    const last = open.at(-1);
    return last === undefined ? "" : text.slice(Math.max(0, last - REACH), last + 1);
  };
}

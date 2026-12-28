/**
 * Names and places in scripts without capitals but with spaces, such as Hindi, Telugu and Arabic:
 * listed names after a cue or beside each other, and listed places that are no other word.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import type { LocalName } from "./pii-local-names.rules.ts";
import { type NameToken, nameTokensOf } from "./pii-name-tokens.rules.ts";

const MANY_LETTERS = 3;

/** With no capitals to count, a name written often looks like any word that is: "दिल्ली". */
const COMMON = 2;

export function uncasedNamesIn(text: string): LocalName[] {
  const tokens = nameTokensOf(text);
  const names = tokens.flatMap((token, at): LocalName[] => {
    if (token.shape !== "uncased") return [];
    const { start, end, facts } = token;
    if (isListedName(token)) {
      const before = tokens[at - 1];
      const isBesideName = [before, tokens[at + 1]].some((other) => other && isListedName(other));
      const isAfterCue = ["named", "title", "greeting"].includes(before?.cue ?? "");
      if (isBesideName || isAfterCue) return [{ entity: "PERSON", start, end, isSure: true }];
    }
    const isPlace =
      facts.place >= 2 && facts.ordinary <= COMMON && token.word.length >= MANY_LETTERS;
    return isPlace ? [{ entity: "LOCATION", start, end, isSure: true }] : [];
  });
  return joined({ text, names });
}

/** The spaces between two words of one name; more stand between two columns. */
const SPACES = /^[ \t\u00a0]{1,8}$/;

/** A first name and its surname as one name. */
function joined({ text, names }: { text: string; names: readonly LocalName[] }): LocalName[] {
  const whole: LocalName[] = [];
  for (const name of names) {
    const last = whole.at(-1);
    const isNext = last?.entity === name.entity && SPACES.test(text.slice(last.end, name.start));
    if (last && isNext) whole[whole.length - 1] = { ...last, end: name.end };
    else whole.push(name);
  }
  return whole;
}

function isListedName({ shape, facts: { given, surname, ordinary } }: NameToken): boolean {
  if (shape !== "uncased" || ordinary >= COMMON) return false;
  return given + surname > ordinary;
}

import type { CountryCode, NumberFound } from "libphonenumber-js";
import { PhoneNumberMatcher } from "libphonenumber-js";
import { findPhoneNumbersInText as findPhoneNumbersInTextStrict } from "libphonenumber-js/max";

/** What the library's matcher asks of every candidate, its inner ones too. Not in its types. */
type CandidateMatch = { startsAt: number; endsAt: number };
type ParseCandidate = (
  candidate: string,
  offset: number,
  text: string,
) => CandidateMatch | undefined;

const NOT_ASCII = /[^\0-\x7f]/;
/** How a national number under +1 starts, the 1 itself first or not; Canada's may have seven. */
const US_NATIONAL = /^1*(?:[2-9]\d{9}|3\d{6})/;
/** What a call abroad is dialled with from the US. */
const US_DIALS_ABROAD = "011";

/** Whether a US reading of the candidate may be a valid number; the library is slow to say no. */
function mayBeUsOrInternational(candidate: string): boolean {
  if (candidate.includes("+") || NOT_ASCII.test(candidate)) return true;
  const digits = candidate.replaceAll(/\D/g, "");
  return digits.startsWith(US_DIALS_ABROAD) || US_NATIONAL.test(digits);
}

/**
 * Has the matcher go through the numbers that start in `[from, until)` alone, and says where it
 * was in the text when it stopped. The library has no option for it.
 */
function limitSearch({
  matcher,
  from,
  until,
}: {
  matcher: PhoneNumberMatcher;
  from: number;
  until: number;
}): () => number {
  let readTo = from;
  const pattern: unknown = Reflect.get(matcher, "PATTERN");
  if (!(pattern instanceof RegExp)) return () => readTo;
  const exec = (text: string): RegExpExecArray | null => {
    readTo = pattern.lastIndex;
    const match = RegExp.prototype.exec.call(pattern, text);
    return match !== null && match.index < until ? match : null;
  };
  Object.assign(pattern, { exec });
  Object.assign(matcher, { searchIndex: from });
  return () => readTo;
}

/**
 * The phone library over the readings of one text. The readings repeat most of their numbers, and
 * the library takes a tenth of a millisecond or more for each, so every answer is kept.
 */
export class PhoneSearch {
  private readonly verified = new Map<string, CandidateMatch | null>();
  private readonly regional = new Map<string, readonly NumberFound[]>();

  /**
   * International numbers and US ones, as `findPhoneNumbersInText` finds them. `from` and `until`
   * limit where a number may start; a later search goes on at `readTo`.
   */
  inText(
    text: string,
    { from = 0, until = Infinity }: { from?: number; until?: number } = {},
  ): { found: { startsAt: number; endsAt: number }[]; readTo: number } {
    const matcher = new PhoneNumberMatcher(text, { defaultCountry: "US", v2: true });
    const readTo = limitSearch({ matcher, from, until });
    const library: unknown = Reflect.get(matcher, "parseAndVerify");
    if (typeof library === "function") {
      const parse: ParseCandidate = library.bind(matcher);
      const parseAndVerify = (candidate: string, offset: number) =>
        this.verify({ parse, candidate, offset, text });
      Object.assign(matcher, { parseAndVerify });
    }
    const found: { startsAt: number; endsAt: number }[] = [];
    while (matcher.hasNext()) found.push(matcher.next()!);
    return { found, readTo: readTo() };
  }

  /** Numbers written the way `region` writes them, checked against its full number plan. */
  inRegion({ text, region }: { text: string; region: CountryCode }): readonly NumberFound[] {
    const key = region + text;
    let found = this.regional.get(key);
    if (found === undefined) {
      found = findPhoneNumbersInTextStrict(text, { defaultCountry: region });
      this.regional.set(key, found);
    }
    return found;
  }

  /** The library's answer depends on the candidate and the characters on either side alone. */
  private verify({
    parse,
    candidate,
    offset,
    text,
  }: {
    parse: ParseCandidate;
    candidate: string;
    offset: number;
    text: string;
  }): CandidateMatch | undefined {
    if (!mayBeUsOrInternational(candidate)) return undefined;
    const before = text[offset - 1] ?? "";
    const key = `${before}\n${candidate}\n${text[offset + candidate.length] ?? ""}`;
    let match = this.verified.get(key);
    if (match === undefined) {
      match = parse(candidate, offset, text) ?? null;
      this.verified.set(key, match);
    }
    return match === null
      ? undefined
      : { ...match, startsAt: offset, endsAt: offset + candidate.length };
  }
}

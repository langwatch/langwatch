import { readEscapedLineBreaks } from "./escaped-line-breaks.rules.ts";
import type { PresidioFinding } from "./pii-analysis.rules.ts";
import {
  endWithWordAfter,
  findNames,
  isUncasedName,
  isWholeWord,
  type NameMatch,
  searchedNamesOf,
  startWithWordBefore,
  type TextRange,
} from "./pii-name-rule.rules.ts";

/** A cut piece with the findings the model placed in it, all in the whole text's offsets. */
export type PlacedPiece = TextRange & Readonly<{ findings: readonly PresidioFinding[] }>;

/** The entity a name is reported as, and the score the model gives a name its rule adds. */
const NAME_ENTITY = "PERSON";
const NAME_RULE_SCORE = 1;

/** More code units than the model looks past a name for the other half of "Last, First". */
const COMMA_REACH = 80;

/**
 * The pieces' findings and the names one unsplit call would add to them (ADR-207 decision 7), in
 * the model's order, which decides a label where scores tie. Each piece's answer already has the
 * rule's work inside that piece; what is added crosses a cut.
 */
export function withNamesAcrossPieces({
  text,
  pieces,
}: {
  text: string;
  pieces: readonly PlacedPiece[];
}): PresidioFinding[] {
  const found = pieces.flatMap((piece) => piece.findings);
  const keyOf = ({ start, end }: TextRange) => start * (text.length + 1) + end;
  const known = new Set(found.filter(isName).map(keyOf));
  const added: PresidioFinding[] = [];
  if (known.size > 0) {
    const view = readEscapedLineBreaks(text);
    const ranges = [
      ...lastFirstAcrossCuts({ view, pieces, found }),
      ...spreadNames({ view, pieces }),
    ];
    for (const { start, end } of ranges) {
      const key = keyOf({ start, end });
      if (known.has(key)) continue;
      known.add(key);
      added.push({ entity_type: NAME_ENTITY, start, end, score: NAME_RULE_SCORE });
    }
  }
  return [...found, ...added].toSorted(
    (a, b) => a.start - b.start || a.end - b.end || compareText(a.entity_type, b.entity_type),
  );
}

function isName(finding: PresidioFinding): boolean {
  return finding.entity_type === NAME_ENTITY;
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** A name extended over the other half of "Last, First" where a cut kept that from its piece. */
function lastFirstAcrossCuts({
  view,
  pieces,
  found,
}: {
  view: string;
  pieces: readonly PlacedPiece[];
  found: readonly PresidioFinding[];
}): TextRange[] {
  const others = found.filter((finding) => !isName(finding));
  const isFree = ({ start, end }: TextRange) =>
    !others.some((other) => other.start < end && other.end > start);
  return pieces.flatMap((piece) =>
    piece.findings.filter(isName).flatMap(({ start, end }) => {
      const isNearStart = start - piece.start < COMMA_REACH;
      const isNearEnd = piece.end - end < COMMA_REACH;
      const from = isNearStart ? startWithWordBefore({ text: view, at: start }) : start;
      const to = isNearEnd ? endWithWordAfter({ text: view, at: end }) : end;
      const extended: TextRange[] = [];
      if (from < piece.start && isFree({ start: from, end: start })) {
        extended.push({ start: from, end });
      }
      if (to > piece.end && isFree({ start: end, end: to })) {
        extended.push({ start, end: to });
      }
      return extended;
    }),
  );
}

/**
 * Every place in the text a name of any piece stands. A doubtful word is one unless each piece
 * that may have found it left it unmasked elsewhere, which the model never does with a name.
 */
function spreadNames({
  view,
  pieces,
}: {
  view: string;
  pieces: readonly PlacedPiece[];
}): NameMatch[] {
  const names = new Set<string>();
  const doubtful = new Map<string, Set<PlacedPiece>>();
  for (const piece of pieces) {
    const searched = searchedIn({ view, piece, pieces });
    for (const name of searched.names) names.add(name);
    for (const name of searched.doubtful) {
      doubtful.set(name, (doubtful.get(name) ?? new Set()).add(piece));
    }
  }
  const matches = findNames({ text: view, names: new Set([...names, ...doubtful.keys()]) });
  for (const match of matches) {
    const foundIn = doubtful.get(match.name);
    for (const piece of foundIn ?? []) {
      if (isLeftStanding({ piece, match })) foundIn?.delete(piece);
    }
  }
  return matches.filter(({ name }) => names.has(name) || (doubtful.get(name)?.size ?? 0) > 0);
}

/**
 * What one piece's names are searched as. The model answers "Great, Ana" as one finding whether or
 * not it found "Great" as a name, so a word of a finding with a comma is `doubtful`.
 */
function searchedIn({
  view,
  piece,
  pieces,
}: {
  view: string;
  piece: PlacedPiece;
  pieces: readonly PlacedPiece[];
}): { names: ReadonlySet<string>; doubtful: ReadonlySet<string> } {
  const names = new Set<string>();
  const doubtful = new Set<string>();
  const people = piece.findings.filter(isName);
  for (const found of new Set(people.map(({ start, end }) => view.slice(start, end)))) {
    for (const name of nameCandidatesOf(found).flatMap(searchedNamesOf)) {
      (found.includes(",") && !isUncasedName(name) ? doubtful : names).add(name);
    }
  }
  for (const part of partsLeftByCuts({ view, piece, pieces, people })) {
    names.delete(part);
    doubtful.delete(part);
  }
  return { names, doubtful };
}

/** The searched names that are only a part of a name, left where the piece was cut. */
function partsLeftByCuts({
  view,
  piece,
  pieces,
  people,
}: {
  view: string;
  piece: PlacedPiece;
  pieces: readonly PlacedPiece[];
  people: readonly PresidioFinding[];
}): string[] {
  return people
    .filter((finding) => isShortenedByCut({ piece, finding, pieces }))
    .flatMap((finding) =>
      nameCandidatesOf(view.slice(finding.start, finding.end))
        .flatMap(searchedNamesOf)
        .filter((name) => isUncasedName(name) || isOnlyCutWord({ view, finding, name, people })),
    );
}

/** A finding and, where it may be two halves the model joined across a comma, each of them. */
function nameCandidatesOf(found: string): string[] {
  if (!found.includes(",") || isUncasedName(found)) return [found];
  return [found, found.slice(found.indexOf(",") + 1), found.slice(0, found.lastIndexOf(","))];
}

/**
 * Whether the finding ends at its piece's cut and another piece found more of the same name, so
 * that a part of a word may stand in it.
 */
function isShortenedByCut({
  piece,
  finding,
  pieces,
}: {
  piece: PlacedPiece;
  finding: PresidioFinding;
  pieces: readonly PlacedPiece[];
}): boolean {
  if (finding.start !== piece.start && finding.end !== piece.end) return false;
  return pieces.some(
    (other) =>
      other !== piece &&
      other.findings.some(
        (longer) =>
          covers({ finding: longer, range: finding }) &&
          longer.end - longer.start > finding.end - finding.start,
      ),
  );
}

/**
 * Whether a cased name is only the part of a word its piece was cut in, as "Mar" of "Maria". One
 * that another finding of the piece holds may be a name of its own, so it is kept.
 */
function isOnlyCutWord({
  view,
  finding,
  name,
  people,
}: {
  view: string;
  finding: PresidioFinding;
  name: string;
  people: readonly PresidioFinding[];
}): boolean {
  const { start, end } = finding;
  const found = view.slice(start, end);
  const isCut =
    (found.endsWith(name) && !isWholeWord({ text: view, start: end - name.length, end })) ||
    (found.startsWith(name) && !isWholeWord({ text: view, start, end: start + name.length }));
  if (!isCut) return false;
  return !people.some(
    (other) =>
      other !== finding && searchedNamesOf(view.slice(other.start, other.end)).includes(name),
  );
}

/** Whether the piece's own answer left a word of it unmasked. */
function isLeftStanding({ piece, match }: { piece: PlacedPiece; match: NameMatch }): boolean {
  if (match.start < piece.start || match.end > piece.end) return false;
  return !piece.findings.some((finding) => covers({ finding, range: match }));
}

/** Whether the finding is a name over the whole range. */
function covers({ finding, range }: { finding: PresidioFinding; range: TextRange }): boolean {
  return isName(finding) && finding.start <= range.start && finding.end >= range.end;
}

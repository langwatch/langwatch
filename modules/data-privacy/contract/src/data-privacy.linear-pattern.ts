/**
 * A regular expression matcher whose time grows with the text and never with how the two meet: a
 * lazily built automaton over the parsed pattern, as RE2 does it. Matches are the ones JavaScript
 * finds. ADR-278 decision 6; spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import {
  type AssertionType,
  LinearPatternError,
  matchesNothing,
  parseLinearPattern,
  type PatternAtom,
  type PatternNode,
} from "./data-privacy.linear-pattern-syntax.ts";

/** Counted repeats are written out, so this bounds what a pattern of any length can become. */
const MAX_STEPS = 5_000;

/** What `^` and `$` stand beside: a character the dot does not read. */
const LINE_BREAK = /^(?!.)/;

/** Automaton states kept before they are built anew, so memory stays bounded. */
const MAX_STATES = 2_000;

/** Steps between two asks whether to stop: a large pattern can need 45 µs for each. */
const STEPS_BEFORE_ASKING = 1_024;

/** Asks `shouldStop` once every so many steps, so the clock is never the cost. */
function stopEveryFewSteps(shouldStop: () => boolean): () => boolean {
  let steps = 0;
  return () => {
    steps += 1;
    return steps % STEPS_BEFORE_ASKING === 0 && shouldStop();
  };
}

/** Classes remembered for characters above U+FFFF, before they are learnt anew. */
const MAX_RARE_CHARACTERS = 5_000;

type Step =
  | { kind: "read"; atom: number; next: number }
  | { kind: "fork"; first: number; second: number }
  | { kind: "assert"; type: AssertionType; ignoreCase: boolean; next: number }
  | { kind: "found" };

/**
 * What stands beside a position, which is all an edge depends on. `foldedWord`: a character `\w`
 * reads only when case is ignored, such as the Kelvin sign.
 */
const SIDE = { edge: 0, lineBreak: 1, word: 2, other: 3, foldedWord: 4 } as const;
type Side = (typeof SIDE)[keyof typeof SIDE];

/** Characters no atom tells apart: which atoms read them, and their side. */
type CharacterClass = Readonly<{ id: number; side: Side; atoms: ReadonlySet<number> }>;

type State = Readonly<{
  /** Steps still running, the preferred first. */
  steps: readonly number[];
  side: Side;
  isSearching: boolean;
  moves: Move[];
}>;

/** `isFound`: a match ends where the state stands, before the next character is read. */
type Move = Readonly<{ isFound: boolean; to: State; isOver: boolean }>;

/** The characters of a text by class, shared by both directions. */
class Alphabet {
  readonly #atoms: readonly RegExp[];
  readonly #classes: CharacterClass[] = [{ id: 0, side: SIDE.edge, atoms: new Set() }];
  readonly #ids = new Map<string, number>();
  readonly #known = new Uint16Array(0x1_0000);
  readonly #rare = new Map<number, number>();

  constructor(atoms: readonly PatternAtom[]) {
    this.#atoms = atoms.map(({ source, ignoreCase }) => {
      try {
        return new RegExp(`^${source}$`, ignoreCase ? "iu" : "u");
      } catch {
        throw new LinearPatternError(`${source} is not valid`);
      }
    });
  }

  /** The class before the first and after the last character. */
  get edge(): CharacterClass {
    return this.at(0);
  }

  at(id: number): CharacterClass {
    const found = this.#classes[id];
    if (!found) throw new RangeError(`No character class ${id}`);
    return found;
  }

  /** The class of a code point; `NO_CHARACTER` is the edge. */
  idOf(code: number): number {
    if (code === NO_CHARACTER) return 0;
    return (code > 0xffff ? this.#rare.get(code) : this.#known[code]) || this.#learn(code);
  }

  #learn(code: number): number {
    const character = String.fromCodePoint(code);
    const atoms = this.#atoms.flatMap((atom, index) => (atom.test(character) ? [index] : []));
    const side = sideOf(character);
    const key = `${side}:${atoms.join()}`;
    let id = this.#ids.get(key);
    if (id === undefined) {
      id = this.#classes.length;
      this.#ids.set(key, id);
      this.#classes.push({ id, side, atoms: new Set(atoms) });
    }
    if (code <= 0xffff) this.#known[code] = id;
    else {
      if (this.#rare.size >= MAX_RARE_CHARACTERS) this.#rare.clear();
      this.#rare.set(code, id);
    }
    return id;
  }
}

function sideOf(character: string): Side {
  if (LINE_BREAK.test(character)) return SIDE.lineBreak;
  if (/\w/.test(character)) return SIDE.word;
  return /\w/iu.test(character) ? SIDE.foldedWord : SIDE.other;
}

/** Stands for the code before the first and after the last character. */
const NO_CHARACTER = -1;

/** The code point that starts at `at`. */
function codeAfter(text: string, at: number): number {
  return at < 0 ? NO_CHARACTER : (text.codePointAt(at) ?? NO_CHARACTER);
}

/** The code point that ends at `at`. */
function codeBefore(text: string, at: number): number {
  if (at <= 0) return NO_CHARACTER;
  const code = text.codePointAt(at - 2) ?? 0;
  return at > 1 && code > 0xffff ? code : text.charCodeAt(at - 1);
}

function widthOf(code: number): number {
  return code > 0xffff ? 2 : 1;
}

/** The steps of a pattern read in one direction, with where they start. */
class Program {
  readonly steps: Step[] = [{ kind: "found" }];
  readonly start: number;
  readonly #atoms: Map<PatternAtom, number>;
  readonly #isBackwards: boolean;

  constructor({
    node,
    atoms,
    isBackwards,
  }: {
    node: PatternNode;
    atoms: Map<PatternAtom, number>;
    isBackwards: boolean;
  }) {
    this.#atoms = atoms;
    this.#isBackwards = isBackwards;
    this.start = this.#build(node, 0);
  }

  #add(step: Step): number {
    if (this.steps.length >= MAX_STEPS) {
      throw new LinearPatternError("The pattern is too large: shorten its counted repeats");
    }
    return this.steps.push(step) - 1;
  }

  /** The step `node` starts at when `next` follows it. */
  #build(node: PatternNode, next: number): number {
    switch (node.kind) {
      case "atom":
        return this.#add({ kind: "read", atom: this.#atomIndex(node.atom), next });
      case "assertion":
        return this.#add({
          kind: "assert",
          type: node.type,
          ignoreCase: node.ignoreCase,
          next,
        });
      case "sequence": {
        const items = this.#isBackwards ? node.items : node.items.toReversed();
        return items.reduce((following, item) => this.#build(item, following), next);
      }
      case "either": {
        const starts = node.items.map((item) => this.#build(item, next));
        return starts.reduceRight((second, first) => this.#add({ kind: "fork", first, second }));
      }
      case "repeat":
        return this.#buildRepeat(node, next);
    }
  }

  #buildRepeat(node: Extract<PatternNode, { kind: "repeat" }>, next: number): number {
    const { item, least, most, isLazy } = node;
    const fork = (more: number) =>
      this.#add(
        isLazy
          ? { kind: "fork", first: next, second: more }
          : { kind: "fork", first: more, second: next },
      );
    let start = next;
    if (most === Number.POSITIVE_INFINITY) {
      start = fork(0);
      const more = this.#build(item, start);
      const loop = this.steps[start];
      if (loop?.kind === "fork") loop[isLazy ? "second" : "first"] = more;
    } else {
      for (let count = least; count < most; count += 1) start = fork(this.#build(item, start));
    }
    for (let count = 0; count < least; count += 1) start = this.#build(item, start);
    return start;
  }

  #atomIndex(atom: PatternAtom): number {
    const known = this.#atoms.get(atom);
    if (known !== undefined) return known;
    this.#atoms.set(atom, this.#atoms.size);
    return this.#atoms.size - 1;
  }
}

/** Where a search starts, and what is asked at each step of it. */
type Search = Readonly<{ text: string; from: number; isStopped: () => boolean }>;

/** Runs one program over a text, building each state the first time it is reached. */
class Automaton {
  readonly #program: Program;
  readonly #alphabet: Alphabet;
  readonly #isBackwards: boolean;
  #states = new Map<string, State>();

  constructor(input: { program: Program; alphabet: Alphabet; isBackwards: boolean }) {
    this.#program = input.program;
    this.#alphabet = input.alphabet;
    this.#isBackwards = input.isBackwards;
  }

  /** The end of the first match that starts at `from` or later; -1 for none, or when stopped. */
  endOfFirst({ text, from, isStopped }: Search): number {
    let state = this.#state({
      steps: [],
      side: this.#sideOf(codeBefore(text, from)),
      isSearching: true,
    });
    let found = -1;
    for (let at = from; at <= text.length;) {
      if (isStopped()) return -1;
      const code = codeAfter(text, at);
      const id = this.#alphabet.idOf(code);
      const move = state.moves[id] ?? this.#move(state, id);
      if (move.isFound) found = at;
      if (move.isOver) break;
      state = move.to;
      at += widthOf(code);
    }
    return found;
  }

  /** The earliest start, not before `from`, of a match that ends at `end`; -1 when stopped. */
  startOf({ text, from, end, isStopped }: Search & { end: number }): number {
    let state = this.#state({
      steps: [this.#program.start],
      side: this.#sideOf(codeAfter(text, end)),
      isSearching: false,
    });
    let found = end;
    for (let at = end; at >= from;) {
      if (isStopped()) return -1;
      const code = codeBefore(text, at);
      const id = this.#alphabet.idOf(code);
      const move = state.moves[id] ?? this.#move(state, id);
      if (move.isFound) found = at;
      if (move.isOver) break;
      state = move.to;
      at -= widthOf(code);
    }
    return found;
  }

  #sideOf(code: number): Side {
    return this.#alphabet.at(this.#alphabet.idOf(code)).side;
  }

  #state(state: Omit<State, "moves">): State {
    const key = `${state.side}${state.isSearching ? "s" : ""}:${state.steps.join()}`;
    const known = this.#states.get(key);
    if (known) return known;
    if (this.#states.size >= MAX_STATES) this.#states = new Map();
    const built = { ...state, moves: [] };
    this.#states.set(key, built);
    return built;
  }

  #move(state: State, id: number): Move {
    const read = this.#alphabet.at(id);
    const { reading, isFound } = this.#reached({ state, following: read.side });
    const next = new Set<number>();
    for (const step of reading) {
      if (read.atoms.has(step.atom)) next.add(step.next);
    }
    // Forwards a match ends the search for later starts; backwards every start is still wanted.
    const isSearching = state.isSearching && !isFound;
    const to = this.#state({ steps: [...next], side: read.side, isSearching });
    const move = { isFound, to, isOver: next.size === 0 && !isSearching };
    state.moves[id] = move;
    return move;
  }

  /** The reading steps the state stands at, preferred first, up to where a match is found. */
  #reached({ state, following }: { state: State; following: Side }): {
    reading: Extract<Step, { kind: "read" }>[];
    isFound: boolean;
  } {
    const reading: Extract<Step, { kind: "read" }>[] = [];
    const seen = new Set<number>();
    const waiting = [...state.steps, ...(state.isSearching ? [this.#program.start] : [])];
    waiting.reverse();
    let isFound = false;
    for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
      const step = this.#program.steps[at];
      if (!step || seen.has(at)) continue;
      seen.add(at);
      if (step.kind === "read") reading.push(step);
      else if (step.kind === "fork") waiting.push(step.second, step.first);
      else if (step.kind === "found") {
        isFound = true;
        if (!this.#isBackwards) break;
      } else if (this.#holds({ step, side: state.side, following })) {
        waiting.push(step.next);
      }
    }
    return { reading, isFound };
  }

  #holds({
    step: { type, ignoreCase },
    side,
    following,
  }: {
    step: Extract<Step, { kind: "assert" }>;
    side: Side;
    following: Side;
  }): boolean {
    const [left, right] = this.#isBackwards ? [following, side] : [side, following];
    const isWord = (one: Side) => one === SIDE.word || (ignoreCase && one === SIDE.foldedWord);
    switch (type) {
      case "line_start":
        return left === SIDE.edge || left === SIDE.lineBreak;
      case "line_end":
        return right === SIDE.edge || right === SIDE.lineBreak;
      case "word_edge":
        return isWord(left) !== isWord(right);
      case "no_word_edge":
        return isWord(left) === isWord(right);
    }
  }
}

/**
 * Finds one match after another, each in time linear in the text. A pattern whose every match
 * reads on to the end takes that time per match, which a caller bounds with a budget of its own.
 */
export class LinearPattern {
  readonly #forwards: Automaton;
  readonly #backwards: Automaton;

  private constructor({ forwards, backwards }: { forwards: Automaton; backwards: Automaton }) {
    this.#forwards = forwards;
    this.#backwards = backwards;
  }

  /** @throws {LinearPatternError} when the source cannot be run, with why */
  static compile(input: { source: string; ignoreCase: boolean }): LinearPattern {
    const node = parseLinearPattern(input);
    if (matchesNothing(node)) throw new LinearPatternError("The pattern matches an empty text");
    const atoms = new Map<PatternAtom, number>();
    const ahead = new Program({ node, atoms, isBackwards: false });
    const back = new Program({ node, atoms, isBackwards: true });
    const alphabet = new Alphabet([...atoms.keys()]);
    return new LinearPattern({
      forwards: new Automaton({ program: ahead, alphabet, isBackwards: false }),
      backwards: new Automaton({ program: back, alphabet, isBackwards: true }),
    });
  }

  /**
   * The first match at `from` or after it, `[start, end)` in UTF-16, as a list of one or none.
   * Once `shouldStop` says so the search ends early and answers none.
   */
  findNext({
    text,
    from,
    shouldStop = () => false,
  }: {
    text: string;
    from: number;
    shouldStop?: () => boolean;
  }): { start: number; end: number }[] {
    const search = { text, from, isStopped: stopEveryFewSteps(shouldStop) };
    const end = this.#forwards.endOfFirst(search);
    const start = end === -1 ? -1 : this.#backwards.startOf({ ...search, end });
    return start === -1 ? [] : [{ start, end }];
  }
}

/**
 * What Describe it holds in this tab: the member's description and what Langy proposed. The address
 * only names each, so their words reach neither browser history nor page analytics. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { evaluatorProposalSchema, type EvaluatorProposal } from "@langwatch/evaluator-contract";

const KEY_PREFIX = "langwatch:evaluation-proposal:";
const DESCRIPTION_KEY_PREFIX = "langwatch:evaluation-description:";

/** What this page proposed, for a browser that refuses session storage; a reload forgets it. */
const heldHere = new Map<string, EvaluatorProposal>();

type DescriptionKey = Readonly<{ id: string; projectId: string }>;

/** The descriptions this page wrote, for a browser that refuses session storage. */
const descriptionsHere = new Map<string, string>();

/** Named by the project too, so one project's words never open in another. */
function descriptionKeyOf({ id, projectId }: DescriptionKey): string {
  return `${DESCRIPTION_KEY_PREFIX}${projectId}:${id}`;
}

export function newHandoffId(): string {
  // randomUUID is missing on a plain http address, which a self-hosted install may use.
  const words = globalThis.crypto.getRandomValues(new Uint32Array(3));
  return Array.from(words, (word) => word.toString(36)).join("");
}

/** Holds the proposal in this tab and returns the id the editor's address carries. */
export function holdProposal(proposal: EvaluatorProposal): string {
  const id = newHandoffId();
  heldHere.set(id, proposal);
  try {
    globalThis.sessionStorage.setItem(KEY_PREFIX + id, JSON.stringify(proposal));
  } catch {
    // Held in the page above; only a reload would miss it.
    return id;
  }
  return id;
}

/** The proposal held under the id; undefined in another tab, or when it does not read. */
export function heldProposalOf(id: string): EvaluatorProposal | undefined {
  const here = heldHere.get(id);
  if (here) return here;
  try {
    const stored = globalThis.sessionStorage.getItem(KEY_PREFIX + id);
    if (stored === null) return undefined;
    const parsed = evaluatorProposalSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Holds the description under the id its address names, so Back from the editor finds it. */
export function holdDescription({ words, ...named }: DescriptionKey & { words: string }): void {
  const key = descriptionKeyOf(named);
  descriptionsHere.set(key, words);
  try {
    globalThis.sessionStorage.setItem(key, words);
  } catch {
    // Held in the page above; only a reload would miss it.
  }
}

/** The description held under the id for the project; empty in another project or tab. */
export function heldDescriptionOf(named: DescriptionKey): string {
  const key = descriptionKeyOf(named);
  const here = descriptionsHere.get(key);
  if (here !== undefined) return here;
  try {
    return globalThis.sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

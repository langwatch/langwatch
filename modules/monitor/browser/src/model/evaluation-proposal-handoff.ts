/**
 * Hands what Langy proposed to the editor. The tab holds the draft and the address only names it,
 * so the draft's words reach neither browser history nor page analytics. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { evaluatorProposalSchema, type EvaluatorProposal } from "@langwatch/evaluator-contract";

const KEY_PREFIX = "langwatch:evaluation-proposal:";

/** What this page proposed, for a browser that refuses session storage; a reload forgets it. */
const heldHere = new Map<string, EvaluatorProposal>();

function newHandoffId(): string {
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

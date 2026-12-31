/** Model roles per platform surface; keys stable forever (never rename). */

export const MODEL_ROLES = [
  "DEFAULT",
  "FAST",
  "LANGY",
  "EMBEDDINGS",
  "INSTANT_EVALS",
  "JUDGE",
] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

/**
 * The role an unset role answers with once its own scope chain is empty; the resolver and the
 * Default models table both read it. JUDGE reads DEFAULT until LangWatch hosts a judge model.
 */
export const UNSET_ROLE_FALLBACK: Partial<Record<ModelRole, ModelRole>> = {
  LANGY: "DEFAULT",
  JUDGE: "DEFAULT",
};

/** Keys an unset role reads after its fallback role; Langy read the New prompt model first. */
const UNSET_ROLE_LEGACY_KEYS: Partial<Record<ModelRole, readonly string[]>> = {
  LANGY: ["prompt.create_default"],
};

/**
 * Every key an unset role borrows from, in order, each walked across all scopes before the next.
 * The resolver, the defaults snapshot, the table and the drawer all read this one chain.
 */
export function unsetRoleFallbackKeys(role: ModelRole): readonly string[] {
  const fallback = UNSET_ROLE_FALLBACK[role];
  return fallback ? [fallback, ...(UNSET_ROLE_LEGACY_KEYS[role] ?? [])] : [];
}

/** Where the inherited values carry a key a role borrows, kept to models that role can run. */
export function borrowedInheritKey(role: ModelRole, key: string): string {
  return `${role}<${key}`;
}

export function isModelRole(value: string): value is ModelRole {
  return MODEL_ROLES.some((role) => role === value);
}

export interface FeatureDescriptor {
  /** Stable identifier; persisted in `ModelDefault.featureKey` and used in
   *  the typed error. Format: `<area>.<snake_case_name>`. */
  key: string;
  /** Tier this feature defaults to when no per-feature override exists. */
  role: ModelRole;
  /** User-facing label rendered under the role's expanded list and in the
   *  missing-model popup title. */
  displayName: string;
  /** One-line description rendered under the display name in the expand
   *  list and as the popup body subtext. */
  description: string;
}

const REGISTRY: FeatureDescriptor[] = [
  // LANGY — the assistant's own conversation model. Its own role (not
  // DEFAULT) so an org can run Langy on a subscription-billed model (codex)
  // while the playground and evaluations stay on an API-key provider.
  {
    key: "langy.chat",
    role: "LANGY",
    displayName: "Langy",
    description: "The model Langy chats and works with.",
  },

  // DEFAULT — heavy / user-content-creating surfaces.
  {
    key: "prompt.create_default",
    role: "DEFAULT",
    displayName: "New prompt model",
    description: "Model written into a freshly created prompt.",
  },
  {
    key: "evaluator.create_default",
    role: "DEFAULT",
    displayName: "New evaluator model",
    description: "Model written into a freshly created LLM-as-a-judge evaluator.",
  },
  {
    key: "scenarios.user_simulator",
    role: "DEFAULT",
    displayName: "Scenario user simulator",
    description: "Model that role-plays the user in scenario simulations.",
  },
  {
    // DEFAULT-role (never codex-eligible) so a project whose FAST/coding
    // default is a subscription-billed model still resolves a real
    // inference model — see specs/scenarios/simulation-run-model-resolution.feature.
    // Distinct from "scenarios.generator" (FAST role), the authoring assist, not a run.
    key: "scenarios.agent_under_test",
    role: "DEFAULT",
    displayName: "Scenario prompt model",
    description: "Model used when a scenario tests a prompt that doesn't already have one set.",
  },
  {
    key: "workflows.create_default",
    role: "DEFAULT",
    displayName: "New workflow model",
    description: "Starts new workflows with a ready-to-use model.",
  },

  // FAST — assistive / background surfaces.
  {
    key: "traces.ai_search",
    role: "FAST",
    displayName: "AI search",
    description: "Natural-language search over your traces.",
  },
  {
    key: "workflows.commit_message",
    role: "FAST",
    displayName: "Workflow commit messages",
    description: "Auto-generates a commit message when you save a workflow change.",
  },
  {
    key: "studio.autocomplete",
    role: "FAST",
    displayName: "Code editor autocomplete",
    description: "Inline completion in the prompt and workflow editors.",
  },
  {
    key: "scenarios.generator",
    role: "FAST",
    displayName: "Scenario generator",
    description: "Generates synthetic agent scenarios from a goal.",
  },
  {
    key: "datasets.generator",
    role: "FAST",
    displayName: "Dataset generator",
    description: "Generates synthetic dataset rows from a description.",
  },
  {
    key: "translate.text",
    role: "FAST",
    displayName: "Inline translation",
    description: "Translates user-supplied text into English.",
  },
  {
    key: "analytics.topic_clustering_llm",
    role: "FAST",
    // The role column header (FAST) and the EMBEDDINGS counterpart's
    // own row make the LLM-vs-embedding split obvious in context — the
    // "(LLM)" suffix only made the column read like a glossary entry.
    displayName: "Topic clustering",
    description: "Names the clusters surfaced in Analytics → Topics.",
  },
  {
    key: "evaluator.propose",
    role: "FAST",
    displayName: "Describe an evaluation",
    description: "Turns a plain description into an online evaluation to check in the editor.",
  },
  {
    key: "monitor.suggest_evaluators",
    role: "FAST",
    displayName: "Evaluator suggestions",
    description: "Suggests evaluators to build, from the project's latest traces.",
  },
  {
    key: "monitor.rewrite_query",
    role: "FAST",
    displayName: "Edit with Langy",
    description: "Changes which traces or conversations an online evaluation judges, as asked.",
  },
  {
    key: "langy.conversation_title",
    role: "FAST",
    displayName: "Langy chat titles",
    description: "Names each Langy conversation from its messages. Point this at a cheap model.",
  },

  // EMBEDDINGS — single line, no per-feature expand surfaced in the UI.
  {
    key: "analytics.topic_clustering_embeddings",
    role: "EMBEDDINGS",
    // Same de-suffixing rationale as the FAST counterpart above. The
    // EMBEDDINGS column / row header tells the user what kind of model
    // this is without parenthetical clutter.
    displayName: "Topic clustering",
    description: "Vectors used to group similar traces in Analytics → Topics.",
  },

  // INSTANT_EVALS — the decision model Instant Evals classify with (ADR-182).
  {
    key: "instant_eval.judge",
    role: "INSTANT_EVALS",
    displayName: "Instant Evals",
    description: "The decision model Instant Evals and their judged columns run on.",
  },

  // JUDGE — the model scenario runs judge with; unset, it reads DEFAULT (UNSET_ROLE_FALLBACK).
  {
    key: "scenarios.judge",
    role: "JUDGE",
    displayName: "Scenario judge",
    description: "Model that judges whether a scenario met its success criteria.",
  },
];

/**
 * Asserts every key in a feature-descriptor list is unique. Used both at
 * module load (below) and as the surface tests bind to so we can prove
 * the guard fires without monkey-patching the module system.
 */
export function assertUniqueFeatureKeys(features: readonly FeatureDescriptor[]): void {
  const seen = new Set<string>();
  for (const f of features) {
    if (seen.has(f.key)) {
      throw new Error(`Duplicate feature registry key: "${f.key}". Feature keys must be unique.`);
    }
    seen.add(f.key);
  }
}

assertUniqueFeatureKeys(REGISTRY);

export const allFeatures = (): FeatureDescriptor[] => [...REGISTRY];

export const featuresByRole = (role: ModelRole): FeatureDescriptor[] =>
  REGISTRY.filter((f) => f.role === role);

export const findFeatureByKey = (key: string): FeatureDescriptor[] =>
  REGISTRY.filter((f) => f.key === key);

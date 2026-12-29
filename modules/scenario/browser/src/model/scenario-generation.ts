import { z } from "zod";

// ─────────────────────────────────────────────────────────────────────────────
// Schema & Types
// ─────────────────────────────────────────────────────────────────────────────

/** Zod schema for validating AI-generated scenario responses */
export const generatedScenarioSchema = z.object({
  name: z.string(),
  situation: z.string(),
  criteria: z.array(z.string()),
});

/**
 * Represents a generated scenario from the AI
 */
export type GeneratedScenario = z.infer<typeof generatedScenarioSchema>;

/**
 * A handled failure: the endpoint attaches it as `domainError`, and a refusal at the door, which
 * runs before the endpoint, is the body itself.
 */
const serializedHandledErrorSchema = z.object({
  code: z.string(),
  meta: z.record(z.string(), z.unknown()).optional(),
});

/**
 * A handled generation failure with a stable `kind` discriminant
 * (e.g. "missing_provider") so the UI can react beyond showing the
 * message — see ScenarioAIGeneration's settings-link state.
 */
export class ScenarioGenerationError extends Error {
  constructor(
    message: string,
    public readonly kind: string,
    public readonly meta: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ScenarioGenerationError";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Service
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generates (or refines) scenario data from `prompt` via the AI endpoint; throws if
 * the call fails or returns invalid data.
 */
export async function generateScenarioWithAI(
  prompt: string,
  projectId: string,
  currentScenario?: GeneratedScenario | null,
): Promise<GeneratedScenario> {
  const response = await fetch("/api/scenario/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      currentScenario: currentScenario ?? null,
      projectId,
    }),
  });

  // The endpoint answers with JSON on every outcome — 200 success and 4xx/5xx error
  // envelopes alike.
  let payload: { error?: string; domainError?: unknown; scenario?: unknown };
  try {
    payload = await response.json();
  } catch {
    const statusText = response.statusText ? ` ${response.statusText}` : "";
    throw new Error(
      `The server returned an unexpected response (HTTP ${response.status}${statusText}) instead of scenario data. This is usually temporary — please try again in a moment.`,
    );
  }

  if (!response.ok) {
    const handled = serializedHandledErrorSchema.safeParse(payload.domainError ?? payload);
    if (handled.success) {
      throw new ScenarioGenerationError(
        payload.error || "Failed to generate scenario",
        handled.data.code,
        handled.data.meta,
      );
    }
    throw new Error(payload.error || "Failed to generate scenario");
  }

  if (!payload.scenario) {
    throw new Error("Invalid response: missing scenario data");
  }

  const parsed = generatedScenarioSchema.safeParse(payload.scenario);
  if (!parsed.success) {
    throw new Error(`Invalid scenario data: ${parsed.error.message}`);
  }

  return parsed.data;
}

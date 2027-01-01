import { z } from "zod";

// zod's own JSON schema: the same lazy union, already typed, so no recursive annotation to check.
const jsonValueSchema = z.json();

// Kept OUT of `types.ts` on purpose: `types.ts` is imported by `program.ts`,
// which is on the always-loaded cold-start path of every CLI invocation, and
// zod costs ~39ms to load. Only the prompt commands need this schema, and
// they are lazy-loaded behind dynamic imports, so the cost is paid only when
// a prompt command actually runs.
export const localPromptConfigSchema = z
  .object({
    model: z.string().min(1, "Model is required"),
    modelParameters: z
      .object({
        temperature: z.number().optional(),
        max_tokens: z.number().optional(),
        maxTokens: z.number().optional(),
      })
      .loose()
      // Files pulled by an older CLI spell the token limit `maxTokens`.
      .transform(({ maxTokens, ...rest }) =>
        maxTokens === undefined ? rest : { ...rest, max_tokens: rest.max_tokens ?? maxTokens },
      )
      .optional(),
    messages: z
      .array(
        z
          .object({
            role: z.enum(["system", "user", "assistant"]),
            content: z.string().min(1, "Message content cannot be empty"),
          })
          .loose(),
      )
      .min(1, "At least one message is required"),
    // Parameters persist as JSON: parse them AS json so the value's type
    // matches the API contract (the spec's recursive JsonValue) instead of
    // laundering unknowns into a typed pipeline.
    parameters: z.record(z.string(), jsonValueSchema).optional().default({}),
  })
  .loose();

export type LocalPromptConfig = z.infer<typeof localPromptConfigSchema>;

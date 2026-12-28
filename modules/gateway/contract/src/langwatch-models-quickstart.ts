/**
 * The one call the Models overview teaches: a single Decisions request to LangWatch Instant. The
 * process checks this body against the live wire, so the snippet cannot drift from the endpoint.
 */

export const LANGWATCH_MODELS_DOCS_URL = "https://docs.langwatch.ai/ai-gateway/api/decisions";
export const LANGWATCH_MODELS_API_KEYS_PATH = "/settings/api-keys";

export const LANGWATCH_MODELS_QUICKSTART_PATH = "/decisions";

export const LANGWATCH_MODELS_QUICKSTART_BODY = {
  model: "langwatch/instant-preview",
  input: "Where is my order? It was due on Monday and nobody has replied.",
  questions: [
    {
      type: "predicate",
      name: "is_urgent",
      instructions: "The customer is waiting on a late order and has had no reply.",
    },
  ],
} as const;

import { PromptsError } from "./prompts.error";

/**
 * Error class for Prompts API operations.
 * Provides context about the failed operation and the original error.
 */
export class PromptsApiError extends PromptsError {
  constructor(
    message: string,
    public readonly operation: string,
    public readonly originalError?: unknown,
    /** The HTTP status the platform answered with; a body-less refusal is read by it. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = "PromptsApiError";
  }
}

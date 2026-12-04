/**
 * OpenAI's codes for a setting the model does not take: `unsupported_parameter` (say,
 * `reasoning.effort`) and `unsupported_value` (a fixed `temperature`). The platform builds a
 * mediated request, so refusing one of its settings is the platform's to fix (#9442).
 */
export const PROVIDER_UNSUPPORTED_PARAMETER_REASONS: ReadonlySet<string> = new Set([
  "unsupported_parameter",
  "unsupported_value",
]);

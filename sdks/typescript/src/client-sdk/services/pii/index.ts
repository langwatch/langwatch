/**
 * Redact PII with numbered placeholders and put the real values back.
 *
 * The model sees `[NAME_1]` instead of a name. The same value gets the same
 * placeholder within a session, and restoring swaps the placeholders back on
 * the client, so tools run with real values and the user reads a real answer.
 */
import {
  type PiiApiConfig,
  type PiiChatMessage,
  type PiiLevel,
  type PiiRedactResponse,
} from "./pii-api.service";
import { PiiSession } from "./session";

export {
  PiiApiService,
  PiiApiError,
  type PiiApiConfig,
  type PiiChatMessage,
  type PiiEntity,
  type PiiLevel,
  type PiiRedactRequest,
  type PiiRedactResponse,
} from "./pii-api.service";
export {
  PLACEHOLDER_PATTERN,
  StreamRestorer,
  restore,
  restoreJsonText,
  restoreText,
  type PiiMapping,
} from "./restore";
export {
  PiiMappingMismatchError,
  PiiRedactionIncompleteError,
  PiiSession,
  createPiiSession,
  type PiiSessionOptions,
  type TextSlot,
} from "./session";
export { PiiUncoveredEndpointError, wrapOpenAI, type PiiOpenAIOptions } from "./openai";
export { piiMiddleware, type PiiMiddlewareOptions } from "./ai-sdk";

/**
 * Redact texts or chat messages once. Pass the `mapping` of an earlier call
 * to keep its numbering; the answer's `mapping` holds every placeholder.
 */
export const redact = async (
  input: {
    texts?: string[];
    messages?: PiiChatMessage[];
    mapping?: Record<string, string>;
    mappingId?: string;
    level?: PiiLevel;
  },
  config?: PiiApiConfig,
): Promise<PiiRedactResponse> =>
  new PiiSession({
    ...config,
    level: input.level,
    mapping: input.mapping,
    mappingId: input.mappingId,
  }).redact({
    texts: input.texts,
    messages: input.messages,
  });

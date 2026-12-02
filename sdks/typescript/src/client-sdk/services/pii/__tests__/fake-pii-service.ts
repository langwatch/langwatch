/**
 * A stand-in for POST /api/v1/pii/redact that numbers a fixed set of values,
 * following the platform's contract: the mapping passed in keeps its
 * numbers, the same value gets the same placeholder, the answer carries the
 * full mapping.
 */
import type { PiiRedactRequest, PiiRedactResponse } from "../pii-api.service";

const KNOWN_VALUES: Array<[string, string]> = [
  ["alice@acme.com", "EMAIL"],
  ["Alice Smith", "NAME"],
  ["Bob Jones", "NAME"],
  ["12 Main Street", "ADDRESS"],
];

export class FakePiiService {
  readonly requests: PiiRedactRequest[] = [];
  /** When set, every answer carries this mapping id instead of the right one. */
  answerMappingId: string | undefined;

  private redactText(text: string, mapping: Record<string, string>): string {
    text = text.replace(/\[([A-Z][A-Z0-9_]*_[1-9][0-9]*(?:_LITERAL)*)\]/g, "[$1_LITERAL]");
    const byValue = new Map(Object.entries(mapping).map(([key, value]) => [value, key]));
    for (const [value, kind] of KNOWN_VALUES) {
      if (!text.includes(value)) continue;
      let placeholder = byValue.get(value);
      if (!placeholder) {
        const count = Object.keys(mapping).filter((key) => key.startsWith(`[${kind}_`)).length;
        placeholder = `[${kind}_${count + 1}]`;
        mapping[placeholder] = value;
        byValue.set(value, placeholder);
      }
      text = text.split(value).join(placeholder);
    }
    return text;
  }

  async redact(request: PiiRedactRequest): Promise<PiiRedactResponse> {
    this.requests.push(structuredClone(request));
    const mapping = { ...(request.mapping ?? {}) };
    return {
      texts: request.texts?.map((text) => this.redactText(text, mapping)),
      messages: request.messages?.map((message) =>
        typeof message.content === "string"
          ? { ...message, content: this.redactText(message.content, mapping) }
          : message,
      ),
      mapping,
      mappingId: this.answerMappingId ?? request.mappingId ?? "pii_map_test1",
      entities: [],
    };
  }
}

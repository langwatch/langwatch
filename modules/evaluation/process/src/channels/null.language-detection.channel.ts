import {
  type LanguageDetectionChannel,
  LanguageDetectionRouteMissingError,
} from "./language-detection.channel.ts";

/** A deployment without an NLP service: the caller goes to langevals. */
export class NullLanguageDetectionChannel implements LanguageDetectionChannel {
  static create(): NullLanguageDetectionChannel {
    return new NullLanguageDetectionChannel();
  }

  private constructor() {}

  async post(): Promise<Response> {
    throw new LanguageDetectionRouteMissingError({ nlpgoVersion: null });
  }
}

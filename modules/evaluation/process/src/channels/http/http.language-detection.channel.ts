import { nlpInternalSecretHeaders } from "@langwatch/process/nlp-internal-secret";

import type { LangevalsPost, LangevalsPostConfig } from "../langevals.channel.ts";
import {
  type LanguageDetectionChannel,
  LanguageDetectionRouteMissingError,
  NLPGO_VERSION_HEADER,
} from "../language-detection.channel.ts";
import { HttpLangevalsChannel } from "./http.langevals.channel.ts";

/** How an nlpgo without the route answers it: this status, with a body that starts like this. */
const UNKNOWN_ROUTE_STATUS = 502;
const UNKNOWN_ROUTE_BODY = "nlpgo serves only /go/* paths";

/** The langevals post, never staged, with the credential nlpgo asks for. */
export class HttpLanguageDetectionChannel implements LanguageDetectionChannel {
  static create({
    config,
    nlpInternalSecret,
  }: {
    config: LangevalsPostConfig;
    nlpInternalSecret: string | undefined;
  }): HttpLanguageDetectionChannel {
    return new HttpLanguageDetectionChannel(
      HttpLangevalsChannel.create({ config: { ...config, stagingThresholdBytes: undefined } }),
      nlpInternalSecretHeaders({ secret: nlpInternalSecret }),
    );
  }

  private constructor(
    private readonly http: HttpLangevalsChannel,
    private readonly credential: Readonly<Record<string, string>>,
  ) {}

  async post(input: LangevalsPost): Promise<Response> {
    const response = await this.http.post({
      ...input,
      headers: { ...input.headers, ...this.credential },
    });
    if (response.status !== UNKNOWN_ROUTE_STATUS) return response;
    // A proxy in front of nlpgo answers 502 too, so the body decides.
    const body = await response.clone().text();
    if (!body.startsWith(UNKNOWN_ROUTE_BODY)) return response;
    throw new LanguageDetectionRouteMissingError({
      nlpgoVersion: response.headers.get(NLPGO_VERSION_HEADER),
    });
  }
}

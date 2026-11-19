import {
  createSsrfUrlValidator,
  egressRefusalReason,
  fetchValidatedDestination,
  RedirectRefusedError,
  type SsrfUrlValidator,
} from "@langwatch/egress";
import type { ProviderEndpointRefusal } from "@langwatch/model-provider-contract";
import type { PrivateEndpointBindingWire } from "@langwatch/model-provider-contract";

/** One outbound probe's answer, as the credential prober reads it. */
export type ModelProviderEgressResponse = {
  ok: boolean;
  status: number;
  text(): Promise<string>;
};

/** What one credential probe asks of the network. */
type ModelProviderEgressRequest = {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
  /** The calling organization's bound hostnames (ADR-203); a bound host is never resolved. */
  privateEndpoints?: readonly PrivateEndpointBindingWire[];
};

/** What a destination check adds to the deployment's policy for one call. */
export type ModelProviderEgressDestinationOptions = {
  privateEndpoints?: readonly PrivateEndpointBindingWire[];
};

/**
 * The guarded way out of the process, for the credential probe: bare `fetch` is refused since a
 * customer's credential goes to a customer-chosen URL. `isRedirectRefusal` matches by error type
 * because only the implementation knows which class a refused hop raises, not the message.
 */
export abstract class ModelProviderEgress {
  abstract fetch(
    url: string,
    request: ModelProviderEgressRequest,
  ): Promise<ModelProviderEgressResponse>;
  abstract isRedirectRefusal(error: unknown): boolean;
  /** Why the address policy refused the URL before anything was sent. */
  endpointRefusal(error: unknown): ProviderEndpointRefusal | "not_refused" {
    return egressRefusalReason(error) ?? "not_refused";
  }
  /** Throws when the fence would refuse the URL; a saved endpoint is held to the probe's policy. */
  abstract assertDestination(
    url: string,
    options?: ModelProviderEgressDestinationOptions,
  ): Promise<void>;
}

/** The address policy a deployment fences its outbound probes with. */
type ModelProviderEgressPolicy = Readonly<{
  /** Refuse private, loopback and link-local destinations, and names resolving to them. */
  blockLocal: boolean;
  /** The literal hostname allowlist that relaxes the local block, and only it. */
  allowedHosts: readonly string[];
  /**
   * Whether an outbound TLS certificate is verified. Deliberately its own
   * value rather than derived from `blockLocal`: on-prem operators routinely
   * hit self-signed certs, unrelated to whether private addresses are reachable.
   */
  verifyTls: boolean;
}>;

/**
 * The guarded way out of the process for a credential probe against a
 * customer URL, routed through the shared SSRF fence (denylist, private
 * block, IP pinning). Redirects are refused, since one could leak an API key.
 */
export class SsrfModelProviderEgressService extends ModelProviderEgress {
  static create(input: { policy: ModelProviderEgressPolicy }): SsrfModelProviderEgressService {
    return new SsrfModelProviderEgressService(
      createSsrfUrlValidator({
        blockLocal: input.policy.blockLocal,
        allowedHosts: [...input.policy.allowedHosts],
      }),
      input.policy.verifyTls,
    );
  }

  private constructor(
    private readonly validate: SsrfUrlValidator,
    private readonly verifyTls: boolean,
  ) {
    super();
  }

  async fetch(
    url: string,
    request: ModelProviderEgressRequest,
  ): Promise<ModelProviderEgressResponse> {
    const validated = await this.validate(url, { privateEndpoints: request.privateEndpoints });
    const response = await fetchValidatedDestination(
      validated,
      {
        method: request.method,
        headers: request.headers,
        ...(request.body === undefined ? {} : { body: request.body }),
        signal: request.signal,
        followRedirects: false,
      },
      { rejectUnauthorized: this.verifyTls },
    );
    return {
      ok: response.ok,
      status: response.status,
      text: () => response.text(),
    };
  }

  isRedirectRefusal(error: unknown): boolean {
    return error instanceof RedirectRefusedError;
  }

  async assertDestination(
    url: string,
    options?: ModelProviderEgressDestinationOptions,
  ): Promise<void> {
    await this.validate(url, { privateEndpoints: options?.privateEndpoints });
  }
}

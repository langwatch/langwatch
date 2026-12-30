import { isInternalSecretValid } from "../access-policy.ts";
import {
  SurfaceBlankSecretError,
  SurfaceUnconfiguredError,
  SurfaceUnverifiedError,
} from "../errors.ts";
import type { RestCaller, RestIdentity } from "../hosting/api-door.ts";

/** The shortest previous token admitted during a rotation. */
export const MIN_PREVIOUS_TOKEN_LENGTH = 32;

export class BearerIdentity implements RestIdentity {
  readonly #name: string;
  readonly #token: string | undefined;
  readonly #previousToken: string | undefined;
  private constructor(name: string, token: string | undefined, previousToken: string | undefined) {
    this.#name = name;
    this.#token = token;
    this.#previousToken = previousToken;
  }
  /**
   * `previousToken` is also admitted while the secret rotates; unset, blank or shorter than
   * {@link MIN_PREVIOUS_TOKEN_LENGTH} (a placeholder such as "unset") admits `token` only.
   */
  static create(options: {
    name: string;
    token: string | undefined;
    previousToken?: string | undefined;
  }): BearerIdentity {
    const previous =
      (options.previousToken?.trim().length ?? 0) >= MIN_PREVIOUS_TOKEN_LENGTH
        ? options.previousToken
        : undefined;
    return new BearerIdentity(options.name, options.token, previous);
  }
  authenticate(): never {
    throw new SurfaceUnverifiedError(this.#name);
  }
  identify({ request }: { request: Request }): RestCaller {
    if (this.#token === void 0) throw new SurfaceUnconfiguredError(this.#name);

    if (this.#token.trim() === "") throw new SurfaceBlankSecretError(this.#name);

    const token = bearerTokenOf(request.headers.get("authorization"));

    if (token === null || !this.#matchesAnyToken({ token, current: this.#token }))
      throw new SurfaceUnverifiedError(this.#name);

    return {
      actor: null,
      scope: null,
      internal: { type: "internalSecret", secretName: this.#name },
    };
  }
  /** Every candidate is compared, so the timing does not tell which one matched. */
  #matchesAnyToken({ token, current }: { token: string; current: string }): boolean {
    const candidates = this.#previousToken ? [current, this.#previousToken] : [current];
    let matched = false;
    for (const candidate of candidates) {
      const equal = isInternalSecretValid({
        authorizationHeader: `Bearer ${token}`,
        expected: candidate.trim(),
      });
      matched = matched || equal;
    }
    return matched;
  }
}

/** RFC 6750: the "Bearer" scheme in any case, then the token; anything else presents none. */
export function bearerTokenOf(header: string | null): string | null {
  const presented = /^Bearer\s+(.+)$/i.exec(header?.trim() ?? "")?.[1]?.trim();

  return presented ? presented : null;
}

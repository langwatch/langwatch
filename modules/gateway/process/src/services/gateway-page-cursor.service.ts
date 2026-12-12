/**
 * Seals the page cursors the gateway's REST lists hand out (public-rest-api.feature), so a cursor
 * carries nothing a caller can read. Each seal names its list: a cursor one list sealed, one
 * altered, or one never sealed is refused as an invalid cursor.
 */
import { GatewayInvalidCursorError } from "@langwatch/gateway-contract";
import { isMalformedSealedValue, isSealedUnderAnotherKey } from "@langwatch/process-stores";

import type { GatewayCipher } from "../repositories/gateway.repositories.ts";
import { decodeSealedCursor, encodeSealedCursor } from "../rules/gateway-wire-pagination.rules.ts";

const LIST_SEPARATOR = "\n";

type Dependencies = Readonly<{ cipher: GatewayCipher }>;

export class GatewayPageCursorService {
  static create(dependencies: Dependencies): GatewayPageCursorService {
    return new GatewayPageCursorService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  /** The wire form of `list`'s keyset `cursor`. */
  seal({ list, cursor }: { list: string; cursor: string }): string {
    return encodeSealedCursor(this.dependencies.cipher.encrypt(list + LIST_SEPARATOR + cursor));
  }

  /**
   * The keyset a wire cursor resumes `list`'s walk from.
   * @throws {GatewayInvalidCursorError} when `list` did not seal it, or it was altered.
   * Any other cipher failure, such as a missing key, propagates as the server fault it is.
   */
  open({ list, cursor }: { list: string; cursor: string }): string {
    const plaintext = this.unsealed({ sealed: decodeSealedCursor(cursor) });
    const prefix = list + LIST_SEPARATOR;
    if (!plaintext.startsWith(prefix)) throw new GatewayInvalidCursorError();
    return plaintext.slice(prefix.length);
  }

  private unsealed({ sealed }: { sealed: string }): string {
    try {
      return this.dependencies.cipher.decrypt(sealed);
    } catch (error) {
      if (isSealedUnderAnotherKey(error) || isMalformedSealedValue(error)) {
        throw new GatewayInvalidCursorError();
      }
      throw error;
    }
  }
}

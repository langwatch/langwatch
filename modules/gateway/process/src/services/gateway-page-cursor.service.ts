/**
 * Seals the virtual key list's page cursors (public-rest-api.feature), so a cursor carries
 * nothing a caller can read. Each seal names its list: a cursor another list sealed, or one
 * altered, is refused as an invalid cursor.
 */
import { GatewayInvalidCursorError } from "@langwatch/gateway-contract";
import { isMalformedSealedValue, isSealedUnderAnotherKey } from "@langwatch/process-stores";

import type { GatewayCipher } from "../repositories/gateway.repositories.ts";
import {
  decodeSealedCursor,
  encodeSealedCursor,
  isSealedCursor,
} from "../rules/gateway-wire-pagination.rules.ts";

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
   * @throws {GatewayInvalidCursorError} when it claims the sealed form but `list` did not
   *   seal it, or it was altered.
   * Any other cipher failure, such as a missing key, propagates as the server fault it is.
   */
  open({ list, cursor }: { list: string; cursor: string }): string {
    // A plain keyset cursor a server before sealing handed out still resumes, so no walk breaks
    // across the release; it only picks a position, and the caller decodes and checks it.
    // Remove in the release after the first one that seals these cursors.
    if (!isSealedCursor(cursor)) return cursor;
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

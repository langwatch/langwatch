/**
 * Seals the budget list's page cursors (gateway-budget-service.feature): a page read past budgets
 * its reader may not see hands out a cursor after them, and the seal keeps that cursor from naming
 * them. One this list did not seal, or one altered, is refused as an invalid cursor.
 */
import {
  GatewayInvalidCursorError,
  type GatewayBudgetPageInput,
} from "@langwatch/gateway-contract";
import { isMalformedSealedValue, isSealedUnderAnotherKey } from "@langwatch/process-stores";

import type { GatewayCipher } from "../../../repositories/gateway.repositories.ts";
import {
  decodeCreatedAtIdCursor,
  encodeCreatedAtIdCursor,
} from "../../../rules/gateway-wire-pagination.rules.ts";

type Dependencies = Readonly<{ cipher: GatewayCipher }>;

export class GatewayBudgetCursorService {
  static create(dependencies: Dependencies): GatewayBudgetCursorService {
    return new GatewayBudgetCursorService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  /** The sealed form of `cursor`, where the next page starts. */
  seal({ cursor }: { cursor: NonNullable<GatewayBudgetPageInput["cursor"]> }): string {
    return this.dependencies.cipher.encrypt(encodeCreatedAtIdCursor(cursor));
  }

  /**
   * Where a sealed cursor resumes the walk.
   * @throws {GatewayInvalidCursorError} when this list did not seal it, or it was altered.
   * Any other cipher failure, such as a missing key, propagates as the server fault it is.
   */
  open({ sealed }: { sealed: string }): NonNullable<GatewayBudgetPageInput["cursor"]> {
    return decodeCreatedAtIdCursor(this.unsealed({ sealed }));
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

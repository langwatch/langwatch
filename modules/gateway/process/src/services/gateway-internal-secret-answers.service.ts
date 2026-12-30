/**
 * The internal answers that carry secrets: the key's config (provider credentials, the trace
 * export token, A2A headers) and a refreshed Codex token. Each is sealed to the key the gateway
 * offers, plain to an older gateway, and refused under strict (ADR-224 decision 7).
 */
import type { RestDeclaredResult } from "@langwatch/api/rest";
import {
  type gatewayInternalCodexRefreshAnswers,
  gatewayInternalCodexRefreshSchema,
  gatewayInternalConfigAnswers,
  type GatewayInternalProtocol,
} from "@langwatch/gateway-contract";
import type { Logger } from "@langwatch/observability";

import { answer, readJson, refuse } from "../rules/gateway-internal-door.rules.ts";
import type { GatewayInternalSealingService } from "./gateway-internal-sealing.service.ts";

const PRODUCES_JSON = "application/json";

/** Strict and no matching sealing key offered: the answer would carry secrets in the clear. */
const sealingRequired = () =>
  refuse(403, {
    type: "forbidden",
    code: "sealing_required",
    message: "offer the control plane's sealing key in X-LangWatch-Gateway-Sealing-Keys",
  });

export class GatewayInternalSecretAnswersService {
  static create({
    protocol,
    sealing,
    logger,
  }: {
    protocol: GatewayInternalProtocol;
    sealing: GatewayInternalSealingService;
    logger: Logger;
  }): GatewayInternalSecretAnswersService {
    return new GatewayInternalSecretAnswersService(protocol, sealing, logger);
  }

  private constructor(
    private readonly protocol: GatewayInternalProtocol,
    private readonly sealing: GatewayInternalSealingService,
    private readonly logger: Logger,
  ) {}

  /** Keys offered but not held mean a wrong public key or a rotation half done. */
  #decide(sealingKeys: string | undefined): "seal" | "plain" | "refuse" {
    const decision = this.sealing.admits(sealingKeys);
    if (decision !== "seal" && sealingKeys && this.sealing.keyId) {
      this.logger.warn(
        { offered: sealingKeys, held: this.sealing.keyId },
        "gateway offered sealing keys this control plane does not hold",
      );
    }

    return decision;
  }

  async answerCodexRefresh({
    raw,
    sealingKeys,
  }: {
    raw: string;
    sealingKeys: string | undefined;
  }): Promise<RestDeclaredResult<typeof gatewayInternalCodexRefreshAnswers>> {
    const sealing = this.#decide(sealingKeys);
    if (sealing === "refuse") return sealingRequired();
    const parsed = gatewayInternalCodexRefreshSchema.safeParse(readJson(raw));
    if (!parsed.success) {
      return refuse(400, {
        type: "bad_request",
        code: "missing_provider_row_id",
        message: "provider_row_id is required",
      });
    }

    const result = await this.protocol.refreshCodex({
      providerRowId: parsed.data.provider_row_id,
    });
    if (result.status === "unavailable") {
      // Refused by name rather than reported as a dead session: telling a customer to sign in
      // again would loop forever, since this deployment has no provider service to refresh on.
      return refuse(503, {
        type: "unavailable",
        code: "codex_refresh_unavailable",
        message: "this deployment composes no model provider service to refresh a Codex session",
      });
    }
    if (result.status === "not_connected") {
      return refuse(404, {
        type: "codex_not_connected",
        code: "codex_not_connected",
        message: "no connected Codex account on this provider",
      });
    }
    if (result.status === "session_expired") {
      this.logger.warn(
        { providerRowId: parsed.data.provider_row_id },
        "codex session expired; user must sign in again",
      );
      return refuse(401, {
        type: "codex_session_expired",
        code: "codex_session_expired",
        message: "OpenAI session expired; sign in to Codex again",
      });
    }

    const refreshed = { access_token: result.accessToken, account_id: result.accountId };
    if (sealing === "seal") {
      return answer(this.sealing.seal({ boundTo: parsed.data.provider_row_id, answer: refreshed }));
    }

    return answer(refreshed);
  }

  async answerConfig({
    vkId,
    ifNoneMatch,
    sealingKeys,
  }: {
    vkId: string;
    ifNoneMatch: string | undefined;
    sealingKeys: string | undefined;
  }): Promise<RestDeclaredResult<typeof gatewayInternalConfigAnswers>> {
    const sealing = this.#decide(sealingKeys);
    if (sealing === "refuse") return sealingRequired();
    const vk = await this.protocol.findVirtualKeyForConfig(vkId);
    if (!vk) {
      return refuse(404, {
        type: "invalid_api_key",
        code: "virtual_key_not_found",
        message: "unknown virtual key",
      });
    }

    const currentETag = await this.protocol.configVersionToken(vk);
    const headers = {
      "content-type": PRODUCES_JSON,
      ETag: currentETag,
      "Cache-Control": "no-store",
    };
    if (ifNoneMatch && ifNoneMatch === currentETag) {
      return { status: 304 as const, body: void 0, headers };
    }

    // EC4: materialising stamps current-period spend (sumMerge from the rollup) onto each
    // applicable budget, so the gateway's Precheck sees fresh state after a BUDGET_UPDATED
    // eviction instead of the stale spentUsd column no writer updates.
    const payload = gatewayInternalConfigAnswers[200].parse(
      await this.protocol.materialiseConfig(vk),
    );
    return {
      status: 200 as const,
      headers,
      body: sealing === "seal" ? this.sealing.seal({ boundTo: vkId, answer: payload }) : payload,
    };
  }
}

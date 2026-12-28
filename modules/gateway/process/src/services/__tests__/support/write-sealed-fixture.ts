/**
 * Writes services/aigateway/adapters/controlplane/testdata/sealed_config_answer.json with the
 * control plane's own sealer, so the Go gateway's test opens what this side seals.
 * Run from the repository root with node, giving this file's path.
 */
import { writeFileSync } from "node:fs";

import { GatewayInternalSealingService } from "../../gateway-internal-sealing.service.ts";
import { testSealingKeyPair } from "./sealed-answer.ts";

const VK_ID = "vk_fixture";
const PLAIN = {
  providers: [{ id: "mp_1", type: "openai", credentials: { api_key: "sk-fixture-not-a-key" } }],
  project_otlp_token: "lw-fixture-token",
  models_allowed: ["openai/gpt-5-mini"],
};
const pair = testSealingKeyPair();
const sealing = GatewayInternalSealingService.create({ publicKey: pair.publicKey, strict: false });
const fixture = {
  private_key: pair.privateKey,
  vk_id: VK_ID,
  envelope: sealing.seal({ boundTo: VK_ID, answer: PLAIN }).sealed,
  plain: PLAIN,
};

writeFileSync(
  new URL(
    "../../../../../../../services/aigateway/adapters/controlplane/testdata/sealed_config_answer.json",
    import.meta.url,
  ),
  `${JSON.stringify(fixture, null, 2)}\n`,
);

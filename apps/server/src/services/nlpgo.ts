import { nowInstant } from "@langwatch/time";

import { DEFAULT_LOG_LEVEL } from "../shared/log-level.ts";
import type { RuntimeContext } from "../shared/runtime-contract.ts";
import { appRoot } from "./app-dir.ts";
import type { EventBus } from "./event-bus.ts";
import { httpGetCheck, pollUntilHealthy } from "./health.ts";
import { nlpgoOfflineEnv } from "./offline-defaults.ts";
import { servicePaths } from "./paths.ts";
import { supervise, type SupervisedHandle } from "./spawn.ts";

/**
 * The Go-native NLP service (services/nlpgo) — the only NLP engine.
 * Reuses the mono-binary already downloaded for aigateway, dispatched as
 * `nlpgo`.
 */

/** Only the app may hold these: the engine verifies bindings and must never sign them. */
const APP_ONLY_ENV = ["LANGWATCH_PRIVATE_ENDPOINTS_SIGNING_KEY"] as const;

/** The shell's and .env's variables the engine inherits, .env winning, minus APP_ONLY_ENV. */
export function nlpgoInheritedEnv({
  processEnv,
  envFromFile,
}: {
  processEnv: Record<string, string | undefined>;
  envFromFile: Record<string, string>;
}): Record<string, string | undefined> {
  const env = { ...processEnv, ...envFromFile };
  for (const name of APP_ONLY_ENV) delete env[name];
  return env;
}

/** Health: /healthz (chi-routed liveness in services/nlpgo/adapters/httpapi). */
export async function startNlpgo(
  ctx: RuntimeContext,
  bus: EventBus,
  envFromFile: Record<string, string>,
): Promise<SupervisedHandle> {
  bus.emit({ type: "starting", service: "nlpgo" as never });
  const start = nowInstant().epochMilliseconds;

  // Reuse the aigateway predep's mono-binary — same `cmd/service` build,
  // dispatched here as `nlpgo` instead of `aigateway`. Saves us shipping
  // a separate GH release artifact + a separate predep.
  const binary = ctx.predeps.aigateway?.resolvedPath;
  if (!binary) throw new Error("aigateway/nlpgo monobinary predep not resolved");

  const sp = servicePaths(ctx.paths);
  const handle = supervise({
    spec: {
      name: "nlpgo",
      command: binary,
      args: ["nlpgo"],
      env: {
        // Defaults first so the user's shell and .env override them.
        ...nlpgoOfflineEnv({ appRootDir: appRoot() }),
        ...nlpgoInheritedEnv({ processEnv: process.env, envFromFile }),
        SERVER_ADDR: `:${ctx.ports.nlp}`,
        // Engine pointer back to the langwatch app for evaluator +
        // agent-workflow callbacks. /api/* routes terminate inside the
        // langwatch process.
        NLPGO_ENGINE_LANGWATCH_BASE_URL: `http://127.0.0.1:${ctx.ports.backend}`,
        // OTel exporter target. Set explicitly for .env backward compat.
        LANGWATCH_ENDPOINT: `http://127.0.0.1:${ctx.ports.backend}`,
        LOG_FORMAT: "pretty",
        LOG_LEVEL: ctx.logLevel ?? DEFAULT_LOG_LEVEL,
      },
    },
    paths: sp,
    bus,
  });

  const ready = await pollUntilHealthy({
    handle,
    check: httpGetCheck(`http://127.0.0.1:${ctx.ports.nlp}/healthz`),
    timeoutMs: 30_000,
  });
  if (!ready.ok) {
    await handle.stop();
    throw new Error(`nlpgo did not become healthy: ${ready.reason}`);
  }
  bus.emit({
    type: "healthy",
    service: "nlpgo" as never,
    durationMs: nowInstant().epochMilliseconds - start,
  });
  return handle;
}

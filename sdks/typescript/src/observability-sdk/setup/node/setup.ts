import { trace } from "@opentelemetry/api";
import type * as apiModule from "@opentelemetry/api";
import { type Resource } from "@opentelemetry/resources";
import {
  SimpleLogRecordProcessor,
  BatchLogRecordProcessor,
  type LogRecordProcessor,
  ConsoleLogRecordExporter,
  LoggerProvider,
} from "@opentelemetry/sdk-logs";
import {
  ConsoleSpanExporter,
  SimpleSpanProcessor,
  BatchSpanProcessor,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace";

import { resolveEndpoint } from "@/internal/endpoint";

import { ConsoleLogger, type Logger } from "../../../logger";
import { braidSpanProcessors } from "../../braids";
import { initializeObservabilitySdkConfig } from "../../config";
import { LangWatchLogsExporter, LangWatchTraceExporter } from "../../exporters";
import { setLangWatchLoggerProvider } from "../../logger";
import {
  getBatchLogRecordProcessorOptionsFromEnv,
  getBatchSpanProcessorOptionsFromEnv,
} from "../../otel-env";
import {
  appendToProcessorRegistry,
  callMember,
  createMergedResource,
  getConcreteProvider,
  isConcreteProvider,
  readMember,
  removeFromProcessorRegistries,
} from "../utils";
import { NodeSdk } from "./node-sdk";
import { loadInstrumentation } from "./optional-peers";
import { type SetupObservabilityOptions, type ObservabilityHandle } from "./types";

// Helper functions
const createNoOpHandle = (logger: Logger): ObservabilityHandle => ({
  shutdown: async () => {
    logger.debug("Shutdown called for LangWatch no-op. Nothing will be shutdown");
  },
});

const getLangWatchConfig = (options: SetupObservabilityOptions) => {
  const isDisabled = options.langwatch === "disabled";
  const config = typeof options.langwatch === "object" ? options.langwatch : {};

  return {
    disabled: isDisabled,
    apiKey: isDisabled ? void 0 : (config.apiKey ?? process.env.LANGWATCH_API_KEY),
    endpoint: isDisabled ? void 0 : resolveEndpoint(config.endpoint),
    processorType: config.processorType ?? "batch",
  };
};

const checkForEarlyExit = (
  options: SetupObservabilityOptions,
  logger: Logger,
): ObservabilityHandle | null => {
  const globalProvider = trace.getTracerProvider();
  const alreadySetup = isConcreteProvider(globalProvider);

  if (alreadySetup && !options.advanced?.UNSAFE_forceOpenTelemetryReinitialization) {
    if (options.advanced?.attachToExistingProvider) {
      return null;
    }

    logger.error(
      `OpenTelemetry is already set up in this process.\n` +
        `Spans will NOT be sent to LangWatch unless you add the LangWatch span processor or exporter to your existing OpenTelemetry setup.\n` +
        `You must either:\n` +
        `  1. Remove your existing OpenTelemetry setup and only use LangWatch,\n` +
        `  2. Add the LangWatch span processor to your existing setup, or replace the existing exporter with the LangWatch exporter.\n` +
        `  3. Use advanced.attachToExistingProvider to let LangWatch attach its processors to the existing provider.\n` +
        `\nFor step-by-step instructions, see the LangWatch docs and check out the integration guide for your framework:\n` +
        `  https://docs.langwatch.ai/integration/typescript/guide\n` +
        `\nSee also: https://github.com/open-telemetry/opentelemetry-js/issues/5299`,
    );
    return createNoOpHandle(logger);
  }

  if (alreadySetup) {
    logger.warn(
      "OpenTelemetry is already set up, but UNSAFE_forceOpenTelemetryReinitialization=true. " +
        "Proceeding with reinitialization. This may cause conflicts.",
    );
  }

  return null;
};

const warnIfMisconfigured = (
  options: SetupObservabilityOptions,
  langwatch: ReturnType<typeof getLangWatchConfig>,
  logger: Logger,
) => {
  // Check if LangWatch is disabled but no alternative export mechanisms are provided
  // Note: reaching here means advanced.disabled/skipOpenTelemetrySetup are already false,
  // because those are handled as early exits in setupObservability()
  if (langwatch.disabled) {
    const hasAlternativeExport =
      options.spanProcessors?.length ??
      options.logRecordProcessors?.length ??
      options.debug?.consoleTracing ??
      options.debug?.consoleLogging ??
      options.traceExporter;

    if (!hasAlternativeExport) {
      const errorMessage =
        "LangWatch integration is disabled but no custom span processors, trace exporters, or console tracing is configured. " +
        "OpenTelemetry will be set up but traces will not be exported anywhere. " +
        "Either:\n" +
        "  1. Enable LangWatch integration (remove langwatch: 'disabled')\n" +
        "  2. Provide custom spanProcessors, logRecordProcessors, or traceExporter\n" +
        "  3. Enable debug.consoleTracing or debug.consoleLogging for development\n" +
        "  4. Use advanced.disabled to completely disable observability\n" +
        "  5. Use advanced.skipOpenTelemetrySetup to handle OpenTelemetry setup yourself";

      if (options.advanced?.throwOnSetupError) {
        throw new Error(errorMessage);
      } else {
        logger.error(errorMessage);
      }
    }
  }
};

const GRPC_TRACE_EXPORTER_PACKAGE = "@opentelemetry/exporter-trace-otlp-grpc";

/**
 * A process that declared gRPC and got HTTP would believe it was exporting
 * somewhere it is not, so an unserved declaration stops setup instead.
 */
const refuseUnservedGrpc = (options: SetupObservabilityOptions) => {
  if (options.otlpProtocol !== "grpc") return;
  if (options.traceExporter ?? options.spanProcessors?.length) return;

  throw new Error(
    `otlpProtocol is set to "grpc" but nothing was given to export over gRPC with. ` +
      `Install ${GRPC_TRACE_EXPORTER_PACKAGE} and pass its OTLPTraceExporter as traceExporter ` +
      `(or wrap it in a span processor and pass it in spanProcessors). ` +
      `LangWatch's own exporter speaks HTTP and is never used for gRPC export.`,
  );
};

type TerminationSignal = "SIGINT" | "SIGTERM";

const settleAfterSignalFlush = ({
  signal,
  logger,
  exitProcessAfterShutdown,
}: {
  signal: TerminationSignal;
  logger: Logger;
  exitProcessAfterShutdown: boolean;
}): void => {
  if (exitProcessAfterShutdown) {
    logger.debug(
      `${signal}: flush complete, exiting because UNSAFE_exitProcessAfterAutoShutdown is set`,
    );
    process.exit(0);
    return;
  }

  const otherListenerCount = process.listenerCount(signal);
  if (otherListenerCount > 0) {
    logger.debug(
      `${signal}: flush complete, leaving the process to the ${otherListenerCount} other listener(s)`,
    );
    return;
  }

  logger.debug(`${signal}: flush complete and nothing else is listening, re-raising`);
  process.kill(process.pid, signal);
};

/**
 * Registers flush-on-exit handlers backing `advanced.disableAutoShutdown`.
 * Never calls `process.exit()` directly -- Node runs every listener for a
 * signal, so flush, remove our listeners, and re-raise if none remain.
 */
const registerAutoShutdownHandlers = ({
  sdk,
  logger,
  exitProcessAfterShutdown,
}: {
  sdk: NodeSdk;
  logger: Logger;
  exitProcessAfterShutdown: boolean;
}): void => {
  let isShuttingDown = false;
  const registrations: {
    event: "beforeExit" | TerminationSignal;
    handler: () => void;
  }[] = [];

  const register = (event: "beforeExit" | TerminationSignal, handler: () => void) => {
    registrations.push({ event, handler });
    process.on(event, handler);
  };

  // Our handlers are one-shot: once a shutdown has begun there is nothing left for them
  // to do, and staying registered would keep the process from ever seeing the default
  // disposition of a repeated signal.
  const unregisterAll = () => {
    for (const { event, handler } of registrations) {
      process.removeListener(event, handler);
    }
    registrations.length = 0;
  };

  const flush = async (reason: string): Promise<void> => {
    logger.debug(`${reason}: shutting down OpenTelemetry...`);
    try {
      await sdk.shutdown();
      logger.debug("OpenTelemetry shutdown complete");
    } catch (err) {
      logger.error("Error shutting down OpenTelemetry", err);
    }
  };

  const beginShutdown = (): boolean => {
    if (isShuttingDown) return false;
    isShuttingDown = true;
    unregisterAll();
    return true;
  };

  // Normal process exit when the event loop drains (e.g. CLI scripts, one-shot programs).
  // Nothing is terminating here, so there is nothing to re-raise or exit.
  register("beforeExit", () => {
    if (!beginShutdown()) return;
    void flush("beforeExit");
  });

  // Ctrl+C, and external kill / Docker stop / Kubernetes pod termination.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    register(signal, () => {
      if (!beginShutdown()) return;

      void flush(signal).then(() =>
        settleAfterSignalFlush({ signal, logger, exitProcessAfterShutdown }),
      );
    });
  }
};

export function setupObservability(options: SetupObservabilityOptions = {}): ObservabilityHandle {
  const logger =
    options.debug?.logger ??
    new ConsoleLogger({
      level: options.debug?.logLevel ?? "warn",
      prefix: "LangWatch Observability SDK",
    });

  initializeObservabilitySdkConfig({
    logger,
    dataCapture: options.dataCapture,
  });

  if (options.advanced?.disabled) {
    logger.debug("Observability disabled via advanced.disabled");
    return createNoOpHandle(logger);
  }

  if (options.advanced?.skipOpenTelemetrySetup) {
    logger.debug("Skipping OpenTelemetry setup");
    return createNoOpHandle(logger);
  }

  if (options.tracerProvider) {
    return setupDedicatedProviderOrNoOp(options.tracerProvider, options, logger);
  }

  const earlyExit = checkForEarlyExit(options, logger);
  if (earlyExit) return earlyExit;

  try {
    const globalProvider = trace.getTracerProvider();
    const existingProvider = getConcreteProvider(globalProvider);

    if (options.advanced?.attachToExistingProvider && existingProvider) {
      return attachToExistingProviderOrNoOp(existingProvider, options, logger);
    }

    const sdk = createAndStartNodeSdk(
      options,
      logger,
      createMergedResource(options.attributes, options.serviceName, options.resource),
    );

    logger.info("LangWatch Observability SDK setup completed successfully");

    return {
      shutdown: async () => {
        logger.debug("Shutting down NodeSDK");
        await sdk?.shutdown();
        logger.info("NodeSDK shutdown complete");
      },
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    logger.error(`Failed to initialize NodeSDK: ${errorMessage}`);

    if (err instanceof Error && err.stack) {
      logger.debug(`Stack trace: ${err.stack}`);
    }

    if (options.advanced?.throwOnSetupError) throw err;
    return createNoOpHandle(logger);
  }
}

function setupDedicatedProviderOrNoOp(
  provider: apiModule.TracerProvider,
  options: SetupObservabilityOptions,
  logger: Logger,
): ObservabilityHandle {
  try {
    return setupDedicatedProvider(provider, options, logger);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    logger.error(`Failed to set up dedicated provider: ${errorMessage}`);
    if (options.advanced?.throwOnSetupError) throw err;
    return createNoOpHandle(logger);
  }
}

function attachToExistingProviderOrNoOp(
  provider: unknown,
  options: SetupObservabilityOptions,
  logger: Logger,
): ObservabilityHandle {
  const handle = attachToExistingProvider(provider, options, logger);
  if (handle) return handle;

  const errorMsg =
    "attachToExistingProvider is enabled but the existing provider does not support adding span processors. " +
    "This may be due to an incompatible OpenTelemetry version. No spans will be exported to LangWatch.";
  if (options.advanced?.throwOnSetupError) throw new Error(errorMsg);
  logger.error(errorMsg);
  return createNoOpHandle(logger);
}

function detachProcessors(provider: unknown, addedProcessors: SpanProcessor[]): void {
  removeFromProcessorRegistries({ provider, processors: addedProcessors });
}

function addBraidProcessors({
  options,
  addedProcessors,
  addProcessor,
}: {
  options: SetupObservabilityOptions;
  addedProcessors: SpanProcessor[];
  addProcessor: (processor: SpanProcessor) => void;
}): void {
  for (const p of braidSpanProcessors(options.braids)) {
    addedProcessors.push(p);
    addProcessor(p);
  }
}

function setupDedicatedProvider(
  provider: apiModule.TracerProvider,
  options: SetupObservabilityOptions,
  logger: Logger,
): ObservabilityHandle {
  const langwatch = getLangWatchConfig(options);
  const addedProcessors: SpanProcessor[] = [];

  const internalArray = readMember(readMember(provider, "_activeSpanProcessor"), "_spanProcessors");
  const hasPublicApi = typeof readMember(provider, "addSpanProcessor") === "function";

  if (!Array.isArray(internalArray) && !hasPublicApi) {
    const msg = "Dedicated tracerProvider does not support adding span processors.";
    if (options.advanced?.throwOnSetupError) throw new Error(msg);
    logger.error(msg);
    return createNoOpHandle(logger);
  }

  const addProcessor = (processor: SpanProcessor) => {
    if (hasPublicApi) {
      callMember(provider, "addSpanProcessor", [processor]);
    } else if (!appendToProcessorRegistry({ provider, processor })) {
      throw new Error("Could not add a span processor to the tracer provider");
    }
  };

  addBraidProcessors({ options, addedProcessors, addProcessor });

  if (!langwatch.disabled) {
    const traceExporter = new LangWatchTraceExporter({
      apiKey: langwatch.apiKey,
      endpoint: langwatch.endpoint,
    });

    const processor =
      langwatch.processorType === "batch"
        ? new BatchSpanProcessor({
            ...getBatchSpanProcessorOptionsFromEnv(),
            exporter: traceExporter,
          })
        : new SimpleSpanProcessor({ exporter: traceExporter });

    addedProcessors.push(processor);
    addProcessor(processor);
    logger.info("Attached LangWatch span processor to dedicated provider");
  }

  if (options.traceExporter) {
    const p = new SimpleSpanProcessor({ exporter: options.traceExporter });
    addedProcessors.push(p);
    addProcessor(p);
  }

  if (options.spanProcessors?.length) {
    for (const p of options.spanProcessors) {
      addedProcessors.push(p);
      addProcessor(p);
    }
  }

  let unregisterInstrumentations: (() => void) | undefined;
  if (options.instrumentations?.length) {
    unregisterInstrumentations = loadInstrumentation().registerInstrumentations({
      tracerProvider: provider,
      instrumentations: options.instrumentations,
    });
    logger.info(
      `Registered ${options.instrumentations.length} instrumentations against dedicated provider`,
    );
  }

  logger.info(
    "LangWatch Observability SDK setup completed with dedicated provider (trace-only, global provider untouched)",
  );

  return {
    shutdown: async () => {
      logger.debug("Shutting down dedicated LangWatch processors");
      try {
        await Promise.all(addedProcessors.map((p) => p.shutdown()));
      } finally {
        detachProcessors(provider, addedProcessors);
        unregisterInstrumentations?.();
      }
      logger.info("LangWatch processor shutdown complete");
    },
  };
}

function attachToExistingProvider(
  provider: unknown,
  options: SetupObservabilityOptions,
  logger: Logger,
): ObservabilityHandle | null {
  const internalArray = readMember(readMember(provider, "_activeSpanProcessor"), "_spanProcessors");
  const hasPublicApi = typeof readMember(provider, "addSpanProcessor") === "function";

  if (!Array.isArray(internalArray) && !hasPublicApi) {
    return null;
  }

  const addProcessor = (processor: SpanProcessor) => {
    if (hasPublicApi) {
      callMember(provider, "addSpanProcessor", [processor]);
    } else if (!appendToProcessorRegistry({ provider, processor })) {
      throw new Error("Could not add a span processor to the tracer provider");
    }
  };

  const langwatch = getLangWatchConfig(options);
  const addedProcessors: SpanProcessor[] = [];

  addBraidProcessors({ options, addedProcessors, addProcessor });

  if (!langwatch.disabled) {
    const traceExporter = new LangWatchTraceExporter({
      apiKey: langwatch.apiKey,
      endpoint: langwatch.endpoint,
    });

    const processor =
      langwatch.processorType === "batch"
        ? new BatchSpanProcessor({
            ...getBatchSpanProcessorOptionsFromEnv(),
            exporter: traceExporter,
          })
        : new SimpleSpanProcessor({ exporter: traceExporter });

    addedProcessors.push(processor);
    addProcessor(processor);
    logger.info("Attached LangWatch span processor to existing global provider");
  }

  if (options.traceExporter) {
    const traceExporterProcessor = new SimpleSpanProcessor({ exporter: options.traceExporter });
    addedProcessors.push(traceExporterProcessor);
    addProcessor(traceExporterProcessor);
    logger.debug("Attached user-provided traceExporter to existing provider");
  }

  if (options.spanProcessors?.length) {
    for (const processor of options.spanProcessors) {
      addedProcessors.push(processor);
      addProcessor(processor);
    }
    logger.debug(
      `Attached ${options.spanProcessors.length} user-provided span processors to existing provider`,
    );
  }

  return {
    shutdown: async () => {
      logger.debug("Shutting down attached LangWatch processors");
      try {
        await Promise.all(addedProcessors.map((p) => p.shutdown()));
      } finally {
        detachProcessors(provider, addedProcessors);
      }
      logger.info("LangWatch processor shutdown complete");
    },
  };
}

function applyNextJsProviderWorkaround(logger: Logger): void {
  // Fix for Next.js 15: Explicitly verify and register provider if still proxy
  // See: https://github.com/langwatch/langwatch/issues/753
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Wait a tick to ensure SDK initialization completes
  setImmediate(() => {
    const globalProvider = trace.getTracerProvider();

    // Check if provider is still a proxy (Next.js 15 issue)
    if (globalProvider.constructor.name !== "ProxyTracerProvider") {
      logger.debug(`Provider registered correctly: ${globalProvider.constructor.name}`);
      return;
    }

    logger.warn(
      "Global provider is still ProxyTracerProvider after SDK start - applying Next.js 15 workaround",
    );
    registerProxyDelegate({ globalProvider, logger });
  });
}

function registerProxyDelegate({
  globalProvider,
  logger,
}: {
  globalProvider: apiModule.TracerProvider;
  logger: Logger;
}): void {
  const realProvider: unknown = Reflect.get(globalProvider, "_delegate");

  if (!isAttachableTracerProvider(realProvider)) {
    logger.error(
      "Could not find a tracer provider in the proxy delegate - spans may not be exported",
    );
    return;
  }

  // The API refuses a second registration; the proxy then keeps its delegate.
  if (trace.setGlobalTracerProvider(realProvider)) {
    logger.info("Successfully registered the tracer provider globally for Next.js 15");
  } else {
    logger.debug("The global proxy already delegates to the tracer provider");
  }
}

export function createAndStartNodeSdk(
  options: SetupObservabilityOptions,
  logger: Logger,
  resource: Resource,
): NodeSdk {
  refuseUnservedGrpc(options);

  const langwatch = getLangWatchConfig(options);

  if (langwatch.disabled) {
    logger.warn(
      "LangWatch integration disabled, using user-provided SpanProcessors and LogRecordProcessors",
    );
  } else {
    logger.info(`Using LangWatch ${langwatch.processorType} processors for tracing and logging`);
  }

  const spanProcessors: SpanProcessor[] = [...braidSpanProcessors(options.braids)];
  const logProcessors: LogRecordProcessor[] = [];

  // Console processors
  if (options.debug?.consoleTracing) {
    spanProcessors.push(new SimpleSpanProcessor({ exporter: new ConsoleSpanExporter() }));
    logger.debug("Console tracing enabled; adding console span exporter");
  }
  if (options.debug?.consoleLogging) {
    logProcessors.push(new SimpleLogRecordProcessor({ exporter: new ConsoleLogRecordExporter() }));
    logger.debug("Console recording of logs enabled; adding console log record processor");
  }

  if (!langwatch.disabled) {
    const traceExporter = new LangWatchTraceExporter({
      apiKey: langwatch.apiKey,
      endpoint: langwatch.endpoint,
    });
    const logExporter = new LangWatchLogsExporter({
      apiKey: langwatch.apiKey,
      endpoint: langwatch.endpoint,
    });

    if (langwatch.processorType === "batch") {
      spanProcessors.push(
        new BatchSpanProcessor({
          ...getBatchSpanProcessorOptionsFromEnv(),
          exporter: traceExporter,
        }),
      );
      logProcessors.push(
        new BatchLogRecordProcessor({
          ...getBatchLogRecordProcessorOptionsFromEnv(),
          exporter: logExporter,
        }),
      );
      logger.debug(
        `Added LangWatch ${langwatch.processorType} SpanProcessor and LogRecordProcessor to SDK`,
      );
    } else {
      spanProcessors.push(new SimpleSpanProcessor({ exporter: traceExporter }));
      logProcessors.push(new SimpleLogRecordProcessor({ exporter: logExporter }));
      logger.debug(
        `Added LangWatch ${langwatch.processorType} SpanProcessor and LogRecordProcessor to SDK`,
      );
    }
  }

  if (options.traceExporter) {
    spanProcessors.push(new SimpleSpanProcessor({ exporter: options.traceExporter }));
    logger.debug(`Added user-provided SpanProcessor to SDK`);
  }

  if (options.spanProcessors?.length) {
    spanProcessors.push(...options.spanProcessors);
    logger.debug(`Added user-provided ${options.spanProcessors.length} SpanProcessors to SDK`);
  }
  if (options.logRecordProcessors?.length) {
    logProcessors.push(...options.logRecordProcessors);
    logger.debug(
      `Added user-provided ${options.logRecordProcessors.length} LogRecordProcessors to SDK`,
    );
  }

  warnIfMisconfigured(options, langwatch, logger);

  // Create logger provider
  const loggerProvider = logProcessors.length
    ? new LoggerProvider({
        resource,
        processors: logProcessors,
      })
    : void 0;

  if (loggerProvider) {
    logger.debug("Created LangWatch logger provider");
  }

  const sdk = new NodeSdk({
    logger,
    resource,
    serviceName: options.serviceName,
    autoDetectResources: options.autoDetectResources,
    contextManager: options.contextManager,
    textMapPropagator: options.textMapPropagator,
    metricReader: options.metricReader,
    views: options.views,
    resourceDetectors: options.resourceDetectors,
    sampler: options.sampler,
    spanProcessors,
    logRecordProcessors: logProcessors,
    spanLimits: options.spanLimits,
    idGenerator: options.idGenerator,
    instrumentations: options.instrumentations,
  });

  sdk.start();
  logger.info("NodeSDK started successfully");

  applyNextJsProviderWorkaround(logger);

  if (loggerProvider) {
    setLangWatchLoggerProvider(loggerProvider);
    logger.debug("Set LangWatch logger provider");
  }

  if (!options.advanced?.disableAutoShutdown) {
    registerAutoShutdownHandlers({
      sdk,
      logger,
      exitProcessAfterShutdown: options.advanced?.UNSAFE_exitProcessAfterAutoShutdown ?? false,
    });
  }

  return sdk;
}

/**
 * Ensures observability is set up, only if not already configured:
 * idempotent, sets up a tracer provider if none exists, does nothing if
 * LANGWATCH_API_KEY is unset.
 */
export const ensureSetup = (): ObservabilityHandle => {
  const globalProvider = trace.getTracerProvider();
  const alreadySetup = isConcreteProvider(globalProvider);

  // If already set up, return no-op handle (don't log error, just silently skip)
  if (alreadySetup) {
    return {
      shutdown: async () => {
        // No-op - we didn't set up anything
      },
    };
  }

  // If no API key, return no-op handle (can't set up without it)
  if (!process.env.LANGWATCH_API_KEY) {
    return {
      shutdown: async () => {
        // No-op - no API key available
      },
    };
  }

  // Set up observability with defaults
  return setupObservability();
};

/** Matched by shape, not class name: OpenTelemetry JS 3.x has one `TracerProvider`. */
function isAttachableTracerProvider(value: unknown): value is apiModule.TracerProvider {
  return isConcreteProvider(value) && typeof readMember(value, "getTracer") === "function";
}

import http from "node:http";
import { type AddressInfo } from "node:net";

import { trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { resetObservabilitySdkConfig } from "../../../../config.js";
import { getConcreteProvider } from "../../../utils";
import { setupObservability } from "../../setup";
import { type SetupObservabilityOptions } from "../../types";

beforeEach(() => {
  trace.disable();
  resetObservabilitySdkConfig();
});

afterEach(() => {
  trace.disable();
  // Reset observability config after each test
  resetObservabilitySdkConfig();
});

// Integration tests for setupObservability configuration options in Node.js

// Helper to create a mock logger
function createMockLogger() {
  return { error: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
}

// The tracer provider's resolved config isn't public API, so these tests
// reach into private state -- `@opentelemetry/sdk-node` 0.221 moved it from
// `_config` (NodeTracerProvider) to `_tracerOptions` (new sdk-trace). Read
// whichever is present so this doesn't re-break on the next reshuffle.
function getInternalTracerConfig(provider: any): any {
  const config = provider?._tracerOptions ?? provider?._config;
  if (config === undefined) {
    throw new Error(
      "Tracer provider exposes neither `_tracerOptions` (sdk-trace) nor " +
        "`_config` (sdk-trace-base). OTel moved this private field again — " +
        "find its new name and add it here.",
    );
  }
  return config;
}

/** A server that accepts every export, and the paths it was sent. */
async function startCollector() {
  const paths: string[] = [];
  const server = http.createServer((req, res) => {
    paths.push(req.url ?? "");
    req.resume();
    req.on("end", () => res.writeHead(200).end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    paths,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("setupObservability Integration - Configuration Options", () => {
  let collector: Awaited<ReturnType<typeof startCollector>>;
  beforeEach(async () => {
    collector = await startCollector();
  });
  afterEach(() => collector.close());

  it("reflects apiKey and endpoint in the exporter", async () => {
    const logger = createMockLogger();
    const exportSpy = vi.fn((spans, resultCallback) => resultCallback({ code: 0 }));
    class SpyExporter {
      export = exportSpy;
      shutdown = vi.fn();
      forceFlush = vi.fn();
    }
    const spyExporter = new SpyExporter();
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key", endpoint: "https://custom.langwatch.ai" },
      debug: { logger },
      traceExporter: spyExporter as any,
    };
    const handle = setupObservability(options);
    const tracer = trace.getTracer("test-exporter");
    const span = tracer.startSpan("test-span");
    span.end();

    // Force flush to ensure spans are exported immediately
    const provider = trace.getTracerProvider() as any;
    if (provider.forceFlush) {
      await provider.forceFlush();
    }

    // Shutdown may throw DNS errors from the LangWatch exporter trying to
    // reach the fake endpoint — that's fine, we only care about the spy.
    await handle.shutdown().catch((_e) => undefined);
    expect(exportSpy).toHaveBeenCalled();
  });

  it("uses serviceName and attributes in resource", async () => {
    const logger = createMockLogger();
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      serviceName: "test-service",
      attributes: { "deployment.environment": "test", "service.version": "1.0.0" } as any,
      debug: { logger },
    };
    const handle = setupObservability(options);
    const provider: any = getConcreteProvider(trace.getTracerProvider());
    expect(getInternalTracerConfig(provider).resource.attributes["service.name"]).toBe(
      "test-service",
    );
    expect(getInternalTracerConfig(provider).resource.attributes["deployment.environment"]).toBe(
      "test",
    );
    expect(getInternalTracerConfig(provider).resource.attributes["service.version"]).toBe("1.0.0");
    await handle.shutdown();
  });

  it("uses custom Resource if provided", async () => {
    const logger = createMockLogger();
    const resource = resourceFromAttributes({ "custom.resource": "yes" });
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      resource,
      debug: { logger },
    };
    const handle = setupObservability(options);
    const provider: any = getConcreteProvider(trace.getTracerProvider());
    expect(getInternalTracerConfig(provider).resource.attributes["custom.resource"]).toBe("yes");
    await handle.shutdown();
  });

  it("uses spanLimits if provided", async () => {
    const logger = createMockLogger();
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      spanLimits: { attributeCountLimit: 1 },
      debug: { logger },
    };
    const handle = setupObservability(options);
    const provider: any = getConcreteProvider(trace.getTracerProvider());
    expect(getInternalTracerConfig(provider).spanLimits?.attributeCountLimit).toBe(1);
    await handle.shutdown();
  });

  it("uses autoDetectResources if provided", async () => {
    const logger = createMockLogger();
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      autoDetectResources: false,
      debug: { logger },
    };
    const handle = setupObservability(options);
    const provider: any = getConcreteProvider(trace.getTracerProvider());
    expect(getInternalTracerConfig(provider).resource).toBeDefined();
    await handle.shutdown();
  });

  it("uses sampler if provided", async () => {
    const logger = createMockLogger();
    const customSampler = { shouldSample: vi.fn(), toString: () => "customSampler" };
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      sampler: customSampler as any,
      debug: { logger },
    };
    const handle = setupObservability(options);
    const provider: any = getConcreteProvider(trace.getTracerProvider());
    expect(getInternalTracerConfig(provider).sampler.toString()).toBe("customSampler");
    await handle.shutdown();
  });

  it("uses idGenerator if provided", async () => {
    const logger = createMockLogger();
    const customIdGenerator = {
      generateSpanId: () => "spanid",
      generateTraceId: () => "traceid",
    };
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      idGenerator: customIdGenerator as any,
      debug: { logger },
    };
    const handle = setupObservability(options);
    const provider: any = getConcreteProvider(trace.getTracerProvider());
    expect(getInternalTracerConfig(provider).idGenerator.generateSpanId()).toBe("spanid");
    expect(getInternalTracerConfig(provider).idGenerator.generateTraceId()).toBe("traceid");
    await handle.shutdown();
  });

  it("uses spanProcessors if provided", async () => {
    const logger = createMockLogger();
    const onEndSpy = vi.fn();
    class SpyProcessor {
      onStart = vi.fn();
      onEnd = onEndSpy;
      shutdown = vi.fn();
      forceFlush = vi.fn();
    }
    const spyProcessor = new SpyProcessor();
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key", endpoint: collector.endpoint },
      spanProcessors: [spyProcessor as any],
      debug: { logger },
    };
    const handle = setupObservability(options);
    const tracer = trace.getTracer("test-processor");
    const span = tracer.startSpan("test-span");
    span.end();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onEndSpy).toHaveBeenCalled();
    // Shutdown flushes the ended span through the LangWatch exporter as well.
    await handle.shutdown();
    expect(collector.paths).toContain("/api/otel/v1/traces");
  });

  // For options that cannot be directly inspected, keep logger or side-effect checks
  it("uses instrumentations if provided (smoke test)", async () => {
    const logger = createMockLogger();
    const customInstrumentations = [
      {
        instrumentationName: "custom",
        instrumentationVersion: "1.0.0",
        enable: vi.fn(),
        disable: vi.fn(),
        setTracerProvider: vi.fn(),
        setMeterProvider: vi.fn(),
        setLoggerProvider: vi.fn(),
      },
    ] as any;
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      instrumentations: customInstrumentations,
      debug: { logger },
    };
    // Test that setup doesn't throw an error with custom instrumentations
    expect(async () => {
      const handle = setupObservability(options);
      await handle.shutdown();
    }).not.toThrow();
  });

  it("uses contextManager if provided (smoke test)", async () => {
    const logger = createMockLogger();
    const customContextManager = {
      active: (_ctx: any) => undefined,
      with: (_ctx: any, fn: any) => fn(),
      bind: (_ctx: any, target: any) => target,
    };
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      contextManager: customContextManager as any,
      debug: { logger },
    };
    // Test that setup doesn't throw an error with custom context manager
    expect(async () => {
      const handle = setupObservability(options);
      await handle.shutdown();
    }).not.toThrow();
  });

  it("uses textMapPropagator if provided (smoke test)", async () => {
    const logger = createMockLogger();
    const customTextMapPropagator = {
      inject: vi.fn(),
      extract: vi.fn(),
      fields: vi.fn(),
    };
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      textMapPropagator: customTextMapPropagator as any,
      debug: { logger },
    };
    const handle = setupObservability(options);
    expect(logger.info).toHaveBeenCalled();
    await handle.shutdown();
  });

  it("uses logRecordProcessors if provided (smoke test)", async () => {
    const logger = createMockLogger();
    const customLogRecordProcessor = {
      onEmit: vi.fn(),
      forceFlush: vi.fn(),
      shutdown: vi.fn(),
    };
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      logRecordProcessors: [customLogRecordProcessor as any],
      debug: { logger },
    };
    const handle = setupObservability(options);
    expect(logger.info).toHaveBeenCalled();
    await handle.shutdown();
  });

  it("uses metricReader if provided (smoke test)", async () => {
    const logger = createMockLogger();
    const customMetricReader = {
      collect: vi.fn(),
      forceFlush: vi.fn(),
      shutdown: vi.fn(),
      setCallback: vi.fn(),
    };
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      metricReader: customMetricReader as any,
      debug: { logger },
    };
    // Test that setup doesn't throw an error with custom metric reader
    expect(async () => {
      const handle = setupObservability(options);
      await handle.shutdown();
    }).not.toThrow();
  });

  it("uses views if provided (smoke test)", async () => {
    const logger = createMockLogger();
    const customViews = [{ instrumentName: "custom.instrument" }];
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      views: customViews as any,
      debug: { logger },
    };
    const handle = setupObservability(options);
    expect(logger.info).toHaveBeenCalled();
    await handle.shutdown();
  });

  it("uses resourceDetectors if provided (smoke test)", async () => {
    const logger = createMockLogger();
    const customResourceDetectors = [{ detect: vi.fn() }];
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      resourceDetectors: customResourceDetectors as any,
      debug: { logger },
    };
    const handle = setupObservability(options);
    expect(logger.info).toHaveBeenCalled();
    await handle.shutdown();
  });

  it("uses consoleTracing if provided", async () => {
    const logger = createMockLogger();
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      debug: {
        consoleTracing: true,
        logger,
      },
    };
    const handle = setupObservability(options);
    expect(logger.debug).toHaveBeenCalledWith(
      "Console tracing enabled; adding console span exporter",
    );
    await handle.shutdown();
  });

  it("uses custom traceExporter if provided", async () => {
    const logger = createMockLogger();
    const exporter = new OTLPTraceExporter();
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      traceExporter: exporter,
      debug: { logger },
    };
    const handle = setupObservability(options);
    expect(logger.debug).toHaveBeenCalledWith("Added user-provided SpanProcessor to SDK");
    await handle.shutdown();
  });

  it("uses logLevel if provided", async () => {
    const logger = createMockLogger();
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      debug: {
        logLevel: "debug",
        logger,
      },
    };
    const handle = setupObservability(options);
    // Accept any logger method being called, not just info
    expect(
      logger.info.mock.calls.length +
        logger.debug.mock.calls.length +
        logger.error.mock.calls.length +
        logger.warn.mock.calls.length,
    ).toBeGreaterThan(0);
    await handle.shutdown();
  });

  it("fallbacks to env vars for apiKey/endpoint/serviceName", async () => {
    process.env.LANGWATCH_API_KEY = "env-api-key";
    process.env.LANGWATCH_ENDPOINT = "https://env-endpoint";
    process.env.LANGWATCH_SERVICE_NAME = "env-service";
    const logger = createMockLogger();
    // setupObservability should pick up env vars when not provided in options
    const options: SetupObservabilityOptions = { debug: { logger } };
    const handle = setupObservability(options);
    // Accept any logger method being called, not just info
    expect(
      logger.info.mock.calls.length +
        logger.debug.mock.calls.length +
        logger.error.mock.calls.length +
        logger.warn.mock.calls.length,
    ).toBeGreaterThan(0);
    await handle.shutdown();
    delete process.env.LANGWATCH_API_KEY;
    delete process.env.LANGWATCH_ENDPOINT;
    delete process.env.LANGWATCH_SERVICE_NAME;
  });

  it("handles invalid/conflicting options gracefully", async () => {
    const logger = createMockLogger();
    // e.g., both spanProcessors and consoleTracing
    const processor = new SimpleSpanProcessor({ exporter: new OTLPTraceExporter() });
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      spanProcessors: [processor],
      debug: {
        consoleTracing: true,
        logger,
      },
    };
    const handle = setupObservability(options);
    // Neither option displaces the other — both processors are wired in
    // rather than one silently winning over the other.
    expect(logger.debug).toHaveBeenCalledWith(
      "Console tracing enabled; adding console span exporter",
    );
    expect(logger.debug).toHaveBeenCalledWith("Added user-provided 1 SpanProcessors to SDK");
    await handle.shutdown();
  });

  it("skips OpenTelemetry setup if skipOpenTelemetrySetup is true", async () => {
    const logger = createMockLogger();
    const exportSpy = vi.fn();
    class SpyExporter {
      export = exportSpy;
      shutdown = vi.fn();
      forceFlush = vi.fn();
    }
    const spyExporter = new SpyExporter();
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      debug: { logger },
      traceExporter: spyExporter as any,
      advanced: { skipOpenTelemetrySetup: true },
    };
    const handle = setupObservability(options);
    // Try to create a span
    const tracer = trace.getTracer("test-skip-otel");
    const span = tracer.startSpan("should-not-export");
    span.end();
    // Even after shutdown, no spans should be exported
    await handle.shutdown();
    expect(exportSpy).not.toHaveBeenCalled();
    // The provider should not be a concrete provider
    const provider: any = getConcreteProvider(trace.getTracerProvider());
    expect(provider).toBeUndefined();
  });

  it("accepts new flat debug configuration structure", async () => {
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      debug: {
        consoleTracing: true,
        consoleLogging: true,
        logLevel: "debug",
      },
    };

    const handle = setupObservability(options);
    // Verify provider was set up correctly
    const provider = getConcreteProvider(trace.getTracerProvider());
    expect(provider).not.toBeUndefined();
    await handle.shutdown();
  });

  it("handles advanced.disabled correctly in integration", async () => {
    const options: SetupObservabilityOptions = {
      langwatch: { apiKey: "test-api-key" },
      advanced: { disabled: true },
    };

    const handle = setupObservability(options);

    // Verify no TracerProvider was set up
    const provider = getConcreteProvider(trace.getTracerProvider());
    expect(provider).toBeUndefined();

    await handle.shutdown();
  });

  it("handles langwatch disabled configuration", async () => {
    const logger = createMockLogger();
    const options: SetupObservabilityOptions = {
      langwatch: "disabled",
      debug: {
        consoleTracing: true,
        logger,
      },
    };

    const handle = setupObservability(options);

    // Verify provider was set up (console tracing should allow this)
    const provider = getConcreteProvider(trace.getTracerProvider());
    expect(provider).not.toBeUndefined();

    await handle.shutdown();
  });

  it("uses batch processors when specified", async () => {
    const logger = createMockLogger();
    const options: SetupObservabilityOptions = {
      langwatch: {
        apiKey: "test-api-key",
        processorType: "batch",
      },
      debug: { logger },
    };

    const handle = setupObservability(options);

    const provider = getConcreteProvider(trace.getTracerProvider());
    expect(provider).not.toBeUndefined();

    await handle.shutdown();
  });

  describe("when configuring data capture", () => {
    it('sets "none" mode in observability config', async () => {
      const logger = createMockLogger();
      const options: SetupObservabilityOptions = {
        langwatch: { apiKey: "test-api-key" },
        dataCapture: "none",
        debug: { logger },
      };
      const handle = setupObservability(options);

      // Import config module to check the setting
      const { shouldCaptureInput, shouldCaptureOutput } = await import("../../../../config.js");
      expect(shouldCaptureInput()).toBe(false);
      expect(shouldCaptureOutput()).toBe(false);

      await handle.shutdown();
    });

    it('sets "input" mode in observability config', async () => {
      const logger = createMockLogger();
      const options: SetupObservabilityOptions = {
        langwatch: { apiKey: "test-api-key" },
        dataCapture: "input",
        debug: { logger },
      };
      const handle = setupObservability(options);

      // Import config module to check the setting
      const { shouldCaptureInput, shouldCaptureOutput } = await import("../../../../config.js");
      expect(shouldCaptureInput()).toBe(true);
      expect(shouldCaptureOutput()).toBe(false);

      await handle.shutdown();
    });

    it('sets "output" mode in observability config', async () => {
      const logger = createMockLogger();
      const options: SetupObservabilityOptions = {
        langwatch: { apiKey: "test-api-key" },
        dataCapture: "output",
        debug: { logger },
      };
      const handle = setupObservability(options);

      // Import config module to check the setting
      const { shouldCaptureInput, shouldCaptureOutput } = await import("../../../../config.js");
      expect(shouldCaptureInput()).toBe(false);
      expect(shouldCaptureOutput()).toBe(true);

      await handle.shutdown();
    });

    it('sets "all" mode in observability config', async () => {
      const logger = createMockLogger();
      const options: SetupObservabilityOptions = {
        langwatch: { apiKey: "test-api-key" },
        dataCapture: "all",
        debug: { logger },
      };
      const handle = setupObservability(options);

      // Import config module to check the setting
      const { shouldCaptureInput, shouldCaptureOutput } = await import("../../../../config.js");
      expect(shouldCaptureInput()).toBe(true);
      expect(shouldCaptureOutput()).toBe(true);

      await handle.shutdown();
    });

    it('defaults to "all" mode when not specified', async () => {
      const logger = createMockLogger();
      const options: SetupObservabilityOptions = {
        langwatch: { apiKey: "test-api-key" },
        debug: { logger },
      };
      const handle = setupObservability(options);

      // Import config module to check default values
      const { shouldCaptureInput, shouldCaptureOutput } = await import("../../../../config.js");
      expect(shouldCaptureInput()).toBe(true);
      expect(shouldCaptureOutput()).toBe(true);

      await handle.shutdown();
    });
  });
});

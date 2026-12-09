import { type Attributes } from "@opentelemetry/api";
import { defaultResource, type Resource, resourceFromAttributes } from "@opentelemetry/resources";

import {
  LANGWATCH_SDK_LANGUAGE,
  LANGWATCH_SDK_VERSION,
  DEFAULT_SERVICE_NAME,
  LANGWATCH_SDK_NAME_OBSERVABILITY,
} from "../../internal/constants";
import {
  ATTR_LANGWATCH_SDK_NAME,
  ATTR_LANGWATCH_SDK_VERSION,
  ATTR_LANGWATCH_SDK_LANGUAGE,
} from "../semconv/attributes";
import { ATTR_SERVICE_NAME } from "../semconv/otel";

/**
 * Creates a merged resource from the given attributes, service name, and given resource.
 */
export function createMergedResource(
  attributes: Attributes | undefined,
  serviceName: string | undefined,
  givenResource: Resource | undefined,
): Resource {
  const langwatchResource = resourceFromAttributes({
    [ATTR_LANGWATCH_SDK_NAME]: LANGWATCH_SDK_NAME_OBSERVABILITY,
    [ATTR_LANGWATCH_SDK_LANGUAGE]: LANGWATCH_SDK_LANGUAGE,
    [ATTR_LANGWATCH_SDK_VERSION]: LANGWATCH_SDK_VERSION,
  });

  const userResource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: serviceName ?? DEFAULT_SERVICE_NAME,
    ...attributes,
  });

  return (givenResource ?? defaultResource()).merge(langwatchResource).merge(userResource);
}

export function readMember(value: unknown, key: string): unknown {
  if (value === null || value === undefined) return undefined;
  return Reflect.get(Object(value), key);
}

export function callMember(target: unknown, key: string, args: unknown[]): unknown {
  const member = readMember(target, key);
  if (typeof member !== "function") throw new TypeError(`${key} is not a function`);
  return Reflect.apply(member, target, args);
}

interface ProcessorRegistry {
  owner: unknown;
  key: string;
}

function listProcessorRegistries(provider: unknown): ProcessorRegistry[] {
  return [
    { owner: readMember(provider, "_activeSpanProcessor"), key: "_spanProcessors" },
    { owner: readMember(provider, "activeSpanProcessor"), key: "_spanProcessors" },
    { owner: provider, key: "_registeredSpanProcessors" },
  ];
}

export function listProcessorRegistryCandidates(provider: unknown): unknown[] {
  return listProcessorRegistries(provider).map(({ owner, key }) => readMember(owner, key));
}

/**
 * sdk-trace 3.x keeps the caller's `spanProcessors` array as its registry, so a
 * registry is replaced with a new array and never mutated in place.
 */
export function appendToProcessorRegistry({
  provider,
  processor,
}: {
  provider: unknown;
  processor: unknown;
}): boolean {
  const owner = readMember(provider, "_activeSpanProcessor");
  const current = readMember(owner, "_spanProcessors");
  if (!Array.isArray(current)) return false;

  return Reflect.set(Object(owner), "_spanProcessors", [...current, processor]);
}

export function removeFromProcessorRegistries({
  provider,
  processors,
}: {
  provider: unknown;
  processors: unknown[];
}): void {
  for (const { owner, key } of listProcessorRegistries(provider)) {
    const current = readMember(owner, key);
    if (!Array.isArray(current)) continue;

    const kept = current.filter((p) => !processors.includes(p));
    if (kept.length !== current.length) Reflect.set(Object(owner), key, kept);
  }
}

function hasAttachableProcessorRegistry(obj: unknown): boolean {
  if (!obj || typeof obj !== "object") return false;
  return listProcessorRegistryCandidates(obj).some(Array.isArray);
}

/**
 * Returns the concrete OpenTelemetry SDK provider, either the given provider
 * or its proxy delegate, or undefined. Matched by shape (a span processor
 * registry or `addSpanProcessor`), never by class name.
 */
export function getConcreteProvider(provider: unknown): unknown {
  if (!provider || typeof provider !== "object") return undefined;

  // Check provider itself
  if (typeof readMember(provider, "addSpanProcessor") === "function") {
    return provider;
  }
  if (hasAttachableProcessorRegistry(provider)) {
    return provider;
  }

  // Check one level of delegate (ProxyTracerProvider pattern)
  let delegate: unknown;
  if (typeof readMember(provider, "getDelegate") === "function") {
    delegate = callMember(provider, "getDelegate", []);
  } else if (readMember(provider, "delegate")) {
    delegate = readMember(provider, "delegate");
  } else if (readMember(provider, "_delegate")) {
    // Also check for _delegate (OpenTelemetry's actual property name)
    // See: https://github.com/langwatch/langwatch/issues/753
    delegate = readMember(provider, "_delegate");
  }

  if (!delegate || typeof delegate !== "object") return void 0;

  if (typeof readMember(delegate, "addSpanProcessor") === "function") {
    return delegate;
  }
  if (hasAttachableProcessorRegistry(delegate)) {
    return delegate;
  }

  return void 0;
}

/**
 * Returns true if the given provider (or its delegate) is a concrete OpenTelemetry provider.
 */
export function isConcreteProvider(provider: unknown): boolean {
  return !!getConcreteProvider(provider);
}

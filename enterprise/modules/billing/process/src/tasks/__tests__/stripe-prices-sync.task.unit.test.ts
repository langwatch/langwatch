import {
  OPTIONAL_STRIPE_METER_NAMES,
  STRIPE_METER_NAMES,
  STRIPE_PRICE_NAMES,
  type StripeEnvironment,
  type StripeMeterMap,
  type StripePriceDetail,
  type StripePriceMap,
  type StripePricesFile,
} from "@langwatch/enterprise-billing-contract";
import { describe, expect, it } from "vitest";

import type { StripeMeter } from "../../channels/stripe-meters.channel.ts";
import {
  backfillCatalogDefaults,
  createEmptyCatalog,
  detectEnvironment,
  mergeWithExisting,
  normalizeMeterEventName,
  resolveRequiredMeterMappings,
  validateMappings,
} from "../stripe-prices-sync.task.ts";

const createMapping = (
  testPrefix = "price_test",
  livePrefix = "price_live",
): StripePricesFile["mapping"] => {
  const mapping = {} as StripePricesFile["mapping"];
  for (const key of STRIPE_PRICE_NAMES) {
    mapping[key] = {
      test: `${testPrefix}_${key.toLowerCase()}`,
      live: `${livePrefix}_${key.toLowerCase()}`,
    };
  }
  return mapping;
};

const createMeterMapping = (
  testPrefix = "mtr_test",
  livePrefix = "mtr_live",
): StripePricesFile["meters"] => {
  const meters = {} as StripePricesFile["meters"];
  for (const key of STRIPE_METER_NAMES) {
    meters[key] = {
      test: `${testPrefix}_${key.toLowerCase()}`,
      live: `${livePrefix}_${key.toLowerCase()}`,
    };
  }
  return meters;
};

/** The euro usage prices sit on the dollar meters at 0.85 euros per dollar of usage. */
const EURO_USAGE_PRICE_NAMES: readonly string[] = [
  "GROWTH_INSTANT_EVAL_EUR",
  "GROWTH_PII_REDACTION_EUR",
  "GROWTH_INSTANT_EVAL_EUR_ANNUAL",
  "GROWTH_PII_REDACTION_EUR_ANNUAL",
];

const createRequiredPriceRecords = (
  mapping: StripePriceMap,
  livemode: boolean,
): Record<string, StripePriceDetail> => {
  const record: Record<string, StripePriceDetail> = {};
  for (const key of STRIPE_PRICE_NAMES) {
    const id = mapping[key];
    if (!id) continue;
    record[id] = {
      id,
      active: true,
      livemode,
      product: "prod_demo",
      unitAmount: EURO_USAGE_PRICE_NAMES.includes(key) ? 85 : 100,
      currency: EURO_USAGE_PRICE_NAMES.includes(key) ? "eur" : "usd",
      type: "recurring",
      recurring: { interval: key.endsWith("_ANNUAL") ? "year" : "month", intervalCount: 1 },
      nickname: key,
      lookupKey: key,
      metadata: {},
    };
  }
  return record;
};

const createPriceMapForEnvironment = (
  mapping: StripePricesFile["mapping"],
  environment: StripeEnvironment,
): StripePriceMap => {
  const priceMap = {} as StripePriceMap;
  for (const key of STRIPE_PRICE_NAMES) {
    const priceId = mapping[key]?.[environment];
    if (!priceId) continue;
    priceMap[key] = priceId;
  }
  return priceMap;
};

const createStripePricesFile = (overrides?: Partial<StripePricesFile>): StripePricesFile => {
  const mapping = createMapping();
  const meters = createMeterMapping();
  return {
    schemaVersion: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    mapping,
    meters,
    prices: {
      ...createRequiredPriceRecords(createPriceMapForEnvironment(mapping, "test"), false),
      ...createRequiredPriceRecords(createPriceMapForEnvironment(mapping, "live"), true),
    },
    ...overrides,
  };
};

const createFakeMeter = (overrides?: Partial<StripeMeter>): StripeMeter => ({
  id: "mtr_test_abc123",
  eventName: "langwatch_billable_events",
  status: "active",
  ...overrides,
});

describe("syncStripePrices", () => {
  describe("detectEnvironment()", () => {
    it("detects test mode keys", () => {
      expect(detectEnvironment("sk_test_123")).toBe("test");
      expect(detectEnvironment("rk_test_123")).toBe("test");
    });

    it("detects live mode keys", () => {
      expect(detectEnvironment("sk_live_123")).toBe("live");
      expect(detectEnvironment("rk_live_123")).toBe("live");
    });

    it("fails for unsupported key formats", () => {
      expect(() => detectEnvironment("pk_live_123")).toThrow(
        "STRIPE_SECRET_KEY must start with sk_test_, sk_live_, rk_test_, or rk_live_",
      );
    });
  });

  describe("createEmptyCatalog()", () => {
    it("includes empty meters for all STRIPE_METER_NAMES", () => {
      const catalog = createEmptyCatalog();
      for (const key of STRIPE_METER_NAMES) {
        expect(catalog.meters[key]).toEqual({ test: "", live: "" });
      }
    });

    it("includes empty mapping for all STRIPE_PRICE_NAMES", () => {
      const catalog = createEmptyCatalog();
      for (const key of STRIPE_PRICE_NAMES) {
        expect(catalog.mapping[key]).toEqual({ test: "", live: "" });
      }
    });
  });

  describe("backfillCatalogDefaults()", () => {
    it("adds empty meters when meters field is missing", () => {
      const raw = {
        schemaVersion: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        mapping: createMapping(),
        prices: {},
      };

      const result = backfillCatalogDefaults(raw);

      expect(result.meters).toBeDefined();
      const meters = result.meters as StripePricesFile["meters"];
      for (const key of STRIPE_METER_NAMES) {
        expect(meters[key]).toEqual({ test: "", live: "" });
      }
    });

    it("preserves existing meters when present", () => {
      const existingMeters = createMeterMapping();
      const raw = {
        schemaVersion: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        mapping: createMapping(),
        meters: existingMeters,
        prices: {},
      };

      const result = backfillCatalogDefaults(raw);

      expect(result.meters).toBe(existingMeters);
    });
  });

  describe("normalizeMeterEventName()", () => {
    it("strips langwatch_ prefix and uppercases", () => {
      expect(normalizeMeterEventName("langwatch_billable_events")).toBe("BILLABLE_EVENTS");
    });

    it("uppercases event_name without prefix", () => {
      expect(normalizeMeterEventName("billable_events")).toBe("BILLABLE_EVENTS");
    });

    it("handles already-uppercased names", () => {
      expect(normalizeMeterEventName("LANGWATCH_BILLABLE_EVENTS")).toBe("BILLABLE_EVENTS");
    });
  });

  describe("resolveRequiredMeterMappings()", () => {
    it("matches meters by normalized event_name with langwatch_ prefix", () => {
      const meter = createFakeMeter({
        id: "mtr_test_matched",
        eventName: "langwatch_billable_events",
        status: "active",
      });
      const result = resolveRequiredMeterMappings({ environment: "test", fetchedMeters: [meter] });

      expect(result.mapping.BILLABLE_EVENTS).toBe("mtr_test_matched");
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
    });

    it("matches meters by event_name without prefix", () => {
      const meter = createFakeMeter({
        id: "mtr_test_no_prefix",
        eventName: "billable_events",
        status: "active",
      });
      const result = resolveRequiredMeterMappings({ environment: "test", fetchedMeters: [meter] });

      expect(result.mapping.BILLABLE_EVENTS).toBe("mtr_test_no_prefix");
      expect(result.errors).toEqual([]);
    });

    it("errors when a required meter has no match", () => {
      const result = resolveRequiredMeterMappings({ environment: "test", fetchedMeters: [] });

      // The optional meters are skipped rather than reported, so only the
      // required ones can put an error here.
      expect(result.errors).toHaveLength(
        STRIPE_METER_NAMES.length - OPTIONAL_STRIPE_METER_NAMES.length,
      );
      expect(result.errors[0]).toContain("Missing required meter mapping");
    });

    it("prefers active meters over inactive", () => {
      const inactive = createFakeMeter({
        id: "mtr_test_inactive",
        eventName: "langwatch_billable_events",
        status: "inactive",
      });
      const active = createFakeMeter({
        id: "mtr_test_active",
        eventName: "langwatch_billable_events",
        status: "active",
      });
      const result = resolveRequiredMeterMappings({
        environment: "test",
        fetchedMeters: [inactive, active],
      });

      expect(result.mapping.BILLABLE_EVENTS).toBe("mtr_test_active");
      expect(result.warnings).toEqual([]);
    });

    it("warns when matched meter is inactive", () => {
      const inactive = createFakeMeter({
        id: "mtr_test_inactive",
        eventName: "langwatch_billable_events",
        status: "inactive",
      });
      const result = resolveRequiredMeterMappings({
        environment: "test",
        fetchedMeters: [inactive],
      });

      expect(result.mapping.BILLABLE_EVENTS).toBe("mtr_test_inactive");
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain("inactive meter");
    });
  });

  describe("mergeWithExisting()", () => {
    it("updates current mode and preserves opposite mode mapping and prices", () => {
      const existing = createStripePricesFile();

      const resolvedMapping = {} as StripePriceMap;
      for (const key of STRIPE_PRICE_NAMES) {
        resolvedMapping[key] = `price_test_next_${key.toLowerCase()}`;
      }

      const resolvedMeterMapping = {} as StripeMeterMap;
      for (const key of STRIPE_METER_NAMES) {
        resolvedMeterMapping[key] = `mtr_test_next_${key.toLowerCase()}`;
      }

      const fetchedPricesById = createRequiredPriceRecords(resolvedMapping, false);

      const merged = mergeWithExisting({
        existing,
        environment: "test",
        fetchedPricesById,
        resolvedMapping,
        resolvedMeterMapping,
      });

      for (const key of STRIPE_PRICE_NAMES) {
        expect(merged.mapping[key]?.test).toBe(resolvedMapping[key]);
        expect(merged.mapping[key]?.live).toBe(existing.mapping[key]?.live);
      }

      const livePrices = Object.values(merged.prices).filter((price) => price.livemode);
      const testPrices = Object.values(merged.prices).filter((price) => !price.livemode);

      expect(livePrices).toHaveLength(STRIPE_PRICE_NAMES.length);
      expect(testPrices).toHaveLength(STRIPE_PRICE_NAMES.length);
    });

    it("updates current mode meters and preserves opposite mode meter IDs", () => {
      const existing = createStripePricesFile();
      const resolvedMapping = createPriceMapForEnvironment(existing.mapping, "test");
      const resolvedMeterMapping = {} as StripeMeterMap;
      for (const key of STRIPE_METER_NAMES) {
        resolvedMeterMapping[key] = `mtr_test_next_${key.toLowerCase()}`;
      }

      const fetchedPricesById = createRequiredPriceRecords(resolvedMapping, false);

      const merged = mergeWithExisting({
        existing,
        environment: "test",
        fetchedPricesById,
        resolvedMapping,
        resolvedMeterMapping,
      });

      for (const key of STRIPE_METER_NAMES) {
        expect(merged.meters[key]?.test).toBe(resolvedMeterMapping[key]);
        expect(merged.meters[key]?.live).toBe(existing.meters[key]?.live);
      }
    });

    it("defaults to empty strings when existing catalog has no meters", () => {
      const existing = createStripePricesFile();
      const existingWithoutMeters: StripePricesFile = {
        ...existing,
        meters: {
          BILLABLE_EVENTS: undefined,
          INSTANT_EVAL_USD: undefined,
          RETENTION_STORAGE_GB: undefined,
          PII_REDACTION_USD: undefined,
        },
      };

      const resolvedMapping = createPriceMapForEnvironment(existing.mapping, "test");
      const resolvedMeterMapping = {} as StripeMeterMap;
      for (const key of STRIPE_METER_NAMES) {
        resolvedMeterMapping[key] = `mtr_test_new_${key.toLowerCase()}`;
      }

      const fetchedPricesById = createRequiredPriceRecords(resolvedMapping, false);

      const merged = mergeWithExisting({
        existing: existingWithoutMeters,
        environment: "test",
        fetchedPricesById,
        resolvedMapping,
        resolvedMeterMapping,
      });

      for (const key of STRIPE_METER_NAMES) {
        expect(merged.meters[key]?.test).toBe(resolvedMeterMapping[key]);
        expect(merged.meters[key]?.live).toBe("");
      }
    });
  });

  describe("validateMappings()", () => {
    it("returns no errors for complete mappings", () => {
      const file = createStripePricesFile();

      expect(validateMappings(file, "test")).toEqual([]);
      expect(validateMappings(file, "live")).toEqual([]);
    });

    it("reports missing mapped prices", () => {
      const mapping = createMapping();
      const testMap = createPriceMapForEnvironment(mapping, "test");
      const file = createStripePricesFile({
        mapping,
        prices: { ...createRequiredPriceRecords(testMap, false) },
      });

      const key = STRIPE_PRICE_NAMES[0];
      delete file.prices[testMap[key]];

      const errors = validateMappings(file, "test");
      expect(errors.some((error) => error.includes("references missing price"))).toBe(true);
    });

    /** @scenario "A mapped euro usage price costs 0.85 of its dollar price" */
    it("refuses a euro usage price that is not 0.85 of its dollar price", () => {
      const file = createStripePricesFile();
      const euroId = file.mapping.GROWTH_PII_REDACTION_EUR?.test ?? "";
      file.prices[euroId] = { ...file.prices[euroId]!, unitAmount: 100 };

      const errors = validateMappings(file, "test");

      expect(errors).toEqual([expect.stringContaining("GROWTH_PII_REDACTION_EUR")]);
      expect(validateMappings(file, "live")).toEqual([]);
    });
  });
});

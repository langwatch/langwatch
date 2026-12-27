/**
 * The `currency.*` procedures, declared once: which of the two currencies a reader's prices are
 * shown in, with the country that was decided from, and the one an organization is billed in.
 * The names are the browser's cache keys, so they are the wire names the pages call.
 */
import { defineTrpcContract, type Named } from "@langwatch/module";
import { z } from "zod";

import { currencySchema, detectedCurrencySchema } from "./pricing.ts";

/**
 * Anything, and nothing is read from it. Narrowing this would start refusing a
 * caller that sends a stray field today, and the answer comes from the request.
 */
const detectCurrencyInputSchemaDefinition = z.object({}).passthrough();
export interface DetectCurrencyInputSchema extends Named<
  typeof detectCurrencyInputSchemaDefinition
> {}
export const detectCurrencyInputSchema: DetectCurrencyInputSchema =
  detectCurrencyInputSchemaDefinition;

export const currencyTrpc = defineTrpcContract("currency")
  .query("detectCurrency")
  .withInput(detectCurrencyInputSchema)
  .withOutput(detectedCurrencySchema)

  // What the subscription is charged in, whatever its plan is called; null when nothing fixes one.
  .query("billedCurrency")
  .withInput(z.object({ organizationId: z.string() }))
  .withOutput(z.object({ currency: currencySchema.nullable() }))
  .build();

const currencyRequestHeadersSchemaDefinition = z
  .record(z.string(), z.union([z.string(), z.array(z.string())]).optional())
  .nullable();
export interface CurrencyRequestHeadersSchema extends Named<
  typeof currencyRequestHeadersSchemaDefinition
> {}
export const currencyRequestHeadersSchema: CurrencyRequestHeadersSchema =
  currencyRequestHeadersSchemaDefinition;

/** The request a currency is detected from: its country headers and the resolved address. */
export type CurrencyRequest = {
  headers?: Record<string, string | string[] | undefined>;
  callerAddress?: string | null;
};

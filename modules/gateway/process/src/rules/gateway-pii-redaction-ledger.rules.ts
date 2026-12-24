/**
 * Pure sums for the PII redaction ledger read: one ledger row's figures out of its metadata, and
 * rows summed per UTC day and organization.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { GatewayPiiRedactionSpendDay } from "@langwatch/gateway-contract";
import { z } from "zod";

const DAY_MS = 24 * 60 * 60 * 1000;
const NANO_USD_PER_USD = 1_000_000_000;

const piiMetadataSchema = z.object({
  pii_redaction: z.object({
    cost_usd: z.number().nonnegative().catch(0),
    characters: z.number().int().nonnegative().catch(0),
    texts: z.number().int().nonnegative().catch(0),
  }),
});

/** One confirmed ledger row as the read sums it. */
export function piiLedgerDayOf({
  organizationId,
  occurredAtMs,
  priceNanoUsd,
  metadata,
}: {
  organizationId: string;
  occurredAtMs: number;
  priceNanoUsd: number;
  metadata: string;
}): GatewayPiiRedactionSpendDay {
  const figures = parsedMetadata(metadata);
  return {
    day: Math.floor(occurredAtMs / DAY_MS) * DAY_MS,
    organizationId,
    batches: 1,
    texts: figures.texts,
    characters: figures.characters,
    freeCharacters: priceNanoUsd === 0 ? figures.characters : 0,
    priceNanoUsd,
    costNanoUsd: Math.round(figures.cost_usd * NANO_USD_PER_USD),
  };
}

function parsedMetadata(metadata: string): z.infer<typeof piiMetadataSchema>["pii_redaction"] {
  try {
    const parsed = piiMetadataSchema.safeParse(JSON.parse(metadata));
    if (parsed.success) return parsed.data.pii_redaction;
  } catch {
    // A row without readable metadata counts as a batch with no sizes.
  }
  return { cost_usd: 0, characters: 0, texts: 0 };
}

/** Rows summed per day and organization, oldest day first, then by organization. */
export function summedPiiLedgerDays(
  rows: readonly GatewayPiiRedactionSpendDay[],
): GatewayPiiRedactionSpendDay[] {
  const sums = new Map<string, GatewayPiiRedactionSpendDay>();
  for (const row of rows) {
    const key = `${row.day}\u0000${row.organizationId}`;
    const known = sums.get(key);
    sums.set(
      key,
      known
        ? {
            ...known,
            batches: known.batches + row.batches,
            texts: known.texts + row.texts,
            characters: known.characters + row.characters,
            freeCharacters: known.freeCharacters + row.freeCharacters,
            priceNanoUsd: known.priceNanoUsd + row.priceNanoUsd,
            costNanoUsd: known.costNanoUsd + row.costNanoUsd,
          }
        : { ...row },
    );
  }
  return [...sums.values()].toSorted(
    (a, b) => a.day - b.day || a.organizationId.localeCompare(b.organizationId),
  );
}

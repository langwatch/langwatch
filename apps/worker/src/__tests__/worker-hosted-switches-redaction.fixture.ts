/**
 * What the redaction suite sends and who reads it: made-up personal data, and one stand-in server
 * for each PII service, which finds the made-up name and remembers every text it was sent.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { z } from "zod";

/** Made up. Only a PII service finds the name; the email and the card are found in process. */
export const NAME = "Zorblatt Quimby";
export const EMAIL = "zorblatt.quimby@example.com";
export const CARD = "4242 4242 4242 4242";

/** A text with personal data; the reference tells apart which service was sent it. */
export function personalText(reference: string): string {
  return `${NAME} wrote from ${EMAIL} about card ${CARD}, order ${reference}`;
}

const batchSchema = z.object({ data: z.array(z.object({ input: z.string() })) });

function codePointsIn(text: string): number {
  return Array.from(text).length;
}

/** One text's result as both PII services answer it, offsets counted in code points. */
function resultOf(text: string) {
  const results = [...text.matchAll(new RegExp(NAME, "g"))].map(({ index }) => ({
    entity_type: "PERSON",
    score: 1,
    start: codePointsIn(text.slice(0, index)),
    end: codePointsIn(text.slice(0, index + NAME.length)),
  }));
  return {
    status: "processed",
    score: results.length,
    passed: results.length === 0,
    raw_response: { results, anonymized: text.replaceAll(NAME, "<PERSON>") },
  };
}

/** A PII service on a local port. */
export async function startPiiService() {
  const texts: string[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString("utf8");
    const batch = batchSchema.safeParse(body ? JSON.parse(body) : undefined);
    const inputs = batch.success ? batch.data.data.map(({ input }) => input) : [];
    texts.push(...inputs);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(inputs.map(resultOf)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    wasSent: (reference: string) => texts.some((text) => text.includes(reference)),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export type PiiService = Awaited<ReturnType<typeof startPiiService>>;

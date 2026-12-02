import fs from "node:fs";

/** Everything on stdin, or an empty string when stdin is a terminal. */
export const readStdin = async (): Promise<string> => {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
};

/** What `langwatch pii redact --mapping-out` writes: the mapping and the id the platform gave it. */
export interface PiiMappingFile {
  mappingId?: string;
  mapping: Record<string, string>;
}

const isStringRecord = (value: unknown): value is Record<string, string> =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.values(value).every((entry) => typeof entry === "string");

/**
 * Reads a mapping file: `{"mappingId": "...", "mapping": {"[NAME_1]": "..."}}`,
 * or an older plain object from placeholder to value.
 */
export const readMappingFile = (path: string): PiiMappingFile => {
  let raw: string;
  try {
    raw = fs.readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`Could not read the mapping file ${path}: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`The mapping file ${path} is not valid JSON`);
  }
  if (isStringRecord(parsed)) return { mapping: parsed };
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const { mapping, mappingId } = parsed as { mapping?: unknown; mappingId?: unknown };
    if (isStringRecord(mapping) && (mappingId === undefined || typeof mappingId === "string")) {
      return { mapping, ...(mappingId ? { mappingId } : {}) };
    }
  }
  throw new Error(
    `The mapping file ${path} must look like {"mappingId": "...", "mapping": {"[NAME_1]": "..."}}`,
  );
};

/** Writes a mapping file readable only by the current user. */
export const writeMappingFile = (path: string, file: PiiMappingFile): void => {
  fs.writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
};

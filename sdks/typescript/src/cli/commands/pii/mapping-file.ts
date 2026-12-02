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

/** A mapping file: a JSON object from placeholder to value. */
export const readMappingFile = (path: string): Record<string, string> => {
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
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !Object.values(parsed).every((value) => typeof value === "string")
  ) {
    throw new Error(
      `The mapping file ${path} must be a JSON object of placeholder to value, such as {"[NAME_1]": "..."}`,
    );
  }
  return parsed as Record<string, string>;
};

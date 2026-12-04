/**
 * Credential fields for `model-provider set`, read from flags, the environment
 * or stdin. Reading from the environment or stdin keeps secret values out of
 * argv, where any process on the machine can read them.
 */

export class CustomKeyInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CustomKeyInputError";
  }
}

const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertFieldName(name: string, source: string): void {
  if (!NAME_PATTERN.test(name)) {
    throw new CustomKeyInputError(
      `${source}: "${name}" is not a valid field name (letters, digits and underscores).`,
    );
  }
}

/** One `NAME=VALUE` pair; the value may itself contain `=`. */
export function parseCustomKeyAssignment(assignment: string): [string, string] {
  const separator = assignment.indexOf("=");
  if (separator <= 0) {
    throw new CustomKeyInputError(
      `--custom-key takes the form NAME=VALUE, got "${assignment.split("=")[0]}".`,
    );
  }
  const name = assignment.slice(0, separator).trim();
  assertFieldName(name, "--custom-key");

  return [name, assignment.slice(separator + 1)];
}

/** The named variables' values, refusing any that is unset so a typo never stores an empty key. */
export function customKeysFromEnv({
  names,
  env,
}: {
  names: string;
  env: Readonly<Record<string, string | undefined>>;
}): Record<string, string> {
  const fields = names
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  if (fields.length === 0) {
    throw new CustomKeyInputError("--custom-keys-from-env takes a comma-separated list of names.");
  }
  const missing = fields.filter((name) => env[name] === undefined || env[name] === "");
  if (missing.length > 0) {
    throw new CustomKeyInputError(
      `--custom-keys-from-env: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not set in the environment.`,
    );
  }

  return Object.fromEntries(
    fields.map((name) => {
      assertFieldName(name, "--custom-keys-from-env");
      return [name, env[name] as string];
    }),
  );
}

/** A value wrapped in one pair of matching quotes, as a dotenv file writes it, without them. */
function unquoted(value: string): string {
  const first = value[0];
  if (value.length >= 2 && (first === '"' || first === "'") && value.endsWith(first)) {
    return value.slice(1, -1);
  }

  return value;
}

/** `KEY=value` lines; blank lines and `#` comments are skipped, an `export ` prefix is allowed. */
export function parseCustomKeyLines(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const assignment = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const separator = assignment.indexOf("=");
    if (separator <= 0) {
      throw new CustomKeyInputError(
        `--custom-keys-stdin: line ${index + 1} is not of the form KEY=value.`,
      );
    }
    const name = assignment.slice(0, separator).trim();
    assertFieldName(name, `--custom-keys-stdin line ${index + 1}`);
    fields[name] = unquoted(assignment.slice(separator + 1));
  }
  if (Object.keys(fields).length === 0) {
    throw new CustomKeyInputError("--custom-keys-stdin: no KEY=value lines were read.");
  }

  return fields;
}

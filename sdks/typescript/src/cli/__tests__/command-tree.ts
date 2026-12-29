/**
 * The CLI's command tree as plain data: what `go run ./cmd/docscheck` reads to check the
 * `langwatch …` commands written on docs pages (specs/ci/docs-commands-check.feature).
 */
import type { Command, Option } from "commander";

/** One command as a user types it: its other names, its flags and how it takes words. */
export interface TreeEntry {
  aliases?: string[];
  flags: string[];
  /** The flags that take a value (`--output json`, `-ojson`). */
  values?: string[];
  /** Positional arguments it declares. */
  args?: number;
  /** The subcommand that runs when none is named (`query "…"` runs `query run`). */
  default?: string;
  /** Takes flags it does not declare (the coding-tool wrappers): its flags are not checked. */
  open?: true;
}

type CommanderInternals = { _defaultCommandName?: string | null; _allowUnknownOption?: boolean };

const pathOf = (command: Command): string => {
  const parts: string[] = [];
  for (let node: Command | null = command; node?.parent; node = node.parent as Command | null) {
    parts.push(node.name());
  }
  return parts.reverse().join(" ");
};

const entryOf = (command: Command): TreeEntry => {
  const internals = command as unknown as CommanderInternals;
  const names = (options: readonly Option[]) =>
    options
      .flatMap((option) => [option.long, option.short])
      .filter((flag): flag is string => !!flag)
      .toSorted();
  const flags = names(command.options);
  const values = names(command.options.filter((option) => option.required || option.optional));
  return {
    ...(command.aliases().length > 0 && { aliases: command.aliases().toSorted() }),
    flags,
    ...(values.length > 0 && { values }),
    ...(command.registeredArguments.length > 0 && { args: command.registeredArguments.length }),
    ...(internals._defaultCommandName && { default: internals._defaultCommandName }),
    ...(internals._allowUnknownOption && { open: true as const }),
  };
};

/** Every command of the tree by its path (`""` is the program itself), in path order. */
export const commandTree = (program: Command): Record<string, TreeEntry> => {
  const entries: [string, TreeEntry][] = [];
  const walk = (command: Command) => {
    entries.push([pathOf(command), entryOf(command)]);
    (command.commands as Command[]).forEach(walk);
  };
  walk(program);
  // Paths are unique, so two entries never compare equal.
  return Object.fromEntries(entries.toSorted(([a], [b]) => (a < b ? -1 : 1)));
};

/** The tree as JSON with one command per line, so a changed command is a one-line diff. */
export const renderTree = (tree: Record<string, TreeEntry>): string =>
  `{\n${Object.entries(tree)
    .map(([path, entry]) => `  ${JSON.stringify(path)}: ${JSON.stringify(entry)}`)
    .join(",\n")}\n}\n`;

/** What a save answers about its model, such as that its provider shuts it down soon. */
export interface ModelWarnings {
  warnings?: { code: string; message: string }[];
}

/** The lines a create or an update tool ends its answer with; none on an older LangWatch. */
export function modelWarningLines({ warnings = [] }: ModelWarnings): string[] {
  return warnings.map(({ message }) => `**Warning**: ${message}`);
}

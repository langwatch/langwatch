/** Nesting past which captured content is read as plain text: walking it could end the stack. */
export const MAX_CONTENT_DEPTH = 100;

function nestedObjects(node: object): object[] {
  return Object.values(node).filter(
    (child: unknown): child is object => typeof child === "object" && child !== null,
  );
}

/** Whether a value's objects and arrays nest past the bound, measured one level at a time. */
export function isNestedTooDeep(value: unknown): boolean {
  let level = nestedObjects([value]);
  for (let depth = 0; depth < MAX_CONTENT_DEPTH && level.length > 0; depth += 1) {
    level = level.flatMap((node) => nestedObjects(node));
  }

  return level.length > 0;
}

/** Python's `str.isspace` set, which the model trims each entry with (saas `domain/pyunicode`). */
const PYTHON_WHITESPACE: readonly (readonly [number, number])[] = [
  [0x09, 0x0d],
  [0x1c, 0x20],
  [0x85, 0x85],
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
];

export function isPythonSpace(char: string | undefined): boolean {
  const code = char?.codePointAt(0);
  return code !== undefined && PYTHON_WHITESPACE.some(([low, high]) => code >= low && code <= high);
}

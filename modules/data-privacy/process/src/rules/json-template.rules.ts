import type { StringNode } from "./offset-json.rules.ts";

/** A text with the stretches the model reads marked by offset, to write its answers back. */
export type Template = { source: string; edits: Edit[] };
export type Edit = { start: number; end: number; slot: Slot };
/**
 * `piece` is a JSON string value (`field`: the key it sits under, when read for a field rule),
 * `raw` a stretch of prose, `nested` JSON inside a string.
 */
export type Slot =
  | { kind: "piece"; index: number; field?: string }
  | { kind: "raw"; index: number }
  | { kind: "nested"; decoded: string; template: Template };

/** The template's source with each piece replaced by its stored text. */
export function render({
  template,
  pieces,
  stored,
}: {
  template: Template;
  pieces: readonly string[];
  stored: readonly (string | undefined)[];
}): string {
  let out = "";
  let position = 0;
  for (const edit of template.edits) {
    out += template.source.slice(position, edit.start);
    out += replacementOf({ edit, source: template.source, pieces, stored });
    position = edit.end;
  }
  return out + template.source.slice(position);
}

/** An unchanged value keeps its original bytes; a changed one is written as a JSON string. */
function replacementOf({
  edit,
  source,
  pieces,
  stored,
}: {
  edit: Edit;
  source: string;
  pieces: readonly string[];
  stored: readonly (string | undefined)[];
}): string {
  const original = source.slice(edit.start, edit.end);
  if (edit.slot.kind === "raw") return stored[edit.slot.index] ?? original;
  if (edit.slot.kind === "piece") {
    const before = pieces[edit.slot.index];
    const next = stored[edit.slot.index] ?? before;
    return next === before ? original : JSON.stringify(next);
  }
  const inner = render({ template: edit.slot.template, pieces, stored });
  return inner === edit.slot.decoded ? original : JSON.stringify(inner);
}

export function nestedEdit(node: StringNode, template: Template): Edit {
  return {
    start: node.start,
    end: node.end,
    slot: { kind: "nested", decoded: node.value, template },
  };
}

export function pieceEdit(node: StringNode, pieces: string[], field?: string): Edit {
  pieces.push(node.value);
  const index = pieces.length - 1;
  const slot: Slot =
    field === undefined ? { kind: "piece", index } : { kind: "piece", index, field };
  return { start: node.start, end: node.end, slot };
}

/** Each piece's field, by piece index, for the pieces read under a field rule. */
export function pieceFieldsOf(template: Template): Map<number, string> {
  const fields = new Map<number, string>();
  for (const { slot } of template.edits) {
    if (slot.kind === "piece" && slot.field !== undefined) fields.set(slot.index, slot.field);
    if (slot.kind === "nested") {
      for (const [index, field] of pieceFieldsOf(slot.template)) fields.set(index, field);
    }
  }
  return fields;
}

/** A stretch of prose as one piece, written back as the model returns it; none if blank. */
export function rawEdits({
  text,
  start,
  end,
  pieces,
}: {
  text: string;
  start: number;
  end: number;
  pieces: string[];
}): Edit[] {
  const stretch = text.slice(start, end);
  if (stretch.trim().length === 0) return [];
  pieces.push(stretch);
  return [{ start, end, slot: { kind: "raw", index: pieces.length - 1 } }];
}

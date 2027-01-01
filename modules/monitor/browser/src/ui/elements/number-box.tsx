/**
 * A number typed into the form. The text stays as typed while the draft holds the number it stands
 * for, and is the draft's once the box is left or the draft is changed from elsewhere.
 */
import { Input } from "@langwatch/design-system/primitives";
import { type ComponentProps, useState } from "react";

const textOf = (value: number) => (Number.isNaN(value) ? "" : String(value));

export function NumberBox({
  value,
  read,
  onChange,
  ...box
}: Omit<ComponentProps<typeof Input>, "value" | "defaultValue" | "onChange" | "onBlur" | "type"> & {
  value: number;
  /** The number a text stands for; undefined for one that leaves the draft as it is. */
  read: (text: string) => number | undefined;
  onChange: (value: number) => void;
}) {
  const [typed, setTyped] = useState({ text: textOf(value), value });
  const text = Object.is(typed.value, value) ? typed.text : textOf(value);
  return (
    <Input
      {...box}
      type="number"
      value={text}
      onChange={({ target }) => {
        const next = read(target.value);
        setTyped({ text: target.value, value: next ?? value });
        if (next !== undefined) onChange(next);
      }}
      onBlur={() => setTyped({ text: textOf(value), value })}
    />
  );
}

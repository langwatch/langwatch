import { VisuallyHidden } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { TriggerAnchor } from "@langwatch/design-system/trigger-anchor";
import { cloneElement, type MouseEventHandler, type ReactElement, useId } from "react";

type HoldableProps = {
  onClick?: MouseEventHandler<HTMLButtonElement>;
  "aria-describedby"?: string;
  "aria-disabled"?: boolean;
  "data-disabled"?: string;
};

/**
 * Holds a button and says why, on hover and on focus. `disabled` would take it, and so its reason,
 * out of the tab order: it is `aria-disabled` with no press instead, and `data-disabled` keeps the
 * hover look off. With no reason the button is drawn as it is.
 */
export function HeldReason({
  reason,
  children,
}: {
  reason: string | undefined;
  children: ReactElement<HoldableProps>;
}) {
  const reasonId = useId();
  if (reason === undefined) return children;
  const describedBy = [reasonId, children.props["aria-describedby"]].filter(Boolean).join(" ");
  return (
    <Tooltip content={reason} closeOnClick={false}>
      <TriggerAnchor>
        {cloneElement(children, {
          onClick: undefined,
          "aria-disabled": true,
          "aria-describedby": describedBy,
          "data-disabled": "",
        })}
        <VisuallyHidden id={reasonId}>{reason}</VisuallyHidden>
      </TriggerAnchor>
    </Tooltip>
  );
}

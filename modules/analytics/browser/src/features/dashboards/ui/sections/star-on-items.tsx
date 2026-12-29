/**
 * The entries of a board's "Star on…" submenu (ADR-003, Revisions R8, R11): the areas first, then
 * the projects that matter to the board, each ticked where the board is in the member's own
 * sidebar.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { Menu } from "@langwatch/design-system/menu";
import { Text } from "@langwatch/design-system/primitives";

import { type StarOnTarget, useStarOn } from "../../behavior/use-star-on.ts";
import type { LibraryBoard } from "../../model/organization-library.ts";

/** @deprecated No screen stars a board any more: it lists where it was made (ADR-004). */
export function StarOnItems({ board }: { board: LibraryBoard }) {
  const targets = useStarOn({ board });
  const areas = targets.filter(({ key }) => !key.startsWith("project:"));
  const projects = targets.filter(({ key }) => key.startsWith("project:"));
  return (
    <>
      <Text textStyle="caption" color="fg.muted" paddingX={2} paddingY={1.5}>
        Only your sidebars change.
      </Text>
      {areas.map((target) => (
        <StarOnChoice key={target.key} target={target} />
      ))}
      {projects.length > 0 && (
        <>
          <Menu.Separator />
          <Menu.ItemGroup title="LLM Ops">
            {projects.map((target) => (
              <StarOnChoice key={target.key} target={target} />
            ))}
          </Menu.ItemGroup>
        </>
      )}
    </>
  );
}

function StarOnChoice({ target }: { target: StarOnTarget }) {
  return (
    <Menu.CheckboxItem
      value={target.key}
      checked={target.isStarred}
      closeOnSelect={false}
      textStyle="bodySm"
      onCheckedChange={target.onToggle}
    >
      {target.label}
    </Menu.CheckboxItem>
  );
}

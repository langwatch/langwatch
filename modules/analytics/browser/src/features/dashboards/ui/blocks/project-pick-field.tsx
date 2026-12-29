/**
 * The project a widget or template reads, picked before it can be added where the dashboard belongs
 * to none, or its saved data can't be used by the person adding (ADR-004).
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { Field, NativeSelect } from "@langwatch/design-system/primitives";

import type { ProjectPick } from "../../behavior/use-new-widget-project.ts";

export function ProjectPickField({ pick }: { pick: ProjectPick }) {
  if (pick.status === "failed") {
    return (
      <Banner
        status="error"
        title="Couldn't load your projects"
        action={<BannerAction onClick={pick.onRetry}>Retry</BannerAction>}
      >
        Nothing can be added until you pick one.
      </Banner>
    );
  }
  const isLoading = pick.status === "loading";
  if (!isLoading && pick.projects.length === 0) {
    return (
      <Banner status="warning" title="You have no project to pick">
        What you add shows a project's data. Ask an admin for access to one.
      </Banner>
    );
  }
  return (
    // Off on the field: inside one, a select ignores its own `disabled`.
    <Field.Root maxWidth="320px" disabled={isLoading}>
      <Field.Label>Project</Field.Label>
      <NativeSelect.Root size="sm">
        <NativeSelect.Field
          value={pick.pickedId ?? ""}
          onChange={(event) => event.target.value !== "" && pick.onPick(event.target.value)}
        >
          {pick.pickedId === void 0 && (
            <option value="">{isLoading ? "Loading your projects…" : "Pick a project"}</option>
          )}
          {pick.projects.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
      <Field.HelperText>
        {isPicked(pick)
          ? "What you add shows its data."
          : "Pick one first. What you add shows its data."}
      </Field.HelperText>
    </Field.Root>
  );
}

/** Whether something can be added: always, but where a project has to be picked first. */
export function isPicked(pick: ProjectPick | undefined): boolean {
  return pick === void 0 || pick.pickedId !== void 0;
}

# @langwatch/account-suspension-browser

The browser half of [account-suspension](../README.md): the Ops suspensions page at `/ops/suspensions`. It looks a person up, shows what a suspension would switch off and which shared organizations it leaves to a human, and signs a suspension or a lift with the operator's passkey. See [ADR-209](../../../dev/docs/adr/209-suspend-an-abusive-account-in-one-step.md).

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

Declared in `src/account-suspension.web.ts:8` (`defineBrowserModule("account-suspension")`), exported as `accountSuspensionWeb` at `./declaration`.

Installed by ui, from the app's generated module list (`pnpm generate:modules`).

## Screens

| Page key                | URL                              | Within | Label | Permission   | Flags |
| ----------------------- | -------------------------------- | ------ | ----- | ------------ | ----- |
| `pages/ops/suspensions` | `/ops/suspensions` (route table) | –      | –     | `ops:manage` | –     |

A URL marked (route table) is joined from `apps/ui/src/shell/ui-route-table.ts`; the screen declares no `path`.

## Drawers (the name is the wire: `?drawer.open=<name>`)

None.

## Calls

None: no `withApi`, client package, lend, host or capability.

<!-- readme:generated:end -->

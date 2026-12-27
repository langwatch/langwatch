# @langwatch/monitor-browser

The browser half of [monitor](../README.md). What a browser installs when it installs monitor: the online-evaluations screen a project runs over its live traces and threads.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

Declared in `src/monitor.web.ts:16` (`defineBrowserModule("monitor")`), exported as `monitorWeb` at `./declaration`.

Installed by ui, from the app's generated module list (`pnpm generate:modules`).

## Screens

| Page key                                              | URL                                            | Within  | Label                  | Permission           | Flags                                               |
| ----------------------------------------------------- | ---------------------------------------------- | ------- | ---------------------- | -------------------- | --------------------------------------------------- |
| `pages/[project]/online-evaluations/[monitorId]`      | `/:project/online-evaluations/:monitorId`      | project | Online evaluation      | `evaluations:view`   | –                                                   |
| `pages/[project]/online-evaluations`                  | `/:project/online-evaluations`                 | project | Online Evaluations     | `evaluations:view`   | –                                                   |
| `pages/[project]/online-evaluations/new`              | `/:project/online-evaluations/new`             | project | New online evaluation  | `evaluations:manage` | ≈ `FrontendFlags.release_online_evaluations_editor` |
| `pages/[project]/online-evaluations/templates`        | `/:project/online-evaluations/templates`       | project | New online evaluation  | `evaluations:manage` | ≈ `FrontendFlags.release_online_evaluations_editor` |
| `pages/[project]/online-evaluations/[monitorId]/edit` | `/:project/online-evaluations/:monitorId/edit` | project | Edit online evaluation | `evaluations:manage` | ≈ `FrontendFlags.release_online_evaluations_editor` |

A URL marked (route table) is joined from `apps/ui/src/shell/ui-route-table.ts`; the screen declares no `path`.

## Drawers (the name is the wire: `?drawer.open=<name>`)

None.

## Calls

- Client packages (package.json): `@langwatch/analytics-client`, `@langwatch/dataset-client`, `@langwatch/gateway-client`, `@langwatch/langy-client`, `@langwatch/model-provider-client`, `@langwatch/monitor-client`, `@langwatch/prompt-client`, `@langwatch/trace-client`, `@langwatch/workflow-client`.
- Lends: `PiiPriceQuestionToken`, `PiiGuardrailsNoticeToken`, `EvaluationCorrectionFormToken`, `EvaluatorEditorPageToken`.
- Host APIs it requires: `MonitorHostApi`.

<!-- readme:generated:end -->

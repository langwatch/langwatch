/**
 * @vitest-environment node
 * @see specs/monitors/online-evaluator-loop-prevention.feature
 * @see specs/security/feature-surface-secret-disclosure.feature
 * @see specs/evaluators/evaluator-error-classification.feature
 */

import {
  WorkflowExecutionFailedError,
  WorkflowModelProviderUnavailableError,
  WorkflowNotFoundError,
  WorkflowResultTooLargeError,
  type WorkflowApi,
} from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";

import { evaluatorErrorCodeOf } from "../../../../rules/evaluator-error-code.rules.ts";
import { WorkflowEvaluationService } from "../workflow-evaluation.service.ts";

function stubWorkflows(run: WorkflowApi["run"]): Pick<WorkflowApi, "run"> {
  return { run };
}

describe("WorkflowEvaluationService", () => {
  describe("run()", () => {
    describe("given the target trace has no usable parent link", () => {
      describe("when the evaluator workflow is dispatched to nlpgo", () => {
        /** @scenario "An evaluator workflow emits no spans when the target trace has no parent link" */
        it("asks nlpgo not to emit spans", async () => {
          const run = vi
            .fn()
            .mockResolvedValue({ result: { status: "processed" }, status: "success" });
          const workflows = stubWorkflows(run);

          await WorkflowEvaluationService.create(workflows).run({
            workflowId: "workflow-1",
            projectId: "project-1",
            inputs: {},
          });

          expect(run).toHaveBeenCalledWith(expect.objectContaining({ doNotTrace: true }));
        });
      });

      describe("when a parent link is present", () => {
        it("does not ask nlpgo to suppress spans", async () => {
          const run = vi
            .fn()
            .mockResolvedValue({ result: { status: "processed" }, status: "success" });
          const workflows = stubWorkflows(run);

          await WorkflowEvaluationService.create(workflows).run({
            workflowId: "workflow-1",
            projectId: "project-1",
            inputs: {},
            parentTrace: {
              traceId: "0af7651916cd43dd8448eb211c80319c",
              parentSpanId: "b7ad6b7169203331",
            },
          });

          expect(run).toHaveBeenCalledWith(expect.objectContaining({ doNotTrace: false }));
        });
      });
    });

    describe("given the workflow fails with an error carrying a stack trace", () => {
      describe("when the failure is mapped for the caller", () => {
        /** @scenario "A workflow evaluation failure returns no server stack trace" */
        it("reports the failure with no message or stack off the caught error", async () => {
          const workflows = stubWorkflows(() =>
            Promise.reject(
              new Error("ENOENT: no such file or directory, open '/srv/langwatch/secrets.env'"),
            ),
          );

          const outcome = await WorkflowEvaluationService.create(workflows).run({
            workflowId: "workflow-1",
            projectId: "project-1",
            inputs: {},
          });

          const serialised = JSON.stringify(outcome);
          expect(serialised).not.toContain("/srv/langwatch");
          expect(serialised).not.toContain("workflow-evaluation.adapter");
          expect(outcome.status).toBe("error");
          expect(outcome.result).toMatchObject({
            status: "error",
            details: "Workflow execution failed",
            error_type: "WORKFLOW_ERROR",
            traceback: [],
          });
        });
      });
    });

    describe("given workflow evaluator runs fail across distinct failure categories", () => {
      describe("when each failure is mapped for storage and display", () => {
        /** @scenario "Workflow evaluator failures preserve a safe category without leaking exception text or stacks" */
        it("maps timeouts, engine 5xx errors, missing workflows, oversized payloads, auth errors, invalid results, and unknown errors to safe classified messages", async () => {
          const cases: readonly {
            label: string;
            run: WorkflowApi["run"];
            expectedCode: string;
            forbiddenFragments: readonly string[];
          }[] = [
            {
              label: "nlpgo deadline timeout",
              run: () =>
                Promise.reject(
                  Object.assign(
                    new Error(
                      "nlpgo call to http://10.0.0.12:5561/go/studio/execute_sync exceeded its 30000ms deadline (/srv/app/worker.js)",
                    ),
                    { name: "NlpInvokeTimeoutError" },
                  ),
                ),
              expectedCode: "timeout",
              forbiddenFragments: ["10.0.0.12", "/srv/app/worker.js", "execute_sync"],
            },
            {
              label: "nlpgo 502 WorkflowExecutionFailedError",
              run: () => Promise.reject(new WorkflowExecutionFailedError()),
              expectedCode: "evaluator_unavailable",
              forbiddenFragments: ["workflow-evaluation.service"],
            },
            {
              label: "nlpgo 500 internal error",
              run: () =>
                Promise.reject(
                  Object.assign(
                    new Error("500 Internal Server Error from http://nlpgo.internal:5561"),
                    { httpStatus: 500 },
                  ),
                ),
              expectedCode: "evaluator_internal_error",
              forbiddenFragments: ["nlpgo.internal", "5561"],
            },
            {
              label: "fetch connection refused in cause",
              run: () =>
                Promise.reject(
                  new TypeError("fetch failed", {
                    cause: Object.assign(new Error("connect ECONNREFUSED 10.2.3.4:5561"), {
                      code: "ECONNREFUSED",
                    }),
                  }),
                ),
              expectedCode: "evaluator_unavailable",
              forbiddenFragments: ["10.2.3.4", "5561"],
            },
            {
              label: "missing workflow",
              run: () => Promise.reject(new WorkflowNotFoundError("secret-wf-id", "proj-secret")),
              expectedCode: "evaluator_not_found",
              forbiddenFragments: ["secret-wf-id", "proj-secret"],
            },
            {
              label: "oversized workflow result",
              run: () => Promise.reject(new WorkflowResultTooLargeError()),
              expectedCode: "evaluator_input_too_large",
              forbiddenFragments: [],
            },
            {
              label: "missing provider credentials",
              run: () =>
                Promise.reject(
                  new WorkflowModelProviderUnavailableError({
                    provider: "openai",
                    disabled: false,
                  }),
                ),
              expectedCode: "provider_auth",
              forbiddenFragments: ["openai"],
            },
            {
              label: "null workflow result payload",
              run: () => Promise.resolve({ status: "success", result: null }),
              expectedCode: "evaluator_invalid_result",
              forbiddenFragments: [],
            },
            {
              label: "error status without details",
              run: () => Promise.resolve({ status: "error", result: {} }),
              expectedCode: "workflow_execution_failed",
              forbiddenFragments: [],
            },
            {
              label: "unexpected local error with file path",
              run: () =>
                Promise.reject(
                  new Error("EACCES: permission denied, open '/etc/langwatch/private.key'"),
                ),
              expectedCode: "workflow_execution_failed",
              forbiddenFragments: ["/etc/langwatch/private.key", "EACCES"],
            },
          ];

          const outcomes = await Promise.all(
            cases.map(async (entry) => {
              const outcome = await WorkflowEvaluationService.create(stubWorkflows(entry.run)).run({
                workflowId: "workflow-1",
                projectId: "project-1",
                inputs: {},
              });
              const serialised = JSON.stringify(outcome);
              const leaked = entry.forbiddenFragments.filter((fragment) =>
                serialised.includes(fragment),
              );

              return {
                label: entry.label,
                status: outcome.status,
                code:
                  outcome.result.status === "error"
                    ? evaluatorErrorCodeOf(outcome.result.details)
                    : "processed",
                tracebackLength:
                  outcome.result.status === "error" ? outcome.result.traceback.length : -1,
                leaked,
              };
            }),
          );

          expect(outcomes).toEqual(
            cases.map((entry) => ({
              label: entry.label,
              status: "error",
              code: entry.expectedCode,
              tracebackLength: 0,
              leaked: [],
            })),
          );
        });
      });
    });
  });
});

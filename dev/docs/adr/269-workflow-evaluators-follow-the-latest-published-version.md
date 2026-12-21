# ADR-269: Workflow evaluators follow the latest published version unless pinned

**Date:** 2026-12-20

**Status:** Accepted

**Revises:** the pinning default of langwatch/langwatch#10755 (which recorded no ADR).

> One line: a workflow evaluator with no `workflowVersionId` follows each version its workflow
> publishes. A person pins one on purpose in the evaluator editor ("Stay on version N"). The
> Publish dialog lists the online evaluations and guardrails a publish changes. A background step
> clears the pins #10755 wrote for people and keeps the ones they chose.

## Context

#10755 recorded on every workflow evaluator the workflow version it was saved with, pinned every
existing one at upgrade, and showed "A newer workflow version is available" with "Use version N".
Publishing a workflow then changed nothing until someone updated each evaluator by hand. That is
the wrong default: Publish is the step that says "this version is ready", and a person who
publishes expects what uses the workflow to move with it. Autosaved drafts must still never
reach an online evaluation or guardrail.

## Decision

1. **Null follows, non-null is pinned.** `Evaluator.workflowVersionId` and
   `EvaluatorVersion.workflowVersionId` keep the shapes #10755 added. Null runs the published
   version; a value runs that version. Create and a move to another workflow (or to code) write
   null. An edit that stays on the same workflow keeps the stored value.
2. **Pinning is opt-in.** The editor's "Stay on version N" calls `evaluators.useWorkflowVersion`,
   which appends a version pinned to the published version with the message
   `Stays on workflow version N`. Unticking calls
   `evaluators.followLatestWorkflowVersion`, which appends a version with no pin and the message
   `Follows the latest workflow version`. Only a pinned evaluator shows the newer-version notice
   and "Use version N".
3. **The Publish dialog reads each owner.** The workflow browser reads
   `monitors.getAllForProject`, which returns each monitor with the evaluator version it runs
   (its label's version, else the latest), and `gatewayGuardrails.list` through their client
   packages. A gateway guardrail is listed once per enabled guardrail monitor on its evaluator, at
   that monitor's version. The dialog lists what follows the latest apart from what is pinned. No
   module gains a peer.
4. **A pin someone chose is told apart by its version history.** Walking an evaluator's versions
   oldest first, a pin is chosen when a version wrote it with `Stays on workflow version N`, or
   with #10755's `Runs workflow version N`, unless the history proves that version was #10755's
   "Use version N": the version before it held a pin on the same workflow whose number is below
   N. "Use version N" moved one pin to a newer publish and was the only way to keep up with
   publishes, so a proven move keeps the pin chosen or automatic, as it was. Any history that does
   not prove the move (an unknown or deleted predecessor pin, or one #10755's step pinned later to
   the same or a newer version) keeps the pin: keeping a pin never changes what an evaluator runs
   compared with the previous release, unpinning does. A chosen pin stays chosen while later versions keep the
   same workflow and pin, or move it within that workflow that way. Every other pin was
   written for someone:
   at create, on a workflow change, or in place by #10755's step
   (`evaluator-workflow-pin.rules.ts`). No new column is needed, so the previous release reads
   every row this release writes.
5. **`evaluator:unpin-automatic-workflow-versions`** is a background, checkpointed, idempotent
   step with `needsOldWritersGone`. It clears the automatic pins on rows and versions without
   appending a version and keeping `updatedAt`, and clears a row only while its pin and
   `updatedAt` are unchanged since it read them (it reads again otherwise). It is level-triggered:
   a re-run after a rollback clears pins the old release wrote at create and keeps every pin
   chosen in the editor in either release. Each page of the scan saves its checkpoint and checks
   the abort signal, also when it held no pin. `evaluator:pin-workflow-versions` stays registered and
   does nothing.

## Rationale / Trade-offs

A dedicated "pinned on purpose" column would read more plainly than a commit message, but the
pins made before this release carry only the message, so the history walk is needed either way,
and the previous release would neither set nor copy such a column. Reading the messages both
releases write keeps one rule for old and new data and keeps rollback lossless.

## Consequences

- Publishing a workflow changes every online evaluation and guardrail that follows it. The
  Publish dialog says which ones before the person confirms.
- Rolling back to the #10755 release is safe: it reads null as "run the published version" (its
  unpinned path) and never clears a pin except on a workflow move, as this release does. Pins it
  writes at create while rolled back are cleared by the step's re-run; pins made in its editor
  are kept.
- An evaluator version at a label keeps its own pin, so a label pinned by a person stays put.

## References

- Spec: `modules/evaluator/specs/evaluator-workflow-version.feature`,
  `modules/workflow/specs/workflow-publish-impact.feature`
- langwatch/langwatch#10755

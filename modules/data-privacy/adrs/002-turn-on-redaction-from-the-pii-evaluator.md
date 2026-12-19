# Turning on PII redaction from the PII evaluator

**Status:** Accepted

**Date:** 2026-12-19

**Behavioural contract:** [PII redaction for evaluators](../specs/pii-redaction-for-evaluators.feature),
[PII detection in the online evaluation editor](../../monitor/specs/online-evaluation-editor-pii.feature)

## Context

A PII detection evaluator finds personal data in traces that are already stored. Redaction in Data
privacy replaces it as traces arrive, so the kinds its level covers are never stored (Essential:
emails, phone numbers, card numbers, IPs and national IDs; Strict adds names and addresses). The online evaluation editor should
show which of the two the project already has, and offer redaction where it is off.

The level resolves through the project, team and organization rules, with Essential as the platform
default. Strict is priced on Cloud and needs an organization admin to accept the price.

## Decision

Data privacy answers two procedures for the editor:

- `dataPrivacy.getPiiRedactionLevel` reads the resolved level, behind `project:view`.
- `dataPrivacy.turnOnPiiRedaction` writes Essential into the project's own rule where the level
  resolves to off, keeping every other field the rule sets, and leaves any other level as it is.
  It asks `project:manage`, as a project rule written on the Data privacy page does.

The editor offers only Essential: it costs nothing and needs no price acceptance. After the write it
opens the Data privacy page, where the member can move to Strict. A member without `project:manage`
gets a link to that page instead of the action.

Whether the PII model runs for the project is not part of these procedures: the editor reads it from
the evaluator catalogue (`evaluations.availableEvaluators`), as the evaluator drawer does (ADR-213).

## Consequences

- With Strict on, stored traces hold markers such as [PERSON]. The PII evaluator still counts each
  marker as found (`augmentResult`), so turning redaction on does not make the evaluator pass.
- The editor never writes Strict, so it never starts a priced feature.

# ADR-222: An approved agent sets one feature flag rule

**Status:** Accepted

> One line: one passkey approval of the staff access scope **`platform:feature-flag-rule`** lets
> an operator's agent turn one product feature flag on or off for up to 50 named organizations,
> once. The rule joins the flag's existing rules; nothing else on the flag changes.

## Context

- Turning a product flag on for a list of organizations (a rollout to the orgs that already use
  a feature, for example) is done by hand in Ops, Feature flags: one rule per organization, typed
  one by one.
- An agent can already find those organizations with the read-only ops functions (ADR-202), but
  writing the rules needed a person in Ops or infrastructure access.
- ADR-209 and ADR-218 set the shape for one write by an agent: the request names the targets,
  the passkey signs them, the route refuses any other body and ends the session before the write.

## Decision

1. **A new platform scope, `platform:feature-flag-rule`, approved alone.** The request carries
   `featureFlagRule: { flagKey, enabled, organizationIds }` and no functions. The ids are stored
   sorted, and the passkey signs `[flagKey, enabled, sortedIds]` with the request. Other scopes'
   hashes are unchanged.
2. **Checked when asked, checked again when written.** The flag must be a registered `PRODUCT`
   flag (system flags stay with Ops), every organization must exist, and the merged rules must fit
   the feature-flag module's 50 rule cap. Each refusal is a HandledError naming what was wrong:
   `staff_feature_flag_unknown`, `staff_feature_flag_organization_unknown`,
   `staff_feature_flag_rules_full`. At write time the organizations and the cap are checked
   before the session ends, so a refusal there leaves the approval usable.
3. **The approval page shows exactly what will be written:** the flag key, On or Off, and each
   organization by name with its id.
4. **One route, one write.** `POST /api/staff-access/ops/feature-flag-rules` asks
   `opsFeatureFlag:update`; the `staff_access` door answers it for this scope only. A body that
   differs from the signed rule is refused (`staff_feature_flag_mismatch`). The trail row is
   written first, then the session ends, then the rules are written, so a second call finds an
   ended session.
5. **Merge, never replace.** The service reads the flag's rules through `FeatureFlagApi`, drops
   any rule that matches exactly one named organization and nothing else, puts one
   `{ match: { organizationId }, enabled }` rule per named organization first, keeps every other
   rule in its order, and writes the list back with `setRules`. Rules are first match wins, so
   each new rule decides for its organization.
6. **`lastEditedBy` is the operator who owns the requester key and approved the request.** The
   flag row has one editor column; the request id is on the trail row.

## Constants

| Name                           | Value | Why                                 |
| ------------------------------ | ----- | ----------------------------------- |
| Organizations per request      | 50    | one rule each, and a flag holds 50  |
| Rules per flag after the merge | 50    | the feature-flag module's write cap |

## Rationale

- One rule per organization because a rule's `organizationId` match takes one id.
- Prepending the new rules keeps a wider rule (a percentage, a plan) from deciding first for a
  named organization, without touching that wider rule.
- Refusing system flags keeps operational switches (agent access, kill switches) out of an
  agent's reach.

## Invariants

| Invariant                                                                                                        | Checked by                              |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| The passkey signs the flag, the value, the orgs                                                                  | rules unit test of the approval hash    |
| Other rules survive the write, unless another rule write lands between its read and its write (see Consequences) | merge rules unit test; integration test |
| A second write is refused                                                                                        | integration test (memory and Postgres)  |
| An unapproved request writes nothing                                                                             | integration test                        |
| Only this scope reaches the route                                                                                | integration test of the door            |

## Gates

| Path                         | Reversible?               | Blast radius               | Gate                 |
| ---------------------------- | ------------------------- | -------------------------- | -------------------- |
| Three request columns        | yes (additive, nullable)  | small                      | migration lint       |
| Door answering the new scope | yes (code)                | one flag for up to 50 orgs | door and route tests |
| Merge of rules               | yes (rules edited in Ops) | the flag's evaluation      | merge unit tests     |

## Rejected alternatives

- **Writing the feature flag table from staff access:** the table belongs to the feature-flag
  module; its `*Api` already reads and replaces rules.
- **Replacing the rules with the signed list:** an agent would drop rules it never saw.
- **One rule with a list of organizations:** the rule match takes one id; widening it is a change
  to every flag reader for one caller.
- **An undo through the same scope:** a person changes or removes rules in Ops.

## Consequences

- Two rule writes to the same flag at the same moment can lose one of them: this route and Ops,
  or two separately approved sessions. Each is a read then a replace with no version check.
  Writes here are rare and passkey-gated; the trail rows and the flag's `lastEditedBy` show
  which one landed.
- No audit row is written in each organization's log, like other platform scopes (ADR-202); the
  staff access trail is the record.
- The CLI gains `langwatch ops feature-flag-rule <flag> --on|--off --org <ids...> --reason`.

## References

- ADR-202 (staff access), ADR-209 and ADR-218 (one-write scopes)
- Spec: `modules/staff-access/specs/staff-access-feature-flag-rule.feature`

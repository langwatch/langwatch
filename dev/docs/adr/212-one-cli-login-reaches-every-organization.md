# ADR-212: One CLI login reaches every organization

**Date:** 2026-12-02

**Status:** Accepted

> One line: `langwatch login` approves **one login that holds one key per organization** the
> person belongs to (or the organizations or projects they pick), each key **follows its owner's
> live access**, a refresh **re-proves every part** and drops the lost ones with a reason, and a
> login for all organizations **grows into organizations joined later**.

## Context

- A CLI login was bound to one organization. A person in several (their company, a client, a
  personal organization) logged in again to switch, and the CLI held one key at a time.
- A CLI login key was capped at creation by the approver's grants (the creation-time ceiling),
  so a Member or Lite Member could only get a key narrower than an organization binding.
- The authz engine already caps every API key by its owner's live grants on each check
  (ADR-092 §9): effective(key) = grants(key) ∩ grants(owner).

## Decision

1. **A login is a list of parts.** The refresh and access token records carry a `login`
   (`reach`, `management`, `device_label`, `parts`, `removed`). Each part is one organization
   and the id of the CLI login key minted there. The home part (the organization the approval
   page was in, else the first part) anchors the token and the personal project, as before.
2. **Reach.** `{ kind: "all" }` (the default), `{ kind: "organizations", organization_ids }` or
   `{ kind: "projects", project_ids }`. The approval refuses an organization the person is not
   an active member of, a project they cannot open, an aggregate project and another person's
   personal project. A projects reach mints project-bound keys, one per organization.
3. **Keys follow their owner.** A part's key is minted with `followsOwner`: the creation-time
   owner ceiling is skipped and the check-time ceiling of ADR-092 §9 decides every request. So
   a whole-organization key for a Member reaches only their teams' projects, read live, and a
   lower role applies on the next request without a new login. A key made through a login key
   is still bounded by that key at creation (the caller-key ceiling).
4. **Management stays opt-in.** `--management` adds the management permissions held in each
   organization to organization-wide parts only; a projects reach with management is refused
   (`management_needs_organization`).
5. **Refresh re-proves each part.** A part is dropped with a reason when its organization's
   session limit passed (`expired`), the person left it (`offboarded`) or an admin revoked its
   key (`revoked`). Expired and offboarded keys are retired; a revoked part is never minted
   again. A deactivated person loses every part, so the refresh is refused. A refresh never
   adds reach to a narrowed login; a login for all organizations mints a key in an
   organization joined since.
6. **Ending.** Logout, the devices page and "revoke all" revoke every part's key. An
   organization admin revoking the key in their API keys ends only that part. Each
   organization's audit log gets `auth.cli_login.approved` when the person approves,
   `auth.cli_login.started` per key the exchange or a refresh issues (naming the device),
   `auth.cli_login.revoked` for a devices-page revoke and `auth.cli_login.ended` at logout.
   An expired part carries the organization's session limit in days, so the CLI can say it.
7. **Backwards compatible.** The CLI opts in with `multi_organization: true` on the device-code
   request. An older CLI gets the one-organization page and answers, and a login from before
   this change refreshes as before, with no `login` field.

## Consequences

- One login per machine replaces the previous one in every organization it reached.
- The approval answer, exchange and refresh carry a `login` list; the CLI keeps one key per
  organization and resolves the project and organization of each command from it.
- Session limits and audit stay per organization; no organization sees another's part.
- A person's key lists only that person's own personal workspace from `/api/projects`, so
  `whoami` never shows other members' personal workspaces; a service key still lists all.
- A permission refusal names the caller's own organization role (`meta.role`), except when the
  caller is not a member, so the CLI can say which role refused.

## References

- `specs/ai-gateway/governance/cli-login-organizations.feature`
- `modules/auth/process/src/features/cli-device/services/cli-device-login.service.ts`
- ADR-092 §9 (owner ceiling)

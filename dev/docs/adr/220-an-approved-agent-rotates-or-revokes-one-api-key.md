# ADR-220: An approved agent rotates or revokes one API key

**Date:** 2026-12-04

**Status:** Accepted

> One line: a staff-access scope **`api-key:rotate`** names one organization, one API key and one
> action (`rotate` or `revoke`); the operator's passkey signs all three, and the approved session
> runs that one write through `ApiKeyApi` and ends. Rotation is the product's own rotation: the
> same key, a new secret, the old secret refused at once.

## Context

- During a security incident a leaked project API key could not be rotated without a person
  opening the API keys page as a member of the customer's organization. `org.api_keys` reads
  keys; nothing an approved agent holds changes one.
- The support key's bags (`STAFF_SUPPORT_WRITE_PERMISSIONS`) leave out every credential
  permission on purpose (ADR-202). Adding `apiKeys:manage` to them would let any support session
  mint, change or revoke any key in the organization.
- ADR-209 and ADR-218 set the pattern for a write that names its targets: the request carries
  them, the passkey hash covers them, the route refuses any other body and ends the session
  before it runs.
- `specs/api-keys/api-key-rotation.feature` already decided what rotation means: the key keeps
  its id, settings and grants, only the secret changes, and the old secret stops at once.

## Decision

1. **One scope, one key, one action.** `api-key:rotate` is approved alone, names the
   organization, and carries `apiKeyAction: { apiKeyId, action }` with `action` one of `rotate`
   or `revoke`. It calls no function and mints no organization key; the door answers it.
2. **The passkey signs the key.** The hash covers the key's id, its name as the request read it,
   and the action. The approval page and the operators' mail show the name, the id and what will
   happen. Approving needs the organization's name typed, as content, support and a copy do.
3. **Checked before anyone is asked.** The request reads the key in the named organization: an
   unknown key, a key of another organization, a key LangWatch minted for itself, a revoked key,
   or an expired key on `rotate` is refused before an approval is spent.
4. **Rotation is the product's rotation.** `ApiKeyApi.rotate` swaps the secret in place, with
   the organization-admin caller rule. A new key beside the old one was rejected: it would be a
   second meaning of "rotate", and the recorded product decision is no grace period.
5. **Revoke is the same route.** `action: revoke` calls `ApiKeyApi.revoke` with cause `user`. It
   covers a leaked key whose consumer is gone, where no new secret is wanted.
6. **The secret is answered once.** The route answers the new token in its body and nowhere
   else: not in the trail row, the audit row, a log line or the session.
7. **Two records.** The trail row is written before the write, as for every staff call. The
   customer's audit log gets `staffAccess.apiKeyRotated` or `staffAccess.apiKeyRevoked`, naming
   the key id and name, the approving operator and the request.

## Constants

| Name            | Value                                                      | Purpose                             |
| --------------- | ---------------------------------------------------------- | ----------------------------------- |
| Scope           | `api-key:rotate`                                           | the agent's approved write          |
| Door permission | `opsApiKeyRotate:create`                                   | the agent route's declared door ask |
| Route           | `POST /api/staff-access/ops/api-key-rotations`             | the one write                       |
| Columns         | `rotationApiKeyId`, `rotationApiKeyName`, `rotationAction` | what the passkey signed             |
| Audit actions   | `staffAccess.apiKeyRotated`, `staffAccess.apiKeyRevoked`   | the customer's record               |

## Consequences

- An operator can rotate a leaked key from a coding agent in one approval; the consumer needs
  the new secret straight away, since the old one stops at once.
- One approval is one key. Rotating several keys asks several approvals.
- Spec: `modules/staff-access/specs/staff-access-api-key-rotate.feature`.

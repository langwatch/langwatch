# ADR-272: A personal project is private to its owner

**Date:** 2026-12-23

**Status:** Accepted

**Amends:** [ADR-002 (dashboard)](../../../modules/dashboard/adrs/002-organization-wide-dashboards-area.md)
decision 9, [ADR-092](092-unified-authorization-engine.md) §3,
[ADR-177](177-aggregate-project-reads-member-projects-through-grants.md) decisions 2, 5 and 9, and
[ADR-201](201-braids-show-matching-spans-in-another-projects-traces.md) §2 and §8.

**Behavioural contract:**
[personal-project-privacy.feature](../../../specs/ai-gateway/governance/personal-project-privacy.feature)
(the rule and the record) and
[admin-trace-access.feature](../../../specs/ai-gateway/governance/admin-trace-access.feature)
(the screens).

> One line: only its owner sees inside a personal project. One switch per organisation, off by
> default and held by our operators, makes the organisation's admins overseers of its personal
> projects. Every look by an overseer is recorded, and some organisations never get it.

## Context

A personal project is where one person's coding agents and experiments send their data. It belongs
to that person, but it sits inside an organisation, where a role held on the whole organisation
counts in every project below it. A personal project needs a rule of its own.

Two needs pull on that rule. People must be able to trust that their project is theirs. Some
organisations must be able to look, for compliance, and must be able to show who looked.

An admin also has work to do on a personal project without seeing inside it: retention, budgets,
offboarding, erasure requests.

## Decision

1. **Closed to everyone but the owner.** Unless overseer access is on (decision 5), another person's
   personal project is closed to people and to keys, whatever role or grant they hold. "Inside"
   means traces, sessions, prompts, files, charts, evaluations and agents. Spend and request counts
   are billing data and keep their own permissions.
2. **One place decides.** The permission engine holds the rule, so every person and key meets it. The
   first case that fits decides:
   1. the owner is let in;
   2. in a sealed organisation (decision 6), nobody else is;
   3. where overseer access is on, the right to look answers;
   4. where it is on, the rule takes nothing away either: every grant counts as it does in a shared
      project, so an admin, a role on the whole organisation, a direct grant and a key each open what
      they carry;
   5. where the owner is not clear, only a grant on that project or its team lets somebody in, for
      what that grant carries;
   6. everybody else is refused, a grant on the project or its team included.

   The owner is the one person the project and its team name between them. When they name nobody, or
   two different people, the owner is not clear, and so it is once the owner's account is erased.
   A project nothing can be read about counts as personal with no clear owner, never as shared. A key
   counts as the owner's when its user is the owner and the owner made it. A platform key with no
   user counts only through a grant on that very project or team.

   A person made a key when they also made every key it came from (ADR-210) and nobody else has
   rotated it. Rotation by somebody else hands them the secret, so the key names them as its maker
   from then on, and rotating it back does not undo that. A chain with a deleted key, a cycle or
   more than eight keys above does not count as made by its user.

   Every grant the owner holds counts in their own project, one on the whole organisation included.
   In case 5 a grant on the whole organisation opens nothing, for a person or a key. A refusal by this
   rule carries the reason `personal-project-private`. Code that reads in bulk asks
   the same rule through one shared helper on the authz contract, names the permission it reads with,
   and never works out "personal" itself. With overseer access on, that helper closes none of the
   organisation's projects.

3. **Looking is a right of its own, given by name.** The permission is `personalProjects:view`. It
   counts only in a custom role given directly to a person with a full seat, on the whole
   organisation. No built-in role holds it, Admin included, and neither a group, a team, a key nor
   `personalProjects:manage` confers it. With overseer access on it answers eleven permissions by
   itself: `project:view`, `analytics:view`, `cost:view`, `traces:view`, `annotations:view`,
   `evaluations:view`, `datasets:view`, `workflows:view`, `experiments:view`, `prompts:view` and
   `scenarios:view`. It opens no shared project, and it changes, shares and runs nothing. A key uses
   its user's right only when that user is on record as its maker, and only for permissions the key
   itself carries.
   Nobody can give a permission they lack, and no admin holds this one, so giving it has a rule of
   its own: a person with `organization:manage`, signed in as themselves, with overseer access on. A
   request says who gives it in person, and one that says nothing is refused. Anyone with
   `organization:manage`, keys and the directory included, can take it away, also once overseer
   access is off. Editing a role that somebody holds never adds or removes it. Giving and
   taking each write an audit row: `personal_project.right_given` and `personal_project.right_taken`.
4. **An admin still runs the project.** These permissions keep working on a closed project:
   `team:view`, `team:manage`, `project:update`, `project:manage`, `auditLog:view`,
   `virtualKeys:view`, `virtualKeys:viewOtherPersonal`, `virtualKeys:rotate`, `virtualKeys:delete`,
   `virtualKeys:update`, every `gatewayBudgets` action, `gatewayUsage:view`, `traces:create` and
   `traces:delete`. They open settings, never content. A permission only the organisation confers,
   such as `organization:view`, is not about the project and is not changed by it. Updating or
   replacing an agent through `/api/v1/agents` answers with the agent, so it also asks
   `project:view`, in every project.

   In a closed project, a route that asks one of them and touches content asks a content permission
   too. Creating, updating or replacing an agent, uploading, confirming or deleting a file, pinning a
   trace and changing a Slack connection ask `project:view`. Archiving, restoring or erasing chosen
   traces asks `traces:view`. Model providers and default models decide where the owner's prompts go,
   so there they are set only by those the rule lets in. In a shared project, and with overseer access
   on, the route's own permission is enough. A check lists the routes that ask one of these
   permissions and fails on a new one.

5. **One switch, off by default, held by our operators.** `personal_projects_overseer` is a system
   flag with rules per organisation. An organisation cannot set it. An admin requests it in Settings.
   - **Off**, the default: only the owner sees inside. An admin, a role on the whole organisation, a
     direct grant and a key with no user are refused, and nobody can be given the right to look.
     Case 5 of decision 2 says what holds where the owner is not clear.
   - **On**: the organisation's admins are overseers, every grant counts as it does in a shared
     project, and an admin can give the right to look to named people. An admin holds the Admin role,
     or `organization:manage` on the organisation by any grant, direct or through a group. An admin's
     key, a key with no user and a key in the owner's name that somebody else made count as an
     admin's look.

   A change reaches new requests within seconds, and a page that is already open within five minutes:
   a live stream asks the decision that opened it again about every two minutes, and ends when it is
   refused. Asking again is no new look. While access cannot be checked, the last answer stands. When
   the flag cannot be read, a process keeps the last answer it read for that organisation. With none,
   it counts as off.

6. **Some organisations never get overseer access.** `PERSONAL_PROJECTS_SEALED_ORG_IDS` names them in the
   deployment's settings. It is read first and beats the switch and its environment override:
   only an owner on record sees inside. Where the owner is not clear nobody does, whatever grant they
   hold. No screen or route changes it. A process logs how many it holds, never which.
7. **Every look is recorded, or refused.** An allowed read of what is inside someone else's personal
   project writes one `personal_project.view` audit row per asker, reason, set of projects and five
   minutes. The reason is `right`, `admin` or `direct-grant` (case 5 of decision 2), taken from the
   engine's own decision. What grants alone decide in case 4 is not recorded, but for an admin or a
   key that counts as one. The
   row names the person, the key, the owner, the projects and the first permission asked, and the
   staff member when one is acting as that person; a staff access key is named as LangWatch staff. It
   never holds content or query text. A read through a braid is the exception: ADR-201 §8 records it
   as `braided_spans.viewed`, per person, staff member, reader and owner, and it adds no row here.
   If the row cannot be written, the read is refused, but for an admin's in case 4: that goes ahead
   with a warning in our own logs, so a failing record takes no access away there. Sending traces never
   waits for it. The browser's own view row and its copy in the security feed stay.
8. **Whatever gathers from many projects follows the same rule.** For a closed project:
   - an aggregate leaves it out when the proof is made, except for its owner (ADR-177);
   - a braid out of it works only when its owner made it (ADR-201);
   - the agent registry shows the agent's name, its owner and its status, says that its details are
     hidden, and it can still be stopped;
   - the security feed of traces leaves it out;
   - the audit log keeps who, what, when and whether it failed, and blanks the arguments, the before
     and after, and the error text, also where only those details name the project. Its security feed
     leaves the error text out;
   - only the owner rotates their own key, and an admin can still revoke it;
   - a member's gateway key can be renamed, budgeted, enabled and disabled, and not pointed elsewhere;
   - the legacy project key only sends;
   - emails about its monitors and automations go to the owner;
   - only someone a role or grant would otherwise let in is told that the project is private. An
     address that opens nothing for anybody else is answered as one no project has.

   With overseer access on or off:
   - the right to look changes nothing. A route that asks only a view permission and changes a personal
     project, such as running a prompt or saving a view the project shares, asks once more, and the
     right is no answer to that;
   - the key of a person who was given the right is rotated by that person alone;
   - the owner is shown who looked inside, by name, the newest 50 looks of the last 90 days, and
     nothing of the other projects a look covered. Nobody else can read that list.

9. **Sharing a dashboard never shares its data.** A widget reads as the person looking at it. One
   that names a closed project answers as a missing project does. What an owner shares on purpose, by
   a share link or a braid, stays shared.

## Rationale / Trade-offs

**A right of its own, not a view permission in a role.** A custom role holds across the organisation,
so one that listed `traces:view` would open every shared project too. The right answers for personal
projects and nothing else. It is a separate resource, so "full" on projects never includes it.

**By name, never through a group.** A group is edited by a directory or by whoever manages it, and
then no row names the person who gave the right.

**A rule about the project, not a deny grant.** ADR-092 keeps grants a plain union, so that adding
one never removes power. That holds. This rule reads a fact about the project, who owns it, and no
grant changes it.

**Refusing a look that cannot be recorded** means a slow or failing audit log stops people with the
right, and a direct grant holder while the switch is off, reading other people's projects. We accept
that. A record that is true only on good days is not a record.

**The switch is ours, not the organisation's.** It costs the organisation a request. In return, no
single admin can open their colleagues' projects, and a member can be told so.

**One switch, off by default.** Off, the promise to a member needs no footnote. On, it changes one
thing, who sees inside, and changes it to the rule every other project follows, so there is no third
kind of access to explain or to test. Off by default means nobody has to act for a project to be
private, and a switch nobody could read fails to the private side.

## Consequences

- The privacy promise to a member is one sentence, and the engine keeps it.
- A new reader that asks the engine follows the rule with no work. One that reads in bulk must call
  the shared helper. A check on recording lists every reader that asks past the route doors.
- Support for an admin who cannot see a member's traces starts with the owner, who can share a link.
- In shared projects too, updating or replacing an agent through `/api/v1/agents` takes
  `project:view` beside `project:update`. A custom role needs both.
- A self-hosted operator holds the switch and the list for their own install.
- While the switch is off, a role on the whole organisation opens every shared project and no personal
  one. An organisation that relies on it to read personal projects needs overseer access.

**What this does not cover.** That a personal project exists, its name, its spend and its request
counts are not hidden from admins. Copies already sent out, such as exports and emails, are not
called back. Our own staff's access follows its own rules.

## Alternatives

- **A check in each reader.** There are dozens, and the next one would forget. Rejected.
- **Rewriting the stored grants.** It is slow to undo, and the next grant would open the project
  again. Rejected.
- **A typed deny grant (ADR-092 §3).** Someone would have to write one per person and project, and
  could forget or remove it. Rejected.
- **A setting the organisation's admins flip themselves.** The people it lets in would be the people
  who decide. Rejected.
- **Two switches, one for the right and one that closes admins out.** That makes four states to
  explain and to test, where the rule needs two. Rejected.
- **Overseers by name only, admins refused while the switch is on.** The request comes from an
  organisation whose admins must look, and each of them would first give themselves the right. The
  record of looks, not a second grant, is what holds them to account. Rejected.
- **Never opening for anyone.** Some organisations have a duty to look. Rejected.
- **Recording a look without refusing when the record fails.** Rejected, as above.

## References

- [query-params.feature](../../../specs/lwql/query-params.feature), QP09d to QP09g
- [aggregate-project.feature](../../../specs/governance/aggregate-project.feature)
- [ADR-171](171-developer-seat.md), the seat whose holder owns only a personal project
- [ADR-212](212-one-cli-login-reaches-every-organization.md), which projects a login lists by name

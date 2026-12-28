# ADR-293: Many organizations share one placement on a managed server

**Date:** 2026-12-28

**Status:** Proposed

> One line: a placement is one database on a managed ClickHouse server that many organizations share, routed under a reserved id that each organization's row stores, and a switch lets new organizations start there.

## Context

- One organization can already have a ClickHouse server of its own: `CLICKHOUSE_URL__<label>__<organization id>` routes it, and its row records the label. The upgrade, the statement limits, the metrics and LangWatchQL set-up all run once per route.
- Most organizations are small. A server, a set of variables and a deploy for each does not work for thousands of them, and a new organization cannot wait for a deploy.
- A wrong route shows one organization another one's data, or splits its data over two servers. Routing refuses what it does not know and never falls back to the shared server.

## Decision

1. **A placement is routed like one organization.** It takes the same variables, under the reserved id `placement_<label>`: `CLICKHOUSE_URL__free1__placement_free1` and the others of a managed server. No organization id starts with `placement_`. Everything that runs once per route runs once per placement, unchanged.
2. **The organization's row names its placement.** `Organization.privateClickHouseLabel` stores the whole id, `placement_free1`, so it can never be read as the label of an organization's own server. There is no new column.
3. **Routing order.** The organization's own route, then the placement its row names, then the shared server. A placement this process has no route for is refused with `private_dataplane_unavailable`, also by a release that does not know placements.
4. **Isolation is the shared server's.** Every statement still names its tenant, and a read over projects of two organizations stays refused inside one placement. LangWatchQL has one login per placement with the shared server's row policies.
5. **A switch decides at sign-up, once.** `release_new_organizations_on_placement` is off by default. On, an organization that signs up is created with the placement in the same transaction. With the switch off or unreadable, or without exactly one usable placement, it is created on the shared server. Turning it off moves no organization back.
6. **One answer to "whose data is on this server".** The route of a placement names none of its organizations, and one that moved leaves older rows behind. A read over every organization asks `privateServersOf` for the servers, each once, and `servingServersOf` for the server that serves each organization, asked once after the reads. An organization on a placement this process cannot reach is on no server: the rows it left elsewhere do not count.
7. **A missing route raises an alert.** `private_dataplane_refused_total` counts every refused statement by kind and problem, and starts at 0.
8. **Nothing changes without a placement.** An installation with no `placement_` variable makes no new lookup, and its statements are the same.

## Alternatives

- **One database per organization on the managed server.** Stronger separation, but thousands of databases with every table each: migrations and server metadata grow with the number of customers.
- **A new column for the placement.** Clearer in the table, but an older release would not read it and would write to the shared server. The existing column is refused there.
- **A list of organizations in a variable.** Every sign-up would need a deploy.

## Consequences

- Every process must run a release that knows placements, with the placement's variables, before the switch goes on.
- An organization on a placement cannot be copied to a server of its own yet. The copy task refuses it.
- A placement has one statement limit for all its organizations, as the shared server does.
- Organizations made through the API, for licence customers and by the system stay on the shared server.

## References

- [`specs/private-dataplane/clickhouse-placement.feature`](../../../specs/private-dataplane/clickhouse-placement.feature)
- [`specs/private-dataplane/clickhouse-routing.feature`](../../../specs/private-dataplane/clickhouse-routing.feature)
- [ADR-200](./200-lwql-answers-only-where-the-data-and-the-isolation-are.md): where LangWatchQL answers

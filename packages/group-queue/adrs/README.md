# Group Queue architecture decisions

These decisions define the reusable Group Queue framework:

- [Group Queue framework boundary](./20260820-group-queue-framework-boundary.md)
- [Redis Cluster hash tags](./006-redis-cluster-hash-tags.md)
- [Canonical payload envelope](./026-canonical-payload-envelope.md)
- [Content-addressed payload store](./029-content-addressed-payload-store.md)
- [Payload cost](./069-payload-cost.md)
- [Staged job identity](./080-staged-job-identity.md)
- [Coalesced batch bisection](./090-coalesced-batch-bisection.md)
- [Terminal drop completes the slot](./091-terminal-drop-completes-the-slot.md)
- [Tenant claims index](./092-tenant-claims-index.md)
- [Tenant backlog bound](./093-tenant-backlog-bound.md)
- [Slow groups leave part of the cap](./094-limited-groups-leave-room.md)

Product queue policy lives with its owning feature or in the central
[application ADR index](../../../dev/docs/adr/README.md).

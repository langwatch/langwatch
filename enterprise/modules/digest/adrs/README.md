# Digest architecture decisions

| Decision                                                                                                         | Status   |
| ---------------------------------------------------------------------------------------------------------------- | -------- |
| [Digest owns the weekly email and sends it through our own mailer](./001-digest-boundary.md)                     | Accepted |
| [On for everyone, one email per organization, opt-out in settings](./002-per-organization-email-for-everyone.md) | Accepted |
| [The weekly digest is one feed email of capped rows](./003-one-feed-email.md)                                    | Accepted |
| [The weekly digest is an A/B test of two versions](./004-digest-ab-test.md)                                      | Accepted |
| [An agent sends the owner their own test digests](./005-owner-test-endpoint.md)                                  | Accepted |
| [A release flag turns the weekly digest on, one organization at a time](./006-release-flag-rollout.md)           | Accepted |

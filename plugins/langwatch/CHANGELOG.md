# Changelog

## [1.4.1](https://github.com/langwatch/langwatch/compare/agent-plugin@v1.4.0...agent-plugin@v1.4.1) (2027-01-02)


### Miscellaneous

* point in-app docs links at langwatch.ai/docs ([#11009](https://github.com/langwatch/langwatch/issues/11009)) ([d99fa68](https://github.com/langwatch/langwatch/commit/d99fa6885b8a867255f45cc45e9141195de1d8e6))

## [1.4.0](https://github.com/langwatch/langwatch/compare/agent-plugin@v1.3.0...agent-plugin@v1.4.0) (2026-12-26)


### Features

* **data-privacy:** ask before a financed organization changes PII, and cap what we pay ([#10935](https://github.com/langwatch/langwatch/issues/10935)) ([5038a9d](https://github.com/langwatch/langwatch/commit/5038a9d344cb16edb2cf5eb9c8c214b73e0888bd))


### Bug Fixes

* **coding-agent:** charge a subagent's work to the branch it declared ([#10707](https://github.com/langwatch/langwatch/issues/10707)) ([fcbe164](https://github.com/langwatch/langwatch/commit/fcbe16427780663b594a59d01dac04cef49557f0))
* **sdk-typescript:** attribute each context declaration to the Bash call that ran it ([#10840](https://github.com/langwatch/langwatch/issues/10840)) ([8331160](https://github.com/langwatch/langwatch/commit/8331160b4830aea5f688301012d2844809036925))

## [1.3.0](https://github.com/langwatch/langwatch/compare/agent-plugin@v1.2.1...agent-plugin@v1.3.0) (2026-12-07)


### Features

* **coding-agent:** custom attributes per session turn ([#10363](https://github.com/langwatch/langwatch/issues/10363)) ([4c365ba](https://github.com/langwatch/langwatch/commit/4c365bad0f9e68779836f1a9aa390721db37f2b4))
* **evaluation:** run the PII evaluator and guardrail on the LangWatch PII model (re-land [#10239](https://github.com/langwatch/langwatch/issues/10239)) ([#10326](https://github.com/langwatch/langwatch/issues/10326)) ([d3a8b71](https://github.com/langwatch/langwatch/commit/d3a8b71a8480e48e0f98b6f8251a00252744c324))

## [1.2.1](https://github.com/langwatch/langwatch/compare/agent-plugin@v1.2.0...agent-plugin@v1.2.1) (2026-12-06)


### Bug Fixes

* **agent-plugin,cli:** keep claude helper runs whose model call failed off the Sessions list ([#10260](https://github.com/langwatch/langwatch/issues/10260)) ([76a6fa0](https://github.com/langwatch/langwatch/commit/76a6fa0577ab0462737c1789588301488c55b63d))
* **skills:** trace search defaults to 7 days, find-traces falls back outside Langy, tracing checks use the installing interpreter and the run's start time ([#9835](https://github.com/langwatch/langwatch/issues/9835)) ([c6f7733](https://github.com/langwatch/langwatch/commit/c6f77331bcc987e36e4ad10f595ada7518cb8118))

## [1.2.0](https://github.com/langwatch/langwatch/compare/agent-plugin@v1.1.0...agent-plugin@v1.2.0) (2026-09-13)


### Features

* **agent-plugin,cli:** run the installed CLI from a committed launcher instead of a bundled hook ([#8095](https://github.com/langwatch/langwatch/issues/8095)) ([2877be0](https://github.com/langwatch/langwatch/commit/2877be087bf9da0726b5c10d79c01a825080ed38))
* **agent-plugin,cli:** run the installed CLI from a committed launcher instead of a bundled hook ([#8095](https://github.com/langwatch/langwatch/issues/8095)) ([e9d9ea0](https://github.com/langwatch/langwatch/commit/e9d9ea025d4daa61418e49ff2b051558d76d817b))

## [1.1.0](https://github.com/langwatch/langwatch/compare/agent-plugin@v1.0.0...agent-plugin@v1.1.0) (2026-09-01)

### Features

- **agent-plugin:** agent-declared working context with langwatch ingest context ([#7464](https://github.com/langwatch/langwatch/issues/7464)) ([9ffa03d](https://github.com/langwatch/langwatch/commit/9ffa03dfc1b1b2b777ee37bb42703de5c8fef0e0))

### Miscellaneous

- **deps-dev:** bump the types group across 1 directory with 2 updates ([#6789](https://github.com/langwatch/langwatch/issues/6789)) ([7be2d04](https://github.com/langwatch/langwatch/commit/7be2d04c798b46a29b9b5b046dbb28a1e6c369e7))

### Code Refactoring

- **typescript:** move the workspace to TypeScript 7, and stop a typecheck filling a 9 GiB ceiling ([#7081](https://github.com/langwatch/langwatch/issues/7081)) ([f79b748](https://github.com/langwatch/langwatch/commit/f79b74898b6a921823ebd32c57ac2295d79e6113))

## 1.0.0 (2026-08-10)

### Features

- **agent-plugin:** first-class LangWatch plugin for Claude Code and Agent Plugins 1.0 ([#6747](https://github.com/langwatch/langwatch/issues/6747)) ([25625c4](https://github.com/langwatch/langwatch/commit/25625c44e53d6dd23d647e58fad9783464e8a1e2))

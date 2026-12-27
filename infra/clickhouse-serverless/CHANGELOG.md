# Changelog

## [0.7.0](https://github.com/langwatch/langwatch/compare/clickhouse-serverless-image@v0.7.0...clickhouse-serverless-image@v0.7.0) (2026-12-27)


### Miscellaneous

* **clickhouse-serverless-image:** Synchronize clickhouse-serverless versions

## [0.7.0](https://github.com/langwatch/langwatch/compare/clickhouse-serverless-image@v0.6.0...clickhouse-serverless-image@v0.7.0) (2026-12-27)


### Features

* **clickhouse-serverless:** keep SQL access entities and named collections in Keeper behind a flag ([#10702](https://github.com/langwatch/langwatch/issues/10702)) ([b3942a5](https://github.com/langwatch/langwatch/commit/b3942a5d6099e3a99932d1859dd916fac2a72546))


### Bug Fixes

* **clickhouse:** hold a write for at most 200 ms by default ([#11337](https://github.com/langwatch/langwatch/issues/11337)) ([cfc0361](https://github.com/langwatch/langwatch/commit/cfc03615ac248e5608f7f9e59b3a526d00f24153))
* **clickhouse:** write new data to the hot disk first when cold storage is on ([#11313](https://github.com/langwatch/langwatch/issues/11313)) ([2a689c3](https://github.com/langwatch/langwatch/commit/2a689c3249c8b9d926ab32b229823b07a1fbeb17))
* **security:** sprint fixes for 100 advisories (litellm, tar, mysql2, pydantic, go-jose) ([#10725](https://github.com/langwatch/langwatch/issues/10725)) ([c390bbf](https://github.com/langwatch/langwatch/commit/c390bbf2961d82f6077b97bd0ca3f16d84c2760b))

## [0.6.0](https://github.com/langwatch/langwatch/compare/clickhouse-serverless-image@v0.5.1...clickhouse-serverless-image@v0.6.0) (2026-12-07)


### Features

* **evaluation:** run the PII evaluator and guardrail on the LangWatch PII model (re-land [#10239](https://github.com/langwatch/langwatch/issues/10239)) ([#10326](https://github.com/langwatch/langwatch/issues/10326)) ([d3a8b71](https://github.com/langwatch/langwatch/commit/d3a8b71a8480e48e0f98b6f8251a00252744c324))

## [0.5.1](https://github.com/langwatch/langwatch/compare/clickhouse-serverless-image@v0.5.0...clickhouse-serverless-image@v0.5.1) (2026-12-06)


### Bug Fixes

* **ci:** retry the flaky metrics probe, Playwright install, clipboard read and apt update ([#9978](https://github.com/langwatch/langwatch/issues/9978)) ([e9cce5d](https://github.com/langwatch/langwatch/commit/e9cce5de64586c5b83d0f1c4a7a9e0811174ef01))
* **instant-evals:** judge on the Conversations lens, settle ended runs, judge questions typed in search ([#9876](https://github.com/langwatch/langwatch/issues/9876)) ([24af415](https://github.com/langwatch/langwatch/commit/24af415ff68747952f2669cc5bde7611fcb85024))
* **security:** fix 9 advisories (msgpackr, papaparse, mcp-go, x/crypto, x/text, fastapi) ([#10213](https://github.com/langwatch/langwatch/issues/10213)) ([13f02d6](https://github.com/langwatch/langwatch/commit/13f02d6ef6f329a2111c9c80725bd4cb6f88598a))

## [0.5.0](https://github.com/langwatch/langwatch/compare/clickhouse-serverless-image@v0.4.0...clickhouse-serverless-image@v0.5.0) (2026-11-16)


### Features

* **clickhouse-serverless:** per-user caps in access.yaml ([#9533](https://github.com/langwatch/langwatch/issues/9533)) ([1959838](https://github.com/langwatch/langwatch/commit/1959838a062d0ae0dd2f9c48fe67bfa135c74a68))


### Bug Fixes

* **clickhouse-serverless:** bound memory on pods of 4 GiB or less ([#8856](https://github.com/langwatch/langwatch/issues/8856)) ([495155c](https://github.com/langwatch/langwatch/commit/495155cf746d207717411cf67cd46c4a6407eaec))
* **clickhouse-serverless:** build on 26.8.36.3 and find backups in renamed backup_log copies ([#9490](https://github.com/langwatch/langwatch/issues/9490)) ([e41fb25](https://github.com/langwatch/langwatch/commit/e41fb2517f607ebca3fa00188ade958df8912717))
* **clickhouse-serverless:** elect the backup runner when system.clusters repeats a replica ([#9530](https://github.com/langwatch/langwatch/issues/9530)) ([b26728c](https://github.com/langwatch/langwatch/commit/b26728c7c31762a6834977a7e05b6b1ca8f9c011))
* **go:** bump the toolchain to go1.27.3 for GO-2026-6809 ([#8905](https://github.com/langwatch/langwatch/issues/8905)) ([5d58b64](https://github.com/langwatch/langwatch/commit/5d58b64194dde3a1ee1cfe2f746616c08d5eb903))
* **governance:** centre the overview again and empty its lists with the design system's line ([#8932](https://github.com/langwatch/langwatch/issues/8932)) ([685c8e7](https://github.com/langwatch/langwatch/commit/685c8e729cb0f443bf44a49f9821f4285eb8c626))
* **security:** pin Node to 24.22.1 for the October 2026 security releases ([#8933](https://github.com/langwatch/langwatch/issues/8933)) ([84b8925](https://github.com/langwatch/langwatch/commit/84b892544207ee63f7ed04e890820fb08f04a6d8))


### Miscellaneous

* **go:** bump the toolchain to go1.27.4 for GO-2026-6859 ([#9493](https://github.com/langwatch/langwatch/issues/9493)) ([7f72e80](https://github.com/langwatch/langwatch/commit/7f72e809899adbdaa0505def37978591573f08a6))

## [0.4.0](https://github.com/langwatch/langwatch/compare/clickhouse-serverless-image@v0.3.0...clickhouse-serverless-image@v0.4.0) (2026-09-12)


### Features

* **lwql:** ship the backend working by default on helm install/upgrade (self-provisioning) ([#7331](https://github.com/langwatch/langwatch/issues/7331)) ([b9aa200](https://github.com/langwatch/langwatch/commit/b9aa200aaa8bc4c458c510390522b830f54ddc31))


### Bug Fixes

* **release:** infra/clickhouse-serverless changes now cut a release ([#7393](https://github.com/langwatch/langwatch/issues/7393)) ([df41888](https://github.com/langwatch/langwatch/commit/df41888e0a2861eb93d886b1798cb9ad2b81e7b9))

## [0.2.0](https://github.com/langwatch/langwatch/compare/clickhouse-serverless@v0.1.0...clickhouse-serverless@v0.2.0) (2026-04-08)

### Features

- serverless clickhouse with auto-tuning and optimisations for a langwatch install + helm chart ([#2949](https://github.com/langwatch/langwatch/issues/2949)) ([ddb722b](https://github.com/langwatch/langwatch/commit/ddb722b120c70af1747842187936f14b8895d5ca))

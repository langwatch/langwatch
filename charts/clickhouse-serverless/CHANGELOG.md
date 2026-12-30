# Changelog

## [0.7.0](https://github.com/langwatch/langwatch/compare/clickhouse-serverless@v0.6.0...clickhouse-serverless@v0.7.0) (2026-12-27)


### Features

* **clickhouse-serverless:** keep SQL access entities and named collections in Keeper behind a flag ([#10702](https://github.com/langwatch/langwatch/issues/10702)) ([b3942a5](https://github.com/langwatch/langwatch/commit/b3942a5d6099e3a99932d1859dd916fac2a72546))


### Bug Fixes

* **clickhouse:** hold a write for at most 200 ms by default ([#11337](https://github.com/langwatch/langwatch/issues/11337)) ([cfc0361](https://github.com/langwatch/langwatch/commit/cfc03615ac248e5608f7f9e59b3a526d00f24153))
* **self-hosted:** evaluators reach private model servers, and installs with no internet start clean ([#11311](https://github.com/langwatch/langwatch/issues/11311)) ([1fc75c0](https://github.com/langwatch/langwatch/commit/1fc75c0787ab32b0e0943a9cfd2d02457c7f6243))

## [0.6.0](https://github.com/langwatch/langwatch/compare/clickhouse-serverless@v0.5.1...clickhouse-serverless@v0.6.0) (2026-12-07)


### Features

* **evaluation:** run the PII evaluator and guardrail on the LangWatch PII model (re-land [#10239](https://github.com/langwatch/langwatch/issues/10239)) ([#10326](https://github.com/langwatch/langwatch/issues/10326)) ([d3a8b71](https://github.com/langwatch/langwatch/commit/d3a8b71a8480e48e0f98b6f8251a00252744c324))

## [0.5.1](https://github.com/langwatch/langwatch/compare/clickhouse-serverless@v0.5.0...clickhouse-serverless@v0.5.1) (2026-12-06)


### Bug Fixes

* **charts:** render integer tunables as digits in every chart, not floats ([#9965](https://github.com/langwatch/langwatch/issues/9965)) ([3d478cb](https://github.com/langwatch/langwatch/commit/3d478cb15bfc4c919421cbe38fab77e28ffc4878))

## [0.5.0](https://github.com/langwatch/langwatch/compare/clickhouse-serverless@v0.4.0...clickhouse-serverless@v0.5.0) (2026-11-17)


### Bug Fixes

* **clickhouse-serverless:** build on 26.8.36.3 and find backups in renamed backup_log copies ([#9490](https://github.com/langwatch/langwatch/issues/9490)) ([e41fb25](https://github.com/langwatch/langwatch/commit/e41fb2517f607ebca3fa00188ade958df8912717))
* **helm:** bump chart images for CVE fixes (postgres, redis, curl, prometheus, alpine/k8s) ([#9208](https://github.com/langwatch/langwatch/issues/9208)) ([ad7c623](https://github.com/langwatch/langwatch/commit/ad7c623567ba6fa783fa317e353da28941dc6f5d))
* **release:** cut the clickhouse-serverless chart as 0.5.0 to match its image ([#9645](https://github.com/langwatch/langwatch/issues/9645)) ([ce9bf33](https://github.com/langwatch/langwatch/commit/ce9bf338fd3f6a15447899eb3209ef22f2e92855))

## [0.4.0](https://github.com/langwatch/langwatch/compare/clickhouse-serverless@v0.3.0...clickhouse-serverless@v0.4.0) (2026-09-12)


### Features

* **lwql:** ship the backend working by default on helm install/upgrade (self-provisioning) ([#7331](https://github.com/langwatch/langwatch/issues/7331)) ([b9aa200](https://github.com/langwatch/langwatch/commit/b9aa200aaa8bc4c458c510390522b830f54ddc31))

## [0.3.0](https://github.com/langwatch/langwatch/compare/clickhouse-serverless-0.2.0...clickhouse-serverless@v0.3.0) (2026-08-07)

### Features

- **charts:** alert when a ClickHouse backup stops succeeding ([#6436](https://github.com/langwatch/langwatch/issues/6436)) ([16c3dbc](https://github.com/langwatch/langwatch/commit/16c3dbc4a8a04b0ff79ba75e0544f05351d870bd))
- **charts:** consolidated chart hardening — admission control, ingress path blocking, component flags, signed OCI prereleases ([#6375](https://github.com/langwatch/langwatch/issues/6375)) ([4531d24](https://github.com/langwatch/langwatch/commit/4531d2434862c7c4cdd78b1dca5d46cb663430c0))

### Code Refactoring

- **build:** single pnpm workspace + restructure into sdks/ platform/ services/ mcp/ infra/ (ADR-076) ([#6405](https://github.com/langwatch/langwatch/issues/6405)) ([2bbeb7d](https://github.com/langwatch/langwatch/commit/2bbeb7dd2e0747e81478f22c3165adb9163c9f99))

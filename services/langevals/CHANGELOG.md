# Changelog

## [3.3.0](https://github.com/langwatch/langwatch/compare/langevals@v3.2.0...langevals@v3.3.0) (2026-12-19)


### Features

* **data-privacy:** redact national ID and tax numbers of 40 countries by check digit ([#10748](https://github.com/langwatch/langwatch/issues/10748)) ([5b7ee7b](https://github.com/langwatch/langwatch/commit/5b7ee7ba28f2275a45c1a363f5c036dddae89e31))
* **evaluation:** topic clustering as a batch-level online evaluation ([#10722](https://github.com/langwatch/langwatch/issues/10722)) ([b06338d](https://github.com/langwatch/langwatch/commit/b06338d8e35ce2ded9012c56a1a2678f2c45ea85))
* **security:** private model endpoints over PrivateLink, staff own the addresses, customers own the names ([#9740](https://github.com/langwatch/langwatch/issues/9740)) ([f82a785](https://github.com/langwatch/langwatch/commit/f82a785345228c8e27196e8f8f666fd50f5c4ab9))


### Bug Fixes

* **model-provider:** price long prompts at long-context tiers ([#10300](https://github.com/langwatch/langwatch/issues/10300)) ([88a3c99](https://github.com/langwatch/langwatch/commit/88a3c995651ab3a399446fa2481c3799464ced12))
* **pii:** redact an all-caps surname written before a comma ([#10729](https://github.com/langwatch/langwatch/issues/10729)) ([9b5e6eb](https://github.com/langwatch/langwatch/commit/9b5e6eb89efd13952b5b64df06f5bdc79f32f684))
* **pii:** redact checksum-valid Aadhaar and CPF numbers ([#10730](https://github.com/langwatch/langwatch/issues/10730)) ([22c8c87](https://github.com/langwatch/langwatch/commit/22c8c8774d98290898cc504dc31ace844a3b25a7))
* **security:** fix 4 urllib3 advisories (urllib3 2.8.1) ([#10649](https://github.com/langwatch/langwatch/issues/10649)) ([7c3f14b](https://github.com/langwatch/langwatch/commit/7c3f14b3e1c63d38f9e3cf2ba0fbc30f3c7ad06d))
* **security:** raise litellm floor to 1.112.2 (GHSA-MR5R-2FFJ-28WP) ([#10418](https://github.com/langwatch/langwatch/issues/10418)) ([0ced6a0](https://github.com/langwatch/langwatch/commit/0ced6a0bc4a46d8253ff0c8d94718f49cca9a874))
* **security:** sprint fixes for 100 advisories (litellm, tar, mysql2, pydantic, go-jose) ([#10725](https://github.com/langwatch/langwatch/issues/10725)) ([c390bbf](https://github.com/langwatch/langwatch/commit/c390bbf2961d82f6077b97bd0ca3f16d84c2760b))


### Miscellaneous

* **langevals:** read the engine proxy from the service's own settings ([#10489](https://github.com/langwatch/langwatch/issues/10489)) ([9a5f150](https://github.com/langwatch/langwatch/commit/9a5f150144dc0474bd1fbf188509c6dd8de79542))

## [3.2.0](https://github.com/langwatch/langwatch/compare/langevals@v3.1.1...langevals@v3.2.0) (2026-12-07)


### Features

* **evaluation:** run the PII evaluator and guardrail on the LangWatch PII model (re-land [#10239](https://github.com/langwatch/langwatch/issues/10239)) ([#10326](https://github.com/langwatch/langwatch/issues/10326)) ([d3a8b71](https://github.com/langwatch/langwatch/commit/d3a8b71a8480e48e0f98b6f8251a00252744c324))


### Bug Fixes

* **security:** fix 46 advisories (undici, domutils, sanitize-html, glob, litellm, sqlalchemy, filelock) ([#10380](https://github.com/langwatch/langwatch/issues/10380)) ([2e8a3f1](https://github.com/langwatch/langwatch/commit/2e8a3f1d5d9ec504f214904cfc62ec2742cf1c4c))


### Miscellaneous

* **deps:** drop expired release-age exceptions ([#10384](https://github.com/langwatch/langwatch/issues/10384)) ([68e5d91](https://github.com/langwatch/langwatch/commit/68e5d91b7877ae0898cd6fc4674cee6b44c4dd20))

## [3.1.1](https://github.com/langwatch/langwatch/compare/langevals@v3.1.0...langevals@v3.1.1) (2026-12-06)


### Bug Fixes

* **evaluations:** keep a slow judge alive past the 100 s edge proxy, retry a fast failure once ([#10223](https://github.com/langwatch/langwatch/issues/10223)) ([5e13a2e](https://github.com/langwatch/langwatch/commit/5e13a2eaa3aa9965790062db754628ac48661d30))
* **langevals:** accept only service account keys as Vertex AI credentials ([#10294](https://github.com/langwatch/langwatch/issues/10294)) ([c0a9719](https://github.com/langwatch/langwatch/commit/c0a9719e4ccff24424f67c9fbd72e85c48d68946))
* **langevals:** give each judge call at least a minute before splitting the deadline into retries ([#10215](https://github.com/langwatch/langwatch/issues/10215)) ([d7452fc](https://github.com/langwatch/langwatch/commit/d7452fcd96974284f35baea740844f5350dfb90a))
* **langevals:** read double-escaped and unicode line breaks in Presidio content ([#10120](https://github.com/langwatch/langwatch/issues/10120)) ([0818ba3](https://github.com/langwatch/langwatch/commit/0818ba3b22f47e624461619c6ba76f0c53300a35))
* **langevals:** read escaped line breaks in Presidio content that is not JSON ([#10118](https://github.com/langwatch/langwatch/issues/10118)) ([04ed8b5](https://github.com/langwatch/langwatch/commit/04ed8b58c2e0869714ec90bf6617fae2b81aeabc))
* **security:** bump ragas to 0.4.4 for the multimodal SSRF advisory ([#10206](https://github.com/langwatch/langwatch/issues/10206)) ([222bc1a](https://github.com/langwatch/langwatch/commit/222bc1aae6faa7d6c81f5d44b3475fb2529a2e3b))
* **security:** bump soupsieve, opentelemetry-api and tornado, drop unused arize-phoenix ([#9895](https://github.com/langwatch/langwatch/issues/9895)) ([95c5195](https://github.com/langwatch/langwatch/commit/95c5195023d83cab52121fea0098d2ff8db6b0cc))
* **security:** fix 11 advisories (@trpc/server, litellm, go-chi, @hono/node-server, dompurify) ([#9838](https://github.com/langwatch/langwatch/issues/9838)) ([6ee78d8](https://github.com/langwatch/langwatch/commit/6ee78d8688903d39588b72888376a5fdfe8a43ae))
* **security:** fix 9 advisories (msgpackr, papaparse, mcp-go, x/crypto, x/text, fastapi) ([#10213](https://github.com/langwatch/langwatch/issues/10213)) ([13f02d6](https://github.com/langwatch/langwatch/commit/13f02d6ef6f329a2111c9c80725bd4cb6f88598a))
* **security:** fix CVE-2026-134821, CVE-2026-134820 (gunicorn) ([#9794](https://github.com/langwatch/langwatch/issues/9794)) ([a994f1e](https://github.com/langwatch/langwatch/commit/a994f1e8620013e34b414d7c240244ae536d9bc7))
* **security:** fix GHSA-23P9-V872-36P9 (lxml) ([#10111](https://github.com/langwatch/langwatch/issues/10111)) ([3572e79](https://github.com/langwatch/langwatch/commit/3572e7986b48bea5e1ce8d2031a5c21b86b51fda))
* **security:** raise uv floors for nltk, pyasn1, pypdf, filelock, dnspython and joserfc ([#9783](https://github.com/langwatch/langwatch/issues/9783)) ([0e3f51f](https://github.com/langwatch/langwatch/commit/0e3f51f4c40b0f3ac3dc6d2376bf6e91912c8baf))
* **security:** vitest 5.0.5, go-chi, scenario-go grpc, fastmcp-slim and the remaining uv floors ([#8995](https://github.com/langwatch/langwatch/issues/8995)) ([1349269](https://github.com/langwatch/langwatch/commit/1349269a6001241beaf31ed23855808f15a13d7b))
* tighten sign-in, egress and internal-route checks across services ([#10070](https://github.com/langwatch/langwatch/issues/10070)) ([f36a1c1](https://github.com/langwatch/langwatch/commit/f36a1c166c5d16c612f348660e9c875b6aad642a))
* **topic:** answer a clustering model with no API key as the customer's to fix ([#10031](https://github.com/langwatch/langwatch/issues/10031)) ([f3468c5](https://github.com/langwatch/langwatch/commit/f3468c58f9fec31e1854af3af920cfa9d322b8e9))


### Miscellaneous

* **main:** release langwatch 3.31.0 ([#10004](https://github.com/langwatch/langwatch/issues/10004)) ([1edc0e5](https://github.com/langwatch/langwatch/commit/1edc0e59ff48ffe7704527abe0d741d21a45604c))

## [3.1.0](https://github.com/langwatch/langwatch/compare/langevals@v3.0.0...langevals@v3.1.0) (2026-09-12)

### Features

- **agent-testing:** suite fields and evaluators on scenario runs ([#7867](https://github.com/langwatch/langwatch/issues/7867)) ([0bcf01e](https://github.com/langwatch/langwatch/commit/0bcf01edb3d8cc36aa62cd48e6ee147a7b01b45b))
- **experiments:** the workbench copilot measures before it edits ([#7550](https://github.com/langwatch/langwatch/issues/7550)) ([2343dd5](https://github.com/langwatch/langwatch/commit/2343dd587777edf8b567754fe3523ff9cd6b7b1c))
- **langevals:** run same-credential evaluations concurrently ([#7190](https://github.com/langwatch/langwatch/issues/7190)) ([3b5e26a](https://github.com/langwatch/langwatch/commit/3b5e26a9916db0efa6d79b30db0fdef7033c06b5))
- **langy:** drive the experiments workbench as a prompt improvement copilot ([#7424](https://github.com/langwatch/langwatch/issues/7424)) ([1e0d104](https://github.com/langwatch/langwatch/commit/1e0d1040b39c13089ecca01e437a15d2590224ae))

### Bug Fixes

- **docs:** keep internal notes out of the published site, and gate what Mintlify cannot ([#6824](https://github.com/langwatch/langwatch/issues/6824)) ([41f5002](https://github.com/langwatch/langwatch/commit/41f5002b313de2785362afb786e84db7f86ff867))
- **langevals:** keep the server responsive under load and size workers by the real CPU limit ([#7133](https://github.com/langwatch/langwatch/issues/7133)) ([083440d](https://github.com/langwatch/langwatch/commit/083440d963a529412bbbf39a934d1409f8b1fa70))
- **langevals:** stop self-hosted evaluators crashing on dspy thread-affinity and retry-storming 400s ([#7129](https://github.com/langwatch/langwatch/issues/7129)) ([ae45dc5](https://github.com/langwatch/langwatch/commit/ae45dc5752b3f4b679f5789246fed362c2cdaa4d))
- quick fixes for the top recurring prod errors ([#7465](https://github.com/langwatch/langwatch/issues/7465)) ([1c92514](https://github.com/langwatch/langwatch/commit/1c92514a25bdf6d57b6ad84d25800f7af35ff85a))

### Miscellaneous

- **deps-dev:** bump pandas from 2.3.3 to 3.0.5 in /services/langevals ([#7252](https://github.com/langwatch/langwatch/issues/7252)) ([1f7aba9](https://github.com/langwatch/langwatch/commit/1f7aba9b37bf9804951e9975023e20aec308e7c8))
- **deps:** bump arize-phoenix from 14.6.0 to 20.0.0 in /services/langevals in the arize group across 1 directory ([#7289](https://github.com/langwatch/langwatch/issues/7289)) ([df74857](https://github.com/langwatch/langwatch/commit/df74857b57c53c959164917640791e240a38afab))
- **deps:** bump boto3 from 1.43.68 to 1.43.69 in /services/langevals in the minor-and-patch group across 1 directory ([#7293](https://github.com/langwatch/langwatch/issues/7293)) ([bc87542](https://github.com/langwatch/langwatch/commit/bc87542fac41b544665f4976a174955e189f65bf))
- **deps:** bump gunicorn from 25.0.1 to 26.0.0 in /services/langevals ([#7256](https://github.com/langwatch/langwatch/issues/7256)) ([b5c1746](https://github.com/langwatch/langwatch/commit/b5c1746e2055bcbf3afe6e3a8713da8fcec7964d))
- **deps:** bump structlog from 25.5.0 to 26.1.0 in /services/langevals ([#7255](https://github.com/langwatch/langwatch/issues/7255)) ([c53a68a](https://github.com/langwatch/langwatch/commit/c53a68a3eac3bc40a29a30c1d4368dc454b3b649))
- **deps:** bump tenacity from 8.5.0 to 9.1.4 in /services/langevals ([#7254](https://github.com/langwatch/langwatch/issues/7254)) ([883c0d2](https://github.com/langwatch/langwatch/commit/883c0d218573534fcad830b867a1b94660e12ecb))
- **deps:** bump the minor-and-patch group in /services/langevals with 23 updates ([#7251](https://github.com/langwatch/langwatch/issues/7251)) ([b81bc60](https://github.com/langwatch/langwatch/commit/b81bc60bb93d374ff6b4fa2cca544532aeaeca13))
- **deps:** bump zipp from 3.23.0 to 4.1.0 in /services/langevals ([#7257](https://github.com/langwatch/langwatch/issues/7257)) ([4be2c51](https://github.com/langwatch/langwatch/commit/4be2c5189187052c4d654de3e0cc1c1e51cb7181))
- **security:** clear the dependabot alert backlog (278 open alerts triaged) ([#7195](https://github.com/langwatch/langwatch/issues/7195)) ([e5e64aa](https://github.com/langwatch/langwatch/commit/e5e64aa692c519eeebd5dc2e6b36c4263ec2191d))

## [3.0.0](https://github.com/langwatch/langwatch/compare/langevals@v2.2.0...langevals@v3.0.0) (2026-08-08)

### ⚠ BREAKING CHANGES

- **evaluators:** evaluations, monitors and experiments referencing a legacy/ragas_* evaluator type stop working. Their current equivalents in the ragas/* family remain available.

### Features

- **evaluators:** remove the legacy Ragas evaluators ([#6600](https://github.com/langwatch/langwatch/issues/6600)) ([ef9ea90](https://github.com/langwatch/langwatch/commit/ef9ea90e22bc2adb92bacf5c732cc996c9782bfe))

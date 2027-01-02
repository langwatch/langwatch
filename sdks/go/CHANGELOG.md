# Changelog

## [1.4.0](https://github.com/langwatch/langwatch/compare/sdks/go/v1.3.0...sdks/go/v1.4.0) (2027-01-02)


### Features

* **evaluation:** put the strict guardrail rules behind a flag of their own ([#11633](https://github.com/langwatch/langwatch/issues/11633)) ([52246d0](https://github.com/langwatch/langwatch/commit/52246d068526e6476fd9311f2fb1d5d74ecc117c))
* **evaluation:** read online evaluation results over the api, cli and mcp ([#11310](https://github.com/langwatch/langwatch/issues/11310)) ([70dd3ea](https://github.com/langwatch/langwatch/commit/70dd3eaf18bef3ccda42d4171b6147994b792ff4))
* **gateway:** set the address of a virtual key's own OpenAI credential ([#11398](https://github.com/langwatch/langwatch/issues/11398)) ([d1925ec](https://github.com/langwatch/langwatch/commit/d1925ec853478e5b1ee540e9cfbd911cc09a81ae))
* **monitor:** exact checks, Langy in the open editor, cost cards and daily judge checks ([#11349](https://github.com/langwatch/langwatch/issues/11349)) ([c248286](https://github.com/langwatch/langwatch/commit/c24828623f4b77c5fbcc2061c4aa3ee651878a35))


### Bug Fixes

* **evaluation:** a guardrail call that outlasts the plain JSON wait still answers passed ([#11392](https://github.com/langwatch/langwatch/issues/11392)) ([f6e01c7](https://github.com/langwatch/langwatch/commit/f6e01c71e1f191c3633a450f7e2fb0da778a8f3c))


### Miscellaneous

* **billing:** make Stripe webhook handling idempotent and async ([#11480](https://github.com/langwatch/langwatch/issues/11480)) ([9c96d3d](https://github.com/langwatch/langwatch/commit/9c96d3dcf9d26698725970236357645db434c7dc))

## [1.3.0](https://github.com/langwatch/langwatch/compare/sdks/go/v1.2.0...sdks/go/v1.3.0) (2026-12-27)


### Features

* **authz:** keep personal projects private, with an overseer role per organization ([#10992](https://github.com/langwatch/langwatch/issues/10992)) ([41a84c3](https://github.com/langwatch/langwatch/commit/41a84c370f6f6d95bb2912663da4f3fda0414e7b))
* **automation:** follow-up actions, Automations page and trace labels for online evaluations ([#10693](https://github.com/langwatch/langwatch/issues/10693)) ([58518d5](https://github.com/langwatch/langwatch/commit/58518d5e65febeb1dc53fb723038d736726ca98e))
* **automation:** triggers as LangWatchQL statements, micro-batch, value alerts and silent migration ([#10681](https://github.com/langwatch/langwatch/issues/10681)) ([8c9bb55](https://github.com/langwatch/langwatch/commit/8c9bb55f23bcb1125048d0f1969a52d0a75b7b59))
* **cli:** langwatch models list, credits and try, with an API-key credits read ([#10895](https://github.com/langwatch/langwatch/issues/10895)) ([a40308f](https://github.com/langwatch/langwatch/commit/a40308f10dc988b6e9574832e370f15998d8ba3f))
* **cli:** templates, conditions and versions of online evaluations from the CLI and MCP ([#11309](https://github.com/langwatch/langwatch/issues/11309)) ([b57ecc4](https://github.com/langwatch/langwatch/commit/b57ecc40efafa4c47f48cf5c3d673844b01d411c))
* **data-privacy:** ask before a financed organization changes PII, and cap what we pay ([#10935](https://github.com/langwatch/langwatch/issues/10935)) ([5038a9d](https://github.com/langwatch/langwatch/commit/5038a9d344cb16edb2cf5eb9c8c214b73e0888bd))
* **evaluation:** a guardrail runs any evaluator and passes only what it judged ([#11128](https://github.com/langwatch/langwatch/issues/11128)) ([9fb8446](https://github.com/langwatch/langwatch/commit/9fb8446d9c5c0d7494aa3b4f8490e28d47a10c60))
* **evaluation:** alert on batch results of online evaluations ([#10721](https://github.com/langwatch/langwatch/issues/10721)) ([8c3fa2b](https://github.com/langwatch/langwatch/commit/8c3fa2b14b9d81c4271d2229681c006b9085078a))
* **evaluation:** check and charge online evaluations on the gateway's spend ledger ([#10958](https://github.com/langwatch/langwatch/issues/10958)) ([5c78b25](https://github.com/langwatch/langwatch/commit/5c78b25fa5cd959ee4f34caf47f3f7414ba73d77))
* **evaluation:** price routed Instant checks in the online evaluation estimate ([#10638](https://github.com/langwatch/langwatch/issues/10638)) ([956c56c](https://github.com/langwatch/langwatch/commit/956c56c73167d6edb83648ca21b3516bd5d11f1e))
* **evaluation:** run online evaluations after another evaluation's result ([#10574](https://github.com/langwatch/langwatch/issues/10574)) ([bdcb6aa](https://github.com/langwatch/langwatch/commit/bdcb6aabb4cb39f34aea9a3a3f8ea9e0b7d56fe0))
* **evaluation:** run online evaluations at batch level on a schedule ([#10719](https://github.com/langwatch/langwatch/issues/10719)) ([c1b45c1](https://github.com/langwatch/langwatch/commit/c1b45c1202bc92062fc31ede834a6e1de3da83b5))
* **experiment:** put a category on a result's feedback ([#10652](https://github.com/langwatch/langwatch/issues/10652)) ([a8726e5](https://github.com/langwatch/langwatch/commit/a8726e5f065e04cc7165d7f046a50ad864275db8))
* **gateway:** a virtual key with its own budget can call LangWatch models ([#10844](https://github.com/langwatch/langwatch/issues/10844)) ([80e60af](https://github.com/langwatch/langwatch/commit/80e60af4fb8c061b23db2bd503ac5253b7a09dda))
* **insight:** insight cards act like feed cards, with Langy-written actions, comment, postpone and done ([#10705](https://github.com/langwatch/langwatch/issues/10705)) ([5c32128](https://github.com/langwatch/langwatch/commit/5c3212854ac7ce0ca36727dd183d276fdac8d9ce))
* **insight:** team feed, turn sources and member reactions ([#10835](https://github.com/langwatch/langwatch/issues/10835)) ([44d2386](https://github.com/langwatch/langwatch/commit/44d2386b55a0b1fe4a4e7fcef8c63dd9fddc9f7b))
* **model-provider:** add another row of a provider over REST and the CLI ([#11056](https://github.com/langwatch/langwatch/issues/11056)) ([32b324f](https://github.com/langwatch/langwatch/commit/32b324f9175bc082a9a128368ea935d8187f07ea))
* **monitor:** add and remove a judge's examples in its editor ([#11335](https://github.com/langwatch/langwatch/issues/11335)) ([cf15e00](https://github.com/langwatch/langwatch/commit/cf15e00776f3bef41d3b2b851547635cf7ba660f))
* **monitor:** turn on online evaluations from templates ([#10734](https://github.com/langwatch/langwatch/issues/10734)) ([453cd81](https://github.com/langwatch/langwatch/commit/453cd818795f16a5108cd97a410f098068b44c41))
* **online-evaluations:** create and change query-based evaluations from the CLI and MCP ([#11028](https://github.com/langwatch/langwatch/issues/11028)) ([9a3ea37](https://github.com/langwatch/langwatch/commit/9a3ea371b00a2da4db4199b8296d5930ba2075fd))
* **ops:** add Checkup rows for LangWatch models on self-hosted installs ([#10824](https://github.com/langwatch/langwatch/issues/10824)) ([a65300c](https://github.com/langwatch/langwatch/commit/a65300c96726c63b4c581fb424b42bf8de27097a))
* **scenarios:** setup and teardown report what changed ([#10197](https://github.com/langwatch/langwatch/issues/10197)) ([6681c0c](https://github.com/langwatch/langwatch/commit/6681c0c2bee58275701a8537aa60a4af6cc74349))


### Bug Fixes

* **analytics:** count a conversation-level monitor's latest result per conversation in its charts ([#10778](https://github.com/langwatch/langwatch/issues/10778)) ([0e4ed66](https://github.com/langwatch/langwatch/commit/0e4ed66cb8747a4160b1c3f428006597101944a2))
* **analytics:** make evaluation charts match the results they summarise ([#10771](https://github.com/langwatch/langwatch/issues/10771)) ([ac5123c](https://github.com/langwatch/langwatch/commit/ac5123c892a017cd4c3d188404cd1acc38c7f4e7))
* **evaluation:** a PII guardrail that could not run never answers passed ([#10888](https://github.com/langwatch/langwatch/issues/10888)) ([4edc80c](https://github.com/langwatch/langwatch/commit/4edc80c4aeaeba24d46c2f4a2b7a6dcead4f132e))
* **evaluation:** answer a plain JSON evaluate call with a named 504 before the edge proxy cuts it ([#10862](https://github.com/langwatch/langwatch/issues/10862)) ([260c2de](https://github.com/langwatch/langwatch/commit/260c2deff7b5360c2ad728961ee463e364449365))
* **evaluation:** evaluate calls survive deploys and slow judges, guardrails run a fixed monitor ([#10787](https://github.com/langwatch/langwatch/issues/10787)) ([f8d5547](https://github.com/langwatch/langwatch/commit/f8d5547660a9df8dc3569972e41e81e3afd1c783))
* **evaluation:** never echo a judge's key in guardrail blocks or evaluate answers ([#10744](https://github.com/langwatch/langwatch/issues/10744)) ([37043bd](https://github.com/langwatch/langwatch/commit/37043bd68b5f80570275b8c6f4fb01f87cc126f7))
* **evaluation:** pause an online evaluation whose query the privacy settings refuse ([#11134](https://github.com/langwatch/langwatch/issues/11134)) ([30e39fe](https://github.com/langwatch/langwatch/commit/30e39feee1b16e9c5cc3d961052a327b4664bda2))
* **evaluation:** store and show an absent score or verdict as empty ([#10769](https://github.com/langwatch/langwatch/issues/10769)) ([3120e3a](https://github.com/langwatch/langwatch/commit/3120e3ab2abd7badf9c37a38dd5f55f77b90ec17))
* **evaluator:** run workflow evaluators on the workflow version they were saved with ([#10755](https://github.com/langwatch/langwatch/issues/10755)) ([75be8a3](https://github.com/langwatch/langwatch/commit/75be8a31acd6c2206428750ea1d1c9da0e660508))
* **gateway:** count the tokens OpenAI writes to its prompt cache ([#10963](https://github.com/langwatch/langwatch/issues/10963)) ([6af199d](https://github.com/langwatch/langwatch/commit/6af199deec22b60119a5b18116d081bf46bf09b6))
* **instant:** bill every paid provider call at cost plus the markup ([#11243](https://github.com/langwatch/langwatch/issues/11243)) ([1c13453](https://github.com/langwatch/langwatch/commit/1c13453c3a175dd8d490e3f41880c0eb071e54ba))
* **mcp:** a signed-in client lists LangWatch models and is offered no organization tool ([#11100](https://github.com/langwatch/langwatch/issues/11100)) ([fb8f765](https://github.com/langwatch/langwatch/commit/fb8f7655ad4878bb64241730f6e427f1867e984a))
* **model-provider:** one rule for stored provider secrets ([#10750](https://github.com/langwatch/langwatch/issues/10750)) ([58acb84](https://github.com/langwatch/langwatch/commit/58acb84321846771af4f916fbea2b8b2c4bd837c))
* **model-provider:** stop offering models their provider shut down ([#10959](https://github.com/langwatch/langwatch/issues/10959)) ([720b0d4](https://github.com/langwatch/langwatch/commit/720b0d435e391091154e883407cf1a4948472be2))
* **monitor:** online evaluation templates as a showroom ([#10905](https://github.com/langwatch/langwatch/issues/10905)) ([9d755f0](https://github.com/langwatch/langwatch/commit/9d755f038d0c5da65c330e05fcb9dd29265ed24f))
* **monitor:** the online evaluation editor flag gives the query fields on its own ([#10679](https://github.com/langwatch/langwatch/issues/10679)) ([b220051](https://github.com/langwatch/langwatch/commit/b220051d56e30b382acfe1d74ac5a6fdbaa2060a))
* **online-evaluations:** judge conversations after a query update, and other CLI and MCP review follow-ups ([#11070](https://github.com/langwatch/langwatch/issues/11070)) ([6a681eb](https://github.com/langwatch/langwatch/commit/6a681ebfe7b591bccdaea2b3a78883aaf30438c6))
* **online-evaluations:** read estimates from an older server in the Python client, CLI and MCP tools ([#11082](https://github.com/langwatch/langwatch/issues/11082)) ([0eab4c0](https://github.com/langwatch/langwatch/commit/0eab4c0b8036b6769befdf61fe57de16954e387c))
* **security:** fix CVE-2026-141997, CVE-2026-97044, CVE-2026-145489 and 12 more (undici, Go toolchain, tar-fs, tsx, systeminformation, nodemailer) ([#11304](https://github.com/langwatch/langwatch/issues/11304)) ([2275d89](https://github.com/langwatch/langwatch/commit/2275d8954b5ff46d63e3be508e0478c15d40ba6d))
* **security:** fix CVE-2026-56857, CVE-2026-78663, GHSA-C8WQ-GRC8-QGRW and 65 more (Go toolchain, x/net, grpc, pyarrow, open, OpenTelemetry, minimatch) ([#11306](https://github.com/langwatch/langwatch/issues/11306)) ([7474f43](https://github.com/langwatch/langwatch/commit/7474f43e96272660ebb77cda4ee98fb2e8fc234b))
* **security:** fix CVE-2026-97044, CVE-2026-97047 (go sdk x/net) ([#10514](https://github.com/langwatch/langwatch/issues/10514)) ([47700f9](https://github.com/langwatch/langwatch/commit/47700f96bbca7eacbdd7843e6ecb6f245386a298))
* **security:** fix GHSA-49PP-H3PG-V763, GHSA-FJHJ-HVGG-J937 (go otel exporters) ([#10291](https://github.com/langwatch/langwatch/issues/10291)) ([10278f5](https://github.com/langwatch/langwatch/commit/10278f50fdcfc23361c2f7cc601405399ee0d783))
* **suite:** warn when a run plan attaches an evaluator its suite already maps differently ([#10777](https://github.com/langwatch/langwatch/issues/10777)) ([7d4d090](https://github.com/langwatch/langwatch/commit/7d4d0906ab7f3f7ecfb377485300cfd72ee8d084))
* **trace:** hide tool-call arguments and results when tools content is restricted ([#10499](https://github.com/langwatch/langwatch/issues/10499)) ([d01140b](https://github.com/langwatch/langwatch/commit/d01140bc30a0a262e7a4df668e925206421e32f0))


### Documentation

* **evaluation:** say when caps and budgets stop online evaluations ([#10971](https://github.com/langwatch/langwatch/issues/10971)) ([c0c734c](https://github.com/langwatch/langwatch/commit/c0c734c57abc3d0502fcb67a5baf193eafa1732b))

## [1.2.0](https://github.com/langwatch/langwatch/compare/sdks/go/v1.1.0...sdks/go/v1.2.0) (2026-12-07)


### Features

* **aigateway:** relay TypeSafe Jev on /v1/systemone and let a key drop message bodies from its traces ([#10351](https://github.com/langwatch/langwatch/issues/10351)) ([87bcddf](https://github.com/langwatch/langwatch/commit/87bcddfdc2fb74c33e03d80b6bfde78fa5eded0e))
* **evaluation:** run the PII evaluator and guardrail on the LangWatch PII model (re-land [#10239](https://github.com/langwatch/langwatch/issues/10239)) ([#10326](https://github.com/langwatch/langwatch/issues/10326)) ([d3a8b71](https://github.com/langwatch/langwatch/commit/d3a8b71a8480e48e0f98b6f8251a00252744c324))
* **gateway:** a virtual key can carry its own provider credential ([#10376](https://github.com/langwatch/langwatch/issues/10376)) ([585c05c](https://github.com/langwatch/langwatch/commit/585c05c37b4908a17d5f47abd416bdae3b40f39a))
* **lwql:** a slow query answers with a SLOW_QUERY note on every surface ([#10365](https://github.com/langwatch/langwatch/issues/10365)) ([2d8f224](https://github.com/langwatch/langwatch/commit/2d8f224392af50195c544d066e25f7077a96d742))
* **models:** list LangWatch models with prices and let a LangWatch key call System One and PII on the gateway ([#10250](https://github.com/langwatch/langwatch/issues/10250)) ([6091f7c](https://github.com/langwatch/langwatch/commit/6091f7c13941fce537d8124ed4bbf6f0dfa00e3d))
* **organization:** ask the sign-up judge through the AI gateway on screening keys ([#10354](https://github.com/langwatch/langwatch/issues/10354)) ([d4b02b4](https://github.com/langwatch/langwatch/commit/d4b02b492bce7748c6d0760440cbeb25bc33f32b))
* **organization:** enforce sign-up refusals when screening is in enforce mode ([#10362](https://github.com/langwatch/langwatch/issues/10362)) ([ee96c72](https://github.com/langwatch/langwatch/commit/ee96c7270fb679a863630ec1faca42b1f18c6310))

## [1.1.0](https://github.com/langwatch/langwatch/compare/sdks/go/v1.0.0...sdks/go/v1.1.0) (2026-12-06)


### Features

* **account-suspension:** suspend an abusive account in one step, and undo it ([#10135](https://github.com/langwatch/langwatch/issues/10135)) ([324f78f](https://github.com/langwatch/langwatch/commit/324f78f6775fbfbb491b45445afc41f59babfdfe))
* **agent:** every agent type can declare run parameters, and runs use them ([#10150](https://github.com/langwatch/langwatch/issues/10150)) ([ce24a1a](https://github.com/langwatch/langwatch/commit/ce24a1aa4317bd17e21472d63cfb7ee7418dc0cd))
* **auth:** operators ban sign-up email domains at runtime, by hand or through an approved agent ([#10253](https://github.com/langwatch/langwatch/issues/10253)) ([1b9acb1](https://github.com/langwatch/langwatch/commit/1b9acb1f6aa093559760ebc791633269a6548e16))
* **experiments:** opt-in CI gate on evaluator failures; TS run() sends every input ([#9501](https://github.com/langwatch/langwatch/issues/9501)) ([eff2dac](https://github.com/langwatch/langwatch/commit/eff2dac43c18163cd5fac4f3cf850a55d9587d8c))
* **governance:** agent kill switch to stop agents on Databricks, Bedrock and the gateway, with approval and restore ([#9628](https://github.com/langwatch/langwatch/issues/9628)) ([857cc0d](https://github.com/langwatch/langwatch/commit/857cc0dc254c2cc7e1a1bd0096e753086a53648c))
* **governance:** discover agents on AWS, Google Cloud and ARD registries with shadow and dormant posture ([#9635](https://github.com/langwatch/langwatch/issues/9635)) ([46094f6](https://github.com/langwatch/langwatch/commit/46094f64f06b17f5de3b475af769140260e3a09c))
* **governance:** export, push and ingest OCSF 1.9 events for SIEMs ([#9624](https://github.com/langwatch/langwatch/issues/9624)) ([955477f](https://github.com/langwatch/langwatch/commit/955477f1936c3600b3d0880b2bf8f75b91a3a83f))
* **governance:** ingest OCSF AI events from AWS Security Lake ([#9638](https://github.com/langwatch/langwatch/issues/9638)) ([0db90c2](https://github.com/langwatch/langwatch/commit/0db90c242a639ef1adaf89148e816950a430a5c8))
* **langy:** measured changes, CI as the lab, traces always found, and a judge that reads long traces ([#9536](https://github.com/langwatch/langwatch/issues/9536)) ([a697ebd](https://github.com/langwatch/langwatch/commit/a697ebdf2403dc0aad86e3240fa7e00620d2395d))
* **model-provider:** organization-level provider writes over REST and the CLI ([#10311](https://github.com/langwatch/langwatch/issues/10311)) ([10b0bce](https://github.com/langwatch/langwatch/commit/10b0bce8ba2f85b0466b106bd86a2c4af4a6dd54))
* **model-provider:** say when each provider was last saved ([#10334](https://github.com/langwatch/langwatch/issues/10334)) ([d879cce](https://github.com/langwatch/langwatch/commit/d879ccec15a6bb8030fd2ef8a5835aa865269e2a))
* **organization:** one account per inbox, with an Ops exemption list ([#10317](https://github.com/langwatch/langwatch/issues/10317)) ([e9e205a](https://github.com/langwatch/langwatch/commit/e9e205a6417f3b1eebd8c86dd4771e7ae0964a04))
* **scenario:** add the Scenario Agent Connector agent type, runner only, behind a flag (ADR-194 phase 1) ([#9274](https://github.com/langwatch/langwatch/issues/9274)) ([bcb2d33](https://github.com/langwatch/langwatch/commit/bcb2d332e08518d843f674f613453b654b91c470))
* **scenario:** fixture parameters, connector released, test data docs ([#10248](https://github.com/langwatch/langwatch/issues/10248)) ([b62799d](https://github.com/langwatch/langwatch/commit/b62799de093107315b40d1e090d928c1895dbcad))
* **scenario:** red team scenario kind, suite templates and the OWASP LLM Top 10 2025 pack (phase 1) ([#9640](https://github.com/langwatch/langwatch/issues/9640)) ([52abff0](https://github.com/langwatch/langwatch/commit/52abff019b506f987e3acd481a8585fff7909c4e))
* **scenario:** return setup and teardown hook results on the run REST response ([#10148](https://github.com/langwatch/langwatch/issues/10148)) ([11617a4](https://github.com/langwatch/langwatch/commit/11617a43c0101e8c76e438407cfe097872c7b578))
* **staff-access:** an approved agent sets one feature flag rule ([#10322](https://github.com/langwatch/langwatch/issues/10322)) ([1b9af8a](https://github.com/langwatch/langwatch/commit/1b9af8aaf6fd3e71d7bc1221a95c525ee7ccec0a))
* **staff-access:** copy an organization's projects into another organization ([#9538](https://github.com/langwatch/langwatch/issues/9538)) ([7abf0c5](https://github.com/langwatch/langwatch/commit/7abf0c5335e079eec12250f52aca603df516fb25))
* **staff-access:** passkey-approved one-hour agent access for operators ([#9267](https://github.com/langwatch/langwatch/issues/9267)) ([26bb2bf](https://github.com/langwatch/langwatch/commit/26bb2bffbd7b03f91b7e4205d058aba307317a02))
* **staff-access:** time-boxed operator lease for account and sign-up actions ([#10279](https://github.com/langwatch/langwatch/issues/10279)) ([608b3f3](https://github.com/langwatch/langwatch/commit/608b3f35c0cd5287b1f0d8bad4e4d3fdd5d5c47f))
* **trace:** archive traces and delete them forever (GDPR) ([#10271](https://github.com/langwatch/langwatch/issues/10271)) ([7bd5178](https://github.com/langwatch/langwatch/commit/7bd5178738841720edb2a8b07fa1051f26b912ea))


### Bug Fixes

* **analytics:** widgets bucket and label time on the reader's clock ([#9963](https://github.com/langwatch/langwatch/issues/9963)) ([44a1dff](https://github.com/langwatch/langwatch/commit/44a1dff4f1d0bd0eed5cb98e0a7dc8339cee41f6))
* **auth:** review follow-ups for operator-banned email domains ([#10269](https://github.com/langwatch/langwatch/issues/10269)) ([35ec8f5](https://github.com/langwatch/langwatch/commit/35ec8f555a1874f5e27d1729c2fe93e73d44f35e))
* bound includeSpans trace search pages, and a round of error hygiene ([#8979](https://github.com/langwatch/langwatch/issues/8979)) ([ce120ab](https://github.com/langwatch/langwatch/commit/ce120ab2cedf7aa1db42655422145ffad1b303c3))
* **dashboards:** widgets and graphs created without a size land readable; /api/graphs takes the grid's bounds ([#9737](https://github.com/langwatch/langwatch/issues/9737)) ([88d08a7](https://github.com/langwatch/langwatch/commit/88d08a739420c0d1c47f279d1087746f7fb3dddb))
* **evaluations:** keep a slow judge alive past the 100 s edge proxy, retry a fast failure once ([#10223](https://github.com/langwatch/langwatch/issues/10223)) ([5e13a2e](https://github.com/langwatch/langwatch/commit/5e13a2eaa3aa9965790062db754628ac48661d30))
* **gateway:** a virtual key config update keeps the sections it leaves out ([#9779](https://github.com/langwatch/langwatch/issues/9779)) ([5ece2f7](https://github.com/langwatch/langwatch/commit/5ece2f746b19056f36ed4572bd9a86d887751bdb))
* **gateway:** settle the A2A proxy review follow-ups ([#9824](https://github.com/langwatch/langwatch/issues/9824)) ([5714ee1](https://github.com/langwatch/langwatch/commit/5714ee1d46c4768290d8bb1f233542f22579dfdd))
* **security:** bump golang.org/x/net to v0.62.0 in every Go module ([#9211](https://github.com/langwatch/langwatch/issues/9211)) ([fbcee24](https://github.com/langwatch/langwatch/commit/fbcee24fff7102a0b010f3c5ed62362d0f1bfe89))


### Miscellaneous

* **deps:** bump go.opentelemetry.io/otel to 1.47.0 in all Go modules ([#10122](https://github.com/langwatch/langwatch/issues/10122)) ([dfdfe14](https://github.com/langwatch/langwatch/commit/dfdfe14bbdcc9812d7d1d866284a271db65c07cc))
* **deps:** bump go.opentelemetry.io/otel/sdk from 1.45.0 to 1.47.0 in /sdks/go/client ([#10001](https://github.com/langwatch/langwatch/issues/10001)) ([b0a4755](https://github.com/langwatch/langwatch/commit/b0a47556e29860b63fa01ad32385940032094bef))
* **main:** release langwatch 3.31.0 ([#10004](https://github.com/langwatch/langwatch/issues/10004)) ([1edc0e5](https://github.com/langwatch/langwatch/commit/1edc0e59ff48ffe7704527abe0d741d21a45604c))

## [1.0.0](https://github.com/langwatch/langwatch/compare/sdks/go/v0.3.0...sdks/go/v1.0.0) (2026-09-09)

### ⚠ BREAKING CHANGES

- **sdk-go:** five Annotation fields are now values rather than pointers, because the schema marks them required — Id, CreatedAt, UpdatedAt, ProjectId and TraceId. Callers that dereference them (`*a.Id`) no longer compile; read the field directly. The remaining nullable fields — Comment, Email, IsThumbsUp, UserId — are unchanged and stay pointers.

### Features

- **agents:** connected agents, a decorated function is a simulation target ([#7655](https://github.com/langwatch/langwatch/issues/7655)) ([56922c0](https://github.com/langwatch/langwatch/commit/56922c0ee429bd5a38717960c09ede0d1905c0c3))

### Bug Fixes

- **sdk-go:** decode the annotations envelope and regenerate the REST client ([#7989](https://github.com/langwatch/langwatch/issues/7989)) ([8d0d350](https://github.com/langwatch/langwatch/commit/8d0d3503c0f755133e805e0fc150a65b0ba8b44c))

### Code Refactoring

- **event-sourcing:** retire the reactor vocabulary — post-event work is subscribers and process managers (ADR-098) ([#6956](https://github.com/langwatch/langwatch/issues/6956)) ([8609798](https://github.com/langwatch/langwatch/commit/8609798ba36387596a62f8c513fd76660bd500dc))

## [0.3.0](https://github.com/langwatch/langwatch/compare/sdk-go@v0.2.0...sdk-go@v0.3.0) (2026-05-13)

### Features

- **ai-gateway:** ship v1 GA — virtual keys, budgets, guardrails, Go data plane ([#3327](https://github.com/langwatch/langwatch/issues/3327)) ([bd6ce5b](https://github.com/langwatch/langwatch/commit/bd6ce5b09492d31471ce2120401dd97751348821))
- **auth:** fine-grained personal access tokens ([#3212](https://github.com/langwatch/langwatch/issues/3212)) ([#3213](https://github.com/langwatch/langwatch/issues/3213)) ([bb7a6ee](https://github.com/langwatch/langwatch/commit/bb7a6ee422e6442dafaafa0848cce1869f980d16))

### Bug Fixes

- **deps:** upgrade go.opentelemetry.io/otel to v1.41.0 in sdk-go ([#3671](https://github.com/langwatch/langwatch/issues/3671)) ([9256833](https://github.com/langwatch/langwatch/commit/9256833425d76a7620465035b961fe3b26817f5e))
- **release:** path-routed Release-As shadows for 6 polluted components ([#3627](https://github.com/langwatch/langwatch/issues/3627)) ([b39d59e](https://github.com/langwatch/langwatch/commit/b39d59e87ed6d87224d580271175650c1d4159a7))
- **release:** scope Release-As to langwatch, restore other components ([#3618](https://github.com/langwatch/langwatch/issues/3618)) ([e259e79](https://github.com/langwatch/langwatch/commit/e259e796b50e4d060e5c7f42cad1927f1da8a83d))

### Miscellaneous

- **deps:** bump the go_modules group across 3 directories with 1 update ([#2467](https://github.com/langwatch/langwatch/issues/2467)) ([12d98d9](https://github.com/langwatch/langwatch/commit/12d98d9802e7bcd2d45a4f7934041118813a0de2))
- **deps:** bump the go_modules group across 4 directories with 3 updates ([#3761](https://github.com/langwatch/langwatch/issues/3761)) ([92af646](https://github.com/langwatch/langwatch/commit/92af646f459c935eab93e32513ac5930e5ef75f3))
- **go-sdk:** update go version to 1.25 in go mod ([#3764](https://github.com/langwatch/langwatch/issues/3764)) ([ac141fd](https://github.com/langwatch/langwatch/commit/ac141fd1c87738ff410288d62938dce5ede9736a))
- release as 3.2.1 (override release-please from 3.3.0) ([#3615](https://github.com/langwatch/langwatch/issues/3615)) ([ca9d7a9](https://github.com/langwatch/langwatch/commit/ca9d7a9231a7b3d9d8cf9a28a48fa494b1daeb4b))
- **sdk-go:** single-footer shadow Release-As 0.3.0 ([24f1889](https://github.com/langwatch/langwatch/commit/24f1889395df2bc9828e948a1a5724db940df87f))

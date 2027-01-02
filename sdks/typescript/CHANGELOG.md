# Changelog

## [3.6.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v3.5.0...typescript-sdk@v3.6.0) (2027-01-02)


### Features

* **cli:** templates, conditions and versions of online evaluations from the CLI and MCP ([#11309](https://github.com/langwatch/langwatch/issues/11309)) ([b57ecc4](https://github.com/langwatch/langwatch/commit/b57ecc40efafa4c47f48cf5c3d673844b01d411c))
* **data-privacy:** find names in the process instead of Presidio, and run Strict without langevals ([#11376](https://github.com/langwatch/langwatch/issues/11376)) ([e584f94](https://github.com/langwatch/langwatch/commit/e584f949440cac65e50cc92050c81cfcd6bab9f5))
* **evaluation:** price routed Instant checks in the online evaluation estimate ([#10638](https://github.com/langwatch/langwatch/issues/10638)) ([956c56c](https://github.com/langwatch/langwatch/commit/956c56c73167d6edb83648ca21b3516bd5d11f1e))
* **evaluation:** put the strict guardrail rules behind a flag of their own ([#11633](https://github.com/langwatch/langwatch/issues/11633)) ([52246d0](https://github.com/langwatch/langwatch/commit/52246d068526e6476fd9311f2fb1d5d74ecc117c))
* **evaluation:** read online evaluation results over the api, cli and mcp ([#11310](https://github.com/langwatch/langwatch/issues/11310)) ([70dd3ea](https://github.com/langwatch/langwatch/commit/70dd3eaf18bef3ccda42d4171b6147994b792ff4))
* **gateway:** set the address of a virtual key's own OpenAI credential ([#11398](https://github.com/langwatch/langwatch/issues/11398)) ([d1925ec](https://github.com/langwatch/langwatch/commit/d1925ec853478e5b1ee540e9cfbd911cc09a81ae))
* **instant:** let a guardrail ask the model of the same check run directly ([#11240](https://github.com/langwatch/langwatch/issues/11240)) ([45919cf](https://github.com/langwatch/langwatch/commit/45919cf8df6f8437d3e662f051f826d6c11648ee))
* **online-evaluations:** give everyone the new evaluations and stop calling langevals ([#11437](https://github.com/langwatch/langwatch/issues/11437)) ([8bb3262](https://github.com/langwatch/langwatch/commit/8bb3262288f3f5a0226d1e43816460a14f3eb79b))


### Bug Fixes

* **cli:** pull the newer prompt text before locking its version ([#11577](https://github.com/langwatch/langwatch/issues/11577)) ([320002f](https://github.com/langwatch/langwatch/commit/320002fc1c15334ef2223245e5cc58987c8d2244))
* **docs:** check documented CLI commands and MCP tools against the published packages ([#11459](https://github.com/langwatch/langwatch/issues/11459)) ([d8b4143](https://github.com/langwatch/langwatch/commit/d8b414371dad2949613053a4d70dce898518f90e))
* **evaluation:** a guardrail call never passes unjudged ([#11225](https://github.com/langwatch/langwatch/issues/11225)) ([d02d0fe](https://github.com/langwatch/langwatch/commit/d02d0fed392f2178e8b3426cd106ef1544b69246))
* **instant:** bill every paid provider call at cost plus the markup ([#11243](https://github.com/langwatch/langwatch/issues/11243)) ([1c13453](https://github.com/langwatch/langwatch/commit/1c13453c3a175dd8d490e3f41880c0eb071e54ba))
* **langy:** grade holdout rows as overfitting checks and read the current refusal envelope ([#10842](https://github.com/langwatch/langwatch/issues/10842)) ([5b83840](https://github.com/langwatch/langwatch/commit/5b8384040bc5e0a68d4a161bd4fcb2b2e238004d))
* **langy:** keep set-aside rows unread and test failures with different causes ([#11298](https://github.com/langwatch/langwatch/issues/11298)) ([b1481e0](https://github.com/langwatch/langwatch/commit/b1481e03d534ba7be776a12bf997685a28b123b4))
* **redaction:** find personal data in texts over 250,000 characters ([#11239](https://github.com/langwatch/langwatch/issues/11239)) ([b881b06](https://github.com/langwatch/langwatch/commit/b881b0679b90cbf79a78a01ad7ef49f8a7d24be8))
* **security:** fix 25 advisories (crewjam/saml, httpx2, re2js) ([#11562](https://github.com/langwatch/langwatch/issues/11562)) ([da0d741](https://github.com/langwatch/langwatch/commit/da0d741d093717ea57e0ca96f1295d25074fbe6f))
* **security:** fix CVE-2026-141997, CVE-2026-97044, CVE-2026-145489 and 12 more (undici, Go toolchain, tar-fs, tsx, systeminformation, nodemailer) ([#11304](https://github.com/langwatch/langwatch/issues/11304)) ([2275d89](https://github.com/langwatch/langwatch/commit/2275d8954b5ff46d63e3be508e0478c15d40ba6d))
* **security:** fix CVE-2026-56857, CVE-2026-78663, GHSA-C8WQ-GRC8-QGRW and 65 more (Go toolchain, x/net, grpc, pyarrow, open, OpenTelemetry, minimatch) ([#11306](https://github.com/langwatch/langwatch/issues/11306)) ([7474f43](https://github.com/langwatch/langwatch/commit/7474f43e96272660ebb77cda4ee98fb2e8fc234b))
* **staff-access:** name the store a staff function could not read ([#11301](https://github.com/langwatch/langwatch/issues/11301)) ([1058c43](https://github.com/langwatch/langwatch/commit/1058c438f64e8bff7d7d1e11daa6dd02f42a5d9f))

## [3.5.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v3.4.0...typescript-sdk@v3.5.0) (2026-12-25)

`threadId` needs a LangWatch server that supports it. Other servers ignore it, and then a guardrail that sends only a `threadId` passes without checking anything. Always send the newest message in `data` too.


### Features

* **evaluation:** a guardrail runs any evaluator and passes only what it judged ([#11128](https://github.com/langwatch/langwatch/issues/11128)) ([9fb8446](https://github.com/langwatch/langwatch/commit/9fb8446d9c5c0d7494aa3b4f8490e28d47a10c60))


### Bug Fixes

* **evaluation:** keep the report order helper out of the app router type graph ([#11230](https://github.com/langwatch/langwatch/issues/11230)) ([e4c2cbc](https://github.com/langwatch/langwatch/commit/e4c2cbc0194f6d8c369406d831cac1a33b8345b8))
* **redaction:** keep media links that end in a file name ([#11140](https://github.com/langwatch/langwatch/issues/11140)) ([7e8c9cb](https://github.com/langwatch/langwatch/commit/7e8c9cb8e550a0038a1db1f19e2f5a91b11d9aa7))
* **sdk-typescript:** say which servers read a guardrail's threadId ([#11219](https://github.com/langwatch/langwatch/issues/11219)) ([4b36fb1](https://github.com/langwatch/langwatch/commit/4b36fb199a9d85c0d1344b9b7e6c6b6500739c02))
* **security:** fix CVE-2026-145650, CVE-2026-133245, CVE-2026-134164 (pnpm, parse5, probe-image-size) ([#11188](https://github.com/langwatch/langwatch/issues/11188)) ([82e2200](https://github.com/langwatch/langwatch/commit/82e2200a3e1deb2cb7b158d678c6e293813beb41))


### Miscellaneous

* **langy:** more commands ask first in a shared folder ([8b84ef9](https://github.com/langwatch/langwatch/commit/8b84ef9f8467fba17d814b7bf8918e925b1e22ca))

## [3.4.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v3.3.0...typescript-sdk@v3.4.0) (2026-12-25)


### Features

* **authz:** keep personal projects private, with an overseer role per organization ([#10992](https://github.com/langwatch/langwatch/issues/10992)) ([41a84c3](https://github.com/langwatch/langwatch/commit/41a84c370f6f6d95bb2912663da4f3fda0414e7b))
* **cli:** langwatch models list, credits and try, with an API-key credits read ([#10895](https://github.com/langwatch/langwatch/issues/10895)) ([a40308f](https://github.com/langwatch/langwatch/commit/a40308f10dc988b6e9574832e370f15998d8ba3f))
* **gateway:** an install reaches LangWatch Instant, Evals and Judge through its licence ([#10906](https://github.com/langwatch/langwatch/issues/10906)) ([20ef4d4](https://github.com/langwatch/langwatch/commit/20ef4d4080e64ea4f47394eb8169dc2a51bc8f0c))
* **model-provider:** add another row of a provider over REST and the CLI ([#11056](https://github.com/langwatch/langwatch/issues/11056)) ([32b324f](https://github.com/langwatch/langwatch/commit/32b324f9175bc082a9a128368ea935d8187f07ea))
* **online-evaluations:** create and change query-based evaluations from the CLI and MCP ([#11028](https://github.com/langwatch/langwatch/issues/11028)) ([9a3ea37](https://github.com/langwatch/langwatch/commit/9a3ea371b00a2da4db4199b8296d5930ba2075fd))
* **scenarios:** setup and teardown report what changed ([#10197](https://github.com/langwatch/langwatch/issues/10197)) ([6681c0c](https://github.com/langwatch/langwatch/commit/6681c0c2bee58275701a8537aa60a4af6cc74349))
* **sdk:** add a models helper for LangWatch models in Python and TypeScript ([#10868](https://github.com/langwatch/langwatch/issues/10868)) ([f71fb58](https://github.com/langwatch/langwatch/commit/f71fb583afaa2751f97ffd9cd324f959f812888d))


### Bug Fixes

* **analytics:** read only the period's traces for LangWatchQL counts and lists ([#10956](https://github.com/langwatch/langwatch/issues/10956)) ([5aa68ed](https://github.com/langwatch/langwatch/commit/5aa68ed3de8126562961bf4588ac22baedb2bd49))
* **data-privacy:** redact values that follow an escaped line break ([#10944](https://github.com/langwatch/langwatch/issues/10944)) ([8d6bdff](https://github.com/langwatch/langwatch/commit/8d6bdff45992e4bbdc6c6e4a6dc4cb5039d3d31e))
* **evaluation:** regex preconditions on list fields match as before ([#10921](https://github.com/langwatch/langwatch/issues/10921)) ([530c336](https://github.com/langwatch/langwatch/commit/530c336218c50e0cffe3ac058e4e141b36c3c4af))
* **evaluators:** model-free evaluators need no default model, taken workflow versions and unusable preconditions are refused ([#10891](https://github.com/langwatch/langwatch/issues/10891)) ([fa4f654](https://github.com/langwatch/langwatch/commit/fa4f65432f6389c271a098cce63ca3a7cd6c9e3a))
* **model-provider:** stop offering models their provider shut down ([#10959](https://github.com/langwatch/langwatch/issues/10959)) ([720b0d4](https://github.com/langwatch/langwatch/commit/720b0d435e391091154e883407cf1a4948472be2))
* **online-evaluations:** judge conversations after a query update, and other CLI and MCP review follow-ups ([#11070](https://github.com/langwatch/langwatch/issues/11070)) ([6a681eb](https://github.com/langwatch/langwatch/commit/6a681ebfe7b591bccdaea2b3a78883aaf30438c6))
* **online-evaluations:** read estimates from an older server in the Python client, CLI and MCP tools ([#11082](https://github.com/langwatch/langwatch/issues/11082)) ([0eab4c0](https://github.com/langwatch/langwatch/commit/0eab4c0b8036b6769befdf61fe57de16954e387c))
* **sdk-typescript:** record a PII guardrail whose request failed as not passed ([#10934](https://github.com/langwatch/langwatch/issues/10934)) ([74874dc](https://github.com/langwatch/langwatch/commit/74874dcd76d5e401cc8ddcfec8aeac8fd1ae9e2d))
* **sdk:** keep a dataset's rows when a replace upload is refused ([#11038](https://github.com/langwatch/langwatch/issues/11038)) ([440f83b](https://github.com/langwatch/langwatch/commit/440f83badb21c9dc0ff08c1785dcb2bf07412f1f))
* **security:** fix CVE-2026-154431, GHSA-2RR7-3R8J-J22F and 18 more (hono, nodemailer, websockets, glob) ([#10889](https://github.com/langwatch/langwatch/issues/10889)) ([719fbaa](https://github.com/langwatch/langwatch/commit/719fbaaac5ce96f700ce09d2188a0b4c940c5a05))
* **security:** fix CVE-2026-156956, GHSA-4FQ2-59RH-C7CW, GHSA-RWC4-66FR-575M and 18 more (curl image, bowser, tar, pprofile) ([#10913](https://github.com/langwatch/langwatch/issues/10913)) ([9d10000](https://github.com/langwatch/langwatch/commit/9d1000069642da799a1247c927805ae009d8ca37))
* **security:** fix GHSA-25QV-J4H4-X525, GHSA-8862-65X6-997W, GHSA-MW99-GMF7-9H45 and 2 more (ws, hono) ([#11041](https://github.com/langwatch/langwatch/issues/11041)) ([6056c41](https://github.com/langwatch/langwatch/commit/6056c41dbe875e19170d5cca22b65faba72a7a9e))
* **trace:** hide tool-call arguments and results when tools content is restricted ([#10499](https://github.com/langwatch/langwatch/issues/10499)) ([d01140b](https://github.com/langwatch/langwatch/commit/d01140bc30a0a262e7a4df668e925206421e32f0))


### Miscellaneous

* **langy:** more commands ask first in a shared folder ([af8fee4](https://github.com/langwatch/langwatch/commit/af8fee420ec599d9a90e76f94b81772c10c4c5ca))
* **langy:** more commands ask first in a shared folder ([c91c9bd](https://github.com/langwatch/langwatch/commit/c91c9bd322e7343505eb666b0a7f6ae99ed3cec0))
* **langy:** more commands ask first in a shared folder ([45df03f](https://github.com/langwatch/langwatch/commit/45df03f7bf5aa0957fd7fa0ecff81111da6d2d53))

## [3.3.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v3.2.0...typescript-sdk@v3.3.0) (2026-12-22)


### Features

* **data-privacy:** redact national ID and tax numbers of 40 countries by check digit ([#10748](https://github.com/langwatch/langwatch/issues/10748)) ([5b7ee7b](https://github.com/langwatch/langwatch/commit/5b7ee7ba28f2275a45c1a363f5c036dddae89e31))


### Bug Fixes

* **analytics:** count a conversation-level monitor's latest result per conversation in its charts ([#10778](https://github.com/langwatch/langwatch/issues/10778)) ([0e4ed66](https://github.com/langwatch/langwatch/commit/0e4ed66cb8747a4160b1c3f428006597101944a2))
* **analytics:** make evaluation charts match the results they summarise ([#10771](https://github.com/langwatch/langwatch/issues/10771)) ([ac5123c](https://github.com/langwatch/langwatch/commit/ac5123c892a017cd4c3d188404cd1acc38c7f4e7))
* **evaluation:** evaluate calls survive deploys and slow judges, guardrails run a fixed monitor ([#10787](https://github.com/langwatch/langwatch/issues/10787)) ([f8d5547](https://github.com/langwatch/langwatch/commit/f8d5547660a9df8dc3569972e41e81e3afd1c783))
* **evaluation:** store and show an absent score or verdict as empty ([#10769](https://github.com/langwatch/langwatch/issues/10769)) ([3120e3a](https://github.com/langwatch/langwatch/commit/3120e3ab2abd7badf9c37a38dd5f55f77b90ec17))
* **evaluator:** run workflow evaluators on the workflow version they were saved with ([#10755](https://github.com/langwatch/langwatch/issues/10755)) ([75be8a3](https://github.com/langwatch/langwatch/commit/75be8a31acd6c2206428750ea1d1c9da0e660508))
* **langy:** let long turns run and resume the same turn after a worker restart ([#10659](https://github.com/langwatch/langwatch/issues/10659)) ([20bad35](https://github.com/langwatch/langwatch/commit/20bad35307356bec6cd352b3000953d40125bd85))
* **model-provider:** one rule for stored provider secrets ([#10750](https://github.com/langwatch/langwatch/issues/10750)) ([58acb84](https://github.com/langwatch/langwatch/commit/58acb84321846771af4f916fbea2b8b2c4bd837c))
* **redaction:** keep agent, message, channel, workspace and feed item record ids ([#10505](https://github.com/langwatch/langwatch/issues/10505)) ([601a4cf](https://github.com/langwatch/langwatch/commit/601a4cfdef7884ee0b1f83e8e4986da7d17c1675))
* **sdk-typescript:** attribute each context declaration to the Bash call that ran it ([#10840](https://github.com/langwatch/langwatch/issues/10840)) ([8331160](https://github.com/langwatch/langwatch/commit/8331160b4830aea5f688301012d2844809036925))
* **suite:** warn when a run plan attaches an evaluator its suite already maps differently ([#10777](https://github.com/langwatch/langwatch/issues/10777)) ([7d4d090](https://github.com/langwatch/langwatch/commit/7d4d0906ab7f3f7ecfb377485300cfd72ee8d084))

## [3.2.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v3.1.0...typescript-sdk@v3.2.0) (2026-12-19)


### Features

* **automation:** follow-up actions, Automations page and trace labels for online evaluations ([#10693](https://github.com/langwatch/langwatch/issues/10693)) ([58518d5](https://github.com/langwatch/langwatch/commit/58518d5e65febeb1dc53fb723038d736726ca98e))
* **automation:** triggers as LangWatchQL statements, micro-batch, value alerts and silent migration ([#10681](https://github.com/langwatch/langwatch/issues/10681)) ([8c9bb55](https://github.com/langwatch/langwatch/commit/8c9bb55f23bcb1125048d0f1969a52d0a75b7b59))
* **data-privacy:** reuse the PII model's answer for a piece it already checked ([#10437](https://github.com/langwatch/langwatch/issues/10437)) ([8b11bcf](https://github.com/langwatch/langwatch/commit/8b11bcf6335ead92713e3fc3aebbe4d58602be02))
* **evaluation:** alert on batch results of online evaluations ([#10721](https://github.com/langwatch/langwatch/issues/10721)) ([8c3fa2b](https://github.com/langwatch/langwatch/commit/8c3fa2b14b9d81c4271d2229681c006b9085078a))
* **evaluation:** judge online evaluations at conversation level ([#10714](https://github.com/langwatch/langwatch/issues/10714)) ([a889802](https://github.com/langwatch/langwatch/commit/a8898026cff902a5101dd3aaea7c73a736bbb532))
* **evaluation:** make gen_ai.evaluation.result the one evaluation shape ([#10496](https://github.com/langwatch/langwatch/issues/10496)) ([00c765a](https://github.com/langwatch/langwatch/commit/00c765ac30aba08643573d596578538855c6967c))
* **evaluation:** test an unsaved online evaluation on matched traces ([#10560](https://github.com/langwatch/langwatch/issues/10560)) ([3c78711](https://github.com/langwatch/langwatch/commit/3c78711fe36065af37f1fa3b3270c7223c2004d1))
* **experiment:** put a category on a result's feedback ([#10652](https://github.com/langwatch/langwatch/issues/10652)) ([a8726e5](https://github.com/langwatch/langwatch/commit/a8726e5f065e04cc7165d7f046a50ad864275db8))
* **instant-evals:** route Instant's yes/no calls through the judge routes behind a flag ([#10592](https://github.com/langwatch/langwatch/issues/10592)) ([381b8ca](https://github.com/langwatch/langwatch/commit/381b8ca50162e0871393815c72e6e9294157f856))
* **scenario:** drop fixtures, parameters take plain or JSON values ([#10483](https://github.com/langwatch/langwatch/issues/10483)) ([d27ae3f](https://github.com/langwatch/langwatch/commit/d27ae3fb9e2de97c36fba56c131a47e480c9ee24))
* **sdk-typescript:** capture span input and output automatically, and fix the TypeScript docs ([#10625](https://github.com/langwatch/langwatch/issues/10625)) ([df5961d](https://github.com/langwatch/langwatch/commit/df5961d281732d58569cd9ddb18538d899260157))
* **suite:** run a suite's scenarios one at a time ([#10469](https://github.com/langwatch/langwatch/issues/10469)) ([d8b9ded](https://github.com/langwatch/langwatch/commit/d8b9dedfea7bb27054f900676452e2c36acfe86f))
* walkthrough feedback for navigation, experiments, results, datasets, annotations and Langy entry points ([#10654](https://github.com/langwatch/langwatch/issues/10654)) ([12083da](https://github.com/langwatch/langwatch/commit/12083da2f82c066f92a66fb766a789253d34975e))


### Bug Fixes

* **coding-agent:** charge a subagent's work to the branch it declared ([#10707](https://github.com/langwatch/langwatch/issues/10707)) ([fcbe164](https://github.com/langwatch/langwatch/commit/fcbe16427780663b594a59d01dac04cef49557f0))
* **lwql:** stop query_memory_exceeded at the source: floor the reads, say why, require a window ([#10525](https://github.com/langwatch/langwatch/issues/10525)) ([2c82d6d](https://github.com/langwatch/langwatch/commit/2c82d6d2764391e2a60bf0e01501ea7fa5351431))
* **redaction:** redact a typed password that starts with $ or holds a lone &lt; or &gt; ([#10478](https://github.com/langwatch/langwatch/issues/10478)) ([5bddef5](https://github.com/langwatch/langwatch/commit/5bddef5521cc8518df0d7158d05fb3ecc9a441ef))
* **security:** fix 8 advisories (@opentelemetry/core, sanitize-html, launder) ([#10695](https://github.com/langwatch/langwatch/issues/10695)) ([d339a85](https://github.com/langwatch/langwatch/commit/d339a8566747f09e326b6ddd22f7b02c595db7aa))
* **security:** fix CVE-2026-137194, CVE-2026-137193, CVE-2026-137192 (protobufjs) ([#10433](https://github.com/langwatch/langwatch/issues/10433)) ([aef800c](https://github.com/langwatch/langwatch/commit/aef800caa59c6eb36fc7d4184df7db9e56aea401))
* **tests:** move test models from retired gpt-5-mini/nano to gpt-6-luna ([#10527](https://github.com/langwatch/langwatch/issues/10527)) ([de81fdd](https://github.com/langwatch/langwatch/commit/de81fddc8bebc59af87e156036bad2924ecc9af9))


### Documentation

* **scenarios:** choose-your-path, parallel runs and privacy for the judge ([#10528](https://github.com/langwatch/langwatch/issues/10528)) ([9272409](https://github.com/langwatch/langwatch/commit/927240976d4cb8f654fde22587b0daced512522f))

## [3.1.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v3.0.0...typescript-sdk@v3.1.0) (2026-12-07)


### Features

* **evaluation:** run every PII check on the LangWatch PII model ([#10400](https://github.com/langwatch/langwatch/issues/10400)) ([3115d69](https://github.com/langwatch/langwatch/commit/3115d69c8f5d46b6aeb45e83af5b8447ba785564))

## [3.0.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v2.6.0...typescript-sdk@v3.0.0) (2026-12-07)


### ⚠ BREAKING CHANGES

* **sdk:** langwatch 3.x needs OpenTelemetry JS 3.x. The @opentelemetry/api peer is now >=1.10.0 <1.11.0, sdk-metrics 3.x, and instrumentation and exporter-trace-otlp-grpc 0.301 or later. Span processors take options ({ exporter }) instead of an exporter argument. The sdk-trace-web and context-zone optional peers are gone. Applications on OpenTelemetry JS 2.x, including @vercel/otel and Traceloop setups, stay on langwatch 2.x.

### Features

* **coding-agent:** custom attributes per session turn ([#10363](https://github.com/langwatch/langwatch/issues/10363)) ([4c365ba](https://github.com/langwatch/langwatch/commit/4c365bad0f9e68779836f1a9aa390721db37f2b4))
* **evaluation:** run the PII evaluator and guardrail on the LangWatch PII model (re-land [#10239](https://github.com/langwatch/langwatch/issues/10239)) ([#10326](https://github.com/langwatch/langwatch/issues/10326)) ([d3a8b71](https://github.com/langwatch/langwatch/commit/d3a8b71a8480e48e0f98b6f8251a00252744c324))
* **gateway:** a virtual key can carry its own provider credential ([#10376](https://github.com/langwatch/langwatch/issues/10376)) ([585c05c](https://github.com/langwatch/langwatch/commit/585c05c37b4908a17d5f47abd416bdae3b40f39a))
* **lwql:** a slow query answers with a SLOW_QUERY note on every surface ([#10365](https://github.com/langwatch/langwatch/issues/10365)) ([2d8f224](https://github.com/langwatch/langwatch/commit/2d8f224392af50195c544d066e25f7077a96d742))
* **models:** list LangWatch models with prices and let a LangWatch key call System One and PII on the gateway ([#10250](https://github.com/langwatch/langwatch/issues/10250)) ([6091f7c](https://github.com/langwatch/langwatch/commit/6091f7c13941fce537d8124ed4bbf6f0dfa00e3d))
* **sdk:** langwatch 3.0 runs on OpenTelemetry JS 3.x only ([#9687](https://github.com/langwatch/langwatch/issues/9687)) ([2f6f6b8](https://github.com/langwatch/langwatch/commit/2f6f6b839876c5ff6fd10d0962077c284b126e5b))
* **sdk:** run the TypeScript SDK on OpenTelemetry JS 3.x ([#9686](https://github.com/langwatch/langwatch/issues/9686)) ([424a85b](https://github.com/langwatch/langwatch/commit/424a85b3b86ccf1cb6e559b2d97e79c9f175af9d))


### Bug Fixes

* **coding-agent:** long sessions show in the Sessions list with their full cost, All time means all time, rush names reach the list ([#10364](https://github.com/langwatch/langwatch/issues/10364)) ([b803ea5](https://github.com/langwatch/langwatch/commit/b803ea596d6e30ec6997375fdff18cc76546250d))
* **staff-access:** a running copy stops when access goes off or its operator loses the grant ([#10222](https://github.com/langwatch/langwatch/issues/10222)) ([c815df8](https://github.com/langwatch/langwatch/commit/c815df86209ae5da20b30914a6bd1b0757e9e827))

## [2.6.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v2.5.0...typescript-sdk@v2.6.0) (2026-12-06)


### Features

* **auth:** operators ban sign-up email domains at runtime, by hand or through an approved agent ([#10253](https://github.com/langwatch/langwatch/issues/10253)) ([1b9acb1](https://github.com/langwatch/langwatch/commit/1b9acb1f6aa093559760ebc791633269a6548e16))
* **cli:** one login reaches every organization ([#10245](https://github.com/langwatch/langwatch/issues/10245)) ([1a2c7b7](https://github.com/langwatch/langwatch/commit/1a2c7b7e67ccf9945a8958827ff8916f7a05fe00))
* **evaluation:** run the PII evaluator and guardrail on the LangWatch PII model ([#10239](https://github.com/langwatch/langwatch/issues/10239)) ([373e7fa](https://github.com/langwatch/langwatch/commit/373e7faade12eb903feb6cc072804906c36b1b4a))
* **model-provider:** organization-level provider writes over REST and the CLI ([#10311](https://github.com/langwatch/langwatch/issues/10311)) ([10b0bce](https://github.com/langwatch/langwatch/commit/10b0bce8ba2f85b0466b106bd86a2c4af4a6dd54))
* **model-provider:** say when each provider was last saved ([#10334](https://github.com/langwatch/langwatch/issues/10334)) ([d879cce](https://github.com/langwatch/langwatch/commit/d879ccec15a6bb8030fd2ef8a5835aa865269e2a))
* **organization:** one account per inbox, with an Ops exemption list ([#10317](https://github.com/langwatch/langwatch/issues/10317)) ([e9e205a](https://github.com/langwatch/langwatch/commit/e9e205a6417f3b1eebd8c86dd4771e7ae0964a04))
* **scenario:** fixture parameters, connector released, test data docs ([#10248](https://github.com/langwatch/langwatch/issues/10248)) ([b62799d](https://github.com/langwatch/langwatch/commit/b62799de093107315b40d1e090d928c1895dbcad))
* **staff-access:** an approved agent sets one feature flag rule ([#10322](https://github.com/langwatch/langwatch/issues/10322)) ([1b9af8a](https://github.com/langwatch/langwatch/commit/1b9af8aaf6fd3e71d7bc1221a95c525ee7ccec0a))
* **staff-access:** time-boxed operator lease for account and sign-up actions ([#10279](https://github.com/langwatch/langwatch/issues/10279)) ([608b3f3](https://github.com/langwatch/langwatch/commit/608b3f35c0cd5287b1f0d8bad4e4d3fdd5d5c47f))
* **trace:** archive traces and delete them forever (GDPR) ([#10271](https://github.com/langwatch/langwatch/issues/10271)) ([7bd5178](https://github.com/langwatch/langwatch/commit/7bd5178738841720edb2a8b07fa1051f26b912ea))


### Bug Fixes

* **agent-plugin,cli:** keep claude helper runs whose model call failed off the Sessions list ([#10260](https://github.com/langwatch/langwatch/issues/10260)) ([76a6fa0](https://github.com/langwatch/langwatch/commit/76a6fa0577ab0462737c1789588301488c55b63d))
* **analytics:** widgets bucket and label time on the reader's clock ([#9963](https://github.com/langwatch/langwatch/issues/9963)) ([44a1dff](https://github.com/langwatch/langwatch/commit/44a1dff4f1d0bd0eed5cb98e0a7dc8339cee41f6))
* **auth:** review follow-ups for operator-banned email domains ([#10269](https://github.com/langwatch/langwatch/issues/10269)) ([35ec8f5](https://github.com/langwatch/langwatch/commit/35ec8f555a1874f5e27d1729c2fe93e73d44f35e))
* **insight:** run daily insights on from langwatch boards ([#8815](https://github.com/langwatch/langwatch/issues/8815)) ([63f1b5b](https://github.com/langwatch/langwatch/commit/63f1b5b82bc1bf40dc191c85036e544b5e452c8f))
* **langy:** a 403 with no error body reads as missing access, never a sign-in ([#10315](https://github.com/langwatch/langwatch/issues/10315)) ([95cf6e3](https://github.com/langwatch/langwatch/commit/95cf6e3df916681fabd2e53d5fe0ddb9c7918a30))
* **security:** fix CVE-2026-118764 (minimatch) ([#9223](https://github.com/langwatch/langwatch/issues/9223)) ([ed9a25d](https://github.com/langwatch/langwatch/commit/ed9a25d5ebd413321d79e10644e702b833be3c54))
* **security:** fix GHSA-g987-ghpm-49w8, GHSA-wwgw-vggh-5g74 (axios) ([#9898](https://github.com/langwatch/langwatch/issues/9898)) ([79cdc63](https://github.com/langwatch/langwatch/commit/79cdc63303d41699d6c8c0c841bfa24795a8381c))
* **security:** fix GHSA-mrhx-c7xc-m3w5 (zod, @langwatch/scenario 1.8.2) ([#10211](https://github.com/langwatch/langwatch/issues/10211)) ([3685d8b](https://github.com/langwatch/langwatch/commit/3685d8bde8ef935a997b37c6ff2c58019cf04ad8))

## [2.5.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v2.4.0...typescript-sdk@v2.5.0) (2026-12-02)


### Features

* **account-suspension:** suspend an abusive account in one step, and undo it ([#10135](https://github.com/langwatch/langwatch/issues/10135)) ([324f78f](https://github.com/langwatch/langwatch/commit/324f78f6775fbfbb491b45445afc41f59babfdfe))


### Bug Fixes

* **coding-agent:** name Claude Code sessions by the person or rush and keep tool runs off the Sessions list ([#10217](https://github.com/langwatch/langwatch/issues/10217)) ([6b6626f](https://github.com/langwatch/langwatch/commit/6b6626f189c211f3b9bf0b1af8735c59cf3f709c))
* **security:** fix 7 advisories (cross-spawn, mysql2) ([#10151](https://github.com/langwatch/langwatch/issues/10151)) ([66eaf6e](https://github.com/langwatch/langwatch/commit/66eaf6ea08e29c458ed43e7b3e1adc5c92df3451))

## [2.4.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v2.3.0...typescript-sdk@v2.4.0) (2026-12-01)


### Features

* **agent:** every agent type can declare run parameters, and runs use them ([#10150](https://github.com/langwatch/langwatch/issues/10150)) ([ce24a1a](https://github.com/langwatch/langwatch/commit/ce24a1aa4317bd17e21472d63cfb7ee7418dc0cd))
* **experiments:** opt-in CI gate on evaluator failures; TS run() sends every input ([#9501](https://github.com/langwatch/langwatch/issues/9501)) ([eff2dac](https://github.com/langwatch/langwatch/commit/eff2dac43c18163cd5fac4f3cf850a55d9587d8c))
* **nurturing:** send langy_start, backfill the onboarding path, and retry a key's first request ([#9893](https://github.com/langwatch/langwatch/issues/9893)) ([fbb0277](https://github.com/langwatch/langwatch/commit/fbb0277e6592191cda34928f4f2bc42b26706714))
* **scenario:** add the Scenario Agent Connector agent type, runner only, behind a flag (ADR-194 phase 1) ([#9274](https://github.com/langwatch/langwatch/issues/9274)) ([bcb2d33](https://github.com/langwatch/langwatch/commit/bcb2d332e08518d843f674f613453b654b91c470))
* **scenario:** return setup and teardown hook results on the run REST response ([#10148](https://github.com/langwatch/langwatch/issues/10148)) ([11617a4](https://github.com/langwatch/langwatch/commit/11617a43c0101e8c76e438407cfe097872c7b578))
* **staff-access:** copy an organization's projects into another organization ([#9538](https://github.com/langwatch/langwatch/issues/9538)) ([7abf0c5](https://github.com/langwatch/langwatch/commit/7abf0c5335e079eec12250f52aca603df516fb25))
* **staff-access:** ops functions for the prod investigations that needed AWS keys ([#10042](https://github.com/langwatch/langwatch/issues/10042)) ([18477ad](https://github.com/langwatch/langwatch/commit/18477ad093f152190b06f983267a7d659437ee4f))
* **staff-access:** passkey-approved one-hour agent access for operators ([#9267](https://github.com/langwatch/langwatch/issues/9267)) ([26bb2bf](https://github.com/langwatch/langwatch/commit/26bb2bffbd7b03f91b7e4205d058aba307317a02))
* **trace:** store trace media by default and accept 64 MiB trace exports ([#9767](https://github.com/langwatch/langwatch/issues/9767)) ([aed8b00](https://github.com/langwatch/langwatch/commit/aed8b008f0270cd55794e5393124b2dfa25d0935))


### Bug Fixes

* **gateway:** settle the A2A proxy review follow-ups ([#9824](https://github.com/langwatch/langwatch/issues/9824)) ([5714ee1](https://github.com/langwatch/langwatch/commit/5714ee1d46c4768290d8bb1f233542f22579dfdd))
* **lwql,docs:** bare view names, keyset cursor aliases, SSO tier wording ([#8842](https://github.com/langwatch/langwatch/issues/8842)) ([f053227](https://github.com/langwatch/langwatch/commit/f05322776206d953afaf33a3ab05aa3275e5d974))
* **security:** fix 3 advisories (hono) ([#10043](https://github.com/langwatch/langwatch/issues/10043)) ([d2e82a6](https://github.com/langwatch/langwatch/commit/d2e82a63ec052172144faa5a24db7950b4b70918))
* **security:** raise zod to 4.6.6 in the SDK examples and move AG-UI to 1.0 ([#9897](https://github.com/langwatch/langwatch/issues/9897)) ([0a9c1a3](https://github.com/langwatch/langwatch/commit/0a9c1a3f22711ba5a72bc4289bfbe0e1ed6b59ea))
* **security:** vitest 5.0.5, go-chi, scenario-go grpc, fastmcp-slim and the remaining uv floors ([#8995](https://github.com/langwatch/langwatch/issues/8995)) ([1349269](https://github.com/langwatch/langwatch/commit/1349269a6001241beaf31ed23855808f15a13d7b))
* **skills:** the CLI skills bundle keeps the login steps Langy's render leaves out ([#9829](https://github.com/langwatch/langwatch/issues/9829)) ([cad58b0](https://github.com/langwatch/langwatch/commit/cad58b0dbe761ba531e33d3900efee0ff1b18b51))
* **skills:** trace search defaults to 7 days, find-traces falls back outside Langy, tracing checks use the installing interpreter and the run's start time ([#9835](https://github.com/langwatch/langwatch/issues/9835)) ([c6f7733](https://github.com/langwatch/langwatch/commit/c6f77331bcc987e36e4ad10f595ada7518cb8118))


### Miscellaneous

* **main:** release langwatch 3.31.0 ([#10004](https://github.com/langwatch/langwatch/issues/10004)) ([1edc0e5](https://github.com/langwatch/langwatch/commit/1edc0e59ff48ffe7704527abe0d741d21a45604c))

## [2.3.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v2.2.0...typescript-sdk@v2.3.0) (2026-11-23)


### Features

* **braids:** show one project's matching spans in another project's traces ([#8946](https://github.com/langwatch/langwatch/issues/8946)) ([707db81](https://github.com/langwatch/langwatch/commit/707db81837e4d3a8205177469ffa231c19aceaa7))
* **dataset:** create a dataset with its rows in one call and upsert rows by a key column ([#9502](https://github.com/langwatch/langwatch/issues/9502)) ([0c843e2](https://github.com/langwatch/langwatch/commit/0c843e262e0768eb393611a3d4ba52d499925dd6))
* **experiments:** show the agent version a label resolved to and the concurrency each run used ([#9449](https://github.com/langwatch/langwatch/issues/9449)) ([cbabd19](https://github.com/langwatch/langwatch/commit/cbabd1909c3a20e3cd8ad25c8817294d3d990f9f))
* **langy:** measured changes, CI as the lab, traces always found, and a judge that reads long traces ([#9536](https://github.com/langwatch/langwatch/issues/9536)) ([a697ebd](https://github.com/langwatch/langwatch/commit/a697ebdf2403dc0aad86e3240fa7e00620d2395d))
* **navigation:** offer new organization in the organization menu ([#9569](https://github.com/langwatch/langwatch/issues/9569)) ([f15d4cf](https://github.com/langwatch/langwatch/commit/f15d4cf29b1397cc291b9669b298a8dbd6e013b0))
* **navigation:** rename Me to Coding agents, with /me redirects ([#9698](https://github.com/langwatch/langwatch/issues/9698)) ([871c08d](https://github.com/langwatch/langwatch/commit/871c08d13825099e4f7fad4b0af8d69d650a8035))
* **organization:** seat requests over the limit, IdP refusal screens and a Billing role ([#9391](https://github.com/langwatch/langwatch/issues/9391)) ([0805d4e](https://github.com/langwatch/langwatch/commit/0805d4ee7d7ca66f10740a417176c7261c9c3e38))
* **scenario:** red team scenario kind, suite templates and the OWASP LLM Top 10 2025 pack (phase 1) ([#9640](https://github.com/langwatch/langwatch/issues/9640)) ([52abff0](https://github.com/langwatch/langwatch/commit/52abff019b506f987e3acd481a8585fff7909c4e))
* settings and docs polish, typed API playground, scoped docs playground sessions ([#9568](https://github.com/langwatch/langwatch/issues/9568)) ([a9f6428](https://github.com/langwatch/langwatch/commit/a9f6428693244ac519c67dd6b8ab86272e794b30))


### Bug Fixes

* **agents,experiment:** agent edits refresh without reload, plus experiment workbench fixes ([#9290](https://github.com/langwatch/langwatch/issues/9290)) ([c4e344c](https://github.com/langwatch/langwatch/commit/c4e344ce7ffb073ee7e0933322340d60288e2025))
* **billing:** let every organization member start a paid subscription ([#9370](https://github.com/langwatch/langwatch/issues/9370)) ([56f6a10](https://github.com/langwatch/langwatch/commit/56f6a106451981e4d36dbbe831a33d37af034c1a))
* bound includeSpans trace search pages, and a round of error hygiene ([#8979](https://github.com/langwatch/langwatch/issues/8979)) ([ce120ab](https://github.com/langwatch/langwatch/commit/ce120ab2cedf7aa1db42655422145ffad1b303c3))
* **cli:** device login codes live 15 minutes and a rerun waits on the same code ([#9786](https://github.com/langwatch/langwatch/issues/9786)) ([4dfb94d](https://github.com/langwatch/langwatch/commit/4dfb94d0e291edeab511fc35b1794233dce682fa))
* **cli:** ingestion-templates commands ([#9589](https://github.com/langwatch/langwatch/issues/9589)) ([350dc47](https://github.com/langwatch/langwatch/commit/350dc475fc0f9d579bbee6e658f014dac5b2b1ad))
* **cli:** never ask for a credential the CLI cannot keep, and keep keys private ([#9593](https://github.com/langwatch/langwatch/issues/9593)) ([6d7da38](https://github.com/langwatch/langwatch/commit/6d7da38b8fd8dc101cb62ad735361b6c1dde9623))
* **cli:** say what a non-array value is when --jq iterates or indexes it ([#9410](https://github.com/langwatch/langwatch/issues/9410)) ([67ac2d9](https://github.com/langwatch/langwatch/commit/67ac2d9069a8190f2e30c37069ad94aa5a0899c0))
* **coding-agent:** Grok follow-ups apart from user denials, plus review clean-ups ([#9328](https://github.com/langwatch/langwatch/issues/9328)) ([8c9c33e](https://github.com/langwatch/langwatch/commit/8c9c33e928c0a5e1885985bea05f93ad7b8aa0e3))
* **coding-agents:** pi and Grok sessions carry their prompt, model, columns and banner ([#9350](https://github.com/langwatch/langwatch/issues/9350)) ([c548e5a](https://github.com/langwatch/langwatch/commit/c548e5ae992b71c7b75f1b46961651765e317d97))
* **dashboards:** widgets and graphs created without a size land readable; /api/graphs takes the grid's bounds ([#9737](https://github.com/langwatch/langwatch/issues/9737)) ([88d08a7](https://github.com/langwatch/langwatch/commit/88d08a739420c0d1c47f279d1087746f7fb3dddb))
* **evaluator:** create custom code and workflow evaluators through the public API ([#9504](https://github.com/langwatch/langwatch/issues/9504)) ([2e36264](https://github.com/langwatch/langwatch/commit/2e36264f098b5cfdaf15f732c85ccf00b444233a))
* **gateway:** a virtual key config update keeps the sections it leaves out ([#9779](https://github.com/langwatch/langwatch/issues/9779)) ([5ece2f7](https://github.com/langwatch/langwatch/commit/5ece2f746b19056f36ed4572bd9a86d887751bdb))
* **langy:** clearer empty trace searches, retryable causeless agent errors and literal local_grep fallback ([#9780](https://github.com/langwatch/langwatch/issues/9780)) ([69386bb](https://github.com/langwatch/langwatch/commit/69386bbe934d19a134f5c9c64a3978e2e78c8110))
* **langy:** tell a terminal signed in as someone else that the request is not theirs ([#9424](https://github.com/langwatch/langwatch/issues/9424)) ([9df8637](https://github.com/langwatch/langwatch/commit/9df8637d95e774115cbe5badd725285daef7e45f))
* **mcp:** platform_update_prompt keeps the prompt's parameters ([#9776](https://github.com/langwatch/langwatch/issues/9776)) ([99e82c5](https://github.com/langwatch/langwatch/commit/99e82c56dbbb20829141150b94cdd4361977512c))
* **sdk:** unit tests never write the developer's real Claude settings ([#9555](https://github.com/langwatch/langwatch/issues/9555)) ([0e10e58](https://github.com/langwatch/langwatch/commit/0e10e58b436156ee78b6e80392793f0352c113d1))
* **security:** raise JS floors for high alerts (undici, toml, effect, msal-node and more) ([#9784](https://github.com/langwatch/langwatch/issues/9784)) ([914b46c](https://github.com/langwatch/langwatch/commit/914b46c21fd712caa32d0aaba24e5b11595ed59c))


### Documentation

* **coding-agents:** add pi and Grok CLI setup pages ([#9305](https://github.com/langwatch/langwatch/issues/9305)) ([b0ae643](https://github.com/langwatch/langwatch/commit/b0ae643cc744ef7a955da6242e4b56c55e3d5f01))


### Code Refactoring

* **coding-agents:** one trace window merge and one shellQuote ([#9583](https://github.com/langwatch/langwatch/issues/9583)) ([a679c57](https://github.com/langwatch/langwatch/commit/a679c575ffc249f367f2d51cb3b7e62296a0d3d5))

## [2.2.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v2.1.0...typescript-sdk@v2.2.0) (2026-11-03)


### Features

* agent and evaluator versioning with deploy labels, plus experiment and dependency fixes ([#9124](https://github.com/langwatch/langwatch/issues/9124)) ([ec774cb](https://github.com/langwatch/langwatch/commit/ec774cb12756a472d7260f6ed5e2292e324906cd))
* **coding-agent:** capture Grok CLI sessions through its native OpenTelemetry ([#9224](https://github.com/langwatch/langwatch/issues/9224)) ([34c0f70](https://github.com/langwatch/langwatch/commit/34c0f700c4ff679717de20ad9bd15647631b8cec))
* **coding-agent:** track pi as a natively instrumented coding agent ([#9203](https://github.com/langwatch/langwatch/issues/9203)) ([52eaa9e](https://github.com/langwatch/langwatch/commit/52eaa9e8f38533d84dfdde9896ac0edcd5cffb7a))
* **dataset:** dataset version history with autosave, compare, restore, retention and run pinning ([#9121](https://github.com/langwatch/langwatch/issues/9121)) ([f50c6f0](https://github.com/langwatch/langwatch/commit/f50c6f0c999e9e1cadf7173db0e87b9d3f1108de))


### Bug Fixes

* **model-provider:** drop the Doubleword models shut down on 30 Oct ([#9214](https://github.com/langwatch/langwatch/issues/9214)) ([abfdbbf](https://github.com/langwatch/langwatch/commit/abfdbbfac18f4294d31c06c3460df60741c1c79a))

## [2.1.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v2.0.0...typescript-sdk@v2.1.0) (2026-10-30)


### Features

* **dashboards:** per-widget "Langy traces" setting in the query editor ([#9137](https://github.com/langwatch/langwatch/issues/9137)) ([5e82c1e](https://github.com/langwatch/langwatch/commit/5e82c1ebc1d2dbfda817cf175f3aba62e485a0d8))
* **dashboards:** widget queries take sources and projects as params ([#9171](https://github.com/langwatch/langwatch/issues/9171)) ([af5a9c3](https://github.com/langwatch/langwatch/commit/af5a9c342951371a1cf547188cff78f9cd50bcc1))
* **experiment:** accept a per-run concurrency on the experiment run API ([#9023](https://github.com/langwatch/langwatch/issues/9023)) ([640d0f6](https://github.com/langwatch/langwatch/commit/640d0f6e21afd19e46eaed9312d4c04c121b9a4b))


### Bug Fixes

* **langy:** pick an existing test suite before creating a scenario ([#9158](https://github.com/langwatch/langwatch/issues/9158)) ([42a13b7](https://github.com/langwatch/langwatch/commit/42a13b7f97128db7cf1570ba86b7f238fdc9d33a))

## [2.0.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.20.0...typescript-sdk@v2.0.0) (2026-10-28)


### ⚠ BREAKING CHANGES

* **sdk:** client.dashboards and langwatch.dashboards now address the new Dashboards API, not the old Reports; use client.analyticsReports / langwatch.analytics_reports for those. MCP Reports tools are renamed platform_*_analytics_report(s).

### Features

* **auth:** record each request's credential type and make legacy project keys ingestion-only ([#8962](https://github.com/langwatch/langwatch/issues/8962)) ([ec41367](https://github.com/langwatch/langwatch/commit/ec41367384ebda1e5cbe3d0ed16b1797b9769575))
* **coding-agent:** copilot CLI and VS Code sessions become rows ([#8884](https://github.com/langwatch/langwatch/issues/8884)) ([e5c5e8c](https://github.com/langwatch/langwatch/commit/e5c5e8c3eb372ac02eed8ad7e5bd1810fc3c3be1))
* **dashboard:** add REST create and delete for Dashboards boards ([#8896](https://github.com/langwatch/langwatch/issues/8896)) ([fbc1469](https://github.com/langwatch/langwatch/commit/fbc1469027d6ef59c920243f63e2ebaf2264bcf8))
* **dashboards:** a per-dashboard Langy traces setting ([#9099](https://github.com/langwatch/langwatch/issues/9099)) ([821b467](https://github.com/langwatch/langwatch/commit/821b467e8a628e599951b42d3c871f0db454efd8))
* **model-providers:** add Doubleword provider (strict layout) ([#8557](https://github.com/langwatch/langwatch/issues/8557)) ([4304116](https://github.com/langwatch/langwatch/commit/4304116811863d149b2eae9a114516df00778834))
* **sdk:** one product per dashboards path; dashboards means the new product everywhere ([#9089](https://github.com/langwatch/langwatch/issues/9089)) ([552534d](https://github.com/langwatch/langwatch/commit/552534d24487441ac5395d91c1af69ed072a0c00))


### Bug Fixes

* **cli:** pin cloudflared 2026.10.5, verify it everywhere, drop the npm wrapper ([#9086](https://github.com/langwatch/langwatch/issues/9086)) ([0b1bad9](https://github.com/langwatch/langwatch/commit/0b1bad9b1887ec5a7e26955d917a4ddcaede0145))
* **dashboards:** refresh moves fixed ranges, hidden stars keep their place, agents read boards by id ([#9048](https://github.com/langwatch/langwatch/issues/9048)) ([a5ea0ed](https://github.com/langwatch/langwatch/commit/a5ea0eda1d886635096da02bb76b2b99f9bed6f6))
* **deps:** raise qs to 6.17.0 for CVE-2026-110910 ([#9100](https://github.com/langwatch/langwatch/issues/9100)) ([56fa502](https://github.com/langwatch/langwatch/commit/56fa502f86cf83867c4c2e3386fe5484284b4fdc))
* **langevals:** judges reach a verdict on gpt-6 reasoning models ([#9102](https://github.com/langwatch/langwatch/issues/9102)) ([d7b6238](https://github.com/langwatch/langwatch/commit/d7b623874e55e0b6af4d81ce9671114d54dfb2cc))
* **mcp:** repair main after the board-reading merge ([#9087](https://github.com/langwatch/langwatch/issues/9087)) ([96a4bf6](https://github.com/langwatch/langwatch/commit/96a4bf61c903ffb0f75b64e93cef7fd43d0897cd))
* **security:** close the nine alerts raised on 2026-10-22 ([#8982](https://github.com/langwatch/langwatch/issues/8982)) ([7eca2c2](https://github.com/langwatch/langwatch/commit/7eca2c24ccba4b38a1636048ea18801a2fd1d2b1))
* **security:** raise JS security floors for the root workspace and SDK examples ([#6569](https://github.com/langwatch/langwatch/issues/6569)) ([2adf11f](https://github.com/langwatch/langwatch/commit/2adf11f42e98b42f8508a87e29be33c3264e07f3))


### Miscellaneous

* **deps:** bump ip-address from 10.7.2 to 10.7.4 in /sdks/typescript/examples/mastra in the npm_and_yarn group across 1 directory ([#8973](https://github.com/langwatch/langwatch/issues/8973)) ([864fe2b](https://github.com/langwatch/langwatch/commit/864fe2bb0bb6464bccac776b8eb42898690a9fcd))

## [1.20.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.19.0...typescript-sdk@v1.20.0) (2026-10-21)


### Features

* **dashboard:** move dashboards v2 onto its own tables ([#8707](https://github.com/langwatch/langwatch/issues/8707)) ([7f1f527](https://github.com/langwatch/langwatch/commit/7f1f527f85363fe97cdc93d300b7c469de4463eb))
* **dashboards,insight:** dashboards and insights v1 ([#8545](https://github.com/langwatch/langwatch/issues/8545)) ([7b5e13d](https://github.com/langwatch/langwatch/commit/7b5e13dd84492d526f1442e3360005ff1ed08613))
* **langy:** delete needs a confirmation click ([#7563](https://github.com/langwatch/langwatch/issues/7563)) ([a6ca678](https://github.com/langwatch/langwatch/commit/a6ca678d5dbde52f970df044cd27ae6f9627c450))
* **members:** developer seat, a member who owns a personal project and nothing shared ([#8373](https://github.com/langwatch/langwatch/issues/8373)) ([30ff7ea](https://github.com/langwatch/langwatch/commit/30ff7ea74a4caba95afb76d59ca9a6906b6f613e))
* **scenarios:** setup and teardown hooks for connected agents ([#8765](https://github.com/langwatch/langwatch/issues/8765)) ([b0949cd](https://github.com/langwatch/langwatch/commit/b0949cdd929d35f030ddeb2fc1c16b1f33328c0f))
* **sdks:** send traces as gzipped OTLP/protobuf by default in every SDK ([#8592](https://github.com/langwatch/langwatch/issues/8592)) ([206c830](https://github.com/langwatch/langwatch/commit/206c830dc5653660348004fb10a267cc9d13e7b2))


### Bug Fixes

* 3.19.0 self-host dogfood findings (model id on Studio spans, mirror markers, Langy turns in CLI analytics) ([#8370](https://github.com/langwatch/langwatch/issues/8370)) ([5d70883](https://github.com/langwatch/langwatch/commit/5d708830634f2b63b0743970ddefa2a71b45e577))
* **annotations:** serialize annotation commands per trace and 404 on unknown delete ([#8400](https://github.com/langwatch/langwatch/issues/8400)) ([7606bf6](https://github.com/langwatch/langwatch/commit/7606bf6a6641e03912b2e16bbafbe0021f681bb8))
* dashboards and insights v1 follow-ups ([#8648](https://github.com/langwatch/langwatch/issues/8648)) ([127182a](https://github.com/langwatch/langwatch/commit/127182af50d2716f03ecf9f4092c90cebf89cf56))
* follow-ups that missed the [#7536](https://github.com/langwatch/langwatch/issues/7536) merge (eventing leases, group-queue dead workers, upgrade pacing, upgradelab) ([#8580](https://github.com/langwatch/langwatch/issues/8580)) ([7aca052](https://github.com/langwatch/langwatch/commit/7aca0524747e37193b219add62a00b45b1e55ae7))
* **image:** install the scenario child's build dependencies before building it ([#8702](https://github.com/langwatch/langwatch/issues/8702)) ([5520bdf](https://github.com/langwatch/langwatch/commit/5520bdffb039d3adce901a019e4ca91bd2476de7))
* main's CI back to green, with the last strict-layout follow-ups ([#8598](https://github.com/langwatch/langwatch/issues/8598)) ([6791316](https://github.com/langwatch/langwatch/commit/6791316ad775a628d620d6315422b73ebeb4e15b))
* **security:** pin Node to 24.22.1 for the October 2026 security releases ([#8933](https://github.com/langwatch/langwatch/issues/8933)) ([84b8925](https://github.com/langwatch/langwatch/commit/84b892544207ee63f7ed04e890820fb08f04a6d8))
* **triggers:** refuse a different customGraphId on PATCH instead of ignoring it ([#8433](https://github.com/langwatch/langwatch/issues/8433)) ([0ad8ad2](https://github.com/langwatch/langwatch/commit/0ad8ad2e1ae6981c130c4c2877bbd5e2722e8dd6))
* **ui:** restore the pre-refactor look across the shell, trace explorer, agent testing and settings ([#8588](https://github.com/langwatch/langwatch/issues/8588)) ([ed79ac9](https://github.com/langwatch/langwatch/commit/ed79ac93ecf2949eea6693e6539494cbc5682b17))

## [1.19.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.18.0...typescript-sdk@v1.19.0) (2026-09-30)


### Features

* **automations:** one automation flow: wizard composer, Slack connections, always-on webhooks and API parity ([c8da609](https://github.com/langwatch/langwatch/commit/c8da609f5b2c73963fe8089de3534d948ec20004))


### Bug Fixes

* 3.18.1 self-host dogfood findings (sign-up origin gate, default model, Langy card and worker reuse, checkup SMTP copy) ([#8360](https://github.com/langwatch/langwatch/issues/8360)) ([3ca36ef](https://github.com/langwatch/langwatch/commit/3ca36ef7372f929c98e88818ec252897918727c2))
* **langy:** write the project credentials without asking, and retry a transient model failure ([#8325](https://github.com/langwatch/langwatch/issues/8325)) ([9eb281d](https://github.com/langwatch/langwatch/commit/9eb281d953227f8cfaebff4c44df441890ff15aa))

## [1.18.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.17.0...typescript-sdk@v1.18.0) (2026-09-22)


### Features

* webinar learnings, connected agent scope, scenario names, search hints, deep links, judge and Langy fixes ([#8236](https://github.com/langwatch/langwatch/issues/8236)) ([2054720](https://github.com/langwatch/langwatch/commit/2054720f391a2fcec60b86870a98d87345ccf6ee))


### Bug Fixes

* **cli:** say when a local instance takes over the machine's global wiring ([#8165](https://github.com/langwatch/langwatch/issues/8165)) ([afb3c61](https://github.com/langwatch/langwatch/commit/afb3c61b33d2c6e6f6cf04a1c1cdb77e6c6158a1))

## [1.17.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.16.0...typescript-sdk@v1.17.0) (2026-09-22)

### Features

- **self-hosting:** connected self-hosted, hosted services metered against the license ([#8232](https://github.com/langwatch/langwatch/issues/8232)) ([8cfb4c3](https://github.com/langwatch/langwatch/commit/8cfb4c379c2f7b95486d9b0e02017f81f1ad14d9))

### Bug Fixes

- **cli:** --project everywhere, and six refusals that did not say what they meant ([#8259](https://github.com/langwatch/langwatch/issues/8259)) ([c8e06ed](https://github.com/langwatch/langwatch/commit/c8e06ede8c7fbdf886f615e81ba66b181745d2aa))

## [1.16.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.15.0...typescript-sdk@v1.16.0) (2026-09-22)

### Features

- **instant-evals:** meter judgements on the gateway spend spine, a Stripe meter and a 1 USD free budget ([#8220](https://github.com/langwatch/langwatch/issues/8220)) ([e5a2252](https://github.com/langwatch/langwatch/commit/e5a22526eca51e242d9018e3ac24928fe9250131))
- **instant-evals:** the CLI that waits for the answer, the target shorthand and estimate before spend ([#8216](https://github.com/langwatch/langwatch/issues/8216)) ([c01b277](https://github.com/langwatch/langwatch/commit/c01b277a7631308a2d45dfa5ac97dd3a46ef58ff))
- **instant-evals:** the Instant Eval run, a judgment job over an LWQL statement with progress and persisted judgments ([#8208](https://github.com/langwatch/langwatch/issues/8208)) ([e337419](https://github.com/langwatch/langwatch/commit/e33741926479c94f6d0b6d2b80d76e886dc1e109))
- **lwql:** app-side extraction functions as identity UDFs with a hydration stage ([#8196](https://github.com/langwatch/langwatch/issues/8196)) ([ad1bc9e](https://github.com/langwatch/langwatch/commit/ad1bc9eddf8f1c30e79b213cbd7fdbcb4563f990))
- **lwql:** eval functions judged by the classifier interface (Instant Evals) ([#8201](https://github.com/langwatch/langwatch/issues/8201)) ([1eb6dfe](https://github.com/langwatch/langwatch/commit/1eb6dfe76206df168df94c443319760dc4bc4591))
- **onboarding:** a Langy-guided onboarding after sign-up, behind a flag for the A/B test ([#7920](https://github.com/langwatch/langwatch/issues/7920)) ([5f5b591](https://github.com/langwatch/langwatch/commit/5f5b591c2dd55beb5991064b7ce55dc6509b0255))
- **query:** one reference door for LWQL and trace filters, filter and facets on the traces API, langwatch query CLI, MCP run_query ([#8198](https://github.com/langwatch/langwatch/issues/8198)) ([0b5f4d0](https://github.com/langwatch/langwatch/commit/0b5f4d0add6cdc6c6483264f1ff4847f44410eb5))
- **query:** self-describing LangWatchQL door + whoami --json ([#8085](https://github.com/langwatch/langwatch/issues/8085)) ([#8113](https://github.com/langwatch/langwatch/issues/8113)) ([5b17bde](https://github.com/langwatch/langwatch/commit/5b17bde8e2497714d489504d13d8306393be429c))
- **traces-v2:** enter to search, a routed search bar, instant evals in the filter bar, Langy in sync with the explorer ([#8234](https://github.com/langwatch/langwatch/issues/8234)) ([a4db9f8](https://github.com/langwatch/langwatch/commit/a4db9f83d4483804a113640cda81072d0fbc11e1))

### Bug Fixes

- **instant-evals:** end-to-end dogfood on main, five fixes in how numbers and words reach the caller ([#8233](https://github.com/langwatch/langwatch/issues/8233)) ([c5c0030](https://github.com/langwatch/langwatch/commit/c5c00301250d6c8354b126732c56e80e3dda9514))
- **instant-evals:** review sweep over the ten Instant Evals PRs ([#8230](https://github.com/langwatch/langwatch/issues/8230)) ([1126498](https://github.com/langwatch/langwatch/commit/11264989ee5efa081e282bc0fd12f0917d3f2c92))
- **onboarding:** pick order badges, tour logo, offer gating, and CLI share-control login ([#8223](https://github.com/langwatch/langwatch/issues/8223)) ([0c5adf4](https://github.com/langwatch/langwatch/commit/0c5adf4017720ee124f5cb086dde122d4feef75f))

## [1.15.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.14.0...typescript-sdk@v1.15.0) (2026-09-13)

### Features

- **agent-plugin,cli:** run the installed CLI from a committed launcher instead of a bundled hook ([#8095](https://github.com/langwatch/langwatch/issues/8095)) ([2877be0](https://github.com/langwatch/langwatch/commit/2877be087bf9da0726b5c10d79c01a825080ed38))
- **agent-plugin,cli:** run the installed CLI from a committed launcher instead of a bundled hook ([#8095](https://github.com/langwatch/langwatch/issues/8095)) ([e9d9ea0](https://github.com/langwatch/langwatch/commit/e9d9ea025d4daa61418e49ff2b051558d76d817b))

### Bug Fixes

- **cli:** session context hooks report for a tool pinned with instrument --key ([#8102](https://github.com/langwatch/langwatch/issues/8102)) ([2e7ab41](https://github.com/langwatch/langwatch/commit/2e7ab4118395a3a3eeb82c4123f7982f10ccedbd))
- **gateway:** publish image token quantities on the spend read surfaces ([#8104](https://github.com/langwatch/langwatch/issues/8104)) ([926364b](https://github.com/langwatch/langwatch/commit/926364bcd60001440881b888236f51c80ff8abb8))

## [1.14.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.13.0...typescript-sdk@v1.14.0) (2026-09-12)

### Features

- **analytics:** sandboxed custom chart widgets over LWQL ([#7870](https://github.com/langwatch/langwatch/issues/7870)) ([279b657](https://github.com/langwatch/langwatch/commit/279b6572ce15d9c0d6f791ed7e95afb469be2765))
- **api-keys:** personal ingest keys live and die with the CLI session that minted them ([#7960](https://github.com/langwatch/langwatch/issues/7960)) ([2e69cff](https://github.com/langwatch/langwatch/commit/2e69cff13143b6f0aa51c021af944db1ba39bd93))

### Bug Fixes

- **api-keys:** every door to a personal key stops revoking the other machines', and a signed-out device says so ([#7918](https://github.com/langwatch/langwatch/issues/7918)) ([a6da084](https://github.com/langwatch/langwatch/commit/a6da084777832c759cfb1b7aa4f3b01d2f998ec6))
- **cli:** suggest restarting active code launchers after telemetry changes ([#7946](https://github.com/langwatch/langwatch/issues/7946)) ([0b6e7af](https://github.com/langwatch/langwatch/commit/0b6e7afefaa916e0eba460e14c2f02f38595cdcc))
- **sdk-js:** the langy control calls use the shared transport, and the tunnel probe allowance follows its file ([#7915](https://github.com/langwatch/langwatch/issues/7915)) ([7734bdb](https://github.com/langwatch/langwatch/commit/7734bdb1206c9a76390312f242907e369831528f))
- **security:** move the connected-agent example onto the ai 6 line (13 alerts, 3 HIGH) ([#7722](https://github.com/langwatch/langwatch/issues/7722)) ([1af94ec](https://github.com/langwatch/langwatch/commit/1af94eca5f8169f567fb47f8c9ee1a2cf463c5e3))

## [1.13.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.12.1...typescript-sdk@v1.13.0) (2026-09-06)

### Features

- **agent-testing:** suite fields and evaluators on scenario runs ([#7867](https://github.com/langwatch/langwatch/issues/7867)) ([0bcf01e](https://github.com/langwatch/langwatch/commit/0bcf01edb3d8cc36aa62cd48e6ee147a7b01b45b))
- **langy:** langy works on the developer's code through a shared local folder or GitHub ([#7879](https://github.com/langwatch/langwatch/issues/7879)) ([ad87487](https://github.com/langwatch/langwatch/commit/ad874879284ee71416fa8a538a58f76e39a03bcd))

### Bug Fixes

- **agents:** a key waits for its grants, and a listing shows who holds each agent ([#7907](https://github.com/langwatch/langwatch/issues/7907)) ([654e82a](https://github.com/langwatch/langwatch/commit/654e82ae9f53c98c0cc710dc9c0c520a87e2c6cb))
- **api-keys:** per-device personal ingest keys and hook self-heal on a revoked key ([#7859](https://github.com/langwatch/langwatch/issues/7859)) ([d6d1dda](https://github.com/langwatch/langwatch/commit/d6d1dda3ca126d39da8a64180e2e66bb6d068e30))
- **sdks:** one HTTP client per SDK, redirects followed only for an http to https upgrade ([#7906](https://github.com/langwatch/langwatch/issues/7906)) ([5301cb0](https://github.com/langwatch/langwatch/commit/5301cb0a60f2ea4f1726673ef92c521a2e4d67e1))

### Documentation

- **improve-your-agent:** follow-ups: plain connected target, native GEPA tracking, writing-rules sweep ([#7897](https://github.com/langwatch/langwatch/issues/7897)) ([a710273](https://github.com/langwatch/langwatch/commit/a7102738c0f13b9c8dd8152c3b947d72f4b604c4))
- **improve-your-agent:** the agent improvement loop and the optimization guides ([#7868](https://github.com/langwatch/langwatch/issues/7868)) ([c96d20f](https://github.com/langwatch/langwatch/commit/c96d20f35b9644a84e2345a4e98e8e810b87e936))

## [1.12.1](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.12.0...typescript-sdk@v1.12.1) (2026-09-04)

### Bug Fixes

- **sdk-ts:** annotations methods return what their signatures promise ([#7865](https://github.com/langwatch/langwatch/issues/7865)) ([0730c99](https://github.com/langwatch/langwatch/commit/0730c99bde6763e1e22a0aa4c8f0471c3e9627b0))

## [1.12.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.11.0...typescript-sdk@v1.12.0) (2026-09-01)

### Features

- **query:** one door for raw LangWatchQL — REST at /api/v1/query, old routes removed ([#7611](https://github.com/langwatch/langwatch/issues/7611)) ([f37e9cc](https://github.com/langwatch/langwatch/commit/f37e9ccc7240d8fa0229be33b47e7a042981112e))

### Bug Fixes

- **agents:** a finished connected-agent run reaches its verdict, and the transcript stays whole ([#7696](https://github.com/langwatch/langwatch/issues/7696)) ([4f7b665](https://github.com/langwatch/langwatch/commit/4f7b665623e1e453e8f505c259f2351bd074ad72))

### Documentation

- **agent-testing:** connect from a function beside your service startup ([#7698](https://github.com/langwatch/langwatch/issues/7698)) ([60e7d4c](https://github.com/langwatch/langwatch/commit/60e7d4cedd0b0d70ed271891b24b507a0258a05e))

## [1.11.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.10.0...typescript-sdk@v1.11.0) (2026-08-31)

### Features

- agent testing v2, suites, run notes, versioning and a new testing surface (flagged) ([#7529](https://github.com/langwatch/langwatch/issues/7529)) ([86ab7f7](https://github.com/langwatch/langwatch/commit/86ab7f794d02c477b53a2cc46804972649ee37b3))
- **agent-cache:** a code agent logs in once for a whole run ([#7545](https://github.com/langwatch/langwatch/issues/7545)) ([52bedc0](https://github.com/langwatch/langwatch/commit/52bedc0bb7d23fd8cd72efc2207edf6172096083))
- **agent-cache:** take a name with a claim, so one row does the work ([#7596](https://github.com/langwatch/langwatch/issues/7596)) ([6dfa6d7](https://github.com/langwatch/langwatch/commit/6dfa6d74c824ae5e04bb97196e33911940861cb0))
- **agent-testing:** compare agents in one run ([#7654](https://github.com/langwatch/langwatch/issues/7654)) ([3e73916](https://github.com/langwatch/langwatch/commit/3e7391698f5e9b1cac2f8c5f0d0cacc9dec4d02a))
- **agent-testing:** v2 polish round 6 ([#7590](https://github.com/langwatch/langwatch/issues/7590)) ([1f9efad](https://github.com/langwatch/langwatch/commit/1f9efad30ab94e86d00f57ea478bf0685b437f23))
- **agents:** connected agents, a decorated function is a simulation target ([#7655](https://github.com/langwatch/langwatch/issues/7655)) ([56922c0](https://github.com/langwatch/langwatch/commit/56922c0ee429bd5a38717960c09ede0d1905c0c3))
- **experiments:** the workbench copilot measures before it edits ([#7550](https://github.com/langwatch/langwatch/issues/7550)) ([2343dd5](https://github.com/langwatch/langwatch/commit/2343dd587777edf8b567754fe3523ff9cd6b7b1c))

### Bug Fixes

- **cli:** name a codex session that emits no user_message event ([#7417](https://github.com/langwatch/langwatch/issues/7417)) ([00770f6](https://github.com/langwatch/langwatch/commit/00770f682c02006691e98c5d5b9e18162c749a72))
- **data-privacy:** stop redaction replacing the product's own record ids ([#7543](https://github.com/langwatch/langwatch/issues/7543)) ([6caf87c](https://github.com/langwatch/langwatch/commit/6caf87c074e2b378c1000f581236d1cd74f50628))
- **experiments:** an evaluator chip says what it checks, and the box has jq ([#7615](https://github.com/langwatch/langwatch/issues/7615)) ([2b113b3](https://github.com/langwatch/langwatch/commit/2b113b346c29f2e871d7d59d647420cdd63d11be))
- **experiments:** the numbers agree across the workbench, the results page and the CLI ([#7606](https://github.com/langwatch/langwatch/issues/7606)) ([07ade28](https://github.com/langwatch/langwatch/commit/07ade28e92ba93610c0e274c06f87beb1a3b81d9))
- optional legacy answer fields, one vocabulary for test suites and run plans, and named targets for runs from code ([#7638](https://github.com/langwatch/langwatch/issues/7638)) ([6fd37f3](https://github.com/langwatch/langwatch/commit/6fd37f30428c9fc468230fa9e4a79e3dee8cc58f))
- **scenarios:** fix the seven defects found while dogfooding a customer onboarding demo ([#7271](https://github.com/langwatch/langwatch/issues/7271)) ([7eeac5b](https://github.com/langwatch/langwatch/commit/7eeac5ba6809ed217ce3179d0a1fbb7656f2db52))
- **typescript-sdk:** stop excludeHttpRequests from dropping user verb-word spans ([#7457](https://github.com/langwatch/langwatch/issues/7457)) ([7b1c204](https://github.com/langwatch/langwatch/commit/7b1c204b79f99f68ac45e9038d0a298a9257eed5))

### Documentation

- give coding agents their own top-level section ([#7546](https://github.com/langwatch/langwatch/issues/7546)) ([058882c](https://github.com/langwatch/langwatch/commit/058882c08cfd9070210c9db2d0a46fe837647d28))

## [1.10.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.9.0...typescript-sdk@v1.10.0) (2026-08-25)

### Features

- **agent-plugin:** agent-declared working context with langwatch ingest context ([#7464](https://github.com/langwatch/langwatch/issues/7464)) ([9ffa03d](https://github.com/langwatch/langwatch/commit/9ffa03dfc1b1b2b777ee37bb42703de5c8fef0e0))

## [1.9.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.8.0...typescript-sdk@v1.9.0) (2026-08-25)

### Features

- **cli-auth:** langwatch login mints a user-scoped key that inherits the user's permissions ([#7410](https://github.com/langwatch/langwatch/issues/7410)) ([c935339](https://github.com/langwatch/langwatch/commit/c935339ca69bbbc9e0272f8a0f71eadf170c0ce6))
- **langy:** drive the experiments workbench as a prompt improvement copilot ([#7424](https://github.com/langwatch/langwatch/issues/7424)) ([1e0d104](https://github.com/langwatch/langwatch/commit/1e0d1040b39c13089ecca01e437a15d2590224ae))
- **lwql:** workbench epic - granularity contract, run-by-chart-id, dashboard widgets, chart CLI, Langy skill, QA fixes ([#7474](https://github.com/langwatch/langwatch/issues/7474)) ([df4f775](https://github.com/langwatch/langwatch/commit/df4f775bd2a3d3547bad95822278a8ec69682a1c))

### Bug Fixes

- **cli:** the codex harvest reads the checkout, so a session reports the branch it is on ([#7415](https://github.com/langwatch/langwatch/issues/7415)) ([b1bc36f](https://github.com/langwatch/langwatch/commit/b1bc36fef3e787d4152a7e3bb2ecdd7e51519704))

## [1.8.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.7.0...typescript-sdk@v1.8.0) (2026-08-22)

### Features

- **scenarios:** secret run parameters and a truthful batch completion signal ([#7397](https://github.com/langwatch/langwatch/issues/7397)) ([ab564c0](https://github.com/langwatch/langwatch/commit/ab564c0e01afefeebe1864e2990d0c9afebfe806))

### Bug Fixes

- **cli:** the session-context hook follows a native worktree switch ([#7400](https://github.com/langwatch/langwatch/issues/7400)) ([f7efa27](https://github.com/langwatch/langwatch/commit/f7efa275f61ef878ec5f3c23da9fdb048b2e36e1))
- **governance:** one projection hold per ingestion-key rotation, and a spinner while the wrapper sets up ([#7395](https://github.com/langwatch/langwatch/issues/7395)) ([a22237f](https://github.com/langwatch/langwatch/commit/a22237fd016181469d1cdc450a3f7b26829739be))
- **langy:** composer typing performance, session resume, and cards that tell the truth ([#7403](https://github.com/langwatch/langwatch/issues/7403)) ([6dc0d81](https://github.com/langwatch/langwatch/commit/6dc0d8153995d263a2f0ca5a5c4218380e3a6777))

## [1.7.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.6.0...typescript-sdk@v1.7.0) (2026-08-21)

### Features

- **cli:** create the HTTP agent on the spot when agent dev finds none ([#7156](https://github.com/langwatch/langwatch/issues/7156)) ([13b40a8](https://github.com/langwatch/langwatch/commit/13b40a8509a3eafbb49449fc58d1227f3359cccb))
- **gateway:** one budget-overview service for /me, the CLI epilogue, and budgets surfaces ([#6420](https://github.com/langwatch/langwatch/issues/6420)) ([7dcd14d](https://github.com/langwatch/langwatch/commit/7dcd14d9389824c6a114d333ecdec1ad364ff873))
- **langy:** minimal harness, own system prompt, scoped tools, outcome-based judge, overfit-resistant skills ([#7266](https://github.com/langwatch/langwatch/issues/7266)) ([084324f](https://github.com/langwatch/langwatch/commit/084324f9db077cdaea0cc822ff505485b593d278))
- **navigation:** product switcher and icon rail behind one flag, gateway/governance URL moves ([#7076](https://github.com/langwatch/langwatch/issues/7076)) ([aadd411](https://github.com/langwatch/langwatch/commit/aadd4112e6a92e3a50f7db8b34a3f4dd376efefd))

### Bug Fixes

- **coding-agent:** a row exists once the session says something, and its orchestrator can name it ([#7197](https://github.com/langwatch/langwatch/issues/7197)) ([52df144](https://github.com/langwatch/langwatch/commit/52df144ee06d86c25403ca094d2005c448a89799))
- **data-privacy:** catch vendor API keys the allow-list missed, and stop custom patterns erasing trace text ([#6816](https://github.com/langwatch/langwatch/issues/6816)) ([8668f2c](https://github.com/langwatch/langwatch/commit/8668f2c4eb2d5e9ed72b564caf7f6e0512bb4aee))
- **governance:** the codex harvest caps a long conversation in one pass ([#7336](https://github.com/langwatch/langwatch/issues/7336)) ([4b032cd](https://github.com/langwatch/langwatch/commit/4b032cd4f617fb86565ae68613acedf07181ec7a))
- **sdk-ts:** migrate to the OpenTelemetry logs SDK 0.221 API surface ([#7274](https://github.com/langwatch/langwatch/issues/7274)) ([dc60f46](https://github.com/langwatch/langwatch/commit/dc60f46eb127513e9af34a3a8f450b88df71417b))

### Miscellaneous

- **deps-dev:** bump the types group across 1 directory with 2 updates ([#6789](https://github.com/langwatch/langwatch/issues/6789)) ([7be2d04](https://github.com/langwatch/langwatch/commit/7be2d04c798b46a29b9b5b046dbb28a1e6c369e7))
- **deps:** bump chalk from 5.6.2 to 6.0.0 ([#6803](https://github.com/langwatch/langwatch/issues/6803)) ([82c62ea](https://github.com/langwatch/langwatch/commit/82c62eacb15d9a9ae33e5f4a14da82feaf1de033))

### Code Refactoring

- **api:** migrate hono-openapi 0.4.8 -&gt; 1.3.1 ([#7286](https://github.com/langwatch/langwatch/issues/7286)) ([f814e42](https://github.com/langwatch/langwatch/commit/f814e42612ed86650dfd0014df3be70bf0e42b8c))

## [1.6.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.5.0...typescript-sdk@v1.6.0) (2026-08-18)

### Features

- **ai-gateway:** virtual keys can auto-expire, and every usage view links to its traces ([#7067](https://github.com/langwatch/langwatch/issues/7067)) ([2e21dc3](https://github.com/langwatch/langwatch/commit/2e21dc3b0529cd627cd7b245c0bec754a2b023c1))
- **coding-agent:** capture codex conversations and repository identity by default ([#7069](https://github.com/langwatch/langwatch/issues/7069)) ([625ddb6](https://github.com/langwatch/langwatch/commit/625ddb69d626383659f5c6357351ceb1515f3b28))
- project-scoped coding-agent instrumentation, lazy virtual keys, CLI help cleanup ([#7057](https://github.com/langwatch/langwatch/issues/7057)) ([0f2c353](https://github.com/langwatch/langwatch/commit/0f2c353fa1ac59ac963f8b95fce7a1e43ba6edbe))
- **scenarios:** judge on remote traces with per-turn propagation and a local dev tunnel ([#7070](https://github.com/langwatch/langwatch/issues/7070)) ([56689a3](https://github.com/langwatch/langwatch/commit/56689a327857169ce0d458a08f9e105ef28e182b))
- **traces:** remove the legacy trace UI ([#6902](https://github.com/langwatch/langwatch/issues/6902)) ([c2ee570](https://github.com/langwatch/langwatch/commit/c2ee5708c78ea9733bb67b321201d98685dec24d))

### Bug Fixes

- **cli:** make scenario run --wait count only its own batch ([#7144](https://github.com/langwatch/langwatch/issues/7144)) ([1a0fd66](https://github.com/langwatch/langwatch/commit/1a0fd66208c63656c2762659e3b02b98382a8449))

### Code Refactoring

- **typescript:** move the workspace to TypeScript 7, and stop a typecheck filling a 9 GiB ceiling ([#7081](https://github.com/langwatch/langwatch/issues/7081)) ([f79b748](https://github.com/langwatch/langwatch/commit/f79b74898b6a921823ebd32c57ac2295d79e6113))

## [1.5.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.4.0...typescript-sdk@v1.5.0) (2026-08-15)

### ⚠ BREAKING CHANGES

- **spend:** POST /api/gateway/v1/virtual-keys refuses an organization- or team-scoped key, and a key scoped to more than one project, when it does not carry trace_project_id and the organization has projects to choose from. Send trace_project_id, or scope the key to exactly one project. Existing keys are unaffected until they are next edited.

### Features

- **gateway:** model tiers, routing policy editor, and the allowlist that aliases skipped ([#6923](https://github.com/langwatch/langwatch/issues/6923)) ([c4a988d](https://github.com/langwatch/langwatch/commit/c4a988d3ebf7c1f16d09c4257e547f668232c61e))
- **gateway:** store the trace destination at creation instead of deriving it per read ([#6769](https://github.com/langwatch/langwatch/issues/6769)) ([b65e6f3](https://github.com/langwatch/langwatch/commit/b65e6f3957676df55ba366f0698c9f710b6e5db1))
- **gateway:** view traces from a virtual key, and teams/projects management in both SDKs ([#6807](https://github.com/langwatch/langwatch/issues/6807)) ([2c55fe3](https://github.com/langwatch/langwatch/commit/2c55fe30ee1dbd89fd2877cede5af645fe49889e))
- **governed-sql:** governed SQL workbench — full stack (supersedes [#6486](https://github.com/langwatch/langwatch/issues/6486)/[#6861](https://github.com/langwatch/langwatch/issues/6861)/[#6579](https://github.com/langwatch/langwatch/issues/6579)/[#6678](https://github.com/langwatch/langwatch/issues/6678)/[#6690](https://github.com/langwatch/langwatch/issues/6690)/[#6705](https://github.com/langwatch/langwatch/issues/6705)/[#6709](https://github.com/langwatch/langwatch/issues/6709)) ([#7014](https://github.com/langwatch/langwatch/issues/7014)) ([7007d9b](https://github.com/langwatch/langwatch/commit/7007d9bd55b426be89c96ea798447918b5b6484a))
- **management-api:** full management API surface with CLI, SCIM reference and self-hosted provisioning ([#6720](https://github.com/langwatch/langwatch/issues/6720)) ([5ebf89d](https://github.com/langwatch/langwatch/commit/5ebf89d6f474590f81fbb5c72d2c64dfcf653a53))
- **scenarios:** scenario run parameters and http secret references ([#6906](https://github.com/langwatch/langwatch/issues/6906)) ([a21b7a1](https://github.com/langwatch/langwatch/commit/a21b7a15f0a98e6a5a4754eea0b8a33729561d24))
- **sdk:** judge n-way target comparisons from the experiment SDKs ([#6863](https://github.com/langwatch/langwatch/issues/6863)) ([9c34d3c](https://github.com/langwatch/langwatch/commit/9c34d3c37418ecf6d29b0e521d66fca0661a45d8))
- **spend:** one filter vocabulary on both reads, and a grouping that refuses to lie ([#6656](https://github.com/langwatch/langwatch/issues/6656)) ([dd3be46](https://github.com/langwatch/langwatch/commit/dd3be46de9aa70d40f256b26a4ee49a1ec753e53))
- **traces:** trace edit overlay and annotation queue to dataset workflow ([#6565](https://github.com/langwatch/langwatch/issues/6565)) ([33d55ee](https://github.com/langwatch/langwatch/commit/33d55ee3b6f3a031f753c252fc89f243d7f9310c))
- **webhooks:** deliver to SQS as a per-endpoint destination ([#6925](https://github.com/langwatch/langwatch/issues/6925)) ([4c30bf3](https://github.com/langwatch/langwatch/commit/4c30bf3595b40d0d9cd5b04a936639f3ed8d9597))

### Bug Fixes

- **clickhouse:** three audit defects — dropped EventVersion, decimal money sums, unbounded events read ([#6627](https://github.com/langwatch/langwatch/issues/6627)) ([984dd6d](https://github.com/langwatch/langwatch/commit/984dd6d3dddef5d053a99698544d6422feebbf23))
- **cli:** drop billing and cadence wording from wrapper prompts ([#6760](https://github.com/langwatch/langwatch/issues/6760)) ([39cb437](https://github.com/langwatch/langwatch/commit/39cb4377636cd2f8523afda7bc2fd0d1d81df9be))
- **security:** raise the transitive security floors in the typescript SDK examples ([#6866](https://github.com/langwatch/langwatch/issues/6866)) ([05c9913](https://github.com/langwatch/langwatch/commit/05c9913ad644518e42ea79abe9f44c189310912c))
- **traces:** reject pageOffset, and pin the updated-axis scroll to a snapshot ([#6812](https://github.com/langwatch/langwatch/issues/6812)) ([e490008](https://github.com/langwatch/langwatch/commit/e49000891dbd58fe0e033230dfc83c380e1b1615))
- **typescript-sdk:** disable the live LangWatch exporter in logger integration tests ([#3296](https://github.com/langwatch/langwatch/issues/3296)) ([#5811](https://github.com/langwatch/langwatch/issues/5811)) ([2054886](https://github.com/langwatch/langwatch/commit/20548860f53774f2e7b23a0e44e35a2ed6c6ef64))
- **typescript-sdk:** stop the observability SDK exiting its host on a signal ([#6826](https://github.com/langwatch/langwatch/issues/6826)) ([7a4a8b8](https://github.com/langwatch/langwatch/commit/7a4a8b80398b234d4f040a78eb5b9760f6ce308b))

### Miscellaneous

- **deps-dev:** bump vitest-mock-extended from 4.0.0 to 5.1.1 ([#6795](https://github.com/langwatch/langwatch/issues/6795)) ([181f965](https://github.com/langwatch/langwatch/commit/181f9652753f066fa2ac9e6fee775cd8cb806056))
- **release:** pin typescript-sdk at 1.5.0 ([#6766](https://github.com/langwatch/langwatch/issues/6766)) ([51b3f98](https://github.com/langwatch/langwatch/commit/51b3f98e86e4ca76e85e0adbe14ae9f027d58403))

### Code Refactoring

- **typescript-sdk:** extract createIntegrationObservability() helper for test setup ([#3288](https://github.com/langwatch/langwatch/issues/3288)) ([#5750](https://github.com/langwatch/langwatch/issues/5750)) ([f5d9838](https://github.com/langwatch/langwatch/commit/f5d9838c640f300c61d1c3dfbcc51b5bfdbd2614))

## [1.4.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.3.0...typescript-sdk@v1.4.0) (2026-08-09)

### Features

- **agent-plugin:** first-class LangWatch plugin for Claude Code and Agent Plugins 1.0 ([#6747](https://github.com/langwatch/langwatch/issues/6747)) ([25625c4](https://github.com/langwatch/langwatch/commit/25625c44e53d6dd23d647e58fad9783464e8a1e2))
- **cli:** keep the LangWatch Claude Code plugin up to date from every wrapped run ([#6751](https://github.com/langwatch/langwatch/issues/6751)) ([b64a584](https://github.com/langwatch/langwatch/commit/b64a58465e7d35fcc2ae6ba22d9d4ca54e66b7a4))
- **codex:** capture the conversation for a plain codex, not just the wrapper ([#6433](https://github.com/langwatch/langwatch/issues/6433)) ([38931b4](https://github.com/langwatch/langwatch/commit/38931b4392837c4a011dbde44ec7b80c80b19720))
- **governance:** copilot capture across three surfaces — CLI wrapper, app login agent, VS Code Chat (ADR-039) ([#5605](https://github.com/langwatch/langwatch/issues/5605)) ([fd6a3b3](https://github.com/langwatch/langwatch/commit/fd6a3b304176137433ad645d718ec1411097c60f))

### Documentation

- **sdk:** say which API key family the org-anchored services take ([#6757](https://github.com/langwatch/langwatch/issues/6757)) ([968d317](https://github.com/langwatch/langwatch/commit/968d3171553d8e98ae265359099bc00fe36934a5))

## [1.3.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.2.0...typescript-sdk@v1.3.0) (2026-08-08)

### ⚠ BREAKING CHANGES

- **evaluators:** evaluations, monitors and experiments referencing a legacy/ragas_* evaluator type stop working. Their current equivalents in the ragas/* family remain available.

### Features

- **coding-agent:** session economics, and the repositories and pull requests behind them ([#6435](https://github.com/langwatch/langwatch/issues/6435)) ([6430813](https://github.com/langwatch/langwatch/commit/6430813056cda513241a8389a2136fac2d63591e))
- **evaluators:** remove the legacy Ragas evaluators ([#6600](https://github.com/langwatch/langwatch/issues/6600)) ([ef9ea90](https://github.com/langwatch/langwatch/commit/ef9ea90e22bc2adb92bacf5c732cc996c9782bfe))

### Miscellaneous

- **release:** single-footer shadow Release-As 1.3.0 for the typescript SDK ([#6734](https://github.com/langwatch/langwatch/issues/6734)) ([79cd276](https://github.com/langwatch/langwatch/commit/79cd276a940ad8dacf72cab7657f48d01929e048))

## [1.2.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.1.0...typescript-sdk@v1.2.0) (2026-08-07)

### Features

- **api-docs:** publish the REST API the SDKs actually call, and gate route coverage ([#6605](https://github.com/langwatch/langwatch/issues/6605)) ([25884bf](https://github.com/langwatch/langwatch/commit/25884bf3992eb99c00c3c7bafb09b979b02f0013))
- gateway billing follow-ups: anchored cycles, idempotency keys, one webhook pipeline, CodeQL, docs sweep ([#6511](https://github.com/langwatch/langwatch/issues/6511)) ([359f985](https://github.com/langwatch/langwatch/commit/359f985700bc7178ff4725108810b917c626af84))

### Bug Fixes

- **sdk:** @opentelemetry/api is a runtime import, so declare it as a dependency ([#6552](https://github.com/langwatch/langwatch/issues/6552)) ([35effd6](https://github.com/langwatch/langwatch/commit/35effd6ae669e5e2799297048c0f87253a0a42d6))

## [1.1.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v1.0.0...typescript-sdk@v1.1.0) (2026-07-31)

### Features

- **cli:** /me credentials just work after device login, authorize page fixes ([#6264](https://github.com/langwatch/langwatch/issues/6264)) ([a78f2f8](https://github.com/langwatch/langwatch/commit/a78f2f845cb29ddbc0d36e1032897cf40c4ca8a3))
- **gateway:** align the REST provisioning surface with the service layer, six-scope budgets with live spend, per-key spend read, CLI n-by-n ([#6268](https://github.com/langwatch/langwatch/issues/6268)) ([5459a31](https://github.com/langwatch/langwatch/commit/5459a31a0f82a1c2579c084322fbaf46f290c985))
- **langy:** agent-driven browser navigation — open the surfaced resource in place ([#5980](https://github.com/langwatch/langwatch/issues/5980)) ([a9b2f60](https://github.com/langwatch/langwatch/commit/a9b2f60fd810e9fdfd12a22c7de142939418626f))
- launch day fixes: pre-provisioned tools, subscription-first CLI, first-trace redirect, opus-5 1m pricing, first-project affordance ([#6249](https://github.com/langwatch/langwatch/issues/6249)) ([98d8790](https://github.com/langwatch/langwatch/commit/98d87904c09ab9330b055260b1c6c98c87d1cbbc))

### Bug Fixes

- **cli:** latest login wins over stale tool wiring ([#6204](https://github.com/langwatch/langwatch/issues/6204)) ([f7bb069](https://github.com/langwatch/langwatch/commit/f7bb069462a1c72950dcc49d9025cd2f689d1891))
- **cli:** never reroute a run onto the metered gateway path ([#6343](https://github.com/langwatch/langwatch/issues/6343)) ([30dcd1f](https://github.com/langwatch/langwatch/commit/30dcd1fc2f63f83153106bf96b3b5ab46f2a08b6))
- **langy:** resolve the [#5741](https://github.com/langwatch/langwatch/issues/5741) retrospective findings across langy, langyagent, traces-v2 and the CLI daemon ([#5881](https://github.com/langwatch/langwatch/issues/5881)) ([#6275](https://github.com/langwatch/langwatch/issues/6275)) ([392d0be](https://github.com/langwatch/langwatch/commit/392d0bed8f8bb308a7096553a789cd1b81a724d8))
- **me:** rename Sessions to Devices, keep simulations date window on set switch ([#6136](https://github.com/langwatch/langwatch/issues/6136)) ([7a9917a](https://github.com/langwatch/langwatch/commit/7a9917a13d07bd31c33bd8c0ccd9a84678c7cd41))

## [1.0.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.37.0...typescript-sdk@v1.0.0) (2026-07-24)

### Features

- **typescript-sdk:** graduate to 1.0.0 ([f2e7067](https://github.com/langwatch/langwatch/commit/f2e70674c292b9634929e11bfede42b1ea70c86e))

## [0.37.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.36.0...typescript-sdk@v0.37.0) (2026-07-24)

### Features

- agent issue reports, npx langwatch report at every access point ([#6101](https://github.com/langwatch/langwatch/issues/6101)) ([e881f8e](https://github.com/langwatch/langwatch/commit/e881f8e5ed5e24094e9c55e3f8d390c9ff2f43e4))

### Bug Fixes

- post-merge codex and Langy dogfood batch ([#6073](https://github.com/langwatch/langwatch/issues/6073)) ([a5a1e5a](https://github.com/langwatch/langwatch/commit/a5a1e5ac92854fc5a9619373ea57591f7b702539))

## [0.36.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.35.0...typescript-sdk@v0.36.0) (2026-07-23)

### Features

- **coding-agent:** pipeline with a session aggregate (ADR-056) ([#6005](https://github.com/langwatch/langwatch/issues/6005)) ([11b5881](https://github.com/langwatch/langwatch/commit/11b58812165660d7dc9843a3b67932efd17e450c))

## [0.35.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.34.0...typescript-sdk@v0.35.0) (2026-07-23)

### Features

- **cli:** agent-first `lw` CLI ([#5921](https://github.com/langwatch/langwatch/issues/5921)) ([efdaafc](https://github.com/langwatch/langwatch/commit/efdaafc09e8195720896315018f9bc05ee82020d))
- **langy:** event-sourced frontend, model-emitted cards, and a home built on one field ([#6027](https://github.com/langwatch/langwatch/issues/6027)) ([5d72c7e](https://github.com/langwatch/langwatch/commit/5d72c7efc7b27fbc683ed77df7a943d01fb6b7a9))
- **langy:** langy goes large - event driven orchestration, ideated on a design concept, made the go agent well tuff ([#5741](https://github.com/langwatch/langwatch/issues/5741)) ([5982038](https://github.com/langwatch/langwatch/commit/59820384139fdf275a799719fa677c3106b64ad1))
- **langy:** stop a turn for real, choose what Langy sees, and a home to ask from (ADR-058) ([#6026](https://github.com/langwatch/langwatch/issues/6026)) ([a29667a](https://github.com/langwatch/langwatch/commit/a29667a4723b1db697ab21d7692e65ccb03685b4))

### Bug Fixes

- **cli:** agent-output follow-ups from the [#5921](https://github.com/langwatch/langwatch/issues/5921) review ([#6017](https://github.com/langwatch/langwatch/issues/6017)) ([a1a2b55](https://github.com/langwatch/langwatch/commit/a1a2b5535813966eccb2e25c614c1ebea1e664e3))
- **security:** raise js-yaml and dompurify override floors across JS workspaces ([#5364](https://github.com/langwatch/langwatch/issues/5364)) ([bc79476](https://github.com/langwatch/langwatch/commit/bc79476fd684208745f4afb083fd5faa954ea79d))
- **security:** raise python-sdk bleach and onnx transitive floors ([#5542](https://github.com/langwatch/langwatch/issues/5542)) ([6abdc66](https://github.com/langwatch/langwatch/commit/6abdc6608ca8414a789e81e2b3c6f2aa42e03095))

### Miscellaneous

- **deps-dev:** bump the typescript-native-preview group across 3 directories with 1 update ([#5721](https://github.com/langwatch/langwatch/issues/5721)) ([6e44614](https://github.com/langwatch/langwatch/commit/6e44614f5b193cf959203bb32e357cc7407e4b16))
- **deps-dev:** bump the typescript-native-preview group across 3 directories with 1 update ([#5755](https://github.com/langwatch/langwatch/issues/5755)) ([1508d35](https://github.com/langwatch/langwatch/commit/1508d359e5bc5a8f382dbec25d53c5448b910d90))
- **deps-dev:** bump the vitest group across 1 directory with 2 updates ([#5681](https://github.com/langwatch/langwatch/issues/5681)) ([ec90589](https://github.com/langwatch/langwatch/commit/ec90589907bfe703bc0907ce42cafa87f5b03945))

## [0.34.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.33.2...typescript-sdk@v0.34.0) (2026-07-08)

### Features

- **cli:** scope per-tool telemetry persistence + add langwatch logout ([#5404](https://github.com/langwatch/langwatch/issues/5404)) ([1f81a16](https://github.com/langwatch/langwatch/commit/1f81a16628b904261a49fc4e4d1eff0343dc8a00))
- **evaluations:** unify workflow evaluation onto the evaluations-v3 pipeline ([#4946](https://github.com/langwatch/langwatch/issues/4946)) ([7a1919a](https://github.com/langwatch/langwatch/commit/7a1919a9055551fd20d970df3384ac0142f0bf83))
- **observability-sdk:** add span/tracer addEvaluation for custom evaluation recording ([#5232](https://github.com/langwatch/langwatch/issues/5232)) ([ecf4451](https://github.com/langwatch/langwatch/commit/ecf4451d95c44cc77d96cb9ac3e3850987b69cd8))

### Bug Fixes

- **cli:** route `langwatch claude` telemetry-persist into ~/.claude/settings.json ([#5352](https://github.com/langwatch/langwatch/issues/5352)) ([668d15b](https://github.com/langwatch/langwatch/commit/668d15b23c6fa030b8ed399b988d74ab0975fbaf))
- **deps:** repair corrupted typescript-sdk pnpm-lock.yaml ([#5387](https://github.com/langwatch/langwatch/issues/5387)) ([f5d2df2](https://github.com/langwatch/langwatch/commit/f5d2df2b26bbc848d6e1f588467f03a832a2217a))
- **security:** esbuild, vite and form-data security floors across all workspaces ([#4827](https://github.com/langwatch/langwatch/issues/4827)) ([361b301](https://github.com/langwatch/langwatch/commit/361b3014f62257e7cb2702e60588fc534a271d20))

### Miscellaneous

- **deps-dev:** bump @langchain/openai from 0.6.13 to 0.6.17 in /typescript-sdk ([#4353](https://github.com/langwatch/langwatch/issues/4353)) ([9f912d7](https://github.com/langwatch/langwatch/commit/9f912d76b85ce788962fc56efe8cb94301b8cffa))
- **deps-dev:** bump @opentelemetry/api from 1.9.0 to 1.9.1 in /typescript-sdk ([#4303](https://github.com/langwatch/langwatch/issues/4303)) ([1c8a706](https://github.com/langwatch/langwatch/commit/1c8a706c3567d8f28c545743a898677172729254))
- **deps-dev:** bump @opentelemetry/sdk-node from 0.216.0 to 0.219.0 in /typescript-sdk ([#4329](https://github.com/langwatch/langwatch/issues/4329)) ([23074cf](https://github.com/langwatch/langwatch/commit/23074cfc61d2cb6369f05d935e1bcefd15b7a483))
- **deps-dev:** bump @opentelemetry/sdk-trace-node from 2.1.0 to 2.8.0 in /typescript-sdk ([#4249](https://github.com/langwatch/langwatch/issues/4249)) ([c494c47](https://github.com/langwatch/langwatch/commit/c494c473894fa8bfc96ea784a9f53bf469af3d15))
- **deps-dev:** bump @opentelemetry/sdk-trace-web from 2.6.0 to 2.8.0 in /typescript-sdk ([#4316](https://github.com/langwatch/langwatch/issues/4316)) ([0e56dc2](https://github.com/langwatch/langwatch/commit/0e56dc21643b3af28010f75b08191358b9f962bd))
- **deps-dev:** bump @opentelemetry/sdk-trace-web from 2.6.0 to 2.8.0 in /typescript-sdk ([#5049](https://github.com/langwatch/langwatch/issues/5049)) ([4375e51](https://github.com/langwatch/langwatch/commit/4375e5195c0ce5530efcb7b153eee5ae53d374ac))
- **deps-dev:** bump @types/debug from 4.1.12 to 4.1.13 in /typescript-sdk ([#4333](https://github.com/langwatch/langwatch/issues/4333)) ([69a1353](https://github.com/langwatch/langwatch/commit/69a13538fb96ae1bb110094cddbf05e73505e958))
- **deps-dev:** bump @typescript/native-preview from 7.0.0-dev.20260426.1 to 7.0.0-dev.20260628.1 in /typescript-sdk ([#5370](https://github.com/langwatch/langwatch/issues/5370)) ([174f587](https://github.com/langwatch/langwatch/commit/174f58782a77d0b42c9f1ca6697c72439b5685c5))
- **deps-dev:** bump @typescript/native-preview from 7.0.0-dev.20260628.1 to 7.0.0-dev.20260629.1 in /typescript-sdk ([#5408](https://github.com/langwatch/langwatch/issues/5408)) ([555c01a](https://github.com/langwatch/langwatch/commit/555c01a5c47466d727a534731944b7c8b2b65b1f))
- **deps-dev:** bump fets from 0.8.6 to 0.8.7 in /typescript-sdk ([#4776](https://github.com/langwatch/langwatch/issues/4776)) ([59ca922](https://github.com/langwatch/langwatch/commit/59ca9222799dc02135bb8101935df6104718f816))
- **deps-dev:** bump msw from 2.12.10 to 2.14.6 in /typescript-sdk ([#4348](https://github.com/langwatch/langwatch/issues/4348)) ([7b56fa9](https://github.com/langwatch/langwatch/commit/7b56fa951286d96005bbb1e797e3a6c804a45edc))
- **deps-dev:** bump nock from 14.0.13 to 14.0.15 in /typescript-sdk ([#4298](https://github.com/langwatch/langwatch/issues/4298)) ([433553b](https://github.com/langwatch/langwatch/commit/433553bc2094956db5a161662560e336e547fef7))
- **deps-dev:** bump nock from 14.0.15 to 14.0.16 in /typescript-sdk ([#5375](https://github.com/langwatch/langwatch/issues/5375)) ([244b4b0](https://github.com/langwatch/langwatch/commit/244b4b0cf131558785e86194fd48f0c532c9227f))
- **deps-dev:** bump tsup from 8.5.0 to 8.5.1 in /typescript-sdk ([#4257](https://github.com/langwatch/langwatch/issues/4257)) ([33461c5](https://github.com/langwatch/langwatch/commit/33461c5673741b1f180b56d66e92ad5c82a257a2))
- **deps-dev:** bump vitest-mock-extended from 3.1.1 to 4.0.0 in /typescript-sdk ([#4773](https://github.com/langwatch/langwatch/issues/4773)) ([9cd3aec](https://github.com/langwatch/langwatch/commit/9cd3aec46aa6b59f5e08074d57313bf8b39e8eb6))
- **deps-dev:** bump yaml from 2.8.1 to 2.9.0 in /typescript-sdk ([#4296](https://github.com/langwatch/langwatch/issues/4296)) ([35251cb](https://github.com/langwatch/langwatch/commit/35251cb59b0028001fe7d028cb56ebbdfdbb00fb))
- **deps:** bump @opentelemetry/core from 2.1.0 to 2.8.0 in /typescript-sdk ([#4300](https://github.com/langwatch/langwatch/issues/4300)) ([aaa5612](https://github.com/langwatch/langwatch/commit/aaa56129311ca19461ebeda683e5e6dacb232468))
- **deps:** bump @opentelemetry/exporter-logs-otlp-http from 0.216.0 to 0.219.0 in /typescript-sdk ([#4252](https://github.com/langwatch/langwatch/issues/4252)) ([8f5a3dd](https://github.com/langwatch/langwatch/commit/8f5a3dd19c40586c5c95ee897123a893b0087774))
- **deps:** bump @opentelemetry/exporter-logs-otlp-http from 0.216.0 to 0.219.0 in /typescript-sdk ([#5030](https://github.com/langwatch/langwatch/issues/5030)) ([3fccd21](https://github.com/langwatch/langwatch/commit/3fccd211bb1eb3d54799a16383859a2bd13b2ed9))
- **deps:** bump @opentelemetry/exporter-trace-otlp-http from 0.205.0 to 0.219.0 in /typescript-sdk ([#4334](https://github.com/langwatch/langwatch/issues/4334)) ([2c136e9](https://github.com/langwatch/langwatch/commit/2c136e9dbf6594453afd611cc4bc239a79957f53))
- **deps:** bump @opentelemetry/exporter-trace-otlp-http from 0.205.0 to 0.219.0 in /typescript-sdk ([#5035](https://github.com/langwatch/langwatch/issues/5035)) ([9d72b7a](https://github.com/langwatch/langwatch/commit/9d72b7a794dea88f80aace71e7c7980d969a0e8b))
- **deps:** bump @opentelemetry/instrumentation from 0.218.0 to 0.219.0 in /typescript-sdk ([#5040](https://github.com/langwatch/langwatch/issues/5040)) ([9f15f83](https://github.com/langwatch/langwatch/commit/9f15f8399d75a93ae84468bc8508c01228de247f))
- **deps:** bump @opentelemetry/resources from 2.7.0 to 2.8.0 in /typescript-sdk ([#5055](https://github.com/langwatch/langwatch/issues/5055)) ([7feb838](https://github.com/langwatch/langwatch/commit/7feb838dbaaaae4dc37249abd5fb74dfca454285))
- **deps:** bump @opentelemetry/sdk-metrics from 2.6.0 to 2.8.0 in /typescript-sdk ([#4319](https://github.com/langwatch/langwatch/issues/4319)) ([36c6c56](https://github.com/langwatch/langwatch/commit/36c6c5616ba1c32f442d5ce1ab51151f87f1de3d))
- **deps:** bump @opentelemetry/sdk-trace-base from 2.7.1 to 2.8.0 in /typescript-sdk ([#5038](https://github.com/langwatch/langwatch/issues/5038)) ([a9b7f52](https://github.com/langwatch/langwatch/commit/a9b7f52d4db433a575994d51c12008ba43f52881))
- **deps:** bump @opentelemetry/semantic-conventions from 1.40.0 to 1.41.1 in /typescript-sdk ([#4320](https://github.com/langwatch/langwatch/issues/4320)) ([ba6b19a](https://github.com/langwatch/langwatch/commit/ba6b19a87824b7f106890ac1e8a9fa1fb6c6971d))
- **deps:** bump chalk from 4.1.2 to 5.6.2 in /typescript-sdk ([#4322](https://github.com/langwatch/langwatch/issues/4322)) ([ef1868e](https://github.com/langwatch/langwatch/commit/ef1868e1b129cbe131a368c87cd66aed633ce039))
- **deps:** bump commander from 12.1.0 to 15.0.0 in /typescript-sdk ([#4254](https://github.com/langwatch/langwatch/issues/4254)) ([95cedc3](https://github.com/langwatch/langwatch/commit/95cedc32177c56376c5274c4be316e1b6d762d23))
- **deps:** bump dotenv from 17.3.1 to 17.4.2 in /typescript-sdk ([#4351](https://github.com/langwatch/langwatch/issues/4351)) ([97dd71a](https://github.com/langwatch/langwatch/commit/97dd71a53175c3e4095aadcb7fbc237b52938323))
- **deps:** bump js-yaml from 4.1.1 to 4.2.0 in /typescript-sdk ([#4780](https://github.com/langwatch/langwatch/issues/4780)) ([af4fc4b](https://github.com/langwatch/langwatch/commit/af4fc4b52fda0d60fee7e14293cd84f482d29223))
- **deps:** bump js-yaml from 4.2.0 to 5.2.0 in /typescript-sdk ([#5377](https://github.com/langwatch/langwatch/issues/5377)) ([5728e8b](https://github.com/langwatch/langwatch/commit/5728e8b54d4e8b84cdb7d3c8553130d1f006f69d))
- **deps:** bump liquidjs from 10.27.0 to 10.27.1 in /typescript-sdk ([#5270](https://github.com/langwatch/langwatch/issues/5270)) ([576eebc](https://github.com/langwatch/langwatch/commit/576eebcca564b4c0f3285e8b425cb723e2ad8a99))
- **deps:** bump openapi-fetch from 0.16.0 to 0.17.0 in /typescript-sdk ([#4336](https://github.com/langwatch/langwatch/issues/4336)) ([97aa24c](https://github.com/langwatch/langwatch/commit/97aa24c7340da0e8999200821b8a9167f42a9040))
- **deps:** bump ora from 9.4.0 to 9.4.1 in /typescript-sdk ([#5243](https://github.com/langwatch/langwatch/issues/5243)) ([4294b49](https://github.com/langwatch/langwatch/commit/4294b4952f53d20cb97b7a3c24d8d934fec14c85))
- **deps:** bump zod from 4.3.6 to 4.4.3 in /typescript-sdk ([#4246](https://github.com/langwatch/langwatch/issues/4246)) ([082d985](https://github.com/langwatch/langwatch/commit/082d9858ff13aceebb971c77f12445fe0a2b8e22))
- **main:** release langwatch 3.5.0 ([#4463](https://github.com/langwatch/langwatch/issues/4463)) ([db617c5](https://github.com/langwatch/langwatch/commit/db617c55cbf27de163f067dc5f188c704e5c56e0))

## [0.33.2](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.33.1...typescript-sdk@v0.33.2) (2026-06-19)

### Bug Fixes

- **cli:** repoint langwatch login to cloud when picked, add --project flag ([#4929](https://github.com/langwatch/langwatch/issues/4929)) ([ee1af5f](https://github.com/langwatch/langwatch/commit/ee1af5f70cbe1f808228c0952032689c9f60d613))
- **security:** raise protobufjs override floor to &gt;=8.6.0 ([#4852](https://github.com/langwatch/langwatch/issues/4852)) ([77ce842](https://github.com/langwatch/langwatch/commit/77ce84205d28275021b02a5bb0c320b6947dd934))

## [0.33.1](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.33.0...typescript-sdk@v0.33.1) (2026-06-12)

### Bug Fixes

- **ci:** unbreak clickhouse-serverless lint and dependabot update jobs ([#4740](https://github.com/langwatch/langwatch/issues/4740)) ([d082547](https://github.com/langwatch/langwatch/commit/d082547065da3f34d49e898e2a2318e31b455463))
- **cli:** stale ingestion-key cache never invalidated after platform revoke ([#4762](https://github.com/langwatch/langwatch/issues/4762)) ([0bb64e1](https://github.com/langwatch/langwatch/commit/0bb64e1f0c4e878c94f8d3a96ec35e78e2fd5ea9))
- **deps:** close HIGH @grpc/grpc-js alerts across 6 manifests ([#4763](https://github.com/langwatch/langwatch/issues/4763)) ([6acd16e](https://github.com/langwatch/langwatch/commit/6acd16e0ab471c78ac788772acaae71fcfddcc6d))

## [0.33.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.32.0...typescript-sdk@v0.33.0) (2026-06-11)

### Features

- **prompts:** add versioned runtime parameters to prompt versions ([#4043](https://github.com/langwatch/langwatch/issues/4043)) ([8bc5fa5](https://github.com/langwatch/langwatch/commit/8bc5fa5cf64ab8091cf28084207bc170bcb5806f))
- **traces:** codex/opencode trace fidelity, reasoning effort, and infra-span noise filter ([#4669](https://github.com/langwatch/langwatch/issues/4669)) ([fedb1a7](https://github.com/langwatch/langwatch/commit/fedb1a78d728501ea20e1fbe57abf0c3da2bb3ce))

### Bug Fixes

- **cli:** default login to project, guard against personal-project confusion ([#4728](https://github.com/langwatch/langwatch/issues/4728)) ([0e355ce](https://github.com/langwatch/langwatch/commit/0e355ce4b488334c63bd8a172ce669ca30fcaf8b))
- **deps:** close CRITICAL shell-quote alerts across 3 langwatch manifests ([#4732](https://github.com/langwatch/langwatch/issues/4732)) ([a4406c2](https://github.com/langwatch/langwatch/commit/a4406c2619345e5fb99f5cbc8acaf1719959b5b4))

## [0.32.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.31.0...typescript-sdk@v0.32.0) (2026-06-08)

### Features

- **cli:** unify langwatch claude (gateway + OTLP ingest) ([#4544](https://github.com/langwatch/langwatch/issues/4544)) ([9bfc844](https://github.com/langwatch/langwatch/commit/9bfc844c93ccab9945e00f641420e568b2c7ef4d))

### Bug Fixes

- **deps:** bump vitest to &gt;=4.1.0 across the monorepo (closes 9 CRITICAL alerts) ([#4495](https://github.com/langwatch/langwatch/issues/4495)) ([6f90ef4](https://github.com/langwatch/langwatch/commit/6f90ef48ae5b9436742bbda5d4bef21ea904db82))
- **deps:** consolidated npm security overrides across the monorepo (closes 18 alerts) ([#4650](https://github.com/langwatch/langwatch/issues/4650)) ([3a56a88](https://github.com/langwatch/langwatch/commit/3a56a884826d493c2d9690ae9359068c193a4725))
- **governance:** SaaS CLI gateway default points at parked .com host ([#4625](https://github.com/langwatch/langwatch/issues/4625)) ([c123c40](https://github.com/langwatch/langwatch/commit/c123c40d0ff2860fc8558e480dccb61c1da2c9d6))

### Code Refactoring

- **types:** make zod the single source of truth, remove ts-to-zod ([#4651](https://github.com/langwatch/langwatch/issues/4651)) ([d583fbe](https://github.com/langwatch/langwatch/commit/d583fbe2ed2ca2ef320695323c17f6c362ea4efa))

## [0.31.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.30.0...typescript-sdk@v0.31.0) (2026-06-01)

### Features

- **cli:** make experiment results/status slug-first, defaulting to latest run ([#4411](https://github.com/langwatch/langwatch/issues/4411)) ([791ddc7](https://github.com/langwatch/langwatch/commit/791ddc7f53ba817cffc6673c5c8a86ffe7b99976))

### Bug Fixes

- **deps:** bump uuid to &gt;=11.1.1 across the monorepo (closes 7 alerts) ([#4470](https://github.com/langwatch/langwatch/issues/4470)) ([f22706b](https://github.com/langwatch/langwatch/commit/f22706b523526875ecd639d54c1e392d27cbcfae))
- **typescript-sdk:** re-enable cli-sync.e2e.test.ts ([#4000](https://github.com/langwatch/langwatch/issues/4000)) ([40dd49d](https://github.com/langwatch/langwatch/commit/40dd49d5787df4c0eb524813863bc5fe3282a700))

### Miscellaneous

- **deps-dev:** bump typescript from 5.9.2 to 5.9.3 in /typescript-sdk ([#4341](https://github.com/langwatch/langwatch/issues/4341)) ([e71df89](https://github.com/langwatch/langwatch/commit/e71df894883a53a4aa5dda628c44c34fb0277c54))
- **deps:** bump @opentelemetry/instrumentation from 0.212.0 to 0.218.0 in /typescript-sdk ([#4345](https://github.com/langwatch/langwatch/issues/4345)) ([fdf519c](https://github.com/langwatch/langwatch/commit/fdf519c58e57de8f2272407532c99c5dfc2b6c23))

## [0.30.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.29.1...typescript-sdk@v0.30.0) (2026-05-29)

### Features

- **governance:** post-merge follow-ups for the AI Governance Platform ([#4238](https://github.com/langwatch/langwatch/issues/4238)) ([e79f85f](https://github.com/langwatch/langwatch/commit/e79f85f5b00aee32f359720915c8dcb7996438c1))
- **governance:** the LangWatch AI Governance Platform ([#3524](https://github.com/langwatch/langwatch/issues/3524)) ([7dcaa89](https://github.com/langwatch/langwatch/commit/7dcaa895e29f6f2cce8d1e9160ef857520af340a))

### Bug Fixes

- **mcp:** serve partial experiment results and fix status for SDK runs ([#4276](https://github.com/langwatch/langwatch/issues/4276)) ([d21997a](https://github.com/langwatch/langwatch/commit/d21997a3c65146b0f52026dccf0907e2abeb8bb9))

### Miscellaneous

- **deps:** bump liquidjs to &gt;=10.26.0 (RCE GHSA-gf2q-c269-pqgc) in typescript-sdk, skills, mcp-server ([#4340](https://github.com/langwatch/langwatch/issues/4340)) ([697e07e](https://github.com/langwatch/langwatch/commit/697e07e82241dc837afb414458e67f539d23fb54))
- **deps:** bump the npm_and_yarn group across 2 directories with 4 updates ([#4279](https://github.com/langwatch/langwatch/issues/4279)) ([e84354c](https://github.com/langwatch/langwatch/commit/e84354cc9e8a5d8e096a5762dda31b3258a36062))

## [0.29.1](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.29.0...typescript-sdk@v0.29.1) (2026-05-27)

### Bug Fixes

- **sdk:** dedicated TracerProvider isolation for coexistence with other OTel SDKs ([#4204](https://github.com/langwatch/langwatch/issues/4204)) ([d5c9cfd](https://github.com/langwatch/langwatch/commit/d5c9cfd0ca55b7d31f08207970fb446ddda4fe85))

## [0.29.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.28.0...typescript-sdk@v0.29.0) (2026-05-22)

### Features

- **api-keys:** scope-based permissions with fine-grained categories + docs ([#4117](https://github.com/langwatch/langwatch/issues/4117)) ([3dca0f6](https://github.com/langwatch/langwatch/commit/3dca0f685f8df8333d22117581510b0f6e13442d))
- **experiments:** list + per-row results across SDK / CLI / MCP, plus evaluations-v3 → experiments rename ([#3893](https://github.com/langwatch/langwatch/issues/3893)) ([895cda8](https://github.com/langwatch/langwatch/commit/895cda80565c0c69da64affde501c5f159ce283f))
- **model-providers:** role-based default models + missing-model popup + multi-instance providers ([#4073](https://github.com/langwatch/langwatch/issues/4073)) ([a5364e6](https://github.com/langwatch/langwatch/commit/a5364e685488866bce4175cdb79b2a46c79f7c83))

### Bug Fixes

- **deps:** upgrade LangSmith SDK security floors ([#4041](https://github.com/langwatch/langwatch/issues/4041)) ([2e18927](https://github.com/langwatch/langwatch/commit/2e18927c0c1c1fdec24c2bba17e5f094e56a9deb))
- **prompts:** lossless structured-output and parameter sync between platform and local yaml ([#4068](https://github.com/langwatch/langwatch/issues/4068)) ([c3c5941](https://github.com/langwatch/langwatch/commit/c3c59417c916e4aaaba453723cb9f527834efbb8))

### Miscellaneous

- **ci:** bump all Node-20 actions to Node-24 ([#4050](https://github.com/langwatch/langwatch/issues/4050)) ([df3b0a1](https://github.com/langwatch/langwatch/commit/df3b0a1f76744e94741c9240c4489390434b7231))
- **security:** add dependency age gates ([#3523](https://github.com/langwatch/langwatch/issues/3523)) ([78f5b20](https://github.com/langwatch/langwatch/commit/78f5b2059228748d19fb4bf74118c9bee6c474f9))

## [0.28.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.27.0...typescript-sdk@v0.28.0) (2026-05-13)

### Features

- **api-key:** unified API Keys page with service keys, audit logging, and edit permissions ([#3386](https://github.com/langwatch/langwatch/issues/3386)) ([61a306c](https://github.com/langwatch/langwatch/commit/61a306c22f86af096c2f4651810bef2a7de486d6))

### Bug Fixes

- **deps:** align mastra protobufjs override to exclude 8.0.0-8.0.1 ([#4016](https://github.com/langwatch/langwatch/issues/4016)) ([90406b1](https://github.com/langwatch/langwatch/commit/90406b1fb17186d63d5b284fcf98583939901902))
- **deps:** bump protobufjs to &gt;=7.5.6 in skills and mastra example ([#4014](https://github.com/langwatch/langwatch/issues/4014)) ([bf4908c](https://github.com/langwatch/langwatch/commit/bf4908cc12dda98bf039be684265f36e9bda1742))
- **deps:** patch high-severity npm vulnerabilities (fast-xml-builder, fast-uri) ([#3928](https://github.com/langwatch/langwatch/issues/3928)) ([2eb205b](https://github.com/langwatch/langwatch/commit/2eb205ba86e1ebd4c7f078c8dba746dd9f50b919))
- **deps:** upgrade [@opentelemetry](https://github.com/opentelemetry) packages — Prometheus exporter crash ([#3988](https://github.com/langwatch/langwatch/issues/3988)) ([4826054](https://github.com/langwatch/langwatch/commit/4826054f760a1e519233a586657f849cb11ea1b4))
- **deps:** upgrade axios to 1.16.0 in langgraph example (Dependabot [#884](https://github.com/langwatch/langwatch/issues/884)) ([#3768](https://github.com/langwatch/langwatch/issues/3768)) ([ea712f0](https://github.com/langwatch/langwatch/commit/ea712f002e87b2b44f78c548f19ac699b0a452fa))
- **deps:** upgrade langchain and @langchain/core in TS SDK examples ([#3704](https://github.com/langwatch/langwatch/issues/3704)) ([ba3843a](https://github.com/langwatch/langwatch/commit/ba3843ae506a4c8fafee9f591af2d462584dad2a))
- **release:** path-routed Release-As shadows for 6 polluted components ([#3627](https://github.com/langwatch/langwatch/issues/3627)) ([b39d59e](https://github.com/langwatch/langwatch/commit/b39d59e87ed6d87224d580271175650c1d4159a7))
- **release:** scope Release-As to langwatch, restore other components ([#3618](https://github.com/langwatch/langwatch/issues/3618)) ([e259e79](https://github.com/langwatch/langwatch/commit/e259e796b50e4d060e5c7f42cad1927f1da8a83d))
- **security:** bump protobufjs overrides to 7.5.6/8.0.2 for 28 high-severity CVEs ([#4004](https://github.com/langwatch/langwatch/issues/4004)) ([6083473](https://github.com/langwatch/langwatch/commit/608347380c28f4c691d2e415fdc096a533c41e75))
- **typescript-sdk:** unstick release-please from duplicate 0.27.0 tag ([1930ca5](https://github.com/langwatch/langwatch/commit/1930ca5ef8b4ca0f634c6f8e127e3dcbe5b7e057))

### Miscellaneous

- **deps-dev:** bump @opentelemetry/sdk-node from 0.205.0 to 0.216.0 in /typescript-sdk ([#3735](https://github.com/langwatch/langwatch/issues/3735)) ([80f80e2](https://github.com/langwatch/langwatch/commit/80f80e231640febd4dab815d8e6edf2917be5ed0))
- **deps-dev:** bump @typescript/native-preview from 7.0.0-dev.20250804.1 to 7.0.0-dev.20260426.1 in /typescript-sdk ([#3505](https://github.com/langwatch/langwatch/issues/3505)) ([e21487a](https://github.com/langwatch/langwatch/commit/e21487a13e89f7b3ce393bb6171a24eb60e4ceeb))
- **deps-dev:** bump fets from 0.8.5 to 0.8.6 in /typescript-sdk ([#3731](https://github.com/langwatch/langwatch/issues/3731)) ([6854966](https://github.com/langwatch/langwatch/commit/6854966141b96d02bfad479055769a60e4586ed3))
- **deps-dev:** bump fishery from 2.3.1 to 2.4.0 in /typescript-sdk ([#3725](https://github.com/langwatch/langwatch/issues/3725)) ([dd6b778](https://github.com/langwatch/langwatch/commit/dd6b778697cc3291122291c9771723ae5a0eb0e5))
- **deps-dev:** bump vitest-mock-extended from 3.1.0 to 3.1.1 in /typescript-sdk ([#3734](https://github.com/langwatch/langwatch/issues/3734)) ([7d5186f](https://github.com/langwatch/langwatch/commit/7d5186f5a873bfad8cc51d0c1ccc6f423fcaa638))
- **deps:** bump @opentelemetry/exporter-logs-otlp-http from 0.205.0 to 0.216.0 in /typescript-sdk ([#3495](https://github.com/langwatch/langwatch/issues/3495)) ([a0f7b43](https://github.com/langwatch/langwatch/commit/a0f7b43ae07e3b0bbae87bd56345bec348074681))
- **deps:** bump @opentelemetry/sdk-trace-base from 2.1.0 to 2.7.1 in /typescript-sdk ([#3738](https://github.com/langwatch/langwatch/issues/3738)) ([4e725e6](https://github.com/langwatch/langwatch/commit/4e725e662b2366c6e7d87fc80a8e95990703aba5))
- **deps:** bump ora from 9.3.0 to 9.4.0 in /typescript-sdk ([#3728](https://github.com/langwatch/langwatch/issues/3728)) ([7e0fec2](https://github.com/langwatch/langwatch/commit/7e0fec295f51e72149911acd54fa6828732d211a))
- **deps:** bump the npm_and_yarn group across 1 directory with 4 updates ([#3609](https://github.com/langwatch/langwatch/issues/3609)) ([8c609a8](https://github.com/langwatch/langwatch/commit/8c609a899b884534a9fe6914aed250381547f824))
- **main:** release typescript-sdk 0.27.0 ([#3624](https://github.com/langwatch/langwatch/issues/3624)) ([00abe7e](https://github.com/langwatch/langwatch/commit/00abe7e9ca1d5139e403ea2a73b0f4ce9f7512e6))
- release as 3.2.1 (override release-please from 3.3.0) ([#3615](https://github.com/langwatch/langwatch/issues/3615)) ([ca9d7a9](https://github.com/langwatch/langwatch/commit/ca9d7a9231a7b3d9d8cf9a28a48fa494b1daeb4b))
- **typescript-sdk:** bind 2 SDK-level [@unimplemented](https://github.com/unimplemented) prompt-tag scenarios ([#3458](https://github.com/langwatch/langwatch/issues/3458)) ([#3696](https://github.com/langwatch/langwatch/issues/3696)) ([73b9afa](https://github.com/langwatch/langwatch/commit/73b9afa9ce01fd202b0e93aa4e36f552e386d11c))
- **typescript-sdk:** single-footer shadow Release-As 0.27.0 ([a48b3eb](https://github.com/langwatch/langwatch/commit/a48b3eb2cdf7d355b56136a11f5092484b7ab169))

## [0.27.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.27.0...typescript-sdk@v0.27.0) (2026-05-13)

### Features

- **api-key:** unified API Keys page with service keys, audit logging, and edit permissions ([#3386](https://github.com/langwatch/langwatch/issues/3386)) ([61a306c](https://github.com/langwatch/langwatch/commit/61a306c22f86af096c2f4651810bef2a7de486d6))

### Bug Fixes

- **deps:** align mastra protobufjs override to exclude 8.0.0-8.0.1 ([#4016](https://github.com/langwatch/langwatch/issues/4016)) ([90406b1](https://github.com/langwatch/langwatch/commit/90406b1fb17186d63d5b284fcf98583939901902))
- **deps:** bump protobufjs to &gt;=7.5.6 in skills and mastra example ([#4014](https://github.com/langwatch/langwatch/issues/4014)) ([bf4908c](https://github.com/langwatch/langwatch/commit/bf4908cc12dda98bf039be684265f36e9bda1742))
- **deps:** patch high-severity npm vulnerabilities (fast-xml-builder, fast-uri) ([#3928](https://github.com/langwatch/langwatch/issues/3928)) ([2eb205b](https://github.com/langwatch/langwatch/commit/2eb205ba86e1ebd4c7f078c8dba746dd9f50b919))
- **deps:** upgrade [@opentelemetry](https://github.com/opentelemetry) packages — Prometheus exporter crash ([#3988](https://github.com/langwatch/langwatch/issues/3988)) ([4826054](https://github.com/langwatch/langwatch/commit/4826054f760a1e519233a586657f849cb11ea1b4))
- **deps:** upgrade axios to 1.16.0 in langgraph example (Dependabot [#884](https://github.com/langwatch/langwatch/issues/884)) ([#3768](https://github.com/langwatch/langwatch/issues/3768)) ([ea712f0](https://github.com/langwatch/langwatch/commit/ea712f002e87b2b44f78c548f19ac699b0a452fa))
- **deps:** upgrade langchain and @langchain/core in TS SDK examples ([#3704](https://github.com/langwatch/langwatch/issues/3704)) ([ba3843a](https://github.com/langwatch/langwatch/commit/ba3843ae506a4c8fafee9f591af2d462584dad2a))
- **release:** path-routed Release-As shadows for 6 polluted components ([#3627](https://github.com/langwatch/langwatch/issues/3627)) ([b39d59e](https://github.com/langwatch/langwatch/commit/b39d59e87ed6d87224d580271175650c1d4159a7))
- **release:** scope Release-As to langwatch, restore other components ([#3618](https://github.com/langwatch/langwatch/issues/3618)) ([e259e79](https://github.com/langwatch/langwatch/commit/e259e796b50e4d060e5c7f42cad1927f1da8a83d))
- **security:** bump protobufjs overrides to 7.5.6/8.0.2 for 28 high-severity CVEs ([#4004](https://github.com/langwatch/langwatch/issues/4004)) ([6083473](https://github.com/langwatch/langwatch/commit/608347380c28f4c691d2e415fdc096a533c41e75))

### Miscellaneous

- **deps-dev:** bump @opentelemetry/sdk-node from 0.205.0 to 0.216.0 in /typescript-sdk ([#3735](https://github.com/langwatch/langwatch/issues/3735)) ([80f80e2](https://github.com/langwatch/langwatch/commit/80f80e231640febd4dab815d8e6edf2917be5ed0))
- **deps-dev:** bump @typescript/native-preview from 7.0.0-dev.20250804.1 to 7.0.0-dev.20260426.1 in /typescript-sdk ([#3505](https://github.com/langwatch/langwatch/issues/3505)) ([e21487a](https://github.com/langwatch/langwatch/commit/e21487a13e89f7b3ce393bb6171a24eb60e4ceeb))
- **deps-dev:** bump fets from 0.8.5 to 0.8.6 in /typescript-sdk ([#3731](https://github.com/langwatch/langwatch/issues/3731)) ([6854966](https://github.com/langwatch/langwatch/commit/6854966141b96d02bfad479055769a60e4586ed3))
- **deps-dev:** bump fishery from 2.3.1 to 2.4.0 in /typescript-sdk ([#3725](https://github.com/langwatch/langwatch/issues/3725)) ([dd6b778](https://github.com/langwatch/langwatch/commit/dd6b778697cc3291122291c9771723ae5a0eb0e5))
- **deps-dev:** bump vitest-mock-extended from 3.1.0 to 3.1.1 in /typescript-sdk ([#3734](https://github.com/langwatch/langwatch/issues/3734)) ([7d5186f](https://github.com/langwatch/langwatch/commit/7d5186f5a873bfad8cc51d0c1ccc6f423fcaa638))
- **deps:** bump @opentelemetry/exporter-logs-otlp-http from 0.205.0 to 0.216.0 in /typescript-sdk ([#3495](https://github.com/langwatch/langwatch/issues/3495)) ([a0f7b43](https://github.com/langwatch/langwatch/commit/a0f7b43ae07e3b0bbae87bd56345bec348074681))
- **deps:** bump @opentelemetry/sdk-trace-base from 2.1.0 to 2.7.1 in /typescript-sdk ([#3738](https://github.com/langwatch/langwatch/issues/3738)) ([4e725e6](https://github.com/langwatch/langwatch/commit/4e725e662b2366c6e7d87fc80a8e95990703aba5))
- **deps:** bump ora from 9.3.0 to 9.4.0 in /typescript-sdk ([#3728](https://github.com/langwatch/langwatch/issues/3728)) ([7e0fec2](https://github.com/langwatch/langwatch/commit/7e0fec295f51e72149911acd54fa6828732d211a))
- **deps:** bump the npm_and_yarn group across 1 directory with 4 updates ([#3609](https://github.com/langwatch/langwatch/issues/3609)) ([8c609a8](https://github.com/langwatch/langwatch/commit/8c609a899b884534a9fe6914aed250381547f824))
- release as 3.2.1 (override release-please from 3.3.0) ([#3615](https://github.com/langwatch/langwatch/issues/3615)) ([ca9d7a9](https://github.com/langwatch/langwatch/commit/ca9d7a9231a7b3d9d8cf9a28a48fa494b1daeb4b))
- **typescript-sdk:** bind 2 SDK-level [@unimplemented](https://github.com/unimplemented) prompt-tag scenarios ([#3458](https://github.com/langwatch/langwatch/issues/3458)) ([#3696](https://github.com/langwatch/langwatch/issues/3696)) ([73b9afa](https://github.com/langwatch/langwatch/commit/73b9afa9ce01fd202b0e93aa4e36f552e386d11c))
- **typescript-sdk:** single-footer shadow Release-As 0.27.0 ([a48b3eb](https://github.com/langwatch/langwatch/commit/a48b3eb2cdf7d355b56136a11f5092484b7ab169))

## [0.27.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.26.0...typescript-sdk@v0.27.0) (2026-04-30)

### Features

- **ai-gateway:** ship v1 GA — virtual keys, budgets, guardrails, Go data plane ([#3327](https://github.com/langwatch/langwatch/issues/3327)) ([bd6ce5b](https://github.com/langwatch/langwatch/commit/bd6ce5b09492d31471ce2120401dd97751348821))

### Bug Fixes

- align TS SDK setRAGContexts with backend canonical attribute key ([#3394](https://github.com/langwatch/langwatch/issues/3394)) ([e9b502f](https://github.com/langwatch/langwatch/commit/e9b502f286aec75db62933bf8e9c65dad1500b52))
- **sdk:** bump protobufjs and liquidjs to patch high/critical CVEs ([#3608](https://github.com/langwatch/langwatch/issues/3608)) ([7d1180c](https://github.com/langwatch/langwatch/commit/7d1180c4ed9e6e8d4d6173dfbc12801315ab2fb9))

### Miscellaneous

- **deps-dev:** bump @eslint/js from 9.36.0 to 9.39.4 in /typescript-sdk ([#2098](https://github.com/langwatch/langwatch/issues/2098)) ([050bcf5](https://github.com/langwatch/langwatch/commit/050bcf5a0a6307af9976f9c7a141ca77ba67e81c))
- **deps-dev:** bump @opentelemetry/sdk-trace-web from 2.1.0 to 2.6.0 in /typescript-sdk ([#2103](https://github.com/langwatch/langwatch/issues/2103)) ([f717283](https://github.com/langwatch/langwatch/commit/f71728360b64870461002ae0f48fed3616323932))
- **deps-dev:** bump msw from 2.11.3 to 2.12.10 in /typescript-sdk ([#2091](https://github.com/langwatch/langwatch/issues/2091)) ([e6f387e](https://github.com/langwatch/langwatch/commit/e6f387ef643f1ea9bd7813b786573d80621bc891))
- **deps-dev:** bump nock from 14.0.10 to 14.0.11 in /typescript-sdk ([#2102](https://github.com/langwatch/langwatch/issues/2102)) ([faa599a](https://github.com/langwatch/langwatch/commit/faa599acd2bee219a4a79a09f0f7723d6959e7c3))
- **deps-dev:** bump nock from 14.0.11 to 14.0.13 in /typescript-sdk ([#3497](https://github.com/langwatch/langwatch/issues/3497)) ([45617f3](https://github.com/langwatch/langwatch/commit/45617f35ba6c4484739719c8c69e04a8e994f9d8))
- **deps:** bump @opentelemetry/resources from 2.5.1 to 2.6.0 in /typescript-sdk ([#2104](https://github.com/langwatch/langwatch/issues/2104)) ([5a89f3e](https://github.com/langwatch/langwatch/commit/5a89f3eb25daec41b4fc5d5cb03b3ac36debe660))
- **deps:** bump @opentelemetry/sdk-metrics from 2.1.0 to 2.6.0 in /typescript-sdk ([#2095](https://github.com/langwatch/langwatch/issues/2095)) ([05cb1d5](https://github.com/langwatch/langwatch/commit/05cb1d5ab82db16565a4a809b8a30c5595d74cf4))
- **deps:** bump @opentelemetry/semantic-conventions from 1.39.0 to 1.40.0 in /typescript-sdk ([#2086](https://github.com/langwatch/langwatch/issues/2086)) ([f64ef11](https://github.com/langwatch/langwatch/commit/f64ef11bef640382c4f729935b9c94a2dc72ec54))
- **deps:** bump liquidjs from 10.24.0 to 10.25.0 in /typescript-sdk ([#2100](https://github.com/langwatch/langwatch/issues/2100)) ([b63c592](https://github.com/langwatch/langwatch/commit/b63c592be2dfe23a5d15ace1980c081de4008458))
- **deps:** bump the npm_and_yarn group across 1 directory with 2 updates ([#2361](https://github.com/langwatch/langwatch/issues/2361)) ([11336a7](https://github.com/langwatch/langwatch/commit/11336a703482f90a827b7cca1befef66d1f9becf))
- **deps:** bump the npm_and_yarn group across 4 directories with 6 updates ([#3401](https://github.com/langwatch/langwatch/issues/3401)) ([63d21c7](https://github.com/langwatch/langwatch/commit/63d21c734d47dc629db6d3228d39976acf8b06cf))
- **deps:** bump the npm_and_yarn group across 7 directories with 8 updates ([#3286](https://github.com/langwatch/langwatch/issues/3286)) ([6939c5c](https://github.com/langwatch/langwatch/commit/6939c5cce6112b132a82f0c3105e86aab6568f45))

## [0.26.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.25.0...typescript-sdk@v0.26.0) (2026-04-22)

### Features

- **auth:** fine-grained personal access tokens ([#3212](https://github.com/langwatch/langwatch/issues/3212)) ([#3213](https://github.com/langwatch/langwatch/issues/3213)) ([bb7a6ee](https://github.com/langwatch/langwatch/commit/bb7a6ee422e6442dafaafa0848cce1869f980d16))

## [0.25.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.24.0...typescript-sdk@v0.25.0) (2026-04-18)

### Features

- **sdk:** add Experiment.print_summary for CI parity with platform runs ([#3318](https://github.com/langwatch/langwatch/issues/3318)) ([942c6ec](https://github.com/langwatch/langwatch/commit/942c6ec70747cbed9ac9828034474a939a7433ab))
- **skills:** make skills CLI-only and add `langwatch docs` / `scenario-docs` ([#3274](https://github.com/langwatch/langwatch/issues/3274)) ([b7aefef](https://github.com/langwatch/langwatch/commit/b7aefefb006560f3e8ba8f49128522f8caeb1a7b))

### Bug Fixes

- **typescript-sdk:** de-flake create-tracing-proxy integration tests ([#3294](https://github.com/langwatch/langwatch/issues/3294)) ([306fdd2](https://github.com/langwatch/langwatch/commit/306fdd2aba33f8c0f9fb1a17de7cff903eeb8f95))
- **typescript-sdk:** un-skip OTLP integration tests ([#3240](https://github.com/langwatch/langwatch/issues/3240)) ([#3291](https://github.com/langwatch/langwatch/issues/3291)) ([928a0df](https://github.com/langwatch/langwatch/commit/928a0df2108266508c9437b0083db1bbdaac9825))

## [0.24.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.23.0...typescript-sdk@v0.24.0) (2026-04-17)

### Features

- **prompts:** expose tags on prompt list/get/versions ([#3271](https://github.com/langwatch/langwatch/issues/3271)) ([023c2d5](https://github.com/langwatch/langwatch/commit/023c2d5c4cb30296411740a5da3a8526d94a8f1c))

### Bug Fixes

- surface meaningful CLI errors + allow archived prompt handle reuse ([#3263](https://github.com/langwatch/langwatch/issues/3263)) ([ffe2e75](https://github.com/langwatch/langwatch/commit/ffe2e75422773368610cbfcec6906a7fe4ffb7ff))

### Code Refactoring

- **ci:** consolidate *-ci.yml and *-ci-unmodified.yml pairs ([#3231](https://github.com/langwatch/langwatch/issues/3231)) ([bcea648](https://github.com/langwatch/langwatch/commit/bcea64835bbb3dd00d7431f278da23d0b47de827))

## [0.23.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.22.0...typescript-sdk@v0.23.0) (2026-04-16)

### Features

- add platformUrl to all API responses and CLI output ([#3242](https://github.com/langwatch/langwatch/issues/3242)) ([dffed28](https://github.com/langwatch/langwatch/commit/dffed28161f880c0682cf2e77ee906618c5dce6a))
- expose all platform features via TypeScript and Python SDKs ([#3210](https://github.com/langwatch/langwatch/issues/3210)) ([d3148a8](https://github.com/langwatch/langwatch/commit/d3148a8839ecd9c10b725bcb00bc428795d5901d))

## [0.22.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.21.0...typescript-sdk@v0.22.0) (2026-04-14)

### Features

- full CLI, API, and MCP coverage for all platform features ([#3168](https://github.com/langwatch/langwatch/issues/3168)) ([921b7b9](https://github.com/langwatch/langwatch/commit/921b7b92d3ccc038556fe2241a3a90302786631e))

### Bug Fixes

- **ci:** correct tag ID usage in prompt-tag repository and dataset error assertion ([#3133](https://github.com/langwatch/langwatch/issues/3133)) ([3615826](https://github.com/langwatch/langwatch/commit/3615826993d54fb5562560df7921356c6cea5018))
- resolve ESLint errors in typescript-sdk CLI ([#3209](https://github.com/langwatch/langwatch/issues/3209)) ([528abb8](https://github.com/langwatch/langwatch/commit/528abb80312b74913ac56b0adc7eb4cd6c6f8c38))
- **sdk:** extend timeout for agent span naming test ([#3162](https://github.com/langwatch/langwatch/issues/3162)) ([#3166](https://github.com/langwatch/langwatch/issues/3166)) ([8d3c467](https://github.com/langwatch/langwatch/commit/8d3c4675425086903dba5f955e8816c80abf4d2d))

## [0.21.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.20.0...typescript-sdk@v0.21.0) (2026-04-13)

### Features

- add evaluator CLI commands ([#2981](https://github.com/langwatch/langwatch/issues/2981)) ([57577ac](https://github.com/langwatch/langwatch/commit/57577acac70a8f907c27c66a099cd7e10ebe7941))
- **cli:** add prompt tag management commands ([#3099](https://github.com/langwatch/langwatch/issues/3099)) ([970ae68](https://github.com/langwatch/langwatch/commit/970ae68dcf934a00d4647db52287acd9e74a9d2a))
- **typescript-sdk:** add custom tag support (fetch, CRUD, list) ([#2841](https://github.com/langwatch/langwatch/issues/2841)) ([f8839ab](https://github.com/langwatch/langwatch/commit/f8839abea053e1fa1e879c27db193ee641add526))
- **typescript-sdk:** add dataset CRUD methods for SDK and CLI ([#2925](https://github.com/langwatch/langwatch/issues/2925)) ([8e65e84](https://github.com/langwatch/langwatch/commit/8e65e84b54746c54eb0fdbc4d6eafa56f2aa60d7))
- **typescript-sdk:** add prompt label support (fetch, assign, CRUD) ([#2781](https://github.com/langwatch/langwatch/issues/2781)) ([0ce4b34](https://github.com/langwatch/langwatch/commit/0ce4b349294bb580fd09b73005252abcf2da3c45))

### Miscellaneous

- rename prompt label to tag in TypeScript SDK ([#3094](https://github.com/langwatch/langwatch/issues/3094)) ([0089842](https://github.com/langwatch/langwatch/commit/008984259a5475c272c9592792eae94d3eb4d9ba))

## [0.20.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.19.0...typescript-sdk@v0.20.0) (2026-03-29)

### Features

- **skills:** agent skills-based onboarding with feature map and scenario tests ([#2377](https://github.com/langwatch/langwatch/issues/2377)) ([6f6abdb](https://github.com/langwatch/langwatch/commit/6f6abdb67b97fcb7c2958dbc193dcde37d4c82a8))
- **tracing:** explicit application origin to prevent evaluation race condition ([#2346](https://github.com/langwatch/langwatch/issues/2346)) ([348874e](https://github.com/langwatch/langwatch/commit/348874e48ce79537596d28887c6ed9c719200b29))

### Bug Fixes

- **sdk+skills:** widen peer deps, fix scenario config, strengthen skill tests ([#2485](https://github.com/langwatch/langwatch/issues/2485)) ([c77237c](https://github.com/langwatch/langwatch/commit/c77237c8f5690f4eafcc96ed3334e3c6d61a7249))
- **sdk:** throw PromptsError instead of Error in fetch-policy branches ([#2691](https://github.com/langwatch/langwatch/issues/2691)) ([9388ab6](https://github.com/langwatch/langwatch/commit/9388ab63a77f32f8888b204f462f8ec3cc88abcc)), closes [#976](https://github.com/langwatch/langwatch/issues/976)
- **typescript-sdk:** handle Zod-first evaluations.ts and filter types import ([#2352](https://github.com/langwatch/langwatch/issues/2352)) ([516d4e8](https://github.com/langwatch/langwatch/commit/516d4e839388ae954b42ba5f742ef6b96c0beacf))

## [0.19.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.18.0...typescript-sdk@v0.19.0) (2026-03-13)

### Features

- **tracing:** explicit application origin to prevent evaluation race condition ([#2325](https://github.com/langwatch/langwatch/issues/2325)) ([b11b499](https://github.com/langwatch/langwatch/commit/b11b49990bdb1ccf1bf302b9a54b442d3b6f3be3))

## [0.18.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.17.0...typescript-sdk@v0.18.0) (2026-03-11)

### Features

- **prompts:** open existing prompt from trace when prompt handle is present ([#2223](https://github.com/langwatch/langwatch/issues/2223)) ([428f8ff](https://github.com/langwatch/langwatch/commit/428f8ff22b8cb5a4be5942d5b26bf2d62f44d7be))

### Bug Fixes

- **deps:** pin transitive npm deps for Dependabot high-severity alerts ([#2220](https://github.com/langwatch/langwatch/issues/2220)) ([a179da1](https://github.com/langwatch/langwatch/commit/a179da1d55859b8c9a476a6443dbfaf6bf632af3))

## [0.17.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.16.1...typescript-sdk@v0.17.0) (2026-03-08)

### Features

- **examples:** add metadata and labels examples for TypeScript and Python SDKs ([#1585](https://github.com/langwatch/langwatch/issues/1585)) ([7d09ab8](https://github.com/langwatch/langwatch/commit/7d09ab805146542921e8b1f1258d5e6e59462bfe))
- **traces:** add langwatch.origin attribute for trace origin classification ([#2066](https://github.com/langwatch/langwatch/issues/2066)) ([1d94865](https://github.com/langwatch/langwatch/commit/1d9486548e994d8d2f933a7f530196df8d255e43))
- updated mastra example in typescript sdk to use 1.0 api ([#1872](https://github.com/langwatch/langwatch/issues/1872)) ([f738633](https://github.com/langwatch/langwatch/commit/f738633951c6f2d0db3372f9be913e9f0c7d5d51))

### Bug Fixes

- get SDK e2e CI tests passing ([#1648](https://github.com/langwatch/langwatch/issues/1648)) ([2a4583e](https://github.com/langwatch/langwatch/commit/2a4583e4fb7ccb4674e64f0154f62fd990a2d8aa))
- typescript sdk uses correct attributes now sdk metadata ([#1651](https://github.com/langwatch/langwatch/issues/1651)) ([c499e26](https://github.com/langwatch/langwatch/commit/c499e26924a87cffe6abb37be8bdc739094a4568))
- **typescript-sdk:** improve auto-shutdown signals and default to batch processor ([#1851](https://github.com/langwatch/langwatch/issues/1851)) ([fcf6bb7](https://github.com/langwatch/langwatch/commit/fcf6bb751eaa895c874d3ed96b455966fd8d462a))
- **typescript-sdk:** move @opentelemetry/api to peerDependencies ([#2072](https://github.com/langwatch/langwatch/issues/2072)) ([c93fc98](https://github.com/langwatch/langwatch/commit/c93fc98ba06d1a90ee615e367e327f88554ced68))

### Miscellaneous

- **deps:** bump Node.js dependencies - batch 3 ([#1957](https://github.com/langwatch/langwatch/issues/1957)) ([e500557](https://github.com/langwatch/langwatch/commit/e500557ac7514ffc52ce26738d74e292e5428d2d)), closes [#1518](https://github.com/langwatch/langwatch/issues/1518)
- **deps:** bump safe npm dependencies (19 dependabot PRs) ([#1931](https://github.com/langwatch/langwatch/issues/1931)) ([4d7607e](https://github.com/langwatch/langwatch/commit/4d7607e5d467749e2e47fc3b0b2b58c212bc8721))
- **deps:** bump the npm_and_yarn group across 1 directory with 9 updates ([#1965](https://github.com/langwatch/langwatch/issues/1965)) ([3674bcc](https://github.com/langwatch/langwatch/commit/3674bccb17d52d6436dc75518aeaefe75942a318))

### Code Refactoring

- derive response_format from outputs, eliminate duality ([#1647](https://github.com/langwatch/langwatch/issues/1647)) ([856e4e7](https://github.com/langwatch/langwatch/commit/856e4e7350b26f25a44da919e4e7e7ffb5a0a0bd))

## [0.16.1](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.16.0...typescript-sdk@v0.16.1) (2026-02-16)

### Bug Fixes

- CLI sync now properly sends structured outputs to backend ([#1645](https://github.com/langwatch/langwatch/issues/1645)) ([9b57d7a](https://github.com/langwatch/langwatch/commit/9b57d7a9ffbc2d525261d3b509f12a1c01ccdda0))
- use local monorepo path for evaluators types in SDK publish ([#1643](https://github.com/langwatch/langwatch/issues/1643)) ([60412ce](https://github.com/langwatch/langwatch/commit/60412ce8668d9ff4ea507c21e4c8e79d47b6fe01))

## [0.16.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.15.0...typescript-sdk@v0.16.0) (2026-02-15)

### Features

- add POST /api/evaluators to create evaluators via REST API ([#1574](https://github.com/langwatch/langwatch/issues/1574)) ([3084655](https://github.com/langwatch/langwatch/commit/308465566db22345663ba78135338ad587e8d84d))
- full Liquid template support with autocomplete ([#1583](https://github.com/langwatch/langwatch/issues/1583)) ([00863a7](https://github.com/langwatch/langwatch/commit/00863a7643c8f6af48582bf82512fd37391902a7))

### Bug Fixes

- typescript sdk labels not configured correctly ([#1550](https://github.com/langwatch/langwatch/issues/1550)) ([13b07a4](https://github.com/langwatch/langwatch/commit/13b07a4b4d3abb281bdbfb49aadc367808a16391))

### Miscellaneous

- **deps-dev:** bump esbuild from 0.25.10 to 0.27.3 in /typescript-sdk ([#1469](https://github.com/langwatch/langwatch/issues/1469)) ([07561c4](https://github.com/langwatch/langwatch/commit/07561c49fe4ddbd054c9abac169c3ffa263a040e))
- **deps:** bump @opentelemetry/instrumentation from 0.205.0 to 0.211.0 in /typescript-sdk ([#1460](https://github.com/langwatch/langwatch/issues/1460)) ([4e1efe1](https://github.com/langwatch/langwatch/commit/4e1efe16405301666115a5a5d1f3fd246c05736f))
- **deps:** bump @opentelemetry/resources from 2.1.0 to 2.5.0 in /typescript-sdk ([#1468](https://github.com/langwatch/langwatch/issues/1468)) ([e5530d3](https://github.com/langwatch/langwatch/commit/e5530d3902f4470f772123ec9fce502b2d3cdd43))
- **deps:** bump @opentelemetry/semantic-conventions from 1.37.0 to 1.39.0 in /typescript-sdk ([#1471](https://github.com/langwatch/langwatch/issues/1471)) ([1e04306](https://github.com/langwatch/langwatch/commit/1e0430631a63ef286cd1d0735082bb995ef5b80b))
- **deps:** bump dotenv from 16.6.1 to 17.2.4 in /typescript-sdk ([#1464](https://github.com/langwatch/langwatch/issues/1464)) ([4155d51](https://github.com/langwatch/langwatch/commit/4155d51cbf9b501f38571a96e29b21f825d8745b))
- **deps:** bump js-yaml from 4.1.0 to 4.1.1 in /typescript-sdk ([#1474](https://github.com/langwatch/langwatch/issues/1474)) ([72b4af2](https://github.com/langwatch/langwatch/commit/72b4af24bd78ebad4580fda6188e83bc9244d5e6))
- **deps:** bump open from 10.2.0 to 11.0.0 in /typescript-sdk ([#1472](https://github.com/langwatch/langwatch/issues/1472)) ([092b2e9](https://github.com/langwatch/langwatch/commit/092b2e91021700ca784230822f52e1beae07f221))
- **deps:** bump openapi-fetch from 0.14.0 to 0.16.0 in /typescript-sdk ([#1456](https://github.com/langwatch/langwatch/issues/1456)) ([99c04ef](https://github.com/langwatch/langwatch/commit/99c04ef67676c5f328f3055bbeaf41c7ec3b5031))
- **deps:** bump the npm_and_yarn group across 3 directories with 5 updates ([#1522](https://github.com/langwatch/langwatch/issues/1522)) ([fbb5dfd](https://github.com/langwatch/langwatch/commit/fbb5dfdc54ea42a80e24044ba2d5924c832ec5f1))
- **deps:** bump zod from 4.1.11 to 4.3.6 in /typescript-sdk ([#1450](https://github.com/langwatch/langwatch/issues/1450)) ([7e3e901](https://github.com/langwatch/langwatch/commit/7e3e90100f8da6b8a74e98acb1553a0c806c0466))

## [0.15.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.14.0...typescript-sdk@v0.15.0) (2026-02-12)

### Features

- **cli:** add separate prompt pull and prompt push commands ([#1543](https://github.com/langwatch/langwatch/issues/1543)) ([76c4881](https://github.com/langwatch/langwatch/commit/76c48817d284b300b33a37bbc52c4047bff8e36e))

## [0.14.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.13.0...typescript-sdk@v0.14.0) (2026-02-12)

### Features

- add public REST API for evaluators ([#1540](https://github.com/langwatch/langwatch/issues/1540)) ([46f4064](https://github.com/langwatch/langwatch/commit/46f4064c32dee33be58eee54f98c810a0da57cee))
- **evaluations-v3:** major table performance improvements, prompts to experiment button and other bugfixes ([#1181](https://github.com/langwatch/langwatch/issues/1181)) ([2cbf430](https://github.com/langwatch/langwatch/commit/2cbf4303f670edcd65a81f3af4d7a00a85b13010))

### Miscellaneous

- **deps:** bump liquidjs from 10.21.1 to 10.24.0 in /typescript-sdk ([#1466](https://github.com/langwatch/langwatch/issues/1466)) ([dd3ee8b](https://github.com/langwatch/langwatch/commit/dd3ee8b979b7659bbd346b06c7781e865880bd11))

## [0.13.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.12.0...typescript-sdk@v0.13.0) (2026-01-21)

### Features

- **llm-config:** upgrade model registry with dynamic parameters and OpenRouter sync ([#1115](https://github.com/langwatch/langwatch/issues/1115)) ([f03a283](https://github.com/langwatch/langwatch/commit/f03a283c1e49fa4127bbc82d01f301c6cc3fcf49))
- **sdk:** add online evaluations API and ensureSetup for TypeScript ([2209258](https://github.com/langwatch/langwatch/commit/22092580433b9a3014123e62f39cf8c44543d8cc))

### Miscellaneous

- add pnpm-workspace to typescript-sdk to avoid issues with nested pnpm installation ([671b025](https://github.com/langwatch/langwatch/commit/671b025e42402bbd5eda84c89fa4a3224d1ed235))

### Code Refactoring

- **sdk:** rename evaluation API to experiment for new terminology ([f10326c](https://github.com/langwatch/langwatch/commit/f10326c0f2ee5818fbcf51507a95933bfe83caeb))
- **sdk:** rename internal evaluation classes to experiment ([ff70cab](https://github.com/langwatch/langwatch/commit/ff70cab904905b85a77a68e7b1eb60e9c364a18d))

## [0.12.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.11.0...typescript-sdk@v0.12.0) (2026-01-18)

### Features

- add CI/CD execution support for evaluations v3 ([#1118](https://github.com/langwatch/langwatch/issues/1118)) ([d28adac](https://github.com/langwatch/langwatch/commit/d28adaceeb87921d9c7c0f1cf76b5e03f3b90fbd))

### Bug Fixes

- various evaluations v3 fixes ([#1122](https://github.com/langwatch/langwatch/issues/1122)) ([c9904fc](https://github.com/langwatch/langwatch/commit/c9904fc898a7982ec0b23b11fcfeed83f34fbeb7))

## [0.11.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.10.0...typescript-sdk@v0.11.0) (2026-01-16)

### Features

- evaluations v3 execution and new evaluations results page ([#1113](https://github.com/langwatch/langwatch/issues/1113)) ([510f65d](https://github.com/langwatch/langwatch/commit/510f65d17e13c539b877e7eed2fefff118ceb705))

### Bug Fixes

- remove localhost:5560 fallback from integration tests ([6a8909f](https://github.com/langwatch/langwatch/commit/6a8909f4418e3ea99bfd704032918e550752b73e))
- resolve all eslint warnings and errors ([670d623](https://github.com/langwatch/langwatch/commit/670d623061cec1e966982de90bf18bb863853f55))
- respect prompt version when fetching prompts via CLI ([#1075](https://github.com/langwatch/langwatch/issues/1075)) ([4daa0b0](https://github.com/langwatch/langwatch/commit/4daa0b0ac4cadf6c1a5999244bbfaba6513598d1))

### Miscellaneous

- trigger release ([#1011](https://github.com/langwatch/langwatch/issues/1011)) ([6173f53](https://github.com/langwatch/langwatch/commit/6173f53b041d9ee7e6b930270224954ba3c6621e))

## [0.10.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.9.0...typescript-sdk@v0.10.0) (2025-12-15)

### Features

- implement FetchPolicy for prompt retrieval ([#968](https://github.com/langwatch/langwatch/issues/968)) ([4530d6d](https://github.com/langwatch/langwatch/commit/4530d6d8135b70c07731a4d9ae454c4b19b7ce13))
- migrate from npm to pnpm ([#940](https://github.com/langwatch/langwatch/issues/940)) ([ce52474](https://github.com/langwatch/langwatch/commit/ce52474c3023ccb4714e4a33373d3c644f1496bf))

## [0.9.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.8.2...typescript-sdk@v0.9.0) (2025-12-03)

### Features

- **cli:** add --version command ([#904](https://github.com/langwatch/langwatch/issues/904)) ([e9908a3](https://github.com/langwatch/langwatch/commit/e9908a3808f86869b5011e5ac0f0e11a5a7c2b7b))

### Bug Fixes

- **typescript-sdk:** preserve object data in createSafeFallbackValue … ([#907](https://github.com/langwatch/langwatch/issues/907)) ([754525a](https://github.com/langwatch/langwatch/commit/754525af925056c2974dcd35b5d03118c32da7c6))

## [0.8.2](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.8.1...typescript-sdk@v0.8.2) (2025-11-28)

### Bug Fixes

- **prompts:** make prompts.get throw error instead of returning null/undefined ([#867](https://github.com/langwatch/langwatch/issues/867)) ([9705201](https://github.com/langwatch/langwatch/commit/97052015061f40fc63069c78bb1e702cbf12fa29))

## [0.8.1](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.8.0...typescript-sdk@v0.8.1) (2025-11-15)

### Bug Fixes

- stop asking for gitignore so it doesn't stop llms from using the cli ([ecdfc6d](https://github.com/langwatch/langwatch/commit/ecdfc6d3b22a6a5a5927842855e1af71ee87c1b4))

## [0.8.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.7.4...typescript-sdk@v0.8.0) (2025-10-31)

### Features

- exporter filter span logic ([#733](https://github.com/langwatch/langwatch/issues/733)) ([0db9b16](https://github.com/langwatch/langwatch/commit/0db9b1629a3a362f37113aaf26a5543b8dee2ead))

### Bug Fixes

- error handling ([#747](https://github.com/langwatch/langwatch/issues/747)) ([732a7ef](https://github.com/langwatch/langwatch/commit/732a7ef0520b58ef44ec716831110d5f61d8edd7))
- find local prompt ([#700](https://github.com/langwatch/langwatch/issues/700)) ([ab42400](https://github.com/langwatch/langwatch/commit/ab42400dea353dd72f5be66004f0cb9a11f2e7d2))
- integration tests for typescript sdk ([#757](https://github.com/langwatch/langwatch/issues/757)) ([bfd79bb](https://github.com/langwatch/langwatch/commit/bfd79bbdbcb00668720709bf53789aceb79b0466))
- readme was from an early draft of the typescript sdk ([#662](https://github.com/langwatch/langwatch/issues/662)) ([5a2b115](https://github.com/langwatch/langwatch/commit/5a2b1151a0cd286390561c274a53b30ad73bad91))
- register NodeTracerProvider globally when ProxyTracerProvider detected ([#754](https://github.com/langwatch/langwatch/issues/754)) ([87c1f1f](https://github.com/langwatch/langwatch/commit/87c1f1fd890b89c64ecf39997d5236dc506dd3cf))
- typescript sdk loicense badge to be mit and use correct logo path ([#660](https://github.com/langwatch/langwatch/issues/660)) ([688429d](https://github.com/langwatch/langwatch/commit/688429dc574167631091842690cd2c43867dd5da))

### Miscellaneous

- bump typescript sdk to v0.7.4 ([#755](https://github.com/langwatch/langwatch/issues/755)) ([697792c](https://github.com/langwatch/langwatch/commit/697792cc9242e31c091adbf18c37aca305b9a21d))
- improve typescript sdk dependencies to play nicer with other children ([#659](https://github.com/langwatch/langwatch/issues/659)) ([da3daa9](https://github.com/langwatch/langwatch/commit/da3daa9a8013b1eb568ee256b33227fe57f9dafe))
- release main ([#655](https://github.com/langwatch/langwatch/issues/655)) ([6d7edc9](https://github.com/langwatch/langwatch/commit/6d7edc9e9e0a74f7e6a728320845edb56b45febe))
- release main ([#661](https://github.com/langwatch/langwatch/issues/661)) ([73f524f](https://github.com/langwatch/langwatch/commit/73f524f794a5e1cea46eb09ed492ad3351a7161f))
- release main ([#706](https://github.com/langwatch/langwatch/issues/706)) ([61f8027](https://github.com/langwatch/langwatch/commit/61f802722837c2a3a6ad1864f6b3625b1b111d7a))
- release main ([#746](https://github.com/langwatch/langwatch/issues/746)) ([1108004](https://github.com/langwatch/langwatch/commit/110800424ab2197595348759d1cceba0451bd31a))

## [0.7.4](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.7.3...typescript-sdk@v0.7.4) (2025-10-31)

### Bug Fixes

- error handling ([#747](https://github.com/langwatch/langwatch/issues/747)) ([732a7ef](https://github.com/langwatch/langwatch/commit/732a7ef0520b58ef44ec716831110d5f61d8edd7))
- integration tests for typescript sdk ([#757](https://github.com/langwatch/langwatch/issues/757)) ([bfd79bb](https://github.com/langwatch/langwatch/commit/bfd79bbdbcb00668720709bf53789aceb79b0466))
- register NodeTracerProvider globally when ProxyTracerProvider detected ([#754](https://github.com/langwatch/langwatch/issues/754)) ([87c1f1f](https://github.com/langwatch/langwatch/commit/87c1f1fd890b89c64ecf39997d5236dc506dd3cf))

### Miscellaneous

- bump typescript sdk to v0.7.4 ([#755](https://github.com/langwatch/langwatch/issues/755)) ([697792c](https://github.com/langwatch/langwatch/commit/697792cc9242e31c091adbf18c37aca305b9a21d))

## [0.7.3](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.7.2...typescript-sdk@v0.7.3) (2025-10-13)

### Bug Fixes

- find local prompt ([#700](https://github.com/langwatch/langwatch/issues/700)) ([ab42400](https://github.com/langwatch/langwatch/commit/ab42400dea353dd72f5be66004f0cb9a11f2e7d2))

## [0.7.2](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.7.1...typescript-sdk@v0.7.2) (2025-10-02)

### Bug Fixes

- readme was from an early draft of the typescript sdk ([#662](https://github.com/langwatch/langwatch/issues/662)) ([5a2b115](https://github.com/langwatch/langwatch/commit/5a2b1151a0cd286390561c274a53b30ad73bad91))
- typescript sdk loicense badge to be mit and use correct logo path ([#660](https://github.com/langwatch/langwatch/issues/660)) ([688429d](https://github.com/langwatch/langwatch/commit/688429dc574167631091842690cd2c43867dd5da))

## [0.7.1](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.7.0...typescript-sdk@v0.7.1) (2025-09-22)

### Miscellaneous

- improve typescript sdk dependencies to play nicer with other children ([#659](https://github.com/langwatch/langwatch/issues/659)) ([da3daa9](https://github.com/langwatch/langwatch/commit/da3daa9a8013b1eb568ee256b33227fe57f9dafe))

## [0.7.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.6.0...typescript-sdk@v0.7.0) (2025-09-19)

### Features

- improve helm chart ([#608](https://github.com/langwatch/langwatch/issues/608)) ([699b8f0](https://github.com/langwatch/langwatch/commit/699b8f0a9ce3b05058141f00281a5b68f9874978))

## [0.6.0](https://github.com/langwatch/langwatch/compare/typescript-sdk@v0.5.1...typescript-sdk@v0.6.0) (2025-09-18)

### Features

- guaranteed availability ([#630](https://github.com/langwatch/langwatch/issues/630)) ([d4d3f55](https://github.com/langwatch/langwatch/commit/d4d3f553daaeaba1d3576141f40fc182ef2b21bf))

## [0.5.1](https://github.com/langwatch/langwatch/compare/typescript-sdk@0.5.0...typescript-sdk@v0.5.1) (2025-09-11)

### Miscellaneous

- add release please ([#624](https://github.com/langwatch/langwatch/issues/624)) ([e46cd21](https://github.com/langwatch/langwatch/commit/e46cd210e09c5dde95f030c3f92014f882272944))

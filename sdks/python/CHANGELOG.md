# Changelog

## [2.5.0](https://github.com/langwatch/langwatch/compare/python-sdk@v2.4.0...python-sdk@v2.5.0) (2027-01-02)


### Features

* **evaluation:** put the strict guardrail rules behind a flag of their own ([#11633](https://github.com/langwatch/langwatch/issues/11633)) ([52246d0](https://github.com/langwatch/langwatch/commit/52246d068526e6476fd9311f2fb1d5d74ecc117c))
* **evaluation:** read online evaluation results over the api, cli and mcp ([#11310](https://github.com/langwatch/langwatch/issues/11310)) ([70dd3ea](https://github.com/langwatch/langwatch/commit/70dd3eaf18bef3ccda42d4171b6147994b792ff4))
* **gateway:** set the address of a virtual key's own OpenAI credential ([#11398](https://github.com/langwatch/langwatch/issues/11398)) ([d1925ec](https://github.com/langwatch/langwatch/commit/d1925ec853478e5b1ee540e9cfbd911cc09a81ae))
* **monitor:** add and remove a judge's examples in its editor ([#11335](https://github.com/langwatch/langwatch/issues/11335)) ([cf15e00](https://github.com/langwatch/langwatch/commit/cf15e00776f3bef41d3b2b851547635cf7ba660f))
* **monitor:** exact checks, Langy in the open editor, cost cards and daily judge checks ([#11349](https://github.com/langwatch/langwatch/issues/11349)) ([c248286](https://github.com/langwatch/langwatch/commit/c24828623f4b77c5fbcc2061c4aa3ee651878a35))
* **online-evaluations:** give everyone the new evaluations and stop calling langevals ([#11437](https://github.com/langwatch/langwatch/issues/11437)) ([8bb3262](https://github.com/langwatch/langwatch/commit/8bb3262288f3f5a0226d1e43816460a14f3eb79b))


### Bug Fixes

* **cli:** pull the newer prompt text before locking its version ([#11577](https://github.com/langwatch/langwatch/issues/11577)) ([320002f](https://github.com/langwatch/langwatch/commit/320002fc1c15334ef2223245e5cc58987c8d2244))
* **evaluation:** a guardrail call that outlasts the plain JSON wait still answers passed ([#11392](https://github.com/langwatch/langwatch/issues/11392)) ([f6e01c7](https://github.com/langwatch/langwatch/commit/f6e01c71e1f191c3633a450f7e2fb0da778a8f3c))
* **evaluation:** a plain JSON evaluate call sent again after its 504 gets the first judge's answer ([#11390](https://github.com/langwatch/langwatch/issues/11390)) ([048ec07](https://github.com/langwatch/langwatch/commit/048ec073b94e831d35f96cdffbc5847fbc0aad0c)), closes [#10938](https://github.com/langwatch/langwatch/issues/10938)
* every docs link in the product opens a real page, and CI checks them ([#11525](https://github.com/langwatch/langwatch/issues/11525)) ([e464e26](https://github.com/langwatch/langwatch/commit/e464e26b9cd1a8659a7c3440a1c1833a9ac0314b))
* **security:** fix CVE-2026-120506, CVE-2026-111186, CVE-2026-111182 and 1 more (orjson) ([#11449](https://github.com/langwatch/langwatch/issues/11449)) ([18a3e82](https://github.com/langwatch/langwatch/commit/18a3e824292cbc15c636ecdfe1c47f8b1d1f5c17))


### Miscellaneous

* **main:** release clickhouse-serverless 0.7.0 ([#10524](https://github.com/langwatch/langwatch/issues/10524)) ([a4a88b1](https://github.com/langwatch/langwatch/commit/a4a88b1dc5217950c5ec2f4ba747beb1e8500c53))
* **main:** release sdks/go 1.3.0 ([#10429](https://github.com/langwatch/langwatch/issues/10429)) ([17ce0ca](https://github.com/langwatch/langwatch/commit/17ce0ca21192c8b6800ae222e09333dcb6d66d16))

## [2.4.0](https://github.com/langwatch/langwatch/compare/python-sdk@v2.3.0...python-sdk@v2.4.0) (2026-12-27)


### Features

* **authz:** keep personal projects private, with an overseer role per organization ([#10992](https://github.com/langwatch/langwatch/issues/10992)) ([41a84c3](https://github.com/langwatch/langwatch/commit/41a84c370f6f6d95bb2912663da4f3fda0414e7b))
* **cli:** langwatch models list, credits and try, with an API-key credits read ([#10895](https://github.com/langwatch/langwatch/issues/10895)) ([a40308f](https://github.com/langwatch/langwatch/commit/a40308f10dc988b6e9574832e370f15998d8ba3f))
* **cli:** templates, conditions and versions of online evaluations from the CLI and MCP ([#11309](https://github.com/langwatch/langwatch/issues/11309)) ([b57ecc4](https://github.com/langwatch/langwatch/commit/b57ecc40efafa4c47f48cf5c3d673844b01d411c))
* **data-privacy:** ask before a financed organization changes PII, and cap what we pay ([#10935](https://github.com/langwatch/langwatch/issues/10935)) ([5038a9d](https://github.com/langwatch/langwatch/commit/5038a9d344cb16edb2cf5eb9c8c214b73e0888bd))
* **evaluation:** a guardrail runs any evaluator and passes only what it judged ([#11128](https://github.com/langwatch/langwatch/issues/11128)) ([9fb8446](https://github.com/langwatch/langwatch/commit/9fb8446d9c5c0d7494aa3b4f8490e28d47a10c60))
* **evaluation:** check and charge online evaluations on the gateway's spend ledger ([#10958](https://github.com/langwatch/langwatch/issues/10958)) ([5c78b25](https://github.com/langwatch/langwatch/commit/5c78b25fa5cd959ee4f34caf47f3f7414ba73d77))
* **evaluation:** price routed Instant checks in the online evaluation estimate ([#10638](https://github.com/langwatch/langwatch/issues/10638)) ([956c56c](https://github.com/langwatch/langwatch/commit/956c56c73167d6edb83648ca21b3516bd5d11f1e))
* **insight:** insight cards act like feed cards, with Langy-written actions, comment, postpone and done ([#10705](https://github.com/langwatch/langwatch/issues/10705)) ([5c32128](https://github.com/langwatch/langwatch/commit/5c3212854ac7ce0ca36727dd183d276fdac8d9ce))
* **insight:** team feed, turn sources and member reactions ([#10835](https://github.com/langwatch/langwatch/issues/10835)) ([44d2386](https://github.com/langwatch/langwatch/commit/44d2386b55a0b1fe4a4e7fcef8c63dd9fddc9f7b))
* **instant:** let a guardrail ask the model of the same check run directly ([#11240](https://github.com/langwatch/langwatch/issues/11240)) ([45919cf](https://github.com/langwatch/langwatch/commit/45919cf8df6f8437d3e662f051f826d6c11648ee))
* **model-provider:** add another row of a provider over REST and the CLI ([#11056](https://github.com/langwatch/langwatch/issues/11056)) ([32b324f](https://github.com/langwatch/langwatch/commit/32b324f9175bc082a9a128368ea935d8187f07ea))
* **monitor:** switch PII detection off in the move, and ask for the plan to switch it on ([#11226](https://github.com/langwatch/langwatch/issues/11226)) ([4ac4bda](https://github.com/langwatch/langwatch/commit/4ac4bda791bfee3a3e8dc97870d6fc70f20ad971))
* **online-evaluations:** create and change query-based evaluations from the CLI and MCP ([#11028](https://github.com/langwatch/langwatch/issues/11028)) ([9a3ea37](https://github.com/langwatch/langwatch/commit/9a3ea371b00a2da4db4199b8296d5930ba2075fd))
* **scenarios:** setup and teardown report what changed ([#10197](https://github.com/langwatch/langwatch/issues/10197)) ([6681c0c](https://github.com/langwatch/langwatch/commit/6681c0c2bee58275701a8537aa60a4af6cc74349))
* **sdk:** add a models helper for LangWatch models in Python and TypeScript ([#10868](https://github.com/langwatch/langwatch/issues/10868)) ([f71fb58](https://github.com/langwatch/langwatch/commit/f71fb583afaa2751f97ffd9cd324f959f812888d))


### Bug Fixes

* **evaluation:** a guardrail call never passes unjudged ([#11225](https://github.com/langwatch/langwatch/issues/11225)) ([d02d0fe](https://github.com/langwatch/langwatch/commit/d02d0fed392f2178e8b3426cd106ef1544b69246))
* **evaluation:** a PII guardrail that could not run never answers passed ([#10888](https://github.com/langwatch/langwatch/issues/10888)) ([4edc80c](https://github.com/langwatch/langwatch/commit/4edc80c4aeaeba24d46c2f4a2b7a6dcead4f132e))
* **evaluation:** answer a plain JSON evaluate call with a named 504 before the edge proxy cuts it ([#10862](https://github.com/langwatch/langwatch/issues/10862)) ([260c2de](https://github.com/langwatch/langwatch/commit/260c2deff7b5360c2ad728961ee463e364449365))
* **evaluation:** pause an online evaluation whose query the privacy settings refuse ([#11134](https://github.com/langwatch/langwatch/issues/11134)) ([30e39fe](https://github.com/langwatch/langwatch/commit/30e39feee1b16e9c5cc3d961052a327b4664bda2))
* **instant:** bill every paid provider call at cost plus the markup ([#11243](https://github.com/langwatch/langwatch/issues/11243)) ([1c13453](https://github.com/langwatch/langwatch/commit/1c13453c3a175dd8d490e3f41880c0eb071e54ba))
* **mcp:** a signed-in client lists LangWatch models and is offered no organization tool ([#11100](https://github.com/langwatch/langwatch/issues/11100)) ([fb8f765](https://github.com/langwatch/langwatch/commit/fb8f7655ad4878bb64241730f6e427f1867e984a))
* **model-provider:** default models form and API say which roles a new config keeps ([#11101](https://github.com/langwatch/langwatch/issues/11101)) ([28890a5](https://github.com/langwatch/langwatch/commit/28890a57c1294fd89286e920be096c7d78229608))
* **model-provider:** stop offering models their provider shut down ([#10959](https://github.com/langwatch/langwatch/issues/10959)) ([720b0d4](https://github.com/langwatch/langwatch/commit/720b0d435e391091154e883407cf1a4948472be2))
* **monitor:** online evaluation templates as a showroom ([#10905](https://github.com/langwatch/langwatch/issues/10905)) ([9d755f0](https://github.com/langwatch/langwatch/commit/9d755f038d0c5da65c330e05fcb9dd29265ed24f))
* **online-evaluations:** judge conversations after a query update, and other CLI and MCP review follow-ups ([#11070](https://github.com/langwatch/langwatch/issues/11070)) ([6a681eb](https://github.com/langwatch/langwatch/commit/6a681ebfe7b591bccdaea2b3a78883aaf30438c6))
* **online-evaluations:** read estimates from an older server in the Python client, CLI and MCP tools ([#11082](https://github.com/langwatch/langwatch/issues/11082)) ([0eab4c0](https://github.com/langwatch/langwatch/commit/0eab4c0b8036b6769befdf61fe57de16954e387c))
* **sdk-python:** read traces, evaluations and triggers with any value the API publishes ([#11083](https://github.com/langwatch/langwatch/issues/11083)) ([62e3446](https://github.com/langwatch/langwatch/commit/62e3446caa784bb2d0522a62bc8d67a78e509240))
* **sdk-python:** send the full trace and span ids with every evaluation ([#11094](https://github.com/langwatch/langwatch/issues/11094)) ([9e75049](https://github.com/langwatch/langwatch/commit/9e75049d65efe9571a0aeb1a9ce55c8331168011))
* **sdk:** keep a dataset's rows when a replace upload is refused ([#11038](https://github.com/langwatch/langwatch/issues/11038)) ([440f83b](https://github.com/langwatch/langwatch/commit/440f83badb21c9dc0ff08c1785dcb2bf07412f1f))
* **security:** fix CVE-2026-142207, CVE-2026-145494, CVE-2026-72848 (pyyaml, hypercorn, langchain-community) ([#10916](https://github.com/langwatch/langwatch/issues/10916)) ([82f1403](https://github.com/langwatch/langwatch/commit/82f1403d22fa0325984661af59b9d472ac68f870))
* **security:** fix CVE-2026-150312, CVE-2026-145808 (pypdf, transformers) ([#11189](https://github.com/langwatch/langwatch/issues/11189)) ([b6051bc](https://github.com/langwatch/langwatch/commit/b6051bc3e77895658fb4f08a3f744ecbed91693c))
* **security:** fix GHSA-6G5V-V6MM-QQFV, CVE-2026-156183, CVE-2026-156148 and 87 more (litellm, pypdf, notebook, tornado, starlette, fastapi, sqlalchemy and others) ([#11305](https://github.com/langwatch/langwatch/issues/11305)) ([4de3699](https://github.com/langwatch/langwatch/commit/4de3699e7ec7408d64b7c45e62c3aaebe3e52e35))
* **trace:** hide tool-call arguments and results when tools content is restricted ([#10499](https://github.com/langwatch/langwatch/issues/10499)) ([d01140b](https://github.com/langwatch/langwatch/commit/d01140bc30a0a262e7a4df668e925206421e32f0))


### Documentation

* **evaluation:** say when caps and budgets stop online evaluations ([#10971](https://github.com/langwatch/langwatch/issues/10971)) ([c0c734c](https://github.com/langwatch/langwatch/commit/c0c734c57abc3d0502fcb67a5baf193eafa1732b))

## [2.3.0](https://github.com/langwatch/langwatch/compare/python-sdk@v2.2.0...python-sdk@v2.3.0) (2026-12-22)


### Features

* **agent:** declare setup inputs once in SDK code (ADR-226 slice 1) ([#10421](https://github.com/langwatch/langwatch/issues/10421)) ([15440fb](https://github.com/langwatch/langwatch/commit/15440fb1e458ac523f59480319e8462bf5226379))
* **automation:** follow-up actions, Automations page and trace labels for online evaluations ([#10693](https://github.com/langwatch/langwatch/issues/10693)) ([58518d5](https://github.com/langwatch/langwatch/commit/58518d5e65febeb1dc53fb723038d736726ca98e))
* **automation:** triggers as LangWatchQL statements, micro-batch, value alerts and silent migration ([#10681](https://github.com/langwatch/langwatch/issues/10681)) ([8c9bb55](https://github.com/langwatch/langwatch/commit/8c9bb55f23bcb1125048d0f1969a52d0a75b7b59))
* **evaluation:** a trace-level online evaluation's match plan decides which traces it judges ([#10554](https://github.com/langwatch/langwatch/issues/10554)) ([c6c2ee4](https://github.com/langwatch/langwatch/commit/c6c2ee4ebe369ff627ce96f244dd016e91abdde3))
* **evaluation:** alert on batch results of online evaluations ([#10721](https://github.com/langwatch/langwatch/issues/10721)) ([8c3fa2b](https://github.com/langwatch/langwatch/commit/8c3fa2b14b9d81c4271d2229681c006b9085078a))
* **evaluation:** judge online evaluations at conversation level ([#10714](https://github.com/langwatch/langwatch/issues/10714)) ([a889802](https://github.com/langwatch/langwatch/commit/a8898026cff902a5101dd3aaea7c73a736bbb532))
* **evaluation:** make gen_ai.evaluation.result the one evaluation shape ([#10496](https://github.com/langwatch/langwatch/issues/10496)) ([00c765a](https://github.com/langwatch/langwatch/commit/00c765ac30aba08643573d596578538855c6967c))
* **evaluation:** run online evaluations after another evaluation's result ([#10574](https://github.com/langwatch/langwatch/issues/10574)) ([bdcb6aa](https://github.com/langwatch/langwatch/commit/bdcb6aabb4cb39f34aea9a3a3f8ea9e0b7d56fe0))
* **evaluation:** run online evaluations at batch level on a schedule ([#10719](https://github.com/langwatch/langwatch/issues/10719)) ([c1b45c1](https://github.com/langwatch/langwatch/commit/c1b45c1202bc92062fc31ede834a6e1de3da83b5))
* **experiment:** put a category on a result's feedback ([#10652](https://github.com/langwatch/langwatch/issues/10652)) ([a8726e5](https://github.com/langwatch/langwatch/commit/a8726e5f065e04cc7165d7f046a50ad864275db8))
* **experiment:** thumbs and comments on experiment results ([#10551](https://github.com/langwatch/langwatch/issues/10551)) ([374a265](https://github.com/langwatch/langwatch/commit/374a2651271d54a09201f9b8fd985c0ed3597813))
* **gateway:** a virtual key with its own budget can call LangWatch models ([#10844](https://github.com/langwatch/langwatch/issues/10844)) ([80e60af](https://github.com/langwatch/langwatch/commit/80e60af4fb8c061b23db2bd503ac5253b7a09dda))
* **instant-evals:** route Instant's yes/no calls through the judge routes behind a flag ([#10592](https://github.com/langwatch/langwatch/issues/10592)) ([381b8ca](https://github.com/langwatch/langwatch/commit/381b8ca50162e0871393815c72e6e9294157f856))
* **monitor:** store an LWQL query on online evaluations behind release_online_evaluations_foundations ([#10539](https://github.com/langwatch/langwatch/issues/10539)) ([7eddb69](https://github.com/langwatch/langwatch/commit/7eddb6994047a04c2b876de5bdc26c97114296b7))
* **monitor:** turn on online evaluations from templates ([#10734](https://github.com/langwatch/langwatch/issues/10734)) ([453cd81](https://github.com/langwatch/langwatch/commit/453cd818795f16a5108cd97a410f098068b44c41))
* **ops:** add Checkup rows for LangWatch models on self-hosted installs ([#10824](https://github.com/langwatch/langwatch/issues/10824)) ([a65300c](https://github.com/langwatch/langwatch/commit/a65300c96726c63b4c581fb424b42bf8de27097a))
* **organization:** new directory members can start on a Lite seat, and members with no team wait for access ([#10641](https://github.com/langwatch/langwatch/issues/10641)) ([91c0a12](https://github.com/langwatch/langwatch/commit/91c0a120e3d1e85a4d408786aed062621c0c5b45))
* **scenario:** drop fixtures, parameters take plain or JSON values ([#10483](https://github.com/langwatch/langwatch/issues/10483)) ([d27ae3f](https://github.com/langwatch/langwatch/commit/d27ae3fb9e2de97c36fba56c131a47e480c9ee24))
* **suite:** run a suite's scenarios one at a time ([#10469](https://github.com/langwatch/langwatch/issues/10469)) ([d8b9ded](https://github.com/langwatch/langwatch/commit/d8b9dedfea7bb27054f900676452e2c36acfe86f))
* walkthrough feedback for navigation, experiments, results, datasets, annotations and Langy entry points ([#10654](https://github.com/langwatch/langwatch/issues/10654)) ([12083da](https://github.com/langwatch/langwatch/commit/12083da2f82c066f92a66fb766a789253d34975e))


### Bug Fixes

* **analytics:** count a conversation-level monitor's latest result per conversation in its charts ([#10778](https://github.com/langwatch/langwatch/issues/10778)) ([0e4ed66](https://github.com/langwatch/langwatch/commit/0e4ed66cb8747a4160b1c3f428006597101944a2))
* **analytics:** make evaluation charts match the results they summarise ([#10771](https://github.com/langwatch/langwatch/issues/10771)) ([ac5123c](https://github.com/langwatch/langwatch/commit/ac5123c892a017cd4c3d188404cd1acc38c7f4e7))
* **evaluation:** evaluate calls survive deploys and slow judges, guardrails run a fixed monitor ([#10787](https://github.com/langwatch/langwatch/issues/10787)) ([f8d5547](https://github.com/langwatch/langwatch/commit/f8d5547660a9df8dc3569972e41e81e3afd1c783))
* **evaluation:** never echo a judge's key in guardrail blocks or evaluate answers ([#10744](https://github.com/langwatch/langwatch/issues/10744)) ([37043bd](https://github.com/langwatch/langwatch/commit/37043bd68b5f80570275b8c6f4fb01f87cc126f7))
* **evaluation:** store and show an absent score or verdict as empty ([#10769](https://github.com/langwatch/langwatch/issues/10769)) ([3120e3a](https://github.com/langwatch/langwatch/commit/3120e3ab2abd7badf9c37a38dd5f55f77b90ec17))
* **evaluation:** the Python SDK sends NaN cells as null and numpy values as numbers when it evaluates a row ([#10801](https://github.com/langwatch/langwatch/issues/10801)) ([15a7064](https://github.com/langwatch/langwatch/commit/15a7064221dfc4f8804057d4df4408e6ee083eb5))
* **evaluator:** run workflow evaluators on the workflow version they were saved with ([#10755](https://github.com/langwatch/langwatch/issues/10755)) ([75be8a3](https://github.com/langwatch/langwatch/commit/75be8a31acd6c2206428750ea1d1c9da0e660508))
* **langy:** renew the folder sharing request while its card is on screen ([#10658](https://github.com/langwatch/langwatch/issues/10658)) ([87232d8](https://github.com/langwatch/langwatch/commit/87232d8d98476780511703909440c1dc1ed04a06))
* **lwql:** stop query_memory_exceeded at the source: floor the reads, say why, require a window ([#10525](https://github.com/langwatch/langwatch/issues/10525)) ([2c82d6d](https://github.com/langwatch/langwatch/commit/2c82d6d2764391e2a60bf0e01501ea7fa5351431))
* **model-provider:** one rule for stored provider secrets ([#10750](https://github.com/langwatch/langwatch/issues/10750)) ([58acb84](https://github.com/langwatch/langwatch/commit/58acb84321846771af4f916fbea2b8b2c4bd837c))
* **monitor:** the online evaluation editor flag gives the query fields on its own ([#10679](https://github.com/langwatch/langwatch/issues/10679)) ([b220051](https://github.com/langwatch/langwatch/commit/b220051d56e30b382acfe1d74ac5a6fdbaa2060a))
* **online-evaluations:** phase 2 follow-ups for cap, estimate, retry and run filing ([#10566](https://github.com/langwatch/langwatch/issues/10566)) ([3f2ef4b](https://github.com/langwatch/langwatch/commit/3f2ef4b2ac03525058552857e43cb86d5488ec1d))
* **security:** fix 4 urllib3 advisories (urllib3 2.8.1) ([#10649](https://github.com/langwatch/langwatch/issues/10649)) ([7c3f14b](https://github.com/langwatch/langwatch/commit/7c3f14b3e1c63d38f9e3cf2ba0fbc30f3c7ad06d))
* **security:** raise litellm floor to 1.112.2 (GHSA-MR5R-2FFJ-28WP) ([#10418](https://github.com/langwatch/langwatch/issues/10418)) ([0ced6a0](https://github.com/langwatch/langwatch/commit/0ced6a0bc4a46d8253ff0c8d94718f49cca9a874))
* **suite:** warn when a run plan attaches an evaluator its suite already maps differently ([#10777](https://github.com/langwatch/langwatch/issues/10777)) ([7d4d090](https://github.com/langwatch/langwatch/commit/7d4d0906ab7f3f7ecfb377485300cfd72ee8d084))
* **tests:** move test models from retired gpt-5-mini/nano to gpt-6-luna ([#10527](https://github.com/langwatch/langwatch/issues/10527)) ([de81fdd](https://github.com/langwatch/langwatch/commit/de81fddc8bebc59af87e156036bad2924ecc9af9))


### Documentation

* **scenarios:** choose-your-path, parallel runs and privacy for the judge ([#10528](https://github.com/langwatch/langwatch/issues/10528)) ([9272409](https://github.com/langwatch/langwatch/commit/927240976d4cb8f654fde22587b0daced512522f))

## [2.2.0](https://github.com/langwatch/langwatch/compare/python-sdk@v2.1.0...python-sdk@v2.2.0) (2026-12-07)


### Features

* **aigateway:** relay TypeSafe Jev on /v1/systemone and let a key drop message bodies from its traces ([#10351](https://github.com/langwatch/langwatch/issues/10351)) ([87bcddf](https://github.com/langwatch/langwatch/commit/87bcddfdc2fb74c33e03d80b6bfde78fa5eded0e))
* **evaluation:** run every PII check on the LangWatch PII model ([#10400](https://github.com/langwatch/langwatch/issues/10400)) ([3115d69](https://github.com/langwatch/langwatch/commit/3115d69c8f5d46b6aeb45e83af5b8447ba785564))
* **evaluation:** run the PII evaluator and guardrail on the LangWatch PII model (re-land [#10239](https://github.com/langwatch/langwatch/issues/10239)) ([#10326](https://github.com/langwatch/langwatch/issues/10326)) ([d3a8b71](https://github.com/langwatch/langwatch/commit/d3a8b71a8480e48e0f98b6f8251a00252744c324))
* **gateway:** a virtual key can carry its own provider credential ([#10376](https://github.com/langwatch/langwatch/issues/10376)) ([585c05c](https://github.com/langwatch/langwatch/commit/585c05c37b4908a17d5f47abd416bdae3b40f39a))
* **lwql:** a slow query answers with a SLOW_QUERY note on every surface ([#10365](https://github.com/langwatch/langwatch/issues/10365)) ([2d8f224](https://github.com/langwatch/langwatch/commit/2d8f224392af50195c544d066e25f7077a96d742))
* **models:** list LangWatch models with prices and let a LangWatch key call System One and PII on the gateway ([#10250](https://github.com/langwatch/langwatch/issues/10250)) ([6091f7c](https://github.com/langwatch/langwatch/commit/6091f7c13941fce537d8124ed4bbf6f0dfa00e3d))
* **organization:** ask the sign-up judge through the AI gateway on screening keys ([#10354](https://github.com/langwatch/langwatch/issues/10354)) ([d4b02b4](https://github.com/langwatch/langwatch/commit/d4b02b492bce7748c6d0760440cbeb25bc33f32b))
* **organization:** enforce sign-up refusals when screening is in enforce mode ([#10362](https://github.com/langwatch/langwatch/issues/10362)) ([ee96c72](https://github.com/langwatch/langwatch/commit/ee96c7270fb679a863630ec1faca42b1f18c6310))


### Bug Fixes

* **security:** fix 46 advisories (undici, domutils, sanitize-html, glob, litellm, sqlalchemy, filelock) ([#10380](https://github.com/langwatch/langwatch/issues/10380)) ([2e8a3f1](https://github.com/langwatch/langwatch/commit/2e8a3f1d5d9ec504f214904cfc62ec2742cf1c4c))


### Miscellaneous

* **deps:** bump the uv group across 2 directories with 1 update ([#10321](https://github.com/langwatch/langwatch/issues/10321)) ([010d662](https://github.com/langwatch/langwatch/commit/010d66255b07759d8722d77b332ad5152b132ae0))

## [2.1.0](https://github.com/langwatch/langwatch/compare/python-sdk@v2.0.1...python-sdk@v2.1.0) (2026-12-06)


### Features

* **account-suspension:** suspend an abusive account in one step, and undo it ([#10135](https://github.com/langwatch/langwatch/issues/10135)) ([324f78f](https://github.com/langwatch/langwatch/commit/324f78f6775fbfbb491b45445afc41f59babfdfe))
* **agent:** every agent type can declare run parameters, and runs use them ([#10150](https://github.com/langwatch/langwatch/issues/10150)) ([ce24a1a](https://github.com/langwatch/langwatch/commit/ce24a1aa4317bd17e21472d63cfb7ee7418dc0cd))
* **auth:** operators ban sign-up email domains at runtime, by hand or through an approved agent ([#10253](https://github.com/langwatch/langwatch/issues/10253)) ([1b9acb1](https://github.com/langwatch/langwatch/commit/1b9acb1f6aa093559760ebc791633269a6548e16))
* **evaluation:** run the PII evaluator and guardrail on the LangWatch PII model ([#10239](https://github.com/langwatch/langwatch/issues/10239)) ([373e7fa](https://github.com/langwatch/langwatch/commit/373e7faade12eb903feb6cc072804906c36b1b4a))
* **experiments:** opt-in CI gate on evaluator failures; TS run() sends every input ([#9501](https://github.com/langwatch/langwatch/issues/9501)) ([eff2dac](https://github.com/langwatch/langwatch/commit/eff2dac43c18163cd5fac4f3cf850a55d9587d8c))
* **governance:** agent kill switch to stop agents on Databricks, Bedrock and the gateway, with approval and restore ([#9628](https://github.com/langwatch/langwatch/issues/9628)) ([857cc0d](https://github.com/langwatch/langwatch/commit/857cc0dc254c2cc7e1a1bd0096e753086a53648c))
* **governance:** discover agents on AWS, Google Cloud and ARD registries with shadow and dormant posture ([#9635](https://github.com/langwatch/langwatch/issues/9635)) ([46094f6](https://github.com/langwatch/langwatch/commit/46094f64f06b17f5de3b475af769140260e3a09c))
* **governance:** ingest OCSF AI events from AWS Security Lake ([#9638](https://github.com/langwatch/langwatch/issues/9638)) ([0db90c2](https://github.com/langwatch/langwatch/commit/0db90c242a639ef1adaf89148e816950a430a5c8))
* **langy:** measured changes, CI as the lab, traces always found, and a judge that reads long traces ([#9536](https://github.com/langwatch/langwatch/issues/9536)) ([a697ebd](https://github.com/langwatch/langwatch/commit/a697ebdf2403dc0aad86e3240fa7e00620d2395d))
* **model-provider:** organization-level provider writes over REST and the CLI ([#10311](https://github.com/langwatch/langwatch/issues/10311)) ([10b0bce](https://github.com/langwatch/langwatch/commit/10b0bce8ba2f85b0466b106bd86a2c4af4a6dd54))
* **model-provider:** say when each provider was last saved ([#10334](https://github.com/langwatch/langwatch/issues/10334)) ([d879cce](https://github.com/langwatch/langwatch/commit/d879ccec15a6bb8030fd2ef8a5835aa865269e2a))
* **organization:** one account per inbox, with an Ops exemption list ([#10317](https://github.com/langwatch/langwatch/issues/10317)) ([e9e205a](https://github.com/langwatch/langwatch/commit/e9e205a6417f3b1eebd8c86dd4771e7ae0964a04))
* **scenario:** add the Scenario Agent Connector agent type, runner only, behind a flag (ADR-194 phase 1) ([#9274](https://github.com/langwatch/langwatch/issues/9274)) ([bcb2d33](https://github.com/langwatch/langwatch/commit/bcb2d332e08518d843f674f613453b654b91c470))
* **scenario:** fixture parameters, connector released, test data docs ([#10248](https://github.com/langwatch/langwatch/issues/10248)) ([b62799d](https://github.com/langwatch/langwatch/commit/b62799de093107315b40d1e090d928c1895dbcad))
* **scenario:** return setup and teardown hook results on the run REST response ([#10148](https://github.com/langwatch/langwatch/issues/10148)) ([11617a4](https://github.com/langwatch/langwatch/commit/11617a43c0101e8c76e438407cfe097872c7b578))
* **staff-access:** an approved agent sets one feature flag rule ([#10322](https://github.com/langwatch/langwatch/issues/10322)) ([1b9af8a](https://github.com/langwatch/langwatch/commit/1b9af8aaf6fd3e71d7bc1221a95c525ee7ccec0a))
* **staff-access:** copy an organization's projects into another organization ([#9538](https://github.com/langwatch/langwatch/issues/9538)) ([7abf0c5](https://github.com/langwatch/langwatch/commit/7abf0c5335e079eec12250f52aca603df516fb25))
* **staff-access:** passkey-approved one-hour agent access for operators ([#9267](https://github.com/langwatch/langwatch/issues/9267)) ([26bb2bf](https://github.com/langwatch/langwatch/commit/26bb2bffbd7b03f91b7e4205d058aba307317a02))
* **staff-access:** time-boxed operator lease for account and sign-up actions ([#10279](https://github.com/langwatch/langwatch/issues/10279)) ([608b3f3](https://github.com/langwatch/langwatch/commit/608b3f35c0cd5287b1f0d8bad4e4d3fdd5d5c47f))
* **trace:** archive traces and delete them forever (GDPR) ([#10271](https://github.com/langwatch/langwatch/issues/10271)) ([7bd5178](https://github.com/langwatch/langwatch/commit/7bd5178738841720edb2a8b07fa1051f26b912ea))


### Bug Fixes

* **analytics:** widgets bucket and label time on the reader's clock ([#9963](https://github.com/langwatch/langwatch/issues/9963)) ([44a1dff](https://github.com/langwatch/langwatch/commit/44a1dff4f1d0bd0eed5cb98e0a7dc8339cee41f6))
* **auth:** review follow-ups for operator-banned email domains ([#10269](https://github.com/langwatch/langwatch/issues/10269)) ([35ec8f5](https://github.com/langwatch/langwatch/commit/35ec8f555a1874f5e27d1729c2fe93e73d44f35e))
* **coding-agent:** a Claude Code trace's conversation is its session, and a launcher can declare one session for all its runs ([#9758](https://github.com/langwatch/langwatch/issues/9758)) ([a4bda03](https://github.com/langwatch/langwatch/commit/a4bda03c3bd2933cadfa177d1bb142c20bdcae1b))
* **dashboards:** widgets and graphs created without a size land readable; /api/graphs takes the grid's bounds ([#9737](https://github.com/langwatch/langwatch/issues/9737)) ([88d08a7](https://github.com/langwatch/langwatch/commit/88d08a739420c0d1c47f279d1087746f7fb3dddb))
* **evaluations:** keep a slow judge alive past the 100 s edge proxy, retry a fast failure once ([#10223](https://github.com/langwatch/langwatch/issues/10223)) ([5e13a2e](https://github.com/langwatch/langwatch/commit/5e13a2eaa3aa9965790062db754628ac48661d30))
* **gateway:** settle the A2A proxy review follow-ups ([#9824](https://github.com/langwatch/langwatch/issues/9824)) ([5714ee1](https://github.com/langwatch/langwatch/commit/5714ee1d46c4768290d8bb1f233542f22579dfdd))
* **governance:** follow-ups from the OCSF export review ([#9678](https://github.com/langwatch/langwatch/issues/9678)) ([d887971](https://github.com/langwatch/langwatch/commit/d88797186ee12ee5cc71c5eaa169b89d4db0fc8c))
* **insight:** run daily insights on from langwatch boards ([#8815](https://github.com/langwatch/langwatch/issues/8815)) ([63f1b5b](https://github.com/langwatch/langwatch/commit/63f1b5b82bc1bf40dc191c85036e544b5e452c8f))
* **security:** bump soupsieve, opentelemetry-api and tornado, drop unused arize-phoenix ([#9895](https://github.com/langwatch/langwatch/issues/9895)) ([95c5195](https://github.com/langwatch/langwatch/commit/95c5195023d83cab52121fea0098d2ff8db6b0cc))
* **security:** fix 11 advisories (@trpc/server, litellm, go-chi, @hono/node-server, dompurify) ([#9838](https://github.com/langwatch/langwatch/issues/9838)) ([6ee78d8](https://github.com/langwatch/langwatch/commit/6ee78d8688903d39588b72888376a5fdfe8a43ae))
* **security:** raise uv floors for nltk, pyasn1, pypdf, filelock, dnspython and joserfc ([#9783](https://github.com/langwatch/langwatch/issues/9783)) ([0e3f51f](https://github.com/langwatch/langwatch/commit/0e3f51f4c40b0f3ac3dc6d2376bf6e91912c8baf))


### Miscellaneous

* **main:** release langwatch 3.31.0 ([#10004](https://github.com/langwatch/langwatch/issues/10004)) ([1edc0e5](https://github.com/langwatch/langwatch/commit/1edc0e59ff48ffe7704527abe0d741d21a45604c))

## [2.0.1](https://github.com/langwatch/langwatch/compare/python-sdk@v2.0.0...python-sdk@v2.0.1) (2026-11-19)


### Bug Fixes

* **user:** let any key bound to a project read its identity at /api/v1/me/project ([#9703](https://github.com/langwatch/langwatch/issues/9703)) ([33de8d5](https://github.com/langwatch/langwatch/commit/33de8d55d385b30e239931c48e539b8949e3c4d4))

## [2.0.0](https://github.com/langwatch/langwatch/compare/python-sdk@v1.4.0...python-sdk@v2.0.0) (2026-11-18)


### ⚠ BREAKING CHANGES

* **sdk:** client.dashboards and langwatch.dashboards now address the new Dashboards API, not the old Reports; use client.analyticsReports / langwatch.analytics_reports for those. MCP Reports tools are renamed platform_*_analytics_report(s).

### Features

* agent and evaluator versioning with deploy labels, plus experiment and dependency fixes ([#9124](https://github.com/langwatch/langwatch/issues/9124)) ([ec774cb](https://github.com/langwatch/langwatch/commit/ec774cb12756a472d7260f6ed5e2292e324906cd))
* **braids:** show one project's matching spans in another project's traces ([#8946](https://github.com/langwatch/langwatch/issues/8946)) ([707db81](https://github.com/langwatch/langwatch/commit/707db81837e4d3a8205177469ffa231c19aceaa7))
* **coding-agent:** capture Grok CLI sessions through its native OpenTelemetry ([#9224](https://github.com/langwatch/langwatch/issues/9224)) ([34c0f70](https://github.com/langwatch/langwatch/commit/34c0f700c4ff679717de20ad9bd15647631b8cec))
* **coding-agent:** copilot CLI and VS Code sessions become rows ([#8884](https://github.com/langwatch/langwatch/issues/8884)) ([e5c5e8c](https://github.com/langwatch/langwatch/commit/e5c5e8c3eb372ac02eed8ad7e5bd1810fc3c3be1))
* **coding-agent:** track pi as a natively instrumented coding agent ([#9203](https://github.com/langwatch/langwatch/issues/9203)) ([52eaa9e](https://github.com/langwatch/langwatch/commit/52eaa9e8f38533d84dfdde9896ac0edcd5cffb7a))
* **dashboard:** add REST create and delete for Dashboards boards ([#8896](https://github.com/langwatch/langwatch/issues/8896)) ([fbc1469](https://github.com/langwatch/langwatch/commit/fbc1469027d6ef59c920243f63e2ebaf2264bcf8))
* **dashboards:** a per-dashboard Langy traces setting ([#9099](https://github.com/langwatch/langwatch/issues/9099)) ([821b467](https://github.com/langwatch/langwatch/commit/821b467e8a628e599951b42d3c871f0db454efd8))
* **dashboards:** per-widget "Langy traces" setting in the query editor ([#9137](https://github.com/langwatch/langwatch/issues/9137)) ([5e82c1e](https://github.com/langwatch/langwatch/commit/5e82c1ebc1d2dbfda817cf175f3aba62e485a0d8))
* **dashboards:** widget queries take sources and projects as params ([#9171](https://github.com/langwatch/langwatch/issues/9171)) ([af5a9c3](https://github.com/langwatch/langwatch/commit/af5a9c342951371a1cf547188cff78f9cd50bcc1))
* **dataset:** create a dataset with its rows in one call and upsert rows by a key column ([#9502](https://github.com/langwatch/langwatch/issues/9502)) ([0c843e2](https://github.com/langwatch/langwatch/commit/0c843e262e0768eb393611a3d4ba52d499925dd6))
* **dataset:** dataset version history with autosave, compare, restore, retention and run pinning ([#9121](https://github.com/langwatch/langwatch/issues/9121)) ([f50c6f0](https://github.com/langwatch/langwatch/commit/f50c6f0c999e9e1cadf7173db0e87b9d3f1108de))
* **docs:** add a lightweight static docs app ([#8563](https://github.com/langwatch/langwatch/issues/8563)) ([395ed9c](https://github.com/langwatch/langwatch/commit/395ed9c2ce9de4f25497a3b90092a1e647018ac6))
* **experiment:** accept a per-run concurrency on the experiment run API ([#9023](https://github.com/langwatch/langwatch/issues/9023)) ([640d0f6](https://github.com/langwatch/langwatch/commit/640d0f6e21afd19e46eaed9312d4c04c121b9a4b))
* **experiments:** show the agent version a label resolved to and the concurrency each run used ([#9449](https://github.com/langwatch/langwatch/issues/9449)) ([cbabd19](https://github.com/langwatch/langwatch/commit/cbabd1909c3a20e3cd8ad25c8817294d3d990f9f))
* **governance:** agent registry with ARD v0.91 view, change feed and webhooks ([#9559](https://github.com/langwatch/langwatch/issues/9559)) ([7734ea6](https://github.com/langwatch/langwatch/commit/7734ea6bf5375a0dea12550edd00727a97772e9c))
* **governance:** export, push and ingest OCSF 1.9 events for SIEMs ([#9624](https://github.com/langwatch/langwatch/issues/9624)) ([955477f](https://github.com/langwatch/langwatch/commit/955477f1936c3600b3d0880b2bf8f75b91a3a83f))
* **model-provider:** instant evals decision model column with own-key decision models ([#8935](https://github.com/langwatch/langwatch/issues/8935)) ([9b022a5](https://github.com/langwatch/langwatch/commit/9b022a535f304bee38bca86530cc901b03731baa))
* **monitor:** pause a monitor whose evaluations mostly fail ([#9040](https://github.com/langwatch/langwatch/issues/9040)) ([fcbd9ed](https://github.com/langwatch/langwatch/commit/fcbd9edabbfa2fd9b3a4c142c678298a846e184d))
* **organization:** seat requests over the limit, IdP refusal screens and a Billing role ([#9391](https://github.com/langwatch/langwatch/issues/9391)) ([0805d4e](https://github.com/langwatch/langwatch/commit/0805d4ee7d7ca66f10740a417176c7261c9c3e38))
* **scenario:** red team scenario kind, suite templates and the OWASP LLM Top 10 2025 pack (phase 1) ([#9640](https://github.com/langwatch/langwatch/issues/9640)) ([52abff0](https://github.com/langwatch/langwatch/commit/52abff019b506f987e3acd481a8585fff7909c4e))
* **sdk:** one product per dashboards path; dashboards means the new product everywhere ([#9089](https://github.com/langwatch/langwatch/issues/9089)) ([552534d](https://github.com/langwatch/langwatch/commit/552534d24487441ac5395d91c1af69ed072a0c00))
* **sdks:** send traces as gzipped OTLP/protobuf by default in every SDK ([#8592](https://github.com/langwatch/langwatch/issues/8592)) ([206c830](https://github.com/langwatch/langwatch/commit/206c830dc5653660348004fb10a267cc9d13e7b2))
* **server:** npx downloads a prebuilt app; evaluations retry while the evaluator is down ([#8845](https://github.com/langwatch/langwatch/issues/8845)) ([6e44487](https://github.com/langwatch/langwatch/commit/6e444878b00756e6d31e3d6cb36611b80920234c))
* settings and docs polish, typed API playground, scoped docs playground sessions ([#9568](https://github.com/langwatch/langwatch/issues/9568)) ([a9f6428](https://github.com/langwatch/langwatch/commit/a9f6428693244ac519c67dd6b8ab86272e794b30))


### Bug Fixes

* **agents,experiment:** agent edits refresh without reload, plus experiment workbench fixes ([#9290](https://github.com/langwatch/langwatch/issues/9290)) ([c4e344c](https://github.com/langwatch/langwatch/commit/c4e344ce7ffb073ee7e0933322340d60288e2025))
* **billing:** let every organization member start a paid subscription ([#9370](https://github.com/langwatch/langwatch/issues/9370)) ([56f6a10](https://github.com/langwatch/langwatch/commit/56f6a106451981e4d36dbbe831a33d37af034c1a))
* bound includeSpans trace search pages, and a round of error hygiene ([#8979](https://github.com/langwatch/langwatch/issues/8979)) ([ce120ab](https://github.com/langwatch/langwatch/commit/ce120ab2cedf7aa1db42655422145ffad1b303c3))
* combine seven open fixes (group-queue, eventing, ingest 4xx, ClickHouse cost, Vitest cache, ECR inputs, Python 3.11) ([#9453](https://github.com/langwatch/langwatch/issues/9453)) ([6e78f33](https://github.com/langwatch/langwatch/commit/6e78f330fa924ce55592837893997fb90b948ebb))
* **deps:** raise authlib, litellm and dnspython for today's advisories ([#9120](https://github.com/langwatch/langwatch/issues/9120)) ([828259f](https://github.com/langwatch/langwatch/commit/828259f92eafec9a0d4e1c5ffecab87e4abd2257))
* **evaluator:** create custom code and workflow evaluators through the public API ([#9504](https://github.com/langwatch/langwatch/issues/9504)) ([2e36264](https://github.com/langwatch/langwatch/commit/2e36264f098b5cfdaf15f732c85ccf00b444233a))
* **langevals:** judges reach a verdict on gpt-6 reasoning models ([#9102](https://github.com/langwatch/langwatch/issues/9102)) ([d7b6238](https://github.com/langwatch/langwatch/commit/d7b623874e55e0b6af4d81ce9671114d54dfb2cc))
* **python-sdk:** cap python-liquid below 3 so a fresh install imports ([#9606](https://github.com/langwatch/langwatch/issues/9606)) ([ceff869](https://github.com/langwatch/langwatch/commit/ceff86982949e0c29f4931834116982cfed008e8))
* **security:** close 148 of 150 alerts across the python locks ([#7634](https://github.com/langwatch/langwatch/issues/7634)) ([c0837d1](https://github.com/langwatch/langwatch/commit/c0837d164d28f15ba179fc6f1c1f0516be32cfa3))
* **security:** close the nine alerts raised on 2026-10-22 ([#8982](https://github.com/langwatch/langwatch/issues/8982)) ([7eca2c2](https://github.com/langwatch/langwatch/commit/7eca2c24ccba4b38a1636048ea18801a2fd1d2b1))
* **trace:** a span's own attributes never break its read on a request-param name ([#9179](https://github.com/langwatch/langwatch/issues/9179)) ([d8adba2](https://github.com/langwatch/langwatch/commit/d8adba263b07692e61b5621527d5ade34d019894))

## [1.4.0](https://github.com/langwatch/langwatch/compare/python-sdk@v1.3.1...python-sdk@v1.4.0) (2026-09-06)

### Features

- **agent-testing:** suite fields and evaluators on scenario runs ([#7867](https://github.com/langwatch/langwatch/issues/7867)) ([0bcf01e](https://github.com/langwatch/langwatch/commit/0bcf01edb3d8cc36aa62cd48e6ee147a7b01b45b))

### Bug Fixes

- **python-sdk:** give ConnectedAgent the scenario agent role ([#7871](https://github.com/langwatch/langwatch/issues/7871)) ([ddcf2e8](https://github.com/langwatch/langwatch/commit/ddcf2e8e673aaf2def5780d70bf9d08791c91f2e))
- **python-sdk:** only fall back on a missing scenario package ([#7876](https://github.com/langwatch/langwatch/issues/7876)) ([7b67528](https://github.com/langwatch/langwatch/commit/7b6752831d0990528464d1bed93abb73645bda71))
- **sdks:** one HTTP client per SDK, redirects followed only for an http to https upgrade ([#7906](https://github.com/langwatch/langwatch/issues/7906)) ([5301cb0](https://github.com/langwatch/langwatch/commit/5301cb0a60f2ea4f1726673ef92c521a2e4d67e1))

### Documentation

- **improve-your-agent:** follow-ups: plain connected target, native GEPA tracking, writing-rules sweep ([#7897](https://github.com/langwatch/langwatch/issues/7897)) ([a710273](https://github.com/langwatch/langwatch/commit/a7102738c0f13b9c8dd8152c3b947d72f4b604c4))
- **improve-your-agent:** the agent improvement loop and the optimization guides ([#7868](https://github.com/langwatch/langwatch/issues/7868)) ([c96d20f](https://github.com/langwatch/langwatch/commit/c96d20f35b9644a84e2345a4e98e8e810b87e936))

## [1.3.1](https://github.com/langwatch/langwatch/compare/python-sdk@v1.3.0...python-sdk@v1.3.1) (2026-09-01)

### Bug Fixes

- **agents:** a finished connected-agent run reaches its verdict, and the transcript stays whole ([#7696](https://github.com/langwatch/langwatch/issues/7696)) ([4f7b665](https://github.com/langwatch/langwatch/commit/4f7b665623e1e453e8f505c259f2351bd074ad72))
- **python-sdk:** read the rejected field out of the REST refusal envelope ([#7684](https://github.com/langwatch/langwatch/issues/7684)) ([730f161](https://github.com/langwatch/langwatch/commit/730f161e73e0da2c5fb2aa31cc788d39edaadc6f))

### Documentation

- **agent-testing:** connect from a function beside your service startup ([#7698](https://github.com/langwatch/langwatch/issues/7698)) ([60e7d4c](https://github.com/langwatch/langwatch/commit/60e7d4cedd0b0d70ed271891b24b507a0258a05e))

## [1.3.0](https://github.com/langwatch/langwatch/compare/python-sdk@v1.2.1...python-sdk@v1.3.0) (2026-08-31)

### Features

- **agent-cache:** take a name with a claim, so one row does the work ([#7596](https://github.com/langwatch/langwatch/issues/7596)) ([6dfa6d7](https://github.com/langwatch/langwatch/commit/6dfa6d74c824ae5e04bb97196e33911940861cb0))
- **agent-testing:** compare agents in one run ([#7654](https://github.com/langwatch/langwatch/issues/7654)) ([3e73916](https://github.com/langwatch/langwatch/commit/3e7391698f5e9b1cac2f8c5f0d0cacc9dec4d02a))
- **agent-testing:** v2 polish round 6 ([#7590](https://github.com/langwatch/langwatch/issues/7590)) ([1f9efad](https://github.com/langwatch/langwatch/commit/1f9efad30ab94e86d00f57ea478bf0685b437f23))
- **agents:** connected agents, a decorated function is a simulation target ([#7655](https://github.com/langwatch/langwatch/issues/7655)) ([56922c0](https://github.com/langwatch/langwatch/commit/56922c0ee429bd5a38717960c09ede0d1905c0c3))

### Bug Fixes

- optional legacy answer fields, one vocabulary for test suites and run plans, and named targets for runs from code ([#7638](https://github.com/langwatch/langwatch/issues/7638)) ([6fd37f3](https://github.com/langwatch/langwatch/commit/6fd37f30428c9fc468230fa9e4a79e3dee8cc58f))
- **python-sdk:** the agent cache takes a dict or list, and a refusal names the field ([#7641](https://github.com/langwatch/langwatch/issues/7641)) ([78e1cd7](https://github.com/langwatch/langwatch/commit/78e1cd7efd068ddd3c94d7eb8e713d574558fc33))
- **scenarios:** fix the seven defects found while dogfooding a customer onboarding demo ([#7271](https://github.com/langwatch/langwatch/issues/7271)) ([7eeac5b](https://github.com/langwatch/langwatch/commit/7eeac5ba6809ed217ce3179d0a1fbb7656f2db52))

## [1.2.1](https://github.com/langwatch/langwatch/compare/python-sdk@v1.2.0...python-sdk@v1.2.1) (2026-08-26)

### ⚠ BREAKING CHANGES

- **spend:** POST /api/gateway/v1/virtual-keys refuses an organization- or team-scoped key, and a key scoped to more than one project, when it does not carry trace_project_id and the organization has projects to choose from. Send trace_project_id, or scope the key to exactly one project. Existing keys are unaffected until they are next edited.

### Features

- **agent-cache:** a code agent logs in once for a whole run ([#7545](https://github.com/langwatch/langwatch/issues/7545)) ([52bedc0](https://github.com/langwatch/langwatch/commit/52bedc0bb7d23fd8cd72efc2207edf6172096083))
- **gateway:** view traces from a virtual key, and teams/projects management in both SDKs ([#6807](https://github.com/langwatch/langwatch/issues/6807)) ([2c55fe3](https://github.com/langwatch/langwatch/commit/2c55fe30ee1dbd89fd2877cede5af645fe49889e))
- **scenarios:** scenario run parameters and http secret references ([#6906](https://github.com/langwatch/langwatch/issues/6906)) ([a21b7a1](https://github.com/langwatch/langwatch/commit/a21b7a15f0a98e6a5a4754eea0b8a33729561d24))
- **scenarios:** secret run parameters and a truthful batch completion signal ([#7397](https://github.com/langwatch/langwatch/issues/7397)) ([ab564c0](https://github.com/langwatch/langwatch/commit/ab564c0e01afefeebe1864e2990d0c9afebfe806))
- **sdk:** judge n-way target comparisons from the experiment SDKs ([#6863](https://github.com/langwatch/langwatch/issues/6863)) ([9c34d3c](https://github.com/langwatch/langwatch/commit/9c34d3c37418ecf6d29b0e521d66fca0661a45d8))
- **spend:** one filter vocabulary on both reads, and a grouping that refuses to lie ([#6656](https://github.com/langwatch/langwatch/issues/6656)) ([dd3be46](https://github.com/langwatch/langwatch/commit/dd3be46de9aa70d40f256b26a4ee49a1ec753e53))

### Bug Fixes

- **clickhouse:** three audit defects — dropped EventVersion, decimal money sums, unbounded events read ([#6627](https://github.com/langwatch/langwatch/issues/6627)) ([984dd6d](https://github.com/langwatch/langwatch/commit/984dd6d3dddef5d053a99698544d6422feebbf23))
- **python-sdk:** a refused call keeps the platform's own explanation ([#6837](https://github.com/langwatch/langwatch/issues/6837)) ([2576dbd](https://github.com/langwatch/langwatch/commit/2576dbd96617f44c6bf2945e65c360ec54425c55))
- **python-sdk:** send X-Project-Id for keys that cannot name their own project ([#7138](https://github.com/langwatch/langwatch/issues/7138)) ([231c57d](https://github.com/langwatch/langwatch/commit/231c57dae98ee6ecb6293e33af6e8d7794fc0576))
- **sdks/python:** migrate haystack examples to the 3.x chat API ([#7300](https://github.com/langwatch/langwatch/issues/7300)) ([2102e57](https://github.com/langwatch/langwatch/commit/2102e57dfb726c845c6ea5ee31076901d515b68e))
- **traces:** reject pageOffset, and pin the updated-axis scroll to a snapshot ([#6812](https://github.com/langwatch/langwatch/issues/6812)) ([e490008](https://github.com/langwatch/langwatch/commit/e49000891dbd58fe0e033230dfc83c380e1b1615))

### Miscellaneous

- **deps-dev:** bump haystack-ai from 2.30.2 to 3.0.0 in /sdks/python ([#6538](https://github.com/langwatch/langwatch/issues/6538)) ([4547ab7](https://github.com/langwatch/langwatch/commit/4547ab735a8602ea2adc4788ed25991773b20f11))
- **deps-dev:** bump langchain from 1.3.14 to 1.3.15 in /sdks/python in the langchain group ([#7290](https://github.com/langwatch/langwatch/issues/7290)) ([fdf42e8](https://github.com/langwatch/langwatch/commit/fdf42e8f7b9c7e16ce04e80e5a01eefbf17624a9))
- **deps-dev:** bump langchain-openai from 1.4.2 to 1.4.3 in /sdks/python in the langchain group ([#7223](https://github.com/langwatch/langwatch/issues/7223)) ([c9cc6f8](https://github.com/langwatch/langwatch/commit/c9cc6f8b1ee4fe85a287eb348aa54bb0be66e0fd))
- **deps-dev:** bump litellm from 1.96.0 to 1.96.2 in /sdks/python in the minor-and-patch group across 1 directory ([#7295](https://github.com/langwatch/langwatch/issues/7295)) ([40168ab](https://github.com/langwatch/langwatch/commit/40168abd6707ab550eb403b981efe03371cf2b86))
- **deps-dev:** bump openai from 2.53.0 to 2.54.0 in /sdks/python in the minor-and-patch group across 1 directory ([#7270](https://github.com/langwatch/langwatch/issues/7270)) ([738d8d0](https://github.com/langwatch/langwatch/commit/738d8d0dcc9a908ca496746947868f947ec88ffe))
- **deps-dev:** bump pytest-asyncio from 0.21.2 to 1.4.0 in /sdks/python ([#6539](https://github.com/langwatch/langwatch/issues/6539)) ([1c42334](https://github.com/langwatch/langwatch/commit/1c42334dbf44ae4effec385e4f81dbd6515319f9))
- **deps-dev:** bump the minor-and-patch group in /sdks/python with 2 updates ([#7292](https://github.com/langwatch/langwatch/issues/7292)) ([428c03e](https://github.com/langwatch/langwatch/commit/428c03ed824a74084ee35c7958fbd886ad199f3c))
- **deps-dev:** bump the minor-and-patch group in /sdks/python with 3 updates ([#7249](https://github.com/langwatch/langwatch/issues/7249)) ([9fe3451](https://github.com/langwatch/langwatch/commit/9fe34516ffa596b71807396031c68932e8d6691f))
- **deps-dev:** update black requirement from &gt;=26.3.1 to &gt;=26.5.1 in /mcp/typescript ([#7232](https://github.com/langwatch/langwatch/issues/7232)) ([1444629](https://github.com/langwatch/langwatch/commit/14446291f6eafddd99463e7ee83288653ba62346))
- **deps-dev:** update cloudpickle requirement from &gt;=3.1.1 to &gt;=3.1.2 in /mcp/typescript ([#7209](https://github.com/langwatch/langwatch/issues/7209)) ([bc02a83](https://github.com/langwatch/langwatch/commit/bc02a8309ad0f69ce350557b35c1bc7d9ea1777b))
- **deps-dev:** update dspy-ai requirement from &lt;4,&gt;=3.0.3 to &gt;=3.3.0,&lt;4 in /mcp/typescript ([#7225](https://github.com/langwatch/langwatch/issues/7225)) ([81f1590](https://github.com/langwatch/langwatch/commit/81f1590cc08af237d6b6b4fbb81e814ebddbb893))
- **deps-dev:** update faiss-cpu requirement from &lt;2.0.0,&gt;=1.8.0 to &gt;=1.15.0,&lt;2.0.0 in /mcp/typescript ([#7227](https://github.com/langwatch/langwatch/issues/7227)) ([80b6ae4](https://github.com/langwatch/langwatch/commit/80b6ae45742964508f0a5b44015b433c4887ee19))
- **deps-dev:** update fastapi requirement from &gt;=0.115.12 to &gt;=0.141.1 in /mcp/typescript ([#7226](https://github.com/langwatch/langwatch/issues/7226)) ([62b3bbf](https://github.com/langwatch/langwatch/commit/62b3bbf4bee00c51316c1e06b3c67788013d8bdb))
- **deps-dev:** update fonttools requirement from &gt;=4.62.0 to &gt;=4.63.0 in /mcp/typescript ([#7235](https://github.com/langwatch/langwatch/issues/7235)) ([573fc99](https://github.com/langwatch/langwatch/commit/573fc997c07fbbfbe1dc71acb78635c2c329497c))
- **deps-dev:** update haystack-ai requirement from &lt;4.0.0,&gt;=2.13.2 to &gt;=3.0.0,&lt;4.0.0 in /mcp/typescript ([#7248](https://github.com/langwatch/langwatch/issues/7248)) ([72df892](https://github.com/langwatch/langwatch/commit/72df892f20134b0a335f3783ef9caa26141888f7))
- **deps-dev:** update json-repair requirement from &gt;=0.42.0 to &gt;=0.63.0 in /mcp/typescript ([#7247](https://github.com/langwatch/langwatch/issues/7247)) ([6376930](https://github.com/langwatch/langwatch/commit/6376930151c7d995264c6e1480c08091ecd5830d))
- **deps-dev:** update jupyter requirement from &lt;2.0.0,&gt;=1.0.0 to &gt;=1.1.1,&lt;2.0.0 in /mcp/typescript ([#7243](https://github.com/langwatch/langwatch/issues/7243)) ([7f39887](https://github.com/langwatch/langwatch/commit/7f3988779cc72824bbe3dc5b30c4f0ffbb5bab1c))
- **deps-dev:** update jupyterlab requirement from &gt;=4.5.6 to &gt;=4.6.3 in /mcp/typescript ([#7242](https://github.com/langwatch/langwatch/issues/7242)) ([d714c43](https://github.com/langwatch/langwatch/commit/d714c436982dbda46ce714a4664fa6eb10e47122))
- **deps-dev:** update langchain-community requirement from &lt;1.0.0,&gt;=0.3.0 to &gt;=0.4.2,&lt;1.0.0 in /mcp/typescript ([#7222](https://github.com/langwatch/langwatch/issues/7222)) ([d63a5a8](https://github.com/langwatch/langwatch/commit/d63a5a85e6124030729111f98a4de516f10162bf))
- **deps-dev:** update langchain-openai requirement from &lt;2.0.0,&gt;=1.1.14 to &gt;=1.4.3,&lt;2.0.0 in /mcp/typescript ([#7218](https://github.com/langwatch/langwatch/issues/7218)) ([d62efb1](https://github.com/langwatch/langwatch/commit/d62efb14d5cdaf9345a213f86f21804d00890833))
- **deps-dev:** update langsmith requirement from &gt;=0.8.0 to &gt;=0.10.18 in /mcp/typescript ([#7230](https://github.com/langwatch/langwatch/issues/7230)) ([f0e1d71](https://github.com/langwatch/langwatch/commit/f0e1d717a416e45f916bd2f777abb5c26598a4d4))
- **deps-dev:** update nltk requirement from &gt;=3.9.4 to &gt;=3.10.2 in /mcp/typescript ([#7215](https://github.com/langwatch/langwatch/issues/7215)) ([61e9f51](https://github.com/langwatch/langwatch/commit/61e9f515d026cc71f48bffe56f0debff5621f741))
- **deps-dev:** update openinference-instrumentation-dspy requirement from &lt;0.2.0,&gt;=0.1.23 to &gt;=0.1.39,&lt;0.2.0 in /mcp/typescript ([#7224](https://github.com/langwatch/langwatch/issues/7224)) ([2926e6e](https://github.com/langwatch/langwatch/commit/2926e6efc2aa44faf231c8ed87d26f9f4e588523))
- **deps-dev:** update openinference-instrumentation-litellm requirement from &gt;=0.1.19 to &gt;=0.1.36 in /mcp/typescript ([#7250](https://github.com/langwatch/langwatch/issues/7250)) ([8e55d60](https://github.com/langwatch/langwatch/commit/8e55d60f32982070202c61ef53886fb22a74f931))
- **deps-dev:** update opentelemetry-instrumentation-fastapi requirement from &gt;=0.53b1 to &gt;=0.65b0 in /mcp/typescript ([#7228](https://github.com/langwatch/langwatch/issues/7228)) ([7a17c8e](https://github.com/langwatch/langwatch/commit/7a17c8edc72629b1500f2f5ee02e398d874d0cb0))
- **deps-dev:** update opentelemetry-instrumentation-langchain requirement from &gt;=0.40.4 to &gt;=0.62.3 in /mcp/typescript ([#7241](https://github.com/langwatch/langwatch/issues/7241)) ([d779795](https://github.com/langwatch/langwatch/commit/d7797954d2099355c3f342cc7a2d580e81926ab0))
- **deps-dev:** update pypdf requirement from &gt;=6.8.0 to &gt;=6.15.0 in /mcp/typescript ([#7213](https://github.com/langwatch/langwatch/issues/7213)) ([f5160d6](https://github.com/langwatch/langwatch/commit/f5160d686e0d488afc4e6da02e58fc7e973272c2))
- **deps-dev:** update pytest requirement from &lt;10.0.0,&gt;=7.4.2 to &gt;=9.1.1,&lt;10.0.0 in /mcp/typescript ([#7211](https://github.com/langwatch/langwatch/issues/7211)) ([d30d016](https://github.com/langwatch/langwatch/commit/d30d0165f77dbd035e25c3fe2ae93ac23d438378))
- **deps-dev:** update pytest-asyncio requirement from &lt;1.5.0,&gt;=0.21.1 to &gt;=1.4.0,&lt;1.5.0 in /mcp/typescript ([#7231](https://github.com/langwatch/langwatch/issues/7231)) ([752f2f9](https://github.com/langwatch/langwatch/commit/752f2f9e638b5ea98bf6d2d7a4cfc58a67dde7d1))
- **deps-dev:** update strands-agents[otel] requirement from &lt;2.0.0,&gt;=1.14.0 to &gt;=1.51.0,&lt;2.0.0 in /mcp/typescript ([#7246](https://github.com/langwatch/langwatch/issues/7246)) ([fd972d9](https://github.com/langwatch/langwatch/commit/fd972d99251385b4dcd16e72a8a444cd4483944b))
- **deps-dev:** update streamlit requirement from &lt;2.0.0,&gt;=1.37.1 to &gt;=1.61.1,&lt;2.0.0 in /mcp/typescript ([#7233](https://github.com/langwatch/langwatch/issues/7233)) ([042aa3a](https://github.com/langwatch/langwatch/commit/042aa3aa875389929d85cd0896d04ae57490ca43))
- **deps:** bump attrs from 25.3.0 to 26.1.0 in /mcp/typescript ([#7234](https://github.com/langwatch/langwatch/issues/7234)) ([040afbd](https://github.com/langwatch/langwatch/commit/040afbd9d4292d6ae0ef1da958137e7a32873fc3))
- **deps:** bump coolname from 2.2.0 to 5.0.0 in /mcp/typescript ([#7240](https://github.com/langwatch/langwatch/issues/7240)) ([0b7d6fa](https://github.com/langwatch/langwatch/commit/0b7d6fa30305ee1ca4d02b0a483593f0792a16dd))
- **deps:** bump cryptography from 48.0.1 to 50.0.0 in /sdks/python ([#6532](https://github.com/langwatch/langwatch/issues/6532)) ([46caee5](https://github.com/langwatch/langwatch/commit/46caee5e9065d6dab223a910832f8765243d00ad))
- **deps:** bump langchain-core from 1.5.3 to 1.5.4 in /sdks/python in the langchain group across 1 directory ([#7269](https://github.com/langwatch/langwatch/issues/7269)) ([97db684](https://github.com/langwatch/langwatch/commit/97db684407ce20ec7a24b57ed66a44b424ab86e0))
- **deps:** bump pi-heif from 1.1.0 to 1.3.0 in /sdks/python ([#6523](https://github.com/langwatch/langwatch/issues/6523)) ([f48fc19](https://github.com/langwatch/langwatch/commit/f48fc199d2398d0fff95bd66a2238cc08059dd89))
- **deps:** bump pillow from 12.2.0 to 12.3.0 in /sdks/python ([#6521](https://github.com/langwatch/langwatch/issues/6521)) ([881b2e2](https://github.com/langwatch/langwatch/commit/881b2e28f7053302027867dfb5f51fec534763dd))
- **deps:** bump pyasn1 from 0.6.3 to 0.6.4 in /sdks/python ([#6534](https://github.com/langwatch/langwatch/issues/6534)) ([1656cf9](https://github.com/langwatch/langwatch/commit/1656cf975d488d591d239c664489179099c92ac2))
- **deps:** bump setuptools from 80.9.0 to 83.0.0 in /sdks/python ([#6524](https://github.com/langwatch/langwatch/issues/6524)) ([3921078](https://github.com/langwatch/langwatch/commit/3921078237046d4365b4f76a5877b856ae67d120))
- **deps:** bump the langchain group across 1 directory with 3 updates ([#6888](https://github.com/langwatch/langwatch/issues/6888)) ([b71daf0](https://github.com/langwatch/langwatch/commit/b71daf0cdbfcb099e385c5971228422bc5d79490))
- **deps:** bump the minor-and-patch group across 1 directory with 16 updates ([#6873](https://github.com/langwatch/langwatch/issues/6873)) ([b8414ec](https://github.com/langwatch/langwatch/commit/b8414ec3c0aac75c132de1dbac8de397cb5451bc))
- **deps:** bump the minor-and-patch group in /mcp/typescript with 2 updates ([#7208](https://github.com/langwatch/langwatch/issues/7208)) ([8976b2f](https://github.com/langwatch/langwatch/commit/8976b2f420dc9b9eefd5584465b611b9064bf79e))
- **deps:** bump the minor-and-patch group in /sdks/python with 9 updates ([#7090](https://github.com/langwatch/langwatch/issues/7090)) ([cd0a93b](https://github.com/langwatch/langwatch/commit/cd0a93bd713d9fbb963119d2fcc9ba33a01011e3))
- **deps:** bump the opentelemetry group across 1 directory with 12 updates ([#7179](https://github.com/langwatch/langwatch/issues/7179)) ([f555c95](https://github.com/langwatch/langwatch/commit/f555c951f2e32faf36b6f2b0d86d2d43f1431f43))
- **deps:** update langchain-core requirement from &lt;2.0.0,&gt;=0.3.0 to &gt;=1.5.4,&lt;2.0.0 in /mcp/typescript ([#7239](https://github.com/langwatch/langwatch/issues/7239)) ([ed9ba32](https://github.com/langwatch/langwatch/commit/ed9ba32c4851339a45c3914eb28da8a2ffaf040a))
- **deps:** update ruff requirement from &gt;=0.11.1 to &gt;=0.16.2 in /mcp/typescript ([#7244](https://github.com/langwatch/langwatch/issues/7244)) ([5e33035](https://github.com/langwatch/langwatch/commit/5e33035b20bceb14c7c541d784c79d3817f35540))
- **release:** pin python-sdk at 1.2.1 ([#6767](https://github.com/langwatch/langwatch/issues/6767)) ([d91dc55](https://github.com/langwatch/langwatch/commit/d91dc550e9408e1b274948e922accd649955f93d))

## [1.2.0](https://github.com/langwatch/langwatch/compare/python-sdk@v1.1.0...python-sdk@v1.2.0) (2026-08-07)

### Features

- gateway billing follow-ups: anchored cycles, idempotency keys, one webhook pipeline, CodeQL, docs sweep ([#6511](https://github.com/langwatch/langwatch/issues/6511)) ([359f985](https://github.com/langwatch/langwatch/commit/359f985700bc7178ff4725108810b917c626af84))

## [1.1.0](https://github.com/langwatch/langwatch/compare/python-sdk@v1.0.0...python-sdk@v1.1.0) (2026-08-04)

### Features

- **gateway:** align the REST provisioning surface with the service layer, six-scope budgets with live spend, per-key spend read, CLI n-by-n ([#6268](https://github.com/langwatch/langwatch/issues/6268)) ([5459a31](https://github.com/langwatch/langwatch/commit/5459a31a0f82a1c2579c084322fbaf46f290c985))
- **gateway:** billing-grade spend pipeline, webhook endpoints platform, and the reconciliation surface ([#6395](https://github.com/langwatch/langwatch/issues/6395)) ([75ae272](https://github.com/langwatch/langwatch/commit/75ae272c4835f29c370a66691adb3e533aa113d8))

### Bug Fixes

- **sdk:** normalize the configured endpoint so a trailing slash stops 404ing ([#6509](https://github.com/langwatch/langwatch/issues/6509)) ([dc337b0](https://github.com/langwatch/langwatch/commit/dc337b0f8dd3edabda34b5e15a36fd547a8929fe))

## [1.0.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.26.0...python-sdk@v1.0.0) (2026-07-24)

### Features

- **evaluations:** unify workflow evaluation onto the evaluations-v3 pipeline ([#4946](https://github.com/langwatch/langwatch/issues/4946)) ([7a1919a](https://github.com/langwatch/langwatch/commit/7a1919a9055551fd20d970df3384ac0142f0bf83))
- **python-sdk:** graduate to 1.0.0 ([7b75be2](https://github.com/langwatch/langwatch/commit/7b75be2ca46525f0088e8d45d2582bfde7971bc7))
- **sdks:** 1.0 release prep, stable release channel and classifier ([#6116](https://github.com/langwatch/langwatch/issues/6116)) ([cd18c6b](https://github.com/langwatch/langwatch/commit/cd18c6bbe60ae4c1e3d540efacb49c169e252a24))
- separate experiments from online evaluations ([#5916](https://github.com/langwatch/langwatch/issues/5916)) ([27d66a6](https://github.com/langwatch/langwatch/commit/27d66a60f09b99477c2e139dff2dffa7ece8f144))

### Bug Fixes

- **errors:** the wire message is the code, on every transport ([#5984](https://github.com/langwatch/langwatch/issues/5984)) ([31ad81c](https://github.com/langwatch/langwatch/commit/31ad81c2bf1272ad412bf8af4b1a11342f35d020))
- **security:** bump jupyter-server to 2.20.0 (CVE-2026-44727 critical XSS) ([#5210](https://github.com/langwatch/langwatch/issues/5210)) ([d9d92a7](https://github.com/langwatch/langwatch/commit/d9d92a7e4d1a49fb11ce8bc984236790f2fe118f))
- **security:** move python-sdk examples to langchain-openai/text-splitters 1.x ([#5677](https://github.com/langwatch/langwatch/issues/5677)) ([294dd2d](https://github.com/langwatch/langwatch/commit/294dd2d2fdfe9f018cfce57fe542f9e1ca319d32))
- **security:** python-sdk transitive security floors (python-engineio, python-socketio) ([#5084](https://github.com/langwatch/langwatch/issues/5084)) ([dacf9ef](https://github.com/langwatch/langwatch/commit/dacf9ef399ccd49234a30ac3cc75e3069d27bee4))
- **security:** raise litellm to &gt;=1.84.0 in mcp-server and python-sdk (CRITICAL) ([#5230](https://github.com/langwatch/langwatch/issues/5230)) ([cb44747](https://github.com/langwatch/langwatch/commit/cb447477d21feb9448445505bbe088f4b54776dc))
- **security:** raise python-sdk bleach and onnx transitive floors ([#5542](https://github.com/langwatch/langwatch/issues/5542)) ([6abdc66](https://github.com/langwatch/langwatch/commit/6abdc6608ca8414a789e81e2b3c6f2aa42e03095))

### Miscellaneous

- **deps-dev:** bump anthropic from 0.112.0 to 0.113.0 in /python-sdk ([#5490](https://github.com/langwatch/langwatch/issues/5490)) ([03b12bd](https://github.com/langwatch/langwatch/commit/03b12bd27dba919eca3ea50f1de9ad03e8d9d062))
- **deps-dev:** bump anthropic from 0.36.2 to 0.112.0 in /python-sdk ([#5341](https://github.com/langwatch/langwatch/issues/5341)) ([4f6d1c4](https://github.com/langwatch/langwatch/commit/4f6d1c4002dd15ccbce7d7efd6b117f3786f61a4))
- **deps-dev:** bump black from 26.3.1 to 26.5.1 in /python-sdk ([#4324](https://github.com/langwatch/langwatch/issues/4324)) ([4c870fa](https://github.com/langwatch/langwatch/commit/4c870fa36e460d4e93638923b7dcda07648d8f01))
- **deps-dev:** bump cloudpickle from 3.1.1 to 3.1.2 in /python-sdk ([#4328](https://github.com/langwatch/langwatch/issues/4328)) ([fa6cc00](https://github.com/langwatch/langwatch/commit/fa6cc006271b66dced8758414c27b99a9e0f9b5a))
- **deps-dev:** bump dspy-ai from 3.0.3 to 3.2.1 in /python-sdk ([#4369](https://github.com/langwatch/langwatch/issues/4369)) ([b4997c7](https://github.com/langwatch/langwatch/commit/b4997c761e8aa9590a7c42a0f8db5fac6f78f912))
- **deps-dev:** bump faiss-cpu from 1.13.2 to 1.14.2 in /python-sdk ([#4491](https://github.com/langwatch/langwatch/issues/4491)) ([49ce0e2](https://github.com/langwatch/langwatch/commit/49ce0e2e1be33e02d64fed1002de08caff4584c3))
- **deps-dev:** bump faiss-cpu from 1.14.2 to 1.14.3 in /python-sdk ([#5054](https://github.com/langwatch/langwatch/issues/5054)) ([502f090](https://github.com/langwatch/langwatch/commit/502f09034080730dd5ef9c4fb6dbfe334edc72d1))
- **deps-dev:** bump fastapi from 0.135.1 to 0.136.3 in /python-sdk ([#4487](https://github.com/langwatch/langwatch/issues/4487)) ([c78f2fa](https://github.com/langwatch/langwatch/commit/c78f2fa3f5f3c6e414effd84d7e20ec9c59f76fd))
- **deps-dev:** bump fastapi from 0.136.3 to 0.138.1 in /python-sdk ([#5176](https://github.com/langwatch/langwatch/issues/5176)) ([7818d76](https://github.com/langwatch/langwatch/commit/7818d764c822392463aa61641526c387979c46be))
- **deps-dev:** bump fastapi from 0.138.1 to 0.138.2 in /python-sdk ([#5488](https://github.com/langwatch/langwatch/issues/5488)) ([04c3bfd](https://github.com/langwatch/langwatch/commit/04c3bfd314169c6d68268365cf35b7894044a086))
- **deps-dev:** bump fonttools from 4.62.1 to 4.63.0 in /python-sdk ([#4375](https://github.com/langwatch/langwatch/issues/4375)) ([86aa07a](https://github.com/langwatch/langwatch/commit/86aa07a16f8cedcf5acb644c707bde681a8a5ff4))
- **deps-dev:** bump haystack-ai from 2.16.1 to 2.30.1 in /python-sdk ([#4919](https://github.com/langwatch/langwatch/issues/4919)) ([87aaa6d](https://github.com/langwatch/langwatch/commit/87aaa6defd7f3c32f28f2603894953c1d8f61306))
- **deps-dev:** bump haystack-ai from 2.30.1 to 2.30.2 in /python-sdk ([#5137](https://github.com/langwatch/langwatch/issues/5137)) ([1cd36af](https://github.com/langwatch/langwatch/commit/1cd36af61d15be7e440efe1ce03744d0fc0c598a))
- **deps-dev:** bump json-repair from 0.57.1 to 0.61.0 in /python-sdk ([#5120](https://github.com/langwatch/langwatch/issues/5120)) ([bfa2f62](https://github.com/langwatch/langwatch/commit/bfa2f620a8c569c12c80560a392cd896cb04ff04))
- **deps-dev:** bump json-repair from 0.61.0 to 0.61.1 in /python-sdk ([#5485](https://github.com/langwatch/langwatch/issues/5485)) ([301aba4](https://github.com/langwatch/langwatch/commit/301aba4d3d910e4ec940724ecdb081b90e38a6cf))
- **deps-dev:** bump jupyterlab from 4.5.7 to 4.5.8 in /python-sdk ([#4843](https://github.com/langwatch/langwatch/issues/4843)) ([49fb3e2](https://github.com/langwatch/langwatch/commit/49fb3e203226599b0d56601ffd15053a07d3a698))
- **deps-dev:** bump jupyterlab from 4.5.8 to 4.6.0 in /python-sdk ([#5187](https://github.com/langwatch/langwatch/issues/5187)) ([f836db0](https://github.com/langwatch/langwatch/commit/f836db04df66e79674bf83cb1319c22a0693ab50))
- **deps-dev:** bump jupyterlab from 4.6.0 to 4.6.1 in /python-sdk ([#5484](https://github.com/langwatch/langwatch/issues/5484)) ([31e457a](https://github.com/langwatch/langwatch/commit/31e457a173c24d968d57704093812e6fd60522df))
- **deps-dev:** bump langchain from 1.0.3 to 1.3.11 in /python-sdk ([#5236](https://github.com/langwatch/langwatch/issues/5236)) ([d37cc7e](https://github.com/langwatch/langwatch/commit/d37cc7eeee61f505819423e9fee8195e510490bb))
- **deps-dev:** bump langchain-community from 0.3.31 to 0.4.2 in /python-sdk in the langchain group across 1 directory ([#5690](https://github.com/langwatch/langwatch/issues/5690)) ([9fa042f](https://github.com/langwatch/langwatch/commit/9fa042f43440a6ae9725f7f5da37beba6e598c13))
- **deps-dev:** bump langchain-google-vertexai from 3.2.3 to 3.2.4 in /python-sdk ([#4918](https://github.com/langwatch/langwatch/issues/4918)) ([3863509](https://github.com/langwatch/langwatch/commit/386350937e705868a0cbf7790ef7b1d5b46bf7f1))
- **deps-dev:** bump langgraph from 1.2.6 to 1.2.7 in /python-sdk ([#5487](https://github.com/langwatch/langwatch/issues/5487)) ([66e8756](https://github.com/langwatch/langwatch/commit/66e8756bf5fcf2cb4d9c9731abe62b4ae4f768ab))
- **deps-dev:** bump langsmith from 0.8.3 to 0.9.3 in /python-sdk ([#5262](https://github.com/langwatch/langwatch/issues/5262)) ([13e5649](https://github.com/langwatch/langwatch/commit/13e5649461a809e27c264ba869f59555d9d6c6e8))
- **deps-dev:** bump litellm from 1.89.3 to 1.89.4 in /python-sdk ([#5337](https://github.com/langwatch/langwatch/issues/5337)) ([d40d70e](https://github.com/langwatch/langwatch/commit/d40d70ef370fd6eb59bdac3acb6b15cfa9fa30eb))
- **deps-dev:** bump litellm from 1.89.4 to 1.90.0 in /python-sdk ([#5410](https://github.com/langwatch/langwatch/issues/5410)) ([fec4229](https://github.com/langwatch/langwatch/commit/fec4229789c16d498f1ba8d6c37f425fb12f7711))
- **deps-dev:** bump litellm from 1.90.0 to 1.90.1 in /python-sdk ([#5491](https://github.com/langwatch/langwatch/issues/5491)) ([46ef24f](https://github.com/langwatch/langwatch/commit/46ef24f63901e1d45d54065ac83287de43fc0ebc))
- **deps-dev:** bump openai from 2.43.0 to 2.44.0 in /python-sdk ([#5339](https://github.com/langwatch/langwatch/issues/5339)) ([49e665d](https://github.com/langwatch/langwatch/commit/49e665d138820dd1bba9549a72f428e4a36dff87))
- **deps-dev:** bump openinference-instrumentation-dspy from 0.1.33 to 0.1.37 in /python-sdk ([#4327](https://github.com/langwatch/langwatch/issues/4327)) ([9480f68](https://github.com/langwatch/langwatch/commit/9480f687dd1ab0833ec133072d4fab4623be3926))
- **deps-dev:** bump openinference-instrumentation-litellm from 0.1.24 to 0.1.34 in /python-sdk ([#4261](https://github.com/langwatch/langwatch/issues/4261)) ([b5c6a06](https://github.com/langwatch/langwatch/commit/b5c6a0690e87e5ef348aea5a43fb7c05a22f0915))
- **deps-dev:** bump opentelemetry-instrumentation-langchain from 0.60.0 to 0.61.0 in /python-sdk ([#4695](https://github.com/langwatch/langwatch/issues/4695)) ([a4d5ae3](https://github.com/langwatch/langwatch/commit/a4d5ae310dee467dea0f7a6288ac780972bf95f3))
- **deps-dev:** bump opentelemetry-instrumentation-langchain from 0.61.0 to 0.62.1 in /python-sdk ([#5414](https://github.com/langwatch/langwatch/issues/5414)) ([d48ad16](https://github.com/langwatch/langwatch/commit/d48ad16a5487b769e2f2d330a496cdb5b5bad74c))
- **deps-dev:** bump pandas from 2.3.1 to 2.3.3 in /python-sdk ([#4305](https://github.com/langwatch/langwatch/issues/4305)) ([7521d4a](https://github.com/langwatch/langwatch/commit/7521d4ae02dbdcfdf741ce7268e5939471e72bac))
- **deps-dev:** bump pydantic from 2.13.3 to 2.13.4 in /python-sdk ([#4366](https://github.com/langwatch/langwatch/issues/4366)) ([72bd966](https://github.com/langwatch/langwatch/commit/72bd9665b61e89c61e2ca8c1f82166c96eac444d))
- **deps-dev:** bump pypdf from 6.12.2 to 6.14.2 in /python-sdk ([#5267](https://github.com/langwatch/langwatch/issues/5267)) ([1a73697](https://github.com/langwatch/langwatch/commit/1a73697691cc7bca7cd18a87a5eb30dcf2d49b5f))
- **deps-dev:** bump pytest from 7.4.4 to 9.1.1 in /python-sdk ([#5178](https://github.com/langwatch/langwatch/issues/5178)) ([e8fe074](https://github.com/langwatch/langwatch/commit/e8fe074f29f7f96dec13768469a5b3aeadeacc55))
- **deps-dev:** bump streamlit from 1.57.0 to 1.58.0 in /python-sdk ([#4694](https://github.com/langwatch/langwatch/issues/4694)) ([5370d79](https://github.com/langwatch/langwatch/commit/5370d793bf9475098d462527f53ab302d6cefead))
- **deps-dev:** bump the minor-and-patch group across 1 directory with 5 updates ([#5756](https://github.com/langwatch/langwatch/issues/5756)) ([dae916b](https://github.com/langwatch/langwatch/commit/dae916b1a88de2d229360af9631d9e11190de639))
- **deps-dev:** bump uvicorn from 0.38.0 to 0.49.0 in /python-sdk ([#4738](https://github.com/langwatch/langwatch/issues/4738)) ([83a9f46](https://github.com/langwatch/langwatch/commit/83a9f462a5b8bbf29a94bb03b54bce54a12196f8))
- **deps:** bump attrs from 25.3.0 to 26.1.0 in /python-sdk ([#4335](https://github.com/langwatch/langwatch/issues/4335)) ([ee99d2f](https://github.com/langwatch/langwatch/commit/ee99d2f424885dbbebe3ac90e054608f3414c589))
- **deps:** bump coolname from 2.2.0 to 5.0.0 in /python-sdk ([#4326](https://github.com/langwatch/langwatch/issues/4326)) ([9ac365a](https://github.com/langwatch/langwatch/commit/9ac365a15413913a6eeb70e05a025f22fa6b5c79))
- **deps:** bump deprecated from 1.2.18 to 1.3.1 in /python-sdk ([#4350](https://github.com/langwatch/langwatch/issues/4350)) ([a2cb8cf](https://github.com/langwatch/langwatch/commit/a2cb8cffe2aab52f9b11f2cf529e97ec9af9b5db))
- **deps:** bump langchain-core from 1.4.0 to 1.4.8 in /python-sdk ([#5192](https://github.com/langwatch/langwatch/issues/5192)) ([5bb3d38](https://github.com/langwatch/langwatch/commit/5bb3d38b2e7d268b05a38fb507d1cae58c0c51a1))
- **deps:** bump mcp from 1.27.0 to 1.28.1 in /python-sdk ([#5859](https://github.com/langwatch/langwatch/issues/5859)) ([cb4c35f](https://github.com/langwatch/langwatch/commit/cb4c35f8751d3b66fe874647e1247cdd3414f7ba))
- **deps:** bump mistune from 3.2.1 to 3.3.0 in /python-sdk ([#5686](https://github.com/langwatch/langwatch/issues/5686)) ([e6684e0](https://github.com/langwatch/langwatch/commit/e6684e080ce17cf740a586e51127f9d0323293d9))
- **deps:** bump openinference-instrumentation-haystack from 0.1.24 to 0.1.34 in /python-sdk ([#4359](https://github.com/langwatch/langwatch/issues/4359)) ([ada2504](https://github.com/langwatch/langwatch/commit/ada250413e3cb8001893cd3b751ac2dd7d21f742))
- **deps:** bump openinference-instrumentation-langchain from 0.1.50 to 0.1.66 in /python-sdk ([#4373](https://github.com/langwatch/langwatch/issues/4373)) ([449780f](https://github.com/langwatch/langwatch/commit/449780f39968f09fc1169c5928194d50030c3dcf))
- **deps:** bump openinference-instrumentation-langchain from 0.1.66 to 0.1.67 in /python-sdk in the opentelemetry group across 1 directory ([#5720](https://github.com/langwatch/langwatch/issues/5720)) ([54ff667](https://github.com/langwatch/langwatch/commit/54ff66722b14c179320228a65a55f9d43093bdb1))
- **deps:** bump openinference-semantic-conventions from 0.1.29 to 0.1.30 in /python-sdk ([#4484](https://github.com/langwatch/langwatch/issues/4484)) ([10003be](https://github.com/langwatch/langwatch/commit/10003bef44c4f4b46a74ded5c93c5ae93cd806e3))
- **deps:** bump opentelemetry-exporter-otlp-proto-http from 1.42.1 to 1.43.0 in /python-sdk ([#5335](https://github.com/langwatch/langwatch/issues/5335)) ([6730aaf](https://github.com/langwatch/langwatch/commit/6730aaf1a599fb0771d8cf760fcbfdaf0f893c52))
- **deps:** bump opentelemetry-instrumentation-crewai from 0.60.0 to 0.61.0 in /python-sdk ([#4693](https://github.com/langwatch/langwatch/issues/4693)) ([5227811](https://github.com/langwatch/langwatch/commit/5227811aa1b4897e426dc36aa49e1eaaf76254f5))
- **deps:** bump opentelemetry-instrumentation-crewai from 0.61.0 to 0.62.1 in /python-sdk ([#5412](https://github.com/langwatch/langwatch/issues/5412)) ([078b53b](https://github.com/langwatch/langwatch/commit/078b53b1ce3c871c3b5afa64b58488f6f7732787))
- **deps:** bump python-liquid from 2.2.0 to 2.2.2 in /python-sdk ([#5245](https://github.com/langwatch/langwatch/issues/5245)) ([165c0fd](https://github.com/langwatch/langwatch/commit/165c0fd012b7f590a423b9b9a697c1a85a0cf2ea))
- **deps:** bump pyyaml from 6.0.2 to 6.0.3 in /python-sdk ([#4356](https://github.com/langwatch/langwatch/issues/4356)) ([5f620de](https://github.com/langwatch/langwatch/commit/5f620decbe11db924f0e9b6ded81642329292c39))
- **deps:** bump ruff from 0.15.0 to 0.15.19 in /python-sdk ([#5261](https://github.com/langwatch/langwatch/issues/5261)) ([ac8a43c](https://github.com/langwatch/langwatch/commit/ac8a43c8c3f11d5e4b05b6bdc0e6c01ad3519fec))
- **deps:** bump ruff from 0.15.19 to 0.15.20 in /python-sdk ([#5415](https://github.com/langwatch/langwatch/issues/5415)) ([3f2d9ff](https://github.com/langwatch/langwatch/commit/3f2d9ff89ba50fd9cd2fdbb8e4a66fd0e6e616e9))
- **deps:** bump soupsieve from 2.7 to 2.8.4 in /python-sdk ([#5687](https://github.com/langwatch/langwatch/issues/5687)) ([61341ea](https://github.com/langwatch/langwatch/commit/61341ea3056b242b0e1a9e21549837b23c15a87b))
- **deps:** bump tenacity from 9.1.2 to 9.1.4 in /python-sdk ([#4346](https://github.com/langwatch/langwatch/issues/4346)) ([85d55ab](https://github.com/langwatch/langwatch/commit/85d55ab5fb574360c59f8c369c69ef96fee87502))
- **deps:** bump torch from 2.8.0 to 2.12.1 in /python-sdk ([#5688](https://github.com/langwatch/langwatch/issues/5688)) ([37fc361](https://github.com/langwatch/langwatch/commit/37fc3617e81c1cab34fbf679aebd4f170461cf6d))

## [0.26.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.25.0...python-sdk@v0.26.0) (2026-06-12)

### Features

- **prompts:** expose runtime parameters in Python SDK facade + document the feature ([#4746](https://github.com/langwatch/langwatch/issues/4746)) ([7aa3b5f](https://github.com/langwatch/langwatch/commit/7aa3b5f3f508d9ec9c62de6c2009a6b333706aa0))

## [0.25.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.24.0...python-sdk@v0.25.0) (2026-06-11)

### Features

- **prompts:** add versioned runtime parameters to prompt versions ([#4043](https://github.com/langwatch/langwatch/issues/4043)) ([8bc5fa5](https://github.com/langwatch/langwatch/commit/8bc5fa5cf64ab8091cf28084207bc170bcb5806f))
- **traces:** event_log as source of truth for large trace IO + lean projections ([#4215](https://github.com/langwatch/langwatch/issues/4215)) ([#4216](https://github.com/langwatch/langwatch/issues/4216)) ([f3663a5](https://github.com/langwatch/langwatch/commit/f3663a5cf9200ad3ec2d2becf5ed87d7e66197ab))

### Bug Fixes

- **deps:** close python-sdk security alerts with surgical uv bumps ([#4660](https://github.com/langwatch/langwatch/issues/4660)) ([c880c27](https://github.com/langwatch/langwatch/commit/c880c27ba3a796b272f9e3eb7501debf9a2e35e7))
- **deps:** uv security sweep across langevals, mcp-server, python-sdk ([#4687](https://github.com/langwatch/langwatch/issues/4687)) ([7eba1fb](https://github.com/langwatch/langwatch/commit/7eba1fbec1cf01b7929b35529c41f5b089070263))

## [0.24.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.23.0...python-sdk@v0.24.0) (2026-06-01)

### Features

- **cli:** make experiment results/status slug-first, defaulting to latest run ([#4411](https://github.com/langwatch/langwatch/issues/4411)) ([791ddc7](https://github.com/langwatch/langwatch/commit/791ddc7f53ba817cffc6673c5c8a86ffe7b99976))

### Bug Fixes

- **python-sdk:** tidy non-IANA status fix follow-ups from review ([#4413](https://github.com/langwatch/langwatch/issues/4413)) ([99bc3b9](https://github.com/langwatch/langwatch/commit/99bc3b9d2aee3ff3d915e4d54ff1ed94761562b7))
- **python-sdk:** tolerate non-IANA HTTP status codes in generated REST client ([#4403](https://github.com/langwatch/langwatch/issues/4403)) ([a4a5149](https://github.com/langwatch/langwatch/commit/a4a51499ecd1b12418e2b69ba858dd3140779ef8))

### Miscellaneous

- **deps:** bump cryptography from 45.0.6 to 46.0.7 in /python-sdk in the uv group across 1 directory ([#3889](https://github.com/langwatch/langwatch/issues/3889)) ([d5dc5ab](https://github.com/langwatch/langwatch/commit/d5dc5ab5456a192148dbd6e27974c105e601bbbf))
- **deps:** bump opentelemetry-api from 1.40.0 to 1.42.1 in /python-sdk ([#4318](https://github.com/langwatch/langwatch/issues/4318)) ([3129823](https://github.com/langwatch/langwatch/commit/312982302afc14446c5d4b08129c7567363a5a3d))

## [0.23.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.22.0...python-sdk@v0.23.0) (2026-05-27)

### Features

- **npx-server:** npx @langwatch/server — single-command local LangWatch ([#3486](https://github.com/langwatch/langwatch/issues/3486)) ([0884d31](https://github.com/langwatch/langwatch/commit/0884d3145cd910fcd199e1e70f82f805c9d1c972))

### Bug Fixes

- **ci:** harden Python SDK e2e tests against transient backend failures ([#3666](https://github.com/langwatch/langwatch/issues/3666)) ([5fdedaa](https://github.com/langwatch/langwatch/commit/5fdedaa342da563eb080e98738956eb5e9b7adaa))
- **ci:** split OpenAI keys per workflow + drop sdk examples to gpt-5-mini ([#3641](https://github.com/langwatch/langwatch/issues/3641)) ([6b58467](https://github.com/langwatch/langwatch/commit/6b58467aa3063e10393ca34cc997b9585abb0c31))
- **deps:** upgrade aiohttp, starlette, pillow, lxml ([#3564](https://github.com/langwatch/langwatch/issues/3564)) ([498847e](https://github.com/langwatch/langwatch/commit/498847e43c3088ef68b357c6b04d02d1005a5f9a))
- **deps:** upgrade black to 26.3.1 (CVE: arbitrary file write) ([#3678](https://github.com/langwatch/langwatch/issues/3678)) ([b4f9fe6](https://github.com/langwatch/langwatch/commit/b4f9fe65032e55b38f40fc76547c5074f5344aa3))
- **deps:** upgrade black to 26.3.1 in python-sdk (Dependabot [#556](https://github.com/langwatch/langwatch/issues/556)) ([#3766](https://github.com/langwatch/langwatch/issues/3766)) ([2283a88](https://github.com/langwatch/langwatch/commit/2283a88b0c86c629d60b430cb1aa40d6814d081f))
- **deps:** upgrade GitPython, protobuf, nbconvert (Dependabot) ([#3655](https://github.com/langwatch/langwatch/issues/3655)) ([060a3ae](https://github.com/langwatch/langwatch/commit/060a3aef67aebb822baed7853b2688455933f432))
- **deps:** upgrade LangSmith SDK security floors ([#4041](https://github.com/langwatch/langwatch/issues/4041)) ([2e18927](https://github.com/langwatch/langwatch/commit/2e18927c0c1c1fdec24c2bba17e5f094e56a9deb))
- **deps:** upgrade mcp Python SDK to &gt;= 1.23.0 (DNS rebinding) ([#3707](https://github.com/langwatch/langwatch/issues/3707)) ([2689e8a](https://github.com/langwatch/langwatch/commit/2689e8ad9d9f0262623a66c1e1a36c9e59db76c4))
- **deps:** upgrade mcp to 1.27.0 in python-sdk (Dependabot [#329](https://github.com/langwatch/langwatch/issues/329)) ([#3767](https://github.com/langwatch/langwatch/issues/3767)) ([550eb90](https://github.com/langwatch/langwatch/commit/550eb90c6159c785a6f8b9e6083914b776c7987e))
- **deps:** upgrade picomatch, merge, jupyterlab, notebook (Dependabot) ([#3658](https://github.com/langwatch/langwatch/issues/3658)) ([bf8cd9a](https://github.com/langwatch/langwatch/commit/bf8cd9ad47150e65f27e383d7f4d3659374d00b8))
- **deps:** upgrade pyasn1, filelock, Pygments, nltk (Python patches) ([#3561](https://github.com/langwatch/langwatch/issues/3561)) ([27152ca](https://github.com/langwatch/langwatch/commit/27152ca723b2e31aa3ac760847b17d8e3dfc3714))
- **deps:** upgrade PyJWT, pillow, onnx (Dependabot) ([#3656](https://github.com/langwatch/langwatch/issues/3656)) ([5eb44a3](https://github.com/langwatch/langwatch/commit/5eb44a3618930847a38abb38345a8d424b6c3021))
- **deps:** upgrade python-liquid to 2.2.0 — filesystem loader path escape ([#3986](https://github.com/langwatch/langwatch/issues/3986)) ([6c390e3](https://github.com/langwatch/langwatch/commit/6c390e301185c81afd59cd64ed7c489789b6b86c))
- **deps:** upgrade tornado to 6.5.5 (Dependabot [#555](https://github.com/langwatch/langwatch/issues/555)) ([#3651](https://github.com/langwatch/langwatch/issues/3651)) ([7541e89](https://github.com/langwatch/langwatch/commit/7541e897fa29db23f534da1a9567a2750c90566a))
- **deps:** upgrade tornado, urllib3, cryptography (Dependabot) ([#3657](https://github.com/langwatch/langwatch/issues/3657)) ([f8a2e9a](https://github.com/langwatch/langwatch/commit/f8a2e9a5cf6b836524bc2a170d589e1a01ad3921))
- **deps:** upgrade urllib3 to 2.6.3 in python-sdk (alerts [#343](https://github.com/langwatch/langwatch/issues/343), [#331](https://github.com/langwatch/langwatch/issues/331), [#330](https://github.com/langwatch/langwatch/issues/330)) ([#3843](https://github.com/langwatch/langwatch/issues/3843)) ([c52b6ad](https://github.com/langwatch/langwatch/commit/c52b6ad37c612219146dfc3f7e4c3c096576827c))
- **deps:** upgrade urllib3 to 2.7.0 — decompression-bomb bypass, header forwarding ([#3985](https://github.com/langwatch/langwatch/issues/3985)) ([071cea7](https://github.com/langwatch/langwatch/commit/071cea7c0a4fb094bc6f5a911eefbdc1bb8766c4))
- **python-sdk:** retry evaluator calls on gateway/edge transient failures ([#3993](https://github.com/langwatch/langwatch/issues/3993)) ([03306ab](https://github.com/langwatch/langwatch/commit/03306abf57be5ad357ffbfc2a5677c837e2b59d2))
- **python-sdk:** scope disable_sending to trace lifetime ([#3981](https://github.com/langwatch/langwatch/issues/3981) root cause, supersedes [#3979](https://github.com/langwatch/langwatch/issues/3979)) ([#4148](https://github.com/langwatch/langwatch/issues/4148)) ([64d8e2d](https://github.com/langwatch/langwatch/commit/64d8e2decbef3e0ff7a7533eac7c3d3020908336))
- **python-sdk:** surface masked server errors + log loaded prompts once ([#4197](https://github.com/langwatch/langwatch/issues/4197)) ([5da291d](https://github.com/langwatch/langwatch/commit/5da291d07d025cb68da2392bb6616c3c22c51de9))
- **release:** path-routed Release-As shadows for 6 polluted components ([#3627](https://github.com/langwatch/langwatch/issues/3627)) ([b39d59e](https://github.com/langwatch/langwatch/commit/b39d59e87ed6d87224d580271175650c1d4159a7))
- **release:** scope Release-As to langwatch, restore other components ([#3618](https://github.com/langwatch/langwatch/issues/3618)) ([e259e79](https://github.com/langwatch/langwatch/commit/e259e796b50e4d060e5c7f42cad1927f1da8a83d))
- **sdk:** dedicated TracerProvider isolation for coexistence with other OTel SDKs ([#4204](https://github.com/langwatch/langwatch/issues/4204)) ([d5c9cfd](https://github.com/langwatch/langwatch/commit/d5c9cfd0ca55b7d31f08207970fb446ddda4fe85))
- **security:** upgrade high-severity pip dependencies (excluding langchain-core) ([#3929](https://github.com/langwatch/langwatch/issues/3929)) ([f2d5de6](https://github.com/langwatch/langwatch/commit/f2d5de6bf619d188c46947f76812a2c3b3ecf39a))
- **security:** upgrade jupyter-server to 2.18.2 ([#3894](https://github.com/langwatch/langwatch/issues/3894)) ([a1c403e](https://github.com/langwatch/langwatch/commit/a1c403e50be320469fc607fccb3eb7cb0e847cf4))
- **traces:** parse JSON-string langwatch.input when extracting primary I/O ([#3419](https://github.com/langwatch/langwatch/issues/3419)) ([1e87641](https://github.com/langwatch/langwatch/commit/1e87641060b872d9f924e1a583328f33590bd3ca))

### Miscellaneous

- **ci:** sign release images with cosign and publish CycloneDX SBOMs ([#4155](https://github.com/langwatch/langwatch/issues/4155)) ([9b65850](https://github.com/langwatch/langwatch/commit/9b65850561d81384b5bb4e14e5a63b2d9de5405f))
- **deps-dev:** bump faiss-cpu from 1.12.0 to 1.13.2 in /python-sdk ([#2096](https://github.com/langwatch/langwatch/issues/2096)) ([636ac8d](https://github.com/langwatch/langwatch/commit/636ac8dcff63fe89836d8d7bf0762885601f4e21))
- **deps-dev:** bump fonttools from 4.62.0 to 4.62.1 in /python-sdk ([#3729](https://github.com/langwatch/langwatch/issues/3729)) ([d4bc026](https://github.com/langwatch/langwatch/commit/d4bc0265e6ab27b105ae3736941a22ddb3b64fb3))
- **deps-dev:** bump openinference-instrumentation-litellm from 0.1.24 to 0.1.30 in /python-sdk ([#3732](https://github.com/langwatch/langwatch/issues/3732)) ([312deb7](https://github.com/langwatch/langwatch/commit/312deb7119bb69a97cfd8c4b07aa63c83aa4473b))
- **deps-dev:** bump openinference-instrumentation-openai from 0.1.30 to 0.1.45 in /python-sdk ([#3726](https://github.com/langwatch/langwatch/issues/3726)) ([ed63c26](https://github.com/langwatch/langwatch/commit/ed63c2616eba94d587d153102705f9cd8ffbdc51))
- **deps-dev:** bump streamlit from 1.48.1 to 1.57.0 in /python-sdk ([#2087](https://github.com/langwatch/langwatch/issues/2087)) ([21a1d24](https://github.com/langwatch/langwatch/commit/21a1d2467c9f6c2113e9b589ae0ffd738655cb1e))
- **deps:** bump opentelemetry-api from 1.36.0 to 1.40.0 in /python-sdk ([#2090](https://github.com/langwatch/langwatch/issues/2090)) ([9d6bbc3](https://github.com/langwatch/langwatch/commit/9d6bbc37a933ac1842ba25632fffd4dae511d442))
- **deps:** bump opentelemetry-instrumentation-crewai from 0.47.5 to 0.53.0 in /python-sdk ([#2094](https://github.com/langwatch/langwatch/issues/2094)) ([44dc407](https://github.com/langwatch/langwatch/commit/44dc40742f4ed78040b831a22db31368846676d6))
- **deps:** bump the pip group across 9 directories with 2 updates ([#3895](https://github.com/langwatch/langwatch/issues/3895)) ([fb10e26](https://github.com/langwatch/langwatch/commit/fb10e26a2636ec968127c9669a843a801e52d807))
- **python-sdk:** single-footer shadow Release-As 0.23.0 ([1002978](https://github.com/langwatch/langwatch/commit/10029788f52d3c0640ac6fe7660f22f7916f941c))
- release as 3.2.1 (override release-please from 3.3.0) ([#3615](https://github.com/langwatch/langwatch/issues/3615)) ([ca9d7a9](https://github.com/langwatch/langwatch/commit/ca9d7a9231a7b3d9d8cf9a28a48fa494b1daeb4b))
- relicense langwatch from BSL 1.1 to Apache 2.0 (+ ee/ for enterprise modules) ([#4085](https://github.com/langwatch/langwatch/issues/4085)) ([23b9dcd](https://github.com/langwatch/langwatch/commit/23b9dcd051806e0d2162b377a7e1b4c3fecb3ed5))
- **security:** add dependency age gates ([#3523](https://github.com/langwatch/langwatch/issues/3523)) ([78f5b20](https://github.com/langwatch/langwatch/commit/78f5b2059228748d19fb4bf74118c9bee6c474f9))

## [0.22.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.21.0...python-sdk@v0.22.0) (2026-04-21)

### Features

- **auth:** fine-grained personal access tokens ([#3212](https://github.com/langwatch/langwatch/issues/3212)) ([#3213](https://github.com/langwatch/langwatch/issues/3213)) ([bb7a6ee](https://github.com/langwatch/langwatch/commit/bb7a6ee422e6442dafaafa0848cce1869f980d16))

### Bug Fixes

- unskip platform experiment e2e and telemetry context tests ([#3083](https://github.com/langwatch/langwatch/issues/3083)) ([ac2640a](https://github.com/langwatch/langwatch/commit/ac2640af2ca94648708657c01b859612b48854ea))

## [0.21.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.20.0...python-sdk@v0.21.0) (2026-04-18)

### Features

- **sdk:** add Experiment.print_summary for CI parity with platform runs ([#3318](https://github.com/langwatch/langwatch/issues/3318)) ([942c6ec](https://github.com/langwatch/langwatch/commit/942c6ec70747cbed9ac9828034474a939a7433ab))

## [0.20.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.19.0...python-sdk@v0.20.0) (2026-04-17)

### Features

- **python-sdk:** async-native experiment aloop + asubmit ([#3273](https://github.com/langwatch/langwatch/issues/3273)) ([6711d9e](https://github.com/langwatch/langwatch/commit/6711d9e83a9b9c8c3b0ac7050e2bd12f121b7d5e))

## [0.19.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.18.0...python-sdk@v0.19.0) (2026-04-16)

### Features

- expose all platform features via TypeScript and Python SDKs ([#3210](https://github.com/langwatch/langwatch/issues/3210)) ([d3148a8](https://github.com/langwatch/langwatch/commit/d3148a8839ecd9c10b725bcb00bc428795d5901d))
- full CLI, API, and MCP coverage for all platform features ([#3168](https://github.com/langwatch/langwatch/issues/3168)) ([921b7b9](https://github.com/langwatch/langwatch/commit/921b7b92d3ccc038556fe2241a3a90302786631e))

## [0.18.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.17.0...python-sdk@v0.18.0) (2026-04-10)

### Features

- **evaluations:** expose thread variables in trace-level evaluator mapping ([#2794](https://github.com/langwatch/langwatch/issues/2794)) ([750ad39](https://github.com/langwatch/langwatch/commit/750ad39c77314e477df3784ba807124fc1eb4c1b))
- prompt labels data model, migration, and API endpoints ([#2712](https://github.com/langwatch/langwatch/issues/2712)) ([3ae192d](https://github.com/langwatch/langwatch/commit/3ae192d8ca9256305222bb008693ad564527a0d0))
- python SDK prompt label support ([#2795](https://github.com/langwatch/langwatch/issues/2795)) ([13b230b](https://github.com/langwatch/langwatch/commit/13b230b879e8ebde77654b88ba2cfb28813fe97c))
- **python-sdk:** add custom prompt tag support ([#2843](https://github.com/langwatch/langwatch/issues/2843)) ([8699076](https://github.com/langwatch/langwatch/commit/869907635b9c57f0216f0f9cb7beb2b85c31eef5))
- **python-sdk:** add dataset CRUD methods ([#2871](https://github.com/langwatch/langwatch/issues/2871)) ([d455079](https://github.com/langwatch/langwatch/commit/d45507916074048fbddbcd550d92d4901547b947))
- **typescript-sdk:** add custom tag support (fetch, CRUD, list) ([#2841](https://github.com/langwatch/langwatch/issues/2841)) ([f8839ab](https://github.com/langwatch/langwatch/commit/f8839abea053e1fa1e879c27db193ee641add526))

### Bug Fixes

- **docs:** broken docs/ references after move to dev/docs/ ([#2650](https://github.com/langwatch/langwatch/issues/2650)) ([5c29d48](https://github.com/langwatch/langwatch/commit/5c29d488704eb6d4cfdfd8c95d982fe716686335))
- update ~45 broken docs/ references to dev/docs/ after docs move ([5c29d48](https://github.com/langwatch/langwatch/commit/5c29d488704eb6d4cfdfd8c95d982fe716686335)), closes [#2648](https://github.com/langwatch/langwatch/issues/2648)

### Code Refactoring

- rename promptLabel to promptTag for naming consistency ([#2900](https://github.com/langwatch/langwatch/issues/2900)) ([70be268](https://github.com/langwatch/langwatch/commit/70be2689124e21e8f7d90c12aaa83887ed97f98c))

## [0.17.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.16.0...python-sdk@v0.17.0) (2026-03-18)

### Features

- **tracing:** explicit application origin to prevent evaluation race condition ([#2346](https://github.com/langwatch/langwatch/issues/2346)) ([348874e](https://github.com/langwatch/langwatch/commit/348874e48ce79537596d28887c6ed9c719200b29))

### Bug Fixes

- **python-sdk:** make langchain-core an optional dependency ([#2464](https://github.com/langwatch/langwatch/issues/2464)) ([cde8406](https://github.com/langwatch/langwatch/commit/cde8406990f5e19af98048a43a0d7d9782553a48))
- skip litellm_bot test on RateLimitError from Cerebras ([#2355](https://github.com/langwatch/langwatch/issues/2355)) ([76bf87f](https://github.com/langwatch/langwatch/commit/76bf87f1db51b0fab681c593cd5515c66d0908f1))

## [0.16.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.15.0...python-sdk@v0.16.0) (2026-03-13)

### Features

- **tracing:** explicit application origin to prevent evaluation race condition ([#2325](https://github.com/langwatch/langwatch/issues/2325)) ([b11b499](https://github.com/langwatch/langwatch/commit/b11b49990bdb1ccf1bf302b9a54b442d3b6f3be3))

### Bug Fixes

- custom SDK evaluations - gray badges, stuck Processing, precondition crash ([#2234](https://github.com/langwatch/langwatch/issues/2234)) ([77cba68](https://github.com/langwatch/langwatch/commit/77cba6844de4e58a14bac4348254ef93213d4079))
- **mcp:** align prompt tool schemas with backend API ([#2326](https://github.com/langwatch/langwatch/issues/2326)) ([65279f3](https://github.com/langwatch/langwatch/commit/65279f38687bae5c7dc7a13db33dcb2f7d135397))
- **security:** bump critical Dependabot vulnerabilities (unstructured + nltk) ([#2275](https://github.com/langwatch/langwatch/issues/2275)) ([cc1f004](https://github.com/langwatch/langwatch/commit/cc1f004d2ec710c9eaaa762e336516d447338090))
- **security:** bump moderate/low severity vulnerabilities in python-sdk ([#2299](https://github.com/langwatch/langwatch/issues/2299)) ([da288b2](https://github.com/langwatch/langwatch/commit/da288b2559e01e0af6046c19eec39eb3d4678d77))

## [0.15.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.14.0...python-sdk@v0.15.0) (2026-03-11)

### Features

- **prompts:** open existing prompt from trace when prompt handle is present ([#2223](https://github.com/langwatch/langwatch/issues/2223)) ([428f8ff](https://github.com/langwatch/langwatch/commit/428f8ff22b8cb5a4be5942d5b26bf2d62f44d7be))

## [0.14.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.13.0...python-sdk@v0.14.0) (2026-03-08)

### Features

- **examples:** add metadata and labels examples for TypeScript and Python SDKs ([#1585](https://github.com/langwatch/langwatch/issues/1585)) ([7d09ab8](https://github.com/langwatch/langwatch/commit/7d09ab805146542921e8b1f1258d5e6e59462bfe))
- **traces:** add langwatch.origin attribute for trace origin classification ([#2066](https://github.com/langwatch/langwatch/issues/2066)) ([1d94865](https://github.com/langwatch/langwatch/commit/1d9486548e994d8d2f933a7f530196df8d255e43))

### Miscellaneous

- **deps:** bump Python (uv) dependencies across langwatch_nlp, python-sdk, langevals ([#1940](https://github.com/langwatch/langwatch/issues/1940)) ([d103f89](https://github.com/langwatch/langwatch/commit/d103f89fc1936dc8dae73f2b90885a28b97e2775))
- **deps:** bump Python uv lockfile packages (v2) ([#1954](https://github.com/langwatch/langwatch/issues/1954)) ([23b3a5c](https://github.com/langwatch/langwatch/commit/23b3a5ce9f16d6a722690cbdd86cb095f01dba08))

## [0.13.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.12.0...python-sdk@v0.13.0) (2026-02-15)

### Features

- add POST /api/evaluators to create evaluators via REST API ([#1574](https://github.com/langwatch/langwatch/issues/1574)) ([3084655](https://github.com/langwatch/langwatch/commit/308465566db22345663ba78135338ad587e8d84d))
- full Liquid template support with autocomplete ([#1583](https://github.com/langwatch/langwatch/issues/1583)) ([00863a7](https://github.com/langwatch/langwatch/commit/00863a7643c8f6af48582bf82512fd37391902a7))

## [0.12.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.11.0...python-sdk@v0.12.0) (2026-02-13)

### Features

- **cli:** add separate prompt pull and prompt push commands ([#1543](https://github.com/langwatch/langwatch/issues/1543)) ([76c4881](https://github.com/langwatch/langwatch/commit/76c48817d284b300b33a37bbc52c4047bff8e36e))

### Bug Fixes

- handle NaN/Infinity in JSON serialization for batch evaluation payloads ([#1558](https://github.com/langwatch/langwatch/issues/1558)) ([072c347](https://github.com/langwatch/langwatch/commit/072c347ca3ba7c148ae19d0d9e3fc80f6d6c84fc))

### Miscellaneous

- **deps-dev:** bump chainlit from 2.8.3 to 2.9.6 in /python-sdk ([#1508](https://github.com/langwatch/langwatch/issues/1508)) ([5cdb91a](https://github.com/langwatch/langwatch/commit/5cdb91a628442b747eb776978156c5531ab80f61))
- **deps-dev:** bump json-repair from 0.49.0 to 0.57.1 in /python-sdk ([#1507](https://github.com/langwatch/langwatch/issues/1507)) ([eb681e5](https://github.com/langwatch/langwatch/commit/eb681e5d5d341aee61fc9eed7236d9d40168c6ff))
- **deps-dev:** bump openinference-instrumentation-dspy from 0.1.28 to 0.1.33 in /python-sdk ([#1505](https://github.com/langwatch/langwatch/issues/1505)) ([1280b4c](https://github.com/langwatch/langwatch/commit/1280b4cab9e67ce2976837a6244588d8cfdfd814))
- **deps-dev:** bump python-dotenv from 1.0.1 to 1.2.1 in /python-sdk ([#1509](https://github.com/langwatch/langwatch/issues/1509)) ([01d4a17](https://github.com/langwatch/langwatch/commit/01d4a171ae4b6253d82e157d477ecac58d3de25f))
- **deps-dev:** update uvicorn requirement from &lt;0.40.0,&gt;=0.38.0 to &gt;=0.38.0,&lt;0.41.0 in /python-sdk ([#1445](https://github.com/langwatch/langwatch/issues/1445)) ([a26937d](https://github.com/langwatch/langwatch/commit/a26937df10f8dd39f93c79532d42a681fffb73d9))

## [0.11.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.10.2...python-sdk@v0.11.0) (2026-02-12)

### Features

- add library to help catch trace parity dift betwen ElasicSearch and ClickHouse ([#1426](https://github.com/langwatch/langwatch/issues/1426)) ([bce70bf](https://github.com/langwatch/langwatch/commit/bce70bfe453a9202414e17afa8018786fe3d225f))
- add public REST API for evaluators ([#1540](https://github.com/langwatch/langwatch/issues/1540)) ([46f4064](https://github.com/langwatch/langwatch/commit/46f4064c32dee33be58eee54f98c810a0da57cee))
- pass thread_id through execute_component to LangWatch tracing ([ac986cc](https://github.com/langwatch/langwatch/commit/ac986cc3ca0e5e37fa8e71ae304e2cad63cb6b14))

### Bug Fixes

- use z.date() for evaluator schema dates to match Prisma output ([3b5041a](https://github.com/langwatch/langwatch/commit/3b5041a93c3b18f2c3c3cdb6713abdd567bad3e2))

### Miscellaneous

- **deps:** bump ruff from 0.12.9 to 0.15.0 in /python-sdk ([#1506](https://github.com/langwatch/langwatch/issues/1506)) ([89b6fb3](https://github.com/langwatch/langwatch/commit/89b6fb32a1571b87e3c7f963fa6e565b3063b8f1))

### Code Refactoring

- migrate python-sdk prompts to Pydantic + walk up directory tree for prompts.json ([#1392](https://github.com/langwatch/langwatch/issues/1392)) ([66cb286](https://github.com/langwatch/langwatch/commit/66cb286a853964be3d614a509d08a9f38126b42b))

## [0.10.2](https://github.com/langwatch/langwatch/compare/python-sdk@v0.10.1...python-sdk@v0.10.2) (2026-02-05)

### Bug Fixes

- tests, handle wildcard (*) in spans and metadata trace mappings and allow log_response() without explicit target context ([#1291](https://github.com/langwatch/langwatch/issues/1291)) ([af5d77f](https://github.com/langwatch/langwatch/commit/af5d77fade37ea9ca157965e7d1ac8e4e73f2dcf))

## [1.0.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.10.0...python-sdk@v1.0.0) (2026-02-01)

### ⚠ BREAKING CHANGES

- Monitors now store evaluation level explicitly in 'level' column

### Features

- **evaluations-v3:** major table performance improvements, prompts to experiment button and other bugfixes ([#1181](https://github.com/langwatch/langwatch/issues/1181)) ([2cbf430](https://github.com/langwatch/langwatch/commit/2cbf4303f670edcd65a81f3af4d7a00a85b13010))
- new online evaluations and guardrails setup ([#1151](https://github.com/langwatch/langwatch/issues/1151)) ([7c8a804](https://github.com/langwatch/langwatch/commit/7c8a804e265946a9a96e44b110f17266abaafc73))
- **python-sdk:** add prompts_path configuration to setup() ([#1271](https://github.com/langwatch/langwatch/issues/1271)) ([49cfa7c](https://github.com/langwatch/langwatch/commit/49cfa7c30335a6fd007fbaa156f272f2419af11a))
- **traces:** add reasoning tokens and effort support for LLM models ([16f1d4a](https://github.com/langwatch/langwatch/commit/16f1d4a80f1425d85c5f700da01287a2415bdd88))

### Bug Fixes

- **dspy:** capture full message output including reasoning_content ([8257cae](https://github.com/langwatch/langwatch/commit/8257cae1b9a4dbe8be8e7001fa88d7a0e3de6653))
- **python-sdk:** resolve prompt path at sdk setup ([#1272](https://github.com/langwatch/langwatch/issues/1272)) ([4daf6d0](https://github.com/langwatch/langwatch/commit/4daf6d023a7ac5bd2b519c0e34173298d1569ea2))

### Documentation

- move TESTING.md to docs/TESTING_PHILOSOPHY.md ([#1157](https://github.com/langwatch/langwatch/issues/1157)) ([c475c86](https://github.com/langwatch/langwatch/commit/c475c8692f461dc737a082ca687db101a74be9fb))

## [0.10.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.9.0...python-sdk@v0.10.0) (2026-01-21)

### Features

- **sdk:** add online evaluations API and ensureSetup for TypeScript ([2209258](https://github.com/langwatch/langwatch/commit/22092580433b9a3014123e62f39cf8c44543d8cc))

### Bug Fixes

- **python-sdk:** resolve name collision between Evaluation TypedDict and class alias ([873909a](https://github.com/langwatch/langwatch/commit/873909a09414bb309fa955b68e4a19bddc93e21f))

### Code Refactoring

- **sdk:** fix evaluation API naming consistency ([3aef2a3](https://github.com/langwatch/langwatch/commit/3aef2a353cc4939c8087b53044f441e7501530ae))
- **sdk:** rename evaluation API to experiment for new terminology ([f10326c](https://github.com/langwatch/langwatch/commit/f10326c0f2ee5818fbcf51507a95933bfe83caeb))
- **sdk:** rename internal evaluation classes to experiment ([ff70cab](https://github.com/langwatch/langwatch/commit/ff70cab904905b85a77a68e7b1eb60e9c364a18d))

## [0.9.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.8.1...python-sdk@v0.9.0) (2026-01-18)

### Features

- add CI/CD execution support for evaluations v3 ([#1118](https://github.com/langwatch/langwatch/issues/1118)) ([d28adac](https://github.com/langwatch/langwatch/commit/d28adaceeb87921d9c7c0f1cf76b5e03f3b90fbd))
- evaluations v3 execution and new evaluations results page ([#1113](https://github.com/langwatch/langwatch/issues/1113)) ([510f65d](https://github.com/langwatch/langwatch/commit/510f65d17e13c539b877e7eed2fefff118ceb705))

### Bug Fixes

- various evaluations v3 fixes ([#1122](https://github.com/langwatch/langwatch/issues/1122)) ([c9904fc](https://github.com/langwatch/langwatch/commit/c9904fc898a7982ec0b23b11fcfeed83f34fbeb7))

## [0.8.1](https://github.com/langwatch/langwatch/compare/python-sdk@v0.8.0...python-sdk@v0.8.1) (2026-01-06)

### Bug Fixes

- improve backend error capturing of whole python-sdk to forward the human readable error message, and improve auto parsing of contexts for evaluation ([7ed0623](https://github.com/langwatch/langwatch/commit/7ed06235ecf14091c4cad33a5331a4d0819e9a27))
- reraise when 'error' is not available ([40530a2](https://github.com/langwatch/langwatch/commit/40530a2de08ce796dcc4ad9a0a97cd661044dbf1))

### Miscellaneous

- trigger release ([#1011](https://github.com/langwatch/langwatch/issues/1011)) ([6173f53](https://github.com/langwatch/langwatch/commit/6173f53b041d9ee7e6b930270224954ba3c6621e))

## [0.8.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.7.2...python-sdk@v0.8.0) (2025-12-16)

### Features

- implement FetchPolicy enum for Python SDK ([#989](https://github.com/langwatch/langwatch/issues/989)) ([43de904](https://github.com/langwatch/langwatch/commit/43de904de08ec54a78aece35da155a8a3cb4289d))

### Bug Fixes

- rerun evaluations if new spans arrive even after 30s but less than 1h ([79ba316](https://github.com/langwatch/langwatch/commit/79ba3163c64f224e3d2b640b5340f1503fc57c48))

## [0.7.2](https://github.com/langwatch/langwatch/compare/python-sdk@v0.7.1...python-sdk@v0.7.2) (2025-12-03)

### Bug Fixes

- **python-sdk:** add httpx.ReadTimeout to transient error skip list ([#910](https://github.com/langwatch/langwatch/issues/910)) ([dbdae14](https://github.com/langwatch/langwatch/commit/dbdae1465b5da364aa23097d9d91ff2072ee6d13)), closes [#909](https://github.com/langwatch/langwatch/issues/909)

## [0.7.1](https://github.com/langwatch/langwatch/compare/python-sdk@v0.7.0...python-sdk@v0.7.1) (2025-11-28)

### Bug Fixes

- **prompts:** make prompts.get throw error instead of returning null/undefined ([#867](https://github.com/langwatch/langwatch/issues/867)) ([9705201](https://github.com/langwatch/langwatch/commit/97052015061f40fc63069c78bb1e702cbf12fa29))

## [0.7.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.6.1...python-sdk@v0.7.0) (2025-11-05)

### Features

- support langchain/langgraph 1.0.0 in python sdk ([#780](https://github.com/langwatch/langwatch/issues/780)) ([70d4814](https://github.com/langwatch/langwatch/commit/70d4814528465d8e58d1ab4f82849ea13d6f564d))

### Bug Fixes

- parsing of Long values comming from Strands, add support for gen_ai.server.time_to_first_token ([c060766](https://github.com/langwatch/langwatch/commit/c060766fa093a6c6a881244267c1ed9929c9246b))

## [0.6.1](https://github.com/langwatch/langwatch/compare/python-sdk@v0.6.0...python-sdk@v0.6.1) (2025-10-31)

### Bug Fixes

- dataset slug name sync ([#759](https://github.com/langwatch/langwatch/issues/759)) ([d9f87e4](https://github.com/langwatch/langwatch/commit/d9f87e4dc4df610e876f931094d3e86f2c5254d1))

## [0.6.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.5.1...python-sdk@v0.6.0) (2025-10-31)

### Features

- upgrade to DSPy v3 🎉 ([#752](https://github.com/langwatch/langwatch/issues/752)) ([9833bbb](https://github.com/langwatch/langwatch/commit/9833bbb2b1e1c210350dbea6c502a8f0e624badc))

### Bug Fixes

- dataset routes ([#756](https://github.com/langwatch/langwatch/issues/756)) ([da736e0](https://github.com/langwatch/langwatch/commit/da736e025280208ceed620cd1bb8c43366120f0e))

## [0.5.1](https://github.com/langwatch/langwatch/compare/python-sdk@v0.5.0...python-sdk@v0.5.1) (2025-10-24)

### Miscellaneous

- add span count and weight details for better debugging of immense traces ([2be915e](https://github.com/langwatch/langwatch/commit/2be915e1735c0632caac8d8082f632d461643967))

## [0.5.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.4.2...python-sdk@v0.5.0) (2025-10-13)

### Features

- add support for otel /metrics endpoint for genai metrics ([#680](https://github.com/langwatch/langwatch/issues/680)) ([14bec0d](https://github.com/langwatch/langwatch/commit/14bec0d70d4c645d409b2b18a8f6219515563aed))

### Miscellaneous

- update to allow first_token_ms ([#702](https://github.com/langwatch/langwatch/issues/702)) ([38ffd34](https://github.com/langwatch/langwatch/commit/38ffd34f90e49c866690747c0e36b43a867cc698))
- update version 0.5 ([#704](https://github.com/langwatch/langwatch/issues/704)) ([615510f](https://github.com/langwatch/langwatch/commit/615510fa04ebe3c33635d0edcd3e8f7faeaabb52))

## [0.4.2](https://github.com/langwatch/langwatch/compare/python-sdk@v0.4.1...python-sdk@v0.4.2) (2025-09-22)

### Bug Fixes

- downgrade litellm dependency due to https://github.com/BerriAI/litellm/issues/14145 preventing to build it on lambda ([066d97c](https://github.com/langwatch/langwatch/commit/066d97c26252c82f9143e36427782c7af19912a2))

## [0.4.1](https://github.com/langwatch/langwatch/compare/python-sdk@v0.4.0...python-sdk@v0.4.1) (2025-09-19)

### Bug Fixes

- prompt tracing ([#653](https://github.com/langwatch/langwatch/issues/653)) ([9d39650](https://github.com/langwatch/langwatch/commit/9d39650435d6f32f040838935a89c037e47124f6))

## [0.4.0](https://github.com/langwatch/langwatch/compare/python-sdk@v0.3.2...python-sdk@v0.4.0) (2025-09-19)

### Features

- add crewai open telemetry ([#549](https://github.com/langwatch/langwatch/issues/549)) ([e47bc67](https://github.com/langwatch/langwatch/commit/e47bc67135cc6019ddc67a89d610b92a81ed2c10))
- allow to set the run_id manually ([93417de](https://github.com/langwatch/langwatch/commit/93417de88e4115bf63edf8b83976d0ffd98954a4))
- allow to track dspy evaluators as well (by @WSJUSA) ([#488](https://github.com/langwatch/langwatch/issues/488)) ([1b79275](https://github.com/langwatch/langwatch/commit/1b792750000fdc2295962699823ae24a3ec0354c))
- bump it all from gpt-4o-mini to gpt-5 ([e2fb8bb](https://github.com/langwatch/langwatch/commit/e2fb8bb95048807b4a9d5713d41e6559e72da012))
- expand prompts support in python sdk ([#540](https://github.com/langwatch/langwatch/issues/540)) ([f7cd8b2](https://github.com/langwatch/langwatch/commit/f7cd8b233258df270a0f383052a4349b587e8b8d))
- guaranteed availability python ([#633](https://github.com/langwatch/langwatch/issues/633)) ([1818542](https://github.com/langwatch/langwatch/commit/1818542bdacced509a66465c5641f33572fafe3c))
- prompt handle UI ([#516](https://github.com/langwatch/langwatch/issues/516)) ([d812ed9](https://github.com/langwatch/langwatch/commit/d812ed92601b3114bd53cd90ba37f0d9a58d8bf7))
- python sdk tracing improvements ([#572](https://github.com/langwatch/langwatch/issues/572)) ([8448ed1](https://github.com/langwatch/langwatch/commit/8448ed1facebfffd367f3105f816bb985a2ffcef))
- support getting prompt with version number in python sdk ([#563](https://github.com/langwatch/langwatch/issues/563)) ([119cc2b](https://github.com/langwatch/langwatch/commit/119cc2bff3e232d9e0ec3f0c36c9ebd2a63967e7))
- workflow get dataset from api ([#405](https://github.com/langwatch/langwatch/issues/405)) ([705d3f1](https://github.com/langwatch/langwatch/commit/705d3f1a65fa4a8f462434a8f5ea1084b97aff16))

### Bug Fixes

- add missing dependency for langwatch ([93b66cc](https://github.com/langwatch/langwatch/commit/93b66cc466c669bc08ddb3ceeda829f6cd79cbad))
- add pyyaml as dep ([#648](https://github.com/langwatch/langwatch/issues/648)) ([083f7bd](https://github.com/langwatch/langwatch/commit/083f7bd8acdaffc1480c3b77c7afe9ec09b04389))
- add setting to batch evals ([#551](https://github.com/langwatch/langwatch/issues/551)) ([0b2cff6](https://github.com/langwatch/langwatch/commit/0b2cff6bcbd4edbf5e2485217d8cc6d92bca5087))
- copro logger patching in dspy ([#465](https://github.com/langwatch/langwatch/issues/465)) ([4cec023](https://github.com/langwatch/langwatch/commit/4cec023afd274bf2983fb26ce2a094d08b836d31))
- disallow non-named params to avoid confusing users ([#565](https://github.com/langwatch/langwatch/issues/565)) ([92fbeb7](https://github.com/langwatch/langwatch/commit/92fbeb7c48daffdc2c054b1cb0402e86e84390ea))
- dspy optimization studio fixes for template adapter ([#477](https://github.com/langwatch/langwatch/issues/477)) ([1231a14](https://github.com/langwatch/langwatch/commit/1231a14c08fc2e9481728adb1d61a05eb12ac95e))
- get rid of context for tracking current span, rely exclusively on the opentelemetry one instead, fixing out-of-parent spans ([#595](https://github.com/langwatch/langwatch/issues/595)) ([ee41980](https://github.com/langwatch/langwatch/commit/ee41980453f380a4d2954970a6aed2061ebae9c8))
- helm improvements ([#450](https://github.com/langwatch/langwatch/issues/450)) ([d0a7da2](https://github.com/langwatch/langwatch/commit/d0a7da240b3a792fb2ae4e4465cd87d0388cb916))
- import `get_current_span` from the correct location in litellm autotrack ([#542](https://github.com/langwatch/langwatch/issues/542)) ([082869d](https://github.com/langwatch/langwatch/commit/082869d50c6f97fe9ffcf83eb097dad67e4c1900))
- missing attributes on trace ([#646](https://github.com/langwatch/langwatch/issues/646)) ([ac7ea8b](https://github.com/langwatch/langwatch/commit/ac7ea8b36ce903027fa5ea1970530f2420caec18))
- multithread tracing on python-sdk ([#411](https://github.com/langwatch/langwatch/issues/411)) ([4be3c19](https://github.com/langwatch/langwatch/commit/4be3c197735d4c9624686cd168bdcf15632c2c32))
- only trace if tracing is enabled ([3bfd454](https://github.com/langwatch/langwatch/commit/3bfd4542b6811bde92031f289db646e502e0ab85))
- prep for python-sdk@0.2.0rc5 ([#292](https://github.com/langwatch/langwatch/issues/292)) ([d380fcd](https://github.com/langwatch/langwatch/commit/d380fcd3d6e67259f39ee479beaad9f12d36ac3d))
- preparing python sdk rc3 ([#255](https://github.com/langwatch/langwatch/issues/255)) ([4f9a5db](https://github.com/langwatch/langwatch/commit/4f9a5dbdefc696168508be6c45701bc1761e98c4))
- processing json schema with enums on the studio and dspy lazy import ([#435](https://github.com/langwatch/langwatch/issues/435)) ([9fc6e1e](https://github.com/langwatch/langwatch/commit/9fc6e1e9af7de970b8b2d234012de326fd7727e8))
- python sdk preparation for rc3-pt2 ([#258](https://github.com/langwatch/langwatch/issues/258)) ([493bd77](https://github.com/langwatch/langwatch/commit/493bd77129a0624c963152a40e4194a1b0e777d1))
- python-sdk instrumentation no need to set current span as parent as that the default ([231c8a1](https://github.com/langwatch/langwatch/commit/231c8a15a77423f395bf254d8ba0e16a75ede807))
- remove dspy and litellm from being mandatory dependencies and update strands version ([#578](https://github.com/langwatch/langwatch/issues/578)) ([0af71f8](https://github.com/langwatch/langwatch/commit/0af71f89b64cde5a5dfbc6384a39784198f21a9e))
- replace nanoid with pksuid and remove it from openai tracer ([b4116d7](https://github.com/langwatch/langwatch/commit/b4116d704592e7e92ceee7e6a75b05b69e7596e3))
- set do_not_trace for custom evals and add a mutable way to disable sending at runtime, fixing problem of reused runtimes and infinite loops in a real time eval evaluating itself and tracing ([f7d3a9f](https://github.com/langwatch/langwatch/commit/f7d3a9fde30d95efb8341c895539dff6b722c688))
- set the api key properly on every event ([#419](https://github.com/langwatch/langwatch/issues/419)) ([b98b560](https://github.com/langwatch/langwatch/commit/b98b56098632b9c4f89980b37280a12d2e219977))
- simplify truncation logic ([2e65ca2](https://github.com/langwatch/langwatch/commit/2e65ca2cf1dbcdf656791827f577fd5d1f44902a))
- skip auto setup without api key ([#609](https://github.com/langwatch/langwatch/issues/609)) ([1753982](https://github.com/langwatch/langwatch/commit/1753982a8d62a48d6ead55246262acfacd4cecdc))
- span merging ([#615](https://github.com/langwatch/langwatch/issues/615)) ([e92eed0](https://github.com/langwatch/langwatch/commit/e92eed0d2fa146d4f7e53fb3ff8c416b3c7c5fa4))
- truncate and an utf-8 safer maner to ensure byte size limits ([3549421](https://github.com/langwatch/langwatch/commit/3549421c40c0e69de3fbdc33d45a372c8938d9fe))
- update nlp with latest python sdk ([#408](https://github.com/langwatch/langwatch/issues/408)) ([c0b64d1](https://github.com/langwatch/langwatch/commit/c0b64d185fa0669ea3985dc603b964584fa65fd4))
- update the metadata when multiple get_current_trace().update happens instead of replacing it ([13b6921](https://github.com/langwatch/langwatch/commit/13b692103db0b24b3c769998b156dcc87ebb92f1))

### Miscellaneous

- add google adk example ([#564](https://github.com/langwatch/langwatch/issues/564)) ([8165344](https://github.com/langwatch/langwatch/commit/8165344de410e0474ef9474b1b49f16033ed7e60))
- added more tests for client ([#418](https://github.com/langwatch/langwatch/issues/418)) ([e7b067b](https://github.com/langwatch/langwatch/commit/e7b067b9bf735f7feaf7f66fe4d6b27b3171243d))
- bump to v0.2.3 ([f648f4d](https://github.com/langwatch/langwatch/commit/f648f4dcbdb1cd87369d90e6ab756e652ab03e1e))
- metadata tests to catch regressions in the python sdk ([#452](https://github.com/langwatch/langwatch/issues/452)) ([ab32758](https://github.com/langwatch/langwatch/commit/ab327585e9782a0bfe0a324d1356c0e39c0e11fe))
- python sdk setup/trace improvements, and strands example update ([#581](https://github.com/langwatch/langwatch/issues/581)) ([95c1833](https://github.com/langwatch/langwatch/commit/95c18339e3228482c2e9d90babdd9828dc21250e))
- release main ([#639](https://github.com/langwatch/langwatch/issues/639)) ([662b654](https://github.com/langwatch/langwatch/commit/662b654e522b3453628b883a7009b3bf95ef8645))
- release main ([#644](https://github.com/langwatch/langwatch/issues/644)) ([702e5d1](https://github.com/langwatch/langwatch/commit/702e5d1120a635537e6e2d4c6817156debe366fb))
- update python sdk to support Python 3.13 ([#557](https://github.com/langwatch/langwatch/issues/557)) ([d982a80](https://github.com/langwatch/langwatch/commit/d982a807be867df52c75aadaa2fb479b81d794d4))
- update python version ([#552](https://github.com/langwatch/langwatch/issues/552)) ([14a2ea6](https://github.com/langwatch/langwatch/commit/14a2ea61297c1a690c8f1d4dbf31c31547bea41c))

### Documentation

- add pdf parsing evaluation example ([0e5bd93](https://github.com/langwatch/langwatch/commit/0e5bd93735c4a5ee815d54962955aa75e3bb996b))
- update offline evaluation example with an image ([509f00b](https://github.com/langwatch/langwatch/commit/509f00b297f4356e2598cacfc1741f030f99dacf))

### Code Refactoring

- improved type safety and SRP services ([#611](https://github.com/langwatch/langwatch/issues/611)) ([1270e4b](https://github.com/langwatch/langwatch/commit/1270e4b1ef3447d65d2d0fb9b5264a3d5a727547))
- split collector and processor helathchecks endpoints ([#399](https://github.com/langwatch/langwatch/issues/399)) ([0eefbe5](https://github.com/langwatch/langwatch/commit/0eefbe52aa56dea45d3f8526d120f0f7c3c53843))

## [0.3.1](https://github.com/langwatch/langwatch/compare/python-sdk@v0.3.0...python-sdk@v0.3.1) (2025-09-19)

### Bug Fixes

- missing attributes on trace ([#646](https://github.com/langwatch/langwatch/issues/646)) ([ac7ea8b](https://github.com/langwatch/langwatch/commit/ac7ea8b36ce903027fa5ea1970530f2420caec18))

## [0.3.0](https://github.com/langwatch/langwatch/compare/python-sdk@0.2.19...python-sdk@v0.3.0) (2025-09-18)

### Features

- bump it all from gpt-4o-mini to gpt-5 ([e2fb8bb](https://github.com/langwatch/langwatch/commit/e2fb8bb95048807b4a9d5713d41e6559e72da012))
- guaranteed availability python ([#633](https://github.com/langwatch/langwatch/issues/633)) ([1818542](https://github.com/langwatch/langwatch/commit/1818542bdacced509a66465c5641f33572fafe3c))

### Bug Fixes

- simplify truncation logic ([2e65ca2](https://github.com/langwatch/langwatch/commit/2e65ca2cf1dbcdf656791827f577fd5d1f44902a))
- span merging ([#615](https://github.com/langwatch/langwatch/issues/615)) ([e92eed0](https://github.com/langwatch/langwatch/commit/e92eed0d2fa146d4f7e53fb3ff8c416b3c7c5fa4))
- truncate and an utf-8 safer maner to ensure byte size limits ([3549421](https://github.com/langwatch/langwatch/commit/3549421c40c0e69de3fbdc33d45a372c8938d9fe))

### Code Refactoring

- improved type safety and SRP services ([#611](https://github.com/langwatch/langwatch/issues/611)) ([1270e4b](https://github.com/langwatch/langwatch/commit/1270e4b1ef3447d65d2d0fb9b5264a3d5a727547))

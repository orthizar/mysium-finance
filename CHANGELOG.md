# Changelog

## [0.10.1](https://github.com/orthizar/mysium-finance/compare/v0.10.0...v0.10.1) (2026-12-28)


### Dependencies

* bump oven/bun from 1.4.5-alpine to 1.5.0-alpine in the docker-images group ([#251](https://github.com/orthizar/mysium-finance/issues/251)) ([9c841fe](https://github.com/orthizar/mysium-finance/commit/9c841fe11a171e57259790265df98b343cd86007))
* **deps:** bump the bun-minor-patch group with 4 updates ([#252](https://github.com/orthizar/mysium-finance/issues/252)) ([70f5cc2](https://github.com/orthizar/mysium-finance/commit/70f5cc25da68c1601a32a99c45dc3bedf1db9077))

## [0.10.0](https://github.com/orthizar/mysium-finance/compare/v0.9.0...v0.10.0) (2026-12-27)


### ⚠ BREAKING CHANGES

* **server:** the upgrade is one-way: once upgraded, an older image can no longer import statements. Back up first; going back means restoring the backup. The CSV export has new columns.

### Features

* **core:** anonymise Swissquote, Revolut crypto and scanned 3a documents ([#225](https://github.com/orthizar/mysium-finance/issues/225)) ([7d791e3](https://github.com/orthizar/mysium-finance/commit/7d791e3f221051d85b1934396d4025d4ed302cf5))
* **server:** foreign-currency accounts ([#249](https://github.com/orthizar/mysium-finance/issues/249)) ([b92a4af](https://github.com/orthizar/mysium-finance/commit/b92a4af5530ecb8efef05baa1997bc054c95a10e))


### Bug Fixes

* **core:** name foreign card purchases after the merchant ([#236](https://github.com/orthizar/mysium-finance/issues/236)) ([30ad0a6](https://github.com/orthizar/mysium-finance/commit/30ad0a6272ccd35c9aee4661635d62e8599d0145)), refs [#235](https://github.com/orthizar/mysium-finance/issues/235)

## [0.9.0](https://github.com/orthizar/mysium-finance/compare/v0.8.0...v0.9.0) (2026-12-26)


### Features

* **core:** parse Yuh account statements ([#208](https://github.com/orthizar/mysium-finance/issues/208)) ([770b6dc](https://github.com/orthizar/mysium-finance/commit/770b6dce9a6ca918c1ad7fcb847ca71d5a255d57))
* **core:** read Clientis, Valiant and Raiffeisen year-end statements ([#205](https://github.com/orthizar/mysium-finance/issues/205)) ([ccd5c78](https://github.com/orthizar/mysium-finance/commit/ccd5c7837630cc2870fa1e1d8721f3f437e91567)), refs [#204](https://github.com/orthizar/mysium-finance/issues/204)
* **core:** read Swissquote tax documents and the Revolut crypto statement ([#213](https://github.com/orthizar/mysium-finance/issues/213)) ([9bf48ac](https://github.com/orthizar/mysium-finance/commit/9bf48ace75348f6a3d11513d381ea06452084c9c)), refs [#211](https://github.com/orthizar/mysium-finance/issues/211)
* import Pillar 3a contribution certificates ([#218](https://github.com/orthizar/mysium-finance/issues/218)) ([df8c51f](https://github.com/orthizar/mysium-finance/commit/df8c51f373a0dff74008d5750afbf44e6eab4b93)), refs [#216](https://github.com/orthizar/mysium-finance/issues/216)
* read health insurer statements, private to their uploader by default ([#209](https://github.com/orthizar/mysium-finance/issues/209)) ([8c8b155](https://github.com/orthizar/mysium-finance/commit/8c8b1559398f95c4021c8cc6f043dd58474ad8d9)), refs [#210](https://github.com/orthizar/mysium-finance/issues/210)


### Bug Fixes

* **core:** read real e-tax statements and the depot number on fund documents ([#203](https://github.com/orthizar/mysium-finance/issues/203)) ([0c3d0d5](https://github.com/orthizar/mysium-finance/commit/0c3d0d5fb8b4a93a357394d2abd86ce54c10a00d))
* **core:** read salary certificates with page footers and margin noise ([#201](https://github.com/orthizar/mysium-finance/issues/201)) ([786979a](https://github.com/orthizar/mysium-finance/commit/786979aa9351d81e87fbe7e7bef108939754d086))
* **core:** whiten shaded boxes before OCR of scanned PDFs ([#222](https://github.com/orthizar/mysium-finance/issues/222)) ([f6d84ef](https://github.com/orthizar/mysium-finance/commit/f6d84efc39aeb599236609a6b692cf591beef162)), refs [#220](https://github.com/orthizar/mysium-finance/issues/220)

## [0.8.0](https://github.com/orthizar/mysium-finance/compare/v0.7.0...v0.8.0) (2026-12-25)


### Features

* background jobs screen under Settings ([#180](https://github.com/orthizar/mysium-finance/issues/180)) ([e1bedb4](https://github.com/orthizar/mysium-finance/commit/e1bedb40ff19468a1f6789df56241b36eea27c27)), refs [#179](https://github.com/orthizar/mysium-finance/issues/179)
* every source of a booking is kept, and Wallet payments become bookings ([#190](https://github.com/orthizar/mysium-finance/issues/190)) ([c61eeb9](https://github.com/orthizar/mysium-finance/commit/c61eeb9c88cf14989518779f467d75312f2c5060)), refs [#148](https://github.com/orthizar/mysium-finance/issues/148)


### Bug Fixes

* **core:** never file money going out under an income category ([#172](https://github.com/orthizar/mysium-finance/issues/172)) ([c8c12ef](https://github.com/orthizar/mysium-finance/commit/c8c12efc7cebbdef82c41bdcee93ebfc9eac2e10)), refs [#162](https://github.com/orthizar/mysium-finance/issues/162)
* **core:** parser checks state whether a value is money or a count ([#184](https://github.com/orthizar/mysium-finance/issues/184)) ([664130a](https://github.com/orthizar/mysium-finance/commit/664130a77688c5e5bd9bbb1df73b93ab2857837f)), refs [#183](https://github.com/orthizar/mysium-finance/issues/183)
* pass the OCR, username claim and shortcut settings through compose ([#178](https://github.com/orthizar/mysium-finance/issues/178)) ([2339cd5](https://github.com/orthizar/mysium-finance/commit/2339cd552b97029c9296eefc5ccb1629641bd23b)), refs [#177](https://github.com/orthizar/mysium-finance/issues/177)
* **server:** check the upload token before reading the request body ([#182](https://github.com/orthizar/mysium-finance/issues/182)) ([a8ae16c](https://github.com/orthizar/mysium-finance/commit/a8ae16cc3cf69d9c558e87d362cb8c26acc39686)), refs [#181](https://github.com/orthizar/mysium-finance/issues/181)
* **server:** make merchants, category filters and shares agree with the totals ([#192](https://github.com/orthizar/mysium-finance/issues/192)) ([c0bb8b9](https://github.com/orthizar/mysium-finance/commit/c0bb8b9ca9453ef8c4d927617599005a05580b5e)), refs [#191](https://github.com/orthizar/mysium-finance/issues/191)
* wait for the real database server before migrating ([#188](https://github.com/orthizar/mysium-finance/issues/188)) ([cbe635b](https://github.com/orthizar/mysium-finance/commit/cbe635b88def2a662d3a49ceecbf00a97a563b76)), refs [#187](https://github.com/orthizar/mysium-finance/issues/187)
* **web:** negative amounts, no figure flash, larger booking links ([#174](https://github.com/orthizar/mysium-finance/issues/174)) ([53bb89c](https://github.com/orthizar/mysium-finance/commit/53bb89c708eb7d1dd0f3052bcf6652f0fde68b35)), refs [#173](https://github.com/orthizar/mysium-finance/issues/173)

## [0.7.0](https://github.com/orthizar/mysium-finance/compare/v0.6.0...v0.7.0) (2026-12-24)


### Features

* **web:** new design: four tabs, data tables, insights and a document page ([#160](https://github.com/orthizar/mysium-finance/issues/160)) ([e1c82e4](https://github.com/orthizar/mysium-finance/commit/e1c82e413eef4be2ae364504ff795071765ef541))

## [0.6.0](https://github.com/orthizar/mysium-finance/compare/v0.5.0...v0.6.0) (2026-12-24)


### Features

* model suggestions for categories and unknown layouts, held for review ([#144](https://github.com/orthizar/mysium-finance/issues/144)) ([64432eb](https://github.com/orthizar/mysium-finance/commit/64432eb252e33604eac13369b294d9ccdb8c6b50))

## [0.5.0](https://github.com/orthizar/mysium-finance/compare/v0.4.0...v0.5.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* upgrading from 0.4.0 or earlier is not automatic. Back up, then follow docs/upgrading.md: create the database roles and run migrate once before starting the new version.

### Features

* book scanned statements after confirmation ([#138](https://github.com/orthizar/mysium-finance/issues/138)) ([053d884](https://github.com/orthizar/mysium-finance/commit/053d884a7a0f6a3e3786f0aeec286cfbc8c9e673)), refs [#63](https://github.com/orthizar/mysium-finance/issues/63)
* **core:** parser plug-in contract, registry and synthetic fixtures ([#104](https://github.com/orthizar/mysium-finance/issues/104)) ([e7dc52b](https://github.com/orthizar/mysium-finance/commit/e7dc52bc790ac35591799e04150a36a0f4df7679))
* **core:** PDF anonymiser, synthetic generator and contributor guide ([#120](https://github.com/orthizar/mysium-finance/issues/120)) ([b446e89](https://github.com/orthizar/mysium-finance/commit/b446e891b438e84064cce84dcfc0e98db5f9b773))
* **core:** pluggable storage for original documents (local or S3) ([#103](https://github.com/orthizar/mysium-finance/issues/103)) ([aeaecef](https://github.com/orthizar/mysium-finance/commit/aeaecefa1df02a872a80d0219b4a18af97c989a5))
* delete uploaded files and report on stored originals ([#113](https://github.com/orthizar/mysium-finance/issues/113)) ([9819983](https://github.com/orthizar/mysium-finance/commit/9819983a736d4e4298998c3293e87a5a4d2ebdd2))
* household management and private accounts UI (RFC 0001 stage 4) ([#96](https://github.com/orthizar/mysium-finance/issues/96)) ([84f87bf](https://github.com/orthizar/mysium-finance/commit/84f87bf292d10834e4d09967405e1391e2774e76))
* import the eCH-0196 e-tax statement ([#133](https://github.com/orthizar/mysium-finance/issues/133)) ([6f6bef4](https://github.com/orthizar/mysium-finance/commit/6f6bef4ad20377ae419c74b96cbe20b67c50a723)), refs [#18](https://github.com/orthizar/mysium-finance/issues/18)
* inference provider adapters with household and owner opt-in ([#139](https://github.com/orthizar/mysium-finance/issues/139)) ([cbc18a6](https://github.com/orthizar/mysium-finance/commit/cbc18a67ac7415d28fe023490ecfa87b8b6af4a7)), refs [#22](https://github.com/orthizar/mysium-finance/issues/22)
* one ingest path for every document ([#114](https://github.com/orthizar/mysium-finance/issues/114)) ([970e30d](https://github.com/orthizar/mysium-finance/commit/970e30d4ab95318717cb056a18e8bc61805879b2))
* price ledger with opt-in Kraken crypto prices ([#137](https://github.com/orthizar/mysium-finance/issues/137)) ([a94140f](https://github.com/orthizar/mysium-finance/commit/a94140fba5b637b1a5abd17e1e00e9b63fd1513d)), refs [#15](https://github.com/orthizar/mysium-finance/issues/15)
* read receipts, match them to bookings and split spending ([#143](https://github.com/orthizar/mysium-finance/issues/143)) ([ac3728e](https://github.com/orthizar/mysium-finance/commit/ac3728e4d01b238e5227c18ba014052f0d623be0)), refs [#23](https://github.com/orthizar/mysium-finance/issues/23)
* review inbox actions for held documents ([#128](https://github.com/orthizar/mysium-finance/issues/128)) ([8652020](https://github.com/orthizar/mysium-finance/commit/86520204662b7ee0c35eecbfff7d3114b6e05629)), refs [#127](https://github.com/orthizar/mysium-finance/issues/127)
* row-level security and the finance_app role (RFC 0001 stage 3) ([#95](https://github.com/orthizar/mysium-finance/issues/95)) ([28c16ae](https://github.com/orthizar/mysium-finance/commit/28c16ae5610c5102193e9dc76abe8610a6f67f7b))
* scope all data by household and private_to (RFC 0001 stage 2) ([#94](https://github.com/orthizar/mysium-finance/issues/94)) ([d61162c](https://github.com/orthizar/mysium-finance/commit/d61162c16ea60456b7cff19f72a048ebde68ee1a))
* storage report in Settings and a startup storage check ([#126](https://github.com/orthizar/mysium-finance/issues/126)) ([ffe5e85](https://github.com/orthizar/mysium-finance/commit/ffe5e85b328a60539997d80a4d105936e075028e)), refs [#125](https://github.com/orthizar/mysium-finance/issues/125)
* upgrading from 0.4.0 needs new database roles and a one-off migrate step (docs/upgrading.md) ([00ca6b5](https://github.com/orthizar/mysium-finance/commit/00ca6b52c73bebacecf12435af58db88ecaff769))
* **web:** create, test and choose CSV mappings ([#115](https://github.com/orthizar/mysium-finance/issues/115)) ([be93adb](https://github.com/orthizar/mysium-finance/commit/be93adbc07cd0f5fa2438860e46d5870d9b3548f)), refs [#60](https://github.com/orthizar/mysium-finance/issues/60)
* **web:** fee ledger view and depot assignment ([#117](https://github.com/orthizar/mysium-finance/issues/117)) ([648e388](https://github.com/orthizar/mysium-finance/commit/648e3886f8cb902f24100f6aded32a3eec18127e)), refs [#61](https://github.com/orthizar/mysium-finance/issues/61)


### Bug Fixes

* **core:** a statement without a closing balance does not reconcile ([#102](https://github.com/orthizar/mysium-finance/issues/102)) ([ff25def](https://github.com/orthizar/mysium-finance/commit/ff25def06160d7d2093d5788dd631318a2da4289))
* **core:** db:generate writes a full snapshot ([#140](https://github.com/orthizar/mysium-finance/issues/140)) ([3f7bfc3](https://github.com/orthizar/mysium-finance/commit/3f7bfc3c3d27811528a79159d1a0a939b0414e8d)), refs [#134](https://github.com/orthizar/mysium-finance/issues/134)
* **core:** do not print the value of a _FILE variable ([#142](https://github.com/orthizar/mysium-finance/issues/142)) ([24eb649](https://github.com/orthizar/mysium-finance/commit/24eb6493c1a9446613adedae00723073471037e8)), refs [#141](https://github.com/orthizar/mysium-finance/issues/141)
* **core:** salary beats seed expense rules ([#136](https://github.com/orthizar/mysium-finance/issues/136)) ([8f9a5af](https://github.com/orthizar/mysium-finance/commit/8f9a5af11bca361a2f2f0ccafbd55b2ccf9c2623)), refs [#135](https://github.com/orthizar/mysium-finance/issues/135)
* **core:** send incomplete or concatenated documents to review ([#109](https://github.com/orthizar/mysium-finance/issues/109)) ([1be13a5](https://github.com/orthizar/mysium-finance/commit/1be13a54147178850d6be387d70eb20637ed15ef))
* keep identical holdings, trades and fees of different depots ([#124](https://github.com/orthizar/mysium-finance/issues/124)) ([e454bdc](https://github.com/orthizar/mysium-finance/commit/e454bdc372151cca81c587250adc9ece96ae75d1)), refs [#123](https://github.com/orthizar/mysium-finance/issues/123)
* **server:** keep categories and payback links across a re-parse ([#112](https://github.com/orthizar/mysium-finance/issues/112)) ([2afbfd5](https://github.com/orthizar/mysium-finance/commit/2afbfd5ccb67b2bf53b53f71d24bea4c39a53ced))
* **server:** net only refunds and paybacks of spending in Money out ([#132](https://github.com/orthizar/mysium-finance/issues/132)) ([4204e27](https://github.com/orthizar/mysium-finance/commit/4204e276763ed38a64cead0a68a604562f716d16)), refs [#131](https://github.com/orthizar/mysium-finance/issues/131)
* upgrade and new-install failures, and an upgrade guide ([#119](https://github.com/orthizar/mysium-finance/issues/119)) ([5f3ad6e](https://github.com/orthizar/mysium-finance/commit/5f3ad6ef84861ed86ae81b6ea9c40544eebc40e4)), refs [#118](https://github.com/orthizar/mysium-finance/issues/118)
* **web:** accessibility and silent failures, classifier abstains with one category ([#130](https://github.com/orthizar/mysium-finance/issues/130)) ([fd1e6d4](https://github.com/orthizar/mysium-finance/commit/fd1e6d4680fdbe4a4a5227f153112c2f7b970401)), refs [#129](https://github.com/orthizar/mysium-finance/issues/129)


### Dependencies

* **deps:** bump hono from 5.0.2 to 5.0.3 in the bun-minor-patch group ([#97](https://github.com/orthizar/mysium-finance/issues/97)) ([9ae2f47](https://github.com/orthizar/mysium-finance/commit/9ae2f4711efec6361ca9724b14b4ea859001eafc))


### Security

* stored XSS via uploaded XML, session revocation and archive limits (GHSA-5v34-55q3-wmg2) ([e49241d](https://github.com/orthizar/mysium-finance/commit/e49241ddd84a7538e36a435c8421ab30dd14d423))

## [0.4.0](https://github.com/orthizar/mysium-finance/compare/v0.3.0...v0.4.0) (2026-12-18)


### Features

* **core:** a typed Drizzle client over the shared pool ([#84](https://github.com/orthizar/mysium-finance/issues/84)) ([437fbf7](https://github.com/orthizar/mysium-finance/commit/437fbf7e6be46c20bf1112565dd3b790b505d4ff))
* **core:** Drizzle schema, snapshot and drift check (RFC 0002 step 1) ([#76](https://github.com/orthizar/mysium-finance/issues/76)) ([7cdcf49](https://github.com/orthizar/mysium-finance/commit/7cdcf49a27529e4e9e22f6139f5e78933700f92a))
* stable OIDC identity, users and households (RFC 0001 stage 1) ([#92](https://github.com/orthizar/mysium-finance/issues/92)) ([47d42fc](https://github.com/orthizar/mysium-finance/commit/47d42fc76f5da17ec72f723a755d370d5c1cdb4e))


### Bug Fixes

* **core:** linear-time regex checks on text from uploaded PDFs ([#78](https://github.com/orthizar/mysium-finance/issues/78)) ([afb678f](https://github.com/orthizar/mysium-finance/commit/afb678f0469a527fea39e4adec94869da7ce4d3b))
* **core:** scan card booking lines instead of matching them with a regex ([#82](https://github.com/orthizar/mysium-finance/issues/82)) ([0503394](https://github.com/orthizar/mysium-finance/commit/0503394c9cd66e02d2259fdcb59c5de67b3d0a6f))


### Dependencies

* **deps:** bump pdfjs-dist from 5.4.296 to 6.5.438 ([#31](https://github.com/orthizar/mysium-finance/issues/31)) ([13a0a77](https://github.com/orthizar/mysium-finance/commit/13a0a77b4ff9a6db4d882dbecc0eed643021606d))

## [0.3.0](https://github.com/orthizar/mysium-finance/compare/v0.2.2...v0.3.0) (2026-12-18)


### Features

* **core:** compute insight aggregates and gate insight text ([#48](https://github.com/orthizar/mysium-finance/issues/48)) ([24eacc7](https://github.com/orthizar/mysium-finance/commit/24eacc7c7548b070d15f55ddd7ce4bb06f6c8ec9))
* **core:** declarative CSV mapping per bank ([#45](https://github.com/orthizar/mysium-finance/issues/45)) ([61af3b5](https://github.com/orthizar/mysium-finance/commit/61af3b5004e33545ac6bbf7c512df010a9b0a535))
* **core:** derive PARSER_VERSION from the parser sources ([#56](https://github.com/orthizar/mysium-finance/issues/56)) ([4872d69](https://github.com/orthizar/mysium-finance/commit/4872d69a49e3bf13aea62130e0b3b433512e6ead))
* **core:** import ISO 20022 camt.053 statements ([#44](https://github.com/orthizar/mysium-finance/issues/44)) ([78b5fbd](https://github.com/orthizar/mysium-finance/commit/78b5fbde7e20be6136005820900a0b3ffcc1cdf1))
* **core:** OCR for photos and image-only PDFs ([#49](https://github.com/orthizar/mysium-finance/issues/49)) ([7dafe30](https://github.com/orthizar/mysium-finance/commit/7dafe3062a906ad7c830bf71d43041b4a49c6459))
* **core:** parse Swiss salary certificates ([#47](https://github.com/orthizar/mysium-finance/issues/47)) ([c13e5e0](https://github.com/orthizar/mysium-finance/commit/c13e5e09e6cd1e5a90849d7b6969e3c839c8669a))
* **core:** record investment fees in a separate ledger ([#46](https://github.com/orthizar/mysium-finance/issues/46)) ([6a0efb0](https://github.com/orthizar/mysium-finance/commit/6a0efb0c0166fa1e865fc85e1d705fb1eb778f74))


### Bug Fixes

* **core:** join every digit group of amounts of a million or more ([#52](https://github.com/orthizar/mysium-finance/issues/52)) ([49a57d8](https://github.com/orthizar/mysium-finance/commit/49a57d82b764488a57c5567f83e5c29abbf83f04))
* **core:** match own names with umlauts and accents ([#53](https://github.com/orthizar/mysium-finance/issues/53)) ([bc8863e](https://github.com/orthizar/mysium-finance/commit/bc8863eaf7fb7660d15d8e7f1e6b9f7e153ba88b))
* **server:** create no bookings from a PDF that does not reconcile ([#65](https://github.com/orthizar/mysium-finance/issues/65)) ([6a5d91c](https://github.com/orthizar/mysium-finance/commit/6a5d91c251e1688a9470d3c009e8884de30f1fb2))

## [0.2.2](https://github.com/orthizar/mysium-finance/compare/v0.2.1...v0.2.2) (2026-12-16)


### Bug Fixes

* **release:** create the SBOM output directory before writing to it ([#41](https://github.com/orthizar/mysium-finance/issues/41)) ([b878e76](https://github.com/orthizar/mysium-finance/commit/b878e76f168779bfd4db4ac341fe00108c5818ec))

## [0.2.1](https://github.com/orthizar/mysium-finance/compare/v0.2.0...v0.2.1) (2026-12-16)


### Bug Fixes

* **ci:** stop cancelling pr-checks runs ([#35](https://github.com/orthizar/mysium-finance/issues/35)) ([0fbc9f7](https://github.com/orthizar/mysium-finance/commit/0fbc9f76b9230f0b8441a2ce9b0eca46db5afa50))
* **deps:** bump fflate to 0.8.3 ([#28](https://github.com/orthizar/mysium-finance/issues/28)) ([3da8f5e](https://github.com/orthizar/mysium-finance/commit/3da8f5e27b7ca0d6c15e44ec8f967f934dd12d10))


### Dependencies

* **deps:** bump fflate from 0.8.3 to 0.8.4 in the bun-minor-patch group ([#30](https://github.com/orthizar/mysium-finance/issues/30)) ([e54611d](https://github.com/orthizar/mysium-finance/commit/e54611d8fbe23c78e56482526ee2a274fdb0a61c))

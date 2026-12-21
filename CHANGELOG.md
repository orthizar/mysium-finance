# Changelog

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

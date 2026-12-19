# Changelog

## [0.13.0](https://github.com/taitide-labs/pi-extensions/compare/v0.12.0...v0.13.0) (2026-12-19)


### Features

* **codemode:** 支持工具 hide 与 direct 展示模式 ([#57](https://github.com/taitide-labs/pi-extensions/issues/57)) ([@superxxl](https://github.com/superxxl)) ([49cbe1d](https://github.com/taitide-labs/pi-extensions/commit/49cbe1d25f4de7ca5641a54c657f2e8eb2d290ea))

## [0.12.0](https://github.com/taitide-labs/pi-extensions/compare/v0.11.0...v0.12.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* **bg-bash:** 移除 bg-bash 扩展与随附 subagent 技能 ([#54](https://github.com/taitide-labs/pi-extensions/issues/54))

### Code Refactoring

* **bg-bash:** 移除 bg-bash 扩展与随附 subagent 技能 ([#54](https://github.com/taitide-labs/pi-extensions/issues/54)) ([@superxxl](https://github.com/superxxl)) ([b1bd204](https://github.com/taitide-labs/pi-extensions/commit/b1bd2043903d082d7be621692d387fbc6a44fedb))

## [0.11.0](https://github.com/taitide-labs/pi-extensions/compare/v0.10.0...v0.11.0) (2026-12-19)


### Features

* **bg-bash:** 新增后台 bash 扩展与随附 subagent 技能 ([#52](https://github.com/taitide-labs/pi-extensions/issues/52)) ([@superxxl](https://github.com/superxxl)) ([6aba76f](https://github.com/taitide-labs/pi-extensions/commit/6aba76f88c5a4eb3707541d2bcefc9d803f7c1c5))

## [0.10.0](https://github.com/taitide-labs/pi-extensions/compare/v0.9.0...v0.10.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* **web-tools:** 要求 search.model 使用 provider/model-id 全称以支持第三方 OpenAI ([#50](https://github.com/taitide-labs/pi-extensions/issues/50))

### Code Refactoring

* **web-tools:** 要求 search.model 使用 provider/model-id 全称以支持第三方 OpenAI ([#50](https://github.com/taitide-labs/pi-extensions/issues/50)) ([@superxxl](https://github.com/superxxl)) ([857573c](https://github.com/taitide-labs/pi-extensions/commit/857573cb598aad48b2cb5a734143064e47458639))

## [0.9.0](https://github.com/taitide-labs/pi-extensions/compare/v0.8.0...v0.9.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* **web-tools:** 将搜索深度移入配置并对齐 Codex 上游默认值 ([#48](https://github.com/taitide-labs/pi-extensions/issues/48))

### Code Refactoring

* **web-tools:** 将搜索深度移入配置并对齐 Codex 上游默认值 ([#48](https://github.com/taitide-labs/pi-extensions/issues/48)) ([@superxxl](https://github.com/superxxl)) ([f70bba9](https://github.com/taitide-labs/pi-extensions/commit/f70bba942edc92faa5b287a98e6be8062c45fb36))

## [0.8.0](https://github.com/taitide-labs/pi-extensions/compare/v0.7.0...v0.8.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* **web-tools:** 移除内置总结能力、统一对齐 pi 截断并重命名 web_fetch ([#46](https://github.com/taitide-labs/pi-extensions/issues/46))

### Code Refactoring

* **web-tools:** 移除内置总结能力、统一对齐 pi 截断并重命名 web_fetch ([#46](https://github.com/taitide-labs/pi-extensions/issues/46)) ([@superxxl](https://github.com/superxxl)) ([f88c79f](https://github.com/taitide-labs/pi-extensions/commit/f88c79f680116e267d7ab38799ddf9b9ae6d0651))

## [0.7.0](https://github.com/taitide-labs/pi-extensions/compare/v0.6.0...v0.7.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* **codemode:** 将 data 升级为前置强类型字符串条目数组 ([#44](https://github.com/taitide-labs/pi-extensions/issues/44))

### Code Refactoring

* **codemode:** 将 data 升级为前置强类型字符串条目数组 ([#44](https://github.com/taitide-labs/pi-extensions/issues/44)) ([@superxxl](https://github.com/superxxl)) ([8c03313](https://github.com/taitide-labs/pi-extensions/commit/8c03313537fd0f25d5b2fbf21c27d347036c1f1c))

## [0.6.0](https://github.com/taitide-labs/pi-extensions/compare/v0.5.0...v0.6.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* **web-tools:** 重构工具契约、总结提示词、截断落盘与 SSRF 防护 ([#42](https://github.com/taitide-labs/pi-extensions/issues/42))

### Bug Fixes

* **codemode:** 明确未捕获异常会中止并发调用并推荐使用 Promise.allSettled ([#41](https://github.com/taitide-labs/pi-extensions/issues/41)) ([@superxxl](https://github.com/superxxl)) ([0d9f300](https://github.com/taitide-labs/pi-extensions/commit/0d9f300a228520d472606b4ce2bab056c5641e25))


### Code Refactoring

* **web-tools:** 重构工具契约、总结提示词、截断落盘与 SSRF 防护 ([#42](https://github.com/taitide-labs/pi-extensions/issues/42)) ([@superxxl](https://github.com/superxxl)) ([97fd622](https://github.com/taitide-labs/pi-extensions/commit/97fd622d255feb92ede4dbbecccf79623c7d060a))

## [0.5.0](https://github.com/taitide-labs/pi-extensions/compare/v0.4.2...v0.5.0) (2026-12-19)


### Features

* **web-tools:** 新增 web_search 与 fetch_content 扩展 ([#39](https://github.com/taitide-labs/pi-extensions/issues/39)) ([@superxxl](https://github.com/superxxl)) ([52faa46](https://github.com/taitide-labs/pi-extensions/commit/52faa46ef4f6c9f3a1a677b7fe2dd09f9b7b8a31))


### Bug Fixes

* **codemode:** 优化工具描述以约束载荷分离与原始文本输出 ([#38](https://github.com/taitide-labs/pi-extensions/issues/38)) ([@superxxl](https://github.com/superxxl)) ([9bf297f](https://github.com/taitide-labs/pi-extensions/commit/9bf297f6080a8ffca10b8fff6c9a318cca5e3ad0))

## [0.4.2](https://github.com/taitide-labs/pi-extensions/compare/v0.4.1...v0.4.2) (2026-12-18)


### Bug Fixes

* **codemode:** 展开 data 时按原文渲染多行与含转义字符串 ([#36](https://github.com/taitide-labs/pi-extensions/issues/36)) ([@superxxl](https://github.com/superxxl)) ([9376707](https://github.com/taitide-labs/pi-extensions/commit/93767071c5a2cc12ff3d7e224f6268ad70138db5))

## [0.4.1](https://github.com/taitide-labs/pi-extensions/compare/v0.4.0...v0.4.1) (2026-12-18)


### Bug Fixes

* **extensions:** 调整扩展加载顺序以将元信息置于 codemode 之前 ([#34](https://github.com/taitide-labs/pi-extensions/issues/34)) ([@superxxl](https://github.com/superxxl)) ([44dc2f4](https://github.com/taitide-labs/pi-extensions/commit/44dc2f4f4d40b798e546a2f6db7d04fbb41b8be0))

## [0.4.0](https://github.com/taitide-labs/pi-extensions/compare/v0.3.7...v0.4.0) (2026-12-18)


### Features

* **extensions:** 新增当前日期与模型知识库截止时间注入扩展 ([#31](https://github.com/taitide-labs/pi-extensions/issues/31)) ([@superxxl](https://github.com/superxxl)) ([ee67366](https://github.com/taitide-labs/pi-extensions/commit/ee6736609c96a948a59f3dfedf36304b53bce17f))


### Bug Fixes

* **current-date:** 启动或重载时冻结当前日期 ([#33](https://github.com/taitide-labs/pi-extensions/issues/33)) ([@superxxl](https://github.com/superxxl)) ([d65a259](https://github.com/taitide-labs/pi-extensions/commit/d65a2593eee1cd5f5246997b55376732c9c2aa6a))

## [0.3.7](https://github.com/taitide-labs/pi-extensions/compare/v0.3.6...v0.3.7) (2026-12-18)


### Bug Fixes

* **codemode:** 在工具描述中补充脚本简洁与载荷分离规则 ([#30](https://github.com/taitide-labs/pi-extensions/issues/30)) ([@superxxl](https://github.com/superxxl)) ([d04c690](https://github.com/taitide-labs/pi-extensions/commit/d04c69019d75eb99c493b8809f5bb52eca52bea1))
* **codemode:** 移除 promptSnippet 与 promptGuidelines 覆写 ([#28](https://github.com/taitide-labs/pi-extensions/issues/28)) ([@superxxl](https://github.com/superxxl)) ([d99e130](https://github.com/taitide-labs/pi-extensions/commit/d99e130a45fd3cfe53b47a684e076dd268930826))

## [0.3.6](https://github.com/taitide-labs/pi-extensions/compare/v0.3.5...v0.3.6) (2026-12-18)


### Bug Fixes

* **codemode:** 合并 codemode 引导规则为单条 ([#26](https://github.com/taitide-labs/pi-extensions/issues/26)) ([@superxxl](https://github.com/superxxl)) ([0d07402](https://github.com/taitide-labs/pi-extensions/commit/0d074022c5a82fb3ae82874503b8f12135722457))

## [0.3.5](https://github.com/taitide-labs/pi-extensions/compare/v0.3.4...v0.3.5) (2026-12-18)


### Bug Fixes

* **codemode:** 补充逻辑与载荷分离的引导规则 ([#24](https://github.com/taitide-labs/pi-extensions/issues/24)) ([@superxxl](https://github.com/superxxl)) ([ac66012](https://github.com/taitide-labs/pi-extensions/commit/ac66012eb07b6b7b16e1d73bfbd72deec11b8435))

## [0.3.4](https://github.com/taitide-labs/pi-extensions/compare/v0.3.3...v0.3.4) (2026-12-18)


### Bug Fixes

* **codemode:** 全量替代并完善 codemode 工具描述与引导文案 ([#22](https://github.com/taitide-labs/pi-extensions/issues/22)) ([@superxxl](https://github.com/superxxl)) ([9e1a697](https://github.com/taitide-labs/pi-extensions/commit/9e1a697137452ca5063afeeeba373f6bd1361a01))

## [0.3.3](https://github.com/taitide-labs/pi-extensions/compare/v0.3.2...v0.3.3) (2026-12-16)


### Bug Fixes

* **codemode:** 明确 QuickJS 沙盒边界并约束省略注释 ([#20](https://github.com/taitide-labs/pi-extensions/issues/20)) ([@superxxl](https://github.com/superxxl)) ([171e39b](https://github.com/taitide-labs/pi-extensions/commit/171e39b3e02baf9e69a65ef01f73761e94f10596))

## [0.3.2](https://github.com/taitide-labs/pi-extensions/compare/v0.3.1...v0.3.2) (2026-12-14)


### Bug Fixes

* **codemode:** 收紧 data 引导语以明确 JS 字面量边界 ([#14](https://github.com/taitide-labs/pi-extensions/issues/14)) ([c073a6e](https://github.com/taitide-labs/pi-extensions/commit/c073a6e347680d0c68447fcb97eaf4d740d13e8a))

## [0.3.1](https://github.com/taitide-labs/pi-extensions/compare/v0.3.0...v0.3.1) (2026-12-14)


### Bug Fixes

* **codemode:** 优化兜底命名空间命名与目录引导文案 ([#13](https://github.com/taitide-labs/pi-extensions/issues/13)) ([06884f3](https://github.com/taitide-labs/pi-extensions/commit/06884f34138c2489fcd2164a2c87a1d262978737))
* **codemode:** 将命名空间下的工具名改为二级列表格式 ([#11](https://github.com/taitide-labs/pi-extensions/issues/11)) ([2f6f0da](https://github.com/taitide-labs/pi-extensions/commit/2f6f0da454a702bd54d17729e3db01b987e73509))

## [0.3.0](https://github.com/taitide-labs/pi-extensions/compare/v0.2.0...v0.3.0) (2026-12-14)


### Features

* **codemode:** 支持通过 codemode.json 统一配置工具展开与折叠 ([#8](https://github.com/taitide-labs/pi-extensions/issues/8)) ([65812df](https://github.com/taitide-labs/pi-extensions/commit/65812dfb94406c81032ea7d5c8b5a86285d82f2b))

## [0.2.0](https://github.com/taitide-labs/pi-extensions/compare/v0.1.0...v0.2.0) (2026-12-14)


### Features

* **codemode:** 引入 codemode 扩展与全套工程门禁 ([#1](https://github.com/taitide-labs/pi-extensions/issues/1)) ([4723096](https://github.com/taitide-labs/pi-extensions/commit/47230961a5976e40dc08ad2fc5a8f9e19e9b7491))


### Bug Fixes

* **ci:** 修正发版打包参数并忽略 manifest 格式化 ([#5](https://github.com/taitide-labs/pi-extensions/issues/5)) ([a21d3b2](https://github.com/taitide-labs/pi-extensions/commit/a21d3b2f5ed62a35611583db10eee86ce2d28083))

## 0.1.0 (2026-12-14)


### Features

* **codemode:** 引入 codemode 扩展与全套工程门禁 ([#1](https://github.com/taitide-labs/pi-extensions/issues/1)) ([4723096](https://github.com/taitide-labs/pi-extensions/commit/47230961a5976e40dc08ad2fc5a8f9e19e9b7491))

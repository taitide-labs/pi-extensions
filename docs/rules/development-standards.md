## 信任倒金字塔

遵循以下方式设计和维护仓库，防御层级按确定性从高到低、边际成本从低到高排列：

1. Codebase：通过 Domain Modeling Made Functional、VSA 与 CQRS 将架构与 API 设计为难以误用的确定性结构。
2. Static Analysis：通过 lint、ast-grep 配置规则静态分析，并附带修复提示。
3. Verification：按照 Testing Trophy 以验收测试驱动开发，依托属性、快照、形式化验证等动态校验拦截。
4. Prose：自然语言规则，例如 Skill、`AGENTS.md`、`docs/rules/` 等无法通过上述确定性工具表达时添加。

任何临时凑合的方案、反模式与废弃的代码都将可能会被下一个 Agent 原样照抄，被其当做项目的既定规范。

## 规则

- 静态规则并非一刀切。当协议边界或运行时集成确有合理需要时，可通过行内豁免注释关闭单条 `oxlint` 或 `ast-grep` 规则并写明原因，同时以属性测试或沙盒验收测试兜底。

# Codemode 上游同步与维护指南

本文说明本仓库 `codemode` 扩展与上游 `@earendil-works/pi-coding-agent` 的集成边界、差异点及上游升级排查顺序。

## 集成策略

- **代理包装，不复制上游源码**：通过 `Proxy` 包装上游导出的 `createCodemodeExtension`（决策背景见 [通过代理包装内置 codemode 扩展](./adr/0001-wrap-builtin-codemode.md)），沙箱执行、嵌套工具调用管线、`store`/`load` 与 `models` 目录全部直接复用上游实现。
- **不强行对齐上游内部文件名**：上游按沙箱执行器、发现协议与工具定义拆分为多层内部模块，本仓库仅保留外部包装层，文件按包装职责划分，只守外部契约边界。

## 与上游的差异及契约映射

| 本仓库模块 | 与上游的行为差异 | 依赖的上游契约 / 对照目标 |
| --- | --- | --- |
| `extensions/codemode/index.ts` | 用 `Proxy` 拦截 `registerTool`、`before_agent_start` 与 `prepareLoadout`，为自定义命名空间构造临时内联视图，并将配置为 `direct` 的工具移出 `hiddenDeclarations` 同时复用上游 `mode: "on"` 注解 | `@earendil-works/pi-coding-agent` 导出的 `createCodemodeExtension`、`ExtensionAPI`、`ToolDefinition`、`ToolLoadout` 及 `replaceable` 机制（上游 `packages/coding-agent/src/extensions/codemode/index.ts`、`tool.ts`） |
| `extensions/codemode/prompt.ts` | 新增 `data` 字段、关闭 `constrainedSampling`，并全量替代原生 `description` | `@earendil-works/pi-coding-agent` 的内置 `codemode` 工具定义契约（上游 `packages/coding-agent/src/extensions/codemode/tool.ts`）与 `docs/codemode.md` 运行时行为 |
| `extensions/codemode/inject.ts` | 将 `data` 序列化为单行 `const data = ...;` 注入脚本顶部，同时保持首行 `// @options:` 合法 | 上游首行 `// @options:` 解析规则与沙箱内 `tools.<name>` 运行时形态 |
| `extensions/codemode/render.ts` | 复用原生 `renderCall`，在存在 `data` 时向返回容器追加摘要或展开文本 | 上游 `renderCall` 返回值及 `@earendil-works/pi-tui` 的 `Container`、`Text`（上游 `packages/coding-agent/src/extensions/codemode/renderer.ts`） |
| `extensions/codemode/catalog.ts` | 按配置将工具分类为 `inline` / `collapse` / `hide` / `direct`，将折叠工具归入原生命名空间或自定义命名空间并拼接到内联段之后 | 上游 `createCodemodeSection` 的命名空间标题、二级列表格式与 4096 字符预算（上游 `packages/coding-agent/src/extensions/codemode/tool.ts`） |

## 上游升级与巡检排查

1. 升级 `@earendil-works/pi-*` 或处理上游兼容性巡检告警前，先通读本指南与相关 ADR。
2. 运行 `mise run check`，优先观察两类契约测试：
   - `test/codemode/extension.test.ts`：校验上游原生描述、包装后 Schema 与自定义目录快照是否漂移。
   - `test/codemode/sandbox.test.ts`：校验 QuickJS 沙箱端到端执行与真实 `pi` CLI 集成是否正常。
3. 若上游快照发生变化，核对上游 `codemode` 运行时行为或工具定义是否变更，按需同步更新 `extensions/codemode/prompt.ts`；若目录排版或渲染结构变化，按上表对照上游对应文件调整适配层。

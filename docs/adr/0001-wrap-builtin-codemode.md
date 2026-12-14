# 通过代理包装内置 codemode 扩展

Status: accepted

为 `pi` 的 `codemode` 增加 `data` 字段时，采用 `Proxy` 包装 `ExtensionAPI` 拦截 `createCodemodeExtension` 的工具注册，直接替换内置同名工具，而非修改上游源码或重写沙盒。`pi` 在触发 `tool_call` 钩子前就会按原始 Schema 校验参数，且内置 `codemode` 标记为 `replaceable`，代理包装是零侵入复用 QuickJS 沙盒与原生 `only` 模式的唯一短路径。

## 备选方案

- **`tool_call` 钩子改写参数**：在 Schema 校验阶段即被拦截，无法接收新增的 `data` 字段。
- **修改 `pi` 源码或重写沙盒**：跟随上游升级成本高，且重复维护工具发现、MCP 联动与 TUI 渲染。

## 影响

- 扩展强依赖 `createCodemodeExtension` 的导出契约与 `replaceable` 机制，上游若改动内部注册方式需同步适配。
- `pi` 的 `replaceable` 并非静默替换：若未在配置中禁用内置扩展（如 `extensions` 中加入 `-builtin:codemode` 或通过 `pi config` 关闭），运行时虽会自动跳过内置版本，但每次启动都会输出同名工具替换告警。

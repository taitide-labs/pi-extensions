# 通过独立配置文件统一管理 codemode 工具展开与折叠

Status: accepted

在 `codemode` 扩展启动时从 `~/.pi/agent/codemode.json` 读取一次目录配置并冻结于当前会话周期内，统一管理普通工具与 MCP 工具的展开（`inline`）、折叠（`collapse`）、自定义普通工具命名空间分组及命名空间下紧凑工具名展示上限。配置文件缺失时静默使用默认策略；文件存在但解析或校验失败时，通过 `ctx.ui.notify` 显式告警并回退默认策略。

## 备选方案

- **将扩展字段直接写入 `settings.json`**：未来 `pi` 若收紧 `settings.json` Schema 校验会触发未知字段警告；独立 `codemode.json` 与 `mcp.json` 规范保持一致。
- **每轮 `before_agent_start` 热重载配置文件**：会话中途变更系统提示词前缀会直接破坏 Prompt Cache；改为启动冻结、新会话或重启生效，保障前缀缓存稳定。
- **允许将 MCP 工具跨命名空间重分组**：会引入跨 MCP 重名冲突与 `api()` 语义分裂；MCP 工具固定留在原生命名空间，自定义分组仅作用于无原生命名空间的普通工具。

## 影响

- 仅支持全局 `~/.pi/agent/codemode.json`，一期不做项目级 `.pi/codemode.json` 合并。
- 对自定义分组或兜底分组（`general`）中的普通工具，在脚本前导对 `api()` 做薄代理映射，其余查询全部透传原生 `api()`，不重写 `pi` 沙盒。

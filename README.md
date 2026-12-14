# @taitide/pi-extensions

用于扩展 [pi](https://github.com/earendil-works/pi) 能力的个人扩展包集合。

## 包含扩展

- `extensions/codemode`：无侵入包装内置 `codemode`，新增可选 JSON 参数 `data` 并绑定为脚本顶层 `const data`，避免写入或编辑代码时的双重转义；同时支持通过 `~/.pi/agent/codemode.json` 统一管理普通工具与 MCP 工具的展开/折叠、自定义命名空间分组与命名空间下紧凑工具名展示。架构决策见 [ADR 目录](docs/adr/)。

## 安装与启用

通过 npm 或 Git 安装为 Pi Package：

```bash
pi install npm:@taitide/pi-extensions
```

若要只向模型暴露 `codemode` 这一个工具、将默认内置工具（`read`、`bash`、`edit`、`write`）折叠进 `codemode` 沙盒调用，在 `~/.pi/agent/settings.json` 中配置（需同时排除内置 `builtin:codemode`，或在 `pi config` 的 Built-in extensions 中取消勾选，避免启动时产生同名工具替换告警）：

```json
{
  "extensions": ["-builtin:codemode"],
  "defaultTools": ["+codemode"],
  "codemode": {
    "mode": "only"
  }
}
```

### 可选：配置工具展开与折叠

如需控制普通工具与 MCP 工具的展开（`inline`）或折叠（`collapse`），可在 `~/.pi/agent/codemode.json` 中按需配置（文件缺失时静默沿用默认策略；启动时读取一次以保持 Prompt Cache 稳定）：

```json
{
  "namespaces": {
    "fs": {
      "description": "文件写入与编辑",
      "display": "collapse",
      "tools": ["edit", "write"]
    },
    "github": {
      "description": "GitHub API server"
    }
  },
  "tools": {
    "mcp__github__list_*": { "display": "inline" }
  }
}
```

- `namespaces`：为无原生命名空间的普通工具分组（支持 `*` 通配符）并设置简介与展示态；对原生 MCP 命名空间仅覆写简介或展示态，不改变其归属。
- `tools`：按精确名或 `*` 通配符覆写单个工具的 `inline` / `collapse`，优先级高于命名空间规则。
- `defaultDisplay`（可选）：设为 `"collapse"` 可将未显式展开的普通工具默认折叠至兜底分组 `general`。
- `maxNamespaceToolNames`（可选，默认 `20`）：单个已连接命名空间下列出的最大紧凑工具名数，超限截断加 `...`，设为 `0` 则不列工具名。

## 开发与验证

```bash
mise install
mise x -- bun install --frozen-lockfile
mise run check
mise run test
```

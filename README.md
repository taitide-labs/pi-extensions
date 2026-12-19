# @taitide/pi-extensions

用于扩展 [pi](https://github.com/earendil-works/pi) 能力的个人扩展包集合。

## 包含扩展

- `extensions/codemode`：无侵入包装内置 `codemode`，新增前置可选强类型字符串条目参数 `data`（`[{ name, value }]`）并绑定为脚本顶层 `const data: Record<string, string>`，避免写入或编辑代码时的双重转义；同时支持通过 `~/.pi/agent/codemode.json` 统一管理普通工具与 MCP 工具的展示方式（`inline` / `collapse` / `hide` / `direct`）、自定义命名空间分组与命名空间下紧凑工具名展示。架构决策见 [ADR 目录](docs/adr/)。
- `extensions/current-date`：在系统提示词中注入本地当前日期（`<current_date>YYYY-MM-DD</current_date>`），仅在启动或重载时读取一次以保持 Prompt Cache 稳定。
- `extensions/knowledge-cutoff`：通过 `~/.pi/agent/knowledge-cutoff.json` 将模型 ID 映射到知识库截止月份，在系统提示词中注入 `<knowledge_cutoff>YYYY-MM</knowledge_cutoff>`，并随 `/model` 切换动态更新。
- `extensions/web-tools`：提供 `web_search`（通过 OpenAI Codex `alpha/search` 隔离搜索，清洗协议标记与追踪参数）与 `web_fetch`（优先 `text/markdown` 内容协商、HTML 通过 `defuddle` 抽取 Markdown、内置私网 SSRF 拦截），两者均与 pi 内置工具对齐 `2000` 行 / `50KB` 头部截断并超长落盘临时文件。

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

### 可选：配置工具展示方式

如需控制普通工具与 MCP 工具的展开（`inline`）、折叠（`collapse`）、隐藏（`hide`）或外置（`direct`），可在 `~/.pi/agent/codemode.json` 中按需配置（文件缺失时静默沿用默认策略；启动时读取一次以保持 Prompt Cache 稳定）：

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
    "bash": { "display": "direct" },
    "bg_wait": { "display": "hide" },
    "mcp__github__list_*": { "display": "inline" }
  }
}
```

- `display` 可选值：
  - `inline`：在 `<codemode>` 中展开完整签名。
  - `collapse`：按原生命名空间、自定义分组或兜底分组 `general` 紧凑列出工具名，脚本通过 `api()` 按需查询签名。
  - `hide`：跳过不写入 `<codemode>`（不占用提示词 token），仍保留在沙箱中可供 `api()` 与 `tools.<name>()` 调用。
  - `direct`：在 `codemode.mode: "only"` 下将活跃的 `exposure: "direct"` 工具外置到模型 `tools` 字段（保留上游 `Codemode:` 返回值注解）且不写入 `<codemode>`；未激活的 MCP `codemode`/`deferred` 工具回退为 `collapse`（如需外置请在 `mcp.json` 中将其 `exposure` 设为 `direct`）。
- `namespaces`：为无原生命名空间的普通工具分组（支持 `*` 通配符）并设置简介与展示态；对原生 MCP 命名空间仅覆写简介或展示态，不改变其归属。
- `tools`：按精确名或 `*` 通配符覆写单个工具的展示态，优先级高于命名空间规则。
- `defaultDisplay`（可选）：覆写未命中规则时的默认展示态（例如 `"collapse"` 将普通工具默认折叠至 `general`，`"hide"` 启用白名单模式）。
- `maxNamespaceToolNames`（可选，默认 `20`）：单个已连接命名空间下列出的最大紧凑工具名数，超限截断加 `...`，设为 `0` 则不列工具名。

### 可选：配置模型知识库截止时间

如需向模型注入知识库截止月份，可在 `~/.pi/agent/knowledge-cutoff.json` 中配置模型 ID 映射（文件缺失时静默跳过；启动时读取一次以保持 Prompt Cache 稳定）：

```json
{
  "models": {
    "claude-opus-4-6": "2026-03",
    "claude-sonnet-4-6*": "2026-03",
    "openrouter/anthropic/claude-opus-4-6": "2026-03"
  }
}
```

- `models`：键支持精确模型 ID、`${provider}/${id}` 与 `*` 通配符（优先级：精确 `provider/id` > 精确 `id` > 字面量更长的通配符），值为 `YYYY-MM` 格式的月份字符串。
- 切换至未命中映射的模型时，扩展会自动移除 `<knowledge_cutoff>` 段落。

### 可选：配置网络搜索与网页读取

如需使用 `web_search` 与 `web_fetch`，在 `~/.pi/agent/web-tools.json` 中通过完整 `provider/model-id` 指定搜索模型（支持官方 `openai-codex` 及在 `~/.pi/agent/models.json` 中配置的第三方 OpenAI / Codex 中转 provider）：

```json
{
  "search": {
    "model": "openai-codex/gpt-6-luna",
    "contextSize": "medium",
    "maxOutputTokens": 10000,
    "timeoutMs": 60000,
    "codexVersion": "0.179.0"
  },
  "fetch": {
    "timeoutMs": 15000,
    "maxBytes": 5242880,
    "allowPrivateNetwork": false
  }
}
```

- 除 `search.model` 外其余字段均为可选并已对齐上游默认值（最小配置仅需 `{ "search": { "model": "openai-codex/gpt-6-luna" } }`）。
- `search.model`：必须为 `provider/model-id` 全称；扩展通过 pi 的 `modelRegistry` 自动解析对应 provider 的 `baseUrl`、鉴权凭证（OAuth JWT 或 API Key）及自定义请求头，并使用 Codex CLI 对齐的隔离请求头调用 `alpha/search`，不发送对话历史。
- `search.contextSize`（可选）：传给 `settings.search_context_size`（`"low"` / `"medium"` / `"high"`），省略时由服务端使用默认值。
- `fetch.allowPrivateNetwork`：默认 `false`，拦截本机回环、私网与链路本地 IP（含 DNS 解析与重定向逐跳校验）；遇到仅支持 JavaScript 渲染的 SPA 空壳或 Cloudflare 挑战页时直接失败，不做隐式兜底。
- 输出截断：`web_search` 与 `web_fetch` 统一对齐 pi 内置 `read` / `bash` 的 `2000` 行或 `50KB` 上限，超限时保留头部并落盘完整 Markdown 临时文件，方便通过 `read` 或 `grep` 续读。

## 开发与验证

```bash
mise install
mise x -- bun install --frozen-lockfile
mise run check
mise run test
```

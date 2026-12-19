# @taitide/pi-extensions

用于扩展 [pi](https://github.com/earendil-works/pi) 能力的个人扩展包集合。

## 包含扩展

- `extensions/codemode`：无侵入包装内置 `codemode`，新增前置可选强类型字符串条目参数 `data`（`[{ name, value }]`）并绑定为脚本顶层 `const data: Record<string, string>`，避免写入或编辑代码时的双重转义；同时支持通过 `~/.pi/agent/codemode.json` 统一管理普通工具与 MCP 工具的展开/折叠、自定义命名空间分组与命名空间下紧凑工具名展示。架构决策见 [ADR 目录](docs/adr/)。
- `extensions/current-date`：在系统提示词中注入本地当前日期（`<current_date>YYYY-MM-DD</current_date>`），仅在启动或重载时读取一次以保持 Prompt Cache 稳定。
- `extensions/knowledge-cutoff`：通过 `~/.pi/agent/knowledge-cutoff.json` 将模型 ID 映射到知识库截止月份，在系统提示词中注入 `<knowledge_cutoff>YYYY-MM</knowledge_cutoff>`，并随 `/model` 切换动态更新。
- `extensions/web-tools`：提供 `web_search`（通过 OpenAI Codex `alpha/search` 隔离搜索并清洗协议标记）与 `fetch_content`（优先 `text/markdown` 内容协商、HTML 通过 `defuddle` 抽取 Markdown、内置私网 SSRF 拦截与超长落盘续读，支持按 `prompt` 问答），默认输出纯 Markdown。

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

如需使用 `web_search` 与 `fetch_content`，先执行 `pi auth login openai-codex` 完成 Codex OAuth 登录，再在 `~/.pi/agent/web-tools.json` 中配置模型与参数限制（不硬编码模型 ID）：

```json
{
  "search": {
    "model": "gpt-6-luna",
    "maxOutputTokens": 4000,
    "timeoutMs": 60000,
    "codexVersion": "0.118.0",
    "autoSummary": {
      "enabled": false,
      "model": "openai-codex/gpt-6-luna:off",
      "maxOutputTokens": 1500
    }
  },
  "fetch": {
    "timeoutMs": 15000,
    "maxBytes": 5242880,
    "maxChars": 30000,
    "allowPrivateNetwork": false,
    "summaryModel": "openai-codex/gpt-6-luna:off",
    "summaryMaxOutputTokens": 2000
  }
}
```

- `search.model`：传给 OpenAI Codex `alpha/search` 的模型 slug；请求自动复用并续期 pi 的 `openai-codex` OAuth 凭证，使用 Codex CLI 对齐的隔离请求头且不发送对话历史。
- `search.autoSummary`：可选自动总结开关；设为 `true` 时使用配置的 pi 模型（`provider/model[:thinking]` 或 `current[:thinking]`，省略时回退当前会话模型并关闭思考）总结搜索结果。
- `fetch.allowPrivateNetwork`：默认 `false`，拦截本机回环、私网与链路本地 IP（含 DNS 解析与重定向逐跳校验）。
- `fetch.summaryModel`：调用 `fetch_content` 并传入 `prompt` 时使用的问答模型（语法同上，省略时回退当前会话模型并关闭思考）；未传 `prompt` 且正文超长时保留头部并落盘完整 Markdown 临时文件，方便通过 `read` 续读；遇到仅支持 JavaScript 渲染的 SPA 空壳或 Cloudflare 挑战页时直接失败，不做隐式兜底。

## 开发与验证

```bash
mise install
mise x -- bun install --frozen-lockfile
mise run check
mise run test
```

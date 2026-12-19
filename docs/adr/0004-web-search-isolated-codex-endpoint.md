# 通过独立隔离请求调用 Codex 搜索端点并强制模型全称配置

Status: accepted

`web_search` 不复用当前对话上下文，而是以无状态隔离请求直连上游 Codex `alpha/search` 端点（剥离会话关联头、按 Codex CLI 协议头构造请求），并在 `~/.pi/agent/web-tools.json` 中强制要求 `search.model` 使用 `provider/model-id` 全称、由 `ctx.modelRegistry` 统一解析 `baseUrl` 与鉴权凭证；搜索深度 `contextSize` 归入配置而非工具参数。这样可避免对话历史泄露、同时兼容官方 OAuth 与第三方中转 provider，并防止模型在每次调用时反复试探搜索深度参数。

## 备选方案

- **硬编码官方 `openai-codex` provider 并仅配置裸模型 ID**：无法接入在 `models.json` 中配置的第三方 OpenAI / Codex 中转服务。
- **将 `contextSize` 暴露为 `web_search` 工具参数**：增加工具 Schema 复杂度且模型选择不稳定，违背与 Codex 上游默认行为对齐的原则。

## 影响

- 迁移或新增配置时必须显式填写 `provider/model-id` 全称；仅填写裸模型 ID 会触发配置校验失败。
- `web_search` 强依赖上游 `alpha/search` 端点与请求头协议，上游变更时需同步维护 `search-codex.ts` 与清洗规则。

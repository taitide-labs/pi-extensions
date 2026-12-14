# 关闭 codemode 的 grammar 约束采样

Status: accepted

在包装后的 `codemode` 工具定义中显式设置 `constrainedSampling: false`，所有模型统一走标准 JSON 函数调用传递 `{ code, data? }`，并在脚本顶层始终绑定 `const data`。原生 `codemode` 开启了 OpenAI Lark `grammar` 模式，而 `pi-ai` 在工具仅有一个必填字符串字段时仍会将其降级为 `type: "custom"` 自由文本工具，导致协议层直接剥离可选的 `data` 字段。

## 备选方案

- **保留 `grammar` 模式并在纯文本内约定分隔符模拟 `data`**：分隔符易与文件内容冲突，且仅对 OpenAI 生效，会导致跨模型 Prompt 与 Schema 分裂。

## 影响

放弃 OpenAI 独占的自由文本采样模式，换取全模型一致的 `{ code, data? }` 协议与单层 JSON 转义。

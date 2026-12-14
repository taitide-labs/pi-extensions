# @taitide/pi-extensions

用于扩展 [pi](https://github.com/earendil-works/pi) 能力的个人扩展包集合。

## 包含扩展

- `extensions/codemode`：无侵入包装内置 `codemode`，新增可选 JSON 参数 `data` 并绑定为脚本顶层 `const data`，避免写入或编辑代码时的双重转义；同时保留 `codemode.mode = "only"`、MCP 发现与 TUI 渲染等原生能力。架构决策见 [ADR 目录](docs/adr/)。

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

## 开发与验证

```bash
mise install
mise x -- bun install --frozen-lockfile
mise run check
mise run test
```

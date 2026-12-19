# 以薄包装原生 bash 与零代码 Skill 实现后台执行与子代理

Status: accepted

`extensions/bg-bash` 仅通过同名覆盖原生 `bash` 工具增加可选 `background?: boolean` 参数（前台调用零改动透传）、以独立 `<id>.exit` 纯退出码文件驱动退出自动 `steer` 唤醒、复用 Pi 原生 `truncateTail`（2000 行 / 50KB，未超限全量返回）并复用原生 `read` 查日志，同时随扩展附带 `subagent` Skill 通过 `bg-bash` 组合 `pi -p` 实现异步子代理。这样可以保持零新增常驻工具的上下文成本，让前后台输出截断契约一致，并避免多工具维护与父子进程状态双写。

## 备选方案

- **注册完整后台工具集（`bash_output` / `bash_watch` / `bash_wait` / `bash_kill`）与日志内嵌退出标记**：上下文长期背负多份工具 Schema，且需要额外的标记隐藏、分页游标与日志压缩状态机。
- **独立交互式子代理扩展（常驻 TUI 会话 + `inbox/` 文件队列 + 独立 CLI）**：交互式 `pi` 不会在回合结束时退出进程，必须维护状态文件、收件箱轮询与生命周期重拉逻辑；在绝大多数仅需独立上下文异步执行与按 `--session` 续聊的场景下过于沉重。
- **在 `bg-bash` 中向 shell 注入自定义 `PI_SCOPED_MODELS` 环境变量**：侵占 Pi 官方仅定义的 5 个 `PI_*` 会话变量命名空间，且迫使前台透传引入额外 `spawnHook`；改为由 Skill 内的独立可执行脚本按需读取 `settings.json` 的 `enabledModels` 并在缺失时回退 `pi --list-models`。

## 影响

- 不支持运行中前台命令热转后台（`waitFor` / 快捷键提升），也不支持子代理运行中途切入交互式 TUI 打字接管或 `steer` 纠偏。
- 与其他同样覆盖原生 `bash` 工具的扩展互斥（同一时间只能启用一个）。
- 后台任务以独立进程组运行并挂在 `globalThis` 注册表跨 `/reload` 存活，非 `reload` 的会话关闭统一按进程组终止回收。

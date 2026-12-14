---
name: dev-workflow
description: 开发任务工作流，涵盖 Worktree、Commit、PR 规范；任务开始即变更操作开始前必须使用。
---

## 1. 补充必要上下文

- 列出 `rules/` 文件名，其中 `rules/base` 必读，其他根据涉及的内容按需读。
- 列出 `docs/`（含 `docs/adr/`）文件名，按需阅读；其中 [development-standards.md](../../../docs/rules/development-standards.md) 必读，涉及 `codemode` 或上游 `pi` 依赖同步时必读 [codemode-upstream-sync.md](../../../docs/codemode-upstream-sync.md)。

## 2. 确认协作方式

当多 Agent 并行开发时，必须创建 worktree，并在合并后及时清理：

```sh
git worktree add -b <type>/<topic> ../.worktrees/<topic> origin/main
git worktree remove ../.worktrees/<topic>
```

## Commit 规范

请频繁提交小而可独立合并的 Commit，严禁集中式大 Commit。

遵循 Conventional Commits 与 Semantic Versioning 规范，使用中文编写：

```text
<type>(<scope>): <动词开头的祈使短语，概括变更意图；严禁含有细节>

<可选正文：仅当变更缘由难从代码差异自明时补充>
```

- 破坏性变更统一在作用域后标注感叹号 `<type>(<scope>)!:`。
- `feat`、`fix` 与破坏性变更会自动触发 `release-please` 创建或更新 Release PR。

## PR 规范

- PR 标题同 Commit 规范（仓库采用 Squash 合并，标题将直接作为主分支提交信息）。
- 正文参考 `.github/pull_request_template.md`。
- 执行 `gh pr merge --auto` 进入 merge queue，使用 `gh event listen` 监听结果，完成后通过 `gh event subscription delete` 销毁对应订阅。

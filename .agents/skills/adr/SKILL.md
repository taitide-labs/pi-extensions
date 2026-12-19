---
name: adr
description: 架构决策记录；无论何时，当决策同时满足难逆转、脱离背景令人费解、存在真实方案权衡三项条件时必须使用，并即刻落盘；缺任一项时跳过，即使该决策由既定 Skill 或全局规范直接确立，只要对当前项目满足上述条件，也必须落盘至项目 ADR。仅查看 ADR 不需要此 Skill。
---

- 全局决策存于 `docs/adr/NNNN-slug.md`，限界上下文 ADR 就近存于 `backend/contexts/<ctx>/docs/adr/NNNN-slug.md`，编号在各自目录内单调递增。
- 新建状态固定为 `accepted`；当既有决策因业务下线直接作废且无继任方案时改为 `deprecated`；当既有决策被新决策推翻时，新增 ADR 并将旧篇状态改为 `superseded by [NNNN-slug.md](./NNNN-slug.md)`。

```markdown
# <决策简短标题>

Status: <accepted | deprecated | superseded by [NNNN-slug.md](./NNNN-slug.md)>

<1-3 句话简要说明背景、决策与缘由>

## 备选方案

<仅当被否决方案值得保留教训时填写，否则省略本节>

## 影响

<仅当存在非显而易见的架构后果时填写，否则省略本节>

---
name: subagent
description: Delegate independent investigations, second-opinion reviews, or parallel subtasks to isolated Pi subagents via background bash; use when separate context is needed. Skip for simple local reads, edits, or single-step operations.
---

Run non-interactive `pi -p` inside `bash({ command, background: true })` to spawn a subagent with isolated context. When it finishes, `bg-bash` wakes the current session with its full output, truncating the tail only beyond 2000 lines or 50KB so you can inspect the rest with `read`.

## Spawn

Default to the current model (`--model <current-provider/model-id>`). Assign a dedicated session file `/tmp/pi-sub-<name>.jsonl` so follow-up turns reuse the same context:

```sh
# Headless mode (default)
PI_SUBAGENT=1 pi --session /tmp/pi-sub-<name>.jsonl --model "<provider/model-id>" -p "<task>"
```

When the user may want to watch live output, wrap the run in a background Rex tab while preserving the exit code:

```sh
# Observable Rex tab mode
rex run --focus=false --label "sub:<name>" --wait --env PATH -- \
  bash -o pipefail -c 'PI_SUBAGENT=1 pi --session /tmp/pi-sub-<name>.jsonl \
    --model "$1" -p "$2" | tee /tmp/pi-sub-<name>.out' \
  _ "<provider/model-id>" "<task>" \
  && cat /tmp/pi-sub-<name>.out
```

Reuse the same `--session /tmp/pi-sub-<name>.jsonl` with a new `-p "<follow-up>"` for multi-turn continuation.

## Switch models

To pick another enabled model, run the bundled script directly without reading its source:

```sh
./scripts/list-models.ts [search]
```

Pass the chosen entry to `--model <provider/id[:thinking]>`.

## Waiting and recursion guard

- Always set `PI_SUBAGENT=1` on child runs; when `PI_SUBAGENT` is already set, complete the task directly instead of spawning another subagent.
- After starting a background subagent, continue independent work or end the current turn immediately to wait for the automatic completion wake rather than sleeping or polling the log.

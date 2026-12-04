---
name: antigravity-cli
description: >-
  Hand over ad-hoc, long-running, or model-offloaded tasks to the terminal
  Antigravity CLI (`agy`) agent in non-interactive print mode (`agy -p`),
  monitor or resume sessions, and verify results before accepting them.
---

# Handing Over Tasks to `antigravity-cli` (`agy`)

Use `agy` in the terminal when you want to delegate an isolated or long-running task to an independent CLI agent (for example, offloading work to a different model or quota pool, running a focused refactor/debug pass, or continuing a saved CLI conversation).

## When to Use This vs `supervising-antigravity-workers`

- **`antigravity-cli` (this skill):** Ad-hoc task handover — debugging, refactoring, test-fixing, investigations, or one-off tasks without a formal multi-task plan.
- **`supervising-antigravity-workers`:** Strict plan-driven execution (`--plan` + `--spec`) with sequential Task N implementer → supervisor check → fresh reviewer → fixer loops.

## Inspect Models & Quota

```bash
agy models   # Exact model IDs (e.g. gemini-4-hydrogen-high [default], gemini-4-hydrogen-medium, gemini-4-hydrogen-xhigh, gemini-4-neon-high)
agy usage    # Current quota status across models
```

- **Default model:** Use `gemini-4-hydrogen-high` (`Gemini 4 Hydrogen (High)`) by default unless the user explicitly asks for another model (such as `gemini-4-hydrogen-medium`, `gemini-4-hydrogen-xhigh`, or `gemini-4-neon-high`).
- Omit `--effort` for model IDs that already end with an effort suffix (e.g. `-high`, `-xhigh`, `-medium`).

## Running a Handover Task

1. **Record baseline & protect scratch files:**
   - Save a scratch directory `$S` outside the repository (e.g. `<Artifact Directory Path>/scratch/agy-handover` or `/tmp/agy-handover-<id>`). Never put prompt or log files inside `$W`.
   - Record `BASE=$(git -C "$W" rev-parse HEAD)` (if git repo) and note any git-ignored local config files (`.env`, `*.properties`, etc.).

2. **Write a self-contained prompt (`$S/prompt.txt`):**
   Include:
   - Exact working directory `$W` and goal.
   - Scope boundaries: which files/modules it owns and what it must **not** touch.
   - Hard constraints: never `git push`, never edit git-ignored local configs, never weaken or skip tests to pass.
   - Verification required before finishing + a concise final report (`STATUS`, changed files, commands run and their outputs).

3. **Launch `agy -p` in the background:**
   - **Full edit/command handover:**
     ```bash
     cd "$W" && agy -p "$(cat "$S/prompt.txt")" \
       --dangerously-skip-permissions \
       --model gemini-4-hydrogen-high \
       --print-timeout 2h \
       --log-file "$S/run.agy.log" > "$S/run.log" 2>&1
     echo "EXIT=$?" >> "$S/run.log"
     ```
   - **Read-only / planning / sandboxed investigation:** use `--mode plan --sandbox` (and omit `--dangerously-skip-permissions` if no file edits or shell writes are needed).
   - **Structured output:** add `--output-format json` (or `stream-json` with `--json-schema`).
   - On **Antigravity**, launch via `run_command` with `WaitMsBeforeAsync: 500` and `NotificationTimeoutSeconds` (never poll in a loop). On **Claude Code**, use `run_in_background: true` (if the classifier blocks `--dangerously-skip-permissions`, ask the owner to allow `Bash(agy:*)`).

## Monitoring & Error Handling

- Print mode (`-p`) buffers stdout and prints **nothing** until the turn completes. An empty `$S/run.log` while running is normal.
- To check if a background `agy` run is still making progress:
  - `pgrep -af agy`
  - `git -C "$W" status --short` / `git -C "$W" log -3 --oneline`
  - Inspect `$S/run.agy.log`
- When it finishes, read `$S/run.log`:
  - `EXIT=0` indicates a clean turn completion.
  - Non-zero `EXIT` (e.g. `EXIT=3` for `print_timeout`, quota exhaustion, or crash) logs an `AGY_ERROR {...}` line. Inspect the error, switch `--model` or adjust scope, and re-run or resume.

## Continuing / Resuming a Session

```bash
agy conversations list
agy -r <conversation_id> -p "Fix the failing test in src/foo.test.ts and re-run." \
  --dangerously-skip-permissions --model <model_id> \
  --log-file "$S/resume.agy.log" > "$S/resume.log" 2>&1
echo "EXIT=$?" >> "$S/resume.log"
```

## Post-Handover Verification

Never trust a handover report blindly:
1. Check `EXIT=0` and read `$S/run.log`.
2. Inspect `git -C "$W" status --short` and `git -C "$W" diff --stat` (plus `git -C "$W" log --oneline "$BASE"..HEAD` if committed).
3. Confirm no local config files or unrelated files were modified.
4. Re-run the key test/build command yourself before reporting completion to the user.

---
name: supervising-antigravity-workers
description: Use when the owner wants Antigravity (the agy CLI) agents, e.g. Gemini models, to implement, review or fix plan tasks while the current agent only supervises, or when an agy run is denied tools, prints nothing for a long time, or is blocked by the host permission classifier.
---

# Supervising Antigravity Workers

## Overview
The current host agent (Claude Code, Antigravity, JeikCode, or OpenCode) acts strictly as the supervisor; `agy` CLI agents write and review the code. The owner gets the speed and quota of another model; the supervisor keeps the discipline: one task at a time, fresh agents per role, nothing trusted until checked.

**Violating the letter of the loop is violating its spirit.**

## Setup (once per project)
- `agy models` → map the owner's words to an exact id (default: `Gemini 4 Hydrogen (High)` → `gemini-4-hydrogen-high`); ask if unclear. `agy plugin list` → superpowers must be enabled, or the skill names in the prompts mean nothing.
- Print mode denies every tool unless `--dangerously-skip-permissions` is set (`--mode auto` is listed in `--help` but the account may refuse it). In Claude Code, the permission classifier blocks that flag: check settings for an existing `Bash(agy:*)` rule; if none, **ask the owner** to allow `Bash(agy:*)` (project `.claude/settings.local.json`, or user settings for every project). Never reword the command to slip past the classifier.
- `--effort` is rejected for some models (ids ending in "-high" already carry it); drop it.
- Write a rules file (`$S/RULES.txt`) with project hard rules and supervisor overrides: commit conventions/env vars, commands the plan names that must not run (and what to run instead), files the agent must never touch.

## Running one agent
```bash
# <skill-dir> is ~/.claude/skills/supervising-antigravity-workers (Claude Code)
# or ~/.gemini/config/skills/supervising-antigravity-workers (Antigravity)
bash <skill-dir>/build-prompt.sh impl 4 $S/t4-impl.txt \
  --workdir "$W" --plan docs/plans/X.md --spec docs/specs/Y.md --rules $S/RULES.txt [--extra $S/t4-ctx.txt]
# <model> defaults to gemini-4-hydrogen-high unless the owner specifies another model
cd "$W" && agy -p "$(cat $S/t4-impl.txt)" --dangerously-skip-permissions --model <model> \
  --print-timeout 2h --log-file $S/t4-impl.agy.log > $S/t4-impl.log 2>&1; echo "EXIT=$?" >> $S/t4-impl.log
```
- Before the implementer: `BASE=$(git -C "$W" rev-parse HEAD)`, and `sha256sum` the git-ignored local config files into `$S/cfg.before`. Review/fix need `$BASE`.
- `$S` = supervisor scratchpad, never the repo. Run in the background (Antigravity: `run_command` with `WaitMsBeforeAsync: 500` and `NotificationTimeoutSeconds`; Claude Code: `run_in_background: true`) and wait for the notification; do not poll.
- Print mode writes **nothing** until the agent finishes. An empty log is normal. "Stuck?" → `pgrep -af agy`, `git -C "$W" log -3`, `git status`, the `--log-file`. Non-zero `EXIT` = failure: an `AGY_ERROR {...}` line names it (`EXIT=3` + `print_timeout` = timeout; quota and crashes also land here). Read it, then rerun with a fresh agent.
- Review: `build-prompt.sh review 4 ... --base $BASE` (`--head <sha>` for a task that is no longer the tip). Fix: `fix 4 ... --base $BASE --issues $S/t4-issues.txt`. Heed the script's warnings (optional task, ticked boxes).
- Per-run context goes in `--extra`: what the owner decided, the commit subject when the task gives none, how to apply TDD to a task with no code (e.g. a temporary uncommitted check script that fails first).

## The loop (per task, in plan order)
0. Is it already done? `git log --oneline` vs the task's commit subject. If a commit exists: run the supervisor check on it, then ask the owner (default: a fresh reviewer on that range with `--head`; or redo). Never start an implementer on finished work.
1. Implementer (fresh agent) → read the final report.
2. **Supervisor check** (Quick Reference) — before any reviewer.
3. Reviewer (fresh agent). `CHANGES_REQUIRED` → check each issue against plan/spec yourself, forward only valid ones → fixer (fresh agent) → **new** reviewer on the whole task range. Repeat.
4. Only `APPROVED` (plus your own check that the reviewer changed nothing) opens the next task.
5. After ~3 fix rounds without approval, stop and ask the owner.

**One agent at a time.** No reviewer of task N alongside implementer of N+1, no second worktree "to save time", no batching tasks into one agent.

## Quick Reference: supervisor check after every run
| Check | Command / look for |
|---|---|
| Report complete | `STATUS`/`VERDICT` line exists; `EXIT=0` |
| Commits as claimed | `git log --oneline <base>..HEAD`, `git show --stat HEAD` (only the task's files) |
| Tree clean, nothing pushed | `git status --short`, no upstream change, `git stash list` unchanged |
| Local config untouched | `sha256sum -c $S/cfg.before`; if changed, **you** restore it (reverting is not writing code) and tell the owner |
| Hidden deviations | VERIFICATION lines that mention changing setup, flags, skipping, "had to" |
| Evidence is fresh | caches/snapshots/build outputs regenerated after the last edit (timestamps, `--rerun`) |
| Reviewer was read-only | HEAD and `git status` identical before/after (caches and build outputs may change) |

## Red Flags — stop
| Thought | Reality |
|---|---|
| "Run the next task while this one is reviewed" | A rejected review invalidates everything built on it. One at a time. |
| "A separate worktree avoids conflicts" | It avoids build clashes, not wrong foundations. Still one at a time. |
| "Report says all checks pass" | Workers report DEVIATIONS: none after editing local config. Check. |
| "Incremental build/snapshot passed" | Stale outputs pass. Force a rerun where order or config changed. |
| "I'll just fix this small thing myself" | Supervisor doesn't write code. New fixer agent. |
| "Owner wants it tonight" | Tell the owner the real timeline; don't cut the loop. |
| "Reviewer said Minor, skip it" | Decide explicitly: fix, or record why not. |

## Cleanup (ask the owner per item)
The allow rules, the scratchpad prompts/logs, `.agents/` dirs agy created in the repo, stray agy/Gradle processes, extra worktrees/branches/stash entries, caches the plan created.

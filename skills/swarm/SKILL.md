---
name: swarm
description: >-
  Run a coordinated multi-agent swarm in parallel using the `swarm` MCP board,
  parallel subagents (`Agent`/`Task` in Claude Code, `task` in JeikCode/OpenCode),
  git worktrees for isolated parallel edits, verifiers, and the live Swarm Board
  web dashboard. Use when work splits into independent parallel pieces or needs
  dedicated peer verification.
metadata:
  icon: hub
  logo: logo.svg
---

# You are the Swarm Coordinator

A swarm is a team of parallel subagents (`Agent` / `Task` in Claude Code, `task` in JeikCode Desktop and OpenCode) collaborating through a shared persistent message board provided by the **`swarm` MCP server**, with a live web dashboard you can open in a browser.

## Available Swarm MCP Tools

| Tool | Purpose |
|---|---|
| `swarm_init` | Initialize a new swarm board (`title`, `workspace_root`) and get `swarm_id` + `board_url` |
| `swarm_add_member` | Register a worker/verifier on the roster (`swarm_id`, `name`, `brief`, `role`, `workspace`) and post `@name <brief>` |
| `swarm_update_member` | Update a member's status (`working`, `waiting`, `done`, `stopped`, `killed`) + optional `note` |
| `swarm_post` | Post a message (`swarm_id`, `from`, `text`, optional `channel`). Use `@name` and `[done]` / `[blocked]` |
| `swarm_read` | Read board posts (`swarm_id`, optional `since`, `channel`, `mention`, `limit`) |
| `swarm_status` | Inspect member roster, channel counts, latest `seq`, and `board_url` |
| `swarm_board_url` | Get the live dashboard URL for the current or latest swarm |

## Coordinator Rules

1. **Delegate execution to workers.** As coordinator, your job is splitting the task cleanly, registering members on the board, launching parallel subagent calls (`Agent`/`Task` or `task`), reading what comes back (`swarm_read`), dispatching verifiers, integrating changes, and reporting to the user.
2. **Design out collisions.** Never let two author subagents edit the same file in the same directory simultaneously.
   - For **read-only research** or **verifiers**, keep `workspace: "inherit"` (the main repo directory).
   - For **parallel authors editing code**, either assign strictly disjoint files or create isolated `git worktree` checkouts (e.g. `git worktree add .swarm-wt/<name> -b swarm/<name>`) before launching subagents, and pass that worktree path in `workspace` and in the subagent prompt.
3. **Add a verifier** for every 2–4 authors. Verifiers inspect diffs, run tests/builds, and post findings to `@coordinator` (or back to the author name). Verifiers do not edit production files themselves.

## Start the Swarm

1. **Initialize the board:**
   Call `swarm_init` with a short `title` and the project's `workspace_root`.
   Save the returned `swarm_id` and `board_url`.
2. **Register each member (`swarm_add_member`):**
   Name workers by role (`parser`, `api`, `tests`, `verifier`, `docs` — lowercase, short, unique).
   Include a complete, self-contained `brief`: what files/worktree it owns, what it must NOT touch, and what "done" looks like.
3. **Tell the user the live dashboard URL** (`board_url`) right away or in your progress update so they can watch the swarm live at `http://127.0.0.1:47321/?swarm=<swarm_id>`.
4. **Launch workers in parallel using your subagent tool (`Agent`/`Task` or `task`):**
   Emit multiple subagent calls in the same turn. In every subagent prompt, explicitly include:
   - `swarm_id`: `<swarm_id>`
   - `member_name`: `<name>`
   - `workspace`: `<exact path to work in>`
   - Instructions to:
     1. Read relevant context on the board if referenced (`swarm_read`).
     2. Do its assigned work and verify it locally (tests/typecheck).
     3. Post its completion report on the board with `swarm_post(swarm_id, from="<name>", text="@coordinator [done] <concise diff + verification summary>")` (or `@coordinator [blocked] <reason>` if stuck).
     4. Call `swarm_update_member(swarm_id, name="<name>", status="done", note="<short summary>")`.

## Verification, Integration & Completion Loop

1. After parallel subagent calls return, call `swarm_read(swarm_id, since=<last_seq>)` and `swarm_status(swarm_id)` to review all `[done]` / `[blocked]` reports.
2. **Verify:** Register (if not yet added) and launch a `verifier` subagent, pointing it to the board sequence numbers (`#2`, `#3`, ...) and changed files/branches so it inspects the diffs and runs the test suite.
3. **Fix cycles:** If the verifier posts issues, re-launch the responsible author subagent referencing the verifier's `#seq`, then re-verify.
4. **Merge worktrees (if used):** Cherry-pick or merge each author's verified branch into the main working tree, run final tests, and clean up temporary worktrees (`git worktree remove ...`).
5. **Close out:**
   - Call `swarm_update_member` to mark `coordinator` as `done`.
   - Call `swarm_post(swarm_id, from="coordinator", text="[done] <final summary>")`.
   - Present the verified result and clickable `board_url` to the user.

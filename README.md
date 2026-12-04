# acp-skills

Personal skills for Antigravity, Claude Code, JeikCode Desktop, and OpenCode.

| Skill | Use when |
|---|---|
| [antigravity-cli](skills/antigravity-cli/SKILL.md) | Hand over ad-hoc, long-running, or model-offloaded tasks to the terminal `agy` CLI agent (`agy -p`) |
| [supervising-antigravity-workers](skills/supervising-antigravity-workers/SKILL.md) | Antigravity (`agy`) agents implement, review or fix plan tasks while the host agent only supervises |
| [swarm](skills/swarm/SKILL.md) | Parallel multi-agent swarm using a shared MCP message board (`swarm-mcp`), git worktrees, verifiers, and a live web dashboard |

## Quick Install

### Interactive Wizard (Recommended)

Run `./install.sh` in a terminal to open the Debian-style TUI setup wizard (zero npm dependencies, requires Node.js):

```bash
git clone git@github.com:SalarTaheri/acp-skills.git ~/Projects/acp-skills
cd ~/Projects/acp-skills
./install.sh
```

The wizard lets you interactively choose:
- Target AI tools (**Antigravity**, **Claude Code**, **JeikCode Desktop**, **OpenCode**)
- Skills to symlink (`skills/*/`; `swarm` is auto-skipped on Antigravity to avoid colliding with its built-in swarm) + optional **`obra/superpowers`** (for JeikCode & OpenCode)
- Automatic **`swarm` MCP server** registration + live **Dry Run** preview

### Non-Interactive CLI

```bash
./install.sh --antigravity                        # Link antigravity-cli & supervising-antigravity-workers into ~/.gemini/config/skills
./install.sh --all --with-mcp                     # Link all skills + register swarm MCP
./install.sh --all --with-superpowers --with-mcp  # Also install & link obra/superpowers
./install.sh --update --with-superpowers          # Update superpowers via git pull
./install.sh --status                             # Check symlinks & MCP registrations
./install.sh --dry-run --all --with-superpowers   # Preview actions without writing
```

### Via `npx skills`

```bash
npx skills add SalarTaheri/acp-skills
```

## Manual Swarm MCP Setup

Register `skills/swarm/mcp/server.mjs` (requires Node.js, zero external npm dependencies):

- **Claude Code:**
  ```bash
  claude mcp add -s user swarm -- node ~/Projects/acp-skills/skills/swarm/mcp/server.mjs
  ```
- **JeikCode (`~/.jeikcode/mcp.json` -> `mcpServers.swarm`):**
  ```json
  "swarm": {
    "command": "node",
    "args": ["/path/to/acp-skills/skills/swarm/mcp/server.mjs"],
    "timeout_ms": 30000,
    "maxConcurrentCalls": 16,
    "scope": "global"
  }
  ```
- **OpenCode (`~/.config/opencode/opencode.jsonc` -> `mcp.servers.swarm`):**
  ```json
  "swarm": {
    "type": "local",
    "command": ["node", "/path/to/acp-skills/skills/swarm/mcp/server.mjs"],
    "cwd": "/path/to/home"
  }
  ```

Edits made through the symlinks land directly in this repo, so commit them here.

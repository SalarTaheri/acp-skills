# acp-skills

Personal skills for Claude Code, JeikCode Desktop, and OpenCode.

| Skill | Use when |
|---|---|
| [supervising-antigravity-workers](skills/supervising-antigravity-workers/SKILL.md) | Antigravity (`agy`) agents implement, review or fix plan tasks while Claude only supervises |
| [swarm](skills/swarm/SKILL.md) | Parallel multi-agent swarm using a shared MCP message board (`swarm-mcp`), git worktrees, verifiers, and a live web dashboard |

## Install

Link each skill into the personal skills directory:

```bash
git clone git@github.com:SalarTaheri/acp-skills.git ~/Projects/acp-skills
mkdir -p ~/.claude/skills
ln -s ~/Projects/acp-skills/skills/supervising-antigravity-workers ~/.claude/skills/
ln -s ~/Projects/acp-skills/skills/swarm ~/.claude/skills/
```

Or run `./skills/swarm/install.sh` to auto-link `swarm` for detected tools (`~/.claude`, `~/.jeikcode`, `~/.config/opencode`) and print the MCP setup snippet.

## Swarm MCP Setup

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

Edits made through the link land in this repo, so commit them here.

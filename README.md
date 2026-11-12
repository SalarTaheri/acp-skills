# acp-skills

Personal skills for Claude Code.

| Skill | Use when |
|---|---|
| [supervising-antigravity-workers](skills/supervising-antigravity-workers/SKILL.md) | Antigravity (`agy`) agents implement, review or fix plan tasks while Claude only supervises |

## Install

Link each skill into the personal skills directory:

```bash
git clone git@github.com:SalarTaheri/acp-skills.git ~/Projects/acp-skills
mkdir -p ~/.claude/skills
ln -s ~/Projects/acp-skills/skills/supervising-antigravity-workers ~/.claude/skills/
```

Edits made through the link land in this repo, so commit them here.

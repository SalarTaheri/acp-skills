#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MCP_SERVER="$SCRIPT_DIR/mcp/server.mjs"

INSTALL_CLAUDE=false
INSTALL_JEIKCODE=false
INSTALL_OPENCODE=false
EXPLICIT=false

for arg in "$@"; do
  case "$arg" in
    --claude) INSTALL_CLAUDE=true; EXPLICIT=true ;;
    --jeikcode) INSTALL_JEIKCODE=true; EXPLICIT=true ;;
    --opencode) INSTALL_OPENCODE=true; EXPLICIT=true ;;
    --all) INSTALL_CLAUDE=true; INSTALL_JEIKCODE=true; INSTALL_OPENCODE=true; EXPLICIT=true ;;
    -h|--help)
      echo "Usage: $0 [--claude] [--jeikcode] [--opencode] [--all]"
      echo "Without flags, installs symlinks for every detected tool (~/.claude, ~/.jeikcode, ~/.config/opencode)."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

if [ "$EXPLICIT" = false ]; then
  [ -d "$HOME/.claude" ] && INSTALL_CLAUDE=true
  [ -d "$HOME/.jeikcode" ] && INSTALL_JEIKCODE=true
  [ -d "$HOME/.config/opencode" ] && INSTALL_OPENCODE=true
fi

link_skill() {
  local target_dir="$1"
  local label="$2"
  mkdir -p "$(dirname "$target_dir")"
  rm -rf "$target_dir"
  ln -s "$SCRIPT_DIR" "$target_dir"
  echo "Linked $label skill -> $target_dir"
}

$INSTALL_CLAUDE && link_skill "$HOME/.claude/skills/swarm" "Claude Code"
$INSTALL_JEIKCODE && link_skill "$HOME/.jeikcode/skills/swarm" "JeikCode"
$INSTALL_OPENCODE && link_skill "$HOME/.config/opencode/skills/swarm" "OpenCode"

echo ""
echo "Register the Swarm MCP server in your tool config:"
echo ""
echo "  Claude Code:"
echo "    claude mcp add -s user swarm -- node $MCP_SERVER"
echo ""
echo "  JeikCode (~/.jeikcode/mcp.json -> mcpServers.swarm):"
cat <<EOF
    "swarm": {
      "command": "node",
      "args": ["$MCP_SERVER"],
      "timeout_ms": 30000,
      "maxConcurrentCalls": 16,
      "scope": "global"
    }
EOF
echo ""
echo "  OpenCode (~/.config/opencode/opencode.jsonc -> mcp.servers.swarm):"
cat <<EOF
    "swarm": {
      "type": "local",
      "command": ["node", "$MCP_SERVER"],
      "cwd": "$HOME"
    }
EOF

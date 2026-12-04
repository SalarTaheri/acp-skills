#!/usr/bin/env node
/**
 * acp-skills interactive Debian-style TUI & CLI installer.
 * Zero external dependencies (Node.js ESM).
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = __dirname;
const SKILLS_DIR = path.join(REPO_ROOT, 'skills');
const HOME = os.homedir();
const SUPERPOWERS_REPO = 'https://github.com/obra/superpowers.git';
const SUPERPOWERS_DIR = path.join(HOME, '.local', 'share', 'superpowers');
const SWARM_MCP_SERVER = path.join(SKILLS_DIR, 'swarm', 'mcp', 'server.mjs');

const TOOLS = [
  {
    id: 'antigravity',
    label: 'Antigravity',
    baseDir: path.join(HOME, '.gemini', 'config'),
    skillsDir: path.join(HOME, '.gemini', 'config', 'skills'),
    mcpFile: null,
    skipSkills: ['swarm'],
    skipSuperpowers: true,
  },
  {
    id: 'claude',
    label: 'Claude Code',
    baseDir: path.join(HOME, '.claude'),
    skillsDir: path.join(HOME, '.claude', 'skills'),
    mcpFile: path.join(HOME, '.claude.json'),
  },
  {
    id: 'jeikcode',
    label: 'JeikCode Desktop',
    baseDir: path.join(HOME, '.jeikcode'),
    skillsDir: path.join(HOME, '.jeikcode', 'skills'),
    mcpFile: path.join(HOME, '.jeikcode', 'mcp.json'),
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    baseDir: path.join(HOME, '.config', 'opencode'),
    skillsDir: path.join(HOME, '.config', 'opencode', 'skills'),
    mcpFile: path.join(HOME, '.config', 'opencode', 'opencode.jsonc'),
  },
];

// ---------------------------------------------------------------------------
// Discovery & Inspection Helpers
// ---------------------------------------------------------------------------

function parseFrontmatter(md) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  if (!m) return { name: '', description: '' };
  const lines = m[1].split(/\r?\n/);
  let name = '';
  let descLines = [];
  let inDesc = false;

  for (const line of lines) {
    if (inDesc) {
      if (/^[a-zA-Z0-9_-]+\s*:/.test(line)) {
        inDesc = false;
      } else {
        descLines.push(line.trim());
        continue;
      }
    }
    const nm = /^name:\s*(.+)$/.exec(line);
    if (nm) {
      name = nm[1].trim().replace(/^["']|["']$/g, '');
      continue;
    }
    const dm = /^description:\s*(.*)$/.exec(line);
    if (dm) {
      const val = dm[1].trim();
      if (val === '>-' || val === '|' || val === '>' || val === '') {
        inDesc = true;
      } else {
        descLines.push(val.replace(/^["']|["']$/g, ''));
      }
    }
  }
  return { name, description: descLines.filter(Boolean).join(' ') };
}

function discoverSkills() {
  if (!fs.existsSync(SKILLS_DIR)) return [];
  const entries = fs.readdirSync(SKILLS_DIR, { withFileTypes: true });
  const skills = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(SKILLS_DIR, ent.name);
    const skillMd = path.join(dir, 'SKILL.md');
    if (!fs.existsSync(skillMd)) continue;
    const meta = parseFrontmatter(fs.readFileSync(skillMd, 'utf8'));
    skills.push({
      id: ent.name,
      name: meta.name || ent.name,
      description: meta.description || '',
      dir,
    });
  }
  skills.sort((a, b) => a.id.localeCompare(b.id));
  return skills;
}

function detectTool(tool) {
  return fs.existsSync(tool.baseDir);
}

function inspectLink(linkPath, expectedTarget) {
  try {
    const lst = fs.lstatSync(linkPath);
    if (lst.isSymbolicLink()) {
      const raw = fs.readlinkSync(linkPath);
      const resolved = path.resolve(path.dirname(linkPath), raw);
      if (!fs.existsSync(linkPath)) return { state: 'broken', target: resolved };
      if (path.resolve(resolved) === path.resolve(expectedTarget)) {
        return { state: 'linked', target: resolved };
      }
      return { state: 'other', target: resolved };
    }
    return { state: 'directory', target: linkPath };
  } catch {
    return { state: 'missing', target: null };
  }
}

function readJsonLoose(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw);
  } catch {
    // Strip // and /* */ comments for JSONC if needed
    const stripped = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    return JSON.parse(stripped);
  }
}

function checkMcpStatus(tool) {
  if (!fs.existsSync(tool.mcpFile)) return { configured: false, reason: 'config missing' };
  try {
    const data = readJsonLoose(tool.mcpFile);
    if (tool.id === 'claude') {
      const srv = data?.mcpServers?.swarm;
      if (!srv) return { configured: false, reason: 'not registered' };
      const cmdStr = [srv.command, ...(srv.args || [])].join(' ');
      return { configured: true, matchesRepo: cmdStr.includes(SWARM_MCP_SERVER), target: cmdStr };
    }
    if (tool.id === 'jeikcode') {
      const srv = data?.mcpServers?.swarm;
      if (!srv) return { configured: false, reason: 'not registered' };
      const cmdStr = [srv.command, ...(srv.args || [])].join(' ');
      return { configured: true, matchesRepo: cmdStr.includes(SWARM_MCP_SERVER), target: cmdStr };
    }
    if (tool.id === 'opencode') {
      const srv = data?.mcp?.servers?.swarm;
      if (!srv) return { configured: false, reason: 'not registered' };
      const cmdStr = Array.isArray(srv.command) ? srv.command.join(' ') : String(srv.command || '');
      return { configured: true, matchesRepo: cmdStr.includes(SWARM_MCP_SERVER), target: cmdStr };
    }
  } catch (err) {
    return { configured: false, reason: `parse error: ${err.message}` };
  }
  return { configured: false, reason: 'unknown' };
}

function commandExists(cmd) {
  const res = spawnSync('which', [cmd], { encoding: 'utf8' });
  return res.status === 0;
}

// ---------------------------------------------------------------------------
// Installation & Status Actions
// ---------------------------------------------------------------------------

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function ensureSymlink(sourceDir, linkPath, dryRun, log) {
  const status = inspectLink(linkPath, sourceDir);
  if (status.state === 'linked') {
    log(`  [ok] Already linked: ${linkPath} -> ${sourceDir}`);
    return;
  }
  if (dryRun) {
    log(`  [dry-run] Would symlink ${linkPath} -> ${sourceDir} (currently: ${status.state})`);
    return;
  }
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  if (status.state !== 'missing') {
    fs.rmSync(linkPath, { recursive: true, force: true });
  }
  fs.symlinkSync(sourceDir, linkPath);
  log(`  [linked] ${linkPath} -> ${sourceDir}`);
}

function configureMcpForTool(tool, dryRun, log) {
  if (tool.id === 'claude') {
    if (!commandExists('claude')) {
      log(`  [skip] 'claude' CLI not found. Run manually: claude mcp add -s user swarm -- node ${SWARM_MCP_SERVER}`);
      return;
    }
    if (dryRun) {
      log(`  [dry-run] Would run: claude mcp add -s user swarm -- node ${SWARM_MCP_SERVER}`);
      return;
    }
    try {
      execFileSync('claude', ['mcp', 'add', '-s', 'user', 'swarm', '--', 'node', SWARM_MCP_SERVER], {
        stdio: 'pipe',
      });
      log(`  [mcp] Registered 'swarm' in Claude Code (${tool.mcpFile})`);
    } catch (err) {
      log(`  [warn] Claude MCP registration returned error: ${err.message}`);
    }
    return;
  }

  if (tool.id === 'jeikcode') {
    if (dryRun) {
      log(`  [dry-run] Would add mcpServers.swarm in ${tool.mcpFile} -> ${SWARM_MCP_SERVER}`);
      return;
    }
    const existing = fs.existsSync(tool.mcpFile) ? readJsonLoose(tool.mcpFile) : {};
    existing.mcpServers = existing.mcpServers || {};
    existing.mcpServers.swarm = {
      command: 'node',
      args: [SWARM_MCP_SERVER],
      timeout_ms: 30000,
      maxConcurrentCalls: 16,
      scope: 'global',
    };
    writeJsonAtomic(tool.mcpFile, existing);
    log(`  [mcp] Registered 'swarm' in ${tool.mcpFile}`);
    return;
  }

  if (tool.id === 'opencode') {
    if (dryRun) {
      log(`  [dry-run] Would add mcp.servers.swarm in ${tool.mcpFile} -> ${SWARM_MCP_SERVER}`);
      return;
    }
    const existing = fs.existsSync(tool.mcpFile) ? readJsonLoose(tool.mcpFile) : {};
    existing.mcp = existing.mcp || {};
    existing.mcp.servers = existing.mcp.servers || {};
    existing.mcp.servers.swarm = {
      type: 'local',
      command: ['node', SWARM_MCP_SERVER],
      cwd: HOME,
    };
    writeJsonAtomic(tool.mcpFile, existing);
    log(`  [mcp] Registered 'swarm' in ${tool.mcpFile}`);
  }
}

function installSuperpowers(selectedTools, { update, dryRun }, log) {
  log('\n[Superpowers]');
  if (!fs.existsSync(SUPERPOWERS_DIR)) {
    if (dryRun) {
      log(`  [dry-run] Would clone ${SUPERPOWERS_REPO} -> ${SUPERPOWERS_DIR}`);
    } else {
      fs.mkdirSync(path.dirname(SUPERPOWERS_DIR), { recursive: true });
      log(`  Cloning ${SUPERPOWERS_REPO}...`);
      execFileSync('git', ['clone', '--depth', '1', SUPERPOWERS_REPO, SUPERPOWERS_DIR], {
        stdio: 'pipe',
      });
      log(`  [cloned] ${SUPERPOWERS_DIR}`);
    }
  } else if (update) {
    if (dryRun) {
      log(`  [dry-run] Would run: git -C ${SUPERPOWERS_DIR} pull --ff-only`);
    } else {
      try {
        const out = execFileSync('git', ['-C', SUPERPOWERS_DIR, 'pull', '--ff-only'], {
          encoding: 'utf8',
          stdio: 'pipe',
        });
        log(`  [updated] ${out.trim() || 'Already up to date.'}`);
      } catch (err) {
        log(`  [warn] git pull failed: ${err.message}`);
      }
    }
  } else {
    log(`  [ok] Already present at ${SUPERPOWERS_DIR}`);
  }

  const spSkillsRoot = path.join(SUPERPOWERS_DIR, 'skills');
  const spSkills = fs.existsSync(spSkillsRoot)
    ? fs.readdirSync(spSkillsRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    : [];

  for (const tool of selectedTools) {
    if (tool.skipSuperpowers || tool.id === 'claude') {
      const how = tool.id === 'antigravity' ? 'Antigravity plugin manager' : 'native Claude plugin (/plugin)';
      log(`  [note] ${tool.label}: superpowers is managed via ${how} to avoid duplicate skills.`);
      continue;
    }
    if (dryRun && !fs.existsSync(spSkillsRoot)) {
      log(`  [dry-run] Would symlink superpowers skills/* into ${tool.skillsDir}`);
      continue;
    }
    for (const sName of spSkills) {
      ensureSymlink(path.join(spSkillsRoot, sName), path.join(tool.skillsDir, sName), dryRun, log);
    }
  }
}

function runInstallPlan(plan, log = console.log) {
  const { tools, skills, withSuperpowers, updateSuperpowers, withMcp, dryRun } = plan;

  if (dryRun) log('=== DRY RUN MODE (no changes will be written) ===');

  if (tools.length === 0) {
    log('No target tools selected. Nothing to do.');
    return;
  }

  for (const tool of tools) {
    log(`\n[${tool.label}]`);
    for (const skill of skills) {
      if (tool.skipSkills?.includes(skill.id)) {
        log(`  [skip] ${skill.id} (built into ${tool.label})`);
        continue;
      }
      ensureSymlink(skill.dir, path.join(tool.skillsDir, skill.id), dryRun, log);
    }
    if (withMcp && tool.mcpFile && skills.some((s) => s.id === 'swarm')) {
      configureMcpForTool(tool, dryRun, log);
    }
  }

  if (withSuperpowers) {
    installSuperpowers(tools, { update: updateSuperpowers, dryRun }, log);
  } else if (updateSuperpowers && fs.existsSync(SUPERPOWERS_DIR)) {
    installSuperpowers(tools, { update: true, dryRun }, log);
  }

  log('\nDone.');
}

function getStatusReportLines() {
  const skills = discoverSkills();
  const lines = [];
  lines.push(`acp-skills Status Report`);
  lines.push(`Repo: ${REPO_ROOT}`);
  lines.push(`Node: ${process.version}`);
  lines.push(`Skills discovered: ${skills.map((s) => s.id).join(', ') || '(none)'}`);
  lines.push('');

  for (const tool of TOOLS) {
    const installed = detectTool(tool);
    lines.push(`[${tool.label}] ${installed ? 'detected' : 'not detected'} (${tool.baseDir})`);
    if (!installed) {
      lines.push('');
      continue;
    }
    for (const skill of skills) {
      if (tool.skipSkills?.includes(skill.id)) {
        lines.push(`  skill/${skill.id}: SKIPPED (built-in)`);
        continue;
      }
      const linkPath = path.join(tool.skillsDir, skill.id);
      const st = inspectLink(linkPath, skill.dir);
      const icon = st.state === 'linked' ? 'OK' : st.state === 'missing' ? 'MISSING' : st.state.toUpperCase();
      lines.push(`  skill/${skill.id}: ${icon}${st.target && st.state !== 'linked' ? ` (${st.target})` : ''}`);
    }
    if (!tool.mcpFile) {
      lines.push(`  mcp/swarm: N/A (built-in)`);
    } else {
      const mcp = checkMcpStatus(tool);
      if (mcp.configured) {
        lines.push(`  mcp/swarm: OK (${mcp.matchesRepo ? 'points to repo' : `custom: ${mcp.target}`})`);
      } else {
        lines.push(`  mcp/swarm: MISSING (${mcp.reason})`);
      }
    }
    lines.push('');
  }

  if (fs.existsSync(SUPERPOWERS_DIR)) {
    lines.push(`[Superpowers] installed at ${SUPERPOWERS_DIR}`);
  } else {
    lines.push(`[Superpowers] not installed (use --with-superpowers to install)`);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Debian-Installer-Style Interactive TUI
// ---------------------------------------------------------------------------

function runTui() {
  const allSkills = discoverSkills();
  const state = {
    step: 'welcome', // welcome | tools | skills | mcp | summary | running | done | status
    cursor: 0,
    selectedTools: new Set(TOOLS.filter(detectTool).map((t) => t.id)),
    selectedSkills: new Set(allSkills.map((s) => s.id)),
    withSuperpowers: fs.existsSync(SUPERPOWERS_DIR),
    updateSuperpowers: false,
    withMcp: true,
    dryRun: false,
    logs: [],
    scrollOffset: 0,
  };

  if (state.selectedTools.size === 0) {
    state.selectedTools.add('claude');
  }

  const out = process.stdout;
  const inp = process.stdin;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    try {
      if (inp.isTTY) inp.setRawMode(false);
    } catch {}
    out.write('\x1b[0m\x1b[?25h\x1b[?1049l');
  };

  const onSignal = () => {
    cleanup();
    process.exit(130);
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('exit', cleanup);

  out.write('\x1b[?1049h\x1b[?25l');
  inp.setRawMode(true);
  inp.resume();

  const BG_BLUE = '\x1b[44m\x1b[97m';
  const HEADER_BAR = '\x1b[46m\x1b[30m';
  const BOX_BG = '\x1b[47m\x1b[30m';
  const BOX_TITLE = '\x1b[47m\x1b[34m\x1b[1m';
  const BOX_DIM = '\x1b[47m\x1b[90m';
  const ROW_ACTIVE = '\x1b[44m\x1b[97m\x1b[1m';
  const BTN_ACTIVE = '\x1b[41m\x1b[97m\x1b[1m';
  const BTN_IDLE = '\x1b[100m\x1b[97m';
  const SHADOW = '\x1b[40m';
  const RESET = '\x1b[0m';

  function pad(str, width) {
    const s = String(str ?? '');
    if (s.length >= width) return s.slice(0, width);
    return s + ' '.repeat(width - s.length);
  }

  function moveTo(r, c) {
    return `\x1b[${r};${c}H`;
  }

  function drawScreen(title, stepLabel, bodyLines, footerHint) {
    const cols = Math.max(60, out.columns || 80);
    const rows = Math.max(20, out.rows || 24);

    let buf = '';
    // Fill blue backdrop
    for (let r = 1; r <= rows; r++) {
      buf += moveTo(r, 1) + BG_BLUE + ' '.repeat(cols);
    }

    // Top bar
    const topLeft = `  acp-skills Installer`;
    const topRight = stepLabel ? `${stepLabel}  ` : '';
    const gap = Math.max(1, cols - topLeft.length - topRight.length);
    buf += moveTo(1, 1) + HEADER_BAR + topLeft + ' '.repeat(gap) + topRight;

    // Dialog geometry
    const boxW = Math.min(cols - 6, 76);
    const boxH = Math.min(rows - 4, Math.max(14, bodyLines.length + 4));
    const startCol = Math.max(2, Math.floor((cols - boxW) / 2) + 1);
    const startRow = Math.max(3, Math.floor((rows - boxH) / 2) + 1);
    const innerW = boxW - 4;

    // Shadow
    for (let i = 1; i <= boxH; i++) {
      buf += moveTo(startRow + i, startCol + 2) + SHADOW + ' '.repeat(boxW);
    }

    // Top border
    const titleChunk = ` ${title} `;
    const side = Math.max(1, Math.floor((boxW - 2 - titleChunk.length) / 2));
    const rightSide = Math.max(1, boxW - 2 - side - titleChunk.length);
    buf += moveTo(startRow, startCol) + BOX_BG + '┌' + '─'.repeat(side) + BOX_TITLE + titleChunk + BOX_BG + '─'.repeat(rightSide) + '┐';

    // Interior
    const maxBody = boxH - 2;
    for (let i = 0; i < maxBody; i++) {
      const r = startRow + 1 + i;
      const lineObj = bodyLines[i] || { text: '', style: BOX_BG };
      const text = pad(lineObj.text, innerW);
      const style = lineObj.style || BOX_BG;
      buf += moveTo(r, startCol) + BOX_BG + '│ ' + style + text + BOX_BG + ' │';
    }

    // Bottom border
    buf += moveTo(startRow + boxH - 1, startCol) + BOX_BG + '└' + '─'.repeat(boxW - 2) + '┘';

    // Bottom keybinding bar
    buf += moveTo(rows, 1) + HEADER_BAR + pad(`  ${footerHint}`, cols) + RESET;
    out.write(buf);
  }

  function render() {
    if (state.step === 'welcome') {
      const items = [
        'Start Setup Wizard',
        'Check Current Status (--status)',
        'Quit',
      ];
      const lines = [
        { text: 'Welcome to the acp-skills setup wizard.', style: BOX_BG },
        { text: 'This tool symlinks skills and configures the Swarm MCP server', style: BOX_BG },
        { text: 'for Antigravity, Claude Code, JeikCode Desktop, and OpenCode.', style: BOX_BG },
        { text: '', style: BOX_BG },
        { text: `Repo: ${REPO_ROOT}`, style: BOX_DIM },
        { text: `Discovered skills: ${allSkills.map((s) => s.id).join(', ')}`, style: BOX_DIM },
        { text: '', style: BOX_BG },
      ];
      items.forEach((label, idx) => {
        lines.push({
          text: `${state.cursor === idx ? '▶' : ' '} ${label}`,
          style: state.cursor === idx ? ROW_ACTIVE : BOX_BG,
        });
      });
      drawScreen('acp-skills Setup', 'Welcome', lines, '↑/↓ Move   Enter Select   q Quit');
      return;
    }

    if (state.step === 'tools') {
      const lines = [
        { text: 'Select target AI tools to configure:', style: BOX_BG },
        { text: '', style: BOX_BG },
      ];
      TOOLS.forEach((t, idx) => {
        const checked = state.selectedTools.has(t.id) ? '[X]' : '[ ]';
        const det = detectTool(t) ? 'detected' : 'not found';
        lines.push({
          text: `${checked} ${t.label} (${det})`,
          style: state.cursor === idx ? ROW_ACTIVE : BOX_BG,
        });
      });
      lines.push({ text: '', style: BOX_BG });
      const btnStyle = state.cursor === TOOLS.length ? BTN_ACTIVE : BTN_IDLE;
      lines.push({ text: '  [ Continue → ]  ', style: btnStyle });
      drawScreen('Target Tools', 'Step 1/4', lines, '↑/↓ Move   Space Toggle   Enter Continue   b Back   q Quit');
      return;
    }

    if (state.step === 'skills') {
      const lines = [
        { text: 'Select skills and optional packages to install:', style: BOX_BG },
        { text: '', style: BOX_BG },
      ];
      allSkills.forEach((s, idx) => {
        const checked = state.selectedSkills.has(s.id) ? '[X]' : '[ ]';
        lines.push({
          text: `${checked} ${s.id}`,
          style: state.cursor === idx ? ROW_ACTIVE : BOX_BG,
        });
      });
      const spIdx = allSkills.length;
      const spChecked = state.withSuperpowers ? '[X]' : '[ ]';
      lines.push({
        text: `${spChecked} obra/superpowers (JeikCode & OpenCode)`,
        style: state.cursor === spIdx ? ROW_ACTIVE : BOX_BG,
      });
      const updIdx = spIdx + 1;
      const updChecked = state.updateSuperpowers ? '[X]' : '[ ]';
      lines.push({
        text: `${updChecked} Update superpowers if already installed (git pull)`,
        style: state.cursor === updIdx ? ROW_ACTIVE : BOX_BG,
      });
      lines.push({ text: '', style: BOX_BG });
      const btnStyle = state.cursor === updIdx + 1 ? BTN_ACTIVE : BTN_IDLE;
      lines.push({ text: '  [ Continue → ]  ', style: btnStyle });
      drawScreen('Select Skills', 'Step 2/4', lines, '↑/↓ Move   Space Toggle   Enter Continue   b Back   q Quit');
      return;
    }

    if (state.step === 'mcp') {
      const hasSwarm = state.selectedSkills.has('swarm');
      const lines = [
        { text: 'Swarm MCP Server & Live Web Dashboard:', style: BOX_BG },
        { text: '', style: BOX_BG },
        {
          text: hasSwarm
            ? 'swarm uses a zero-dep Node.js MCP board server + web UI.'
            : '(swarm skill was not selected; MCP setup is optional)',
          style: BOX_DIM,
        },
        { text: '', style: BOX_BG },
        {
          text: `${state.withMcp ? '[X]' : '[ ]'} Register 'swarm' MCP server in selected tools`,
          style: state.cursor === 0 ? ROW_ACTIVE : BOX_BG,
        },
        { text: '', style: BOX_BG },
        {
          text: '  [ Continue → ]  ',
          style: state.cursor === 1 ? BTN_ACTIVE : BTN_IDLE,
        },
      ];
      drawScreen('MCP Configuration', 'Step 3/4', lines, '↑/↓ Move   Space Toggle   Enter Continue   b Back   q Quit');
      return;
    }

    if (state.step === 'summary') {
      const toolNames = TOOLS.filter((t) => state.selectedTools.has(t.id)).map((t) => t.label).join(', ') || '(none)';
      const skillNames = allSkills.filter((s) => state.selectedSkills.has(s.id)).map((s) => s.id).join(', ') || '(none)';
      const actions = ['Install Now', 'Dry Run (Preview Only)', 'Back'];
      const lines = [
        { text: 'Review your installation plan:', style: BOX_BG },
        { text: '', style: BOX_BG },
        { text: `Tools:       ${toolNames}`, style: BOX_BG },
        { text: `Skills:      ${skillNames}`, style: BOX_BG },
        { text: `Superpowers: ${state.withSuperpowers ? (state.updateSuperpowers ? 'Yes (+ update)' : 'Yes') : 'No'}`, style: BOX_BG },
        { text: `Swarm MCP:   ${state.withMcp ? 'Register automatically' : 'Skip'}`, style: BOX_BG },
        { text: '', style: BOX_BG },
      ];
      actions.forEach((act, idx) => {
        lines.push({
          text: `${state.cursor === idx ? '▶' : ' '} [ ${act} ]`,
          style: state.cursor === idx ? BTN_ACTIVE : BOX_BG,
        });
      });
      drawScreen('Confirm Installation', 'Step 4/4', lines, '↑/↓ Move   Enter Execute   b Back   q Quit');
      return;
    }

    if (state.step === 'done' || state.step === 'status') {
      const maxVisible = Math.max(8, (out.rows || 24) - 10);
      const maxScroll = Math.max(0, state.logs.length - maxVisible);
      state.scrollOffset = Math.max(0, Math.min(state.scrollOffset, maxScroll));
      const slice = state.logs.slice(state.scrollOffset, state.scrollOffset + maxVisible);
      const lines = slice.map((l) => ({ text: l, style: BOX_BG }));
      lines.push({ text: '', style: BOX_BG });
      lines.push({ text: '  [ Return to Menu / Enter ]   [ q Quit ]', style: BTN_ACTIVE });
      const title = state.step === 'status' ? 'System Status' : (state.dryRun ? 'Dry Run Complete' : 'Installation Complete');
      drawScreen(title, 'Done', lines, '↑/↓ Scroll   Enter Menu   q Quit');
    }
  }

  function executeInstall(dryRun) {
    state.dryRun = dryRun;
    state.logs = [];
    state.scrollOffset = 0;
    const plan = {
      tools: TOOLS.filter((t) => state.selectedTools.has(t.id)),
      skills: allSkills.filter((s) => state.selectedSkills.has(s.id)),
      withSuperpowers: state.withSuperpowers,
      updateSuperpowers: state.updateSuperpowers,
      withMcp: state.withMcp,
      dryRun,
    };
    try {
      runInstallPlan(plan, (msg) => {
        for (const l of String(msg).split('\n')) state.logs.push(l);
      });
    } catch (err) {
      state.logs.push(`ERROR: ${err.message}`);
    }
    state.step = 'done';
    state.cursor = 0;
    render();
  }

  function handleKey(key) {
    if (key === '\x03' || key === 'q' || key === 'Q') {
      cleanup();
      process.exit(0);
    }

    const isUp = key === '\x1b[A' || key === 'k';
    const isDown = key === '\x1b[B' || key === 'j';
    const isSpace = key === ' ';
    const isEnter = key === '\r' || key === '\n';
    const isBack = key === 'b' || key === 'B' || key === '\x1b';

    if (state.step === 'done' || state.step === 'status') {
      if (isUp) state.scrollOffset = Math.max(0, state.scrollOffset - 1);
      else if (isDown) state.scrollOffset += 1;
      else if (isEnter || isBack) {
        state.step = 'welcome';
        state.cursor = 0;
      }
      render();
      return;
    }

    if (state.step === 'welcome') {
      if (isUp) state.cursor = (state.cursor + 2) % 3;
      else if (isDown) state.cursor = (state.cursor + 1) % 3;
      else if (isEnter) {
        if (state.cursor === 0) {
          state.step = 'tools';
          state.cursor = 0;
        } else if (state.cursor === 1) {
          state.logs = getStatusReportLines();
          state.scrollOffset = 0;
          state.step = 'status';
        } else {
          cleanup();
          process.exit(0);
        }
      }
      render();
      return;
    }

    if (state.step === 'tools') {
      const maxIdx = TOOLS.length;
      if (isUp) state.cursor = (state.cursor + maxIdx) % (maxIdx + 1);
      else if (isDown) state.cursor = (state.cursor + 1) % (maxIdx + 1);
      else if (isBack) {
        state.step = 'welcome';
        state.cursor = 0;
      } else if (isSpace && state.cursor < TOOLS.length) {
        const id = TOOLS[state.cursor].id;
        if (state.selectedTools.has(id)) state.selectedTools.delete(id);
        else state.selectedTools.add(id);
      } else if (isEnter) {
        if (state.cursor < TOOLS.length) {
          const id = TOOLS[state.cursor].id;
          if (state.selectedTools.has(id)) state.selectedTools.delete(id);
          else state.selectedTools.add(id);
        } else {
          state.step = 'skills';
          state.cursor = 0;
        }
      }
      render();
      return;
    }

    if (state.step === 'skills') {
      const spIdx = allSkills.length;
      const updIdx = spIdx + 1;
      const btnIdx = updIdx + 1;
      const count = btnIdx + 1;

      const toggleSkillItem = (idx) => {
        if (idx < allSkills.length) {
          const id = allSkills[idx].id;
          if (state.selectedSkills.has(id)) state.selectedSkills.delete(id);
          else state.selectedSkills.add(id);
        } else if (idx === spIdx) {
          state.withSuperpowers = !state.withSuperpowers;
        } else if (idx === updIdx) {
          state.updateSuperpowers = !state.updateSuperpowers;
          if (state.updateSuperpowers) state.withSuperpowers = true;
        }
      };

      if (isUp) state.cursor = (state.cursor + count - 1) % count;
      else if (isDown) state.cursor = (state.cursor + 1) % count;
      else if (isBack) {
        state.step = 'tools';
        state.cursor = 0;
      } else if (isSpace && state.cursor < btnIdx) {
        toggleSkillItem(state.cursor);
      } else if (isEnter) {
        if (state.cursor < btnIdx) toggleSkillItem(state.cursor);
        else {
          state.step = 'mcp';
          state.cursor = 0;
        }
      }
      render();
      return;
    }

    if (state.step === 'mcp') {
      if (isUp || isDown) state.cursor = state.cursor === 0 ? 1 : 0;
      else if (isBack) {
        state.step = 'skills';
        state.cursor = 0;
      } else if (isSpace && state.cursor === 0) {
        state.withMcp = !state.withMcp;
      } else if (isEnter) {
        if (state.cursor === 0) state.withMcp = !state.withMcp;
        else {
          state.step = 'summary';
          state.cursor = 0;
        }
      }
      render();
      return;
    }

    if (state.step === 'summary') {
      if (isUp) state.cursor = (state.cursor + 2) % 3;
      else if (isDown) state.cursor = (state.cursor + 1) % 3;
      else if (isBack) {
        state.step = 'mcp';
        state.cursor = 0;
      } else if (isEnter) {
        if (state.cursor === 0) executeInstall(false);
        else if (state.cursor === 1) executeInstall(true);
        else {
          state.step = 'mcp';
          state.cursor = 0;
        }
      }
      render();
    }
  }

  inp.on('data', (chunk) => handleKey(chunk.toString('utf8')));
  out.on('resize', render);
  render();
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

function printHelp() {
  console.log(`acp-skills installer

Usage:
  ./install.sh                  Launch interactive Debian-style TUI wizard (in TTY)
  ./install.sh [options]        Run non-interactively with CLI flags

Options:
  --antigravity                 Target Antigravity (~/.gemini/config)
  --claude                      Target Claude Code (~/.claude)
  --jeikcode                    Target JeikCode Desktop (~/.jeikcode)
  --opencode                    Target OpenCode (~/.config/opencode)
  --all                         Target all detected/supported tools
  --with-superpowers            Install & link obra/superpowers (JeikCode & OpenCode)
  --update                      Update ~/.local/share/superpowers via git pull
  --with-mcp                    Register swarm MCP server in selected tools
  --status, --doctor            Show current symlink, MCP, and superpowers status
  --dry-run                     Preview actions without making changes
  --no-tui                      Force non-interactive CLI mode
  -h, --help                    Show this help message
`);
}

function main() {
  const args = process.argv.slice(2);

  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    return;
  }

  if (args.includes('--status') || args.includes('--doctor')) {
    console.log(getStatusReportLines().join('\n'));
    return;
  }

  const hasFlags = args.length > 0;
  const noTui = args.includes('--no-tui');
  const isInteractive = !hasFlags && !noTui && process.stdin.isTTY && process.stdout.isTTY;

  if (isInteractive) {
    runTui();
    return;
  }

  const explicitTools = [];
  if (args.includes('--all')) {
    explicitTools.push(...TOOLS);
  } else {
    if (args.includes('--antigravity')) explicitTools.push(TOOLS.find((t) => t.id === 'antigravity'));
    if (args.includes('--claude')) explicitTools.push(TOOLS.find((t) => t.id === 'claude'));
    if (args.includes('--jeikcode')) explicitTools.push(TOOLS.find((t) => t.id === 'jeikcode'));
    if (args.includes('--opencode')) explicitTools.push(TOOLS.find((t) => t.id === 'opencode'));
  }

  const selectedTools = explicitTools.length > 0 ? explicitTools : TOOLS.filter(detectTool);
  const plan = {
    tools: selectedTools,
    skills: discoverSkills(),
    withSuperpowers: args.includes('--with-superpowers'),
    updateSuperpowers: args.includes('--update'),
    withMcp: args.includes('--with-mcp'),
    dryRun: args.includes('--dry-run'),
  };

  runInstallPlan(plan);
}

main();

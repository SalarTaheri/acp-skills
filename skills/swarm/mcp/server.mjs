#!/usr/bin/env node
/**
 * Portable Swarm MCP Server + Live Web Dashboard
 * Zero external dependencies (Node.js ESM).
 *
 * - Persists swarm state on disk under ~/.local/share/swarm-mcp/swarms/<swarm_id>/
 * - Always reads fresh from disk so multiple MCP processes share state seamlessly.
 * - Serves a live Swarm Board dashboard on http://127.0.0.1:47321 (or reuses an
 *   already-running swarm-mcp dashboard on 47321, or falls back to an ephemeral port).
 * - Implements MCP stdio JSON-RPC 2.0 (supports newline-delimited JSON and Content-Length).
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = path.join(os.homedir(), '.local', 'share', 'swarm-mcp', 'swarms');
const UI_FILE = path.join(__dirname, 'board-ui.html');
const DEFAULT_PORT = Number(process.env.SWARM_BOARD_PORT || 47321);
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

fs.mkdirSync(DATA_ROOT, { recursive: true });

// ---------------------------------------------------------------------------
// Disk Persistence Helpers
// ---------------------------------------------------------------------------

function sanitizeId(id) {
  const clean = String(id || '').trim();
  if (!SAFE_ID_RE.test(clean)) {
    throw new Error(`Invalid swarm_id "${id}". Use 1-80 chars of [a-zA-Z0-9_-].`);
  }
  return clean;
}

function swarmDir(swarmId) {
  return path.join(DATA_ROOT, sanitizeId(swarmId));
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function readBoard(swarmId) {
  const file = path.join(swarmDir(swarmId), 'board.jsonl');
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  const out = [];
  for (const line of lines) {
    try {
      out.push(JSON.parse(line));
    } catch {
      // Skip malformed line if partial write occurred
    }
  }
  return out;
}

function extractMentions(text) {
  const set = new Set();
  const re = /(?:^|[\s(])@([a-zA-Z0-9_-]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    set.add(m[1].toLowerCase());
  }
  return [...set];
}

function extractTags(text) {
  const tags = [];
  if (/\[done\]/i.test(text)) tags.push('done');
  if (/\[blocked\]/i.test(text)) tags.push('blocked');
  if (/\[stall\]/i.test(text)) tags.push('stall');
  return tags;
}

function listSwarmsFromDisk() {
  if (!fs.existsSync(DATA_ROOT)) return [];
  const entries = fs.readdirSync(DATA_ROOT, { withFileTypes: true });
  const swarms = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !SAFE_ID_RE.test(ent.name)) continue;
    const dir = path.join(DATA_ROOT, ent.name);
    const meta = readJsonSafe(path.join(dir, 'meta.json'), null);
    if (!meta) continue;
    const members = readJsonSafe(path.join(dir, 'members.json'), []);
    const messages = readBoard(ent.name);
    swarms.push({
      swarm_id: meta.swarm_id || ent.name,
      title: meta.title || ent.name,
      workspace_root: meta.workspace_root || '',
      created_at: meta.created_at || '',
      updated_at: meta.updated_at || meta.created_at || '',
      member_count: Array.isArray(members) ? members.length : 0,
      message_count: messages.length,
    });
  }
  swarms.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  return swarms;
}

function resolveSwarmId(optionalId) {
  if (optionalId && String(optionalId).trim()) {
    const id = sanitizeId(optionalId);
    if (!fs.existsSync(path.join(swarmDir(id), 'meta.json'))) {
      throw new Error(`Swarm "${id}" does not exist.`);
    }
    return id;
  }
  const all = listSwarmsFromDisk();
  if (all.length === 0) {
    throw new Error('No swarms found. Call swarm_init first.');
  }
  return all[0].swarm_id;
}

function getSwarmDetail(swarmId) {
  const id = sanitizeId(swarmId);
  const dir = swarmDir(id);
  const meta = readJsonSafe(path.join(dir, 'meta.json'), null);
  if (!meta) return null;
  const members = readJsonSafe(path.join(dir, 'members.json'), []);
  const messages = readBoard(id);
  const channels = {};
  const edgeMap = new Map();

  for (const msg of messages) {
    const ch = msg.channel || 'main';
    channels[ch] = (channels[ch] || 0) + 1;
    for (const to of msg.mentions || []) {
      const key = `${msg.from}->${to}`;
      edgeMap.set(key, {
        from: msg.from,
        to,
        count: (edgeMap.get(key)?.count || 0) + 1,
      });
    }
  }
  if (!channels.main) channels.main = 0;

  return {
    meta,
    members,
    messages,
    channels,
    mentions_summary: [...edgeMap.values()].sort((a, b) => b.count - a.count),
  };
}

function appendPost(swarmId, from, text, channel = 'main') {
  const id = resolveSwarmId(swarmId);
  const dir = swarmDir(id);
  const metaPath = path.join(dir, 'meta.json');
  const meta = readJsonSafe(metaPath, { swarm_id: id, title: id });
  const existing = readBoard(id);
  const nextSeq = existing.length > 0 ? Number(existing[existing.length - 1].seq || existing.length) + 1 : 1;
  const now = new Date().toISOString();
  const cleanChannel = String(channel || 'main').replace(/^#/, '').trim() || 'main';
  const post = {
    seq: nextSeq,
    ts: now,
    from: String(from || 'coordinator').trim(),
    channel: cleanChannel,
    text: String(text || ''),
    mentions: extractMentions(String(text || '')),
    tags: extractTags(String(text || '')),
  };
  fs.appendFileSync(path.join(dir, 'board.jsonl'), JSON.stringify(post) + '\n', 'utf8');
  meta.updated_at = now;
  writeJsonAtomic(metaPath, meta);
  notifySseClients();
  return post;
}

// ---------------------------------------------------------------------------
// Dashboard HTTP + SSE Server
// ---------------------------------------------------------------------------

let boardBaseUrl = `http://127.0.0.1:${DEFAULT_PORT}`;
let ownsHttpServer = false;
let httpServer = null;
const sseClients = new Set();
let lastDiskSnapshot = '';

function notifySseClients() {
  for (const res of sseClients) {
    try {
      res.write(`event: update\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}

function computeDiskSnapshot() {
  try {
    const swarms = listSwarmsFromDisk();
    return swarms.map((s) => `${s.swarm_id}:${s.updated_at}:${s.message_count}:${s.member_count}`).join('|');
  } catch {
    return '';
  }
}

function probeExistingServer(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/health`, { timeout: 1200 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          resolve(Boolean(parsed && parsed.ok && parsed.app === 'swarm-mcp'));
        } catch {
          resolve(false);
        }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function createHttpHandler(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = url.pathname;

  if (req.method === 'GET' && pathname === '/') {
    const html = fs.readFileSync(UI_FILE, 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
    return;
  }

  if (req.method === 'GET' && pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, app: 'swarm-mcp', pid: process.pid, url: boardBaseUrl }));
    return;
  }

  if (req.method === 'GET' && pathname === '/api/swarms') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ swarms: listSwarmsFromDisk() }));
    return;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/swarm/')) {
    const id = decodeURIComponent(pathname.slice('/api/swarm/'.length));
    try {
      const detail = getSwarmDetail(id);
      if (!detail) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Swarm not found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(detail));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (req.method === 'POST' && pathname.startsWith('/api/swarm/') && pathname.endsWith('/post')) {
    const middle = pathname.slice('/api/swarm/'.length, -'/post'.length);
    const id = decodeURIComponent(middle);
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 256 * 1024) req.destroy();
    });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        if (!payload.text || !String(payload.text).trim()) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'text is required' }));
          return;
        }
        const post = appendPost(id, payload.from || 'user', payload.text, payload.channel || 'main');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, message: post }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
}

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(createHttpHandler);
    srv.once('error', (err) => reject(err));
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

async function startDashboardServer() {
  try {
    httpServer = await listenOn(DEFAULT_PORT);
    ownsHttpServer = true;
    boardBaseUrl = `http://127.0.0.1:${DEFAULT_PORT}`;
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      const reusable = await probeExistingServer(DEFAULT_PORT);
      if (reusable) {
        boardBaseUrl = `http://127.0.0.1:${DEFAULT_PORT}`;
        return;
      }
    }
    try {
      httpServer = await listenOn(0);
      ownsHttpServer = true;
      const addr = httpServer.address();
      if (addr && typeof addr === 'object') {
        boardBaseUrl = `http://127.0.0.1:${addr.port}`;
      }
    } catch (fallbackErr) {
      console.error('[swarm-mcp] Failed to start dashboard HTTP server:', fallbackErr.message);
    }
  }

  if (ownsHttpServer) {
    lastDiskSnapshot = computeDiskSnapshot();
    const timer = setInterval(() => {
      if (sseClients.size === 0) return;
      const snap = computeDiskSnapshot();
      if (snap !== lastDiskSnapshot) {
        lastDiskSnapshot = snap;
        notifySseClients();
      }
    }, 1000);
    timer.unref();
  }
}

const dashboardReady = startDashboardServer();

// ---------------------------------------------------------------------------
// MCP Tools Definition & Handlers
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: 'swarm_init',
    description: 'Initialize a new swarm board on disk and return its swarm_id and live dashboard board_url.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short descriptive title for the swarm.' },
        workspace_root: { type: 'string', description: 'Optional workspace directory path.' },
        swarm_id: { type: 'string', description: 'Optional custom swarm_id ([a-zA-Z0-9_-]{1,80}).' },
      },
      required: ['title'],
    },
  },
  {
    name: 'swarm_add_member',
    description: 'Register a worker/verifier/monitor member on the swarm roster and post its @mention brief on the board.',
    inputSchema: {
      type: 'object',
      properties: {
        swarm_id: { type: 'string', description: 'Target swarm_id.' },
        name: { type: 'string', description: 'Short unique member name (e.g. parser, verifier, docs).' },
        brief: { type: 'string', description: 'Complete self-contained assignment brief for this member.' },
        role: { type: 'string', description: 'Optional role: worker, verifier, coordinator, monitor (default: worker).' },
        workspace: { type: 'string', description: 'Optional workspace or git worktree path owned by this member.' },
      },
      required: ['swarm_id', 'name', 'brief'],
    },
  },
  {
    name: 'swarm_update_member',
    description: 'Update a swarm member status (working, waiting, done, stopped, killed) and optional note.',
    inputSchema: {
      type: 'object',
      properties: {
        swarm_id: { type: 'string', description: 'Target swarm_id.' },
        name: { type: 'string', description: 'Member name.' },
        status: {
          type: 'string',
          enum: ['working', 'waiting', 'done', 'stopped', 'killed'],
          description: 'New member status.',
        },
        note: { type: 'string', description: 'Optional short status note.' },
      },
      required: ['swarm_id', 'name', 'status'],
    },
  },
  {
    name: 'swarm_post',
    description: 'Post a message to the shared swarm board. Supports @mentions and [done]/[blocked]/[stall] tags.',
    inputSchema: {
      type: 'object',
      properties: {
        swarm_id: { type: 'string', description: 'Target swarm_id.' },
        from: { type: 'string', description: 'Sender member name (e.g. coordinator, parser, verifier).' },
        text: { type: 'string', description: 'Message body.' },
        channel: { type: 'string', description: 'Optional channel name without # (default: main).' },
      },
      required: ['swarm_id', 'from', 'text'],
    },
  },
  {
    name: 'swarm_read',
    description: 'Read posts from the shared swarm board, optionally filtering by sequence number, channel, or @mention.',
    inputSchema: {
      type: 'object',
      properties: {
        swarm_id: { type: 'string', description: 'Target swarm_id.' },
        since: { type: 'number', description: 'Return only messages with seq > since.' },
        channel: { type: 'string', description: 'Optional channel filter.' },
        mention: { type: 'string', description: 'Optional member name to filter posts mentioning @<mention> or @all.' },
        limit: { type: 'number', description: 'Maximum number of messages to return (default: 100).' },
      },
      required: ['swarm_id'],
    },
  },
  {
    name: 'swarm_status',
    description: 'Get full roster status, message counts, channels, and dashboard URL for a swarm (defaults to latest swarm).',
    inputSchema: {
      type: 'object',
      properties: {
        swarm_id: { type: 'string', description: 'Optional swarm_id. Omit to inspect the most recently updated swarm.' },
      },
    },
  },
  {
    name: 'swarm_board_url',
    description: 'Return the live web dashboard URL for a swarm.',
    inputSchema: {
      type: 'object',
      properties: {
        swarm_id: { type: 'string', description: 'Optional swarm_id.' },
      },
    },
  },
];

async function handleToolCall(name, args = {}) {
  await dashboardReady;

  switch (name) {
    case 'swarm_init': {
      const title = String(args.title || '').trim();
      if (!title) throw new Error('title is required');
      const id = args.swarm_id
        ? sanitizeId(args.swarm_id)
        : `swarm-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${crypto.randomBytes(2).toString('hex')}`;
      const dir = swarmDir(id);
      fs.mkdirSync(dir, { recursive: true });
      const now = new Date().toISOString();
      const meta = {
        swarm_id: id,
        title,
        workspace_root: args.workspace_root ? String(args.workspace_root) : '',
        created_at: now,
        updated_at: now,
      };
      const members = [
        {
          name: 'coordinator',
          role: 'coordinator',
          brief: `Coordinate swarm "${title}"`,
          workspace: meta.workspace_root || 'inherit',
          status: 'working',
          note: 'Initialized swarm',
          created_at: now,
          updated_at: now,
        },
      ];
      writeJsonAtomic(path.join(dir, 'meta.json'), meta);
      writeJsonAtomic(path.join(dir, 'members.json'), members);
      if (!fs.existsSync(path.join(dir, 'board.jsonl'))) {
        fs.writeFileSync(path.join(dir, 'board.jsonl'), '', 'utf8');
      }
      notifySseClients();
      return {
        swarm_id: id,
        title,
        workspace_root: meta.workspace_root,
        board_url: `${boardBaseUrl}/?swarm=${encodeURIComponent(id)}`,
        data_dir: dir,
      };
    }

    case 'swarm_add_member': {
      const id = resolveSwarmId(args.swarm_id);
      const memberName = String(args.name || '').trim().toLowerCase();
      const brief = String(args.brief || '').trim();
      if (!memberName || !/^[a-z0-9_-]{1,32}$/.test(memberName)) {
        throw new Error('name must match [a-z0-9_-]{1,32}');
      }
      if (!brief) throw new Error('brief is required');

      const dir = swarmDir(id);
      const membersPath = path.join(dir, 'members.json');
      const members = readJsonSafe(membersPath, []);
      const now = new Date().toISOString();
      const idx = members.findIndex((m) => m.name === memberName);
      const entry = {
        name: memberName,
        role: String(args.role || (memberName.startsWith('verifier') ? 'verifier' : 'worker')),
        brief,
        workspace: args.workspace ? String(args.workspace) : 'inherit',
        status: 'working',
        note: 'Assigned',
        created_at: idx >= 0 ? members[idx].created_at : now,
        updated_at: now,
      };
      if (idx >= 0) members[idx] = entry;
      else members.push(entry);
      writeJsonAtomic(membersPath, members);

      const post = appendPost(id, 'coordinator', `@${memberName} ${brief}`, 'main');
      return { ok: true, swarm_id: id, member: entry, post };
    }

    case 'swarm_update_member': {
      const id = resolveSwarmId(args.swarm_id);
      const memberName = String(args.name || '').trim().toLowerCase();
      const status = String(args.status || '').trim().toLowerCase();
      const allowed = new Set(['working', 'waiting', 'done', 'stopped', 'killed']);
      if (!allowed.has(status)) {
        throw new Error(`Invalid status "${status}". Allowed: ${[...allowed].join(', ')}`);
      }
      const membersPath = path.join(swarmDir(id), 'members.json');
      const members = readJsonSafe(membersPath, []);
      const idx = members.findIndex((m) => m.name === memberName);
      const now = new Date().toISOString();
      if (idx < 0) {
        throw new Error(`Member "${memberName}" not found in swarm "${id}"`);
      }
      members[idx].status = status;
      if (args.note !== undefined) members[idx].note = String(args.note);
      members[idx].updated_at = now;
      writeJsonAtomic(membersPath, members);
      notifySseClients();
      return { ok: true, swarm_id: id, member: members[idx] };
    }

    case 'swarm_post': {
      const id = resolveSwarmId(args.swarm_id);
      const from = String(args.from || '').trim();
      const text = String(args.text || '').trim();
      if (!from) throw new Error('from is required');
      if (!text) throw new Error('text is required');
      const post = appendPost(id, from, text, args.channel || 'main');
      return { ok: true, swarm_id: id, seq: post.seq, post };
    }

    case 'swarm_read': {
      const id = resolveSwarmId(args.swarm_id);
      const allMsgs = readBoard(id);
      const latestSeq = allMsgs.length > 0 ? allMsgs[allMsgs.length - 1].seq : 0;
      const since = args.since !== undefined ? Number(args.since) : 0;
      const chan = args.channel ? String(args.channel).replace(/^#/, '').trim() : '';
      const mention = args.mention ? String(args.mention).replace(/^@/, '').trim().toLowerCase() : '';
      const limit = args.limit !== undefined ? Math.max(1, Math.min(500, Number(args.limit))) : 100;

      let filtered = allMsgs.filter((m) => Number(m.seq) > since);
      if (chan) filtered = filtered.filter((m) => (m.channel || 'main') === chan);
      if (mention) {
        filtered = filtered.filter(
          (m) => (m.mentions || []).includes(mention) || (m.mentions || []).includes('all')
        );
      }
      if (filtered.length > limit) {
        filtered = filtered.slice(filtered.length - limit);
      }
      return {
        swarm_id: id,
        latest_seq: latestSeq,
        count: filtered.length,
        messages: filtered,
      };
    }

    case 'swarm_status': {
      if (!args.swarm_id) {
        const list = listSwarmsFromDisk();
        if (list.length === 0) {
          return { swarms: [], board_url: boardBaseUrl, message: 'No active swarms.' };
        }
      }
      const id = resolveSwarmId(args.swarm_id);
      const detail = getSwarmDetail(id);
      const msgs = detail.messages || [];
      const latestSeq = msgs.length > 0 ? msgs[msgs.length - 1].seq : 0;
      return {
        swarm_id: id,
        title: detail.meta.title,
        workspace_root: detail.meta.workspace_root,
        board_url: `${boardBaseUrl}/?swarm=${encodeURIComponent(id)}`,
        latest_seq: latestSeq,
        message_count: msgs.length,
        channels: detail.channels,
        members: detail.members.map((m) => ({
          name: m.name,
          role: m.role,
          status: m.status,
          workspace: m.workspace,
          note: m.note,
          updated_at: m.updated_at,
        })),
      };
    }

    case 'swarm_board_url': {
      let id = '';
      if (args.swarm_id) {
        id = resolveSwarmId(args.swarm_id);
      } else {
        const list = listSwarmsFromDisk();
        if (list.length > 0) id = list[0].swarm_id;
      }
      return {
        swarm_id: id || null,
        base_url: boardBaseUrl,
        board_url: id ? `${boardBaseUrl}/?swarm=${encodeURIComponent(id)}` : boardBaseUrl,
      };
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ---------------------------------------------------------------------------
// MCP Stdio JSON-RPC 2.0 Transport (newline-delimited + Content-Length)
// ---------------------------------------------------------------------------

let useContentLength = false;
let recvBuffer = Buffer.alloc(0);

function sendRpc(obj) {
  const json = JSON.stringify(obj);
  if (useContentLength) {
    const byteLen = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    process.stdout.write(json + '\n');
  }
}

async function processRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  const hasId = id !== undefined && id !== null;

  if (!method) return;

  try {
    if (method === 'initialize') {
      const clientVersion = params?.protocolVersion || '2024-11-05';
      if (hasId) {
        sendRpc({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: clientVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'swarm-mcp', version: '1.0.0' },
          },
        });
      }
      return;
    }

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return;
    }

    if (method === 'ping') {
      if (hasId) sendRpc({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      if (hasId) sendRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await handleToolCall(toolName, toolArgs);
        if (hasId) {
          sendRpc({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            },
          });
        }
      } catch (toolErr) {
        if (hasId) {
          sendRpc({
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: `Error: ${toolErr.message}` }],
            },
          });
        }
      }
      return;
    }

    if (hasId) {
      sendRpc({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (hasId) {
      sendRpc({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err.message || 'Internal error' },
      });
    }
  }
}

function drainBuffer() {
  while (recvBuffer.length > 0) {
    // Trim leading CRLF/spaces only if not inside Content-Length header
    const strPreview = recvBuffer.toString('utf8', 0, Math.min(recvBuffer.length, 64));
    if (/^\s*Content-Length:/i.test(strPreview)) {
      useContentLength = true;
      const headerEnd = recvBuffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const headerText = recvBuffer.slice(0, headerEnd).toString('utf8');
      const match = /Content-Length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        recvBuffer = recvBuffer.slice(headerEnd + 4);
        continue;
      }
      const len = Number(match[1]);
      const total = headerEnd + 4 + len;
      if (recvBuffer.length < total) return;
      const payload = recvBuffer.slice(headerEnd + 4, total).toString('utf8');
      recvBuffer = recvBuffer.slice(total);
      try {
        const parsed = JSON.parse(payload);
        void processRpcMessage(parsed);
      } catch (e) {
        console.error('[swarm-mcp] Invalid JSON (Content-Length):', e.message);
      }
      continue;
    }

    const nlIdx = recvBuffer.indexOf('\n');
    if (nlIdx === -1) return;
    const line = recvBuffer.slice(0, nlIdx).toString('utf8').trim();
    recvBuffer = recvBuffer.slice(nlIdx + 1);
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      void processRpcMessage(parsed);
    } catch (e) {
      console.error('[swarm-mcp] Invalid JSON line:', e.message);
    }
  }
}

process.stdin.on('data', (chunk) => {
  recvBuffer = Buffer.concat([recvBuffer, chunk]);
  drainBuffer();
});

process.stdin.on('end', () => {
  if (httpServer) {
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  } else {
    process.exit(0);
  }
});

process.on('SIGTERM', () => {
  if (httpServer) httpServer.close(() => process.exit(0));
  else process.exit(0);
});

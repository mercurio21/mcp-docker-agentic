// Cloudflare Worker: MCP server for Docker Sandboxes (Docker Agentic Platform).
// Stateless (createMcpHandler); the caller's Docker credential arrives on every request:
//   Authorization: Bearer <docker_username>:<PAT>   (or Basic base64(username:PAT))
// The router stores it per agent (BYOK). The Worker keeps no secrets.
import { McpServer } from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { z } from 'zod';
import { Sandboxes, pat } from '@docker/sandboxes';

const MAX_OUT = 100_000;
const CLIENT_TTL_MS = 30 * 60_000;
const clients = new Map(); // sha256(user:pat) -> { client, seen }; reuses short-lived tokens across requests

export function parseCredential(header) {
  if (!header) return undefined;
  const m = /^\s*(Bearer|Basic)\s+(.+?)\s*$/i.exec(header);
  if (!m) throw new Error('Authorization must be "Bearer <docker_username>:<PAT>" or "Basic base64(username:PAT)"');
  const raw = m[1].toLowerCase() === 'basic' ? new TextDecoder().decode(Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0))) : m[2];
  const i = raw.indexOf(':');
  if (i <= 0 || i === raw.length - 1) throw new Error('Credential must be "<docker_username>:<PAT>"');
  return { username: raw.slice(0, i), personalAccessToken: raw.slice(i + 1) };
}

function clientFor(cred) {
  if (!cred) throw new Error('No Docker credential. Store "Bearer <docker_username>:<PAT>" for this server on the router (BYOK).');
  const key = `${cred.username}:${cred.personalAccessToken}`; // isolate-local memory only, never logged
  const now = Date.now();
  for (const [k, v] of clients) if (now - v.seen > CLIENT_TTL_MS) { clients.delete(k); v.client.close().catch(() => {}); }
  let e = clients.get(key);
  if (!e) clients.set(key, (e = { client: new Sandboxes({ auth: pat(cred) }) }));
  e.seen = now;
  return e.client;
}
const trunc = (s) => (s.length > MAX_OUT ? s.slice(0, MAX_OUT) + `\n…[truncated ${s.length - MAX_OUT} chars]` : s);
const dec = (v) => (typeof v === 'string' ? v : v ? new TextDecoder().decode(v) : '');
const ok = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const wrap = (fn) => async (args) => {
  try { return ok(await fn(args)); }
  catch (e) { return { isError: true, content: [{ type: 'text', text: `${e?.name || 'Error'}: ${e?.message || e}${e?.requestId ? ` (requestId ${e.requestId})` : ''}` }] }; }
};
const brief = (s) => ({ name: s.name, displayName: s.displayName, status: s.status, uid: s.uid, core: s.core && { endpoint: s.core.endpoint, createdAt: s.core.createdAt } });


export function build(cred) {
  const client = () => clientFor(cred);
  const srv = new McpServer({ name: 'docker-sandboxes', version: '0.1.0' });
  const T = (name, description, shape, fn, extra = {}) =>
    srv.registerTool(name, { description, inputSchema: z.object(shape), annotations: extra }, wrap(fn));
  const name = z.string().describe('Sandbox resource name as returned by sandbox_create/sandbox_list');

  T('sandbox_kits', 'List bundled kits (shell, claude, codex, ...) usable in sandbox_create.', {},
    async () => client().kits.list().map((k) => ({ name: k.name ?? k.id, description: k.description })), { readOnlyHint: true });

  T('sandbox_create', 'Create a cloud sandbox (microVM) from a kit (e.g. "shell", which has Docker Engine) or a registry image, wait until running. Billed per second until deleted.', {
    kit: z.string().optional().describe('Bundled kit name, e.g. "shell". Use this OR image.'),
    image: z.string().optional().describe('Registry image reference, e.g. "python:3.12"'),
    displayName: z.string().optional(),
    size: z.enum(['micro', 'small', 'medium', 'large', 'xl']).default('small'),
    timeoutSec: z.number().int().positive().default(300).describe('Max seconds to wait for running'),
  }, async ({ kit, image, displayName, size, timeoutSec }) => {
    if (!!kit === !!image) throw new Error('Provide exactly one of kit or image');
    const opts = { timeoutMs: timeoutSec * 1000 };
    const input = { displayName, resources: size };
    const accepted = kit ? await client().kits.launch(kit, input) : await client().create({ ...input, imageRef: image });
    return brief(await accepted.waitUntilRunning(opts));
  });

  T('sandbox_list', 'List sandboxes of this account.', { limit: z.number().int().min(1).max(200).default(50) },
    async ({ limit }) => { const out = []; for await (const s of client().allSandboxes({ query: { pageSize: Math.min(limit, 100) } })) { out.push(brief(s)); if (out.length >= limit) break; } return out; }, { readOnlyHint: true });

  T('sandbox_get', 'Get sandbox state.', { name }, async ({ name }) => brief(await client().get(name)), { readOnlyHint: true });
  T('sandbox_stop', 'Stop a sandbox (keeps its disk, stops billing for compute).', { name }, async ({ name }) => { const s = await client().get(name); const r = await s.stop(); return brief(await r.waitUntilStopped({ timeoutMs: 120_000 })); });
  T('sandbox_start', 'Start a stopped sandbox.', { name }, async ({ name }) => { const s = await client().get(name); const r = await s.start(); return brief(await r.waitUntilRunning({ timeoutMs: 180_000 })); });
  T('sandbox_delete', 'Delete a sandbox permanently. Download needed files first.', { name }, async ({ name }) => {
    const s = await client().get(name); const d = await s.delete(); if (d) await d.waitUntilDeleted({ timeoutMs: 120_000 }); return { deleted: name };
  }, { destructiveHint: true });

  T('sandbox_exec', 'Run a command in a sandbox and return stdout, stderr, exit code. Pass cmd as an argv array, or script for a `sh -c` string (pipes, &&, env). Long commands (builds, test suites) are fine: uses the process API with a total timeout.', {
    name, cmd: z.array(z.string()).optional().describe('argv, e.g. ["npm","test"]'),
    script: z.string().optional().describe('shell script run via sh -c'),
    cwd: z.string().optional(), timeoutSec: z.number().int().positive().max(3600).default(300),
  }, async ({ name, cmd, script, cwd, timeoutSec }) => {
    if (!!cmd === !!script) throw new Error('Provide exactly one of cmd or script');
    let args = cmd ?? ['sh', '-c', script];
    if (cwd) args = ['sh', '-c', 'cd "$1" && shift && exec "$@"', 'sh', cwd, ...args];
    const sb = await client().get(name);
    const r = await sb.processes.run({ args }, { timeoutMs: timeoutSec * 1000 });
    return { exitCode: r.exitCode, stdout: trunc(dec(r.stdout)), stderr: trunc(dec(r.stderr)), incomplete: r.incomplete };
  });

  T('sandbox_file_read', 'Read a text file from a sandbox (UTF-8, max 1 MiB).', { name, path: z.string().describe('Absolute path') },
    async ({ name, path }) => trunc(await (await client().get(name)).files.read(path, { encoding: 'utf8', maxBytes: 1 << 20 })), { readOnlyHint: true });
  T('sandbox_file_write', 'Write a text file into a sandbox (creates/overwrites; make parent dir with sandbox_exec mkdir -p if missing).', {
    name, path: z.string().describe('Absolute path'), content: z.string(),
  }, async ({ name, path, content }) => { await (await client().get(name)).files.write(path, content); return { written: path, bytes: new TextEncoder().encode(content).length }; });
  T('sandbox_file_list', 'List a directory in a sandbox.', { name, path: z.string().default('/') },
    async ({ name, path }) => (await (await client().get(name)).files.all(path).collect()).slice(0, 500), { readOnlyHint: true });

  T('sandbox_publish_port', 'Publish a TCP port of a sandbox and get a public URL (to test web apps).', { name, port: z.number().int().min(1).max(65535) },
    async ({ name, port }) => { const p = await (await client().get(name)).ports.create({ number: port }); return { number: p.resource?.number ?? port, url: p.resource?.url ?? p.url }; });

  return srv;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return new Response('ok');
    if (url.pathname === '/healthz/hub') { // TEMP: Docker Hub reachability from Workers egress (dummy creds)
      const r = await fetch('https://hub.docker.com/v2/auth/token', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ identifier: 'probe', secret: 'dckr_pat_probe' }) });
      return new Response(`${r.status} ${r.headers.get('server')} ${r.headers.get('cf-ray')}\n${(await r.text()).slice(0, 300)}`);
    }
    if (url.pathname !== '/mcp') return new Response('not found', { status: 404 });
    let cred;
    // Router BYOK with several fields (mcp_info.byok_fields) sends them as separate headers.
    const user = request.headers.get('x-docker-username'), token = request.headers.get('x-docker-token');
    try { cred = user && token ? { username: user.trim(), personalAccessToken: token.trim() } : parseCredential(request.headers.get('authorization')); }
    catch (e) { return Response.json({ error: e.message }, { status: 401 }); }
    return createMcpHandler(() => build(cred), { route: '/mcp' })(request, env, ctx);
  },
};

// Runs the Worker in local workerd (wrangler dev) and speaks MCP over HTTP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

const PORT = 8799, BASE = `http://127.0.0.1:${PORT}`;
let dev;
const H = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' };
async function rpc(method, params, extra = {}) {
  const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { ...H, ...extra }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const text = await r.text();
  const line = text.split('\n').find((l) => l.startsWith('data: '));
  return { status: r.status, json: line ? JSON.parse(line.slice(6)) : text ? JSON.parse(text) : null };
}

before(async () => {
  dev = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1'], { stdio: 'ignore', detached: true });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/healthz`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('wrangler dev did not start');
});
after(() => { try { process.kill(-dev.pid); } catch {} });

test('initialize + tools/list without credential', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.json.result.serverInfo.name, 'docker-sandboxes');
  const list = await rpc('tools/list');
  assert.equal(list.json.result.tools.length, 12);
});
test('tool call without credential returns BYOK hint', async () => {
  const r = await rpc('tools/call', { name: 'sandbox_list', arguments: {} });
  assert.equal(r.json.result.isError, true);
  assert.match(r.json.result.content[0].text, /BYOK/);
});
test('malformed Authorization -> 401', async () => {
  const r = await rpc('tools/list', undefined, { authorization: 'Bearer nocolon' });
  assert.equal(r.status, 401);
});
test('fake PAT reaches Docker and is rejected by Docker', async () => {
  const r = await rpc('tools/call', { name: 'sandbox_list', arguments: {} }, { authorization: 'Bearer fakeuser:dckr_pat_fake' });
  assert.equal(r.json.result.isError, true);
  assert.match(r.json.result.content[0].text, /unauthenticated/i);
});

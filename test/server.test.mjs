import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCredential, build } from '../src/index.js';

test('Bearer user:pat', () => {
  assert.deepEqual(parseCredential('Bearer alice:dckr_pat_abc:def'), { username: 'alice', personalAccessToken: 'dckr_pat_abc:def' });
});
test('Basic base64(user:pat)', () => {
  const h = 'Basic ' + Buffer.from('bob:dckr_pat_x').toString('base64');
  assert.deepEqual(parseCredential(h), { username: 'bob', personalAccessToken: 'dckr_pat_x' });
});
test('missing header -> undefined', () => assert.equal(parseCredential(undefined), undefined));
test('bad shapes throw', () => {
  for (const h of ['Bearer onlytoken', 'Bearer :pat', 'Bearer user:', 'Token a:b']) assert.throws(() => parseCredential(h), h);
});
test('tools registered', () => {
  const names = Object.keys(build()._registeredTools).sort();
  assert.deepEqual(names, ['sandbox_create','sandbox_delete','sandbox_exec','sandbox_file_list','sandbox_file_read','sandbox_file_write','sandbox_get','sandbox_kits','sandbox_list','sandbox_publish_port','sandbox_start','sandbox_stop']);
});
test('tool call without credential reports BYOK hint', async () => {
  const r = await build()._registeredTools.sandbox_list.handler({ limit: 1 }, {});
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /BYOK/);
});

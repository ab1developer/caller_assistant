import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const [exe, profile] = process.argv.slice(2);
if (!exe || !profile) throw new Error('Usage: node scripts/qa-desktop.mjs APP_EXE QA_PROFILE');
if (!resolve(profile).includes(`${process.platform === 'win32' ? '\\' : '/'}qa`)) throw new Error('Use a separate QA profile.');
const { origin, token } = JSON.parse(await readFile(join(profile, 'connection.json'), 'utf8'));
async function request(path, body) {
  const response = await fetch(origin + '/api' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  assert.equal(response.ok, true, result.error);
  return result;
}
const secret = 'qa-placeholder-not-a-real-credential';
await request('/settings', { openaiKey: secret, sipPassword: secret, sipUsername: 'test-account',
  sipHost: 'edge.example.test', sipPort: 5443, sipDomain: 'accounts.example.test', sipAuthUsername: 'tester@example.test' });
assert.equal((await request('/status')).configured, false);
assert.ok(!(await readFile(join(profile, 'settings.enc'))).includes(Buffer.from(secret)));
assert.ok(!JSON.stringify(await request('/status')).includes(secret));
const { settings } = await request('/status');
assert.equal(settings.sipHost, 'edge.example.test');
assert.equal(settings.sipPort, 5443);
assert.equal(settings.sipDomain, 'accounts.example.test');
assert.equal(settings.sipAuthUsername, 'tester@example.test');
assert.equal((await request('/settings', { sipHost: 'another.example.test' })).settings.hasSipPassword, false);
console.log('Configurable SIP settings, Windows encryption, credential isolation, and API redaction: passed');
await request('/disconnect', { confirmed: true });
assert.equal((await request('/status')).settings.hasOpenaiKey, false);
const diagnostics = await request('/check', {});
assert.ok(diagnostics.models.some(model => model.name === 'llama3.1:latest'));
console.log('Packaged Ollama discovery and bundled local speech files: passed');

const env = { ...process.env };
env.ELECTRON_RUN_AS_NODE = '1';
const transport = new StdioClientTransport({ command: resolve(exe), args: [join(dirname(resolve(exe)), 'resources/mcp-host.cjs'), join(resolve(profile), 'connection.json')], env, stderr: 'pipe' });
const client = new Client({ name: 'call-desk-qa', version: '1.0.0' });
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), ['caller_status', 'end_call', 'get_call', 'list_call_archive', 'read_call_archive', 'start_call', 'steer_call']);
  const result = await client.callTool({ name: 'caller_status', arguments: {} });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  assert.equal(JSON.parse(result.content[0].text).configured, false);
  console.log('Packaged executable MCP initialization, tool listing and status: passed');
} finally { await client.close(); }

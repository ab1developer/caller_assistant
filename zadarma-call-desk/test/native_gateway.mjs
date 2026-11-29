// Offline integration test with the real native SIP worker and a local fake carrier.
// Optional arguments: PEM certificate for edge.example.test and its private key.
import net from 'node:net';
import tls from 'node:tls';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import { createSipTunnel, sipFrames } from '../src/sip-tunnel.mjs';

const host = 'edge.example.test';
const domain = 'accounts.example.test';
const [certificatePath, keyPath] = process.argv.slice(2);
const cert = certificatePath ? readFileSync(certificatePath) : null;
const seen = [], requests = [], controls = [];
const receive = socket => socket.on('data', sipFrames((header, body) => {
  const method = header.split(' ')[0]; seen.push(method);
  requests.push({ method, header, body: body.toString() });
  const h = name => header.match(new RegExp(`^${name}:\\s*(.+)$`, 'im'))?.[1] ?? '';
  const reply = (status, extra = '', content = Buffer.alloc(0)) => socket.write(Buffer.concat([Buffer.from(`SIP/2.0 ${status}\r\nVia: ${h('Via')}\r\nFrom: ${h('From')}\r\nTo: ${h('To')};tag=local-test\r\nCall-ID: ${h('Call-ID')}\r\nCSeq: ${h('CSeq')}\r\n${extra}Content-Length: ${content.length}\r\n\r\n`), content]));
  if (method === 'REGISTER') {
    if (!h('Authorization')) reply('401 Unauthorized', 'WWW-Authenticate: Digest realm="local-test", nonce="local-nonce", algorithm=MD5, qop="auth"\r\n');
    else reply('200 OK', `Contact: ${h('Contact')}\r\nExpires: 300\r\n`);
  } else if (method === 'INVITE') {
    let cryptoSeen = false;
    const sdp = Buffer.from(body.toString().replace(/m=audio \d+/, 'm=audio 35000').split('\r\n').filter(line => {
      if (!line.startsWith('a=crypto:')) return true;
      if (cryptoSeen) return false;
      cryptoSeen = true; return true;
    }).join('\r\n'));
    reply('180 Ringing');
    reply('200 OK', `Contact: <sip:remote@${host}:${port};transport=tls>\r\nRecord-Route: <sip:${host}:${port};transport=tls;lr>\r\nContent-Type: application/sdp\r\n`, sdp);
  } else if (method === 'BYE') reply('200 OK');
}));
const provider = cert ? tls.createServer({ cert, key: readFileSync(keyPath) }, receive) : net.createServer(receive);
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const { port } = provider.address();
const sockets = new Set();
provider.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
const tunnel = await createSipTunnel({ host, port, onControl: event => controls.push(event), connector: options => {
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.host, host);
  assert.equal(options.servername, host);
  assert.equal(options.port, port);
  if (cert) return tls.connect({ ...options, host: '127.0.0.1', ca: cert });
  const socket = net.connect(port, '127.0.0.1');
  socket.once('connect', () => socket.emit('secureConnect'));
  return socket;
} });
const worker = spawn('native/runtime/python.exe', ['-u', 'native/engine.py', '--local-test'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
const lines = createInterface({ input: worker.stdout });
let answer = false, ended = false;
const events = [];
worker.stderr.on('data', bytes => process.stderr.write(bytes));
lines.on('line', line => {
  if (!line.startsWith('@CALLDESK@')) return;
  const event = JSON.parse(line.slice(10)); events.push(event);
  if (event.type === 'answered') {
    answer = true;
    worker.stdin.write(JSON.stringify({ type: 'speak', text: 'Hello. This is a local audio recording test.', commandId: 'recording-test' }) + '\n');
    setTimeout(() => worker.stdin.write(JSON.stringify({ type: 'hangup' }) + '\n'), 2800);
  }
  if (event.type === 'ended') ended = true;
});
worker.stdin.write(JSON.stringify({ type: 'start', domain, username: 'local-test', authUsername: 'separate-login@example.test',
  password: 'local-only-placeholder', callerNumber: '+14165550100', number: '+14165550123', proxyPort: tunnel.port, recordAudio: true }) + '\n');
try {
  await Promise.race([new Promise(resolve => worker.once('exit', resolve)), new Promise((_, reject) => setTimeout(() => reject(new Error('Native gateway test timed out.')), 20000).unref())]);
  console.log(JSON.stringify({ seen, events: events.filter(event => event.type !== 'recording_audio'), audioBytes: events.filter(e => e.type === 'recording_audio').reduce((sum, event) => sum + Buffer.from(event.pcm, 'base64').length, 0), answer, ended }));
  assert.ok(answer, 'The real native SIP worker must answer through the tunnel.');
  const registration = requests.find(request => request.method === 'REGISTER' && /^Authorization:/im.test(request.header));
  assert.match(registration.header, /^REGISTER sip:accounts\.example\.test SIP\/2\.0/);
  assert.match(registration.header, /^Authorization: Digest .*username="separate-login@example\.test"/im);
  assert.match(registration.header, /^From:.*sip:local-test@accounts\.example\.test/im);
  const invite = requests.find(request => request.method === 'INVITE');
  assert.match(invite.header, /^INVITE sip:\+14165550123@accounts\.example\.test SIP\/2\.0/);
  assert.match(invite.header, /^P-Preferred-Identity: <sip:\+14165550100@accounts\.example\.test>/im);
  assert.match(invite.body, /^a=crypto:/m);
  assert.ok(seen.includes('ACK'), 'In-dialog ACK must stay on the secure tunnel.');
  assert.ok(seen.includes('BYE'), 'In-dialog hangup must stay on the secure tunnel.');
  assert.ok(ended);
  assert.ok(controls.includes('hangup_confirmed'));
  assert.ok(events.filter(e => e.type === 'recording_audio').some(event => Buffer.from(event.pcm, 'base64').some(value => value !== 0)), 'Recording must include the spoken AI audio.');
  console.log(`Native SIP login, SRTP, answer and hangup passed with ${cert ? 'verified local TLS' : 'a simulated TLS connection'}.`);
} finally { worker.kill(); tunnel.close(); for (const socket of sockets) socket.destroy(); provider.close(); }

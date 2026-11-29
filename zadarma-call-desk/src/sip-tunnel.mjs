import net from 'node:net';
import tls from 'node:tls';

// The native SIP stack sends SRTP media directly. Its TCP signaling hop stays
// on loopback; this gateway provides the verified TLS hop to the SIP server.
const callId = header => header.match(/^(?:Call-ID|i):[ \t]*(.+)$/im)?.[1].trim();
export function sipFrames(onFrame) {
  let buffer = Buffer.alloc(0);
  return chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length > 262144) throw new Error('SIP message too large.');
    while (buffer.length) {
      if (buffer.subarray(0, 2).toString() === '\r\n') { buffer = buffer.subarray(2); continue; }
      const split = buffer.indexOf('\r\n\r\n');
      if (split < 0) return;
      const header = buffer.subarray(0, split).toString('utf8');
      const length = Number(header.match(/^(?:Content-Length|l):\s*(\d+)\s*$/im)?.[1] ?? 0);
      if (!Number.isSafeInteger(length) || length > 131072) throw new Error('Invalid SIP length.');
      const size = split + 4 + length;
      if (buffer.length < size) return;
      onFrame(header, buffer.subarray(split + 4, size));
      buffer = buffer.subarray(size);
    }
  };
}
export function translateSip(header, port, outbound, dialogs = new Map(), publicContact) {
  // Leave the request URI and SDP unchanged: Digest covers the URI, and SDP
  // carries the SRTP keys negotiated by PJSIP and the SIP server.
  const from = outbound ? 'TCP' : 'TLS';
  const to = outbound ? 'TLS' : 'TCP';
  let lines = header.split('\r\n').map(line => /^(?:Via|v):/i.test(line)
    ? line.replace(new RegExp(`SIP/2.0/${from}`, 'gi'), `SIP/2.0/${to}`) : line);
  if (outbound) {
    lines = lines.filter(line => !/^Route:/i.test(line) || !line.includes(`127.0.0.1:${port}`));
    lines = lines.map(line => /^(?:Contact|m):/i.test(line) ? line.replace(/;transport=tcp/gi, ';transport=tls') : line);
    if (publicContact) lines = lines.map(line => /^(?:Contact|m):/i.test(line)
      ? line.replace(/@(127\.0\.0\.1|localhost):\d+/gi, `@${publicContact}`) : line);
    const id = callId(header);
    if (!/^SIP\/2.0/.test(header) && /^(ACK|BYE|INFO|INVITE|UPDATE) /.test(header) && dialogs.has(id)) {
      lines.splice(1, 0, ...dialogs.get(id).map(route => `Route: ${route}`));
    }
  } else if (/^SIP\/2.0 2\d\d/.test(header) && /^CSeq:\s*\d+\s+INVITE\s*$/im.test(header)) {
    const id = callId(header);
    const routes = [...header.matchAll(/^Record-Route:\s*(.+)$/gim)].flatMap(m => m[1].split(/,(?=\s*<)/)).reverse();
    if (id && !dialogs.has(id)) dialogs.set(id, routes);
    lines = lines.filter(line => !/^Record-Route:/i.test(line));
    // Preserve the carrier route set here. PJSIP sees the local hop, so ACK/BYE
    // cannot accidentally bypass the gateway using an unsupported TLS transport.
    lines.splice(1, 0, `Record-Route: <sip:127.0.0.1:${port};transport=tcp;lr>`);
  }
  return lines.join('\r\n');
}
export async function createSipTunnel({ host, port = 5061, onLost = () => {}, onControl = () => {}, connector = tls.connect }) {
  if (!host) throw new Error('A SIP server is required.');
  let peer, remote, closing = false, ready = false;
  const dialogs = new Map();
  let publicContact;
  const server = net.createServer(socket => {
    if (peer || closing) return socket.destroy();
    peer = socket; socket.setNoDelay(true);
    remote = connector({ host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: true, minVersion: 'TLSv1.2' });
    remote.setNoDelay(true); peer.pause();
    const timer = setTimeout(() => remote.destroy(), 10000);
    remote.once('secureConnect', () => { clearTimeout(timer); ready = true; peer.resume(); });
    const lose = () => { clearTimeout(timer); peer?.destroy(); remote?.destroy(); if (!closing) { closing = true; onLost(ready); } };
    peer.on('error', lose); remote.on('error', lose); peer.on('close', lose); remote.on('close', lose);
    const write = (target, header, body, outbound) => {
      if (!outbound) {
        const via = header.match(/^(?:Via|v):\s*(.+)$/im)?.[1] ?? '';
        const received = via.match(/;received=([\d.a-f:]+)/i)?.[1];
        const rport = via.match(/;rport=(\d+)/i)?.[1];
        if (received && rport) publicContact = `${received.includes(':') ? `[${received}]` : received}:${rport}`;
        const id = callId(header);
        if (dialogs.has(id) && /^BYE /.test(header)) onControl('remote_hangup');
        if (dialogs.has(id) && /^SIP\/2.0 2\d\d/.test(header) && /^CSeq:\s*\d+\s+BYE\s*$/im.test(header)) onControl('hangup_confirmed');
      }
      const message = Buffer.concat([Buffer.from(translateSip(header, server.address().port, outbound, dialogs, publicContact) + '\r\n\r\n'), body]);
      if (target.writableLength > 262144) return target.destroy();
      target.write(message);
    };
    const outgoing = sipFrames((h, b) => write(remote, h, b, true));
    const incoming = sipFrames((h, b) => write(peer, h, b, false));
    peer.on('data', bytes => { try { outgoing(bytes); } catch { lose(); } });
    remote.on('data', bytes => { try { incoming(bytes); } catch { lose(); } });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { port: server.address().port, close() { closing = true; peer?.destroy(); remote?.destroy(); server.close(); } };
}

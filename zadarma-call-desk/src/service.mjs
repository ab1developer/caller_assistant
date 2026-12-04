import { createServer } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { LocalCall, localDiagnostics, sourceNativeRoot } from './local-call.mjs';
import { localModels } from './ollama.mjs';
import { DemoCall } from './demo.mjs';
import { defaults, liveConfig, missingSettings, publicSettings, validateSettings } from './config.mjs';
import { planCall } from './planner.mjs';
import { VoiceManager } from './voices.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const terminal = new Set(['ended', 'failed', 'unconfirmed', 'resolved']);
const ui = fileURLToPath(new URL('../ui/', import.meta.url));

async function readBody(req, limit = 65536) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Expected JSON.');
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw new Error('Request is too large.');
    chunks.push(chunk);
  }
  const result = JSON.parse(Buffer.concat(chunks).toString());
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Expected a JSON object.');
  return result;
}

export function createService(store, { fetcher = fetch, Call = LocalCall, onActivity = () => {}, nativeRoot = sourceNativeRoot } = {}) {
  const token = randomBytes(32).toString('hex');
  let call;
  let starting;
  let stopping = false;
  let origin;
  let planning = false;
  const plans = new Map();
  const outcomeWrites = new Set();
  const deletingArchives = new Set();
  const voices = new VoiceManager(nativeRoot, store.directory, fetcher);
  const history = () => store.journal.calls.filter(entry => !entry.deleted);
  const metadata = () => call ? { id: call.id, state: call.state, cursor: call.cursor, demo: call.demo, number: call.number,
    title: call.title, disposition: call.disposition, language: call.language } : null;
  const status = () => ({ settings: publicSettings(store.settings), missing: missingSettings(store.settings),
    configured: missingSettings(store.settings).length === 0, current: metadata(), recovery: store.journal.unresolved,
    history: history().slice(-50).reverse(), voiceModel: 'Local Whisper + Piper', aiProvider: 'local' });

  async function saveOutcome(entry, archive) {
    const item = store.journal.calls.find(c => c.id === entry.id);
    if (item) Object.assign(item, entry);
    if (archive) {
      try { await archive.finish(); if (item) item.hasAudio = archive.audioBytes > 0; }
      catch (error) { if (item) item.archiveError = 'Could not save the complete archive. ' + error.message; }
    }
    if (entry.state === 'unconfirmed') store.journal.unresolved = { id: entry.id, number: item?.number, sipHost: item?.sipHost,
      sipPort: item?.sipPort, reason: 'The provider did not confirm the final call state. Check your SIP account before clearing this notice.' };
    else if (store.journal.unresolved?.id === entry.id) store.journal.unresolved = null;
    await store.saveJournal();
  }

  async function start(body) {
    if (stopping) throw new Error('Call Desk is closing.');
    if (!uuid.test(body.requestId ?? '')) throw new Error('A valid unique request ID is required.');
    const previous = store.journal.calls.find(c => c.id === body.requestId);
    if (previous) {
      if (!previous.deleting && !previous.deleted && call?.id === previous.id) { await starting; return { ...call.snapshot(), demo: call.demo }; }
      return { ...previous, previousRequest: true, message: 'This request was already submitted. It will not be dialed again.' };
    }
    if (call?.active || starting) throw new Error('A call is already running.');
    if (store.journal.unresolved && !body.demo) throw new Error('Check the previous call with your SIP provider and resolve the recovery notice before dialing again.');
    if (body.confirmed !== true && !body.demo) throw new Error('Review and confirm the destination before dialing.');
    let plan;
    if (body.demo === true) plan = { number: 'Simulation', title: 'Appointment · simulated call', brief: 'Ask for a Monday appointment; ask the owner before choosing another day.' };
    else if (body.planId) {
      plan = plans.get(body.planId);
      if (!plan || Date.now() - plan.created > 900000) throw new Error('This plan expired. Ask the assistant to prepare it again.');
    } else {
      plan = { number: body.number, brief: body.brief, title: 'AI requested call' };
    }
    const config = body.demo ? null : liveConfig(store.settings);
    let archive;
    const next = body.demo ? new DemoCall({ id: body.requestId, limitMs: 300000 })
      : new Call(config, plan.number, plan.brief, { id: body.requestId, limitMs: store.settings.maxMinutes * 60000, fetch: fetcher, nativeRoot, voices,
        voicemailMessage: plan.voicemailMessage, onAudio: pcm => archive?.audio(pcm) });
    next.demo = body.demo === true;
    next.number = plan.number;
    next.title = plan.title;
    call = next;
    const entry = { id: call.id, number: call.number, title: call.title, demo: call.demo, state: 'dialing', startedAt: new Date().toISOString(),
      archived: store.settings.archiveEnabled, language: store.settings.speechLanguage, voiceId: store.settings.voiceId,
      ...(config && { sipHost: config.sip.host, sipPort: config.sip.port }) };
    const recovery = { id: entry.id, number: entry.number, sipHost: entry.sipHost, sipPort: entry.sipPort };
    store.journal.calls.push(entry);
    // Keep request IDs durable; history displayed in the UI is limited separately.
    if (!call.demo) store.journal.unresolved = { ...recovery, reason: 'The app stopped before saving the final call state. Check your SIP account before dialing again.' };
    const record = call.record.bind(call);
    call.record = event => {
      record(event);
      if (archive) {
        try { archive.record(next.events.at(-1)); }
        catch { entry.archiveError = 'Could not save part of the transcript.'; }
      }
      if (event.type === 'call_finished') {
        onActivity(false);
        const saving = saveOutcome({ id: next.id, state: event.state, endedAt: new Date().toISOString(), reason: event.reason,
          disposition: next.disposition }, archive).catch(() => {
          // Keep the unresolved marker if the outcome could not be persisted.
          store.journal.unresolved = { ...recovery, reason: 'Call state could not be saved. Check your SIP account before continuing.' };
        }).finally(() => outcomeWrites.delete(saving));
        outcomeWrites.add(saving);
      }
    };
    // Assign the startup promise before yielding, to serialize competing starts.
    starting = (async () => {
      if (store.settings.archiveEnabled) archive = await store.archives.start({ ...entry, brief: plan.brief,
        recordAudio: !next.demo && store.settings.recordAudio, model: store.settings.plannerModel,
        voicemailMessage: plan.voicemailMessage || undefined,
        planningPrompt: plan.planningPrompt || '',
        livePrompt: config?.settings.useSystemPrompt ? config.settings.livePrompt : '' });
      await store.saveJournal();
      if (body.planId) plans.delete(body.planId);
      onActivity(true);
      await next.start();
      return { ...next.snapshot(), demo: next.demo };
    })();
    try { return await starting; }
    catch (error) { next.finish('failed', 'Call could not be started.'); throw error; }
    finally { starting = undefined; }
  }

  function json(res, code, data) {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(data));
  }

  const server = createServer(async (req, res) => {
    // Strict host and origin validation stops DNS rebinding and browser CSRF.
    if (!origin || req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: 'Local application access only.' });
    const url = new URL(req.url, origin);
    try {
      if (!url.pathname.startsWith('/api/')) {
        const assets = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript'], '/features.js': ['features.js', 'text/javascript'], '/styles.css': ['styles.css', 'text/css'] };
        const asset = assets[url.pathname];
        if (req.method !== 'GET' || !asset) return json(res, 404, { error: 'Not found.' });
        res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" });
        return res.end(await readFile(ui + asset[0]));
      }
      const actual = Buffer.from(req.headers.authorization ?? '');
      const expected = Buffer.from(`Bearer ${token}`);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return json(res, 401, { error: 'Unauthorized.' });
      if (req.method === 'GET' && url.pathname === '/api/status') return json(res, 200, status());
      if (req.method === 'GET' && url.pathname === '/api/models') return json(res, 200, { models: await localModels(store.settings, fetcher) });
      if (req.method === 'GET' && url.pathname === '/api/voices') return json(res, 200, { voices: await voices.list() });
      if (req.method === 'GET' && url.pathname.startsWith('/api/voices/tasks/')) {
        const task = voices.tasks.get(url.pathname.split('/').at(-1));
        return json(res, task ? 200 : 404, task ?? { error: 'Voice download not found.' });
      }
      if (req.method === 'GET' && url.pathname === '/api/archive') {
        const query = (url.searchParams.get('query') ?? '').toLowerCase().slice(0, 200);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid archive page.');
        const entries = history().filter(c => `${c.title} ${c.number}`.toLowerCase().includes(query)).reverse();
        return json(res, 200, { total: entries.length, items: entries.slice(offset, offset + 50) });
      }
      const archived = url.pathname.match(/^\/api\/archive\/([0-9a-f-]+)(?:\/(audio))?$/i);
      if (req.method === 'GET' && archived) {
        if (deletingArchives.has(archived[1]) || store.journal.calls.some(entry => entry.id === archived[1] && (entry.deleted || entry.deleting))) {
          return json(res, 404, { error: 'No archive is available for this call.' });
        }
        try {
          await store.archives.flush(archived[1]).catch(() => {});
          if (archived[2]) {
            const audio = await store.archives.audio(archived[1]);
            res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': audio.length, 'Cache-Control': 'no-store' });
            return res.end(audio);
          }
          return json(res, 200, await store.archives.read(archived[1]));
        } catch (error) {
          if (error.code === 'ENOENT') return json(res, 404, { error: 'No archive is available for this call.' });
          throw error;
        }
      }
      const match = url.pathname.match(/^\/api\/calls\/([\da-f-]+)(?:\/(steer|say|dtmf|hangup|language))?$/);
      if (match) {
        if (!call || match[1] !== call.id) return json(res, 404, { error: 'Call not found. Check call history before repeating a request.' });
        const current = call;
        if (req.method === 'GET' && !match[2]) {
          const after = Number(url.searchParams.get('after') ?? '0');
          const waitMs = Number(url.searchParams.get('wait_ms') ?? '0');
          const important = url.searchParams.get('wait_for') === 'important';
          if (!Number.isSafeInteger(after) || after < 0 || after > current.cursor || !Number.isInteger(waitMs) || waitMs < 0 || waitMs > 12000) throw new Error('Invalid event cursor or wait duration.');
          const abort = new AbortController();
          const closed = () => abort.abort();
          res.once('close', closed);
          try {
            const snapshot = await current.waitForEvents(after, { waitMs, important, signal: abort.signal });
            if (!res.destroyed) json(res, 200, { ...snapshot, demo: current.demo });
          } finally { res.off('close', closed); }
          return;
        }
        if (req.method === 'POST' && match[2]) {
          const body = await readBody(req);
          if (match[2] === 'language') {
            if (current.demo || typeof body.language !== 'string' || !/^[a-z]{2,3}$/.test(body.language)) throw new Error('Choose an installed call language.');
            return json(res, 200, await current.changeLanguage(body.language, true));
          }
          const result = match[2] === 'hangup' ? await current.hangup() : current.send(match[2], body.text, body.delegationId);
          if (!current.demo && match[2] !== 'hangup') current.record({ type: 'controller_update', action: match[2], text: body.text });
          return json(res, 200, result);
        }
      }
      if (req.method !== 'POST') return json(res, 404, { error: 'Not found.' });
      const settingsRequest = url.pathname === '/api/settings' || url.pathname === '/api/plan/preview';
      const body = await readBody(req, settingsRequest ? 256000 : undefined);
      if (archived && !archived[2]) {
        const id = archived[1];
        const entry = store.journal.calls.find(item => item.id === id);
        if (!entry) return json(res, 404, { error: 'Call record not found.' });
        if (entry.deleted) return json(res, 200, { deleted: true });
        if (body.confirmed !== true) throw new Error('Confirm deletion of this call record.');
        if (deletingArchives.has(id)) throw new Error('This call record is already being deleted.');
        deletingArchives.add(id);
        try {
          await Promise.allSettled([...outcomeWrites]);
          if ((call?.id === id && call.active) || store.journal.unresolved?.id === id || !terminal.has(entry.state)) {
            throw new Error('End the call and resolve any carrier recovery notice before deleting its record.');
          }
          await store.deleteCallRecord(entry);
          if (call?.id === id) call = undefined;
          return json(res, 200, { deleted: true });
        } finally { deletingArchives.delete(id); }
      }
      if (url.pathname === '/api/voices/install') return json(res, 200, voices.install(body.voiceId));
      if (url.pathname === '/api/voices/preview') {
        const selected = validateSettings({ speechLanguage: body.speechLanguage, voiceId: body.voiceId, voiceSpeaker: body.voiceSpeaker }, store.settings);
        const audio = await voices.preview(selected, body.text);
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': audio.length, 'Cache-Control': 'no-store' });
        return res.end(audio);
      }
      if (url.pathname === '/api/settings') {
        if (call?.active || starting) throw new Error('End the call before changing settings.');
        await store.saveSettings(validateSettings(body, store.settings));
        return json(res, 200, status());
      }
      if (url.pathname === '/api/disconnect') {
        if (call?.active || starting) throw new Error('End the call before disconnecting your accounts.');
        if (body.confirmed !== true) throw new Error('Confirm removal of saved account credentials.');
        await store.saveSettings({ ...defaults });
        return json(res, 200, status());
      }
      if (url.pathname === '/api/check') {
        return json(res, 200, await localDiagnostics(store.settings, nativeRoot, fetcher, voices));
      }
      if (url.pathname === '/api/plan' || url.pathname === '/api/plan/preview') {
        if (planning) throw new Error('The assistant is already preparing a response.');
        planning = true;
        try {
          const settings = store.settings;
          if (url.pathname.endsWith('/preview')) {
            const draft = validateSettings({ planningPrompt: body.planningPrompt, useSystemPrompt: body.useSystemPrompt }, settings);
            return json(res, 200, await planCall([{ role: 'user', content: body.request }], draft, fetcher));
          }
          // A new planning turn supersedes earlier, unplaced calls and their voicemail permission.
          plans.clear();
          const plan = await planCall(body.messages, settings, fetcher);
          const planId = randomUUID();
          if (plan.ready) plans.set(planId, { ...plan, created: Date.now(),
            planningPrompt: settings.useSystemPrompt ? settings.planningPrompt : '' });
          return json(res, 200, { ...plan, planId: plan.ready ? planId : null });
        } finally { planning = false; }
      }
      if (url.pathname === '/api/plan/discard') {
        if (!Array.isArray(body.ids) || body.ids.length > 50 || body.ids.some(id => !uuid.test(id))) throw new Error('Invalid call plans.');
        for (const id of body.ids) plans.delete(id);
        return json(res, 200, { discarded: true });
      }
      if (url.pathname === '/api/calls') return json(res, 200, await start(body));
      if (url.pathname === '/api/recovery') {
        if (call?.active || starting) throw new Error('The current call is still running.');
        if (body.checkedProvider !== true) throw new Error('Check with your SIP provider that the previous call ended.');
        const pending = store.journal.calls.find(c => c.id === store.journal.unresolved?.id);
        if (pending) Object.assign(pending, { state: 'resolved', reason: 'Owner checked provider and cleared the recovery notice.' });
        store.journal.unresolved = null;
        await store.saveJournal();
        return json(res, 200, status());
      }
      return json(res, 404, { error: 'Not found.' });
    } catch (error) {
      if (!res.headersSent && !res.destroyed) json(res, 400, { error: error instanceof SyntaxError ? 'Invalid JSON.' : error.message });
    }
  });
  server.requestTimeout = 210000;
  server.headersTimeout = 10000;
  return {
    server, token, status,
    async listen() {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      origin = `http://127.0.0.1:${server.address().port}`;
      return { origin, token };
    },
    async close() {
      stopping = true;
      await starting?.catch(() => {});
      if (call?.active || call?.state === 'unconfirmed') {
        try {
          await call.hangup();
          if (call.active) {
            await call.waitForEvents(call.cursor, { waitMs: 12000, important: true, signal: new AbortController().signal });
          }
        } catch { /* The durable unresolved marker survives closing. */ }
      }
      await Promise.allSettled([...outcomeWrites]);
      await store.writing;
      await store.archives.flush().catch(() => {});
      await store.writing;
      await new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); });
    },
  };
}

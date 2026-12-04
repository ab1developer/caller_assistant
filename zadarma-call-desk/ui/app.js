const $ = id => document.getElementById(id);
let session, status, current, cursor = 0, generation = 0, pendingDecision, startedAt, busy = false;
let messages = [];
let startingCall = false, removingPrompt = false;
const planningNodes = new Map();
const terminal = new Set(['ended', 'failed', 'unconfirmed', 'resolved']);
const stateLabels = { dialing: 'Dialing', ringing: 'Ringing', answered: 'Connected', ending: 'Ending…', ended: 'Ended', failed: 'Failed', unconfirmed: 'Check with provider', resolved: 'Resolved' };

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function toast(text, error = false) {
  $('toast').textContent = text;
  $('toast').className = `toast${error ? ' error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $('toast').classList.add('hidden'), error ? 9000 : 5000);
}
async function api(path, body, timeout = 190000) {
  const response = await fetch('/api' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${session.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}
function switchView(name) {
  document.querySelectorAll('.nav').forEach(button => button.classList.toggle('active', button.dataset.view === name));
  document.querySelectorAll('.view').forEach(view => view.classList.toggle('hidden', view.id !== `${name}-view`));
  $('page-title').textContent = { assistant: 'Assistant', history: 'Call history', settings: 'Settings' }[name];
  $('new-chat').classList.toggle('hidden', name !== 'assistant');
  if (name === 'history') void refresh().catch(error => toast(error.message, true));
}
document.querySelectorAll('.nav').forEach(button => button.addEventListener('click', () => switchView(button.dataset.view)));
$('open-settings').addEventListener('click', () => switchView('settings'));

function addMessage(role, text, remember = true, voicemail = '') {
  $('welcome')?.remove();
  const wrapper = element('div', `message ${role}`);
  wrapper.append(element('div', 'author', role === 'user' ? 'YOU' : 'CALL DESK'), element('p', '', text));
  if (voicemail) wrapper.append(element('p', 'message-voicemail', `Voicemail request: ${voicemail}`));
  $('messages').append(wrapper);
  if (remember) {
    const message = { role, content: text, ...(voicemail ? { voicemail } : {}) };
    messages.push(message);
    planningNodes.set(message, wrapper);
    if (role === 'user') {
      const remove = element('button', 'secondary delete-prompt', 'Delete prompt');
      remove.type = 'button';
      remove.addEventListener('click', () => void deletePrompt(message));
      wrapper.append(remove);
    }
  }
  $('messages').scrollTop = $('messages').scrollHeight;
}
function setBusy(value) {
  busy = value;
  $('send').disabled = value;
  $('relay-answer').disabled = value;
  $('send').textContent = value ? 'Working…' : 'Send';
  document.querySelectorAll('.delete-prompt').forEach(button => { button.disabled = value; });
}
async function deletePrompt(message) {
  const index = messages.indexOf(message);
  if (index < 0 || busy || startingCall || removingPrompt) return;
  const node = planningNodes.get(message);
  const affectedPlans = [...document.querySelectorAll('.plan[data-plan-id]')].filter(card => node.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (!window.confirm('Delete this prompt and the planning replies and call briefs based on it?')) return;
  removingPrompt = true;
  setBusy(true);
  try {
    const ids = affectedPlans.map(card => card.dataset.planId);
    if (ids.length) await api('/plan/discard', { ids });
    messages = messages.filter((item, i) => {
      if (item !== message && (i < index || item.role === 'user')) return true;
      planningNodes.get(item)?.remove();
      planningNodes.delete(item);
      return false;
    });
    affectedPlans.forEach(card => card.remove());
    $('prompt').focus();
  } catch (error) { toast(error.message, true); }
  finally { removingPrompt = false; setBusy(false); }
}
function showStatus(value, populate = false) {
  status = value;
  $('connection-dot').classList.toggle('ready', value.configured);
  $('connection-label').textContent = value.configured ? 'Configured · TLS + SRTP' : 'Setup needed';
  $('setup-banner').classList.toggle('hidden', value.configured);
  const recovery = value.recovery && (!value.current || terminal.has(value.current.state));
  $('recovery').classList.toggle('hidden', !recovery);
  if (recovery) {
    const endpoint = value.recovery.sipHost ? ` via ${value.recovery.sipHost}:${value.recovery.sipPort}` : '';
    $('recovery-text').textContent = `${value.recovery.number || 'Previous call'}${endpoint}: ${value.recovery.reason}`;
  }
  if (populate) {
    if (![...$('plannerModel').options].some(option => option.value === value.settings.plannerModel)) $('plannerModel').append(new Option(value.settings.plannerModel, value.settings.plannerModel));
    for (const [key, val] of Object.entries(value.settings)) if ($(key) && !key.startsWith('has')) {
      if ($(key).type === 'checkbox') $(key).checked = val; else $(key).value = val;
    }
    if (voices.length) renderVoices(value.settings.voiceId);
    renderRequestTemplates(value.settings.requestTemplates);
    $('sipPassword').value = '';
    $('sipPassword').placeholder = value.settings.hasSipPassword ? 'Saved securely · leave blank to keep' : 'Your SIP password';
    $('sip-status').textContent = value.settings.hasSipPassword ? 'SIP password is saved with Windows encryption.' : 'Use the password for your SIP account.';
  }
  if (!$('history-view').classList.contains('hidden')) void loadArchiveList().catch(error => toast(error.message, true));
  else renderHistory(value.history);
}
async function refresh(populate = false) {
  const value = await api('/status');
  showStatus(value, populate);
  if (value.current && (!current || value.current.id !== current.id)) {
    current = value.current;
    resetTranscript();
    setCall(current);
    void watch(current.id, ++generation);
  }
  return value;
}
function renderHistory(history) {
  $('history-list').replaceChildren();
  if (!history.length) return $('history-list').append(element('div', 'empty-history', 'Your calls will appear here. Try a simulated call to explore the app.'));
  for (const call of history) {
    const row = element('article', 'history-item');
    const info = element('div');
    info.append(element('h3', '', call.title || 'Phone call'), element('p', '', call.number), element('time', '', new Date(call.startedAt).toLocaleString()));
    const outcome = element('div');
    outcome.append(element('span', 'pill', `${call.demo ? 'Simulated · ' : ''}${stateLabels[call.state] || call.state}`));
    if (call.disposition) outcome.append(element('p', 'reason', call.disposition));
    if (call.reason) outcome.append(element('p', 'reason', call.reason));
    if (call.archiveError) outcome.append(element('p', 'reason', call.archiveError));
    const open = element('button', 'secondary', call.archived ? 'Open archive' : 'No transcript');
    open.disabled = !call.archived || Boolean(call.deleting); open.type = 'button';
    open.addEventListener('click', () => { void openArchive(call.id).catch(error => toast(error.message, true)); });
    outcome.append(open);
    const remove = element('button', 'secondary delete-call', call.deleting ? 'Retry deletion' : 'Delete call record');
    remove.type = 'button';
    remove.disabled = !terminal.has(call.state) || status?.recovery?.id === call.id;
    remove.addEventListener('click', () => void deleteArchive(call, remove));
    outcome.append(remove);
    row.append(info, outcome); $('history-list').append(row);
  }
}
function planDetails(plan, label) {
  const card = element('article', 'plan');
  card.append(element('span', 'eyebrow', label), element('h3', '', plan.title), element('div', 'number', plan.number), element('p', '', plan.brief));
  card.append(element('strong', '', 'Voicemail'), element('p', '', plan.voicemailMessage || 'No message approved for this call.'));
  return card;
}
function focusVoicemailRequest() {
  $('voicemail-request').open = true;
  $('voicemail-text').focus();
}
function showPlan(plan) {
  $('messages').querySelectorAll('.plan button').forEach(button => button.disabled = true);
  const card = planDetails(plan, 'REVIEW YOUR CALL');
  card.dataset.planId = plan.planId;
  const footer = element('footer');
  footer.append(element('small', '', 'Your SIP provider’s call charges apply.'));
  if (!plan.voicemailMessage) {
    const addVoicemail = element('button', 'secondary', 'Add voicemail to request');
    addVoicemail.type = 'button';
    addVoicemail.addEventListener('click', focusVoicemailRequest);
    card.append(addVoicemail);
  }
  const dial = element('button', 'primary', plan.voicemailMessage ? 'Call with voicemail ready' : 'Call without voicemail');
  dial.type = 'button';
  const requestId = crypto.randomUUID();
  dial.addEventListener('click', async () => {
    if (busy || removingPrompt || startingCall) return;
    if ($('voicemail-text').value.trim()) {
      toast('Send your voicemail with the request before placing this call.', true);
      focusVoicemailRequest();
      return;
    }
    startingCall = true;
    card.querySelectorAll('button').forEach(button => { button.disabled = true; });
    dial.textContent = 'Starting…';
    try {
      const result = await api('/calls', { planId: plan.planId, requestId, confirmed: true });
      if (result.previousRequest) { toast(result.message, true); return; }
      resetTranscript(); current = { ...result, title: plan.title, number: plan.number };
      setCall(current); processEvents(result.events ?? []);
      void watch(current.id, ++generation);
      dial.textContent = 'Call submitted';
    } catch (error) {
      // Preserve requestId: a timeout can mean the upstream call already started.
      dial.textContent = 'Check / recover this request'; dial.disabled = false;
      toast(`${error.message} Check the call panel and your SIP account before starting another call.`, true);
    } finally {
      startingCall = false;
      await refresh().catch(() => {});
    }
  });
  footer.append(dial); card.append(footer); $('messages').append(card); $('messages').scrollTop = $('messages').scrollHeight;
}
async function submitMessage(speakExactly = false) {
  if (busy || startingCall) return;
  const live = current && !terminal.has(current.state);
  const text = $('prompt').value.trim();
  const voicemail = live ? '' : $('voicemail-text').value.trim();
  if (!text && !voicemail) return;
  if (!text && !messages.some(message => message.role === 'user')) {
    toast('Enter the phone number and call task in the message box.', true);
    $('prompt').focus();
    return;
  }
  const decision = pendingDecision;
  if (speakExactly && (!live || !decision)) return;
  $('prompt').value = '';
  if (voicemail) {
    $('voicemail-text').value = '';
    $('voicemail-request').open = false;
  }
  addMessage('user', text || 'If you reach voicemail, leave the message below.', !live, voicemail); setBusy(true);
  try {
    if (live) {
      const action = speakExactly ? 'say' : 'steer';
      await api(`/calls/${current.id}/${action}`, { text, delegationId: speakExactly ? decision : undefined });
      if (pendingDecision === decision) {
        pendingDecision = undefined;
        $('decision').classList.add('hidden');
      }
      addMessage('assistant', speakExactly ? 'Exact words queued for the call.' : 'Private instruction sent to the assistant.', false);
    } else {
      $('messages').querySelectorAll('.plan button').forEach(button => { button.disabled = true; });
      const result = await api('/plan', { messages });
      addMessage('assistant', result.reply);
      if (result.ready) showPlan(result);
    }
  } catch (error) { addMessage('assistant', error.message, false); toast(error.message, true); }
  finally { setBusy(false); }
}
$('chat-form').addEventListener('submit', event => {
  event.preventDefault();
  void submitMessage();
});
$('relay-answer').addEventListener('click', () => {
  if (!$('prompt').value.trim()) { $('prompt').focus(); return; }
  void submitMessage(true);
});
$('prompt').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('chat-form').requestSubmit(); }
});
$('new-chat').addEventListener('click', () => {
  if (busy || startingCall) return;
  $('voicemail-text').value = '';
  $('voicemail-request').open = false;
  messages = []; planningNodes.clear(); $('messages').replaceChildren();
  addMessage('assistant', current && !terminal.has(current.state) ? 'The call is still running. Send a message to update it, or use End call.' : 'Tell me the international phone number, what you want me to ask, and any decisions I should check with you first.', false);
  $('prompt').focus();
});

function resetTranscript() { cursor = 0; pendingDecision = undefined; startedAt = null; $('transcript').replaceChildren(); $('decision').classList.add('hidden'); }
function setCall(call) {
  current = { ...current, ...call };
  const active = !terminal.has(current.state);
  $('call-title').textContent = current.title || 'Phone call';
  $('call-number').textContent = current.number || '';
  $('call-state').textContent = `${current.demo ? 'Demo · ' : ''}${stateLabels[current.state] || current.state}`;
  $('call-state').className = `pill${current.state === 'answered' ? ' live' : current.state === 'unconfirmed' ? ' warning' : ''}`;
  $('call-actions').classList.toggle('hidden', !active);
  $('template-picker').classList.toggle('hidden', active);
  $('voicemail-request').classList.toggle('hidden', active);
  $('hangup').disabled = current.state === 'ending';
  $('toggle-keypad').disabled = current.state !== 'answered';
  $('live-language-label').classList.toggle('hidden', current.state !== 'answered' || Boolean(current.demo));
  if (current.language) $('live-language').value = current.language;
  $('transcript-badge').textContent = current.demo ? 'SIMULATED AUDIO' : 'LIVE SESSION';
  $('composer-hint').textContent = active ? 'Your message updates the active call.' : 'You review the destination before a real call.';
  $('prompt').placeholder = active ? 'Give the assistant a private instruction…' : 'Call +1… and ask about…';
  if (!active) { $('decision').classList.add('hidden'); pendingDecision = undefined; $('keypad').classList.add('hidden'); }
}
function processEvents(events) {
  for (const event of events) {
    cursor = Math.max(cursor, event.cursor);
    if (event.type === 'transcript') {
      let last = $('transcript').lastElementChild;
      if (!last || !last.classList.contains(event.speaker) || event.receivedAtMs - Number(last.dataset.eventTime || 0) > 1800) {
        last = element('div', `turn ${event.speaker}`);
        last.append(element('strong', '', event.speaker === 'recipient' ? 'Recipient' : 'AI assistant'), element('p'));
        $('transcript').append(last);
      }
      last.querySelector('p').textContent += event.text || '';
      last.dataset.eventTime = event.receivedAtMs;
    } else if (event.type === 'decision_requested') {
      pendingDecision = event.delegationId;
      $('decision').classList.remove('hidden');
      addMessage('assistant', event.question || 'The person on the line needs a decision. Read the recent transcript, then send an instruction.', false);
    } else if (event.type === 'decision_cleared') {
      pendingDecision = undefined;
      $('decision').classList.add('hidden');
    } else if (event.type === 'possible_missed_handoff') {
      $('transcript').append(element('div', 'transcript-event', 'The conversation may need your input. Check the recent transcript.'));
    } else if (['call_note', 'call_outcome', 'call_language'].includes(event.type)) {
      $('transcript').append(element('div', 'transcript-event', event.text));
      if (event.type === 'call_language' && event.manual) {
        pendingDecision = undefined;
        $('decision').classList.add('hidden');
      }
    } else if (event.type === 'call_finished') {
      $('transcript').append(element('div', 'transcript-event', event.reason || 'Call finished.'));
    } else if (event.type === 'transport.answered') startedAt = Date.now();
    else if (event.type === 'error') $('transcript').append(element('div', 'transcript-event', `Voice service error: ${event.code || 'unknown'}`));
    else if (event.type?.endsWith('.appended') || event.type === 'transport.dtmf.sent') $('transcript').append(element('div', 'transcript-event', event.type === 'transport.dtmf.sent' ? 'Keypad tone confirmed.' : 'Voice service acknowledged your update.'));
  }
  $('transcript').scrollTop = $('transcript').scrollHeight;
}
async function watch(id, version) {
  let failures = 0;
  while (version === generation) {
    try {
      const result = await api(`/calls/${id}?after=${cursor}&wait_ms=12000`, undefined, 17000);
      if (version !== generation) return;
      failures = 0;
      if (result.truncated) $('transcript').append(element('div', 'transcript-event', 'Some earlier transcript events are no longer available.'));
      processEvents(result.events); cursor = result.cursor;
      setCall(result);
      if (terminal.has(result.state)) { await refresh(); return; }
    } catch (error) {
      if (version !== generation) return;
      failures++;
      if (failures === 1) toast('Call updates disconnected. Reconnecting; no new call will be placed.', true);
      if (failures >= 5) { toast('Call state could not be confirmed. Check your SIP account before retrying.', true); return; }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}
$('demo').addEventListener('click', async () => {
  try {
    const value = await api('/calls', { demo: true, requestId: crypto.randomUUID() });
    resetTranscript(); current = { ...value, number: 'No phone number dialed', title: 'Appointment · simulated call' };
    setCall(current);
    addMessage('assistant', 'This is a simulated appointment call. Watch the transcript, then answer when the assistant asks you about a different day. No SIP account is used.', false);
    void watch(current.id, ++generation);
  } catch (error) { toast(error.message, true); }
});
$('hangup').addEventListener('click', async () => {
  $('hangup').disabled = true;
  try { await api(`/calls/${current.id}/hangup`, {}); }
  catch (error) { toast(error.message, true); $('hangup').disabled = false; }
});
$('toggle-keypad').addEventListener('click', () => $('keypad').classList.toggle('hidden'));
for (const digit of '123456789*0#') {
  const button = element('button', '', digit); button.type = 'button';
  button.setAttribute('aria-label', `Send keypad ${digit}`);
  button.addEventListener('click', async () => { try { await api(`/calls/${current.id}/dtmf`, { text: digit }); } catch (error) { toast(error.message, true); } });
  $('keypad').append(button);
}
setInterval(() => {
  if (startedAt && current && !terminal.has(current.state)) {
    const seconds = Math.floor((Date.now() - startedAt) / 1000);
    $('call-duration').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }
}, 1000);

$('settings-form').addEventListener('submit', async event => {
  event.preventDefault(); $('save-settings').disabled = true;
  const value = Object.fromEntries(new FormData(event.target)); value.maxMinutes = Number(value.maxMinutes);
  value.sipPort = Number(value.sipPort || 5061);
  value.voiceSpeaker = Number(value.voiceSpeaker);
  value.requestTemplates = readRequestTemplates();
  for (const name of ['archiveEnabled','recordAudio','useSystemPrompt','detectCallLanguage']) value[name] = $(name).checked;
  try { showStatus(await api('/settings', value), true); toast('Settings saved with Windows encryption.'); }
  catch (error) { toast(error.message, true); }
  finally { $('save-settings').disabled = false; }
});
$('check').addEventListener('click', async () => {
  $('check').disabled = true; $('check-result').textContent = 'Checking Ollama and local speech components…';
  try { $('check-result').textContent = (await api('/check', {})).message; }
  catch (error) { $('check-result').textContent = error.message; }
  finally { $('check').disabled = false; }
});
$('disconnect').addEventListener('click', async () => {
  if (!window.confirm('Remove the saved SIP credentials and reset calling preferences? Call history will stay on this PC.')) return;
  try { showStatus(await api('/disconnect', { confirmed: true }), true); toast('Account disconnected and saved credentials removed.'); }
  catch (error) { toast(error.message, true); }
});
$('resolve').addEventListener('click', async () => {
  try { showStatus(await api('/recovery', { checkedProvider: true })); toast('Recovery notice cleared.'); }
  catch (error) { toast(error.message, true); }
});
$('copy-mcp').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('mcp-config').textContent); toast('MCP configuration copied.'); }
  catch { toast('Select and copy the configuration text.', true); }
});

async function init() {
  if (!window.callDesk) throw new Error('Open this interface through the Call Desk Windows app.');
  session = await window.callDesk.session();
  $('version').textContent = session.version;
  // Development Electron needs the project path, so show setup instructions until packaged.
  $('mcp-config').textContent = session.development ? 'Build or open the packaged Windows app to copy its MCP configuration.' : JSON.stringify({ mcpServers: { 'call-desk': {
    command: session.mcpExecutable, args: [session.mcpHost, session.connectionFile], env: { ELECTRON_RUN_AS_NODE: '1' },
  } } }, null, 2);
  await refresh(true);
  await refreshVoices();
  await refreshModels().catch(error => { $('check-result').textContent = error.message; });
  setInterval(() => { void refresh().catch(() => {}); }, 5000);
}
async function refreshModels() {
  const selected = status.settings.plannerModel;
  const { models } = await api('/models');
  $('plannerModel').replaceChildren(...models.map(model => new Option(model.name, model.name)));
  if (models.some(model => model.name === selected)) $('plannerModel').value = selected;
  else if (models.length) $('check-result').textContent = 'Select an installed model and save settings.';
}
$('refresh-models').addEventListener('click', () => { void refreshModels().catch(error => toast(error.message, true)); });

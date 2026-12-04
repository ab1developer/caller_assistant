let voices = [], selectedArchive, archiveOffset = 0, archiveItems = [], archiveAudioUrl, previewAudioUrl;
let archiveListVersion = 0, archiveDetailVersion = 0;

function addTemplateEditor({ name = '', text = '' } = {}) {
  const row = element('div', 'template-editor-row');
  const nameLabel = element('label', '', 'Template name');
  const input = element('input', 'template-name');
  input.maxLength = 60;
  input.value = name;
  nameLabel.append(input);
  const request = element('label', '', 'Request');
  const textarea = element('textarea', 'template-text');
  textarea.rows = 2;
  textarea.maxLength = 2000;
  textarea.value = text;
  request.append(textarea);
  const remove = element('button', 'secondary template-remove', 'Remove template');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    row.remove();
    $('add-template').disabled = false;
    $('add-template').focus();
  });
  row.append(nameLabel, request, remove);
  $('template-editor').append(row);
  $('add-template').disabled = $('template-editor').childElementCount >= 8;
  return input;
}

function renderRequestTemplates(templates) {
  $('request-template').replaceChildren(new Option('Use a saved template', ''),
    ...templates.map((template, index) => new Option(template.name, String(index))));
  $('request-template').disabled = templates.length === 0;
  $('template-editor').replaceChildren();
  $('add-template').disabled = false;
  templates.forEach(template => addTemplateEditor(template));
}

function readRequestTemplates() {
  return [...$('template-editor').children].map(row => ({
    name: row.querySelector('.template-name').value,
    text: row.querySelector('.template-text').value,
  }));
}

$('add-template').addEventListener('click', () => addTemplateEditor().focus());
$('manage-templates').addEventListener('click', () => {
  switchView('settings');
  $('template-settings').scrollIntoView({ block: 'start' });
  ($('template-editor').querySelector('input') || $('add-template')).focus();
});
$('request-template').addEventListener('change', event => {
  const picker = event.target;
  if (picker.value === '') return;
  const template = status.settings.requestTemplates[Number(picker.value)];
  picker.value = '';
  if (!template || (current && !terminal.has(current.state))) return;
  if ($('prompt').value.trim() && !window.confirm('Replace the draft in the message box with this template?')) return;
  $('prompt').value = template.text;
  $('prompt').focus();
  const placeholder = /\[[^\[\]]+\]/.exec(template.text);
  if (placeholder) $('prompt').setSelectionRange(placeholder.index, placeholder.index + placeholder[0].length);
});

document.querySelectorAll('[data-reset-prompt]').forEach(button => button.addEventListener('click', () => {
  const field = $(button.dataset.resetPrompt);
  field.value = '';
  field.focus();
}));
$('preview-plan').addEventListener('click', async () => {
  const request = $('plan-preview-request').value.trim();
  const output = $('plan-preview-result');
  if (!request) {
    output.textContent = 'Enter a sample request to preview.';
    $('plan-preview-request').focus();
    return;
  }
  $('preview-plan').disabled = true;
  output.textContent = 'Preparing a local preview…';
  try {
    const plan = await api('/plan/preview', { request, planningPrompt: $('planningPrompt').value, useSystemPrompt: $('useSystemPrompt').checked });
    output.textContent = plan.reply;
    if (plan.ready) output.append(planDetails(plan, 'PLAN PREVIEW'));
  } catch (error) { output.textContent = error.message; }
  finally { $('preview-plan').disabled = false; }
});

async function audioRequest(path, body) {
  const response = await fetch('/api' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${session.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  if (!response.ok) { const result = await response.json(); throw new Error(result.error || 'Audio is unavailable.'); }
  return response.blob();
}
async function refreshVoices() {
  voices = (await api('/voices')).voices;
  const languages = [...new Map(voices.map(voice => [voice.language, voice])).values()]
    .sort((a, b) => a.languageName.localeCompare(b.languageName, 'en'));
  $('speechLanguage').replaceChildren(...languages.map(voice => new Option(voice.languageName, voice.language)));
  $('speechLanguage').value = status.settings.speechLanguage;
  const installedLanguages = new Set(voices.filter(voice => voice.installed).map(voice => voice.language));
  $('live-language').replaceChildren(new Option('Choose an installed language', ''), ...languages
    .filter(voice => installedLanguages.has(voice.language)).map(voice => new Option(voice.languageName, voice.language)));
  $('live-language').value = current?.language ?? '';
  renderVoices(status.settings.voiceId);
}
$('live-language').addEventListener('change', async () => {
  if (!$('live-language').value || !current) return;
  $('live-language').disabled = true;
  try { await api(`/calls/${current.id}/language`, { language: $('live-language').value }); }
  catch (error) { $('live-language').value = current?.language ?? ''; toast(error.message, true); }
  finally { $('live-language').disabled = false; }
});
function renderVoices(preferred) {
  const available = voices.filter(voice => voice.language === $('speechLanguage').value);
  $('voiceId').replaceChildren(...available.map(voice => new Option(`${voice.name} · ${voice.locale} · ${voice.quality}${voice.installed ? ' ✓' : ''}`, voice.id)));
  if (available.some(voice => voice.id === preferred)) $('voiceId').value = preferred;
  else { const installed = available.find(voice => voice.installed); if (installed) $('voiceId').value = installed.id; }
  voiceChanged();
}
function voiceChanged() {
  const voice = voices.find(voice => voice.id === $('voiceId').value);
  if (!voice) return;
  const availability = voice.installed ? 'Installed' : `Download size: ${(voice.size / 1048576).toFixed(0)} MB`;
  $('voice-info').textContent = `${availability} · Training data license: ${voice.datasetLicense}. See the model card for details.`;
  $('install-voice').disabled = voice.installed;
  $('install-voice').textContent = voice.installed ? 'Voice installed' : 'Download voice';
  $('preview-voice').disabled = !voice.installed;
  $('speaker-label').classList.toggle('hidden', voice.speakers <= 1);
  const names = Object.entries(voice.speakerNames ?? {});
  const speaker = $('voiceSpeaker').dataset.voice === voice.id ? Number($('voiceSpeaker').value) : voice.id === status.settings.voiceId ? status.settings.voiceSpeaker : 0;
  $('voiceSpeaker').replaceChildren(...Array.from({ length: voice.speakers }, (_, id) => new Option(names.find(([, value]) => value === id)?.[0] ?? `Speaker ${id + 1}`, id)));
  $('voiceSpeaker').value = speaker < voice.speakers ? speaker : 0;
  $('voiceSpeaker').dataset.voice = voice.id;
}
$('speechLanguage').addEventListener('change', () => {
  renderVoices($('speechLanguage').value === 'ru' ? 'ru_RU-denis-medium' : undefined);
});
$('voiceId').addEventListener('change', voiceChanged);
$('install-voice').addEventListener('click', async () => {
  $('install-voice').disabled = true;
  try {
    let task = await api('/voices/install', { voiceId: $('voiceId').value });
    while (task.state === 'downloading') {
      $('voice-download').textContent = `Downloading: ${(task.received / 1048576).toFixed(1)} / ${(task.total / 1048576).toFixed(1)} MB`;
      await new Promise(resolve => setTimeout(resolve, 600));
      task = await api('/voices/tasks/' + task.id);
    }
    if (task.state !== 'complete') throw new Error(task.error || 'Voice download did not finish.');
    const selected = $('voiceId').value;
    const language = $('speechLanguage').value;
    await refreshVoices();
    $('speechLanguage').value = language; renderVoices(selected);
    $('voice-download').textContent = 'Voice downloaded. Preview it and save your settings.';
  } catch (error) { toast(error.message, true); $('voice-download').textContent = error.message; }
  finally { voiceChanged(); }
});
$('preview-voice').addEventListener('click', async () => {
  $('preview-voice').disabled = true;
  try {
    const blob = await audioRequest('/voices/preview', { speechLanguage: $('speechLanguage').value, voiceId: $('voiceId').value,
      voiceSpeaker: Number($('voiceSpeaker').value), text: $('voice-preview-text').value.trim() || undefined });
    if (previewAudioUrl) URL.revokeObjectURL(previewAudioUrl);
    previewAudioUrl = URL.createObjectURL(blob);
    $('voice-preview-audio').src = previewAudioUrl; $('voice-preview-audio').classList.remove('hidden');
    await $('voice-preview-audio').play().catch(() => {});
  } catch (error) { toast(error.message, true); }
  finally { voiceChanged(); }
});
async function loadArchiveList() {
  const version = ++archiveListVersion;
  const result = await api(`/archive?query=${encodeURIComponent($('archive-search').value)}&offset=${archiveOffset}`);
  if (version !== archiveListVersion) return;
  if (!archiveOffset) archiveItems = result.items;
  else archiveItems = [...new Map([...archiveItems, ...result.items].map(item => [item.id, item])).values()];
  renderHistory(archiveItems);
  $('archive-more').classList.toggle('hidden', archiveOffset + result.items.length >= result.total);
}
$('archive-search-form').addEventListener('submit', event => { event.preventDefault(); archiveOffset = 0; archiveItems = []; void loadArchiveList().catch(error => toast(error.message, true)); });
$('archive-more').addEventListener('click', () => { archiveOffset += 50; void loadArchiveList().catch(error => toast(error.message, true)); });
function clearArchiveAudio() {
  $('archive-audio').pause(); $('archive-audio').removeAttribute('src'); $('archive-audio').classList.add('hidden');
  if (archiveAudioUrl) URL.revokeObjectURL(archiveAudioUrl); archiveAudioUrl = undefined;
}
async function openArchive(id) {
  const version = ++archiveDetailVersion;
  const archive = await api('/archive/' + id);
  if (version !== archiveDetailVersion) return;
  selectedArchive = id; clearArchiveAudio();
  $('archive-detail').classList.remove('hidden');
  $('archive-title').textContent = archive.title;
  $('archive-meta').textContent = `${archive.number} · ${new Date(archive.startedAt).toLocaleString()} · ${archive.language} · ${archive.voiceId} · ${stateLabels[archive.state] || archive.state}`;
  $('archive-brief').textContent = archive.brief;
  $('archive-audio-note').textContent = archive.hasAudio ? '' : archive.demo ? 'Simulated calls have no audio recording.' : 'No audio recording is available.';
  $('load-archive-audio').classList.toggle('hidden', !archive.hasAudio);
  $('archive-transcript').replaceChildren();
  let turns = 0;
  for (const event of archive.events) {
    if (event.type === 'transcript') {
      const turn = element('div', `turn ${event.speaker}`);
      const label = event.speaker === 'recipient' ? 'Recipient' : 'AI assistant';
      turn.append(element('strong', '', `${label} · ${new Date(event.receivedAtMs).toLocaleTimeString()}`), element('p', '', event.text));
      $('archive-transcript').append(turn); turns++;
    } else if (event.type === 'controller_update') $('archive-transcript').append(element('p', 'transcript-event', `Your instruction: ${event.text}`));
    else if (event.type === 'decision_requested' && event.question) $('archive-transcript').append(element('p', 'transcript-event', `Decision needed: ${event.question}`));
    else if (['call_note', 'call_outcome', 'call_language'].includes(event.type)) $('archive-transcript').append(element('p', 'transcript-event', event.text));
  }
  if (!turns) $('archive-transcript').append(element('p', 'field-note', 'No speech was transcribed for this call.'));
  for (const [label, text] of [
    ['Approved voicemail', archive.voicemailMessage],
    ['Call planning preferences', archive.planningPrompt], ['Live call preferences', archive.livePrompt],
    ['System prompt for this call', archive.systemPrompt],
  ]) {
    if (text) {
      const details = element('details');
      details.append(element('summary', '', label), element('pre', '', text));
      $('archive-transcript').append(details);
    }
  }
  $('archive-detail').scrollIntoView({ block: 'nearest' });
}
$('load-archive-audio').addEventListener('click', async () => {
  const id = selectedArchive; $('load-archive-audio').disabled = true;
  try {
    const blob = await audioRequest(`/archive/${id}/audio`);
    if (id !== selectedArchive) return;
    clearArchiveAudio(); archiveAudioUrl = URL.createObjectURL(blob);
    $('archive-audio').src = archiveAudioUrl; $('archive-audio').classList.remove('hidden');
    await $('archive-audio').play().catch(() => {});
  } catch (error) { toast(error.message, true); }
  finally { $('load-archive-audio').disabled = false; }
});
function closeArchive() {
  archiveDetailVersion++;
  selectedArchive = undefined;
  clearArchiveAudio();
  $('archive-detail').classList.add('hidden');
  for (const id of ['archive-title', 'archive-meta', 'archive-brief', 'archive-transcript', 'archive-audio-note']) $(id).replaceChildren();
}
$('close-archive').addEventListener('click', closeArchive);
async function deleteArchive(call, button) {
  if (!window.confirm(`Permanently delete the call record for ${call.title || call.number}, including its saved transcript and recording?`)) return;
  button.disabled = true;
  try {
    await api('/archive/' + call.id, { confirmed: true });
    archiveDetailVersion++;
    if (selectedArchive === call.id) closeArchive();
    if (current?.id === call.id) {
      current = undefined;
      generation++;
      resetTranscript();
      $('call-state').textContent = 'No active call';
      $('call-title').textContent = 'Ready when you are';
      $('call-number').textContent = 'Your call will appear here.';
      $('call-duration').textContent = '';
      $('call-actions').classList.add('hidden');
      $('template-picker').classList.remove('hidden');
      $('voicemail-request').classList.remove('hidden');
    }
    archiveOffset = 0;
    archiveItems = [];
    await loadArchiveList();
    toast('Call record deleted.');
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
}
init().catch(error => toast(error.message, true));

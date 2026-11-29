export async function localModels(settings, fetcher = fetch) {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(settings.ollamaOrigin)) throw new Error('Ollama must run on this PC.');
  let response;
  try { response = await fetcher(settings.ollamaOrigin + '/api/tags', { signal: AbortSignal.timeout(5000), redirect: 'error' }); }
  catch { throw new Error('Ollama is not responding. Open Ollama on this PC and try again.'); }
  if (!response.ok) throw new Error('Ollama could not list its installed models.');
  const data = await response.json();
  return (data.models ?? []).filter(m => !m.remote_host && !m.remote_model && !/cloud/i.test(m.name) && m.capabilities?.includes('completion'))
    .map(m => ({ name: m.name, thinking: m.capabilities?.includes('thinking') }));
}

export async function localChat(settings, messages, schema, { fetcher = fetch, signal, maxTokens = 500 } = {}) {
  const models = await localModels(settings, fetcher);
  const selected = models.find(m => m.name === settings.plannerModel);
  if (!selected) throw new Error(`The local model ${settings.plannerModel} is not installed. Choose a model in Settings.`);
  const response = await fetcher(settings.ollamaOrigin + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
    signal: signal ?? AbortSignal.timeout(180000),
    body: JSON.stringify({ model: settings.plannerModel, messages, format: schema, stream: false,
      ...(selected.thinking ? { think: false } : {}), keep_alive: '30m',
      options: { temperature: 0.15, num_ctx: settings.useSystemPrompt && settings.systemPrompt ? 16384 : 8192, num_predict: maxTokens } }),
  });
  if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status}. Check that the selected model runs in Ollama.`);
  const data = await response.json();
  if (!data.done || data.done_reason === 'length') throw new Error('The local model did not finish its response. Try a shorter request.');
  try { return JSON.parse(data.message.content); }
  catch { throw new Error('The local model returned an invalid response. Try again or choose another local model.'); }
}

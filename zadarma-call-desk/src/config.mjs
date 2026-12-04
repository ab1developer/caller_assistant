import { validateVoice } from './voices.mjs';

const hostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const stunAddress = /^([^:]+)(?::([0-9]{1,5}))?$/;

const defaultTemplates = Object.freeze([
  Object.freeze({ name: 'Ask a quick question', text: 'Call [international phone number] and ask about their opening hours this weekend.' }),
  Object.freeze({ name: 'Arrange an appointment', text: 'Call [international phone number] and ask for an appointment on [day]. Check with me before agreeing to a different day.' }),
]);

export const defaults = Object.freeze({
  openaiKey: '', sipHost: '', sipPort: 5061, sipDomain: '', sipUsername: '', sipAuthUsername: '',
  sipPassword: '', sipStunServer: '', callerNumber: '',
  allowedPrefixes: '', ownerName: '', plannerModel: 'llama3.1:latest', maxMinutes: 5,
  ollamaOrigin: 'http://127.0.0.1:11434', speechLanguage: 'en',
  voiceId: 'en_US-joe-medium', voiceSpeaker: 0, detectCallLanguage: false,
  planningPrompt: '', livePrompt: '', useSystemPrompt: true, requestTemplates: defaultTemplates,
  archiveEnabled: true, recordAudio: true,
});

export function splitLegacyPrompt(input) {
  if (!Object.hasOwn(input, 'systemPrompt')) return input;
  const { systemPrompt, ...settings } = input;
  return { ...settings, planningPrompt: settings.planningPrompt ?? systemPrompt, livePrompt: settings.livePrompt ?? systemPrompt };
}

function validateTemplates(templates) {
  if (!Array.isArray(templates) || templates.length > 8) throw new Error('Save up to eight request templates.');
  return templates.map(template => {
    if (typeof template?.name !== 'string' || !template.name.trim() || template.name.length > 60 ||
      typeof template.text !== 'string' || !template.text.trim() || template.text.length > 2000) {
      throw new Error('Each template needs a name up to 60 characters and a request up to 2,000 characters.');
    }
    return { name: template.name.trim(), text: template.text.trim() };
  });
}

export function validateSettings(input, previous = defaults) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid settings.');
  input = splitLegacyPrompt(input);
  const value = { ...defaults, ...splitLegacyPrompt(previous) };
  for (const name of Object.keys(defaults)) {
    if (!(name in input)) continue;
    if (['archiveEnabled', 'recordAudio', 'useSystemPrompt', 'detectCallLanguage'].includes(name)) {
      if (typeof input[name] !== 'boolean') throw new Error(`Invalid ${name}.`);
      value[name] = input[name];
    } else if (name === 'requestTemplates') {
      value[name] = validateTemplates(input[name]);
    } else if (name === 'voiceSpeaker') {
      if (!Number.isInteger(input[name])) throw new Error('Invalid speaker selection.');
      value[name] = input[name];
    } else if (name === 'maxMinutes') {
      if (!Number.isInteger(input[name]) || input[name] < 1 || input[name] > 30) throw new Error('Call limit must be 1 to 30 minutes.');
      value[name] = input[name];
    } else if (name === 'sipPort') {
      if (!Number.isInteger(input[name]) || input[name] < 1 || input[name] > 65535) throw new Error('SIP TLS port must be between 1 and 65535.');
      value[name] = input[name];
    } else {
      const limit = name === 'planningPrompt' || name === 'livePrompt' ? 8000 : 500;
      if (typeof input[name] !== 'string' || input[name].length > limit) throw new Error(`Invalid ${name}.`);
      // Empty password fields preserve an existing secret; explicit removal is separate.
      if (['openaiKey', 'sipPassword'].includes(name) && !input[name].trim()) continue;
      value[name] = input[name].trim();
    }
  }
  for (const key of ['sipHost', 'sipDomain']) {
    if (value[key] && !hostname.test(value[key])) throw new Error('Use a hostname without a scheme or port for the SIP server and domain.');
    value[key] = value[key].toLowerCase();
  }
  if (value.sipStunServer) {
    const match = value.sipStunServer.match(stunAddress);
    if (!match || !hostname.test(match[1]) || (match[2] && (Number(match[2]) < 1 || Number(match[2]) > 65535))) {
      throw new Error('Use a STUN hostname with an optional port, such as stun.example.com:3478.');
    }
  }
  if (value.callerNumber && !/^\+[1-9]\d{6,14}$/.test(value.callerNumber)) throw new Error('Caller ID must be an international number, such as +14165550123.');
  if (value.sipUsername && !/^[A-Za-z0-9+_.-]{1,128}$/.test(value.sipUsername)) throw new Error('Enter the SIP account name or extension without a domain.');
  if (value.sipAuthUsername && !/^[A-Za-z0-9+_.@-]{1,128}$/.test(value.sipAuthUsername)) throw new Error('Enter a valid SIP authentication login.');
  // A saved password belongs to its original endpoint and account.
  const old = { ...defaults, ...previous };
  const changedAccount = value.sipHost !== old.sipHost || value.sipPort !== old.sipPort ||
    (value.sipDomain || value.sipHost) !== (old.sipDomain || old.sipHost) ||
    value.sipUsername !== old.sipUsername ||
    (value.sipAuthUsername || value.sipUsername) !== (old.sipAuthUsername || old.sipUsername);
  if (changedAccount && !input.sipPassword?.trim()) value.sipPassword = '';
  if (value.allowedPrefixes && value.allowedPrefixes.split(',').some(p => !/^\+[1-9]\d{0,7}$/.test(p.trim()))) throw new Error('Use comma-separated prefixes, such as +1,+44.');
  if (!/^[a-zA-Z0-9._:/-]+$/.test(value.plannerModel) || /cloud/i.test(value.plannerModel)) throw new Error('Choose an installed local Ollama model.');
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(value.ollamaOrigin) || Number(new URL(value.ollamaOrigin).port) > 65535) throw new Error('Ollama must use a local address such as http://127.0.0.1:11434.');
  validateVoice(value);
  return value;
}

export function publicSettings(settings) {
  const { openaiKey, sipPassword, ...rest } = settings;
  return { ...rest, hasOpenaiKey: Boolean(openaiKey), hasSipPassword: Boolean(sipPassword) };
}

export function missingSettings(settings) {
  return ['plannerModel', 'sipHost', 'sipPort', 'sipUsername', 'sipPassword', 'allowedPrefixes'].filter(k => !settings[k]);
}

export function liveConfig(s) {
  if (missingSettings(s).length) throw new Error('Choose a local model and complete your SIP settings first.');
  return {
    apiKey: s.openaiKey,
    settings: s,
    dialPrefixes: [...new Set(s.allowedPrefixes.split(',').map(p => p.trim()))],
    sip: { host: s.sipHost, port: s.sipPort, domain: s.sipDomain || s.sipHost,
      username: s.sipUsername, authUsername: s.sipAuthUsername || s.sipUsername,
      stunServer: s.sipStunServer, callerNumber: s.callerNumber },
    trunk: { provider_url: `sips:${s.sipHost}:${s.sipPort}`, caller_number: s.callerNumber,
      auth: { type: 'digest', username: s.sipAuthUsername || s.sipUsername, password: s.sipPassword } },
  };
}

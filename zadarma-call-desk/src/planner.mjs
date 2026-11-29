import { localChat } from './ollama.mjs';
import { languageName } from './voices.mjs';
const schema = {
  type: 'object', additionalProperties: false,
  properties: { reply: { type: 'string' }, ready: { type: 'boolean' }, title: { type: 'string' },
    number: { type: 'string' }, brief: { type: 'string' } },
  required: ['reply', 'ready', 'title', 'number', 'brief'],
};

export function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 30) throw new Error('Start a new conversation after 30 messages.');
  let size = 0;
  for (const m of messages) {
    if (!m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || m.content.length > 4000) throw new Error('Invalid chat message.');
    size += m.content.length;
  }
  if (size > 20000 || messages.at(-1).role !== 'user') throw new Error('The conversation is too long or missing your message.');
}

export async function planCall(messages, settings, fetcher = fetch) {
  validateMessages(messages);
  const instructions = `You prepare a single outbound phone call for a personal assistant. The account owner's name, for the assistant's introduction only, is ${JSON.stringify(settings.ownerName || 'not provided')}. The owner is not the recipient. Refer to the person being called as the recipient unless the user supplies their name.
Never say a call happened: this is planning only. Ask concise clarification for a missing international phone number or objective. Never invent a phone number or contact lookup.
When the user has already given a phone number and an objective, prepare the plan with ready=true. Do not ask the user to reconfirm the number or repeat the objective: the call card handles confirmation. An instruction to ask about availability or opening hours is already a sufficient objective.
Set ready=true only when the user has supplied an exact international destination and a clear objective. Preserve explicit permissions, constraints and fallback in a brief of at most 1800 characters. Do not authorize payments, disclosure of unknown private facts or commitments not requested. Missing decisions must be delegated to the owner during the call. Include the owner's name if provided. title is a short readable task name. number is E.164 with + and digits only; when unknown use an empty string. Do not add country codes not supplied. The selected spoken language is ${languageName(settings.speechLanguage)}. Reply to the owner in their message's language. The UI will show a review card and require the user to press Call.`;
  const examples = [
    { role: 'user', content: 'Call +12025550123 and ask whether Monday afternoon is available. Check with me before choosing another day.' },
    { role: 'assistant', content: JSON.stringify({ reply: 'I prepared the call. Review the number and brief below.', ready: true, title: 'Ask about Monday availability', number: '+12025550123', brief: 'Ask whether Monday afternoon is available. Check with the owner before agreeing to another day.' }) },
    { role: 'user', content: 'Call my dentist.' },
    { role: 'assistant', content: JSON.stringify({ reply: 'What is the dentist’s international phone number, and what should I ask?', ready: false, title: '', number: '', brief: '' }) },
  ];
  const custom = settings.useSystemPrompt ? settings.systemPrompt : '';
  const plan = await localChat(settings, [{ role: 'system', content: `User-configured behavior:\n${custom || '(default)'}\n\n${instructions}` }, ...examples, ...messages], schema, { fetcher, maxTokens: 1000 });
  if (typeof plan.reply !== 'string' || typeof plan.ready !== 'boolean' || typeof plan.title !== 'string' || typeof plan.number !== 'string' || typeof plan.brief !== 'string') throw new Error('Invalid call plan.');
  if (plan.ready) {
    const supplied = messages.filter(m => m.role === 'user').flatMap(m => [...m.content.matchAll(/\+[1-9][\d ()\-.]{5,24}\d/g)].map(match => match[0].replace(/\D/g, '')));
    if (!/^\+[1-9]\d{6,14}$/.test(plan.number) || !supplied.includes(plan.number.slice(1))) throw new Error('Please supply the exact destination with + and country code; the AI cannot invent or change the number.');
    if (!plan.brief.trim() || plan.brief.length > 2000) throw new Error('The call brief must be 1 to 2000 characters.');
  }
  return plan;
}

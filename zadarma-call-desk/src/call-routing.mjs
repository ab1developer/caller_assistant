const mailboxGreeting = /\b(?:leave (?:me |us )?(?:a |your )?message|after (?:the )?(?:beep|tone)|voice mail(?:box)?|voicemail|mailbox (?:is|number)|deje (?:su|un) mensaje|después del tono|laissez (?:un|votre) message|après le (?:bip|signal)|hinterlassen sie (?:eine|ihre) nachricht)\b|оставьте (?:своё |ваше )?сообщение/iu;
const recordingNow = /\b(?:please begin recording now|you (?:may|can) (?:begin|start) (?:speaking|recording) now|record your message now)\b/iu;
const pressWord = String.raw`(?:\b(?:press|dial|pulse|presione|appuyez(?: sur)?|composez|drücken sie|premere|digite|toets)|нажмите|пресс)`;
const press = new RegExp(String.raw`${pressWord}[\s-]+`, 'iu');
const leaveVoicemail = String.raw`(?:to leave (?:a |your |the )?(?:voice[ -]?mail(?: message)?|voice[ -]message)|чтобы оставить (?:голосов\p{L}* сообщени\p{L}*|голос[ -]мессен?д?ж\p{L}*))`;
const keyName = String.raw`["'“‘]?([\p{L}0-9*#]+)`;
const voicemailBeforeKey = new RegExp(String.raw`${leaveVoicemail}[\s,:-]+${pressWord}[\s-]+${keyName}`, 'iu');
const voicemailAfterKey = new RegExp(String.raw`${pressWord}[\s-]+${keyName}[\s,:-]+${leaveVoicemail}`, 'iu');
const postMessageOptions = /\b(?:after (?:leaving|recording|you (?:leave|record)) (?:a |your |the )?message|when (?:you (?:are|have) finished|you finish recording))[^.?!]{0,100}\b(?:hang up|press)\b/iu;
const recordingInvitation = /\b(?:please leave (?:me |us )?(?:a |your )?message|leave your message)\b/iu;
const futureTone = /\b(?:after (?:the )?(?:beep|tone)|wait for (?:the )?(?:beep|tone)|après le (?:bip|signal)|después del tono)\b/iu;
const recordingRejected = /\b(?:your message (?:is|was) too short|no message (?:was )?recorded)\b/iu;
const callbackOption = /\bleave (?:a |your )?callback number\b|оставить (?:колпакт номер|номер для обратного звонка)/iu;
const spoken = /(?:\b(?:say|diga|dites|sprechen sie|sagen sie|dica)\s+|скажите\s+)/iu;
const numbers = new Map([
  ['zero', '0'], ['one', '1'], ['two', '2'], ['three', '3'], ['four', '4'], ['five', '5'], ['six', '6'], ['seven', '7'], ['eight', '8'], ['nine', '9'],
  ['cero', '0'], ['uno', '1'], ['dos', '2'], ['tres', '3'], ['cuatro', '4'], ['cinco', '5'], ['seis', '6'], ['siete', '7'], ['ocho', '8'], ['nueve', '9'],
  ['zéro', '0'], ['un', '1'], ['deux', '2'], ['trois', '3'], ['quatre', '4'], ['cinq', '5'], ['sept', '7'], ['huit', '8'], ['neuf', '9'],
  ['null', '0'], ['eins', '1'], ['zwei', '2'], ['drei', '3'], ['vier', '4'], ['fünf', '5'], ['sechs', '6'], ['sieben', '7'], ['acht', '8'], ['neun', '9'],
  ['ноль', '0'], ['один', '1'], ['два', '2'], ['три', '3'], ['четыре', '4'], ['пять', '5'], ['шесть', '6'], ['семь', '7'], ['восемь', '8'], ['девять', '9'],
  ['star', '*'], ['asterisk', '*'], ['pound', '#'], ['hash', '#'],
]);

export function mailboxRoute(text, { inMailbox = false, selectedOption = false } = {}) {
  // “After leaving a message, press pound” describes what to do after recording.
  // It is not the key that starts recording.
  const option = voicemailBeforeKey.exec(text) ?? voicemailAfterKey.exec(text);
  if (option) {
    const token = option[1].toLowerCase();
    const digit = numbers.get(token) ?? token;
    if (/^[0-9*#]$/.test(digit)) return { kind: 'option', digit, inMailbox: inMailbox || recordingRejected.test(text) || callbackOption.test(text) };
  }
  if (recordingRejected.test(text) || (callbackOption.test(text) && press.test(text))) return { kind: 'retry' };
  if (recordingNow.test(text)) return { kind: 'ready' };
  if (recordingInvitation.test(text) && !futureTone.test(text) && (selectedOption || postMessageOptions.test(text))) {
    return { kind: 'invitation' };
  }
  if ((recordingInvitation.test(text) && postMessageOptions.test(text)) ||
      (mailboxGreeting.test(text) && (!press.test(text) || futureTone.test(text)))) {
    return { kind: 'greeting' };
  }
  return null;
}

export function menuCue(text) {
  const instruction = press.exec(text);
  if (!instruction) return false;
  const token = /^["'“‘]?([\p{L}0-9*#]+)/u.exec(text.slice(instruction.index + instruction[0].length).toLowerCase())?.[1];
  return numbers.has(token) || /^[0-9*#]$/.test(token ?? '');
}

export function menuCommand(result, heard) {
  const { menuMode, menuChoice, menuEvidence } = result;
  if (typeof menuChoice !== 'string' || typeof menuEvidence !== 'string' || !menuEvidence.trim() || menuEvidence.length > 240) return null;
  const evidence = menuEvidence.trim().toLowerCase();
  if (!heard.toLowerCase().includes(evidence)) return null;
  if (menuMode === 'keypad' && /^[0-9*#]$/.test(menuChoice)) {
    const instruction = press.exec(evidence);
    const token = instruction && /^["'“‘]?([\p{L}0-9*#]+)/u.exec(evidence.slice(instruction.index + instruction[0].length))?.[1];
    if (token && (numbers.get(token) ?? token) === menuChoice) return { type: 'dtmf', digit: menuChoice };
  }
  if (menuMode === 'speech' && /^[\p{L}\p{M}][\p{L}\p{M} '\-]{0,63}$/u.test(menuChoice)) {
    const instruction = spoken.exec(evidence);
    const offered = instruction && evidence.slice(instruction.index + instruction[0].length).replace(/^["'“‘]/, '');
    if (offered && new RegExp(`^${menuChoice.toLowerCase()}(?:$|[^\\p{L}\\p{M}])`, 'u').test(offered)) return { type: 'speak', text: menuChoice };
  }
  return null;
}

import { LiveConversation } from './live.mjs';

export class DemoCall extends LiveConversation {
  async start() {
    this.timers = [];
    const later = (ms, run) => this.timers.push(setTimeout(() => { if (this.active) run(); }, ms));
    later(400, () => this.handleEvent({ type: 'transport.ringing' }));
    later(1800, () => this.handleEvent({ type: 'transport.answered' }));
    later(2400, () => this.record({ type: 'transcript', speaker: 'voice', text: "Hello! I'm an AI assistant calling to ask about an appointment on Monday." }));
    later(4200, () => this.record({ type: 'transcript', speaker: 'recipient', text: 'Monday is full. Would Tuesday at 10 a.m. work instead?' }));
    later(5700, () => {
      this.record({ type: 'transcript', speaker: 'voice', text: 'Let me check with the person I’m calling for.' });
      this.delegations.add('demo-decision');
      this.record({ type: 'decision_requested', delegationId: 'demo-decision', transcriptTail: this.transcriptTail() });
    });
    this.startLimit();
    return this.snapshot();
  }
  send(action, text, delegationId) {
    if (this.state !== 'answered') throw new Error('Wait until the simulated call is answered.');
    if (!['steer', 'say', 'dtmf'].includes(action) || typeof text !== 'string' || !text.trim() || text.length > 1000) throw new Error('Invalid call update.');
    if (delegationId && !this.delegations.has(delegationId)) throw new Error('Unknown decision request.');
    if (action === 'dtmf' && !/^[0-9A-D*#]$/.test(text)) throw new Error('Use one keypad digit.');
    this.record({ type: 'controller_update', text, action });
    if (action !== 'dtmf') {
      this.record({ type: 'transcript', speaker: 'voice', text: `An update from the caller: ${text}` });
      this.timers.push(setTimeout(() => {
        if (!this.active) return;
        this.record({ type: 'transcript', speaker: 'recipient', text: 'Thank you for letting me know. Goodbye!' });
        this.finish('ended', 'Simulated call completed. No one was dialed.');
      }, 2300));
    }
    return { id: this.id, state: 'sent' };
  }
  hangup() { this.finish('ended', 'Simulated call ended.'); return Promise.resolve(this.snapshot()); }
  finish(state, reason) { for (const timer of this.timers ?? []) clearTimeout(timer); super.finish(state, reason); }
}

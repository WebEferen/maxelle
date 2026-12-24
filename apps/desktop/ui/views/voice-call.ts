import type { Agent, Workspace } from '@maxelle/core';
import { escapeText as e, icon, type IconName } from '@maxelle/design-system';
import { face } from './shared.js';
import {
  bundledVoice,
  chooseVoices,
  VoiceCall,
  type CallBridge,
  type CallClock,
  type CallHost,
  type CallSession,
  type CallSpeaker,
  type CallState,
  type ChosenVoice,
} from '../voice-call.js';
import { LiveCall, type LiveBridge, type LivePlayer } from '../live-call.js';
import { outputRate } from '../../../../packages/sync/voice.js';

export interface BundledVoice {
  /** False when it does not speak the language. */
  wake(language: string): Promise<boolean>;
  say(text: string, language: string, voice: number): Promise<ArrayBuffer>;
}

/** The voice that comes with Maxelle, or the ones of the system for other languages. */
function createSpeaker(voice: BundledVoice, agentIds: () => string[]): CallSpeaker {
  const system = systemSpeaker(agentIds);
  let language = '';
  let bundled = false;
  let context: AudioContext | undefined;
  let cut: () => void = () => {};
  let ready: { key: string; sound: Promise<AudioBuffer> } | undefined;
  const load = (text: string, agentId: string) => {
    const key = agentId + ' ' + text;
    if (ready?.key === key) return ready.sound;
    const sound = voice
      .say(text, language, bundledVoice(agentId, agentIds()))
      .then((wav) => context!.decodeAudioData(wav));
    sound.catch(() => {});
    ready = { key, sound };
    return sound;
  };
  return {
    async prepare(wanted) {
      language = wanted;
      bundled = await voice.wake(wanted).catch(() => false);
      if (!bundled) return system.prepare(wanted);
      context ??= new AudioContext();
      return true;
    },
    ahead(text, agentId) {
      if (bundled) void load(text, agentId);
    },
    async speak(text, agentId) {
      if (!bundled) return system.speak(text, agentId);
      let stopped = false;
      const stop = new Promise<void>((resolve) => {
        cut = () => {
          stopped = true;
          resolve();
        };
      });
      const sound = await Promise.race([load(text, agentId), stop]);
      if (stopped || !sound || !context) return;
      await context.resume();
      const source = context.createBufferSource();
      source.buffer = sound;
      source.connect(context.destination);
      const ended = new Promise<void>((resolve) => {
        source.onended = () => resolve();
        // An end event that never comes must not hold the call.
        setTimeout(resolve, sound.duration * 1000 + 2000);
      });
      source.start();
      await Promise.race([ended, stop]);
      if (stopped) source.stop();
    },
    stop() {
      cut();
      ready = undefined;
      system.stop();
    },
    close() {
      void context?.close();
      context = undefined;
    },
  };
}

function systemSpeaker(agentIds: () => string[]): CallSpeaker {
  const synth: SpeechSynthesis | undefined = window.speechSynthesis;
  let voices = new Map<string, ChosenVoice<SpeechSynthesisVoice>>();
  // Held here: WebKit drops the events of an utterance that was collected.
  let speaking: { utterance: SpeechSynthesisUtterance; done: () => void } | undefined;
  return {
    async prepare(language) {
      if (!synth) return false;
      if (!synth.getVoices().length)
        await new Promise<void>((resolve) => {
          synth.addEventListener('voiceschanged', () => resolve(), { once: true });
          setTimeout(resolve, 1500);
        });
      voices = chooseVoices(synth.getVoices(), language, agentIds());
      return voices.size > 0;
    },
    ahead() {},
    speak(text, agentId) {
      const chosen = voices.get(agentId) ?? voices.values().next().value;
      // Without a chosen local voice the default one could send the text away.
      if (!synth || !chosen) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.voice = chosen.voice;
        utterance.lang = chosen.voice.lang;
        utterance.pitch = chosen.pitch;
        const done = () => {
          clearTimeout(guard);
          resolve();
        };
        // An end event that never comes must not hold the call.
        const guard = setTimeout(done, 5000 + text.length * 150);
        utterance.onend = utterance.onerror = done;
        speaking = { utterance, done };
        synth.speak(utterance);
      });
    },
    stop() {
      synth?.cancel();
      speaking?.done();
      speaking = undefined;
    },
    close() {},
  };
}

/** Plays the pieces of sound of the cloud voice one after another. */
function createPlayer(): LivePlayer {
  const context = new AudioContext();
  const sources = new Set<AudioBufferSourceNode>();
  let until = 0;
  return {
    push(audio) {
      const bytes = Uint8Array.from(atob(audio), (char) => char.charCodeAt(0));
      const samples = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
      if (!samples.length) return;
      const buffer = context.createBuffer(1, samples.length, outputRate);
      buffer.getChannelData(0).set(Float32Array.from(samples, (sample) => sample / 32768));
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => sources.delete(source);
      sources.add(source);
      void context.resume();
      until = Math.max(until, context.currentTime + 0.02);
      source.start(until);
      until += buffer.duration;
    },
    stop() {
      for (const source of sources) source.stop();
      sources.clear();
      until = 0;
    },
    playing: () => context.currentTime < until,
    close: () => void context.close(),
  };
}

const control = (name: string, label: string, pictogram: IconName) =>
  `<button type="button" class="call-control" data-call="${name}">${icon(pictogram)}<span>${label}</span></button>`;

const person = (agent: Agent) =>
  `<li class="call-person" data-agent="${e(agent.id)}">${face(agent)}<span>${e(agent.name)}</span></li>`;

export function callMarkup(title: string, agents: readonly Agent[], cloud = false): string {
  return (
    '<header class="call-head"><h2 id="call-title">Voice call</h2><p>' +
    e(title) +
    '</p>' +
    (cloud
      ? '<p class="call-cloud">Maxelle voice. Your voice goes to Google while the call lasts.</p>'
      : '') +
    '</header><div class="call-stage"><ul class="call-people" aria-label="In this call">' +
    agents.map(person).join('') +
    '</ul><div class="call-you" aria-hidden="true"><span class="call-ring"></span>' +
    icon('mic') +
    '</div><p class="call-status" role="status"></p>' +
    '<p class="call-note" role="status"></p>' +
    '<div class="call-card" role="status" hidden><span>A card is waiting in the chat.</span>' +
    '<button type="button" class="call-choice is-main" data-call="chat">Show the chat</button></div>' +
    '<div class="call-captions" tabindex="0" role="group" aria-label="Captions">' +
    '<p class="call-said" hidden><strong>You</strong><span></span></p>' +
    '<p class="call-reply" hidden><strong></strong><span></span></p></div>' +
    '<div class="call-problem" hidden><p role="alert"></p><div>' +
    '<button type="button" class="call-choice is-main" data-call="allow">Allow for this call</button>' +
    '<button type="button" class="call-choice is-main" data-call="retry">Try again</button>' +
    '<button type="button" class="call-choice" data-call="settings">Open Settings</button>' +
    '</div></div></div><footer class="call-controls">' +
    control('mute', 'Mute', 'mic') +
    control('stop', 'Stop talking', 'stop') +
    control('end', 'End call', 'phone') +
    '<button type="button" class="call-control call-expand" data-call="expand">' +
    icon('phone') +
    '<span>Show call</span></button></footer>'
  );
}

export function callStatus(state: CallState, name: string): string {
  switch (state.phase) {
    case 'starting':
      return 'Starting';
    case 'listening':
      return 'Listening';
    case 'muted':
      return 'Muted';
    case 'thinking':
      return 'Thinking';
    case 'speaking':
      return state.voiced ? `${name} is speaking` : `${name} replied`;
    default:
      return '';
  }
}

export function paintCall(root: HTMLElement, state: CallState, agents: readonly Agent[]): void {
  const one = <T extends Element = HTMLElement>(selector: string) =>
    root.querySelector<T>(selector);
  const nameOf = (id: string) => agents.find((agent) => agent.id === id)?.name ?? 'Agent';
  const text = (selector: string, value: string) => {
    const element = one(selector);
    if (element && element.textContent !== value) element.textContent = value;
  };
  root.dataset.phase = state.phase;
  for (const item of root.querySelectorAll<HTMLElement>('.call-person')) {
    const mine = item.dataset.agent === state.agentId;
    item.toggleAttribute('data-speaking', mine && state.phase === 'speaking');
    item.toggleAttribute('data-thinking', mine && state.phase === 'thinking');
  }
  text('.call-status', callStatus(state, nameOf(state.agentId)));
  text('.call-note', state.note ?? '');
  one('.call-card')!.hidden = !state.card;
  one('.call-said')!.hidden = !state.you;
  text('.call-said span', state.you);
  one('.call-reply')!.hidden = !state.reply.text;
  text('.call-reply strong', nameOf(state.reply.agentId));
  text('.call-reply span', state.reply.text);
  const captions = one('.call-captions')!;
  // A screen reader would talk over the voice, so it reads replies only when there is none.
  captions.setAttribute('aria-live', state.voiced ? 'off' : 'polite');
  captions.scrollTop = captions.scrollHeight;
  const stuck = ['consent', 'blocked', 'error'].includes(state.phase);
  one('.call-problem')!.hidden = !stuck && state.voiced;
  text(
    '.call-problem p',
    stuck
      ? state.message
      : state.voiced
        ? ''
        : 'This computer has no voice for this language. Read the replies here.',
  );
  one('[data-call="allow"]')!.hidden = state.phase !== 'consent';
  one('[data-call="retry"]')!.hidden = state.phase !== 'error';
  one('[data-call="settings"]')!.hidden = !['blocked', 'error'].includes(state.phase);
  const mute = one<HTMLButtonElement>('[data-call="mute"]')!;
  mute.setAttribute('aria-pressed', String(state.muted));
  text('[data-call="mute"] span', state.muted ? 'Unmute' : 'Mute');
  const stop = one<HTMLButtonElement>('[data-call="stop"]')!;
  // aria-disabled keeps keyboard focus on the button when the agent finishes.
  stop.setAttribute('aria-disabled', String(!state.agentId));
}

export interface CallsDeps {
  bridge: CallBridge;
  voice: BundledVoice;
  state(): Workspace;
  host: {
    language(): string;
    hasKey(): boolean;
    say(roomId: string, text: string, invite: readonly string[]): Promise<void>;
    reply(roomId: string, agentId: string): Promise<string>;
    draft(roomId: string): string;
  };
  openSettings(): void;
  closed(): void;
  /** The cloud voice, when the person chose it and has minutes. */
  cloud?: {
    on(): boolean;
    bridge: LiveBridge;
    player?(): LivePlayer;
    agent(roomId: string, agentId: string): { instruction: string; voice: string };
    heard(roomId: string, text: string): Promise<void>;
    said(roomId: string, agentId: string, text: string): Promise<void>;
    act(roomId: string, agentId: string): Promise<{ text: string; card: boolean }>;
    /** A short summary and tasks, once the call is over. */
    summarize(roomId: string, agentId: string): void;
  };
}

/** The call window over a conversation. */
export function createCalls(deps: CallsDeps) {
  let open:
    | { roomId: string; call: CallSession; cloud: boolean; dialog: HTMLDialogElement }
    | undefined;
  const end = () => open?.call.end();

  function start(roomId: string, speakerId: string): void {
    const room = deps.state().rooms.find((entry) => entry.id === roomId);
    if (open || !room || document.hidden) return;
    const members = () => {
      const state = deps.state();
      const ids = state.rooms.find((entry) => entry.id === roomId)?.agentIds ?? [];
      return state.agents.filter((agent) => ids.includes(agent.id));
    };
    let shown = members();
    const cloud = deps.cloud?.on() ? deps.cloud : undefined;
    const dialog = document.createElement('dialog');
    dialog.className = 'call-window';
    dialog.setAttribute('aria-labelledby', 'call-title');
    dialog.innerHTML = callMarkup(room.title, shown, !!cloud);
    let phase = '';
    let replies = 0;
    let live: LiveCall | undefined;
    const clock: CallClock = {
      now: () => performance.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    };
    const agents = () => ({ all: deps.state(), present: members().map((agent) => agent.id) });
    const level = (value: number) =>
      dialog.style.setProperty('--level', Math.min(1, value * 8).toFixed(3));
    const changed = (state: CallState) => {
      const now = members();
      if (now.length !== shown.length) {
        shown = now;
        dialog.querySelector('.call-people')!.innerHTML = shown.map(person).join('');
      }
      const lost = !!document.activeElement?.closest('.call-problem');
      paintCall(dialog, state, deps.state().agents);
      if (state.phase !== phase) {
        phase = state.phase;
        const ask = dialog.querySelector<HTMLElement>('.call-problem button:not([hidden])');
        if (ask) ask.focus();
        else if (lost) dialog.querySelector<HTMLElement>('[data-call="mute"]')?.focus();
      }
      if (state.phase !== 'ended' || open?.dialog !== dialog) return;
      open = undefined;
      dialog.close();
      dialog.remove();
      deps.closed();
      const spoke = live;
      if (cloud && spoke)
        void spoke.kept.then(() => {
          if (replies > 1) cloud.summarize(roomId, spoke.agentId);
        });
    };
    const local = (last: string) => {
      const host: CallHost = {
        language: deps.host.language,
        hasKey: deps.host.hasKey,
        agents,
        say: (text, invite) => deps.host.say(roomId, text, invite),
        reply: (agentId) => deps.host.reply(roomId, agentId),
        draft: () => deps.host.draft(roomId),
        level,
        changed,
      };
      return new VoiceCall(
        deps.bridge,
        clock,
        createSpeaker(deps.voice, () => deps.state().agents.map((agent) => agent.id)),
        host,
        last,
      );
    };
    const first = room.messages.findLast((message) => message.role === 'assistant')?.agentId;
    const speaking = first && room.agentIds.includes(first) ? first : speakerId;
    if (cloud)
      live = new LiveCall(
        cloud.bridge,
        clock,
        (cloud.player ?? createPlayer)(),
        {
          agent: (agentId) => cloud.agent(roomId, agentId),
          agents,
          heard: (text) => cloud.heard(roomId, text),
          said: (agentId, text) => (replies++, cloud.said(roomId, agentId, text)),
          act: (agentId) => cloud.act(roomId, agentId),
          level,
          changed,
          over(reason) {
            if (open?.dialog !== dialog) return;
            const call = local(live!.agentId);
            call.state.note =
              reason === 'minutes'
                ? 'Your minutes of Maxelle voice are used up. The call goes on with the voice on this computer.'
                : 'Maxelle voice is not reachable. The call goes on with the voice on this computer.';
            open = { ...open, call, cloud: false };
            dialog.querySelector('.call-cloud')?.remove();
            void call.start();
          },
        },
        speaking,
      );
    const call: CallSession = live ?? local(speaking);
    const small = (on: boolean) => {
      dialog.close();
      dialog.classList.toggle('is-small', on);
      if (on) dialog.show();
      else dialog.showModal();
      dialog.querySelector<HTMLElement>(`[data-call="${on ? 'expand' : 'mute'}"]`)?.focus();
    };
    dialog.addEventListener('click', (event) => {
      const button = (event.target as Element).closest<HTMLElement>('[data-call]');
      const call = open?.call;
      if (!call) return;
      switch (button?.dataset.call) {
        case 'mute':
          return call.mute();
        case 'stop':
          return call.stopTalking();
        case 'end':
          return call.end();
        case 'allow':
          return void call.consent();
        case 'retry':
          return call.retry();
        case 'settings':
          call.end();
          return deps.openSettings();
        case 'chat':
          return small(true);
        case 'expand':
          return small(false);
      }
    });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      end();
    });
    // A second Escape closes a dialog without asking. Making it small closes and opens it again.
    dialog.addEventListener('close', () => {
      if (!dialog.open && open?.dialog === dialog) end();
    });
    document.body.append(dialog);
    open = { roomId, call, cloud: !!cloud, dialog };
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-call="mute"]')?.focus();
    void call.start();
  }

  // A window that is only covered counts as hidden too, so a glance at another app is fine.
  let away: ReturnType<typeof setTimeout> | undefined;
  document.addEventListener('visibilitychange', () => {
    clearTimeout(away);
    if (document.hidden) away = setTimeout(end, 60_000);
  });
  window.addEventListener('pagehide', end);
  // The host says so when closing only hides the window.
  window.addEventListener('maxelle-hidden', end);

  return {
    start,
    end,
    /** The conversation whose replies the voice of this computer reads, so they are written for that. */
    get roomId(): string {
      return open && !open.cloud ? open.roomId : '';
    },
    /** Call after every draw: leaving the conversation ends the call. */
    rendered(roomId: string): void {
      if (open && open.roomId !== roomId) end();
    },
  };
}

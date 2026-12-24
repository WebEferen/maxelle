/**
 * The cloud voice of a call, behind our own names so that the model behind it can change.
 * The phone is meant to use this file too.
 */

export const liveModel = 'gemini-3.8-live';
export const liveUrl =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
export const inputRate = 16_000;
export const outputRate = 24_000;
/** A token is good for this long. A new one is given only in its last seconds, for the same call. */
export const tokenSeconds = 120;
export const renewSeconds = 15;
/**
 * The most that tokens may have allowed beyond what was charged, per person. It covers the rest of
 * a token at the end of a call and the seconds two tokens overlap.
 */
export const voiceSlack = { dayMinutes: 6, monthMinutes: 60 };

/** Why a call with the cloud voice did not start or cannot go on, in the words the person reads. */
export const voiceSays = {
  used: 'Your minutes of Maxelle voice are used up.',
  other: 'A call with Maxelle voice is already going on.',
  rate: 'Too many calls in a short time. Try again in a minute.',
  dayEach: 'That was a lot of calls for one day. Maxelle voice is back tomorrow.',
  busy: 'Maxelle voice is busy today. Try again later.',
  closed: 'Maxelle voice is not open yet.',
  plan: 'Maxelle voice comes with Premium and Ultimate.',
  unknownPlan: 'Your plan could not be checked. Try again soon.',
  offline: 'There is no connection to Maxelle voice.',
} as const;

const liveVoices = [
  'Puck',
  'Kore',
  'Charon',
  'Aoede',
  'Orus',
  'Leda',
  'Iapetus',
  'Sulafat',
  'Achird',
];

/** The same voice for an agent in every call. Maxelle keeps hers. */
export function liveVoice(agentId: string, agentIds: readonly string[]): string {
  if (agentId === 'maxelle') return 'Zephyr';
  const others = agentIds.filter((id) => id !== 'maxelle');
  return liveVoices[Math.max(0, others.indexOf(agentId)) % liveVoices.length]!;
}

const text = (description: string) => ({ type: 'STRING', description });
const liveTools = [
  {
    name: 'ask_to_do',
    description:
      'Use when the person wants something done, looked up, sent, bought, deleted or written with your tools. The chat carries it out and shows a card for anything that needs approval. Never say it is done before the result says so.',
    behavior: 'BLOCKING',
  },
  {
    name: 'hand_over',
    description: 'Use when the person speaks to another participant of the call.',
    parameters: {
      type: 'OBJECT',
      properties: { name: text('The name of the participant.') },
      required: ['name'],
    },
    behavior: 'BLOCKING',
  },
];

/** What the token holds to. The app chooses only the voice and the instruction. */
export const lockedSetup = () => ({
  model: 'models/' + liveModel,
  generationConfig: { responseModalities: ['AUDIO'] },
  // Every turn is billed again with the whole context, so it stays small.
  contextWindowCompression: { triggerTokens: '4000', slidingWindow: { targetTokens: '2000' } },
  tools: [{ functionDeclarations: liveTools }],
});
export const lockedFields =
  'model,generationConfig.responseModalities,contextWindowCompression,tools';

export interface VoiceSetup {
  instruction: string;
  voice: string;
}

export type VoiceEvent =
  /** A piece of what the person said, or of what the agent says. */
  | { type: 'heard'; text: string }
  | { type: 'said'; text: string }
  /** 16 bit mono PCM at `outputRate`, base64. */
  | { type: 'audio'; audio: string }
  | { type: 'interrupted' }
  | { type: 'turn' }
  | { type: 'tool'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'lost' };

export interface VoiceSession {
  start(token: string, setup: VoiceSetup): Promise<void>;
  /** 16 bit mono PCM at `inputRate`, base64. */
  audio(chunk: string): void;
  /** No more sound for now: silence is not sent. */
  pause(): void;
  say(words: string): void;
  answer(id: string, name: string, result: string): void;
  end(): void;
  /** Time connected, whole minutes rounded up. The service counts for itself. */
  minutesUsed(): number;
}

type Socket = Pick<WebSocket, 'send' | 'close' | 'addEventListener'>;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What one message of the server means here. */
export function liveEvents(message: unknown): VoiceEvent[] {
  if (!record(message)) return [];
  const events: VoiceEvent[] = [];
  const content = message.serverContent;
  if (record(content)) {
    const { inputTranscription: heard, outputTranscription: said, modelTurn } = content;
    if (content.interrupted === true) events.push({ type: 'interrupted' });
    if (record(heard) && typeof heard.text === 'string')
      events.push({ type: 'heard', text: heard.text });
    if (record(said) && typeof said.text === 'string')
      events.push({ type: 'said', text: said.text });
    if (record(modelTurn) && Array.isArray(modelTurn.parts))
      for (const part of modelTurn.parts) {
        const data = record(part) && record(part.inlineData) ? part.inlineData.data : undefined;
        if (typeof data === 'string') events.push({ type: 'audio', audio: data });
      }
    if (content.turnComplete === true) events.push({ type: 'turn' });
  }
  const tools = record(message.toolCall) ? message.toolCall.functionCalls : undefined;
  if (Array.isArray(tools))
    for (const call of tools)
      if (record(call) && typeof call.id === 'string' && typeof call.name === 'string')
        events.push({
          type: 'tool',
          id: call.id,
          name: call.name,
          args: record(call.args) ? call.args : {},
        });
  return events;
}

export function geminiLive(
  emit: (event: VoiceEvent) => void,
  {
    url = liveUrl,
    open = (address: string): Socket => new WebSocket(address),
    now = Date.now,
    readyMs = 10_000,
  } = {},
): VoiceSession {
  let socket: Socket | undefined;
  let ready = false;
  let started = 0;
  let ended = 0;
  const send = (message: object) => {
    if (ready) socket?.send(JSON.stringify(message));
  };
  const end = () => {
    ready = false;
    ended ||= now();
    socket?.close();
    socket = undefined;
  };
  return {
    start(token, { instruction, voice }) {
      const mine = open(`${url}?access_token=${encodeURIComponent(token)}`);
      socket = mine;
      return new Promise<void>((resolve, reject) => {
        const fail = () => {
          clearTimeout(timer);
          reject(new Error('Maxelle voice could not be reached.'));
          if (socket === mine) end();
        };
        const timer = setTimeout(fail, readyMs);
        mine.addEventListener('open', () =>
          mine.send(
            JSON.stringify({
              setup: {
                ...lockedSetup(),
                generationConfig: {
                  responseModalities: ['AUDIO'],
                  speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
                },
                systemInstruction: { parts: [{ text: instruction }] },
                realtimeInputConfig: {
                  turnCoverage: 'TURN_INCLUDES_ONLY_ACTIVITY',
                  automaticActivityDetection: { silenceDurationMs: 600 },
                },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
              },
            }),
          ),
        );
        // Messages arrive one after another, also while a binary one is being read.
        let read = Promise.resolve();
        mine.addEventListener('message', (event) => {
          const { data } = event as MessageEvent<unknown>;
          read = read.then(async () => {
            const body = typeof data === 'string' ? data : await new Response(data as Blob).text();
            if (socket !== mine) return;
            let message: unknown;
            try {
              message = JSON.parse(body);
            } catch {
              return;
            }
            if (record(message) && message.setupComplete) {
              clearTimeout(timer);
              ready = true;
              started = now();
              ended = 0;
              return resolve();
            }
            liveEvents(message).forEach(emit);
          });
        });
        const gone = () => {
          if (socket !== mine) return;
          if (!ready) return fail();
          end();
          emit({ type: 'lost' });
        };
        mine.addEventListener('close', gone);
        mine.addEventListener('error', gone);
      });
    },
    audio(chunk) {
      send({ realtimeInput: { audio: { data: chunk, mimeType: `audio/pcm;rate=${inputRate}` } } });
    },
    pause() {
      send({ realtimeInput: { audioStreamEnd: true } });
    },
    say(words) {
      send({ realtimeInput: { text: words } });
    },
    answer(id, name, result) {
      send({ toolResponse: { functionResponses: [{ id, name, response: { result } }] } });
    },
    end,
    minutesUsed: () => (started ? Math.ceil(((ended || now()) - started) / 60_000) : 0),
  };
}

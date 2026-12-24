export interface ReplyProblem {
  text: string;
  chooseModel?: boolean;
  /** Offers the way to the permissions in Settings. */
  access?: boolean;
  retry: boolean;
}

export const previewReply = 'Model replies are available in the desktop app.';

const known: readonly [RegExp, string, boolean?][] = [
  [/could not get a reply/i, 'No reply came back. Check your connection and model.', true],
  [/^Sign in to Claude in Settings/, 'No reply: sign in to Claude in Settings.', true],
  [
    /^Sign in with ChatGPT/,
    'No reply: sign in with ChatGPT or add an OpenAI key in Settings.',
    true,
  ],
  [
    /api.?key|_KEY\b|credential|sign(ed)?[ -]?in|log(ged)?[ -]?in|unauthori[sz]ed/i,
    'No reply: the model is not connected yet. Sign in or add a key in Settings.',
    true,
  ],
  [
    /local model|local server|ollama|downloaded to this computer/i,
    'No reply: the local model did not answer. Check that it is running or pick another.',
    true,
  ],
  [/rate limit|billing|quota/i, 'No reply: the provider limit was reached. Try again later.', true],
  [/overloaded/i, 'No reply: the model is busy right now. Try again in a moment.', true],
  [/declined to answer/i, 'No reply: the model declined to answer this.'],
  [/timed out|took too long/i, 'No reply: it took too long.'],
  [
    /context limit/i,
    'No reply: this conversation is too long for the model. Start a new one.',
    true,
  ],
  [
    /unknown provider|invalid provider|invalid model|choose a model|model.*(rejected|not found|unavailable)/i,
    'No reply: this model is not available. Pick another one.',
    true,
  ],
  [/runtime/i, 'No reply: Maxelle’s local helper did not respond. Restart the app and try again.'],
];

/** Turns a provider or host error into one line without status codes or variable names. */
export function replyProblem(raw: string): ReplyProblem {
  if (raw === previewReply) return { text: 'Saved here. ' + previewReply, retry: false };
  // Said by our own service, with the way out in it.
  if (/model credits|Maxelle (models|account)/.test(raw))
    return { text: raw.replace(/ \(\d+\)$/, ''), chooseModel: true, retry: true };
  // Workspace errors come from our own table and are already plain.
  if (/workspace/i.test(raw)) return { text: raw, retry: true };
  const access = /^(Maxelle needs access to Accessibility|Turn on)/.exec(raw);
  if (access) return { text: raw.replace(/ \(\d+\)$/, ''), access: true, retry: true };
  if (/^(?:The task |Another task |No supported browser)/.test(raw))
    return { text: raw.replace(/ \(\d+\)$/, ''), retry: true };
  const resets = /limit was reached\. It resets (.+?)\.(?: \(\d+\))?$/.exec(raw)?.[1];
  if (resets)
    return {
      text: `No reply: the provider limit was reached. It resets ${resets}.`,
      chooseModel: true,
      retry: true,
    };
  const match = known.find(([pattern]) => pattern.test(raw));
  return match
    ? { text: match[1], chooseModel: match[2] ?? false, retry: true }
    : { text: 'No reply came back. Try again.', retry: true };
}

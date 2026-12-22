import { ApiError } from '../integrations/errors.js';

/** The samples of a 16-bit mono WAV written by the desktop host. */
export function readWav(wav: Buffer): { samples: Int16Array; rate: number } {
  if (
    wav.length < 46 ||
    wav.toString('latin1', 0, 4) !== 'RIFF' ||
    wav.toString('latin1', 8, 16) !== 'WAVEfmt ' ||
    wav.readUInt16LE(20) !== 1 ||
    wav.readUInt16LE(22) !== 1 ||
    wav.readUInt16LE(34) !== 16 ||
    wav.toString('latin1', 36, 40) !== 'data'
  )
    throw new ApiError(400, 'Invalid recording.');
  const samples = new Int16Array((wav.length - 44) >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = wav.readInt16LE(44 + i * 2);
  return { samples, rate: wav.readUInt32LE(24) };
}

export function writeWav(samples: Int16Array, rate: number): Buffer {
  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write('RIFF', 0, 'latin1');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8, 'latin1');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'latin1');
  wav.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) wav.writeInt16LE(samples[i]!, 44 + i * 2);
  return wav;
}

/** What the speech model takes in: 16 kHz, -1 to 1. */
export function toModelRate(samples: Int16Array, rate: number): Float32Array {
  const step = rate / 16000;
  const out = new Float32Array(Math.floor(samples.length / step));
  for (let i = 0; i < out.length; i++) {
    const end = Math.min(samples.length, (i + 1) * step);
    let sum = 0;
    let count = 0;
    for (let j = Math.floor(i * step); j < end; j++, count++) sum += samples[j]!;
    out[i] = sum / Math.max(1, count) / 32768;
  }
  return out;
}

const loudness = (samples: Float32Array) =>
  Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / Math.max(1, samples.length));

/**
 * The model guesses the language from what it hears and gets short clips wrong. A sentence in a
 * known language ahead of the clip settles it. Words before `from`, in seconds, are not the person's.
 */
export function withLead(clip: Float32Array, lead: Float32Array) {
  const gain = Math.min(1, Math.max(0.02, loudness(clip) / loudness(lead)));
  const gap = 6400;
  const sound = new Float32Array(lead.length + gap + clip.length);
  sound.set(lead.map((value) => value * gain));
  sound.set(clip, lead.length + gap);
  return { sound, from: (lead.length + gap / 2) / 16000 };
}

export interface Heard {
  tokens: string[];
  timestamps: number[];
  /** How sure the model was of each token. */
  ys_log_probs: number[];
}
type Reading = Heard & { from: number; expected: boolean };

/** Of several readings of one clip, the one the model was surest of. */
export function clearest(readings: readonly Reading[]): string {
  let best = { text: '', score: -Infinity };
  for (const { tokens, timestamps, ys_log_probs: sure, from, expected } of readings) {
    const heard = tokens.flatMap((token, i) =>
      timestamps[i]! >= from ? [{ token, sure: sure[i] ?? 0 }] : [],
    );
    // The full stop of the lead can land after the cut.
    const start = heard.findIndex(({ token }) => /[\p{L}\p{N}]/u.test(token));
    if (start < 0) continue;
    const own = heard.slice(start);
    const text = own
      .map(({ token }) => token)
      .join('')
      .replace(/▁/g, ' ')
      .trim();
    const mean = own.reduce((sum, { sure }) => sum + sure, 0) / own.length;
    const score = mean + (expected ? 0.2 : 0);
    if (score > best.score) best = { text, score };
  }
  return best.text;
}

/** Runs the model that finds personal data, in a process of its own. Nothing here uses the network. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { createTokenizer, spansOf, windows, type Span, type Vocabulary } from './pii-decode.js';

interface Tensor {
  data: Float32Array;
}
interface Runtime {
  Tensor: new (type: 'int64', data: BigInt64Array, shape: number[]) => object;
  InferenceSession: {
    create(
      path: string,
      options: object,
    ): Promise<{ run(feeds: Record<string, object>): Promise<Record<string, Tensor>> }>;
  };
}

const [folder = ''] = process.argv.slice(2);
const json = (name: string) => JSON.parse(readFileSync(join(folder, name), 'utf8')) as unknown;

async function load() {
  const ort = createRequire(import.meta.url)('onnxruntime-node') as Runtime;
  const { id2label } = json('config.json') as { id2label: Record<string, string> };
  const labels = Object.values(id2label);
  const tokenize = createTokenizer((json('tokenizer.json') as { model: Vocabulary }).model);
  const session = await ort.InferenceSession.create(join(folder, 'onnx', 'model_quantized.onnx'), {
    intraOpNumThreads: Math.min(4, availableParallelism()),
  });
  const tensor = (values: number[]) =>
    new ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, values.length]);

  return async (texts: readonly string[]): Promise<Span[][]> => {
    // Read as one text, so a short cell is seen with what stands around it.
    const text = texts.join('\n');
    const tokens = tokenize(text);
    const k = labels.length;
    const chances = new Float32Array(tokens.length * k);
    for (const { from, to, keepFrom, keepTo } of windows(tokens.length)) {
      const ids = [2, ...tokens.slice(from, to).map(({ id }) => id), 1];
      const { logits } = await session.run({
        input_ids: tensor(ids),
        attention_mask: tensor(ids.map(() => 1)),
      });
      for (let index = keepFrom; index < keepTo; index++) {
        const row = logits!.data.subarray((index - from + 1) * k, (index - from + 2) * k);
        let most = -Infinity;
        for (const value of row) if (value > most) most = value;
        let total = 0;
        for (let at = 0; at < k; at++) total += chances[index * k + at] = Math.exp(row[at]! - most);
        for (let at = 0; at < k; at++) chances[index * k + at]! /= total;
      }
    }
    const spans = spansOf(
      text,
      tokens,
      (index) => chances.subarray(index * k, (index + 1) * k),
      labels,
    );
    let offset = 0;
    return texts.map((part) => {
      const start = offset;
      offset += part.length + 1;
      return spans
        .filter((span) => span.start < start + part.length && span.end > start)
        .map((span) => ({
          label: span.label,
          start: Math.max(0, span.start - start),
          end: Math.min(part.length, span.end - start),
        }));
    });
  };
}

const find = load();
find.catch(() => process.exit(1));
process.on('message', (message: { id: number; texts: string[] }) => {
  void find
    .then((run) => run(message.texts))
    .then(
      (value) => process.send!({ id: message.id, value }),
      () => process.send!({ id: message.id, error: true }),
    );
});
process.on('disconnect', () => process.exit(0));

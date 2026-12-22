import { availableParallelism } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';

interface Sound {
  samples: Float32Array;
  sampleRate: number;
}
interface Stream {
  acceptWaveform(sound: Sound): void;
}
interface Sherpa {
  OfflineRecognizer: new (config: object) => {
    createStream(): Stream;
    decode(stream: Stream): void;
    getResult(stream: Stream): { text: string };
  };
  OfflineTts: new (config: object) => { generate(input: object): Sound };
  GenerationConfig: new (config: object) => object;
}
type Request = { id: number } & {
  samples: Int16Array;
  rate: number;
  text: string;
  lang: string;
  voice: number;
};

const [task, folder = ''] = process.argv.slice(2);
const file = (name: string) => join(folder, name);
const sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as Sherpa;
const cpu = { numThreads: Math.min(4, availableParallelism()), provider: 'cpu', debug: 0 };

function hearing() {
  const model = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: file('encoder.int8.onnx'),
        decoder: file('decoder.int8.onnx'),
        joiner: file('joiner.int8.onnx'),
      },
      tokens: file('tokens.txt'),
      modelType: 'nemo_transducer',
      ...cpu,
    },
  });
  return ({ samples, rate }: Request) => {
    const stream = model.createStream();
    stream.acceptWaveform({
      samples: Float32Array.from(samples, (value) => value / 32768),
      sampleRate: rate,
    });
    model.decode(stream);
    return model.getResult(stream).text;
  };
}

function speaking() {
  const model = new sherpa.OfflineTts({
    model: {
      supertonic: {
        durationPredictor: file('duration_predictor.int8.onnx'),
        textEncoder: file('text_encoder.int8.onnx'),
        vectorEstimator: file('vector_estimator.int8.onnx'),
        vocoder: file('vocoder.int8.onnx'),
        ttsJson: file('tts.json'),
        unicodeIndexer: file('unicode_indexer.bin'),
        voiceStyle: file('voice.bin'),
      },
      ...cpu,
    },
    maxNumSentences: 1,
  });
  return ({ text, lang, voice }: Request) => {
    const options = { sid: voice, speed: 1 };
    const sound = model.generate({
      text,
      ...options,
      enableExternalBuffer: false,
      generationConfig: new sherpa.GenerationConfig({ ...options, numSteps: 8, extra: { lang } }),
    });
    return {
      samples: Int16Array.from(sound.samples, (value) =>
        Math.round(Math.max(-1, Math.min(1, value)) * 32767),
      ),
      rate: sound.sampleRate,
    };
  };
}

// The runtime went away, so nobody waits for an answer.
process.on('disconnect', () => process.exit(0));
const work: (request: Request) => unknown = task === 'hear' ? hearing() : speaking();
process.on('message', (request: Request) => {
  try {
    process.send?.({ id: request.id, value: work(request) });
  } catch (error) {
    process.send?.({ id: request.id, error: String(error) });
  }
});

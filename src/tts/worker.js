/**
 * Speech tab - synthesis worker.
 *
 * Keeps the UI thread free while Piper phonemises and the ONNX model runs.
 * The model bytes are transferred in (zero-copy) and the resulting Float32
 * PCM is transferred back. One worker = one voice session; switching voices
 * terminates it, which is the simplest way to release the wasm heap.
 */

import * as ort from 'onnxruntime-web/wasm';

ort.env.wasm.wasmPaths = '/ort/';
ort.env.wasm.numThreads = Math.min(3, Math.max(1, (self.navigator && self.navigator.hardwareConcurrency) || 2));

let phonemizer = null;
let phonemeSink = null;
let session = null;
let sessionConfig = null;
let cancelRunId = 0;

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

async function loadPhonemizer() {
  if (phonemizer) return phonemizer;
  // Keep the URL in a variable: Vite must not try to resolve a /public file.
  const url = '/tts/piper_phonemize.js';
  const mod = await import(/* @vite-ignore */ url);
  const factory = mod.default || mod.createPiperPhonemize;
  if (typeof factory !== 'function') throw new Error('Piper phonemizer failed to load');
  phonemizer = await factory({
    print: (line) => {
      if (!phonemeSink) return;
      let data;
      try {
        data = JSON.parse(line);
      } catch {
        return; // status line, not the JSON result
      }
      if (!data || !Array.isArray(data.phoneme_ids)) return;
      const sink = phonemeSink;
      phonemeSink = null;
      clearTimeout(sink.timer);
      sink.resolve(data.phoneme_ids);
    },
    printErr: (line) => console.warn('[piper]', line),
    locateFile: (file) => {
      if (file.endsWith('.wasm')) return '/tts/piper_phonemize.wasm';
      if (file.endsWith('.data')) return '/tts/piper_phonemize.data';
      return file;
    },
  });
  return phonemizer;
}

/**
 * Piper's Emscripten main is designed for one CLI run. It is reused for every
 * sentence here; if a later call refuses, we rebuild the module once.
 */
async function phonemize(text, config) {
  let module = await loadPhonemizer();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          phonemeSink = null;
          reject(new Error('Phonemizer timed out'));
        }, 25000);
        phonemeSink = { resolve, reject, timer };
        try {
          module.callMain([
            '-l',
            config.espeak.voice,
            '--input',
            JSON.stringify([{ text }]),
            '--espeak_data',
            '/espeak-ng-data',
          ]);
        } catch (err) {
          clearTimeout(timer);
          phonemeSink = null;
          reject(err);
        }
      });
    } catch (err) {
      if (attempt === 1) throw err;
      phonemizer = null;
      module = await loadPhonemizer();
    }
  }
  return [];
}

async function loadModel(model, config) {
  if (session) {
    try {
      await session.release();
    } catch {
      /* ignore */
    }
    session = null;
  }
  sessionConfig = config;
  session = await ort.InferenceSession.create(model, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
}

async function runChunk(text, speaker, lengthScale, config) {
  const ids = await phonemize(text, config);
  if (!ids.length) return new Float32Array(0);

  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids, (v) => BigInt(v)), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor(
      'float32',
      Float32Array.from([
        Number(config.inference && config.inference.noise_scale) || 0.667,
        lengthScale,
        Number(config.inference && config.inference.noise_w) || 0.8,
      ]),
      [3]
    ),
  };
  if (Number(config.num_speakers) > 1) {
    feeds.sid = new ort.Tensor('int64', BigInt64Array.from([BigInt(speaker || 0)]), [1]);
  }

  const out = await session.run(feeds);
  const key = out.output ? 'output' : Object.keys(out)[0];
  const tensor = out[key];
  return tensor && tensor.data ? tensor.data : new Float32Array(0);
}

async function handleSpeak(msg) {
  const { runId, chunks, speaker, rate, pauseMs } = msg;
  const config = sessionConfig;
  if (!session || !config) throw new Error('Voice is not loaded yet');
  const sampleRate = Number(config.audio.sample_rate) || 22050;
  const rateClamped = Math.min(2, Math.max(0.5, Number(rate) || 1));
  const lengthScale = 1 / rateClamped;

  const parts = [];
  let total = 0;
  for (let i = 0; i < chunks.length; i++) {
    if (cancelRunId === runId) {
      post({ type: 'cancelled', runId });
      return;
    }
    const pcm = await runChunk(chunks[i], speaker, lengthScale, config);
    if (pcm.length) {
      parts.push(pcm);
      total += pcm.length;
    }
    post({ type: 'progress', runId, done: i + 1, total: chunks.length });
  }

  const gapSamples = Math.round(Math.max(0, Number(pauseMs) || 0) / 1000 * sampleRate);
  const gapCount = Math.max(0, parts.length - 1);
  const out = new Float32Array(total + gapSamples * gapCount);
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    out.set(parts[i], offset);
    offset += parts[i].length;
    if (i < parts.length - 1) {
      offset += gapSamples; // zeros = silence
    }
  }
  post({ type: 'done', runId, pcm: out.buffer, sampleRate, seconds: out.length / sampleRate }, [out.buffer]);
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'load') {
      await loadModel(msg.model, msg.config);
      post({
        type: 'loaded',
        voiceId: msg.voiceId,
        sampleRate: Number(msg.config.audio.sample_rate) || 22050,
        speakers: Number(msg.config.num_speakers) || 1,
      });
      return;
    }
    if (msg.type === 'speak') {
      await handleSpeak(msg);
      return;
    }
    if (msg.type === 'cancel') {
      cancelRunId = msg.runId;
      return;
    }
  } catch (err) {
    post({
      type: 'error',
      runId: msg.runId || 0,
      message: String((err && err.message) || err || 'Synthesis failed'),
    });
  }
};

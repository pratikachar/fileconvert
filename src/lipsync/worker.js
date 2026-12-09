/**
 * Talking Photo - Wav2Lip inference worker.
 *
 * The 145 MB checkpoint and the ONNX wasm heap live here so the UI thread
 * stays responsive while 200+ frames are generated. The face tensor is sent
 * once; the worker computes the mel spectrogram, slices 80x16 chunks exactly
 * like Wav2Lip's inference loop, and posts one 96x96 RGBA frame per message.
 */

import * as ort from 'onnxruntime-web/wasm';
import { melSpectrogram, melChunkStarts, melChunk, WAV2LIP_AUDIO } from './mel.js';

ort.env.wasm.wasmPaths = '/ort/';
ort.env.wasm.numThreads = Math.min(3, Math.max(1, (self.navigator && self.navigator.hardwareConcurrency) || 2));

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

let session = null;
let melName = 'mel';
let vidName = 'vid';
let outName = 'gen';
let cancelRunId = 0;

function pickInputs() {
  const names = session.inputNames || [];
  const meta = session.inputMetadata || {};
  const dimsOf = (name) => {
    const m = (meta && meta[name]) || null;
    return (m && m.dims) || [];
  };
  const mel = names.find((n) => dimsOf(n).includes(80) || /mel/i.test(n));
  const vid = names.find((n) => n !== mel && (dimsOf(n).includes(6) || /vid|face|frame/i.test(n)));
  melName = mel || names[0] || 'mel';
  vidName = vid || names[1] || 'vid';
  outName = (session.outputNames && session.outputNames[0]) || 'gen';
}

async function loadModel(buffer) {
  if (session) {
    try {
      await session.release();
    } catch {
      /* ignore */
    }
    session = null;
  }
  session = await ort.InferenceSession.create(buffer, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  pickInputs();
  post({ type: 'loaded', inputs: session.inputNames, outputs: session.outputNames });
}

async function handleRun(msg) {
  const { runId, pcm, fps, maxFrames } = msg;
  if (!session) throw new Error('Wav2Lip is not loaded yet');
  const face = msg.face instanceof Float32Array ? msg.face : new Float32Array(msg.face);
  const rate = Number(fps) || WAV2LIP_AUDIO.fps;

  const mel = melSpectrogram(pcm);
  if (!mel.frames) throw new Error('The soundtrack is too short');

  const starts = melChunkStarts(mel.frames, rate, WAV2LIP_AUDIO.melStep);
  const total = Math.max(1, Math.min(starts.length, Number(maxFrames) || starts.length));

  post({
    type: 'meta',
    runId,
    total,
    melFrames: mel.frames,
    audioSeconds: pcm.length / WAV2LIP_AUDIO.sampleRate,
  });

  const faceTensor = new ort.Tensor('float32', face, [1, 6, 96, 96]);
  const melData = new Float32Array(WAV2LIP_AUDIO.nMels * WAV2LIP_AUDIO.melStep);
  const melTensor = new ort.Tensor('float32', melData, [1, 1, 80, 16]);

  for (let i = 0; i < total; i++) {
    if (cancelRunId === runId) {
      post({ type: 'cancelled', runId });
      return;
    }
    const chunk = melChunk(mel.data, mel.nMels, mel.frames, starts[i], WAV2LIP_AUDIO.melStep);
    melData.set(chunk);

    const feeds = {};
    feeds[melName] = melTensor;
    feeds[vidName] = faceTensor;
    const out = await session.run(feeds);
    const tensor = out[outName] || out[(session.outputNames && session.outputNames[0]) || 'gen'];
    if (!tensor || !tensor.data) throw new Error('Wav2Lip returned no frames');
    const copy = new Float32Array(tensor.data); // 3 x 96 x 96, BGR 0..1
    post({ type: 'frame', runId, index: i, pred: copy.buffer }, [copy.buffer]);
  }
  post({ type: 'done', runId, frames: total });
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'load') {
      await loadModel(msg.model);
      return;
    }
    if (msg.type === 'run') {
      await handleRun(msg);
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
      message: String((err && err.message) || err || 'Video generation failed'),
    });
  }
};

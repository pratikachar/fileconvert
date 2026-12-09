/**
 * Talking Photo - MP4 muxing through the app's shared FFmpeg singleton.
 *
 * The video is a JPEG image sequence (one frame per generated prediction)
 * plus the 16 kHz WAV soundtrack. libx264 + AAC with +faststart gives a file
 * that plays everywhere, including the preview <video> element.
 */

import { runFFmpeg, fsName } from '../converters/media.js';
import { encodeWav } from '../tts/text.js';

/** Pure FFmpeg argv builder (unit-tested in Node). */
export function buildTalkingVideoArgs({ framePattern, audioName, outName, fps = 25, crf = 20, preset = 'fast' }) {
  return [
    '-framerate', String(fps),
    '-i', framePattern,
    '-i', audioName,
    '-c:v', 'libx264',
    '-preset', preset,
    '-crf', String(crf),
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-movflags', '+faststart',
    '-shortest',
    '-y', outName,
  ];
}

/** File name for one frame, shared by the writer and the `%04d` pattern. */
export function frameName(prefix, index) {
  return `${prefix}${String(index + 1).padStart(4, '0')}.jpg`;
}

/**
 * @param {{frames: Uint8Array[], pcm: Float32Array, fps?: number, onProgress?: function}} o
 * @returns {Promise<Uint8Array>} MP4 bytes
 */
export async function muxTalkingVideo({ frames, pcm, fps = 25, onProgress = () => {} }) {
  if (!frames.length) throw new Error('No video frames were produced');
  const prefix = fsName('frame');
  const audioName = fsName('voice.wav');
  const outName = fsName('talking.mp4');

  const inputs = frames.map((data, i) => ({ name: frameName(prefix, i), data }));
  const wav = new Uint8Array(encodeWav(pcm, 16000));
  inputs.push({ name: audioName, data: wav });

  const [result] = await runFFmpeg({
    args: buildTalkingVideoArgs({
      framePattern: `${prefix}%04d.jpg`,
      audioName,
      outName,
      fps,
    }),
    inputs,
    outputs: [{ name: outName, type: 'video/mp4' }],
    onProgress,
  });
  return result.bytes;
}

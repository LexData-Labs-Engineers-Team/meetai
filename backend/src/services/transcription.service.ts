import fs from 'fs';
import os from 'os';
import path from 'path';
import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import ffmpegStatic from 'ffmpeg-static';
import { pipeline, env as hfEnv } from '@huggingface/transformers';
import {
  liveTranscriptionDtype,
  liveTranscriptionModel,
  lowMemory,
  modelCacheDir,
  transcriptionDtype,
  transcriptionModel,
} from '../config/models.js';
import { unloadSummaryModels } from './summarization.service.js';
import { speechModelReady } from './setup.service.js';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

// Local Whisper (runs on this machine, no API key). Model names are Hugging Face ONNX models,
// chosen in config/models.ts. English uses the small, fast model; Bangla needs the large one.
// "_timestamped" models also give the time of every word, so transcript lines start exactly
// when they are spoken (plain models put the first line at 0:00 even after 20 s of other sound).

// The local Whisper cannot detect the language by itself (it falls back to English), so it is chosen at upload.
export type SpokenLanguage = 'english' | 'bengali';

// Models are downloaded once (by the setup step, see setup.service.ts) into this folder.
hfEnv.cacheDir = modelCacheDir();

// Find an ffmpeg executable: a local build in the project root, then the bundled
// ffmpeg-static binary, then whatever "ffmpeg" is on the PATH.
const getFfmpegPath = (): string => {
  const localFfmpegPath = path.join(process.cwd(), '..', 'ffmpeg-8.0.1-essentials_build', 'bin', 'ffmpeg.exe');
  if (fs.existsSync(localFfmpegPath)) {
    return localFfmpegPath;
  }
  const bundled = ffmpegStatic as unknown as string | null;
  if (bundled && fs.existsSync(bundled)) {
    return bundled;
  }
  return 'ffmpeg';
};

export interface TranscriptSegment {
  start: number; // seconds
  end: number;
  text: string;
}

export interface TranscriptionResult {
  text: string;
  language?: string;
  segments: TranscriptSegment[];
  durationSeconds: number;
}

interface AsrChunk {
  timestamp: [number, number | null];
  text: string;
}

type Transcriber = (
  audio: Float32Array,
  options: Record<string, unknown>
) => Promise<{ text: string; chunks?: AsrChunk[] }>;

// Load each model once and reuse it. Always the CPU by default, even on PCs with a graphics card:
// Whisper writes one word piece at a time, and on DirectML each step goes back and forth to the
// card. Measured on an RTX 4060 + i5-14400: base.en 0.47 s CPU vs 0.9-1.2 s GPU (5 s of sound),
// small 3.5 s vs 11 s (30 s of sound); only the encoder on the GPU was still slower (4.4 s).
// (Summaries do use the graphics card: see summarization.service.ts.)
// Set TRANSCRIPTION_DEVICE=dml to try the GPU anyway; CPU is the fallback.
const transcribers = new Map<string, Promise<Transcriber>>();

// On PCs with little memory the large Bangla model (about 4 GB in RAM) is taken out of memory
// after each video, so the summary model has room. The small English model stays for live text.
const releaseTranscriber = async (model: string, dtype?: string): Promise<void> => {
  const key = `${model}|${dtype ?? ''}`;
  const loaded = transcribers.get(key);
  if (!loaded) return;
  transcribers.delete(key);
  try {
    await ((await loaded) as unknown as { dispose?: () => Promise<unknown> }).dispose?.();
    console.log(`Whisper model ${model} taken out of memory`);
  } catch (error) {
    console.warn('Could not free the Whisper model:', (error as Error).message);
  }
};

// Speech-model threads. By default every thread busy-waits ("spins") for the others; when
// another program holds a core, the rest wait for it. During a recording that made each live run
// take 5-10 s instead of 0.5 s. So threads do not spin, and the live-text model gets a few threads
// (4 measured nearly as fast as all 16). ORT_SPINNING=1 / LIVE_THREADS=n change this.
const SPINNING = process.env.ORT_SPINNING === '1' ? '1' : '0';
const LIVE_THREADS = Number(process.env.LIVE_THREADS) || Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));
const noSpinning = { session: { intra_op: { allow_spinning: SPINNING }, inter_op: { allow_spinning: SPINNING } } };
const sessionOptions = (forLive: boolean) => ({
  ...(forLive ? { intraOpNumThreads: LIVE_THREADS, interOpNumThreads: 1 } : {}),
  extra: noSpinning,
});

const getTranscriber = (model: string, dtype?: string, forLive = false): Promise<Transcriber> => {
  const key = `${model}|${dtype ?? ''}${forLive ? '|live' : ''}`;
  let transcriberPromise = transcribers.get(key);
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      const preferred = process.env.TRANSCRIPTION_DEVICE || 'cpu';
      const devices = preferred === 'cpu' ? ['cpu'] : [preferred, 'cpu'];
      let lastError: unknown;
      for (const device of devices) {
        try {
          console.log(`Loading Whisper model ${model}${dtype ? ` (${dtype})` : ''} on ${device} (first run downloads it)...`);
          const asr = await pipeline('automatic-speech-recognition', model, {
            device: device as any,
            ...(dtype ? { dtype: dtype as any } : {}),
            ...(device === 'cpu' ? { session_options: sessionOptions(forLive) as any } : {}),
          });
          console.log(`Whisper model ready on ${device}`);
          return asr as unknown as Transcriber;
        } catch (error) {
          console.warn(`Could not load Whisper on ${device}:`, (error as Error).message);
          lastError = error;
        }
      }
      throw lastError;
    })();
    transcribers.set(key, transcriberPromise);
    // Allow a retry on the next request if loading failed.
    transcriberPromise.catch(() => transcribers.delete(key));
  }
  return transcriberPromise;
};

// Decode the video's audio track to 16 kHz mono float samples, as Whisper expects.
const extractAudioSamples = async (videoPath: string): Promise<Float32Array> => {
  console.log('Extracting audio from video...');
  const { stdout } = await execFileAsync(
    getFfmpegPath(),
    ['-hide_banner', '-loglevel', 'error', '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'],
    { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 * 1024 }
  );
  const buffer = stdout as Buffer;
  if (buffer.length === 0) {
    throw new Error('The video has no audio track.');
  }
  // Copy into an aligned buffer: Float32Array needs a 4-byte-aligned offset.
  const samples = new Float32Array(buffer.length / 4);
  new Uint8Array(samples.buffer).set(buffer.subarray(0, samples.length * 4));
  console.log(`Audio extracted: ${(samples.length / 16000 / 60).toFixed(1)} minutes`);
  return boostQuietAudio(samples);
};

// Recordings made with the computer volume turned low come out very quiet (Windows lowers
// the recorded sound too), and Whisper then hears nothing. Raise the level so the loudest
// part is near full, up to 30x. Real silence (below about -50 dB) is left alone.
const boostQuietAudio = (samples: Float32Array): Float32Array => {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
  }
  if (peak < 0.003 || peak >= 0.5) return samples;
  const gain = Math.min(0.9 / peak, 30);
  for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  console.log(`Quiet audio raised ${gain.toFixed(1)}x`);
  return samples;
};

const SAMPLE_RATE = 16000;
const round1 = (n: number) => Math.round(n * 10) / 10;

// Whisper chunks -> segments in seconds from the start of the video
const toSegments = (chunks: AsrChunk[], offset: number, maxEnd: number): TranscriptSegment[] =>
  chunks
    .map((chunk) => {
      const start = Math.min(maxEnd, offset + Math.max(0, chunk.timestamp[0] ?? 0));
      const end = chunk.timestamp[1] == null ? maxEnd : Math.min(maxEnd, offset + chunk.timestamp[1]);
      return { start: round1(start), end: round1(Math.max(start, end)), text: chunk.text.trim() };
    })
    .filter((segment) => segment.text.length > 0);

// Whisper's usual inventions on music, noise or the silence at the end
const HALLUCINATION = /^(thank you|thanks for watching|thank you for watching|please subscribe|you|bye)[.!]*$/i;

// Words (each with its own time) -> transcript lines: a line ends at a full stop, ?, ! or a
// pause of more than 1.2 s, and is never longer than about 30 words or 15 seconds.
const wordsToSegments = (words: AsrChunk[], maxEnd: number): TranscriptSegment[] => {
  const segments: TranscriptSegment[] = [];
  let current: { start: number; end: number; text: string; words: number } | null = null;
  const finish = () => {
    if (!current) return;
    const text = current.text.trim();
    const duration = Math.max(0.1, current.end - current.start);
    // e.g. "Thank you." stretched over 10 s of noise
    const invented = HALLUCINATION.test(text) && current.words / duration < 0.5;
    if (text && !invented) segments.push({ start: round1(current.start), end: round1(current.end), text });
    current = null;
  };
  for (const word of words) {
    const start = Math.min(maxEnd, word.timestamp[0] ?? current?.end ?? 0);
    const end = Math.min(maxEnd, Math.max(start, word.timestamp[1] ?? start));
    if (current && (start - current.end > 1.2 || current.words >= 30 || start - current.start > 15)) finish();
    if (!current) current = { start, end, text: '', words: 0 };
    current.text += word.text;
    current.end = end;
    current.words++;
    if (/[.?!।]["'”)\]]?$/.test(word.text.trim()) && current.words >= 3) finish();
  }
  finish();
  return segments;
};

// The quietest 100 ms between two sample positions: a natural pause, so no word is cut.
const quietestPoint = (audio: Float32Array, from: number, to: number): number => {
  const frame = SAMPLE_RATE / 10;
  let best = Math.floor((from + to) / 2);
  let bestEnergy = Infinity;
  for (let i = from; i + frame <= to; i += frame / 2) {
    let energy = 0;
    for (let j = i; j < i + frame; j++) energy += audio[j] * audio[j];
    if (energy < bestEnergy) {
      bestEnergy = energy;
      best = i + frame / 2;
    }
  }
  return best;
};

// Pieces of at most maxSeconds (Whisper hears 30 s at a time), each cut at a pause.
const splitAtPauses = (audio: Float32Array, maxSeconds = 28): Array<[number, number]> => {
  const max = maxSeconds * SAMPLE_RATE;
  const pieces: Array<[number, number]> = [];
  let start = 0;
  while (audio.length - start > max) {
    const cut = quietestPoint(audio, start + Math.floor(max * 0.6), start + max);
    pieces.push([start, cut]);
    start = cut;
  }
  if (audio.length - start > SAMPLE_RATE * 0.3) pieces.push([start, audio.length]);
  return pieces;
};

// Whisper sometimes gets stuck repeating one sound or word ("কাকাকাকা…", "হানিস হানিস হানিস…").
const hasLoop = (text: string) => /(.{1,20}?)\1{4,}/su.test(text);
const collapseRepeats = (text: string) => text.replace(/(.{1,20}?)\1{3,}/gsu, '$1');

// Used for Bangla: each piece is transcribed on its own, so a stuck piece cannot swallow the
// speech after it. A stuck piece is redone in two halves; leftover repeats are collapsed.
const transcribeInPieces = async (
  transcriber: Transcriber,
  audio: Float32Array,
  language: SpokenLanguage,
  onProgress?: (fraction: number) => void
): Promise<TranscriptSegment[]> => {
  const segments: TranscriptSegment[] = [];

  const run = async (start: number, end: number, depth: number): Promise<void> => {
    const output = await transcriber(audio.subarray(start, end), { language, task: 'transcribe', return_timestamps: true });
    const text = output.text ?? '';
    if (hasLoop(text) && depth < 2 && end - start > 6 * SAMPLE_RATE) {
      const length = end - start;
      const cut = quietestPoint(audio, start + Math.floor(length * 0.3), start + Math.floor(length * 0.7));
      await run(start, cut, depth + 1);
      await run(cut, end, depth + 1);
      return;
    }
    const offset = start / SAMPLE_RATE;
    const found = toSegments(output.chunks ?? [], offset, end / SAMPLE_RATE);
    const list = found.length ? found : text.trim() ? [{ start: round1(offset), end: round1(end / SAMPLE_RATE), text }] : [];
    for (const segment of list) {
      const cleaned = collapseRepeats(segment.text).trim();
      if (cleaned) segments.push({ ...segment, text: cleaned });
    }
  };

  // Progress moves during each piece too (estimated from the speed of the pieces before it),
  // so the bar doesn't sit still for a minute on long pieces.
  const pieces = splitAtPauses(audio);
  const totalSeconds = audio.length / SAMPLE_RATE;
  let doneSeconds = 0;
  let workMsPerAudioSecond = 1500; // first guess, replaced by the real speed after the first piece
  const begun = Date.now();
  for (const [start, end] of pieces) {
    const pieceSeconds = (end - start) / SAMPLE_RATE;
    const pieceBegun = Date.now();
    const creep = onProgress
      ? setInterval(() => {
          const share = Math.min(0.9, (Date.now() - pieceBegun) / (pieceSeconds * workMsPerAudioSecond));
          onProgress((doneSeconds + pieceSeconds * share) / totalSeconds);
        }, 2000)
      : null;
    try {
      await run(start, end, 0);
    } finally {
      if (creep) clearInterval(creep);
    }
    doneSeconds += pieceSeconds;
    workMsPerAudioSecond = (Date.now() - begun) / doneSeconds;
    onProgress?.(doneSeconds / totalSeconds);
  }
  return segments;
};

export const convertVideoToMp4 = async (inputPath: string): Promise<string> => {
  const ext = path.extname(inputPath).toLowerCase();
  if (ext === '.mp4') {
    return inputPath; // Already MP4
  }

  // Screen recordings (WebM) play directly in the app; they only lack the index that makes the
  // video seekable. Copying them into a new WebM adds it in seconds, instead of minutes of re-encoding.
  if (ext === '.webm') {
    if (/\.seekable\.webm$/i.test(inputPath)) return inputPath; // done before (resumed video)
    const fixedPath = inputPath.replace(/\.webm$/i, '.seekable.webm');
    try {
      await execFileAsync(getFfmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', inputPath, '-c', 'copy', '-y', fixedPath]);
      console.log('WebM made seekable:', fixedPath);
      return fixedPath;
    } catch (error: any) {
      console.warn('Could not copy the WebM, converting to MP4 instead:', error.message);
    }
  }

  const outputPath = inputPath.replace(ext, '.mp4');

  try {
    console.log(`Converting ${ext} video to MP4...`);

    // Convert to compatible MP4 (H.264 + AAC)
    const command = `"${getFfmpegPath()}" -i "${inputPath}" -c:v libx264 -preset fast -crf 23 -c:a aac -b:a 128k -movflags +faststart "${outputPath}" -y`;

    await execAsync(command);
    console.log('Conversion complete. New file:', outputPath);

    return outputPath;
  } catch (error: any) {
    console.error('Video conversion error:', error);
    throw new Error(`Failed to convert video: ${error.message}`);
  }
};

// onProgress gets 0-1. Bangla reports real progress (pieces done); English runs as one job,
// so its progress is estimated from the audio length (about 0.25 s of work per second of audio).
export const transcribeVideo = async (
  videoPath: string,
  spokenLanguage: SpokenLanguage = 'english',
  onProgress?: (fraction: number) => void
): Promise<TranscriptionResult> => {
  fullJobs++;
  const model = transcriptionModel(spokenLanguage);
  const dtype = transcriptionDtype(spokenLanguage);
  try {
    await liveQueue; // let a live piece that is already running finish; waiting ones are skipped
    // Small PCs: the summary model from the previous video must leave memory first
    if (lowMemory) await unloadSummaryModels();
    console.log(`Starting ${spokenLanguage} transcription with ${model} for:`, videoPath);
    const started = Date.now();

    const [audio, transcriber] = await Promise.all([
      extractAudioSamples(videoPath),
      getTranscriber(model, dtype),
    ]);
    const durationSeconds = Math.round(audio.length / 16000);
    const language = spokenLanguage;

    let segments: TranscriptSegment[];
    if (spokenLanguage === 'english') {
      const wordTimes = model.includes('_timestamped');
      const expectedMs = Math.max(10_000, durationSeconds * (wordTimes ? 600 : 250));
      const begun = Date.now();
      const estimate = onProgress
        ? setInterval(() => onProgress(Math.min(0.95, (Date.now() - begun) / expectedMs)), 2000)
        : null;
      // Timestamps are required: without them the 30-second pieces are merged by text
      // overlap, which dropped about a quarter of the speech in testing.
      const run = (timestamps: true | 'word') =>
        transcriber(audio, {
          chunk_length_s: 30,
          stride_length_s: 5,
          language: spokenLanguage,
          task: 'transcribe',
          return_timestamps: timestamps,
        });
      try {
        if (wordTimes) {
          try {
            segments = wordsToSegments((await run('word')).chunks ?? [], durationSeconds);
          } catch (error: any) {
            console.warn('Word times not available, using line times:', error.message);
            segments = toSegments((await run(true)).chunks ?? [], 0, durationSeconds);
          }
        } else {
          const output = await run(true);
          segments = toSegments(output.chunks ?? [], 0, durationSeconds);
          if (!segments.length && output.text.trim()) {
            segments = [{ start: 0, end: durationSeconds, text: output.text.trim() }];
          }
        }
      } finally {
        if (estimate) clearInterval(estimate);
      }
      onProgress?.(1);
    } else {
      segments = await transcribeInPieces(transcriber, audio, spokenLanguage, onProgress);
    }

    const text = segments.map((s) => s.text).join(' ').trim();

    console.log(
      `Transcription done in ${((Date.now() - started) / 1000).toFixed(0)}s ` +
        `(${text.split(/\s+/).length} words, ${segments.length} segments, ${durationSeconds}s of audio)`
    );
    if (!text) {
      throw new Error('No speech was recognized in the video.');
    }

    return { text, language, segments, durationSeconds };
  } catch (error: any) {
    console.error('Transcription error:', error);
    throw new Error(`Failed to transcribe video: ${error.message}`);
  } finally {
    fullJobs--;
    // Small PCs: free the large Bangla model before the summary model loads
    if (lowMemory && spokenLanguage !== 'english') await releaseTranscriber(model, dtype);
  }
};

// Live transcript while screen recording. The page keeps the sound that is not written down yet
// (raw 16 kHz samples) and sends all of it about once a second: the answer is draft text that
// replaces the last draft. At a pause it asks for the final lines, and starts over after them.
// Requests are done one at a time, so they don't fight over the CPU. This is only a preview:
// after recording stops, the whole recording is transcribed again properly.
let liveQueue: Promise<unknown> = Promise.resolve();

// Full transcriptions running now. Live text pauses while one runs, so the two never share the
// CPU (that made a 1-minute Bangla recording take 5 minutes).
let fullJobs = 0;

export class LiveBusyError extends Error {}
const liveBusyMessage = 'Live text is paused while a video is being processed.';

const isSilent = (audio: Float32Array): boolean => {
  let sum = 0;
  for (let i = 0; i < audio.length; i++) sum += audio[i] * audio[i];
  return Math.sqrt(sum / Math.max(1, audio.length)) < 0.003; // Whisper invents "Thank you." on silence
};

// The fast live model once it is downloaded; until then (a new PC) the normal one. A separate
// live model gets the live thread settings; the big Bangla model is shared with full
// transcription (two copies would not fit in memory).
const liveTranscriber = (language: SpokenLanguage): { model: string; load: () => Promise<Transcriber> } => {
  const model = liveTranscriptionModel(language);
  if (model !== transcriptionModel(language) && speechModelReady(model)) {
    return { model, load: () => getTranscriber(model, liveTranscriptionDtype(language), true) };
  }
  const normal = transcriptionModel(language);
  return { model: normal, load: () => getTranscriber(normal, transcriptionDtype(language)) };
};

// English-only models (".en") refuse a language or task setting
const languageOptions = (model: string, language: SpokenLanguage) =>
  /\.en$/.test(model) ? {} : { language, task: 'transcribe' };

// Called when recording starts: loads the speech model and runs it once on one second of
// silence (the first run of a model is always slow), so the first live words come back quickly.
// Only one word is asked for: on silence Whisper otherwise writes made-up text for ~18 s.
export const warmUpLive = (spokenLanguage: SpokenLanguage): Promise<void> => {
  const job = liveQueue.then(async () => {
    if (fullJobs > 0) return; // a video is being processed; live text is paused anyway
    const started = Date.now();
    const { model, load } = liveTranscriber(spokenLanguage);
    const transcriber = await load();
    await transcriber(new Float32Array(SAMPLE_RATE), { ...languageOptions(model, spokenLanguage), max_new_tokens: 1 });
    console.log(`Live text ready (${spokenLanguage}, ${model}) in ${Date.now() - started} ms`);
  });
  liveQueue = job.catch(() => undefined);
  return job;
};

export interface LiveResult {
  text: string; // draft: everything heard in this audio
  segments: TranscriptSegment[]; // final only: timed lines, in seconds from the recording start
}

/**
 * Live text for raw 16 kHz mono audio that starts offsetSeconds into the recording.
 * Draft (final = false): just the text, as fast as possible. Final: timed lines.
 */
export const transcribeLiveAudio = (
  audio: Float32Array,
  spokenLanguage: SpokenLanguage,
  offsetSeconds: number,
  final: boolean
): Promise<LiveResult> => {
  const run = async (): Promise<LiveResult> => {
    boostQuietAudio(audio);
    if (audio.length < SAMPLE_RATE * 0.3 || isSilent(audio)) return { text: '', segments: [] };
    const { model, load } = liveTranscriber(spokenLanguage);
    const transcriber = await load();
    if (fullJobs > 0) throw new LiveBusyError(liveBusyMessage);
    const seconds = audio.length / SAMPLE_RATE;
    // A limit on the words (Bangla script needs more tokens per word), so a stuck run that writes
    // the same sound again and again ends quickly: without it one Bangla piece took 4 minutes,
    // and the full transcript after Stop waits for it.
    const perSecond = spokenLanguage === 'english' ? 8 : 15;
    const output = await transcriber(audio, {
      ...languageOptions(model, spokenLanguage),
      ...(final ? { return_timestamps: true } : {}),
      max_new_tokens: Math.min(250, Math.round(20 + seconds * perSecond)),
    });
    const text = collapseRepeats(output.text ?? '').trim();
    if (HALLUCINATION.test(text)) return { text: '', segments: [] };
    if (!final) return { text, segments: [] };
    let segments = toSegments(output.chunks ?? [], 0, seconds).map((s) => ({ ...s, text: collapseRepeats(s.text) }));
    if (!segments.length && text) segments = [{ start: 0, end: round1(seconds), text }];
    segments = segments.filter((s) => s.text && !HALLUCINATION.test(s.text));
    return {
      text: segments.map((s) => s.text).join(' '),
      segments: segments.map((s) => ({ ...s, start: round1(s.start + offsetSeconds), end: round1(s.end + offsetSeconds) })),
    };
  };

  const queued = Date.now();
  const job = liveQueue.then(async (): Promise<LiveResult> => {
    if (fullJobs > 0) throw new LiveBusyError(liveBusyMessage);
    const begun = Date.now();
    try {
      return await run();
    } finally {
      // Normally well under a second; note it when not, to find out why
      const ms = Date.now() - queued;
      if (ms > 2500) {
        const sound = (audio.length / SAMPLE_RATE).toFixed(1);
        console.log(`Live text slow: ${ms} ms (waited ${begun - queued} ms) for ${sound} s of sound`);
      }
    }
  });
  liveQueue = job.catch(() => undefined);
  return job;
};

export const cleanTranscript = (rawTranscript: string): string => {
  let cleaned = rawTranscript;

  // Remove excessive whitespace
  cleaned = cleaned.replace(/\s+/g, ' ').trim();

  // Remove common filler words
  cleaned = cleaned.replace(/\buh+\b/gi, '');
  cleaned = cleaned.replace(/\bum+\b/gi, '');
  cleaned = cleaned.replace(/\ber+\b/gi, '');
  cleaned = cleaned.replace(/\blike\b/gi, '');

  // Capitalize sentences
  cleaned = cleaned.replace(/(^\w|\.\s+\w)/g, (letter) => letter.toUpperCase());

  // Remove duplicate sentences
  const sentences = cleaned.split(/\.\s+/);
  const uniqueSentences = [...new Set(sentences)];
  cleaned = uniqueSentences.join('. ');

  return cleaned;
};

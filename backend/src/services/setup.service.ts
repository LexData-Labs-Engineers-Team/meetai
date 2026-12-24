// First-run setup: makes sure every AI model this PC needs is on disk, and downloads what is
// missing (speech models from Hugging Face, summary models through Ollama). English models come
// first, so the app can be used while the Bangla ones are still downloading.
import fs from 'fs';
import path from 'path';
import {
  liveTranscriptionDtype,
  liveTranscriptionModel,
  lowMemory,
  modelCacheDir,
  ollamaUrl,
  ramGb,
  summaryModel,
  transcriptionDtype,
  transcriptionModel,
  type ModelLanguage,
} from '../config/models.js';

type ItemStatus = 'checking' | 'ready' | 'waiting' | 'downloading' | 'failed';

export interface SetupItem {
  id: string;
  language: ModelLanguage;
  kind: 'speech' | 'summary';
  model: string;
  dtype?: string; // speech models: weight format (unset = full fp32)
  optional?: boolean; // nice to have (faster live text); the app does not wait for it
  label: string;
  status: ItemStatus;
  doneBytes: number;
  totalBytes: number; // 0 while unknown
  error?: string;
}

// Approximate download sizes, shown before the real size is known
const KNOWN_SIZES: Record<string, number> = {
  'qwen2.5:3b': 1.9e9,
  'qwen2.5:7b': 4.7e9,
  'gemma3:4b': 3.3e9,
  'gemma3:12b': 8.1e9,
  'onnx-community/whisper-small_timestamped': 0.95e9,
  'onnx-community/whisper-large-v3-turbo': 3.2e9,
  'onnx-community/whisper-base.en': 0.29e9,
};

const items: SetupItem[] = [];
const seen = new Set<string>();
const add = (
  language: ModelLanguage,
  kind: SetupItem['kind'],
  model: string,
  options: { dtype?: string; optional?: boolean; what?: string } = {}
) => {
  const key = `${kind}|${model}`;
  if (seen.has(key)) return; // e.g. the same summary model for both languages
  seen.add(key);
  const what = options.what ?? (kind === 'speech' ? 'Speech-to-text' : 'Summary writer');
  items.push({
    id: key,
    language,
    kind,
    model,
    dtype: options.dtype,
    optional: options.optional,
    label: `${what} (${language === 'english' ? 'English' : 'Bangla'})`,
    status: 'checking',
    doneBytes: 0,
    totalBytes: KNOWN_SIZES[model] ?? 0,
  });
};
add('english', 'speech', transcriptionModel('english'), { dtype: transcriptionDtype('english') });
add('english', 'summary', summaryModel('english'));
add('english', 'speech', liveTranscriptionModel('english'), {
  dtype: liveTranscriptionDtype('english'),
  optional: true,
  what: 'Fast live text',
});
add('bengali', 'speech', transcriptionModel('bengali'), { dtype: transcriptionDtype('bengali') });
add('bengali', 'summary', summaryModel('bengali'));

// ---------- speech models (Hugging Face files) ----------

// File-name ending for each weight format, as transformers.js names them
const DTYPE_SUFFIX: Record<string, string> = {
  fp32: '',
  fp16: '_fp16',
  q8: '_quantized',
  int8: '_int8',
  uint8: '_uint8',
  q4: '_q4',
  q4f16: '_q4f16',
  bnb4: '_bnb4',
};

const SPEECH_SETTINGS_FILES = [
  'config.json',
  'generation_config.json',
  'preprocessor_config.json',
  'tokenizer.json',
  'tokenizer_config.json',
];

const speechDtype = (item: SetupItem) => item.dtype ?? 'fp32';
const weightFiles = (item: SetupItem) => {
  const suffix = DTYPE_SUFFIX[speechDtype(item)] ?? '';
  return [`onnx/encoder_model${suffix}.onnx`, `onnx/decoder_model_merged${suffix}.onnx`];
};
const localPath = (model: string, file: string) => path.join(modelCacheDir(), model, ...file.split('/'));
const fileSize = (file: string) => (fs.existsSync(file) ? fs.statSync(file).size : -1);

// On disk already? (also true for a models folder copied from another PC)
const speechModelPresent = (item: SetupItem): boolean => {
  if (SPEECH_SETTINGS_FILES.some((f) => fileSize(localPath(item.model, f)) <= 0)) return false;
  return weightFiles(item).every((f) => {
    const size = fileSize(localPath(item.model, f));
    if (size <= 0) return false;
    // A tiny .onnx file means the weights are in a separate "_data" file next to it
    return size > 10e6 || fileSize(localPath(item.model, `${f}_data`)) > 0;
  });
};

const HF = 'https://huggingface.co';

const downloadFile = async (url: string, target: string, onBytes: (n: number) => void): Promise<void> => {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const partial = `${target}.part`;
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}) for ${url}`);
  const out = fs.createWriteStream(partial);
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (!out.write(chunk)) await new Promise<void>((resolve) => out.once('drain', () => resolve()));
      onBytes(chunk.length);
    }
    await new Promise<void>((resolve, reject) => out.end((error?: Error | null) => (error ? reject(error) : resolve())));
  } catch (error) {
    out.destroy();
    fs.rmSync(partial, { force: true });
    throw error;
  }
  fs.renameSync(partial, target);
};

const downloadSpeechModel = async (item: SetupItem): Promise<void> => {
  // The file list (with sizes) tells which weight files exist, including separate "_data" files.
  const info = await fetchJson(`${HF}/api/models/${item.model}?blobs=true`);
  const available = new Map<string, number>(
    ((info.siblings ?? []) as Array<{ rfilename: string; size?: number }>).map((s) => [s.rfilename, s.size ?? 0])
  );
  const wanted = [...SPEECH_SETTINGS_FILES, ...weightFiles(item)].flatMap((file) =>
    [...available.keys()].filter((name) => name === file || name.startsWith(`${file}_data`))
  );
  for (const required of weightFiles(item)) {
    if (!available.has(required)) throw new Error(`${item.model} has no ${required}`);
  }
  item.totalBytes = wanted.reduce((sum, file) => sum + (available.get(file) ?? 0), 0);
  item.doneBytes = 0;
  for (const file of wanted) {
    const target = localPath(item.model, file);
    const expected = available.get(file) ?? 0;
    if (expected > 0 && fileSize(target) === expected) {
      item.doneBytes += expected; // already downloaded earlier
      continue;
    }
    await downloadFile(`${HF}/${item.model}/resolve/main/${file}`, target, (n) => (item.doneBytes += n));
  }
};

// ---------- summary models (Ollama) ----------

const fetchJson = async (url: string, init?: RequestInit): Promise<any> => {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return response.json();
};

const installedOllamaModels = async (): Promise<Set<string>> => {
  const tags = await fetchJson(`${ollamaUrl()}/api/tags`);
  const names = new Set<string>();
  for (const m of tags.models ?? []) {
    names.add(m.name);
    names.add(String(m.name).replace(/:latest$/, ''));
  }
  return names;
};

const pullOllamaModel = async (item: SetupItem): Promise<void> => {
  const response = await fetch(`${ollamaUrl()}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: item.model, stream: true }),
  });
  if (!response.ok || !response.body) throw new Error(`The AI engine could not download ${item.model} (${response.status})`);
  // One JSON line per update; each file ("digest") reports its own total and progress
  const layers = new Map<string, { total: number; completed: number }>();
  const decoder = new TextDecoder();
  let pending = '';
  const handle = (line: string) => {
    if (!line.trim()) return;
    const update = JSON.parse(line);
    if (update.error) throw new Error(update.error);
    if (update.digest && update.total) {
      layers.set(update.digest, { total: update.total, completed: update.completed ?? 0 });
      const all = [...layers.values()];
      item.totalBytes = Math.max(item.totalBytes, all.reduce((s, l) => s + l.total, 0));
      item.doneBytes = all.reduce((s, l) => s + l.completed, 0);
    }
  };
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    lines.forEach(handle);
  }
  handle(pending);
};

// ---------- running the setup ----------

let running: Promise<void> | null = null;
let generalError: string | null = null;

const neededBytes = () =>
  items.filter((i) => i.status !== 'ready').reduce((sum, i) => sum + Math.max(0, i.totalBytes - i.doneBytes), 0);

const freeDiskBytes = (): number | null => {
  try {
    fs.mkdirSync(modelCacheDir(), { recursive: true });
    const stats = fs.statfsSync(modelCacheDir());
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
};

const check = async (): Promise<void> => {
  let ollamaModels: Set<string> | null = null;
  try {
    ollamaModels = await installedOllamaModels();
  } catch (error) {
    generalError = 'The AI engine (Ollama) is not running. Close MeetingMind and open it again.';
  }
  for (const item of items) {
    if (item.kind === 'speech') {
      item.status = speechModelPresent(item) ? 'ready' : 'waiting';
    } else if (ollamaModels) {
      item.status = ollamaModels.has(item.model) ? 'ready' : 'waiting';
    } else {
      item.status = 'failed';
      item.error = generalError ?? undefined;
    }
    if (item.status === 'ready' && item.totalBytes) item.doneBytes = item.totalBytes;
  }
};

const run = async (): Promise<void> => {
  generalError = null;
  await check();
  const free = freeDiskBytes();
  const needed = neededBytes();
  if (free !== null && needed > 0 && free < needed + 1e9) {
    generalError =
      `Not enough free disk space: the AI models need about ${(needed / 1e9).toFixed(1)} GB, ` +
      `but only ${(free / 1e9).toFixed(1)} GB is free. Free some space and open MeetingMind again.`;
    items.filter((i) => i.status === 'waiting').forEach((i) => ((i.status = 'failed'), (i.error = generalError!)));
    return;
  }
  // English first, so the app is usable sooner; then the fast live-text model; then Bangla
  const rank = (i: SetupItem) => (i.language !== 'english' ? 2 : i.optional ? 1 : 0);
  const order = [...items].sort((a, b) => rank(a) - rank(b));
  for (const item of order) {
    if (item.status !== 'waiting') continue;
    item.status = 'downloading';
    item.error = undefined;
    console.log(`Setup: downloading ${item.model}...`);
    try {
      if (item.kind === 'speech') await downloadSpeechModel(item);
      else await pullOllamaModel(item);
      item.status = 'ready';
      item.doneBytes = item.totalBytes;
      console.log(`Setup: ${item.model} ready`);
    } catch (error: any) {
      item.status = 'failed';
      item.error = `Download failed: ${error.message}. Check the internet connection, then press Try again.`;
      console.error(`Setup: ${item.model} failed:`, error.message);
    }
  }
};

/** Checks the models and downloads missing ones. Calling it again retries failed downloads. */
export const startSetup = (): Promise<void> => {
  if (!running) {
    running = run().finally(() => (running = null));
  }
  return running;
};

const languageReady = (language: ModelLanguage) =>
  items.filter((i) => i.language === language && !i.optional).every((i) => i.status === 'ready');

/** Is this speech model on disk and checked? (e.g. the fast live-text model) */
export const speechModelReady = (model: string): boolean =>
  items.some((i) => i.kind === 'speech' && i.model === model && i.status === 'ready');

export const getSetupStatus = () => ({
  ready: { english: languageReady('english'), bengali: languageReady('bengali') },
  busy: running !== null,
  error: generalError,
  ramGb: Math.round(ramGb),
  smallPc: lowMemory,
  items,
});

/** Waits until the models for this language are downloaded (they may still be downloading). */
export const waitForModels = async (language: ModelLanguage): Promise<void> => {
  for (;;) {
    if (languageReady(language)) return;
    const mine = items.filter((i) => i.language === language && !i.optional);
    if (!running) {
      const failed = mine.find((i) => i.status === 'failed');
      if (failed) throw new Error(failed.error || `The ${failed.label} model is not downloaded.`);
      await startSetup(); // not started yet, or new models are needed
      continue;
    }
    await running;
  }
};

export const modelsReady = (language: ModelLanguage) => languageReady(language);

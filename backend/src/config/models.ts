// Which AI models this computer uses. The defaults depend on how much memory (RAM) the PC has,
// so the app also runs on 8 GB PCs. Any model can still be chosen in .env.
import os from 'os';
import path from 'path';

export type ModelLanguage = 'english' | 'bengali';

// MEETINGMIND_RAM_GB pretends the PC has that much memory (for testing the small-PC setup).
export const ramGb = Number(process.env.MEETINGMIND_RAM_GB) || os.totalmem() / 1024 ** 3;

// Below about 15 GB (8 and 12 GB PCs) the big Bangla summary model does not fit, and models
// are taken out of memory after use so speech-to-text and the summary never sit in RAM together.
export const lowMemory = process.env.LOW_MEMORY ? process.env.LOW_MEMORY === '1' : ramGb < 15;

const fromEnv = (name: string, ignore: string[] = []): string | undefined => {
  const value = process.env[name]?.trim();
  return value && !ignore.includes(value) ? value : undefined;
};

// Speech-to-text (Hugging Face Whisper ONNX models). "_timestamped" gives the time of every word.
// Bangla needs the large multilingual model on every PC: smaller ones write very poor Bangla.
export const transcriptionModel = (language: ModelLanguage): string =>
  language === 'english'
    ? fromEnv('TRANSCRIPTION_MODEL', ['whisper-1']) ?? 'onnx-community/whisper-small_timestamped'
    : fromEnv('TRANSCRIPTION_MODEL_MULTILINGUAL') ?? 'onnx-community/whisper-large-v3-turbo';

// Weight format: unset = full model (fp32). "q8" is smaller but measured much slower on the CPU.
export const transcriptionDtype = (language: ModelLanguage): string | undefined =>
  fromEnv(language === 'english' ? 'TRANSCRIPTION_DTYPE' : 'TRANSCRIPTION_DTYPE_MULTILINGUAL');

// Live text while screen recording. English uses a small English-only model: one run takes
// about 0.5 s on a CPU (whisper-small: 1.3 s), so words show up about a second after they are
// said. Bangla has no small model that writes good Bangla, so it uses the normal one.
export const liveTranscriptionModel = (language: ModelLanguage): string =>
  language === 'english'
    ? fromEnv('LIVE_TRANSCRIPTION_MODEL') ?? 'onnx-community/whisper-base.en'
    : transcriptionModel(language);

export const liveTranscriptionDtype = (language: ModelLanguage): string | undefined =>
  language === 'english' ? fromEnv('LIVE_TRANSCRIPTION_DTYPE') : transcriptionDtype(language);

// Summaries (Ollama models). gemma3 writes Bangla much better than qwen2.5.
//   English: qwen2.5:7b needs about 5 GB of RAM; qwen2.5:3b about 2.5 GB.
//   Bangla:  gemma3:12b needs about 9 GB;        gemma3:4b about 4 GB.
export const summaryModel = (language: ModelLanguage): string =>
  language === 'english'
    ? fromEnv('SUMMARY_MODEL', ['llama-3.3-70b-versatile']) ?? (ramGb >= 11 ? 'qwen2.5:7b' : 'qwen2.5:3b')
    : fromEnv('SUMMARY_MODEL_BANGLA') ?? (ramGb >= 15 ? 'gemma3:12b' : 'gemma3:4b');

// Speech models are kept in ./models (the backend folder in development,
// %APPDATA%\MeetingMind in the desktop app).
export const modelCacheDir = (): string => process.env.MODEL_CACHE_DIR || path.join(process.cwd(), 'models');

export const ollamaUrl =(): string => (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');

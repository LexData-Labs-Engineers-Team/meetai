// Summaries come from a local model served by Ollama (https://ollama.com), so no API key is needed.
// The models are chosen in config/models.ts (smaller ones on PCs with little memory).
import { lowMemory, ollamaUrl, summaryModel } from '../config/models.js';

export type SummaryLanguage = 'english' | 'bengali';

// Small PCs: take the summary models out of memory, so speech-to-text has room.
export const unloadSummaryModels = async (): Promise<void> => {
  const models = [...new Set([summaryModel('english'), summaryModel('bengali')])];
  await Promise.all(
    models.map((model) =>
      fetch(`${ollamaUrl()}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, keep_alive: 0 }),
      })
        .then((res) => res.body?.cancel())
        .catch(() => undefined)
    )
  );
};

export interface TimedSegment {
  start: number; // seconds
  end: number;
  text: string;
}

export interface SummaryResult {
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  topics: string[];
  participants?: string[];
  sentiment?: 'positive' | 'neutral' | 'negative';
  // Times are seconds from the start of the video (null when the model gave none)
  chapters: { start: number; title: string; description: string }[];
  timedActionItems: { time: number | null; description: string; assignee?: string }[];
  keyQuestions: { time: number | null; question: string; answer?: string }[];
}

const SYSTEM_PROMPT =
  'You are an expert meeting analyst who writes clear, professional meeting notes. Always respond with valid JSON. Summaries cover everything that was discussed from start to end, organized by topic, never as a line-by-line retelling. Only use timestamps that appear in the transcript.';

const formatTime = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

// "1:05", "01:02:03" or a number of seconds -> seconds; null if unusable
const parseTime = (value: unknown, maxSeconds: number): number | null => {
  let seconds: number | null = null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    seconds = value;
  } else if (typeof value === 'string') {
    // Bengali digits (০-৯) -> 0-9, in case the model used them
    const western = value.replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09e6));
    const parts = western.trim().replace(/^\[|\]$/g, '').split(':').map(Number);
    if (parts.length >= 1 && parts.length <= 3 && parts.every((p) => Number.isFinite(p) && p >= 0)) {
      seconds = parts.reduce((total, part) => total * 60 + part, 0);
    }
  }
  if (seconds === null || seconds < 0) return null;
  return maxSeconds > 0 ? Math.min(Math.round(seconds), maxSeconds) : Math.round(seconds);
};

// Lines that are clearly video/channel promotion, not part of the conversation.
// Kept narrow on purpose so real meeting talk (e.g. "customers subscribe to the plan") is never removed.
const PROMO_PATTERN =
  /subscrib\w*\s+(to\s+)?(our|my|the)\s+channel|\bthumbs up\b|\blike and (share|subscribe)\b|please (like|subscribe|share)|give (it|us|this video) a like|thanks? (you )?for watching|share (them|it|this video) with your friends|support us|consider subscribing|hit the bell|if you (enjoy|enjoyed) (watching|our videos|this video)|making (these|our) videos|share our content/i;

export const isPromoLine = (line: string) => PROMO_PATTERN.test(line);

// The transcript is split into consecutive parts by time, and the summary gets sentences for
// every part, so no part of the recording can be left out of the summary.
interface TranscriptPart {
  from: number;
  to: number;
  lines: string[];
}

const splitIntoParts = (transcript: string, segments: TimedSegment[], durationSeconds: number): TranscriptPart[] => {
  const lines = segments.filter((s) => !isPromoLine(s.text));
  if (!lines.length) {
    return [{ from: 0, to: durationSeconds, lines: [transcript] }];
  }
  const total = Math.max(durationSeconds, lines[lines.length - 1].end, 1);
  const partCount = Math.min(12, Math.max(3, Math.ceil(total / 45)));
  const partLength = total / partCount;
  const parts: TranscriptPart[] = [];
  for (const line of lines) {
    const index = Math.min(partCount - 1, Math.floor(line.start / partLength));
    let part = parts[parts.length - 1];
    if (!part || index > Math.floor(part.from / partLength)) {
      part = { from: line.start, to: line.end, lines: [] };
      parts.push(part);
    }
    part.lines.push(`[${formatTime(line.start)}] ${line.text.trim()}`);
    part.to = Math.max(part.to, line.end);
  }
  return parts;
};

const buildTranscriptBlock = (parts: TranscriptPart[]) =>
  parts
    .map((part, i) => `=== PART ${i + 1} (${formatTime(part.from)} - ${formatTime(part.to)}) ===\n${part.lines.join('\n')}`)
    .join('\n\n');

const buildPrompt = (parts: TranscriptPart[], durationSeconds: number, timed: boolean) => {
  const sentences = durationSeconds > 20 * 60 ? '2-4 sentences' : '1-3 sentences';
  return `You are writing professional meeting notes for someone who did not attend. Read the transcript below and produce the notes described.
The transcript is divided into ${parts.length} consecutive PARTS.${timed ? ` Each line starts with [minutes:seconds], the time it was said in the ${formatTime(durationSeconds)} recording.` : ''}

Transcript:
"""
${buildTranscriptBlock(parts)}
"""

Produce:
1. "overview": 1-2 sentences on what the meeting or conversation was about and who took part.
2. "parts": exactly ${parts.length} entries, one for each PART above, in order: { "part": number, "summary": string }.
   - Each summary is ${sentences} covering what was said or done in that part, with the concrete details that were clearly said: names, places, plans, times of day, numbers and decisions (who is going where, what was agreed).
   - Summarize, do not quote or retell line by line. Joined together, the entries must read as one flowing summary, so do not repeat the overview and do not start entries with "In this part".
   - Every part must be covered, including the last one.
3. "outcome": 1 sentence on the result: decisions, agreements or plans. It must add something new and not repeat the last part.
   - Write the overview, parts and outcome in plain, confident, professional prose with no times or timestamps. Do not hedge with words like "probably", "likely" or "it seems"; if something is unclear, leave it out.
4. "keyPoints": 3-8 short, complete statements of the most important facts, decisions or outcomes. No times.
5. "chapters": split the WHOLE recording, from start to end, into 3-8 consecutive sections in time order. Each has the time it starts (copied from the transcript), a short title and a 1-2 sentence description. A chapter's time must be the time of the FIRST line where its subject begins (for example, the line where a new person is first mentioned or arrives), not a later line. This is the only place where the order of events is described.
6. "actionItems": tasks, plans or follow-ups, with the person responsible if mentioned, each with the time it was said.
7. "keyQuestions": important questions asked, each with the time it was asked and the answer given (if any).
8. "topics": 3-6 main topics, a few words each.
9. "sentiment": overall tone (positive, neutral, or negative).
10. "participants": people taking part, by name if names are used.

Every "time" must be a [minutes:seconds] value that appears in the transcript, written without brackets, like "1:05".

ACCURACY RULES (follow strictly):
- Use ONLY what is actually said in the transcript. Never invent people, facts, decisions, tasks or topics.
- Ignore channel or video promotion that is not part of the conversation, such as "like and share", "subscribe to our channel", "thanks for watching", sponsor messages or intros/outros. Do NOT describe them as something the participants discussed, and do NOT make them chapters, topics, key points or action items.
- If the recording repeats earlier lines (for example a "useful phrases" review), do not treat the repeat as new discussion.
- A narrator describing the scene is not a participant.
- If there are no action items or no questions, return an empty list instead of inventing them.
- Be careful with names: the name someone is called by belongs to the person being spoken to. If you are not sure who said or did something, describe it without naming a person.
- Do not guess the meaning of unclear or garbled words, and do not add opinions (for example good or bad) that were not said.

OUTPUT LANGUAGE: Write every text value in English, even if the transcript is in another language (for example Bangla). Write names as they are spoken.

Format your response as JSON with exactly this structure:
{
  "overview": "string",
  "parts": [{ "part": 1, "summary": "string" }],
  "outcome": "string",
  "keyPoints": ["string"],
  "chapters": [{ "time": "m:ss", "title": "string", "description": "string" }],
  "actionItems": [{ "time": "m:ss", "description": "string", "assignee": "string or empty" }],
  "keyQuestions": [{ "time": "m:ss", "question": "string", "answer": "string or empty" }],
  "topics": ["string"],
  "participants": ["string"],
  "sentiment": "positive|neutral|negative"
}`;
};

// Joins the overview, the per-part sentences and the outcome into evenly sized paragraphs
// (about three parts each); the outcome closes the last paragraph.
const composeSummary = (overview: string, partSummaries: string[], outcome: string): string => {
  const paragraphCount = Math.max(1, Math.ceil(partSummaries.length / 3));
  const perParagraph = Math.ceil(partSummaries.length / paragraphCount);
  const paragraphs: string[] = [];
  for (let i = 0; i < partSummaries.length; i += perParagraph) {
    paragraphs.push(partSummaries.slice(i, i + perParagraph).join(' '));
  }
  if (!paragraphs.length) paragraphs.push('');
  paragraphs[0] = [overview, paragraphs[0]].filter(Boolean).join(' ');
  paragraphs[paragraphs.length - 1] = [paragraphs[paragraphs.length - 1], outcome].filter(Boolean).join(' ');
  return paragraphs.filter(Boolean).join('\n\n').trim();
};

// Just enough context for the prompt plus the reply. A larger context needs more GPU memory,
// and what doesn't fit runs on the CPU, which made gemma3:12b several times slower.
// Small PCs get a lower limit: the context memory of gemma3:4b alone is about 2 GB at 16k.
const contextSizeFor = (prompt: string): number => {
  const promptTokens = Math.ceil(prompt.length / 2); // safe for Bangla, generous for English
  const needed = promptTokens + 3072; // room for the JSON reply
  return Math.min(lowMemory ? 12288 : 16384, Math.max(4096, Math.ceil(needed / 2048) * 2048));
};

// Ollama uses the PC's graphics card by itself when it has a usable one, else the CPU. If a run on
// the graphics card fails (driver problem, out of graphics memory), it is run again on the CPU,
// and the CPU is used for the rest of this session.
let graphicsCardFailed = false;

class OllamaRunError extends Error {}

const chatWithOllama = async (
  model: string,
  prompt: string,
  extraOptions: Record<string, number> = {},
  onText?: (charactersSoFar: number) => void
): Promise<string> => {
  const cpuOnly = { num_gpu: 0 };
  if (graphicsCardFailed) return chatOnce(model, prompt, { ...extraOptions, ...cpuOnly }, onText);
  try {
    return await chatOnce(model, prompt, extraOptions, onText);
  } catch (error) {
    if (!(error instanceof OllamaRunError) || 'num_gpu' in extraOptions) throw error;
    console.warn(`Summary failed (${(error as Error).message.slice(0, 200)}); trying again on the CPU`);
    graphicsCardFailed = true;
    onText?.(0);
    return chatOnce(model, prompt, { ...extraOptions, ...cpuOnly }, onText);
  }
};

// Streams the reply: a non-streamed request sends nothing until the whole summary is
// generated, and long generations would hit Node's 5-minute response-header timeout.
const chatOnce = async (
  model: string,
  prompt: string,
  extraOptions: Record<string, number> = {},
  onText?: (charactersSoFar: number) => void
): Promise<string> => {
  let response: Response;
  try {
    response = await fetch(`${ollamaUrl()}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: true,
        format: 'json',
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: prompt },
        ],
        options: { temperature: 0.1, num_ctx: contextSizeFor(prompt), ...extraOptions },
      }),
    });
  } catch (error: any) {
    throw new Error(
      `The AI engine (Ollama at ${ollamaUrl()}) is not running. Restart MeetingMind. (${error.message})`
    );
  }

  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '');
    if (response.status === 404 && detail.includes('not found')) {
      throw new Error(`The AI model "${model}" is not downloaded yet. Restart MeetingMind to finish the setup.`);
    }
    const failure = `Ollama returned ${response.status}: ${detail.slice(0, 300)}`;
    throw response.status >= 500 ? new OllamaRunError(failure) : new Error(failure);
  }

  // Ollama streams one JSON object per line.
  const decoder = new TextDecoder();
  let pending = '';
  let content = '';
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const part = JSON.parse(line);
      if (part.error) throw new OllamaRunError(`Ollama error: ${part.error}`);
      content += part.message?.content ?? '';
    }
    onText?.(content.length);
  }
  if (pending.trim()) {
    const part = JSON.parse(pending);
    if (part.error) throw new OllamaRunError(`Ollama error: ${part.error}`);
    content += part.message?.content ?? '';
  }
  return content;
};

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : value == null ? '' : JSON.stringify(value);

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const asStringList = (value: unknown): string[] =>
  asList(value)
    .map((v) => (v && typeof v === 'object' && 'description' in v ? text((v as any).description) : text(v)))
    .filter(Boolean);

// Translates the text of finished English notes into formal Bangla. Times, order and counts are
// kept from the English notes; any item the model leaves out stays in English.
const translateNotesToBangla = async (
  model: string,
  notes: SummaryResult,
  onProgress?: (fraction: number) => void
): Promise<SummaryResult> => {
  const payload = {
    summary: notes.summary,
    keyPoints: notes.keyPoints,
    chapters: notes.chapters.map((c) => ({ title: c.title, description: c.description })),
    actionItems: notes.timedActionItems.map((a) => ({ description: a.description, assignee: a.assignee ?? '' })),
    keyQuestions: notes.keyQuestions.map((q) => ({ question: q.question, answer: q.answer ?? '' })),
    topics: notes.topics,
    participants: notes.participants ?? [],
  };
  const prompt = `Translate every string value in this JSON from English into natural, formal Bangla (প্রমিত বাংলা) written in Bengali script.
- Keep exactly the same JSON keys, structure and number of items in every list.
- Write people's names in Bengali script (for example "Mim" -> "মিম").
- Translate everything in full: do not shorten, summarize, add, remove or change any information, and do not add hedging words such as "সম্ভবত".
- Do not leave English words in the translation unless they are names of products or companies.
Return only the translated JSON.

${JSON.stringify(payload, null, 1)}`;

  const started = Date.now();
  let translated: any;
  // The model occasionally gets stuck repeating itself; a second try with a little more
  // variety and a repeat penalty almost always succeeds.
  const attempts: Record<string, number>[] = [{ repeat_penalty: 1.15 }, { temperature: 0.4, repeat_penalty: 1.25 }];
  for (const [i, options] of attempts.entries()) {
    try {
      // The Bangla reply is about as long as the English JSON it translates
      const expectedChars = JSON.stringify(payload).length * 1.1;
      translated = JSON.parse(
        await chatWithOllama(model, prompt, options, (n) => onProgress?.(Math.min(0.95, n / expectedChars)))
      );
      break;
    } catch (error) {
      console.warn(`Bangla translation attempt ${i + 1} failed:`, (error as Error).message);
    }
  }
  if (!translated) {
    throw new Error('Could not translate the summary into Bangla. Please try again.');
  }
  console.log(`Notes translated to Bangla in ${((Date.now() - started) / 1000).toFixed(0)}s`);

  const pick = (value: unknown, fallback: string) => cleanBangla(text(value)) || fallback;
  const item = (list: unknown, i: number): any => asList(list)[i] ?? {};
  const timedActionItems = notes.timedActionItems.map((a, i) => ({
    ...a,
    description: pick(item(translated.actionItems, i).description, a.description),
    assignee: text(item(translated.actionItems, i).assignee) || a.assignee,
  }));
  const result: SummaryResult = {
    ...notes,
    summary: pick(translated.summary, notes.summary),
    keyPoints: notes.keyPoints.map((k, i) => pick(asList(translated.keyPoints)[i], k)),
    chapters: notes.chapters.map((c, i) => ({
      ...c,
      title: pick(item(translated.chapters, i).title, c.title),
      description: pick(item(translated.chapters, i).description, c.description),
    })),
    timedActionItems,
    actionItems: timedActionItems.map((a) => a.description),
    keyQuestions: notes.keyQuestions.map((q, i) => ({
      ...q,
      question: pick(item(translated.keyQuestions, i).question, q.question),
      answer: text(item(translated.keyQuestions, i).answer) || q.answer,
    })),
    topics: notes.topics.map((t, i) => pick(asList(translated.topics)[i], t)),
    participants: (notes.participants ?? []).map((p, i) => pick(asList(translated.participants)[i], p)),
  };
  return await translateLeftovers(model, result);
};

// Small fixes for slips the model makes: hedging words, and English letters glued to a Bangla word ("খাবারtime")
const cleanBangla = (value: string) =>
  value
    .replace(/(^|\s)(সম্ভবত|মনে হচ্ছে|মনে হয়),?(?=\s)/g, '$1')
    .replace(/([\u0980-\u09FF])[A-Za-z]+/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

const hasBangla = (value: string) => /[\u0980-\u09FF]/.test(value);

// The model sometimes translates only part of the notes (for example the summary but not the
// key points). Every text still in English is collected and translated again as a simple list.
export const translateLeftovers = async (model: string, notes: SummaryResult): Promise<SummaryResult> => {
  const result: SummaryResult = structuredClone(notes);
  const slots: Array<{ value: string; set: (v: string) => void }> = [];
  const add = (value: string | undefined, set: (v: string) => void) => {
    if (value && /[A-Za-z]/.test(value) && !hasBangla(value)) slots.push({ value, set });
  };
  add(result.summary, (v) => (result.summary = v));
  result.keyPoints.forEach((k, i) => add(k, (v) => (result.keyPoints[i] = v)));
  result.chapters.forEach((c) => {
    add(c.title, (v) => (c.title = v));
    add(c.description, (v) => (c.description = v));
  });
  result.timedActionItems.forEach((a) => add(a.description, (v) => (a.description = v)));
  result.keyQuestions.forEach((q) => {
    add(q.question, (v) => (q.question = v));
    add(q.answer, (v) => (q.answer = v));
  });
  result.topics.forEach((t, i) => add(t, (v) => (result.topics[i] = v)));
  (result.participants ?? []).forEach((p, i) => add(p, (v) => (result.participants![i] = v)));
  if (!slots.length) return result;

  console.log(`Translating ${slots.length} items that were left in English...`);
  const prompt = `Translate each string in "items" from English into natural, formal Bangla (প্রমিত বাংলা) in Bengali script. Names of people go into Bengali script too (for example "Mim" -> "মিম").
Return JSON {"items": [...]} with exactly ${slots.length} strings, in the same order. Translate in full; do not add or remove information.

${JSON.stringify({ items: slots.map((s) => s.value) }, null, 1)}`;
  try {
    const reply = JSON.parse(await chatWithOllama(model, prompt, { repeat_penalty: 1.15 }));
    asList(reply.items).forEach((value, i) => {
      const translated = cleanBangla(text(value));
      if (i < slots.length && hasBangla(translated)) slots[i].set(translated);
    });
  } catch (error) {
    console.warn('Second translation pass failed:', (error as Error).message);
  }
  result.actionItems = result.timedActionItems.map((a) => a.description);
  return result;
};

export const generateSummary = async (
  transcript: string,
  segments: TimedSegment[] = [],
  durationSeconds = 0,
  outputLanguage: SummaryLanguage = 'english',
  onProgress?: (fraction: number) => void
): Promise<SummaryResult> => {
  // Bangla has two steps (English notes, then translation), each about half of the work
  const translating = outputLanguage === 'bengali';
  const analysisShare = translating ? 0.5 : 1;
  try {
    const model = summaryModel(outputLanguage);
    console.log(`Generating summary with local model ${model} (Ollama)...`);
    const started = Date.now();

    // The notes are always written in English first: the model understands the conversation and
    // follows the rules much better in English. Bangla notes are then translated from them.
    const parts = splitIntoParts(transcript, segments, durationSeconds);
    // Progress estimate: the JSON reply is roughly 250 characters per part plus ~1800 for the rest
    const expectedChars = parts.length * 250 + 1800;
    const content = await chatWithOllama(model, buildPrompt(parts, durationSeconds, segments.length > 0), {}, (n) =>
      onProgress?.(analysisShare * Math.min(0.95, n / expectedChars))
    );
    onProgress?.(analysisShare);
    console.log(`Summary generated in ${((Date.now() - started) / 1000).toFixed(0)}s`);

    if (!content.trim()) {
      throw new Error('The local model returned an empty response');
    }

    let result: any;
    try {
      result = JSON.parse(content);
    } catch {
      // Fallback if the model did not return valid JSON
      return {
        summary: content,
        keyPoints: [],
        actionItems: [],
        topics: [],
        sentiment: 'neutral',
        chapters: [],
        timedActionItems: [],
        keyQuestions: [],
      };
    }

    const max = durationSeconds;
    const chapters = asList(result.chapters)
      .map((c: any) => ({ start: parseTime(c?.time ?? c?.start, max), title: text(c?.title), description: text(c?.description) }))
      .filter((c): c is { start: number; title: string; description: string } => c.start !== null && !!c.title)
      .sort((a, b) => a.start - b.start)
      .filter((c, i, all) => i === 0 || c.start !== all[i - 1].start);
    // Chapters cover the whole recording, so the first one starts at the beginning
    if (chapters.length) chapters[0].start = 0;

    const timedActionItems = asList(result.actionItems)
      .map((a: any) =>
        typeof a === 'string'
          ? { time: null, description: a.trim() }
          : { time: parseTime(a?.time, max), description: text(a?.description), assignee: text(a?.assignee) || undefined }
      )
      .filter((a) => a.description);

    const keyQuestions = asList(result.keyQuestions)
      .map((q: any) => ({ time: parseTime(q?.time, max), question: text(q?.question), answer: text(q?.answer) || undefined }))
      .filter((q) => q.question);

    const sentiment = ['positive', 'neutral', 'negative'].includes(result.sentiment) ? result.sentiment : 'neutral';
    // The model sometimes writes "[1:05]" inside prose; keep the time readable but drop the brackets
    const withoutTimes = (value: string) => value.replace(/\[(\d{1,2}(?::\d{2}){1,2}(?:\s*[-–]\s*\d{1,2}(?::\d{2}){1,2})?)\]/g, '$1').trim();
    const partSummaries = asList(result.parts)
      .map((p: any) => withoutTimes(text(typeof p === 'string' ? p : p?.summary)))
      .filter(Boolean);
    const summary =
      composeSummary(withoutTimes(text(result.overview)), partSummaries, withoutTimes(text(result.outcome))) ||
      withoutTimes(text(result.summary));
    if (partSummaries.length < parts.length) {
      console.warn(`Summary covers ${partSummaries.length} of ${parts.length} transcript parts`);
    }

    const notes: SummaryResult = {
      summary,
      keyPoints: asStringList(result.keyPoints).map(withoutTimes),
      actionItems: timedActionItems.map((a) => a.description),
      topics: asStringList(result.topics),
      participants: asStringList(result.participants),
      sentiment,
      chapters,
      timedActionItems,
      keyQuestions,
    };
    if (!translating) return notes;
    return await translateNotesToBangla(model, notes, (f) => onProgress?.(analysisShare + (1 - analysisShare) * f));
  } catch (error: any) {
    console.error('Summarization error:', error);
    throw new Error(`Failed to generate summary: ${error.message}`);
  }
};

const BANGLA_CORRECTION_PROMPT = `These numbered lines are a speech-to-text transcript of a conversation in Bangla (some sentences are spoken in English). The speech-to-text made spelling mistakes. Correct each line.

First decide which language the speaker used in the line, then write the WHOLE line in that language:
- A Bangla line is written entirely in correct, standard Bengali script, including English loanwords used in Bangla speech (অফিস, বাস স্টপ, রেস্টুরেন্ট, কফি). Examples: "শাথে" -> "সাথে", "ক্যামনাছিস" -> "কেমন আছিস", "Ami thik asi, tui?" -> "আমি ঠিক আছি, তুই?".
- An English line is written entirely in correct English. Example: "আইকুড নট মিহন ফর এলাংগ টাইম" -> "I could not meet him for a long time."
- Never mix English words into a Bangla line or Bangla words into an English line.

Strict rules:
- Fix spelling only; keep the meaning. Do not translate a line into the other language, and do not add, remove, merge or reorder lines.
- Use neighbouring lines as context: a line is often followed or preceded by the same sentence in the other language, which shows what was said.
- If you are not sure what a word is, keep the original word. Never replace it with a different word that merely looks similar.
- Use only Bengali script and English letters. Remove broken symbols such as "�" and stray digits that are clearly noise.`;

// Letters from scripts other than Bengali and Latin (e.g. Hindi, Tamil, Turkish ğ) mean the model went wrong
const FOREIGN_LETTERS = /[^\u0000-\u024F\u0980-\u09FF\u2000-\u206F\u0964\u0965\s]|[\u011E\u011F\u0130\u0131\u015E\u015F]/u;

// Fixes the spelling of a Bangla transcript line by line with the Bangla model. Times are
// untouched; any batch the model gets wrong (wrong number of lines) keeps the original text.
export const correctBanglaTranscript = async <T extends { text: string }>(
  segments: T[],
  onProgress?: (fraction: number) => void
): Promise<T[]> => {
  const model = summaryModel('bengali');
  const batchSize = 40;
  const corrected = segments.map((s) => ({ ...s, text: s.text.replace(/\uFFFD/g, '').trim() }));
  const started = Date.now();
  console.log(`Correcting Bangla transcript spelling with ${model} (${segments.length} lines)...`);

  for (let from = 0; from < corrected.length; from += batchSize) {
    const batch = corrected.slice(from, from + batchSize);
    const numbered = batch.map((s, i) => `${i + 1}. ${s.text}`).join('\n');
    const prompt = `${BANGLA_CORRECTION_PROMPT}\n\nReturn JSON {"lines": [...]} with exactly ${batch.length} strings, line 1 first.\n\n${numbered}`;
    try {
      const reply = JSON.parse(await chatWithOllama(model, prompt, { repeat_penalty: 1.1 }));
      const lines = asList(reply.lines).map((line) => text(line).replace(/^\d+\.\s*/, '').replace(/\uFFFD/g, '').trim());
      if (lines.length !== batch.length) {
        console.warn(`Correction returned ${lines.length} of ${batch.length} lines; keeping this part as heard`);
      } else {
        lines.forEach((line, i) => {
          const original = batch[i].text;
          // Guards: a correction is about as long as the original, uses only Bengali/English letters,
          // and does not mix English words into a line that was written all in Bengali script
          const mixesScripts =
            /[\u0980-\u09FF]/.test(line) && /[A-Za-z]{2,}/.test(line) && !/[A-Za-z]/.test(original);
          if (line && line.length <= original.length * 2.5 + 20 && !FOREIGN_LETTERS.test(line) && !mixesScripts) {
            batch[i].text = line;
          }
        });
      }
    } catch (error) {
      console.warn('Transcript correction failed for one part, keeping it as heard:', (error as Error).message);
    }
    onProgress?.(Math.min(1, (from + batch.length) / corrected.length));
  }
  console.log(`Transcript corrected in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  return corrected;
};

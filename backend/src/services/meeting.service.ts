import fs from 'fs';
import path from 'path';
import {
  ensureAnalytics,
  findMeetingById,
  listMeetings,
  replaceSummary,
  replaceTranscript,
  updateMeeting,
  updateTranscript,
} from '../db/index.js';
import { transcribeVideo, cleanTranscript, convertVideoToMp4 } from './transcription.service.js';
import { generateSummary, correctBanglaTranscript } from './summarization.service.js';
import { uploadToFirebase, deleteLocalFile } from './storage.service.js';
import { waitForModels } from './setup.service.js';

// Saves the meeting's overall progress (0-100) for the progress bar. Only moves forward and
// writes at most every 1.5 s, so frequent updates from the AI steps don't flood the database.
const progressReporter = (meetingId: string) => {
  let saved = 0;
  let lastWrite = 0;
  return (percent: number, force = false) => {
    const value = Math.min(100, Math.floor(percent));
    if (value <= saved || (!force && Date.now() - lastWrite < 1500)) return;
    saved = value;
    lastWrite = Date.now();
    try {
      updateMeeting(meetingId, { progress: value });
    } catch (error: any) {
      console.warn('Could not save progress:', error.message);
    }
  };
};

// How the 0-100 bar is shared between steps: Bangla speech-to-text and summary take about the
// same time; for English, speech-to-text is most of the work.
const STEP_RANGES = {
  english: { transcription: [2, 80], correction: [80, 80], summary: [80, 99] },
  bengali: { transcription: [2, 45], correction: [45, 60], summary: [60, 99] },
} as const;

const within = ([from, to]: readonly [number, number], fraction: number) => from + (to - from) * fraction;

// One video at a time: two at once share the CPU and each takes about twice as long
// (two 12-minute Bangla videos took 22 and 35 minutes). Others wait with status "uploaded".
let processingQueue: Promise<unknown> = Promise.resolve();

export const processMeetingVideo = (meetingId: string, localVideoPath: string): Promise<void> => {
  const job = processingQueue.then(() => processOneMeeting(meetingId, localVideoPath));
  processingQueue = job.catch(() => undefined);
  return job;
};

// Videos that were still waiting or processing when the app was closed continue by themselves
// on the next start (before, they stayed at "transcribing 0%" forever). Oldest first.
export const resumeUnfinishedMeetings = (): void => {
  const uploadDir = path.resolve(process.env.UPLOAD_DIR || './uploads');
  const unfinished = (['uploaded', 'transcribing', 'summarizing'] as const)
    .flatMap((status) => listMeetings({ status }, 1000, 0))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  for (const meeting of unfinished) {
    let file: string | null = null;
    try {
      const url = new URL(meeting.videoUrl || '');
      if (url.pathname.startsWith('/uploads/')) {
        file = path.join(uploadDir, path.basename(decodeURIComponent(url.pathname)));
      }
    } catch {
      // not a local video
    }
    if (file && fs.existsSync(file)) {
      console.log(`Resuming meeting ${meeting._id} (was "${meeting.status}" when the app closed)`);
      updateMeeting(meeting._id, { status: 'uploaded', progress: 0 });
      processMeetingVideo(meeting._id, file).catch(() => undefined); // a failure is saved on the meeting
    } else {
      updateMeeting(meeting._id, {
        status: 'failed',
        errorMessage: 'The app was closed while this video was processing, and its file is gone. Please upload it again.',
      });
    }
  }
};

const processOneMeeting = async (
  meetingId: string,
  localVideoPath: string
): Promise<void> => {
  const reportProgress = progressReporter(meetingId);
  try {
    console.log(`Processing meeting ${meetingId}`);

    // Update status to transcribing
    updateMeeting(meetingId, { status: 'transcribing', progress: 0, errorMessage: null });
    reportProgress(1, true);

    // Step 0: Ensure video is MP4
    const finalVideoPath = await convertVideoToMp4(localVideoPath);

    // If file was converted, update the Meeting URL
    if (finalVideoPath !== localVideoPath) {
      const meeting = findMeetingById(meetingId);
      if (meeting && meeting.videoUrl) {
        const newUrl = meeting.videoUrl.replace(path.basename(localVideoPath), path.basename(finalVideoPath));
        updateMeeting(meetingId, { videoUrl: newUrl });
        console.log(`Updated video URL to ${newUrl}`);
      }
    }

    // Step 1: Transcribe video (using final path) in the language chosen at upload
    const languages = findMeetingById(meetingId);
    const spokenLanguage = languages?.language || 'english';
    const summaryLanguage = languages?.summaryLanguage || 'english';
    const ranges = STEP_RANGES[spokenLanguage] ?? STEP_RANGES.english;

    // On a new PC the AI models may still be downloading: start once they are there
    await waitForModels(spokenLanguage);
    await waitForModels(summaryLanguage);
    const transcriptionResult = await transcribeVideo(finalVideoPath, spokenLanguage, (f) =>
      reportProgress(within(ranges.transcription, f))
    );
    reportProgress(ranges.transcription[1], true);

    // Step 1b (Bangla): correct the spelling of the transcript; the speech-to-text output is kept as rawSegments
    const rawSegments = transcriptionResult.segments;
    const segments =
      spokenLanguage === 'bengali'
        ? await correctBanglaTranscript(rawSegments, (f) => reportProgress(within(ranges.correction, f)))
        : rawSegments;
    const transcriptText = segments.map((s) => s.text).join(' ').trim() || transcriptionResult.text;

    // Step 2: Save the transcript (with timed segments) and the real video length.
    // Replace any transcript left by an earlier failed attempt (meetingId is unique).
    const transcript = replaceTranscript({
      meetingId,
      rawTranscript: transcriptionResult.text,
      segments,
      rawSegments: segments === rawSegments ? null : rawSegments,
      language: transcriptionResult.language || 'en',
      wordCount: transcriptText.split(/\s+/).length,
    });
    updateMeeting(meetingId, { durationSeconds: transcriptionResult.durationSeconds });

    // Step 3: Clean transcript (the English filler-word cleanup is skipped for other languages)
    const cleanedTranscript =
      spokenLanguage === 'english' ? cleanTranscript(transcriptText) : transcriptText.replace(/\s+/g, ' ').trim();
    updateTranscript(meetingId, { cleanedTranscript });

    // Update status to summarizing
    updateMeeting(meetingId, { status: 'summarizing' });

    // Step 4: Generate summary
    const summaryResult = await generateSummary(
      cleanedTranscript,
      segments,
      transcriptionResult.durationSeconds,
      summaryLanguage,
      (f) => reportProgress(within(ranges.summary, f))
    );

    // Step 5: Save summary
    replaceSummary({
      meetingId,
      transcriptId: transcript._id,
      summaryText: summaryResult.summary,
      keyPoints: summaryResult.keyPoints,
      actionItems: summaryResult.actionItems,
      chapters: summaryResult.chapters,
      timedActionItems: summaryResult.timedActionItems,
      keyQuestions: summaryResult.keyQuestions,
      topics: summaryResult.topics,
      participants: summaryResult.participants || [],
      sentiment: summaryResult.sentiment || 'neutral',
    });

    // Step 6: Create analytics record
    const meeting = findMeetingById(meetingId);
    if (meeting) ensureAnalytics(meetingId, meeting.userId); // keeps existing counts

    // Step 7: Mark as completed
    updateMeeting(meetingId, { status: 'completed', progress: 100 });

    // Don't delete local file - we're using it instead of Firebase Storage
    // deleteLocalFile(localVideoPath);

    console.log(`Meeting ${meetingId} processed successfully`);
  } catch (error: any) {
    console.error(`Error processing meeting ${meetingId}:`, error);

    // Mark meeting as failed
    try {
      updateMeeting(meetingId, { status: 'failed', errorMessage: error.message });
    } catch (saveError: any) {
      console.error('Could not save the failure:', saveError.message);
    }

    // Don't delete local file on error either
    // deleteLocalFile(localVideoPath);

    throw error;
  }
};

import Express, { Response } from 'express';
import { AuthRequest } from '../middleware/auth.js';
import {
  SPOKEN_LANGUAGES,
  SUMMARY_LANGUAGES,
  SpokenLanguage,
  SummaryLanguage,
  countMeetings,
  createMeeting,
  deleteMeeting as deleteMeetingRecord,
  findAdminUser,
  findAnalytics,
  findSummary,
  findTranscript,
  findUserByFirebaseUid,
  findUserMeeting,
  listMeetings,
  recordView,
} from '../db/index.js';
import { uploadToFirebase } from '../services/storage.service.js';
import { processMeetingVideo } from '../services/meeting.service.js';
import { transcribeLiveAudio, LiveBusyError, warmUpLive } from '../services/transcription.service.js';
import { modelsReady } from '../services/setup.service.js';

// Recording started: get the live speech model ready before the first audio piece arrives.
export const liveWarmUp = async (req: AuthRequest, res: Response): Promise<void> => {
  const language: SpokenLanguage = SPOKEN_LANGUAGES.includes(req.body?.language) ? req.body.language : 'english';
  if (!modelsReady(language)) {
    res.json({ ready: false });
    return;
  }
  warmUpLive(language).catch((error: Error) => console.warn('Live warm-up failed:', error.message));
  res.json({ ready: true }); // the page does not wait for it
};

// Live transcript during screen recording. Body: raw 16 kHz mono float samples (at most 30 s).
// Query: language, offset (seconds into the recording), final=1 for timed lines (else a draft).
export const liveAudio = async (req: AuthRequest, res: Response): Promise<void> => {
  const body = req.body;
  if (!Buffer.isBuffer(body) || body.length < 4) {
    res.status(400).json({ error: 'No audio provided' });
    return;
  }
  const language: SpokenLanguage = SPOKEN_LANGUAGES.includes(req.query.language as SpokenLanguage)
    ? (req.query.language as SpokenLanguage)
    : 'english';
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const final = req.query.final === '1';
  if (!modelsReady(language)) {
    // The recording itself is fine; only the live preview waits for the models
    res.status(409).json({ error: 'Live text starts when the AI models finish downloading.', paused: true });
    return;
  }
  // Copy into an aligned buffer: Float32Array needs a 4-byte-aligned offset
  const samples = new Float32Array(Math.min(body.length >> 2, 16000 * 30));
  new Uint8Array(samples.buffer).set(body.subarray(0, samples.length * 4));
  try {
    res.json(await transcribeLiveAudio(samples, language, offset, final));
  } catch (error: any) {
    if (error instanceof LiveBusyError) {
      res.status(409).json({ error: error.message, paused: true });
      return;
    }
    console.error('Live transcription error:', error.message);
    res.status(500).json({ error: error.message });
  }
};

export const uploadMeeting = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'No video file provided' });
      return;
    }

    const { title, description } = req.body;
    const localPath = req.file.path;
    const language: SpokenLanguage = SPOKEN_LANGUAGES.includes(req.body.language) ? req.body.language : 'english';
    const summaryLanguage: SummaryLanguage = SUMMARY_LANGUAGES.includes(req.body.summaryLanguage)
      ? req.body.summaryLanguage
      : language === 'bengali'
        ? 'bengali'
        : 'english';

    // Get user from database
    const user = findUserByFirebaseUid(req.user?.uid);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    // Temporarily skip Firebase Storage - use local path
    const firebasePath = `meetings/${user.firebaseUid}/${Date.now()}-${req.file.filename}`;
    // const videoUrl = await uploadToFirebase(localPath, firebasePath);
    const videoUrl = `${req.protocol}://${req.get('host')}/uploads/${req.file.filename}`; // Local URL

    // Create meeting record
    const meeting = createMeeting({
      userId: user._id,
      firebaseUid: user.firebaseUid,
      title: title || req.file.originalname.replace(/\.[^/.]+$/, ''),
      description: description || '',
      videoPath: localPath, // Use local path instead
      videoUrl,
      source: req.body.source === 'screen-recording' ? 'screen-recording' : 'manual-upload',
      status: 'uploaded',
      language,
      summaryLanguage,
    });

    // Start processing in background
    processMeetingVideo(meeting._id, localPath).catch((error) => {
      console.error('Background processing error:', error);
    });

    res.status(201).json({
      id: meeting._id,
      title: meeting.title,
      status: meeting.status,
      videoUrl: meeting.videoUrl,
      message: 'Meeting uploaded successfully. Processing started.',
    });
  } catch (error: any) {
    console.error('Upload error:', error);
    res.status(500).json({ error: error.message });
  }
};

export const uploadMeetingFromExtension = async (
  req: Express.Request,
  res: Response
): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'No video file provided' });
      return;
    }

    const { title } = req.body;
    const localPath = req.file.path;

    // Find the first admin user to assign the meeting to
    const adminUser = findAdminUser();
    if (!adminUser) {
      res.status(404).json({ error: 'No admin user found to assign meeting' });
      return;
    }

    const videoUrl = `${req.protocol}://${req.get('host')}/uploads/${req.file.filename}`;

    // Create meeting record
    const meeting = createMeeting({
      userId: adminUser._id,
      firebaseUid: adminUser.firebaseUid,
      title: title || `Extension Recording ${new Date().toLocaleString()}`,
      description: 'Automatically uploaded from LexEye extension',
      videoPath: localPath,
      videoUrl,
      source: 'chrome-extension',
      status: 'uploaded',
    });

    // Start processing in background
    processMeetingVideo(meeting._id, localPath).catch((error) => {
      console.error('Background processing error:', error);
    });

    res.status(201).json({
      id: meeting._id,
      title: meeting.title,
      status: meeting.status,
      message: 'Meeting uploaded successfully from extension.',
    });
  } catch (error: any) {
    console.error('Extension upload error:', error);
    res.status(500).json({ error: error.message });
  }
};

export const uploadMeetingFromExtensionAuth = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'No video file provided' });
      return;
    }

    const { title } = req.body;
    const localPath = req.file.path;

    // Get user from database (authenticated via Firebase token)
    const user = findUserByFirebaseUid(req.user?.uid);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const videoUrl = `${req.protocol}://${req.get('host')}/uploads/${req.file.filename}`;

    // Create meeting record assigned to the authenticated user
    const meeting = createMeeting({
      userId: user._id,
      firebaseUid: user.firebaseUid,
      title: title || `Extension Recording ${new Date().toLocaleString()}`,
      description: 'Automatically uploaded from LexEye extension',
      videoPath: localPath,
      videoUrl,
      source: 'chrome-extension',
      status: 'uploaded',
    });

    // Start processing in background
    processMeetingVideo(meeting._id, localPath).catch((error) => {
      console.error('Background processing error:', error);
    });

    res.status(201).json({
      id: meeting._id,
      title: meeting.title,
      status: meeting.status,
      message: 'Meeting uploaded successfully from extension.',
    });
  } catch (error: any) {
    console.error('Extension upload error:', error);
    res.status(500).json({ error: error.message });
  }
};

export const getMeetings = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const user = findUserByFirebaseUid(req.user?.uid);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const { status, source, limit = 20, offset = 0 } = req.query;

    const query = {
      userId: user._id,
      status: status ? String(status) : undefined,
      source: source ? String(source) : undefined,
    };

    // Each meeting comes with the start of its summary, for the preview line in My Meetings
    const meetings = listMeetings(query, Number(limit), Number(offset)).map((meeting) => {
      const text = meeting.status === 'completed' ? findSummary(meeting._id)?.summaryText : undefined;
      return { ...meeting, summary: text ? text.replace(/\s+/g, ' ').slice(0, 300) : undefined };
    });
    const total = countMeetings(query);

    res.json({
      meetings,
      total,
      limit: Number(limit),
      offset: Number(offset),
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getMeetingById = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const { id } = req.params;
    const user = findUserByFirebaseUid(req.user?.uid);

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const meeting = findUserMeeting(id, user._id);

    if (!meeting) {
      res.status(404).json({ error: 'Meeting not found' });
      return;
    }

    // Get transcript and summary if available; count the view (not for ?view=0, used by downloads)
    const transcript = findTranscript(meeting._id);
    const summary = findSummary(meeting._id);
    if (req.query.view !== '0') recordView(meeting._id);
    const analytics = findAnalytics(meeting._id);

    res.json({
      meeting,
      transcript: transcript
        ? {
          rawTranscript: transcript.rawTranscript,
          cleanedTranscript: transcript.cleanedTranscript,
          segments: transcript.segments, // timed lines for the Transcript tab and the player
          language: transcript.language,
          wordCount: transcript.wordCount,
        }
        : null,
      summary: summary
        ? {
          summaryText: summary.summaryText,
          keyPoints: summary.keyPoints,
          actionItems: summary.actionItems,
          // Timed parts of the report (chapters, tasks and questions with the time they were said)
          chapters: summary.chapters,
          timedActionItems: summary.timedActionItems,
          keyQuestions: summary.keyQuestions,
          topics: summary.topics,
          participants: summary.participants,
          sentiment: summary.sentiment,
        }
        : null,
      analytics: analytics
        ? {
          viewCount: analytics.viewCount,
          shareCount: analytics.shareCount,
          downloadCount: analytics.downloadCount,
        }
        : null,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const deleteMeeting = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const { id } = req.params;
    const user = findUserByFirebaseUid(req.user?.uid);

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const meeting = findUserMeeting(id, user._id);

    if (!meeting) {
      res.status(404).json({ error: 'Meeting not found' });
      return;
    }

    // Its transcript, summary and analytics are deleted with it
    deleteMeetingRecord(meeting._id);

    res.json({ message: 'Meeting deleted successfully' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

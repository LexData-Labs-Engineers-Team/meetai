// Local SQLite database: one file, no server to install. Desktop app: %APPDATA%\MeetingMind\data\
// meetingmind.db; development: backend/data/meetingmind.db. SQLITE_PATH overrides the location.
// IDs are 24-character hex strings, the same format MongoDB used, so moved meetings keep their links.
import { DatabaseSync } from 'node:sqlite';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const SPOKEN_LANGUAGES = ['english', 'bengali'] as const;
export const SUMMARY_LANGUAGES = ['english', 'bengali'] as const;
export type SpokenLanguage = (typeof SPOKEN_LANGUAGES)[number];
export type SummaryLanguage = (typeof SUMMARY_LANGUAGES)[number];

export type MeetingStatus = 'uploaded' | 'processing' | 'transcribing' | 'summarizing' | 'completed' | 'failed';
export type MeetingSource = 'chrome-extension' | 'manual-upload' | 'screen-recording';

interface Stored {
  _id: string;
  createdAt: string; // ISO date
  updatedAt: string;
}

export interface IUser extends Stored {
  firebaseUid: string;
  email: string;
  displayName?: string | null;
  photoURL?: string | null;
  role: 'user' | 'admin';
}

export interface IMeeting extends Stored {
  userId: string;
  firebaseUid: string;
  title: string;
  description?: string | null;
  videoPath: string;
  videoUrl: string;
  thumbnailUrl?: string | null;
  source: MeetingSource;
  status: MeetingStatus;
  errorMessage?: string | null;
  durationSeconds?: number | null;
  progress: number; // 0-100 while processing
  language: SpokenLanguage; // language spoken in the video
  summaryLanguage: SummaryLanguage; // language the summary is written in
}

export interface ITranscriptSegment {
  start: number; // seconds from the start of the video
  end: number;
  text: string;
}

export interface ITranscript extends Stored {
  meetingId: string;
  rawTranscript: string;
  cleanedTranscript?: string | null;
  segments: ITranscriptSegment[];
  rawSegments?: ITranscriptSegment[] | null; // speech-to-text output before the Bangla spelling correction
  language: string;
  confidenceScore?: number | null;
  wordCount: number;
}

export interface ISummary extends Stored {
  meetingId: string;
  transcriptId: string;
  summaryText: string;
  keyPoints: string[];
  actionItems: string[];
  chapters: { start: number; title: string; description: string }[];
  timedActionItems: { time: number | null; description: string; assignee?: string }[];
  keyQuestions: { time: number | null; question: string; answer?: string }[];
  topics: string[];
  participants: string[];
  sentiment: 'positive' | 'neutral' | 'negative';
}

export interface IMeetingAnalytics extends Stored {
  meetingId: string;
  userId: string;
  viewCount: number;
  shareCount: number;
  downloadCount: number;
  lastViewedAt?: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  _id TEXT PRIMARY KEY,
  firebaseUid TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  displayName TEXT,
  photoURL TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meetings (
  _id TEXT PRIMARY KEY,
  userId TEXT NOT NULL,
  firebaseUid TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  videoPath TEXT NOT NULL,
  videoUrl TEXT NOT NULL,
  thumbnailUrl TEXT,
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'uploaded',
  errorMessage TEXT,
  durationSeconds REAL,
  progress REAL NOT NULL DEFAULT 0,
  language TEXT NOT NULL DEFAULT 'english',
  summaryLanguage TEXT NOT NULL DEFAULT 'english',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS meetings_by_user ON meetings (userId, createdAt);
CREATE INDEX IF NOT EXISTS meetings_by_status ON meetings (status);
CREATE TABLE IF NOT EXISTS transcripts (
  _id TEXT PRIMARY KEY,
  meetingId TEXT NOT NULL UNIQUE REFERENCES meetings (_id) ON DELETE CASCADE,
  rawTranscript TEXT NOT NULL,
  cleanedTranscript TEXT,
  segments TEXT NOT NULL DEFAULT '[]',
  rawSegments TEXT,
  language TEXT NOT NULL DEFAULT 'en',
  confidenceScore REAL,
  wordCount INTEGER NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS summaries (
  _id TEXT PRIMARY KEY,
  meetingId TEXT NOT NULL UNIQUE REFERENCES meetings (_id) ON DELETE CASCADE,
  transcriptId TEXT NOT NULL,
  summaryText TEXT NOT NULL,
  keyPoints TEXT NOT NULL DEFAULT '[]',
  actionItems TEXT NOT NULL DEFAULT '[]',
  chapters TEXT NOT NULL DEFAULT '[]',
  timedActionItems TEXT NOT NULL DEFAULT '[]',
  keyQuestions TEXT NOT NULL DEFAULT '[]',
  topics TEXT NOT NULL DEFAULT '[]',
  participants TEXT NOT NULL DEFAULT '[]',
  sentiment TEXT NOT NULL DEFAULT 'neutral',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meeting_analytics (
  _id TEXT PRIMARY KEY,
  meetingId TEXT NOT NULL UNIQUE REFERENCES meetings (_id) ON DELETE CASCADE,
  userId TEXT NOT NULL,
  viewCount INTEGER NOT NULL DEFAULT 0,
  shareCount INTEGER NOT NULL DEFAULT 0,
  downloadCount INTEGER NOT NULL DEFAULT 0,
  lastViewedAt TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
`;

type Table = 'users' | 'meetings' | 'transcripts' | 'summaries' | 'meeting_analytics';

// Columns that hold lists or objects, stored as JSON text
const JSON_COLUMNS: Record<Table, string[]> = {
  users: [],
  meetings: [],
  transcripts: ['segments', 'rawSegments'],
  summaries: ['keyPoints', 'actionItems', 'chapters', 'timedActionItems', 'keyQuestions', 'topics', 'participants'],
  meeting_analytics: [],
};

let connection: DatabaseSync | null = null;

export const databasePath = (): string =>
  process.env.SQLITE_PATH?.trim() || path.join(process.cwd(), 'data', 'meetingmind.db');

export const openDatabase = (): DatabaseSync => {
  if (connection) return connection;
  const file = databasePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  connection = new DatabaseSync(file);
  connection.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  connection.exec(SCHEMA);
  console.log(`✅ SQLite database ready: ${file}`);
  return connection;
};

const db = () => connection ?? openDatabase();

// Same layout as a MongoDB ObjectId: 4 bytes of time, then 8 random bytes
export const newId = (): string =>
  Math.floor(Date.now() / 1000).toString(16).padStart(8, '0') + crypto.randomBytes(8).toString('hex');

const now = () => new Date().toISOString();

const toColumn = (value: unknown): string | number | null => {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'object') return JSON.stringify(value);
  return value as string | number;
};

const fromRow = <T>(table: Table, row: Record<string, unknown> | undefined): T | null => {
  if (!row) return null;
  const out: Record<string, unknown> = { ...row };
  for (const column of JSON_COLUMNS[table]) {
    if (typeof out[column] === 'string') out[column] = JSON.parse(out[column] as string);
  }
  return out as T;
};

const getOne = <T>(table: Table, where: string, ...params: (string | number)[]): T | null =>
  fromRow<T>(table, db().prepare(`SELECT * FROM ${table} WHERE ${where}`).get(...params));

const insert = <T>(table: Table, doc: Record<string, unknown>): T => {
  const stamp = now();
  const full: Record<string, unknown> = { _id: newId(), createdAt: stamp, updatedAt: stamp, ...doc };
  const columns = Object.keys(full).filter((key) => full[key] !== undefined);
  db()
    .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    .run(...columns.map((key) => toColumn(full[key])));
  return getOne<T>(table, '_id = ?', full._id as string)!;
};

// Fields set to undefined are left unchanged (as MongoDB did); null clears a field.
const update = (table: Table, where: string, params: (string | number)[], patch: Record<string, unknown>): number => {
  const columns = Object.keys(patch).filter((key) => patch[key] !== undefined && key !== '_id');
  const sets = [...columns.map((key) => `${key} = ?`), 'updatedAt = ?'];
  const result = db()
    .prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE ${where}`)
    .run(...columns.map((key) => toColumn(patch[key])), now(), ...params);
  return Number(result.changes);
};

const inTransaction = <T>(work: () => T): T => {
  db().exec('BEGIN');
  try {
    const result = work();
    db().exec('COMMIT');
    return result;
  } catch (error) {
    db().exec('ROLLBACK');
    throw error;
  }
};

// ---- Users ----

export const findUserByFirebaseUid = (uid: string | undefined) =>
  uid ? getOne<IUser>('users', 'firebaseUid = ?', uid) : null;
export const findUserByEmail = (email: string) => getOne<IUser>('users', 'email = ?', email.toLowerCase().trim());
export const findUserById = (id: string) => getOne<IUser>('users', '_id = ?', id);
export const findAdminUser = () => getOne<IUser>('users', "role = 'admin' ORDER BY createdAt LIMIT 1");

export const createUser = (data: Omit<IUser, keyof Stored | 'role'> & { role?: IUser['role'] } & Partial<Stored>) =>
  insert<IUser>('users', { role: 'user', ...data, email: data.email.toLowerCase().trim() });

export const updateUser = (id: string, patch: Partial<Omit<IUser, keyof Stored>>): IUser | null => {
  update('users', '_id = ?', [id], patch);
  return findUserById(id);
};

export const listUsers = (limit: number, offset: number) =>
  db()
    .prepare('SELECT * FROM users ORDER BY createdAt DESC LIMIT ? OFFSET ?')
    .all(limit, offset)
    .map((row) => fromRow<IUser>('users', row)!);

export const countUsers = () => Number(db().prepare('SELECT COUNT(*) AS n FROM users').get()!.n);

// ---- Meetings ----

export interface MeetingFilter {
  userId?: string;
  status?: string;
  source?: string;
}

const meetingWhere = (filter: MeetingFilter) => {
  const parts: string[] = [];
  const params: string[] = [];
  for (const key of ['userId', 'status', 'source'] as const) {
    if (filter[key]) {
      parts.push(`m.${key} = ?`);
      params.push(filter[key]!);
    }
  }
  return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
};

export const createMeeting = (
  data: Pick<IMeeting, 'userId' | 'firebaseUid' | 'title' | 'videoPath' | 'videoUrl' | 'source'> &
    Partial<Omit<IMeeting, '_id'>>
) => insert<IMeeting>('meetings', { status: 'uploaded', progress: 0, language: 'english', summaryLanguage: 'english', ...data });

export const findMeetingById = (id: string) => getOne<IMeeting>('meetings', '_id = ?', id);
export const findUserMeeting = (id: string, userId: string) =>
  getOne<IMeeting>('meetings', '_id = ? AND userId = ?', id, userId);

export const listMeetings = (filter: MeetingFilter, limit: number, offset: number) => {
  const { where, params } = meetingWhere(filter);
  return db()
    .prepare(`SELECT m.* FROM meetings m ${where} ORDER BY m.createdAt DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
    .map((row) => fromRow<IMeeting>('meetings', row)!);
};

// For the admin list: the owner's email and name, in the shape the old API returned
export const listMeetingsWithOwner = (filter: MeetingFilter, limit: number, offset: number) => {
  const { where, params } = meetingWhere(filter);
  return db()
    .prepare(
      `SELECT m.*, u.email AS ownerEmail, u.displayName AS ownerName FROM meetings m
       LEFT JOIN users u ON u._id = m.userId ${where} ORDER BY m.createdAt DESC LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset)
    .map((row) => {
      const { ownerEmail, ownerName, ...meeting } = row;
      return { ...meeting, userId: { _id: meeting.userId, email: ownerEmail, displayName: ownerName } };
    });
};

export const countMeetings = (filter: MeetingFilter = {}) => {
  const { where, params } = meetingWhere(filter);
  return Number(db().prepare(`SELECT COUNT(*) AS n FROM meetings m ${where}`).get(...params)!.n);
};

export const updateMeeting = (id: string, patch: Partial<Omit<IMeeting, keyof Stored>>) =>
  update('meetings', '_id = ?', [id], patch);

// Transcript, summary and analytics go with it (ON DELETE CASCADE)
export const deleteMeeting = (id: string) => db().prepare('DELETE FROM meetings WHERE _id = ?').run(id);

// ---- Transcripts ----

export const findTranscript = (meetingId: string) => getOne<ITranscript>('transcripts', 'meetingId = ?', meetingId);

// One transcript per meeting: a new one replaces any left by an earlier attempt
export const replaceTranscript = (data: Omit<ITranscript, keyof Stored> & Partial<Stored>) =>
  inTransaction(() => {
    db().prepare('DELETE FROM transcripts WHERE meetingId = ?').run(data.meetingId);
    return insert<ITranscript>('transcripts', data);
  });

export const updateTranscript = (meetingId: string, patch: Partial<Omit<ITranscript, keyof Stored>>) =>
  update('transcripts', 'meetingId = ?', [meetingId], patch);

// ---- Summaries ----

export const findSummary = (meetingId: string) => getOne<ISummary>('summaries', 'meetingId = ?', meetingId);

export const replaceSummary = (data: Omit<ISummary, keyof Stored> & Partial<Stored>) =>
  inTransaction(() => {
    db().prepare('DELETE FROM summaries WHERE meetingId = ?').run(data.meetingId);
    return insert<ISummary>('summaries', data);
  });

// ---- Analytics ----

export const findAnalytics = (meetingId: string) =>
  getOne<IMeetingAnalytics>('meeting_analytics', 'meetingId = ?', meetingId);

// Keeps existing counts if the meeting was processed before
export const ensureAnalytics = (meetingId: string, userId: string) => {
  const stamp = now();
  db()
    .prepare(
      `INSERT OR IGNORE INTO meeting_analytics (_id, meetingId, userId, viewCount, shareCount, downloadCount, createdAt, updatedAt)
       VALUES (?, ?, ?, 0, 0, 0, ?, ?)`
    )
    .run(newId(), meetingId, userId, stamp, stamp);
};

export const recordView = (meetingId: string) => {
  const stamp = now();
  db()
    .prepare('UPDATE meeting_analytics SET viewCount = viewCount + 1, lastViewedAt = ?, updatedAt = ? WHERE meetingId = ?')
    .run(stamp, stamp, meetingId);
};

export const analyticsTotals = () => {
  const row = db()
    .prepare(
      `SELECT COALESCE(SUM(viewCount), 0) AS totalViews, COALESCE(SUM(shareCount), 0) AS totalShares,
              COALESCE(SUM(downloadCount), 0) AS totalDownloads FROM meeting_analytics`
    )
    .get()!;
  return { totalViews: Number(row.totalViews), totalShares: Number(row.totalShares), totalDownloads: Number(row.totalDownloads) };
};

// ---- Copying in old data (migration from MongoDB) ----

// Inserts a stored record as it is (keeping its id and dates); an existing one with the same id is replaced.
// Fields the table has no column for (e.g. MongoDB's "__v") are skipped.
export const importRecord = (table: Table, doc: Record<string, unknown>) => {
  const known = new Set(db().prepare(`PRAGMA table_info(${table})`).all().map((c) => String(c.name)));
  const columns = Object.keys(doc).filter((key) => doc[key] !== undefined && doc[key] !== null && known.has(key));
  db()
    .prepare(`INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    .run(...columns.map((key) => toColumn(doc[key])));
};

export { inTransaction };

// One-time copy of the old MongoDB (Atlas) data into the local SQLite file.
// Run from the folder that holds .env and uploads/ (backend/ in development,
// %APPDATA%\MeetingMind for the desktop app):
//   npx tsx <path>/src/scripts/migrate-mongo-to-sqlite.ts
// Only meetings whose video file is in this folder's uploads/ are copied (plus all users), so the
// development and desktop databases each get their own meetings. Safe to run again: records are
// replaced by id, nothing is deleted from MongoDB.
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { MongoClient, ObjectId } from 'mongodb';
import { databasePath, importRecord, inTransaction, openDatabase } from '../db/index.js';

dotenv.config({ path: process.env.ENV_FILE || path.join(process.cwd(), '.env') });

// ObjectId -> hex string, Date -> ISO text, everything else unchanged
const plain = (value: any): any => {
  if (value instanceof ObjectId) return value.toHexString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([k]) => k !== '__v').map(([k, v]) => [k, plain(v)]));
  }
  return value;
};

const main = async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set in .env, so there is nothing to copy from.');

  const uploadsDir = path.join(process.cwd(), 'uploads');
  const hasVideo = (meeting: any) =>
    [meeting.videoUrl && path.basename(String(meeting.videoUrl)), meeting.videoPath && path.basename(String(meeting.videoPath))]
      .filter(Boolean)
      .some((name) => fs.existsSync(path.join(uploadsDir, name as string)));

  console.log('Reading MongoDB...');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 20000 });
  await client.connect();
  try {
    const mongo = client.db();
    const [users, meetings, transcripts, summaries, analytics] = await Promise.all(
      ['users', 'meetings', 'transcripts', 'summaries', 'meetinganalytics'].map((name) =>
        mongo.collection(name).find().toArray().then((docs) => docs.map(plain))
      )
    );

    const keptMeetings = meetings.filter(hasVideo);
    const keptIds = new Set(keptMeetings.map((m) => m._id));
    const forKept = (docs: any[]) => docs.filter((d) => keptIds.has(d.meetingId));

    openDatabase();
    const counts: Record<string, number> = {};
    const failures: string[] = [];
    inTransaction(() => {
      const copy = (table: Parameters<typeof importRecord>[0], docs: any[]) => {
        counts[table] = 0;
        for (const doc of docs) {
          try {
            importRecord(table, doc);
            counts[table]++;
          } catch (error: any) {
            failures.push(`${table} ${doc._id}: ${error.message}`);
          }
        }
      };
      copy('users', users);
      copy('meetings', keptMeetings);
      copy('transcripts', forKept(transcripts));
      copy('summaries', forKept(summaries));
      copy('meeting_analytics', forKept(analytics));
    });

    console.log(`Copied into ${databasePath()}:`);
    for (const [table, n] of Object.entries(counts)) console.log(`  ${table}: ${n}`);
    console.log(`  meetings skipped (video not in ${uploadsDir}): ${meetings.length - keptMeetings.length}`);
    if (failures.length) {
      console.log(`Could not copy ${failures.length}:`);
      failures.forEach((f) => console.log('  ' + f));
    }
  } finally {
    await client.close();
  }
};

main().catch((error) => {
  console.error('Migration failed:', error.message);
  process.exit(1);
});

import mongoose, { Schema, Document, Types } from 'mongoose';

export const SPOKEN_LANGUAGES = ['english', 'bengali'] as const;
export const SUMMARY_LANGUAGES = ['english', 'bengali'] as const;
export type SpokenLanguage = (typeof SPOKEN_LANGUAGES)[number];
export type SummaryLanguage = (typeof SUMMARY_LANGUAGES)[number];

export interface IMeeting extends Document {
  userId: Types.ObjectId;
  firebaseUid: string;
  title: string;
  description?: string;
  videoPath: string;
  videoUrl: string;
  thumbnailUrl?: string;
  source: 'chrome-extension' | 'manual-upload' | 'screen-recording';
  status: 'uploaded' | 'processing' | 'transcribing' | 'summarizing' | 'completed' | 'failed';
  errorMessage?: string;
  durationSeconds?: number;
  progress: number; // 0-100 while processing
  language: SpokenLanguage; // language spoken in the video
  summaryLanguage: SummaryLanguage; // language the summary is written in
  createdAt: Date;
  updatedAt: Date;
}

const MeetingSchema = new Schema<IMeeting>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    firebaseUid: {
      type: String,
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      trim: true,
    },
    videoPath: {
      type: String,
      required: true,
    },
    videoUrl: {
      type: String,
      required: true,
    },
    thumbnailUrl: {
      type: String,
    },
    source: {
      type: String,
      enum: ['chrome-extension', 'manual-upload', 'screen-recording'],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['uploaded', 'processing', 'transcribing', 'summarizing', 'completed', 'failed'],
      default: 'uploaded',
      index: true,
    },
    errorMessage: {
      type: String,
    },
    durationSeconds: {
      type: Number,
    },
    progress: {
      type: Number,
      default: 0,
    },
    language: {
      type: String,
      enum: SPOKEN_LANGUAGES,
      default: 'english',
    },
    summaryLanguage: {
      type: String,
      enum: SUMMARY_LANGUAGES,
      default: 'english',
    },
  },
  {
    timestamps: true,
  }
);

export const Meeting = mongoose.model<IMeeting>('Meeting', MeetingSchema);

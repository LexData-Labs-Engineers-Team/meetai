import mongoose, { Schema, Document, Types } from 'mongoose';

export interface ITranscriptSegment {
  start: number; // seconds from the start of the video
  end: number;
  text: string;
}

export interface ITranscript extends Document {
  meetingId: Types.ObjectId;
  rawTranscript: string;
  cleanedTranscript?: string;
  segments: ITranscriptSegment[];
  rawSegments?: ITranscriptSegment[]; // speech-to-text output before the Bangla spelling correction
  language: string;
  confidenceScore?: number;
  wordCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const TranscriptSchema = new Schema<ITranscript>(
  {
    meetingId: {
      type: Schema.Types.ObjectId,
      ref: 'Meeting',
      required: true,
      unique: true,
      index: true,
    },
    rawTranscript: {
      type: String,
      required: true,
    },
    cleanedTranscript: {
      type: String,
    },
    // Timed pieces of the transcript, used to link text and events to the video
    segments: {
      type: [
        {
          _id: false,
          start: { type: Number, required: true },
          end: { type: Number, required: true },
          text: { type: String, required: true },
        },
      ],
      default: [],
    },
    rawSegments: {
      type: [{ _id: false, start: Number, end: Number, text: String }],
      default: undefined,
    },
    language: {
      type: String,
      default: 'en',
    },
    confidenceScore: {
      type: Number,
      min: 0,
      max: 1,
    },
    wordCount: {
      type: Number,
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

export const Transcript = mongoose.model<ITranscript>('Transcript', TranscriptSchema);

import mongoose, { Schema, Document, Types } from 'mongoose';

// Times are seconds from the start of the video.
export interface IChapter {
  start: number;
  title: string;
  description: string;
}

export interface ITimedActionItem {
  time: number | null;
  description: string;
  assignee?: string;
}

export interface IKeyQuestion {
  time: number | null;
  question: string;
  answer?: string;
}

export interface ISummary extends Document {
  meetingId: Types.ObjectId;
  transcriptId: Types.ObjectId;
  summaryText: string;
  keyPoints: string[];
  actionItems: string[];
  chapters: IChapter[];
  timedActionItems: ITimedActionItem[];
  keyQuestions: IKeyQuestion[];
  topics: string[];
  participants: string[];
  sentiment: 'positive' | 'neutral' | 'negative';
  createdAt: Date;
  updatedAt: Date;
}

const SummarySchema = new Schema<ISummary>(
  {
    meetingId: {
      type: Schema.Types.ObjectId,
      ref: 'Meeting',
      required: true,
      unique: true,
      index: true,
    },
    transcriptId: {
      type: Schema.Types.ObjectId,
      ref: 'Transcript',
      required: true,
    },
    summaryText: {
      type: String,
      required: true,
    },
    keyPoints: {
      type: [String],
      default: [],
    },
    actionItems: {
      type: [String],
      default: [],
    },
    chapters: {
      type: [
        {
          _id: false,
          start: { type: Number, required: true },
          title: { type: String, required: true },
          description: { type: String, default: '' },
        },
      ],
      default: [],
    },
    timedActionItems: {
      type: [
        {
          _id: false,
          time: { type: Number, default: null },
          description: { type: String, required: true },
          assignee: { type: String },
        },
      ],
      default: [],
    },
    keyQuestions: {
      type: [
        {
          _id: false,
          time: { type: Number, default: null },
          question: { type: String, required: true },
          answer: { type: String },
        },
      ],
      default: [],
    },
    topics: {
      type: [String],
      default: [],
    },
    participants: {
      type: [String],
      default: [],
    },
    sentiment: {
      type: String,
      enum: ['positive', 'neutral', 'negative'],
      default: 'neutral',
    },
  },
  {
    timestamps: true,
  }
);

export const Summary = mongoose.model<ISummary>('Summary', SummarySchema);

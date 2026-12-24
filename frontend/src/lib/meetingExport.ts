// Downloads for a meeting: the summary as PDF, Word or text, and the recording video.
import { AlignmentType, Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { formatTime } from "@/lib/time";

interface Segment {
  start: number;
  end: number;
  text: string;
}

export interface ExportMeeting {
  title: string;
  createdAt: string;
  durationSeconds?: number;
  summaryLanguage?: string;
  language?: string;
  videoUrl?: string;
  summary?: {
    summaryText?: string;
    keyPoints?: string[];
    chapters?: { start: number; title: string; description?: string }[];
    timedActionItems?: { time: number | null; description: string; assignee?: string }[];
    actionItems?: string[];
    keyQuestions?: { time: number | null; question: string; answer?: string }[];
    topics?: string[];
    participants?: string[];
  } | null;
  transcript?: { segments?: Segment[]; cleanedTranscript?: string; rawTranscript?: string } | null;
}

// One simple document model, written out as PDF (HTML), Word or text
interface Block {
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
  timed?: { time: string; text: string; note?: string }[];
}

interface SummaryDocument {
  title: string;
  meta: string;
  blocks: Block[];
}

const LABELS = {
  english: {
    date: "Date",
    length: "Length",
    summary: "Summary",
    keyPoints: "Key points",
    chapters: "Chapters",
    actions: "Action items",
    questions: "Questions asked",
    answer: "Answer",
    owner: "Responsible",
    topics: "Topics",
    participants: "Participants",
    transcript: "Transcript",
    made: "Made with MeetingMind",
  },
  bengali: {
    date: "তারিখ",
    length: "দৈর্ঘ্য",
    summary: "সারসংক্ষেপ",
    keyPoints: "মূল বিষয়",
    chapters: "অধ্যায়",
    actions: "করণীয়",
    questions: "প্রশ্নোত্তর",
    answer: "উত্তর",
    owner: "দায়িত্বে",
    topics: "বিষয়বস্তু",
    participants: "অংশগ্রহণকারী",
    transcript: "ট্রান্সক্রিপ্ট",
    made: "MeetingMind দিয়ে তৈরি",
  },
};

export const buildSummaryDocument = (m: ExportMeeting): SummaryDocument => {
  const L = LABELS[(m.summaryLanguage || m.language) === "bengali" ? "bengali" : "english"];
  const s = m.summary ?? {};
  const date = new Date(m.createdAt).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" });
  const meta = [`${L.date}: ${date}`, m.durationSeconds ? `${L.length}: ${formatTime(m.durationSeconds)}` : ""]
    .filter(Boolean)
    .join("   ·   ");

  const blocks: Block[] = [];
  if (s.summaryText) blocks.push({ heading: L.summary, paragraphs: s.summaryText.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean) });
  if (s.keyPoints?.length) blocks.push({ heading: L.keyPoints, bullets: s.keyPoints });
  if (s.chapters?.length) {
    blocks.push({
      heading: L.chapters,
      timed: s.chapters.map((c) => ({ time: formatTime(c.start), text: c.title, note: c.description })),
    });
  }
  const actions = s.timedActionItems?.length
    ? s.timedActionItems
    : (s.actionItems ?? []).map((description) => ({ time: null, description, assignee: undefined }));
  if (actions.length) {
    blocks.push({
      heading: L.actions,
      timed: actions.map((a) => ({
        time: formatTime(a.time),
        text: a.description,
        note: a.assignee ? `${L.owner}: ${a.assignee}` : undefined,
      })),
    });
  }
  if (s.keyQuestions?.length) {
    blocks.push({
      heading: L.questions,
      timed: s.keyQuestions.map((q) => ({
        time: formatTime(q.time),
        text: q.question,
        note: q.answer ? `${L.answer}: ${q.answer}` : undefined,
      })),
    });
  }
  if (s.topics?.length) blocks.push({ heading: L.topics, paragraphs: [s.topics.join(", ")] });
  if (s.participants?.length) blocks.push({ heading: L.participants, paragraphs: [s.participants.join(", ")] });

  const segments = m.transcript?.segments ?? [];
  if (segments.length) {
    blocks.push({ heading: L.transcript, timed: segments.map((seg) => ({ time: formatTime(seg.start), text: seg.text.trim() })) });
  } else {
    const text = m.transcript?.cleanedTranscript || m.transcript?.rawTranscript;
    if (text) blocks.push({ heading: L.transcript, paragraphs: [text] });
  }
  return { title: m.title, meta, blocks };
};

// ---------- file names and saving ----------

export const safeFileName = (title: string) =>
  title.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "Meeting";

const saveBlob = (blob: Blob, fileName: string) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

// ---------- text ----------

export const downloadSummaryText = (m: ExportMeeting) => {
  const doc = buildSummaryDocument(m);
  const lines: string[] = [doc.title, doc.meta, ""];
  for (const block of doc.blocks) {
    lines.push(block.heading.toUpperCase(), "-".repeat(Math.min(40, block.heading.length + 4)));
    block.paragraphs?.forEach((p) => lines.push(p, ""));
    block.bullets?.forEach((b) => lines.push(`• ${b}`));
    block.timed?.forEach((t) => {
      lines.push(`${t.time ? `[${t.time}] ` : ""}${t.text}`);
      if (t.note) lines.push(`    ${t.note}`);
    });
    lines.push("");
  }
  // The byte-order mark makes Notepad and Word open Bangla text correctly
  saveBlob(new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/plain;charset=utf-8" }), `${safeFileName(m.title)} - summary.txt`);
};

// ---------- Word ----------

export const downloadSummaryWord = async (m: ExportMeeting) => {
  const doc = buildSummaryDocument(m);
  const font = "Nirmala UI"; // Windows font with English and Bangla letters
  const run = (text: string, extra: Record<string, unknown> = {}) => new TextRun({ text, font, ...extra });
  const children: Paragraph[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [run(doc.title)] }),
    new Paragraph({ spacing: { after: 240 }, children: [run(doc.meta, { color: "666666", size: 20 })] }),
  ];
  for (const block of doc.blocks) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, spacing: { before: 240 }, children: [run(block.heading)] }));
    block.paragraphs?.forEach((p) => children.push(new Paragraph({ spacing: { after: 120 }, children: [run(p)] })));
    block.bullets?.forEach((b) => children.push(new Paragraph({ bullet: { level: 0 }, children: [run(b)] })));
    block.timed?.forEach((t) => {
      children.push(
        new Paragraph({
          spacing: { before: 60 },
          children: [...(t.time ? [run(`${t.time}   `, { bold: true, color: "555555" })] : []), run(t.text)],
        })
      );
      if (t.note) children.push(new Paragraph({ indent: { left: 720 }, children: [run(t.note, { color: "555555", size: 20 })] }));
    });
  }
  children.push(
    new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { before: 360 }, children: [run(LABELS.english.made, { color: "999999", size: 16 })] })
  );
  const blob = await Packer.toBlob(new Document({ creator: "MeetingMind", title: doc.title, sections: [{ children }] }));
  saveBlob(blob, `${safeFileName(m.title)} - summary.docx`);
};

// ---------- PDF ----------

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const summaryHtml = (m: ExportMeeting): string => {
  const doc = buildSummaryDocument(m);
  const body = doc.blocks
    .map((block) => {
      const parts = [`<h2>${escapeHtml(block.heading)}</h2>`];
      block.paragraphs?.forEach((p) => parts.push(`<p>${escapeHtml(p)}</p>`));
      if (block.bullets?.length) parts.push(`<ul>${block.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`);
      if (block.timed?.length) {
        parts.push(
          `<table>${block.timed
            .map(
              (t) =>
                `<tr><td class="t">${escapeHtml(t.time)}</td><td>${escapeHtml(t.text)}${
                  t.note ? `<div class="note">${escapeHtml(t.note)}</div>` : ""
                }</td></tr>`
            )
            .join("")}</table>`
        );
      }
      return `<section>${parts.join("")}</section>`;
    })
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(doc.title)}</title><style>
  body { font-family: "Segoe UI", "Nirmala UI", "Noto Sans Bengali", sans-serif; color: #111; font-size: 11pt; line-height: 1.55; }
  h1 { font-family: Georgia, "Nirmala UI", serif; font-size: 22pt; margin: 0 0 4px; }
  .meta { color: #666; font-size: 9.5pt; margin-bottom: 18px; padding-bottom: 12px; border-bottom: 1px solid #ddd; }
  h2 { font-size: 13pt; margin: 20px 0 8px; page-break-after: avoid; }
  p { margin: 0 0 8px; }
  ul { margin: 0; padding-left: 20px; }
  li { margin-bottom: 4px; }
  table { border-collapse: collapse; width: 100%; }
  td { vertical-align: top; padding: 3px 0; }
  td.t { width: 58px; color: #666; font-variant-numeric: tabular-nums; white-space: nowrap; padding-right: 10px; }
  tr { page-break-inside: avoid; }
  .note { color: #555; font-size: 9.5pt; }
  footer { margin-top: 24px; color: #999; font-size: 8pt; text-align: right; }
</style></head><body><h1>${escapeHtml(doc.title)}</h1><div class="meta">${escapeHtml(doc.meta)}</div>${body}<footer>${LABELS.english.made}</footer></body></html>`;
};

declare global {
  interface Window {
    meetingmindDesktop?: { savePdf: (html: string, fileName: string) => Promise<string | null> };
  }
}

/** Resolves to the saved path in the desktop app, or null if cancelled (or in the browser). */
export const downloadSummaryPdf = async (m: ExportMeeting): Promise<string | null> => {
  const html = summaryHtml(m);
  const name = `${safeFileName(m.title)} - summary.pdf`;
  if (window.meetingmindDesktop?.savePdf) return window.meetingmindDesktop.savePdf(html, name);
  // Web version: the browser's print dialog has "Save as PDF"
  const win = window.open("", "_blank");
  if (!win) throw new Error("Allow pop-ups to save the PDF.");
  win.document.write(html);
  win.document.close();
  win.focus();
  win.print();
  return null;
};

// ---------- video ----------

export const downloadVideo = (m: Pick<ExportMeeting, "title" | "videoUrl">) => {
  if (!m.videoUrl) throw new Error("This meeting has no recording.");
  const url = new URL(m.videoUrl, window.location.href);
  const fileName = decodeURIComponent(url.pathname.split("/").pop() || "");
  const extension = fileName.includes(".") ? fileName.split(".").pop() : "mp4";
  // Recordings are served by the same app ("/uploads/..."): a same-address link is needed for the
  // file to be saved instead of opened.
  const apiBase = (import.meta.env.VITE_API_URL || "http://localhost:5000/api").replace(/\/api\/?$/, "");
  const href = url.pathname.startsWith("/uploads/") ? `${apiBase}${url.pathname}` : url.href;
  const a = document.createElement("a");
  a.href = href;
  a.download = `${safeFileName(m.title)}.${extension}`;
  a.target = "_blank"; // only used if the browser cannot save it directly (web version)
  document.body.appendChild(a);
  a.click();
  a.remove();
};

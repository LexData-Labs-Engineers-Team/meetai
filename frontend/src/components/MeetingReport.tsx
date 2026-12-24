import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDown, ChevronRight, Sparkles, Clock, FileText, Smile } from "lucide-react";
import { formatTime } from "@/lib/time";

// Times are seconds from the start of the recording.
export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface Chapter {
  start: number;
  title: string;
  description?: string;
}

export interface ActionItem {
  time: number | null;
  description: string;
  assignee?: string;
}

export interface KeyQuestion {
  time: number | null;
  question: string;
  answer?: string;
}

interface MeetingReportProps {
  summary?: string;
  keyPoints?: string[];
  chapters?: Chapter[];
  actionItems?: ActionItem[];
  keyQuestions?: KeyQuestion[];
  segments?: TranscriptSegment[];
  transcript?: string | null;
  stats?: {
    durationSeconds?: number;
    wordCount?: number;
    sentiment?: "positive" | "neutral" | "negative" | string;
  };
  /** Called when a timestamp is clicked, e.g. to open the recording at that moment. */
  onSeek?: (seconds: number) => void;
}

const sentimentStyle: Record<string, string> = {
  positive: "bg-green-500/15 text-green-700 border-green-500/30",
  neutral: "bg-muted text-foreground border-border",
  negative: "bg-red-500/15 text-red-700 border-red-500/30",
};

function TimeBadge({ seconds, onSeek }: { seconds: number | null; onSeek?: (s: number) => void }) {
  if (seconds == null) return null;
  const label = formatTime(seconds);
  if (!onSeek) {
    return (
      <Badge variant="secondary" className="text-xs font-mono shrink-0">
        {label}
      </Badge>
    );
  }
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onSeek(seconds);
      }}
      title={`Play from ${label}`}
      className="shrink-0 rounded-md bg-secondary px-2 py-0.5 text-xs font-mono text-secondary-foreground hover:bg-primary hover:text-primary-foreground transition-colors"
    >
      ▶ {label}
    </button>
  );
}

function SectionTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return <h3 className="text-sm font-semibold flex items-center gap-2">{icon}{children}</h3>;
}

export function MeetingReport({
  summary = "",
  keyPoints = [],
  chapters = [],
  actionItems = [],
  keyQuestions = [],
  segments = [],
  transcript = null,
  stats = {},
  onSeek,
}: MeetingReportProps) {
  const [openChapters, setOpenChapters] = useState<Record<number, boolean>>({});
  const toggleChapter = (index: number) => setOpenChapters((prev) => ({ ...prev, [index]: !prev[index] }));
  const sentiment = stats.sentiment || "neutral";

  return (
    <div className="space-y-6">
      {/* Real numbers from this recording */}
      <div className="grid grid-cols-3 gap-4">
        <Card className="p-4">
          <p className="text-xs text-muted-foreground flex items-center gap-1"><Clock className="h-3 w-3" /> Duration</p>
          <p className="text-2xl font-bold mt-1">{stats.durationSeconds ? formatTime(stats.durationSeconds) : "—"}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-muted-foreground flex items-center gap-1"><FileText className="h-3 w-3" /> Words spoken</p>
          <p className="text-2xl font-bold mt-1">{stats.wordCount ? stats.wordCount.toLocaleString() : "—"}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-muted-foreground flex items-center gap-1"><Smile className="h-3 w-3" /> Sentiment</p>
          <Badge variant="outline" className={`mt-2 capitalize ${sentimentStyle[sentiment] || sentimentStyle.neutral}`}>
            {sentiment}
          </Badge>
        </Card>
      </div>

      <Tabs defaultValue="notes" className="w-full">
        <TabsList className="w-full justify-start bg-transparent border-b rounded-none h-auto p-0">
          <TabsTrigger value="notes" className="rounded-none border-b-2 border-transparent data-[state=active]:border-foreground data-[state=active]:bg-transparent">
            Summary
          </TabsTrigger>
          <TabsTrigger value="transcript" className="rounded-none border-b-2 border-transparent data-[state=active]:border-foreground data-[state=active]:bg-transparent">
            Transcript
          </TabsTrigger>
        </TabsList>

        <TabsContent value="notes" className="mt-6 space-y-8">
          {/* Summary */}
          <div className="space-y-3">
            <SectionTitle icon={<Sparkles className="h-4 w-4" />}>Overview</SectionTitle>
            <p className="text-sm text-muted-foreground leading-relaxed whitespace-pre-line">
              {summary || "No summary available."}
            </p>
          </div>

          {/* Chapters */}
          {chapters.length > 0 && (
            <div className="space-y-3">
              <SectionTitle icon={<Clock className="h-4 w-4" />}>Chapters</SectionTitle>
              <div className="space-y-2">
                {chapters.map((chapter, index) => (
                  <Collapsible key={index} open={openChapters[index]} onOpenChange={() => toggleChapter(index)}>
                    <div className="border rounded-lg p-4">
                      <CollapsibleTrigger className="w-full">
                        <div className="flex items-start gap-3 text-left">
                          {chapter.description ? (
                            openChapters[index] ? <ChevronDown className="h-4 w-4 mt-0.5 shrink-0" /> : <ChevronRight className="h-4 w-4 mt-0.5 shrink-0" />
                          ) : (
                            <span className="w-4 shrink-0" />
                          )}
                          <TimeBadge seconds={chapter.start} onSeek={onSeek} />
                          <span className="text-sm font-semibold flex-1">{chapter.title}</span>
                        </div>
                      </CollapsibleTrigger>
                      {chapter.description && (
                        <CollapsibleContent className="mt-3 ml-7">
                          <p className="text-sm text-muted-foreground">{chapter.description}</p>
                        </CollapsibleContent>
                      )}
                    </div>
                  </Collapsible>
                ))}
              </div>
            </div>
          )}

          {/* Action Items */}
          <div className="space-y-3">
            <SectionTitle icon={<span className="h-4 w-4 rounded-full bg-accent flex items-center justify-center text-xs">✓</span>}>
              Action Items
            </SectionTitle>
            {actionItems.length > 0 ? (
              <div className="space-y-2">
                {actionItems.map((item, index) => (
                  <div key={index} className="flex items-start gap-3 p-3 border rounded-lg">
                    <TimeBadge seconds={item.time} onSeek={onSeek} />
                    <div className="flex-1">
                      <p className="text-sm">{item.description}</p>
                      {item.assignee && <p className="text-xs text-muted-foreground mt-1">Assignee: {item.assignee}</p>}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No action items were found in this meeting.</p>
            )}
          </div>

          {/* Key Questions */}
          {keyQuestions.length > 0 && (
            <div className="space-y-3">
              <SectionTitle icon={<span className="h-4 w-4 rounded-full bg-accent flex items-center justify-center text-xs">?</span>}>
                Key Questions
              </SectionTitle>
              <div className="space-y-3">
                {keyQuestions.map((item, index) => (
                  <div key={index} className="border rounded-lg p-4 space-y-2">
                    <div className="flex items-start gap-2">
                      <TimeBadge seconds={item.time} onSeek={onSeek} />
                      <p className="text-sm font-medium flex-1">{item.question}</p>
                    </div>
                    {item.answer && (
                      <p className="text-xs text-muted-foreground ml-1">
                        <span className="font-semibold">Answer:</span> {item.answer}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Key Points */}
          {keyPoints.length > 0 && (
            <div className="space-y-3">
              <SectionTitle icon={<span className="h-4 w-4 rounded-full bg-accent flex items-center justify-center text-xs">•</span>}>
                Key Points
              </SectionTitle>
              <ul className="space-y-1.5">
                {keyPoints.map((point, index) => (
                  <li key={index} className="text-sm text-muted-foreground flex items-start gap-2">
                    <span className="mt-0.5">•</span>
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </TabsContent>

        <TabsContent value="transcript" className="mt-6">
          <Card className="p-6">
            {segments.length > 0 ? (
              <div className="space-y-2">
                {segments.map((segment, index) => (
                  <div key={index} className="flex items-start gap-3">
                    <TimeBadge seconds={segment.start} onSeek={onSeek} />
                    <p className="text-sm text-foreground/90 leading-relaxed">{segment.text}</p>
                  </div>
                ))}
              </div>
            ) : transcript ? (
              <p className="text-sm text-foreground/90 whitespace-pre-wrap leading-relaxed">{transcript}</p>
            ) : (
              <p className="text-sm text-muted-foreground">
                No transcript available yet. It will appear here once processing is complete.
              </p>
            )}
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

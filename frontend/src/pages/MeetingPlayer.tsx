import { Layout } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ArrowLeft, Loader2, AlertCircle } from "lucide-react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import api from "@/services/api";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { formatTime } from "@/lib/time";
import type { Chapter, TranscriptSegment } from "@/components/MeetingReport";

// Saved video links contain the server address used at upload time (e.g. localhost:5000).
// Point /uploads links at the server this app is using now, so they work on any port.
const resolveVideoUrl = (url: string): string => {
  try {
    const parsed = new URL(url, window.location.href);
    if (!parsed.pathname.startsWith("/uploads/")) return url;
    const apiOrigin = new URL(api.defaults.baseURL || "/", window.location.href).origin;
    return `${apiOrigin}${parsed.pathname}`;
  } catch {
    return url;
  }
};

export default function MeetingPlayer() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user, loading: authLoading } = useAuth();
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [title, setTitle] = useState<string>("");
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [currentTime, setCurrentTime] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  const activeLineRef = useRef<HTMLButtonElement>(null);
  const startAt = Number(searchParams.get("t")) || 0;

  useEffect(() => {
    if (id && !authLoading && user) {
      fetchMeetingData();
    } else if (!authLoading && !user) {
      setIsLoading(false);
    }
  }, [id, authLoading, user]);

  const fetchMeetingData = async () => {
    try {
      setIsLoading(true);
      const response = await api.get(`/meetings/${id}`);
      const data = response.data;
      const meeting = data.meeting || data;

      if (meeting) {
        setTitle(meeting.title || "Meeting Recording");
        setSegments(data.transcript?.segments || []);
        setChapters(data.summary?.chapters || []);
        if (meeting.videoUrl) {
          setVideoUrl(resolveVideoUrl(meeting.videoUrl));
        } else {
          toast({
            title: "Video Unavailable",
            description: "No video recording was found for this meeting.",
            variant: "destructive",
          });
        }
      }
    } catch (error) {
      console.error("Error fetching meeting:", error);
      toast({ title: "Error", description: "Failed to load meeting details.", variant: "destructive" });
    } finally {
      setIsLoading(false);
    }
  };

  const seekTo = (seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = seconds;
    video.play().catch(() => {});
  };

  // The line being spoken right now
  const activeIndex = useMemo(() => {
    let index = -1;
    for (let i = 0; i < segments.length; i++) {
      if (segments[i].start <= currentTime + 0.25) index = i;
      else break;
    }
    return index;
  }, [segments, currentTime]);

  useEffect(() => {
    activeLineRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeIndex]);

  const hasSidePanel = segments.length > 0 || chapters.length > 0;

  return (
    <Layout>
      <div className="p-8 max-w-7xl mx-auto">
        {/* Header */}
        <div className="mb-6 flex items-center justify-between gap-4">
          <Button variant="outline" onClick={() => navigate(`/meetings/${id}`)} className="rounded-xl">
            <ArrowLeft className="h-4 w-4 mr-2" />
            Back to Summary
          </Button>
          <h1 className="text-2xl font-bold font-playfair truncate max-w-2xl">{title}</h1>
          <div className="w-32" />
        </div>

        <div className={hasSidePanel ? "grid gap-6 lg:grid-cols-[1fr_380px]" : ""}>
          {/* Video */}
          <div className="relative aspect-video bg-black border border-border rounded-xl overflow-hidden shadow-soft flex items-center justify-center">
            {isLoading ? (
              <div className="text-center">
                <Loader2 className="h-12 w-12 animate-spin mx-auto mb-4 text-white" />
                <p className="text-white">Loading video...</p>
              </div>
            ) : videoUrl ? (
              <video
                ref={videoRef}
                src={videoUrl}
                controls
                autoPlay
                className="w-full h-full object-contain"
                onLoadedMetadata={() => {
                  if (startAt > 0 && videoRef.current) videoRef.current.currentTime = startAt;
                }}
                onTimeUpdate={() => setCurrentTime(videoRef.current?.currentTime || 0)}
              >
                Your browser does not support the video tag.
              </video>
            ) : (
              <div className="text-center text-white">
                <AlertCircle className="h-12 w-12 mx-auto mb-4 text-red-500" />
                <p className="text-lg">Video not found</p>
              </div>
            )}
          </div>

          {/* Chapters and transcript, synced with the video */}
          {hasSidePanel && (
            <Card className="p-4 flex flex-col max-h-[calc(100vh-12rem)] lg:max-h-none lg:h-0 lg:min-h-full overflow-hidden">
              {chapters.length > 0 && (
                <div className="mb-4">
                  <h3 className="text-sm font-semibold mb-2">Chapters</h3>
                  <div className="flex flex-wrap gap-2">
                    {chapters.map((chapter, index) => (
                      <button
                        key={index}
                        type="button"
                        onClick={() => seekTo(chapter.start)}
                        className="rounded-md border px-2 py-1 text-xs hover:bg-accent text-left"
                        title={chapter.description}
                      >
                        <span className="font-mono mr-1">{formatTime(chapter.start)}</span>
                        {chapter.title}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {segments.length > 0 && (
                <>
                  <h3 className="text-sm font-semibold mb-2">Transcript</h3>
                  <div className="overflow-y-auto pr-1 space-y-1 flex-1">
                    {segments.map((segment, index) => {
                      const active = index === activeIndex;
                      return (
                        <button
                          key={index}
                          ref={active ? activeLineRef : undefined}
                          type="button"
                          onClick={() => seekTo(segment.start)}
                          className={`w-full text-left flex gap-2 rounded-md px-2 py-1.5 text-sm transition-colors ${
                            active ? "bg-primary text-primary-foreground" : "hover:bg-accent"
                          }`}
                        >
                          <span className={`font-mono text-xs mt-0.5 shrink-0 ${active ? "" : "text-muted-foreground"}`}>
                            {formatTime(segment.start)}
                          </span>
                          <span>{segment.text}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </Card>
          )}
        </div>
      </div>
    </Layout>
  );
}

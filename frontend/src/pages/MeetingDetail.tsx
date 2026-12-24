import { Layout } from "@/components/Layout";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Calendar, Clock, Users, Play, Loader2, AlertCircle } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { MeetingReport } from "@/components/MeetingReport";
import { useEffect, useState } from "react";
import { useToast } from "@/hooks/use-toast";
import api from "@/services/api";
import { formatTime } from "@/lib/time";
import { Progress } from "@/components/ui/progress";
import { MeetingDownloadMenu } from "@/components/MeetingDownloadMenu";
import type { ExportMeeting } from "@/lib/meetingExport";

interface MeetingData {
  _id: string;
  id: string;
  title: string;
  status: string;
  createdAt: string;
  durationSeconds: number;
  progress?: number;
  videoUrl?: string;
  errorMessage?: string;
  transcripts?: any;
  summaries?: any;
  transcript?: any; // Backend might return populated
  summary?: any;    // Backend might return populated
}

export default function MeetingDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [meeting, setMeeting] = useState<MeetingData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (id) {
      fetchMeetingData();
    }
  }, [id]);

  // While the meeting is still processing, refresh it every 3 seconds to move the progress bar
  const stillProcessing = !!meeting && meeting.status !== 'completed' && meeting.status !== 'failed';
  useEffect(() => {
    if (!stillProcessing) return;
    const timer = setInterval(() => fetchMeetingData(true), 3000);
    return () => clearInterval(timer);
  }, [stillProcessing, id]);

  const fetchMeetingData = async (silent = false) => {
    try {
      if (!silent) setIsLoading(true);
      // Use API client instead of Supabase
      const response = await api.get(`/meetings/${id}`);
      const data = response.data;

      // Check if backend returns nested structure { meeting: {...}, transcript: {...}, summary: {...} }
      // or flat structure. Based on controller, it return nested.

      let meetingData = data;
      if (data.meeting) {
        meetingData = {
          ...data.meeting,
          transcript: data.transcript,
          summary: data.summary,
          // Map id if needed (mongo _id usually)
          id: data.meeting._id || data.meeting.id
        };
      }

      if (!meetingData) {
        setError('Meeting not found');
        return;
      }

      setMeeting(meetingData);
    } catch (err: any) {
      console.error('Error fetching meeting:', err);
      if (silent) return; // a missed background refresh is retried 3 seconds later
      // Handle ID format errors (e.g. valid mongo ID)
      if (err.response?.status === 404 || err.response?.status === 400) {
        setError('Meeting not found');
      } else {
        setError(err.message || 'Failed to load meeting');
        toast({
          title: "Error",
          description: "Failed to load meeting details",
          variant: "destructive",
        });
      }
    } finally {
      setIsLoading(false);
    }
  };

  if (isLoading) {
    return (
      <Layout>
        <div className="p-8 max-w-6xl mx-auto flex items-center justify-center min-h-[400px]">
          <div className="text-center">
            <Loader2 className="h-12 w-12 animate-spin mx-auto mb-4" />
            <p className="text-muted-foreground">Loading meeting details...</p>
          </div>
        </div>
      </Layout>
    );
  }

  if (error || !meeting) {
    return (
      <Layout>
        <div className="p-8 max-w-6xl mx-auto">
          <Card className="p-8 text-center">
            <AlertCircle className="h-12 w-12 mx-auto mb-4 text-destructive" />
            <h2 className="text-2xl font-bold mb-2">Meeting Not Found</h2>
            <p className="text-muted-foreground mb-6">{error || 'This meeting does not exist or you do not have access to it.'}</p>
            <Button onClick={() => navigate("/meetings")} className="rounded-xl">
              ← Back to Meetings
            </Button>
          </Card>
        </div>
      </Layout>
    );
  }

  const formatDate = (dateString: string) => {
    try {
      return new Date(dateString).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
      });
    } catch (e) { return 'Unknown Date'; }
  };

  const formatDuration = (seconds: number | undefined) => {
    if (!seconds) return 'Unknown';
    return formatTime(seconds);
  };

  const getStatusBadge = (status: string = 'unknown') => {
    const statusColors: Record<string, string> = {
      'completed': 'bg-green-500',
      'processing': 'bg-blue-500',
      'transcribing': 'bg-yellow-500',
      'summarizing': 'bg-purple-500',
      'failed': 'bg-red-500',
      'uploaded': 'bg-gray-500',
      'unknown': 'bg-gray-400'
    };

    const displayStatus = status || 'unknown';

    return (
      <Badge className={statusColors[displayStatus] || 'bg-gray-500'}>
        {displayStatus.charAt(0).toUpperCase() + displayStatus.slice(1)}
      </Badge>
    );
  };

  // Map backend fields to component props - check both nested and flat structures
  const summary = meeting.summary || meeting.summaries;
  const transcript = meeting.transcript || meeting.transcripts;

  return (
    <Layout>
      <div className="p-8 max-w-6xl mx-auto">
        {/* Header */}
        <div className="mb-6">
          <div className="flex items-center gap-3 mb-4">
            <h1 className="text-4xl font-bold">{meeting.title}</h1>
            {getStatusBadge(meeting.status)}
          </div>
          <div className="flex flex-wrap gap-4 text-muted-foreground mb-4">
            <span className="flex items-center gap-2">
              <Calendar className="h-4 w-4" />
              {formatDate(meeting.createdAt)}
            </span>
            <span className="flex items-center gap-2">
              <Clock className="h-4 w-4" />
              {formatDuration(meeting.durationSeconds)}
            </span>
            {summary?.participants && summary.participants.length > 0 && (
              <span className="flex items-center gap-2">
                <Users className="h-4 w-4" />
                {summary.participants.length} participants
              </span>
            )}
          </div>
          {summary?.topics && summary.topics.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {summary.topics.map((tag: string, index: number) => (
                <Badge key={index} variant="outline">
                  {tag}
                </Badge>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-3 mt-4">
            {meeting.videoUrl && meeting.status === 'completed' && (
              <Button onClick={() => navigate(`/meetings/${id}/play`)} className="rounded-xl">
                <Play className="h-4 w-4 mr-2" />
                Watch Recording
              </Button>
            )}
            <MeetingDownloadMenu
              meetingId={meeting._id}
              title={meeting.title}
              status={meeting.status}
              videoUrl={meeting.videoUrl}
              data={{ ...meeting, summary, transcript } as ExportMeeting}
            />
          </div>
        </div>

        {/* Processing Status */}
        {meeting.status !== 'completed' && meeting.status !== 'failed' && (
          <Card className="p-6 mb-6" role="status" aria-live="polite">
            <div className="flex items-center gap-4">
              <Loader2 className="h-6 w-6 animate-spin" />
              <div className="flex-1">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold">Processing in progress...</h3>
                  <span className="text-sm font-medium tabular-nums">{meeting.progress ?? 0}%</span>
                </div>
                <p className="text-sm text-muted-foreground">
                  {meeting.status === 'transcribing' && 'Converting speech to text...'}
                  {meeting.status === 'summarizing' && 'Writing the summary...'}
                  {meeting.status === 'processing' && 'Processing your meeting...'}
                  {meeting.status === 'uploaded' && 'Waiting to start: one video is processed at a time...'}
                </p>
                <Progress value={meeting.progress ?? 0} className="h-2 mt-3" aria-label={`Processing: ${meeting.progress ?? 0}%`} />
              </div>
            </div>
          </Card>
        )}

        {/* Error Status */}
        {meeting.status === 'failed' && (
          <Card className="p-6 mb-6 border-destructive">
            <div className="flex items-center gap-4">
              <AlertCircle className="h-6 w-6 text-destructive" />
              <div>
                <h3 className="font-semibold text-destructive">Processing Failed</h3>
                <p className="text-sm text-muted-foreground">
                  {meeting.errorMessage || 'An error occurred while processing this meeting.'}
                </p>
              </div>
            </div>
          </Card>
        )}

        {/* Meeting Report: clicking a time opens the recording at that moment */}
        {meeting.status === 'completed' && summary && transcript && (
          <MeetingReport
            summary={summary.summaryText || summary.summary_text}
            keyPoints={summary.keyPoints || []}
            chapters={summary.chapters || []}
            actionItems={
              summary.timedActionItems?.length
                ? summary.timedActionItems
                : (summary.actionItems || []).map((item: string) => ({ time: null, description: item }))
            }
            keyQuestions={summary.keyQuestions || []}
            segments={transcript.segments || []}
            transcript={transcript.cleanedTranscript || transcript.rawTranscript}
            stats={{
              durationSeconds: meeting.durationSeconds,
              wordCount: transcript.wordCount,
              sentiment: summary.sentiment,
            }}
            onSeek={meeting.videoUrl ? (seconds) => navigate(`/meetings/${id}/play?t=${Math.floor(seconds)}`) : undefined}
          />
        )}

        {/* Back Button */}
        <div className="mt-8">
          <Button
            variant="outline"
            onClick={() => navigate("/meetings")}
            className="rounded-xl"
          >
            ← Back to Meetings
          </Button>
        </div>
      </div>
    </Layout>
  );
}

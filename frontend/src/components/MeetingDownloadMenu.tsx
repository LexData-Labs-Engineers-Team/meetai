import { useState } from "react";
import { Download, FileText, FileType, Film, Loader2, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import api from "@/services/api";
import {
  downloadSummaryPdf,
  downloadSummaryText,
  downloadSummaryWord,
  downloadVideo,
  type ExportMeeting,
} from "@/lib/meetingExport";

interface Props {
  meetingId: string;
  title: string;
  status: string;
  videoUrl?: string;
  /** The full meeting (summary and transcript), when the page already has it */
  data?: ExportMeeting;
  className?: string;
}

/** "Download" button: the summary as PDF, Word or text, or the recording video. */
export function MeetingDownloadMenu({ meetingId, title, status, videoUrl, data, className }: Props) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const summaryReady = status === "completed";

  // The meetings list has no summary details: fetch them (without counting a view)
  const loadMeeting = async (): Promise<ExportMeeting> => {
    if (data?.summary) return data;
    const { data: res } = await api.get(`/meetings/${meetingId}`, { params: { view: 0 } });
    return { ...res.meeting, summary: res.summary, transcript: res.transcript };
  };

  const run = async (label: string, action: () => Promise<unknown> | unknown) => {
    setBusy(true);
    try {
      const result = await action();
      if (typeof result === "string") toast({ title: "Saved", description: result });
    } catch (error: any) {
      toast({ variant: "destructive", title: `Could not download the ${label}`, description: error?.message || "Please try again." });
    } finally {
      setBusy(false);
    }
  };

  return (
    // The list card opens the meeting on click; clicks inside this menu must not reach it
    <div onClick={(e) => e.stopPropagation()} className={className}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" className="rounded-xl w-full" disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Download className="h-4 w-4 mr-2" />}
            Download
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel>Summary and transcript</DropdownMenuLabel>
          <DropdownMenuItem disabled={!summaryReady} onSelect={() => run("PDF", async () => downloadSummaryPdf(await loadMeeting()))}>
            <Printer className="h-4 w-4 mr-2" /> PDF document
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!summaryReady} onSelect={() => run("Word file", async () => downloadSummaryWord(await loadMeeting()))}>
            <FileType className="h-4 w-4 mr-2" /> Word document (.docx)
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!summaryReady} onSelect={() => run("text file", async () => downloadSummaryText(await loadMeeting()))}>
            <FileText className="h-4 w-4 mr-2" /> Text file (.txt)
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Recording</DropdownMenuLabel>
          <DropdownMenuItem disabled={!videoUrl} onSelect={() => run("video", () => downloadVideo({ title, videoUrl }))}>
            <Film className="h-4 w-4 mr-2" /> Video file
          </DropdownMenuItem>
          {!summaryReady && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">The summary can be downloaded when processing is finished.</p>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

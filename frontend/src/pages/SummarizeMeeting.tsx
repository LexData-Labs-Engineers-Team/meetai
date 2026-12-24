import { Layout } from "@/components/Layout";
import { ModelSetupNotice } from "@/components/ModelSetupNotice";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2, FileVideo, Sparkles } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { meetingsAPI } from "@/lib/api";

export default function SummarizeMeeting() {
  const [file, setFile] = useState<File | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [language, setLanguage] = useState<"english" | "bengali">("english");
  const [step, setStep] = useState("Uploading video");
  const [stepNumber, setStepNumber] = useState(1);
  const [percent, setPercent] = useState(0);
  const { toast } = useToast();

  // Steps shown above the progress bar: 1 upload, 2 speech to text, 3 summary
  const STEPS: Record<string, [number, string]> = {
    uploaded: [2, "Waiting to start (one video is processed at a time)"],
    processing: [2, "Starting"],
    transcribing: [2, "Converting speech to text"],
    summarizing: [3, "Writing the summary"],
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      // Check file type
      if (!selectedFile.type.startsWith('video/')) {
        toast({
          title: "Invalid file type",
          description: "Please upload a video file",
          variant: "destructive",
        });
        return;
      }
      
      // Check file size (max 5GB)
      if (selectedFile.size > 5 * 1024 * 1024 * 1024) {
        toast({
          title: "File too large",
          description: "Please upload a video smaller than 5GB",
          variant: "destructive",
        });
        return;
      }
      
      setFile(selectedFile);
      setSummary(null);
    }
  };

  const handleUploadAndProcess = async () => {
    if (!file) return;

    setIsProcessing(true);
    setStep("Uploading video");
    setStepNumber(1);
    setPercent(0);

    try {
      // Create FormData
      const formData = new FormData();
      formData.append('video', file);
      formData.append('title', file.name.replace(/\.[^/.]+$/, '')); // Remove extension
      formData.append('language', language);
      formData.append('summaryLanguage', language); // summary in the same language as the video

      // Upload to backend
      const response = await meetingsAPI.upload(formData, setPercent);
      const meetingId = response.data.id;
      setStep("Starting");
      setStepNumber(2);
      setPercent(0);

      toast({
        title: "Video Uploaded",
        description: "Processing started. This may take a few minutes...",
      });

      // Poll for completion. Errors are handled here: throwing inside the timer
      // would never reach the outer catch and would leave the button spinning.
      const startedAt = Date.now();
      const maxWaitMs = 6 * 60 * 60 * 1000; // long Bangla meetings can take hours on this PC
      let failedChecks = 0;

      const stopWithError = (message: string) => {
        clearInterval(checkStatus);
        setIsProcessing(false);
        toast({ title: "Error", description: message, variant: "destructive" });
      };

      const checkStatus = setInterval(async () => {
        try {
          const meetingResponse = await meetingsAPI.getById(meetingId);
          const meeting = meetingResponse.data.meeting;
          failedChecks = 0;
          if (STEPS[meeting.status]) {
            setStepNumber(STEPS[meeting.status][0]);
            setStep(STEPS[meeting.status][1]);
          }
          if (typeof meeting.progress === 'number') {
            setPercent((current) => Math.max(current, meeting.progress));
          }

          if (meeting.status === 'completed') {
            clearInterval(checkStatus);
            setPercent(100);
            setIsProcessing(false);

            // Get summary
            const summaryData = meetingResponse.data.summary;
            if (summaryData) {
              setSummary(summaryData.summaryText);
              toast({
                title: "Success",
                description: "Meeting summary generated successfully",
              });
            }
          } else if (meeting.status === 'failed') {
            stopWithError(meeting.errorMessage || 'Processing failed');
          } else if (Date.now() - startedAt > maxWaitMs) {
            stopWithError('Still processing after 6 hours. Check My Meetings for the result.');
          }
        } catch (error: any) {
          // One failed check is not fatal (processing continues on the server); give up after several
          failedChecks++;
          if (failedChecks >= 5) {
            stopWithError(error.response?.data?.error || error.message || 'Could not check processing status.');
          }
        }
      }, 3000); // Check every 3 seconds

    } catch (error: any) {
      console.error('Error processing video:', error);
      toast({
        title: "Error",
        description: error.response?.data?.error || error.message || "Failed to process video. Please try again.",
        variant: "destructive",
      });
      setIsProcessing(false);
    }
  };

  return (
    <Layout>
      <div className="p-8 max-w-4xl mx-auto">
        <div className="mb-8">
          <h1 className="text-4xl font-bold font-playfair mb-2">Summarize Meeting</h1>
          <p className="text-muted-foreground">Upload a meeting video to generate an AI summary</p>
        </div>

        {/* Upload Section */}
        <Card className="p-8 mb-8">
          <div className="flex flex-col items-center justify-center space-y-4">
            <div className="w-24 h-24 rounded-full bg-primary/10 flex items-center justify-center">
              <FileVideo className="h-12 w-12 text-primary" />
            </div>
            
            <div className="text-center">
              <h3 className="text-xl font-bold mb-2">Upload Meeting Video</h3>
              <p className="text-sm text-muted-foreground mb-4">
                Supported formats: MP4, MOV, AVI (Max 5GB)
              </p>
            </div>

            <div className="w-full max-w-md">
              <Input
                type="file"
                accept="video/*"
                onChange={handleFileChange}
                className="cursor-pointer"
                disabled={isProcessing}
              />
            </div>

            {file && (
              <div className="w-full max-w-md p-4 bg-muted/30 rounded-xl">
                <p className="text-sm font-medium mb-2">Selected file:</p>
                <p className="text-sm text-muted-foreground">{file.name}</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Size: {(file.size / (1024 * 1024)).toFixed(2)} MB
                </p>
              </div>
            )}

            <label className="w-full max-w-md text-sm font-medium space-y-1">
              <span>Video language</span>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as "english" | "bengali")}
                disabled={isProcessing}
                className="w-full h-10 rounded-xl border border-input bg-background px-3 text-sm"
              >
                <option value="english">English</option>
                <option value="bengali">বাংলা (Bangla)</option>
              </select>
            </label>
            <p className="w-full max-w-md text-xs text-muted-foreground">
              {language === "bengali"
                ? "The transcript and summary will be in Bangla. Bangla takes longer: about 3× the video length (a 5-minute video takes about 15 minutes)."
                : "The transcript and summary will be in English."}
            </p>
            <ModelSetupNotice language={language} />

            {isProcessing ? (
              <div
                className="w-full max-w-md rounded-xl border border-input p-4 space-y-3"
                role="status"
                aria-live="polite"
              >
                <div className="flex items-center justify-between text-sm font-medium">
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {step}...
                  </span>
                  <span className="tabular-nums">{percent}%</span>
                </div>
                <Progress value={percent} className="h-3" aria-label={`${step}: ${percent}%`} />
                <p className="text-xs text-muted-foreground">
                  Step {stepNumber} of 3 · You can open other pages; processing continues and the result is saved in
                  My Meetings.
                </p>
              </div>
            ) : (
              <Button
                onClick={handleUploadAndProcess}
                disabled={!file}
                className="w-full max-w-md rounded-xl"
                size="lg"
              >
                <Sparkles className="h-5 w-5 mr-2" />
                Generate AI Summary
              </Button>
            )}
          </div>
        </Card>

        {/* Summary Section */}
        {summary && (
          <Card className="p-8">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
                <Sparkles className="h-6 w-6 text-primary" />
              </div>
              <div>
                <h2 className="text-2xl font-bold font-playfair">AI Summary</h2>
                <p className="text-sm text-muted-foreground">Generated from your meeting video</p>
              </div>
            </div>

            <div className="prose max-w-none">
              <div className="p-6 bg-muted/30 rounded-xl">
                <p className="text-foreground/90 whitespace-pre-wrap">{summary}</p>
              </div>
            </div>

            <div className="mt-6 flex gap-3">
              <Button
                variant="outline"
                onClick={() => {
                  setFile(null);
                  setSummary(null);
                }}
                className="rounded-xl"
              >
                Summarize Another Video
              </Button>
              <Button
                onClick={() => {
                  navigator.clipboard.writeText(summary);
                  toast({
                    title: "Copied",
                    description: "Summary copied to clipboard",
                  });
                }}
                className="rounded-xl"
              >
                Copy Summary
              </Button>
            </div>
          </Card>
        )}
      </div>
    </Layout>
  );
}

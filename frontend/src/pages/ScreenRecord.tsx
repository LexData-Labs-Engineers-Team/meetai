import { Layout } from "@/components/Layout";
import { ModelSetupNotice } from "@/components/ModelSetupNotice";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import { Loader2, MonitorPlay, Square, Trash2, Circle, Download, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useToast } from "@/hooks/use-toast";
import { formatTime } from "@/lib/time";
import {
  RecordLanguage,
  cancelRecording,
  retryUpload,
  saveRecordingToFile,
  startRecording,
  stopRecording,
  useScreenRecorder,
} from "@/lib/screenRecorder";

export default function ScreenRecord() {
  const recorder = useScreenRecorder();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [language, setLanguage] = useState<RecordLanguage>(recorder.language);
  const [computerSound, setComputerSound] = useState(true);
  const [microphone, setMicrophone] = useState(true);
  const [live, setLive] = useState(true);
  const [now, setNow] = useState(Date.now());
  const transcriptEnd = useRef<HTMLDivElement>(null);

  const isRecording = recorder.status === "recording";
  const busy = recorder.status !== "idle";

  // Clock for the recording time
  useEffect(() => {
    if (!isRecording) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [isRecording]);

  // Keep the newest live words in view
  useEffect(() => {
    transcriptEnd.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [recorder.lines.length, recorder.draft]);

  const showError = (error: any, title = "Error") =>
    toast({
      title,
      description: error?.response?.data?.error || error?.message || "Something went wrong.",
      variant: "destructive",
    });

  const handleStart = async () => {
    try {
      await startRecording({ language, computerSound, microphone, live });
    } catch (error) {
      showError(error, "Could not start recording");
    }
  };

  const openMeeting = (meetingId: string) => {
    toast({ title: "Recording saved", description: "The transcript and summary are being made now." });
    navigate(`/meetings/${meetingId}`);
  };

  const handleStop = async () => {
    try {
      openMeeting(await stopRecording());
    } catch (error) {
      showError(error, "Could not upload the recording");
    }
  };

  const handleRetry = async () => {
    try {
      openMeeting(await retryUpload());
    } catch (error) {
      showError(error, "Could not upload the recording");
    }
  };

  const elapsed = isRecording && recorder.startedAt ? (now - recorder.startedAt) / 1000 : 0;

  return (
    <Layout>
      <div className="p-8 max-w-4xl mx-auto">
        <div className="mb-8">
          <h1 className="text-4xl font-bold font-playfair mb-2">Screen Record</h1>
          <p className="text-muted-foreground">
            Record your screen and sound, then get a transcript and summary
          </p>
        </div>

        <Card className="p-8 mb-8">
          <div className="flex flex-col items-center justify-center space-y-4">
            <div
              className={`w-24 h-24 rounded-full flex items-center justify-center ${
                isRecording ? "bg-red-100" : "bg-primary/10"
              }`}
            >
              {isRecording ? (
                <Circle className="h-12 w-12 text-red-600 fill-red-600 animate-pulse" />
              ) : (
                <MonitorPlay className="h-12 w-12 text-primary" />
              )}
            </div>

            {isRecording ? (
              <div className="text-center" role="status" aria-live="polite">
                <h3 className="text-xl font-bold mb-1 text-red-600">Recording</h3>
                <p className="text-3xl font-semibold tabular-nums">{formatTime(elapsed)}</p>
                <p className="text-sm text-muted-foreground mt-2">
                  You can switch to Zoom, Meet, YouTube or any window. Come back here and press Stop when done.
                </p>
              </div>
            ) : (
              <div className="text-center">
                <h3 className="text-xl font-bold mb-2">Record Your Screen</h3>
                <p className="text-sm text-muted-foreground">
                  Records the whole main screen. The recording is saved in My Meetings with its transcript and
                  summary.
                </p>
              </div>
            )}

            {!isRecording && recorder.status !== "uploading" && (
              <div className="w-full max-w-md space-y-4">
                <label className="block text-sm font-medium space-y-1">
                  <span>Spoken language</span>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value as RecordLanguage)}
                    disabled={busy}
                    className="w-full h-10 rounded-xl border border-input bg-background px-3 text-sm"
                  >
                    <option value="english">English</option>
                    <option value="bengali">বাংলা (Bangla)</option>
                  </select>
                </label>
                <ModelSetupNotice language={language} />

                <div className="space-y-3">
                  <label className="flex items-start gap-3 text-sm cursor-pointer">
                    <Checkbox
                      checked={computerSound}
                      onCheckedChange={(v) => setComputerSound(v === true)}
                      disabled={busy}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-medium">Computer sound</span>
                      <span className="block text-xs text-muted-foreground">
                        Other people in Zoom / Meet, videos, anything you hear
                      </span>
                    </span>
                  </label>
                  <label className="flex items-start gap-3 text-sm cursor-pointer">
                    <Checkbox
                      checked={microphone}
                      onCheckedChange={(v) => setMicrophone(v === true)}
                      disabled={busy}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-medium">Microphone</span>
                      <span className="block text-xs text-muted-foreground">Your own voice</span>
                    </span>
                  </label>
                  <label className="flex items-start gap-3 text-sm cursor-pointer">
                    <Checkbox
                      checked={live}
                      onCheckedChange={(v) => setLive(v === true)}
                      disabled={busy}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-medium">Show live transcript</span>
                      <span className="block text-xs text-muted-foreground">
                        {language === "bengali"
                          ? "Bangla text appears about 10–20 seconds after it is spoken."
                          : "Words appear about a second after they are spoken."}
                      </span>
                    </span>
                  </label>
                </div>
              </div>
            )}

            {recorder.status === "uploading" ? (
              <div className="w-full max-w-md rounded-xl border border-input p-4 space-y-3" role="status" aria-live="polite">
                <div className="flex items-center justify-between text-sm font-medium">
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Saving the recording...
                  </span>
                  <span className="tabular-nums">{recorder.uploadPercent}%</span>
                </div>
                <Progress value={recorder.uploadPercent} className="h-3" />
                <p className="text-xs text-muted-foreground">
                  After this, the transcript and summary are made. You will see the progress on the meeting page.
                </p>
              </div>
            ) : isRecording ? (
              <div className="w-full max-w-md flex gap-3">
                <Button onClick={handleStop} size="lg" className="flex-1 rounded-xl bg-red-600 hover:bg-red-700 text-white">
                  <Square className="h-4 w-4 mr-2 fill-current" />
                  Stop & Summarize
                </Button>
                <Button
                  onClick={() => cancelRecording()}
                  size="lg"
                  variant="outline"
                  className="rounded-xl"
                  title="Stop and throw the recording away"
                >
                  <Trash2 className="h-4 w-4 mr-2" />
                  Discard
                </Button>
              </div>
            ) : (
              <Button
                onClick={handleStart}
                disabled={busy || (!computerSound && !microphone)}
                size="lg"
                className="w-full max-w-md rounded-xl bg-red-600 hover:bg-red-700 text-white"
              >
                {recorder.status === "starting" ? (
                  <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                ) : (
                  <Circle className="h-5 w-5 mr-2 fill-current" />
                )}
                Start Recording
              </Button>
            )}

            {recorder.warning && isRecording && (
              <p className="w-full max-w-md rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                {recorder.warning}
              </p>
            )}

            {recorder.hasSavedRecording && recorder.status === "idle" && (
              <div className="w-full max-w-md rounded-xl border border-destructive/40 bg-destructive/5 p-4 space-y-3">
                <p className="text-sm">The last recording could not be uploaded. It is not lost yet:</p>
                <div className="flex gap-3">
                  <Button onClick={handleRetry} variant="outline" className="rounded-xl">
                    <RotateCcw className="h-4 w-4 mr-2" />
                    Try again
                  </Button>
                  <Button onClick={saveRecordingToFile} variant="outline" className="rounded-xl">
                    <Download className="h-4 w-4 mr-2" />
                    Save to file
                  </Button>
                </div>
              </div>
            )}
          </div>
        </Card>

        {(isRecording && recorder.live) || recorder.lines.length > 0 ? (
          <Card className="p-8">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-2xl font-bold font-playfair">Live Transcript</h2>
              {isRecording && (
                <span className="text-xs text-muted-foreground flex items-center gap-2">
                  {recorder.liveWaiting > 0 ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Converting speech to text
                    </>
                  ) : recorder.hearing ? (
                    <>
                      <span className="relative flex h-2 w-2">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-500 opacity-75" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-green-500" />
                      </span>
                      Hearing sound
                    </>
                  ) : (
                    "Listening..."
                  )}
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground mb-4">
              This is a quick preview. The final transcript and summary are made properly after you stop.
            </p>
            {recorder.liveError && <p className="text-xs text-destructive mb-3">{recorder.liveError}</p>}
            <div className="max-h-[420px] overflow-y-auto space-y-2 pr-2" aria-live="polite">
              {recorder.lines.length === 0 && !recorder.draft ? (
                <p className="text-sm text-muted-foreground">
                  {recorder.hearing ? "Writing down the words..." : "The first words will appear here as soon as someone speaks."}
                </p>
              ) : (
                recorder.lines.map((line, i) => (
                  <div key={`${line.start}-${i}`} className="flex gap-3 text-sm">
                    <span className="text-muted-foreground tabular-nums w-12 shrink-0">{formatTime(line.start)}</span>
                    <span className="text-foreground/90">{line.text}</span>
                  </div>
                ))
              )}
              {recorder.draft && (
                <div className="flex gap-3 text-sm">
                  <span className="text-muted-foreground tabular-nums w-12 shrink-0">{formatTime(recorder.draftStart)}</span>
                  <span className="text-foreground/60 italic">
                    {recorder.draft}
                    <span className="ml-0.5 inline-block w-1.5 h-3.5 align-middle bg-foreground/40 animate-pulse" />
                  </span>
                </div>
              )}
              <div ref={transcriptEnd} />
            </div>
          </Card>
        ) : null}
      </div>
    </Layout>
  );
}

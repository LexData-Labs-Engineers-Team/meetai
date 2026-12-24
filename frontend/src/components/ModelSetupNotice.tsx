import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { api } from "@/lib/api";

type Language = "english" | "bengali";

interface SetupItem {
  language: Language;
  status: string;
  optional?: boolean; // not needed to start (e.g. the fast live-text model)
  doneBytes: number;
  totalBytes: number;
}

interface SetupStatus {
  ready: Record<Language, boolean>;
  items: SetupItem[];
}

/**
 * On a new PC the AI models download in the background after the first start. This shows how
 * far the models for the chosen language are, and says that a video waits for them.
 */
export function ModelSetupNotice({ language }: { language: Language }) {
  const [status, setStatus] = useState<SetupStatus | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const { data } = await api.get<SetupStatus>("/setup/status");
        if (stopped) return;
        setStatus(data);
        if (data.ready.english && data.ready.bengali) return; // everything is there: stop asking
      } catch {
        // older server without the setup step: nothing to show
        return;
      }
      timer = setTimeout(poll, 3000);
    };
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  if (!status || status.ready[language]) return null;

  const mine = status.items.filter((i) => i.language === language && !i.optional);
  const total = mine.reduce((n, i) => n + i.totalBytes, 0);
  const done = mine.reduce((n, i) => n + (i.status === "ready" ? i.totalBytes : i.doneBytes), 0);
  const percent = total ? Math.floor((done / total) * 100) : 0;
  const failed = mine.some((i) => i.status === "failed");
  const name = language === "bengali" ? "Bangla" : "English";

  return (
    <div className="w-full max-w-md rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status">
      <div className="flex items-center gap-2 font-medium">
        <Download className="h-4 w-4 flex-shrink-0" />
        {failed ? `The ${name} AI models could not be downloaded` : `The ${name} AI models are downloading: ${percent}%`}
      </div>
      <p className="mt-1 text-xs">
        {failed
          ? "Check the internet connection, then close MeetingMind and open it again."
          : `You can already upload or record. Processing starts by itself when the download is finished.`}
      </p>
    </div>
  );
}

// Screen recording for the "Screen Record" page. It lives outside React, so a recording keeps
// going when the user opens other pages. While recording, the sound is also sent to the server
// for a live transcript preview; after Stop, the whole recording is uploaded and goes through
// the normal transcript + summary steps.
import { useSyncExternalStore } from "react";
import { meetingsAPI } from "./api";

export type RecordLanguage = "english" | "bengali";

export interface LiveLine {
  start: number;
  end: number;
  text: string;
}

export interface RecorderState {
  status: "idle" | "starting" | "recording" | "uploading";
  language: RecordLanguage;
  live: boolean;
  startedAt: number | null;
  lines: LiveLine[];
  draft: string; // live words not fixed as a line yet; replaced about every second
  draftStart: number; // seconds into the recording where the draft starts
  hearing: boolean; // sound is coming in right now
  liveWaiting: number; // 1 while a Bangla piece is being turned into text
  liveError: string | null;
  uploadPercent: number;
  hasSavedRecording: boolean; // a recording that failed to upload can still be saved to disk
  warning: string | null; // e.g. microphone blocked, recording continues without it
}

export interface StartOptions {
  language: RecordLanguage;
  computerSound: boolean;
  microphone: boolean;
  live: boolean;
}

// Live text. English: the words not written down yet are sent about every second and come back
// as draft text (about 0.5 s of work each time); at a pause they are fixed as timed lines.
// Bangla's speech model needs 5 seconds or more per run on a CPU, so drafts would fall behind:
// it only gets fixed lines, from longer stretches of sound. When the computer is slow, the next
// request simply carries more sound, so the live text never builds up a queue.
const LIVE_RATE = 16_000; // samples per second, as the speech model wants
const LIVE_SETTINGS: Record<RecordLanguage, { drafts: boolean; firstLine: number; lineAfter: number; maxLine: number }> = {
  english: { drafts: true, firstLine: 3, lineAfter: 4, maxLine: 10 },
  bengali: { drafts: false, firstLine: 4, lineAfter: 6, maxLine: 12 },
};
const DRAFT_EVERY = 0.5; // seconds of new sound before the draft is asked for again
const MAX_KEEP = 28; // seconds; the speech model hears at most 30 s at a time
const FRAME = LIVE_RATE / 10; // 100 ms, for loudness checks

let state: RecorderState = {
  status: "idle",
  language: "english",
  live: true,
  startedAt: null,
  lines: [],
  draft: "",
  draftStart: 0,
  hearing: false,
  liveWaiting: 0,
  liveError: null,
  uploadPercent: 0,
  hasSavedRecording: false,
  warning: null,
};
const listeners = new Set<() => void>();
const set = (patch: Partial<RecorderState>) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
};

// Everything for the current recording
let streams: MediaStream[] = [];
let audioContext: AudioContext | null = null;
let recorder: MediaRecorder | null = null;
let chunks: Blob[] = [];
let lastRecording: Blob | null = null;
let session = 0; // answers for an older recording are ignored
let soundCheckTimer: ReturnType<typeof setInterval> | null = null;
let hearingTimer: ReturnType<typeof setInterval> | null = null;

// Live text: the sound (16 kHz) that is not written down as lines yet
let liveNode: ScriptProcessorNode | null = null;
const liveBuffer = new Float32Array(LIVE_RATE * MAX_KEEP);
let liveLength = 0; // samples in liveBuffer
let liveStartSample = 0; // where liveBuffer starts, in samples since the recording started
let liveSent = 0; // samples the current draft covers
let liveLines = 0; // fixed-line requests done (the first one comes sooner)
let liveAbort: AbortController | null = null; // the request on its way, if any
let liveRetryAt = 0;
let resampleRatio = 3;
let resamplePos = 0;
let resampleSum = 0;
let resampleCount = 0;

const NO_SOUND_WARNING =
  "No sound is reaching the recording. Play the meeting sound and check that the computer volume is not muted or very low.";

// Watches the first seconds of sound; if all of it is silent, the transcript would be empty, so say so now.
const startSoundCheck = (analyser: AnalyserNode) => {
  const samples = new Float32Array(analyser.fftSize);
  let loudest = 0;
  let checks = 0;
  soundCheckTimer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    for (const v of samples) loudest = Math.max(loudest, Math.abs(v));
    checks++;
    const warned = state.warning?.includes(NO_SOUND_WARNING) ?? false;
    if (loudest > 0.002) {
      if (warned) set({ warning: state.warning!.replace(NO_SOUND_WARNING, "").trim() || null });
      // Sound works; quiet moments later in the meeting are normal, so stop watching.
      if (soundCheckTimer) clearInterval(soundCheckTimer);
      soundCheckTimer = null;
    } else if (checks >= 20 && !warned) {
      // 10 seconds of silence: the transcript would come out empty
      set({ warning: state.warning ? `${state.warning} ${NO_SOUND_WARNING}` : NO_SOUND_WARNING });
    }
  }, 500);
};

// Shows "Hearing sound" next to the live transcript while sound comes in
const startHearingCheck = (analyser: AnalyserNode) => {
  const samples = new Float32Array(analyser.fftSize);
  hearingTimer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let peak = 0;
    for (const v of samples) peak = Math.max(peak, Math.abs(v));
    const hearing = peak > 0.002;
    if (hearing !== state.hearing) set({ hearing });
  }, 250);
};

const pickMime = (types: string[]) => types.find((t) => MediaRecorder.isTypeSupported(t)) || "";

const releaseDevices = () => {
  streams.forEach((stream) => stream.getTracks().forEach((track) => track.stop()));
  streams = [];
  if (soundCheckTimer) clearInterval(soundCheckTimer);
  soundCheckTimer = null;
  if (hearingTimer) clearInterval(hearingTimer);
  hearingTimer = null;
  audioContext?.close().catch(() => undefined);
  audioContext = null;
};

// ---------- live text ----------

// Drops the first `count` samples (they are written down, or were silence)
const dropLive = (count: number) => {
  count = Math.max(0, Math.min(count, liveLength));
  liveBuffer.copyWithin(0, count, liveLength);
  liveLength -= count;
  liveStartSample += count;
  liveSent = Math.max(0, liveSent - count);
};

const pushLiveSample = (value: number) => {
  if (liveLength >= liveBuffer.length) dropLive(LIVE_RATE); // a very slow PC: forget the oldest second
  liveBuffer[liveLength++] = value;
};

// Computer sound arrives at 44.1 or 48 kHz; average it down to 16 kHz
const addLiveSound = (input: Float32Array) => {
  for (let i = 0; i < input.length; i++) {
    resampleSum += input[i];
    resampleCount++;
    resamplePos += 1;
    if (resamplePos >= resampleRatio) {
      resamplePos -= resampleRatio;
      pushLiveSample(resampleSum / resampleCount);
      resampleSum = 0;
      resampleCount = 0;
    }
  }
};

const frameLevel = (from: number): number => {
  let sum = 0;
  for (let i = from; i < from + FRAME; i++) sum += liveBuffer[i] * liveBuffer[i];
  return Math.sqrt(sum / FRAME);
};

const loudestFrame = (): number => {
  let loudest = 0;
  for (let f = 0; f + FRAME <= liveLength; f += FRAME) loudest = Math.max(loudest, frameLevel(f));
  return loudest;
};

// The last half second is much quieter than the speech before it: a pause between sentences
const pauseAtEnd = (loudest: number): boolean => {
  if (liveLength < FRAME * 10) return false;
  for (let f = liveLength - FRAME * 5; f + FRAME <= liveLength; f += FRAME) {
    if (frameLevel(f) > loudest * 0.15) return false;
  }
  return true;
};

const sendLive = async (final: boolean) => {
  const mySession = session;
  const myAbort = new AbortController();
  liveAbort = myAbort;
  const count = liveLength;
  const firstSample = liveStartSample;
  const showWaiting = final && !LIVE_SETTINGS[state.language].drafts;
  if (showWaiting) set({ liveWaiting: 1 });
  try {
    const { data } = await meetingsAPI.liveAudio(
      liveBuffer.subarray(0, count),
      state.language,
      firstSample / LIVE_RATE,
      final,
      myAbort.signal
    );
    if (mySession !== session) return;
    // A very slow PC may have dropped the oldest sound meanwhile
    const stillThere = count - (liveStartSample - firstSample);
    if (final) {
      dropLive(stillThere);
      liveLines++;
      set({ lines: [...state.lines, ...data.segments], draft: "", draftStart: liveStartSample / LIVE_RATE, liveError: null });
    } else {
      liveSent = Math.max(0, stillThere);
      set({ draft: data.text, draftStart: liveStartSample / LIVE_RATE, liveError: null });
    }
  } catch (error: any) {
    if (mySession !== session || myAbort.signal.aborted) return;
    set({ liveError: error.response?.data?.error || error.message || "Live text failed for a moment." });
    liveRetryAt = Date.now() + (error.response?.data?.paused ? 3000 : 2000);
  } finally {
    if (liveAbort === myAbort) liveAbort = null;
    if (showWaiting && mySession === session) set({ liveWaiting: 0 });
    if (mySession === session) pumpLive();
  }
};

// Called each time new sound arrives (about 12 times a second): decides whether to ask for text
const pumpLive = () => {
  if (liveAbort || !liveNode || state.status !== "recording" || Date.now() < liveRetryAt) return;
  const settings = LIVE_SETTINGS[state.language];
  const seconds = liveLength / LIVE_RATE;
  if (seconds < 0.5) return;
  const loudest = loudestFrame();
  if (loudest < 0.0005) {
    dropLive(liveLength - FRAME * 3); // only silence so far: keep the last 0.3 s
    return;
  }
  const lineAt = liveLines ? settings.lineAfter : settings.firstLine;
  const final = seconds >= settings.maxLine || (seconds >= lineAt && pauseAtEnd(loudest));
  if (!final && (!settings.drafts || liveLength - liveSent < DRAFT_EVERY * LIVE_RATE)) return;
  sendLive(final);
};

const startLive = (sources: MediaStreamAudioSourceNode[]) => {
  if (!audioContext) return;
  liveLength = 0;
  liveStartSample = 0;
  liveSent = 0;
  liveLines = 0;
  liveRetryAt = 0;
  resampleRatio = audioContext.sampleRate / LIVE_RATE;
  resamplePos = 0;
  resampleSum = 0;
  resampleCount = 0;
  // One input channel: stereo sound is mixed down to mono. (A ScriptProcessor is old but simple,
  // and the little work done per block, about 12 times a second, is fine on the page's thread.)
  const node = audioContext.createScriptProcessor(4096, 1, 1);
  node.onaudioprocess = (event) => {
    addLiveSound(event.inputBuffer.getChannelData(0));
    pumpLive();
  };
  sources.forEach((source) => source.connect(node));
  // The node only runs when connected to the speakers; a gain of 0 keeps it silent
  const mute = audioContext.createGain();
  mute.gain.value = 0;
  node.connect(mute);
  mute.connect(audioContext.destination);
  liveNode = node;
};

const stopLive = () => {
  if (liveNode) {
    liveNode.onaudioprocess = null;
    liveNode.disconnect();
  }
  liveNode = null;
  liveAbort?.abort(); // after Stop, the CPU is needed for the full transcript
  liveAbort = null;
  liveLength = 0;
};

// ---------- recording ----------

export const startRecording = async (options: StartOptions): Promise<void> => {
  if (state.status !== "idle") return;
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error("Screen recording is not supported here. Use the MeetingMind desktop app or Chrome.");
  }
  session++;
  set({
    status: "starting",
    language: options.language,
    live: options.live,
    lines: [],
    draft: "",
    draftStart: 0,
    hearing: false,
    liveWaiting: 0,
    liveError: null,
    uploadPercent: 0,
    warning: null,
  });

  try {
    const display = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30, max: 30 } },
      // Echo cancellation must stay off here: it removes whatever the speakers play,
      // which is exactly the computer sound we want, and the recording came out silent.
      audio: options.computerSound
        ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        : false,
    });
    streams.push(display);
    for (const track of display.getAudioTracks()) {
      await track
        .applyConstraints({ echoCancellation: false, noiseSuppression: false, autoGainControl: false })
        .catch(() => undefined);
    }

    let mic: MediaStream | null = null;
    if (options.microphone) {
      // Echo cancellation keeps the computer sound from being recorded twice through the microphone
      let micError = "";
      mic = await navigator.mediaDevices
        .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
        .catch((error) => {
          micError = /system/i.test(error?.message || "")
            ? "Windows is blocking the microphone. Turn it on in Windows Settings → Privacy → Microphone (allow apps and desktop apps)."
            : "Could not use the microphone. Check that one is connected.";
          return null;
        });
      if (mic) {
        streams.push(mic);
      } else if (options.computerSound && display.getAudioTracks().length) {
        set({ warning: `${micError} Recording computer sound only.` }); // still useful: the other people are heard
      } else {
        throw new Error(micError);
      }
    }

    // Mix computer sound and microphone into one audio track
    audioContext = new AudioContext();
    await audioContext.resume().catch(() => undefined);
    const mixer = audioContext.createMediaStreamDestination();
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 2048;
    const sources: MediaStreamAudioSourceNode[] = [];
    for (const stream of [display, mic]) {
      if (stream && stream.getAudioTracks().length) {
        const source = audioContext.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
        source.connect(mixer);
        source.connect(analyser);
        sources.push(source);
      }
    }
    if (!sources.length) {
      throw new Error(
        "No sound to record. Turn on Computer sound or Microphone (in Chrome, tick \"Share system audio\")."
      );
    }

    const recording = new MediaStream([...display.getVideoTracks(), ...mixer.stream.getAudioTracks()]);
    const videoMime = pickMime(["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm"]);
    recorder = new MediaRecorder(recording, {
      ...(videoMime ? { mimeType: videoMime } : {}),
      videoBitsPerSecond: 2_500_000,
      audioBitsPerSecond: 128_000,
    });
    chunks = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.start(1000);

    // If screen sharing is ended from outside (Chrome's "Stop sharing" button), stop recording too
    display.getVideoTracks()[0]?.addEventListener("ended", () => {
      if (state.status === "recording") stopRecording().catch(() => undefined);
    });

    set({ status: "recording", startedAt: Date.now(), hasSavedRecording: false });
    lastRecording = null;
    startSoundCheck(analyser);
    startHearingCheck(analyser);

    if (options.live) {
      // Load the speech model now, so the first words come back quickly
      meetingsAPI.liveWarmUp(options.language).catch(() => undefined);
      startLive(sources);
    }
  } catch (error: any) {
    recorder = null;
    stopLive();
    releaseDevices();
    set({ status: "idle", startedAt: null, hearing: false });
    if (error?.name === "NotAllowedError") throw new Error("Screen recording was not allowed.");
    throw error;
  }
};

const finishRecorder = (): Promise<Blob> =>
  new Promise((resolve) => {
    const done = () => resolve(new Blob(chunks, { type: "video/webm" }));
    if (!recorder || recorder.state === "inactive") return done();
    recorder.onstop = done;
    recorder.stop();
  });

const uploadRecording = async (blob: Blob): Promise<string> => {
  const startedAt = state.startedAt ? new Date(state.startedAt) : new Date();
  const title = `Screen recording ${startedAt.toLocaleDateString()} ${startedAt.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
  const formData = new FormData();
  formData.append("video", new File([blob], "screen-recording.webm", { type: "video/webm" }));
  formData.append("title", title);
  formData.append("language", state.language);
  formData.append("summaryLanguage", state.language);
  formData.append("source", "screen-recording");
  set({ status: "uploading", uploadPercent: 0 });
  try {
    const response = await meetingsAPI.upload(formData, (percent) => set({ uploadPercent: percent }));
    lastRecording = null;
    set({ status: "idle", startedAt: null, hasSavedRecording: false });
    return response.data.id as string;
  } catch (error) {
    lastRecording = blob; // keep it, so the user can retry or save it
    set({ status: "idle", hasSavedRecording: true });
    throw error;
  }
};

// Stop, upload, and start the transcript + summary. Returns the new meeting's id.
export const stopRecording = async (): Promise<string> => {
  if (state.status !== "recording") throw new Error("Not recording.");
  stopLive();
  session++; // live text still on its way is no longer needed
  // Keep the last draft words on screen as a line
  const lines = state.draft
    ? [...state.lines, { start: state.draftStart, end: state.draftStart, text: state.draft }]
    : state.lines;
  set({ status: "uploading", liveWaiting: 0, lines, draft: "", hearing: false });
  const blob = await finishRecorder();
  recorder = null;
  releaseDevices();
  return uploadRecording(blob);
};

// Stop and throw the recording away
export const cancelRecording = async (): Promise<void> => {
  stopLive();
  session++;
  if (recorder && recorder.state !== "inactive") {
    recorder.ondataavailable = null;
    recorder.stop();
  }
  recorder = null;
  chunks = [];
  releaseDevices();
  set({ status: "idle", startedAt: null, lines: [], draft: "", hearing: false, liveWaiting: 0, liveError: null });
};

export const retryUpload = async (): Promise<string> => {
  if (!lastRecording) throw new Error("No recording to upload.");
  return uploadRecording(lastRecording);
};

export const saveRecordingToFile = () => {
  if (!lastRecording) return;
  const url = URL.createObjectURL(lastRecording);
  const link = document.createElement("a");
  link.href = url;
  link.download = `screen-recording-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.webm`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useScreenRecorder = (): RecorderState => useSyncExternalStore(subscribe, () => state);

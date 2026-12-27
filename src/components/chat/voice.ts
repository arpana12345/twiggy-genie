"use client";
// Voice ordering with the browser's own Web Speech API: no key, no server, no audio stored by Twiggy.
//   listening: SpeechRecognition (Chrome, Edge, Safari; not Firefox -> the mic button is hidden)
//   speaking:  speechSynthesis
// A spoken message is sent like a typed one, so the yes gate and every guardrail still apply.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type Recognition = {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
  stop: () => void;
};

function recognitionClass(): (new () => Recognition) | undefined {
  const w = window as unknown as Record<string, new () => Recognition>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

/** Name of the default microphone, or undefined when the browser does not tell. */
async function microphoneName(): Promise<string | undefined> {
  try {
    const mics = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
    const name = (mics.find((d) => d.deviceId === "default") ?? mics[0])?.label;
    return name?.replace(/^Default - /, "") || undefined;
  } catch {
    return undefined;
  }
}

const noSubscription =() => () => {};

export function useVoiceInput(opts: { onText: (text: string) => void; onFinal: (text: string) => void }) {
  const supported = useSyncExternalStore(noSubscription, () => !!recognitionClass(), () => false);
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const active = useRef<Recognition | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  function toggle() {
    if (active.current) return active.current.stop();
    const Cls = recognitionClass();
    if (!Cls) return;
    window.speechSynthesis?.cancel(); // don't let Genie's own voice into the microphone
    const rec = new Cls();
    rec.lang = "en-IN"; // understands Indian English and most Hinglish
    rec.interimResults = true;
    let heard = "";
    let failed = false;
    rec.onresult = (e) => {
      heard = Array.from(e.results, (r) => r[0].transcript).join(" ").trim();
      opts.onText(heard);
    };
    rec.onerror = (e) => {
      failed = true;
      if (e.error === "aborted") return;
      setProblem(
        e.error === "not-allowed" || e.error === "service-not-allowed"
          ? "Microphone access is blocked. Allow it in the browser to use voice."
          : e.error === "no-speech"
            ? "I didn't hear anything. Tap the mic and try again."
            : e.error === "audio-capture"
              ? "No working microphone was found. Check the input device in your computer's sound settings."
              : "Voice isn't available right now. You can still type.",
      );
      // Silence is often the wrong microphone (e.g. Bluetooth earbuds in their case), so name the one in use.
      if (e.error === "no-speech")
        void microphoneName().then((name) => {
          if (name && !active.current) setProblem(`I didn't hear anything from "${name}". If that is the wrong microphone, change the input device in your computer's sound settings, then try again.`);
        });
    };
    rec.onend = () => {
      active.current = null;
      setListening(false);
      if (heard && !failed) opts.onFinal(heard);
    };
    active.current = rec;
    setProblem(null);
    setListening(true);
    rec.start();
  }

  return { supported, listening, problem, toggle };
}

/** Markdown -> plain words, so the voice doesn't read out "asterisk asterisk". */
export function speakable(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/₹\s?([\d,]+)/g, "$1 rupees")
    .replace(/[*_`#>|]/g, "")
    .replace(/^\s*[-•]\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function useSpeaker() {
  const supported = useSyncExternalStore(noSubscription, () => "speechSynthesis" in window, () => false);
  const speak = useCallback((text: string) => {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const words = speakable(text);
    if (!words) return;
    const u = new SpeechSynthesisUtterance(words);
    u.lang = "en-IN";
    window.speechSynthesis.speak(u);
  }, []);
  const quiet = useCallback(() => window.speechSynthesis?.cancel(), []);
  useEffect(() => quiet, [quiet]);
  return { supported, speak, quiet };
}

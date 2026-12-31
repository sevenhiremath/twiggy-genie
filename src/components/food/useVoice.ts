import { useEffect, useRef, useState } from "react";
import type { LanguageMode } from "@/components/types";
import { formatSpeechText, resolveSpeechLocale } from "@/lib/voice";

/** The browser's own speech to text. TypeScript doesn't know it yet. */
interface Listener {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}
const listenerClass = () => {
  const w = window as unknown as Record<string, (new () => Listener) | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

/** Talking to Genie, and hearing it back. Both use the browser, and hide if it can't do them. */
export function useVoice(language: LanguageMode, onHeard: (text: string) => void) {
  const [canListen, setCanListen] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const [replies, setReplies] = useState(false);
  const listener = useRef<Listener | null>(null);

  useEffect(() => {
    setCanListen(!!listenerClass());
    setCanSpeak("speechSynthesis" in window);
    return () => { listener.current?.stop(); window.speechSynthesis?.cancel(); };
  }, []);

  const stop = () => { listener.current?.stop(); window.speechSynthesis?.cancel(); };
  const listen = () => {
    const Class = listenerClass();
    if (listening || !Class) return stop();
    const l = new Class();
    l.lang = resolveSpeechLocale(language);
    l.interimResults = true;
    l.onresult = (e) => onHeard(Array.from(e.results).map((r) => r[0].transcript).join("").trim());
    l.onerror = l.onend = () => setListening(false);
    listener.current = l;
    try { l.start(); setListening(true); } catch { setListening(false); }
  };
  const speak = (text: string) => {
    const words = formatSpeechText(text);
    if (!words) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(words);
    u.lang = resolveSpeechLocale(language, text);
    window.speechSynthesis.speak(u);
  };
  const toggleReplies = () => { if (replies) window.speechSynthesis.cancel(); setReplies(!replies); };

  return { canListen, canSpeak, listening, replies, listen, speak, stop, toggleReplies };
}

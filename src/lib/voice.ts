import type { LanguageMode } from "@/lib/agent/system-prompt";

const HINGLISH_HINT_RE =
  /\b(kya|kaunsa|chahiye|mujhe|batao|nahi|teekha|tikha|bina|pyaaz|pyaz|kar\s*do|kardo|dikhao|meetha|mithai|haan|haanji|andar|khana|khaana)\b/i;

export function resolveSpeechLocale(
  languageMode: LanguageMode,
  text?: string
): "en-IN" | "hi-IN" {
  if (languageMode === "hinglish") return "hi-IN";
  if (languageMode === "en") return "en-IN";
  if (text && HINGLISH_HINT_RE.test(text)) return "hi-IN";
  return "en-IN";
}

export function formatSpeechText(raw: string): string {
  return raw
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/₹\s*(\d[\d,]*(?:\.\d{1,2})?)/g, "rupees $1")
    .replace(/\s*·\s*/g, ", ")
    .replace(/\s*×\s*/g, " times ")
    .replace(/\n+/g, ". ")
    .replace(/\s+/g, " ")
    .trim();
}

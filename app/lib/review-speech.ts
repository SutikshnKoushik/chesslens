export type SpeechCallbacks = { onStart?: () => void; onEnd?: () => void; onError?: () => void };
export type SpeechUiStatus = "idle" | "speaking" | "paused" | "unavailable";
export type SpeechOptions = { rate?: number; voice?: SpeechSynthesisVoice | null } & SpeechCallbacks;
export type SpeechSynthesisPort = Pick<SpeechSynthesis, "speak" | "cancel" | "pause" | "resume">;

export class ReviewSpeechController {
  private current: SpeechSynthesisUtterance | null = null;
  private sequence = 0;

  constructor(
    private readonly synthesis: SpeechSynthesisPort,
    private readonly createUtterance: (text: string) => SpeechSynthesisUtterance,
  ) {}

  speak(text: string, options: SpeechOptions = {}) {
    this.stop();
    const sequence = this.sequence;
    const utterance = this.createUtterance(text);
    utterance.rate = options.rate ?? 1;
    if (options.voice) utterance.voice = options.voice;
    utterance.onstart = () => { if (sequence === this.sequence) options.onStart?.(); };
    utterance.onend = () => {
      if (sequence !== this.sequence) return;
      this.current = null;
      options.onEnd?.();
    };
    utterance.onerror = () => {
      if (sequence !== this.sequence) return;
      this.current = null;
      options.onError?.();
    };
    this.current = utterance;
    this.synthesis.speak(utterance);
    return true;
  }

  pause() {
    if (!this.current) return false;
    this.synthesis.pause();
    return true;
  }

  resume() {
    if (!this.current) return false;
    this.synthesis.resume();
    return true;
  }

  stop() {
    this.sequence += 1;
    this.current = null;
    this.synthesis.cancel();
  }
}

export function getSpeechSynthesisPort(scope: Pick<Window, "speechSynthesis"> | undefined): SpeechSynthesisPort | null {
  return scope?.speechSynthesis ?? null;
}

export function getSpeechVoiceKey(voice: SpeechSynthesisVoice) {
  return voice.voiceURI || `${voice.name}:${voice.lang}`;
}

export function deduplicateSpeechVoices(voices: SpeechSynthesisVoice[]) {
  const unique = new Map<string, SpeechSynthesisVoice>();
  for (const voice of voices) {
    const key = getSpeechVoiceKey(voice);
    if (!unique.has(key)) unique.set(key, voice);
  }
  return [...unique.values()];
}

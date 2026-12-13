import type { Bridge } from '../shared/contract';

/**
 * Speech backends behind one interface, chosen at runtime:
 * 1. Web Speech API — the webview is a browser; try it first.
 * 2. The native bridge's `voice_speak` command (PowerShell System.Speech /
 *    macOS `say`) — WebView2 speech support is historically flaky, so the
 *    fallback exists even where the API reports present.
 * 3. Neither → an honest no-op; voice reports itself unavailable.
 */

export interface VoiceEngine {
  kind: 'webspeech' | 'bridge' | 'none';
  speak(text: string, volume: number): void;
  cancel(): void;
}

const NONE: VoiceEngine = { kind: 'none', speak: () => {}, cancel: () => {} };

/* macOS ships novelty voices; none of them belong on an instrument. */
const NOVELTY = /zarvox|albert|bells|trinoid|whisper|bad news|good news|boing|bubbles|cellos|deranged|hysterical|pipe organ|princess|superstar|wobble/i;

function pickVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const usable = voices.filter((v) => !NOVELTY.test(v.name));
  const list = usable.length ? usable : voices;
  return (
    list.find((v) => v.default) ??
    list.find((v) => /^en([-_]|$)/i.test(v.lang)) ??
    list[0] ??
    null
  );
}

/** Voices load asynchronously in some webviews — wait, but not forever. */
function voicesWhenReady(timeoutMs = 1600): Promise<SpeechSynthesisVoice[]> {
  if (typeof speechSynthesis === 'undefined') return Promise.resolve([]);
  const initial = speechSynthesis.getVoices();
  if (initial.length) return Promise.resolve(initial);
  return new Promise((resolve) => {
    let done = false;
    const finish = (voices: SpeechSynthesisVoice[]): void => {
      if (done) return;
      done = true;
      window.clearInterval(poll);
      window.clearTimeout(timeout);
      speechSynthesis.removeEventListener('voiceschanged', onChanged);
      resolve(voices);
    };
    const onChanged = (): void => {
      const voices = speechSynthesis.getVoices();
      if (voices.length) finish(voices);
    };
    const poll = window.setInterval(onChanged, 200);
    const timeout = window.setTimeout(() => finish(speechSynthesis.getVoices()), timeoutMs);
    speechSynthesis.addEventListener('voiceschanged', onChanged);
  });
}

export async function detectVoiceEngine(bridge: Bridge | null): Promise<VoiceEngine> {
  const voices = await voicesWhenReady();
  if (voices.length) {
    const picked = pickVoice(voices);
    return {
      kind: 'webspeech',
      speak(text, volume) {
        try {
          const utterance = new SpeechSynthesisUtterance(text);
          if (picked) utterance.voice = picked;
          utterance.rate = 0.95;
          utterance.pitch = 1;
          utterance.volume = Math.min(1, Math.max(0, volume));
          speechSynthesis.speak(utterance);
        } catch {
          /* a failed utterance must never surface as an error */
        }
      },
      cancel() {
        try {
          speechSynthesis.cancel();
        } catch {
          /* same */
        }
      },
    };
  }

  if (bridge?.voiceSpeak) {
    let dead = false;
    return {
      kind: 'bridge',
      speak(text, volume) {
        if (dead) return;
        void bridge
          .voiceSpeak!(text, volume)
          .then((ok) => {
            if (!ok) dead = true;
          })
          .catch(() => {
            dead = true;
          });
      },
      // A spawned platform speech process cannot be recalled; the rate
      // limiter already keeps utterances sparse enough to let them finish.
      cancel() {},
    };
  }

  return NONE;
}

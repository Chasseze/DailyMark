import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  PITCH_MAX,
  PITCH_MIN,
  RATE_MAX,
  RATE_MIN,
  cancelSpeech,
  chunkForSpeech,
  describeSpeechError,
  isSpeechSupported,
  wordLengthAt,
} from "../lib/speech";
import { markdownToPlainText } from "../lib/markdown";
import {
  DEFAULT_NATURAL_LANGUAGE,
  DEFAULT_NATURAL_VOICE,
  chunkForNatural,
  isNaturalLanguage,
  isNaturalVoice,
} from "../lib/natural-voices";
import { CloudSpeechError, SILENT_WAV, fetchSpeechUrl } from "../lib/cloud-speech";
import { isSupabaseConfigured } from "../lib/supabase";
import {
  SpeechControlsContext,
  SpeechProgressContext,
  type SpeechEngine,
  type SpeechPrefs,
  type SpeechRequest,
  type SpeechStatus,
} from "./speech-context";
import { usePrefs } from "./prefs-context";

/** How often the run is checked against the engine's own idea of what it's doing. */
const MONITOR_INTERVAL_MS = 400;
/** An engine that is still silent this long after being asked never started. */
const START_TIMEOUT_MS = 4000;
/** Consecutive silent checks that mean a started run has finished. */
const QUIET_CHECKS_TO_FINISH = 3;
/** Grace period for the engine to acknowledge a pause before we stop it outright. */
const PAUSE_ACK_MS = 250;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function SpeechProvider({ children }: { children: ReactNode }) {
  const deviceSupported = useMemo(() => isSpeechSupported(), []);
  const cloudAvailable = useMemo(
    () => isSupabaseConfigured() && typeof Audio !== "undefined",
    []
  );
  const { prefs: accountPrefs, patchPrefs } = usePrefs();

  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  // The account row is the only source of truth; patchPrefs updates it
  // optimistically, so there is no local copy to drift out of sync with it.
  const engineSetting = accountPrefs.speech?.engine;
  const naturalVoiceSetting = accountPrefs.speech?.naturalVoice;
  const naturalLanguageSetting = accountPrefs.speech?.naturalLanguage;
  const voiceURISetting = accountPrefs.speech?.voiceURI;
  const rateSetting = accountPrefs.speech?.rate;
  const pitchSetting = accountPrefs.speech?.pitch;
  const prefs = useMemo<SpeechPrefs>(
    () => ({
      engine:
        (engineSetting === "natural" || engineSetting === "qwen") && cloudAvailable
          ? "natural"
          : "device",
      naturalVoice: isNaturalVoice(naturalVoiceSetting) ? naturalVoiceSetting : DEFAULT_NATURAL_VOICE,
      naturalLanguage: isNaturalLanguage(naturalLanguageSetting)
        ? naturalLanguageSetting
        : DEFAULT_NATURAL_LANGUAGE,
      voiceURI: voiceURISetting ?? null,
      rate: clamp(Number(rateSetting) || 1, RATE_MIN, RATE_MAX),
      pitch: clamp(Number(pitchSetting) || 1, PITCH_MIN, PITCH_MAX),
    }),
    [
      cloudAvailable,
      engineSetting,
      naturalVoiceSetting,
      naturalLanguageSetting,
      voiceURISetting,
      rateSetting,
      pitchSetting,
    ]
  );
  // Device speech needs the browser engine; natural voices only need the backend.
  const supported = prefs.engine === "natural" || deviceSupported;
  const [status, setStatus] = useState<SpeechStatus>("idle");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [chunks, setChunks] = useState<string[]>([]);
  const [chunkIndex, setChunkIndex] = useState(0);
  const [wordRange, setWordRange] = useState<[number, number] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // A run id invalidates callbacks from utterances we've already walked away
  // from — cancel() fires their handlers a tick later.
  const runRef = useRef(0);
  const chunksRef = useRef<string[]>([]);
  const indexRef = useRef(0);
  // Utterances have to stay reachable: several engines drop the callbacks of a
  // garbage-collected utterance mid-sentence.
  const queueRef = useRef<SpeechSynthesisUtterance[]>([]);
  const startTimerRef = useRef<number | null>(null);
  const monitorRef = useRef<number | null>(null);
  const startedRef = useRef(false);
  const prefsRef = useRef(prefs);
  const voicesRef = useRef(voices);
  const statusRef = useRef(status);
  // Which engine the loaded run belongs to, so pause/skip/stop reach the right one.
  const engineRef = useRef<SpeechEngine>("device");
  // One audio element for the whole session: iOS only lets an element play
  // after it has been started inside a tap, so it must be reused.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // The run and piece whose audio is currently loaded in the element.
  const loadedRef = useRef<{ run: number; index: number } | null>(null);
  // Set once the device player exists: reads the rest with the device voice.
  const deviceFallbackRef = useRef<((text: string) => void) | null>(null);

  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);
  useEffect(() => {
    voicesRef.current = voices;
  }, [voices]);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    if (!deviceSupported) return;
    const synth = window.speechSynthesis;
    const load = () => {
      const list = synth.getVoices();
      if (list.length) setVoices(list);
    };
    load();
    synth.addEventListener("voiceschanged", load);
    // Chrome fills the list asynchronously; a few engines never fire the event.
    const retries = [250, 1000, 2500].map((ms) => window.setTimeout(load, ms));
    return () => {
      synth.removeEventListener("voiceschanged", load);
      retries.forEach((id) => clearTimeout(id));
    };
  }, [deviceSupported]);

  const getAudio = useCallback(() => {
    if (!audioRef.current) {
      const audio = new Audio();
      audio.preload = "auto";
      // Speed changes shouldn't turn the voice into a chipmunk.
      (audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
      audioRef.current = audio;
    }
    return audioRef.current;
  }, []);

  const clearTimers = useCallback(() => {
    if (startTimerRef.current !== null) clearTimeout(startTimerRef.current);
    if (monitorRef.current !== null) clearInterval(monitorRef.current);
    startTimerRef.current = null;
    monitorRef.current = null;
  }, []);

  const resetPlayer = useCallback(() => {
    runRef.current += 1;
    clearTimers();
    queueRef.current = [];
    chunksRef.current = [];
    indexRef.current = 0;
    startedRef.current = false;
    loadedRef.current = null;
    audioRef.current?.pause();
    setLoading(false);
    setStatus("idle");
    setActiveId(null);
    setLabel(null);
    setChunks([]);
    setChunkIndex(0);
    setWordRange(null);
  }, [clearTimers]);

  const stop = useCallback(() => {
    if (deviceSupported) cancelSpeech(window.speechSynthesis);
    resetPlayer();
  }, [deviceSupported, resetPlayer]);

  /**
   * Plays the natural-voice pieces from `from` onwards, one audio file each, fetching
   * the next piece while the current one plays.
   */
  const startCloudRun = useCallback(
    (from: number) => {
      const list = chunksRef.current;
      if (!list.length) return;

      const audio = getAudio();
      const startAt = clamp(from, 0, list.length - 1);
      const run = ++runRef.current;

      clearTimers();
      // Leave the unlocking silence playing; stop anything else while loading.
      if (audio.src !== SILENT_WAV) audio.pause();
      loadedRef.current = null;
      indexRef.current = startAt;
      setChunkIndex(startAt);
      setWordRange(null);
      setStatus("speaking");

      const requestFor = (index: number) => ({
        text: list[index],
        voice: prefsRef.current.naturalVoice,
        language: prefsRef.current.naturalLanguage,
      });

      const playAt = async (index: number) => {
        setLoading(true);
        try {
          const url = await fetchSpeechUrl(requestFor(index));
          if (run !== runRef.current) return;
          if (index + 1 < list.length) {
            // Warm the next piece so there's no gap between them.
            void fetchSpeechUrl(requestFor(index + 1)).catch(() => {});
          }

          indexRef.current = index;
          setChunkIndex(index);
          audio.onended = () => {
            if (run !== runRef.current) return;
            if (index + 1 >= list.length) resetPlayer();
            else void playAt(index + 1);
          };
          audio.onerror = () => {
            if (run !== runRef.current) return;
            setError("Couldn't play the voice audio. Try again in a moment.");
            resetPlayer();
          };
          audio.src = url;
          audio.playbackRate = prefsRef.current.rate;
          loadedRef.current = { run, index };

          // Paused while the audio was on its way: keep it loaded for resume.
          if (statusRef.current === "paused") {
            setLoading(false);
            return;
          }
          await audio.play();
          if (run === runRef.current) setLoading(false);
        } catch (err) {
          if (run !== runRef.current) return;
          if (err instanceof DOMException && err.name === "NotAllowedError") {
            setError("Your browser blocked playback. Press play again to allow it.");
          } else if (deviceFallbackRef.current) {
            // The natural voice isn't available (no key yet, or the service
            // refused): carry on with the device voice from this piece.
            console.warn(
              "Natural voice unavailable, using the device voice:",
              err instanceof Error ? err.message : err
            );
            deviceFallbackRef.current(list.slice(index).join(" "));
            return;
          } else if (err instanceof CloudSpeechError) {
            setError(err.message);
          } else {
            setError("Couldn't load the voice. Check your connection and try again.");
          }
          resetPlayer();
        }
      };

      void playAt(startAt);
    },
    [clearTimers, getAudio, resetPlayer]
  );

  /** Queues every remaining chunk from `from` and reports progress as it goes. */
  const startRun = useCallback(
    (from: number) => {
      const list = chunksRef.current;
      if (!list.length) return;

      const synth = window.speechSynthesis;
      const startAt = clamp(from, 0, list.length - 1);
      const run = ++runRef.current;

      clearTimers();
      cancelSpeech(synth);
      startedRef.current = false;
      indexRef.current = startAt;
      setChunkIndex(startAt);
      setWordRange(null);
      setStatus("speaking");

      // Chrome can swallow an utterance queued in the same tick as cancel().
      startTimerRef.current = window.setTimeout(() => {
        if (run !== runRef.current) return;

        const { voiceURI, rate, pitch } = prefsRef.current;
        const voice = voiceURI ? voicesRef.current.find((v) => v.voiceURI === voiceURI) : undefined;

        const queue = list.slice(startAt).map((text, offset) => {
          const index = startAt + offset;
          const utterance = new SpeechSynthesisUtterance(text);
          if (voice) {
            utterance.voice = voice;
            utterance.lang = voice.lang;
          }
          utterance.rate = rate;
          utterance.pitch = pitch;

          utterance.onstart = () => {
            if (run !== runRef.current) return;
            startedRef.current = true;
            indexRef.current = index;
            setChunkIndex(index);
            setWordRange(null);
          };

          utterance.onboundary = (event) => {
            if (run !== runRef.current) return;
            if (event.name && event.name !== "word") return;
            const at = event.charIndex ?? 0;
            const length = event.charLength || wordLengthAt(text, at);
            if (length > 0) setWordRange([at, at + length]);
          };

          utterance.onerror = (event) => {
            if (run !== runRef.current) return;
            // Cancelling to skip, restart or stop is not a failure.
            if (event.error === "interrupted" || event.error === "canceled") return;
            setError(describeSpeechError(event.error));
            resetPlayer();
          };

          if (index === list.length - 1) {
            utterance.onend = () => {
              // A pause implemented by stopping the queue must not look like the
              // end of the note.
              if (run === runRef.current && statusRef.current !== "paused") resetPlayer();
            };
          }

          return utterance;
        });

        queueRef.current = queue;
        queue.forEach((utterance) => synth.speak(utterance));

        // Not every engine reports the utterance events: the Linux
        // speech-dispatcher bridge, for one, speaks without ever firing `start`.
        // So the engine's own `speaking`/`pending` flags decide whether a run got
        // going and whether it has finished, and the events above are treated as
        // the finer-grained progress they are when they do arrive.
        let waited = 0;
        let quiet = 0;
        monitorRef.current = window.setInterval(() => {
          if (run !== runRef.current) return;
          // A paused engine still reports itself as speaking.
          if (statusRef.current === "paused") return;

          if (synth.speaking || synth.pending) {
            startedRef.current = true;
            quiet = 0;
            return;
          }

          if (!startedRef.current) {
            waited += MONITOR_INTERVAL_MS;
            if (waited < START_TIMEOUT_MS) return;
            setError("Your device's speech engine didn't start. Try again in a moment.");
            cancelSpeech(synth);
            resetPlayer();
            return;
          }

          quiet += 1;
          if (quiet >= QUIET_CHECKS_TO_FINISH) resetPlayer();
        }, MONITOR_INTERVAL_MS);
      }, 60);
    },
    [clearTimers, resetPlayer]
  );

  useEffect(() => {
    deviceFallbackRef.current = deviceSupported
      ? (text: string) => {
          const next = chunkForSpeech(text);
          if (!next.length) {
            resetPlayer();
            return;
          }
          engineRef.current = "device";
          audioRef.current?.pause();
          chunksRef.current = next;
          setChunks(next);
          setLoading(false);
          setLabel((current) => (current ? `${current} · device voice` : "Device voice"));
          startRun(0);
        }
      : null;
  }, [deviceSupported, resetPlayer, startRun]);

  const speak = useCallback(
    (request: SpeechRequest) => {
      const engine = prefsRef.current.engine;
      if (engine === "device" && !deviceSupported) {
        setError("This browser can't read text aloud.");
        return;
      }

      const source =
        request.markdown === false ? request.text : markdownToPlainText(request.text);
      const next = engine === "natural" ? chunkForNatural(source) : chunkForSpeech(source);
      if (!next.length) {
        setError("There's nothing to read here yet.");
        return;
      }

      setError(null);
      // Whatever was playing on the other engine stops first.
      if (deviceSupported) cancelSpeech(window.speechSynthesis);
      audioRef.current?.pause();
      engineRef.current = engine;
      chunksRef.current = next;
      setChunks(next);
      setActiveId(request.id);
      setLabel(request.label);

      if (engine === "natural") {
        // Start the element inside the tap so iOS lets it play once the audio
        // arrives a moment later.
        const audio = getAudio();
        audio.onended = null;
        audio.onerror = null;
        audio.src = SILENT_WAV;
        void audio.play().catch(() => {});
        startCloudRun(0);
      } else {
        startRun(0);
      }
    },
    [deviceSupported, getAudio, startRun, startCloudRun]
  );

  const pause = useCallback(() => {
    if (engineRef.current === "natural") {
      audioRef.current?.pause();
      setStatus("paused");
      return;
    }
    if (!deviceSupported) return;
    const synth = window.speechSynthesis;
    synth.pause();
    setStatus("paused");

    // Not every engine implements pause(): the Linux speech-dispatcher bridge
    // keeps talking and never sets `paused`. Stopping the queue is the only way
    // to make "Paused" mean silence; resume() re-speaks the current sentence.
    window.setTimeout(() => {
      if (statusRef.current !== "paused" || synth.paused) return;
      cancelSpeech(synth);
    }, PAUSE_ACK_MS);
  }, [deviceSupported]);

  const resume = useCallback(() => {
    if (engineRef.current === "natural") {
      const audio = audioRef.current;
      const loaded = loadedRef.current;
      if (audio && loaded && loaded.run === runRef.current && loaded.index === indexRef.current) {
        setStatus("speaking");
        audio.play().catch(() => startCloudRun(indexRef.current));
      } else {
        startCloudRun(indexRef.current);
      }
      return;
    }
    if (!deviceSupported) return;
    const synth = window.speechSynthesis;
    // Only an engine that took the pause has something to resume. Where pause()
    // was faked by stopping the queue, the sentence has to be spoken again.
    if (synth.paused) {
      synth.resume();
      setStatus("speaking");
    } else {
      startRun(indexRef.current);
    }
  }, [deviceSupported, startRun, startCloudRun]);

  const toggle = useCallback(
    (request: SpeechRequest) => {
      if (activeId === request.id) {
        if (status === "speaking") {
          pause();
          return;
        }
        if (status === "paused") {
          resume();
          return;
        }
      }
      speak(request);
    },
    [activeId, status, pause, resume, speak]
  );

  const skip = useCallback(
    (delta: number) => {
      const list = chunksRef.current;
      if (!list.length) return;
      const next = indexRef.current + delta;
      if (next >= list.length) {
        stop();
        return;
      }
      if (engineRef.current === "natural") startCloudRun(Math.max(0, next));
      else startRun(Math.max(0, next));
    },
    [startRun, startCloudRun, stop]
  );

  const savePrefs = useCallback(
    (next: SpeechPrefs) => {
      const before = prefsRef.current;
      // Written through so an immediate re-speak below uses the new voice,
      // rather than waiting for the account patch to come back as a render.
      prefsRef.current = next;
      void patchPrefs({
        speech: {
          engine: next.engine,
          naturalVoice: next.naturalVoice,
          naturalLanguage: next.naturalLanguage,
          voiceURI: next.voiceURI,
          rate: next.rate,
          pitch: next.pitch,
        },
      });

      if (statusRef.current === "idle") return;
      // A different engine means a different player: stop rather than mix them.
      if (next.engine !== engineRef.current) {
        stop();
        return;
      }
      if (engineRef.current === "natural") {
        // Speed applies to the playing file; a new voice re-reads this piece.
        if (audioRef.current) audioRef.current.playbackRate = next.rate;
        if (
          statusRef.current === "speaking" &&
          (next.naturalVoice !== before.naturalVoice || next.naturalLanguage !== before.naturalLanguage)
        ) {
          startCloudRun(indexRef.current);
        }
        return;
      }
      // Voice and rate only reach the engine when an utterance is created, so
      // re-speak the current sentence to make the change audible right away.
      if (statusRef.current === "speaking") startRun(indexRef.current);
    },
    [startRun, startCloudRun, stop, patchPrefs]
  );

  const setEngine = useCallback(
    (engine: SpeechEngine) =>
      savePrefs({ ...prefsRef.current, engine: engine === "natural" && cloudAvailable ? "natural" : "device" }),
    [savePrefs, cloudAvailable]
  );
  const setNaturalVoice = useCallback(
    (naturalVoice: string) => {
      if (isNaturalVoice(naturalVoice)) savePrefs({ ...prefsRef.current, naturalVoice });
    },
    [savePrefs]
  );
  const setNaturalLanguage = useCallback(
    (naturalLanguage: string) => {
      if (isNaturalLanguage(naturalLanguage)) savePrefs({ ...prefsRef.current, naturalLanguage });
    },
    [savePrefs]
  );

  const setVoiceURI = useCallback(
    (voiceURI: string | null) => savePrefs({ ...prefsRef.current, voiceURI }),
    [savePrefs]
  );
  const setRate = useCallback(
    (rate: number) => savePrefs({ ...prefsRef.current, rate: clamp(rate, RATE_MIN, RATE_MAX) }),
    [savePrefs]
  );
  const setPitch = useCallback(
    (pitch: number) => savePrefs({ ...prefsRef.current, pitch: clamp(pitch, PITCH_MIN, PITCH_MAX) }),
    [savePrefs]
  );

  const dismissError = useCallback(() => setError(null), []);

  useEffect(() => {
    if (!deviceSupported) return;
    // Speech outlives the page unless it is cancelled explicitly.
    const cancel = () => cancelSpeech(window.speechSynthesis);
    window.addEventListener("beforeunload", cancel);
    return () => {
      window.removeEventListener("beforeunload", cancel);
      cancel();
    };
  }, [deviceSupported]);

  useEffect(() => () => audioRef.current?.pause(), []);

  const controls = useMemo(
    () => ({
      supported,
      deviceSupported,
      cloudAvailable,
      voices,
      prefs,
      setEngine,
      setNaturalVoice,
      setNaturalLanguage,
      setVoiceURI,
      setRate,
      setPitch,
      status,
      activeId,
      label,
      error,
      loading,
      speak,
      toggle,
      pause,
      resume,
      stop,
      skip,
      dismissError,
    }),
    [
      supported,
      deviceSupported,
      cloudAvailable,
      voices,
      prefs,
      setEngine,
      setNaturalVoice,
      setNaturalLanguage,
      setVoiceURI,
      setRate,
      setPitch,
      status,
      activeId,
      label,
      error,
      loading,
      speak,
      toggle,
      pause,
      resume,
      stop,
      skip,
      dismissError,
    ]
  );

  const progress = useMemo(
    () => ({
      chunks,
      chunkIndex,
      wordRange,
    }),
    [chunks, chunkIndex, wordRange]
  );

  return (
    <SpeechControlsContext.Provider value={controls}>
      <SpeechProgressContext.Provider value={progress}>{children}</SpeechProgressContext.Provider>
    </SpeechControlsContext.Provider>
  );
}

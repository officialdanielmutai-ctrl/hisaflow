'use client';

import { useCallback, useEffect, useState } from 'react';

export function useSpeechSynthesis() {
  const [supported, setSupported] = useState(false);
  // Off by default per Voice Commands Build Framework Section "Scope".
  const [enabled, setEnabled] = useState(false);
  const [speaking, setSpeaking] = useState(false);

  useEffect(() => {
    setSupported(
      typeof window !== 'undefined' && 'speechSynthesis' in window,
    );
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const stop = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  }, []);

  const speak = useCallback(
    (text: string) => {
      if (!enabled || !supported || !text.trim()) return;
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        const voices = window.speechSynthesis.getVoices();
        const preferred =
          voices.find((v) => v.lang.toLowerCase().startsWith('en-ke')) ??
          voices.find((v) => v.lang.toLowerCase().startsWith('sw')) ??
          voices.find((v) => v.lang.toLowerCase().startsWith('en'));
        if (preferred) {
          utterance.voice = preferred;
          utterance.lang = preferred.lang;
        }
        utterance.rate = 1.0;
        utterance.onstart = () => setSpeaking(true);
        utterance.onend = () => setSpeaking(false);
        utterance.onerror = () => setSpeaking(false);
        window.speechSynthesis.speak(utterance);
      } catch {
        setSpeaking(false);
      }
    },
    [enabled, supported],
  );

  const toggle = useCallback(() => {
    setEnabled((prev) => {
      if (prev) stop();
      return !prev;
    });
  }, [stop]);

  return {
    supported,
    enabled,
    speaking,
    speak,
    stop,
    toggle,
  };
}

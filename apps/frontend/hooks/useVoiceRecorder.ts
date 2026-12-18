'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export type VoiceRecorderState =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'error';

const MAX_RECORDING_MS = 30_000;
const MIN_AUDIO_BYTES = 800;

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

export function useVoiceRecorder(options: {
  onBeforeStart?: () => void;
  onAudioCaptured: (audio: Blob, durationMs: number) => Promise<void>;
}) {
  const [state, setState] = useState<VoiceRecorderState>('idle');
  const [error, setError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const cancelledRef = useRef<boolean>(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cleanupMedia = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    recorderRef.current = null;
  }, []);

  useEffect(() => cleanupMedia, [cleanupMedia]);

  const start = useCallback(async () => {
    if (state === 'listening' || state === 'transcribing') return;
    setError(null);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError('Voice recording is not supported on this browser. Please type.');
      setState('error');
      return;
    }

    // Stop any active TTS playback before opening the mic so speech never records itself.
    options.onBeforeStart?.();

    try {
      // Fresh stream per recording (required for installed iOS PWAs).
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      cancelledRef.current = false;

      const mimeType = pickMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        const elapsed = Date.now() - startedAtRef.current;
        const chunks = chunksRef.current;
        const type = recorder.mimeType || mimeType || 'audio/webm';
        cleanupMedia();

        if (cancelledRef.current) {
          setState('idle');
          return;
        }

        const blob = new Blob(chunks, { type });
        if (blob.size < MIN_AUDIO_BYTES || elapsed < 250) {
          setError('No speech detected. Hold the mic and speak clearly.');
          setState('error');
          return;
        }

        setState('transcribing');
        try {
          await options.onAudioCaptured(blob, elapsed);
          setState('idle');
        } catch (err) {
          setError(
            err instanceof Error
              ? err.message
              : 'Could not transcribe audio. Please try again or type.',
          );
          setState('error');
        }
      };

      startedAtRef.current = Date.now();
      recorder.start(250);
      setState('listening');

      timerRef.current = setTimeout(() => {
        if (recorderRef.current?.state === 'recording') {
          recorderRef.current.stop();
        }
      }, MAX_RECORDING_MS);
    } catch (err) {
      cleanupMedia();
      const msg =
        err instanceof DOMException &&
        (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
          ? 'Microphone permission was denied. Allow mic access or type your request.'
          : 'Could not access microphone. Please check your device settings or type.';
      setError(msg);
      setState('error');
    }
  }, [cleanupMedia, options, state]);

  const stop = useCallback(() => {
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.stop();
    }
  }, []);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.stop();
    } else {
      cleanupMedia();
      setState('idle');
    }
  }, [cleanupMedia]);

  const clearError = useCallback(() => {
    setError(null);
    if (state === 'error') setState('idle');
  }, [state]);

  return {
    state,
    error,
    start,
    stop,
    cancel,
    clearError,
  };
}

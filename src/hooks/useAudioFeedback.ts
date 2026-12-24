import { useCallback, useEffect, useRef, useState } from 'react';

interface ChimeNote {
  readonly freq: number;
  readonly offset: number;
  readonly dur: number;
  readonly vol: number;
}

export const REP_CHIME_NOTES = [
  { freq: 783.99, offset: 0, dur: 0.22, vol: 0.14 },
  { freq: 1046.5, offset: 0.06, dur: 0.3, vol: 0.16 },
] as const satisfies readonly ChimeNote[];

const START_CUE_NOTES = [
  { freq: 523.25, offset: 0, dur: 0.2, vol: 0.14 },
  { freq: 659.25, offset: 0.06, dur: 0.2, vol: 0.14 },
  { freq: 783.99, offset: 0.12, dur: 0.22, vol: 0.15 },
] as const satisfies readonly ChimeNote[];

const FINISH_CUE_NOTES = [
  { freq: 783.99, offset: 0, dur: 0.35, vol: 0.13 },
  { freq: 1046.5, offset: 0.08, dur: 0.4, vol: 0.14 },
  { freq: 1318.5, offset: 0.14, dur: 0.35, vol: 0.1 },
] as const satisfies readonly ChimeNote[];

export function useAudioFeedback() {
  const [soundOn, setSoundOn] = useState(() => {
    try { return localStorage.getItem('pb_sound_v1') !== '0'; } catch { return true; }
  });
  const soundOnRef = useRef(soundOn);
  soundOnRef.current = soundOn;
  const audioCtxRef = useRef<AudioContext | null>(null);

  const unlockAudio = useCallback(() => {
    try {
      if (!audioCtxRef.current) {
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (Ctx) audioCtxRef.current = new Ctx();
      }
      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') void audioCtxRef.current.resume();
    } catch { /* audio is optional */ }
  }, []);

  const playTone = useCallback((freqFrom: number, freqTo: number, dur: number, volume = 0.16) => {
    if (!soundOnRef.current) return;
    try {
      unlockAudio();
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freqFrom, t);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqTo), t + dur);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.exponentialRampToValueAtTime(volume, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
      osc.onended = () => {
        try { osc.disconnect(); gain.disconnect(); } catch { /* ignore */ }
      };
    } catch { /* ignore */ }
  }, [unlockAudio]);

  const scheduleNotes = useCallback((notes: readonly ChimeNote[]) => {
    if (!soundOnRef.current) return;
    try {
      unlockAudio();
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      const now = ctx.currentTime;
      for (const note of notes) {
        const t = now + note.offset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freq, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(note.vol, t + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + note.dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + note.dur + 0.03);
        osc.onended = () => {
          try { osc.disconnect(); gain.disconnect(); } catch { /* ignore */ }
        };
      }
    } catch { /* ignore */ }
  }, [unlockAudio]);

  const playRepChime = useCallback(() => scheduleNotes(REP_CHIME_NOTES), [scheduleNotes]);
  const playCountdownTick = useCallback(() => playTone(740, 700, 0.06, 0.12), [playTone]);
  const playStartCue = useCallback(() => scheduleNotes(START_CUE_NOTES), [scheduleNotes]);
  const playFinishCue = useCallback(() => scheduleNotes(FINISH_CUE_NOTES), [scheduleNotes]);

  const toggleSound = useCallback(() => {
    const next = !soundOn;
    setSoundOn(next);
    soundOnRef.current = next;
    try { localStorage.setItem('pb_sound_v1', next ? '1' : '0'); } catch { /* ignore */ }
    if (next) { unlockAudio(); playRepChime(); }
  }, [soundOn, unlockAudio, playRepChime]);

  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        try { void audioCtxRef.current.close(); } catch { /* ignore */ }
        audioCtxRef.current = null;
      }
    };
  }, []);

  return {
    soundOn, setSoundOn, toggleSound, unlockAudio, playTone,
    playRepChime, playCountdownTick, playStartCue, playFinishCue,
  };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { SPEECH_LANG, useI18n } from '../lib/i18n';
import type { LangCode } from '../lib/i18n';

export function useAudioFeedback() {
  const { lang } = useI18n();
  const langRef = useRef<LangCode>(lang);
  langRef.current = lang;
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
    } catch { /* ignore */ }
  }, [unlockAudio]);

  const speak = useCallback((text: string) => {
    if (!soundOnRef.current) return;
    try {
      if (!('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = SPEECH_LANG[langRef.current] || 'ru-RU';
      u.rate = 1.3;
      u.volume = 0.9;
      window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  }, []);

  const toggleSound = useCallback(() => {
    const next = !soundOn;
    setSoundOn(next);
    soundOnRef.current = next;
    try { localStorage.setItem('pb_sound_v1', next ? '1' : '0'); } catch { /* ignore */ }
    if (!next && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    if (next) { unlockAudio(); playTone(880, 1180, 0.08); }
  }, [soundOn, unlockAudio, playTone]);

  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        try { void audioCtxRef.current.close(); } catch { /* ignore */ }
        audioCtxRef.current = null;
      }
      try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch { /* ignore */ }
    };
  }, []);

  return { soundOn, setSoundOn, toggleSound, unlockAudio, playTone, speak };
}

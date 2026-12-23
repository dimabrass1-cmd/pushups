export type MascotMood = 'idle' | 'happy' | 'sad' | 'hype' | 'rest';

export type MascotProps = {
  equipped?: Record<string, string | null> | null;
  size?: number;
  mood?: MascotMood;
  line?: string | null;
  className?: string;
  popKey?: number | string;
};

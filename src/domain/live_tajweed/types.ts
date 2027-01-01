/**
 * @file types.ts
 * @module domain/live_tajweed
 * @description Types for the Live Speaking Tajweed Teacher powered by TajweedFormer V4.
 */

export type TajweedErrorCategory =
  | 'VOWEL_SUBSTITUTION'
  | 'VOWEL_DELETION'
  | 'VOWEL_INSERTION'
  | 'LENGTH_SHORT_TO_LONG'
  | 'LENGTH_LONG_TO_SHORT'
  | 'CONSONANT_SUBSTITUTION'
  | 'CONSONANT_DELETION'
  | 'MADD_SHORT'
  | 'MADD_LONG'
  | 'QALQALAH_HINT'
  | 'GHUNNA_IDGHAM_HINT'
  | 'WORD_MISMATCH'
  | 'MATCH';

export type TajweedSensitivityPreset = 'strict' | 'balanced' | 'sensitive';

export type EscalationAction =
  | 'CONTINUE'
  | 'GENTLE_CUE'
  | 'SPOKEN_CORRECTION'
  | 'PLAY_RECITER_REFERENCE';

export interface LivePhoneToken {
  id: number;
  name: string;
  firstMs: number;
  peakMs: number;
  lastMs: number;
  confidence: number | null;
}

export interface LiveTajweedDiagnosis {
  id: string;
  category: TajweedErrorCategory;
  wordIndex: number;
  expectedToken: string;
  observedToken: string;
  confidence: number;
  timestampMs: number;
  shortPromptArabic: string;
  detailedExplanationArabic: string;
  escalation: EscalationAction;
  shouldInterrupt: boolean;
  /** True only for classes validated on held-out learners/reciters by TajweedFormer V4 calibration. */
  isValidatedClass: boolean;
  /** Optional audio phrase bank key for instant offline pre-recorded voice playback. */
  voicePhraseKey: string;
}

export interface LiveTeacherConfig {
  sensitivity: TajweedSensitivityPreset;
  voiceEnabled: boolean;
  autoInterruptEnabled: boolean;
  pauseBeforeInterruptMs: number;
  reciterId: string;
}

export const DEFAULT_LIVE_TEACHER_CONFIG: LiveTeacherConfig = {
  sensitivity: 'balanced',
  voiceEnabled: true,
  autoInterruptEnabled: true,
  pauseBeforeInterruptMs: 280,
  reciterId: 'husary_murattal',
};

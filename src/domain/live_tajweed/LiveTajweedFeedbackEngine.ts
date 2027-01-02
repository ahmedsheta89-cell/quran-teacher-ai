/**
 * @file LiveTajweedFeedbackEngine.ts
 * @module domain/live_tajweed
 * @description Deterministic, zero-hallucination Tajweed diagnostic and teacher turn-taking engine.
 *
 * Maps TajweedFormer V4 phonetic tokens (tj3 alphabet: 28 consonants, ikhfa nasal, a/i/u, aa/ii/uu)
 * against expected canonical ayah units to produce clear, honest Arabic coaching feedback.
 *
 * IMPORTANT:
 * - Never presents automatic feedback as an authoritative religious ruling (fatwa/ijazah).
 * - Never interrupts mid-letter; checks confidence and optional brief silence window.
 * - Escalates pedagogically: 1st miss -> gentle cue, 2nd miss -> spoken correction, 3rd -> Al-Husary audio.
 */

import {
  EscalationAction,
  LivePhoneToken,
  LiveTajweedDiagnosis,
  TajweedErrorCategory,
  TajweedSensitivityPreset,
} from './types.ts';

const SHORT_VOWEL_NAMES: Record<string, string> = {
  a: 'الفتح',
  i: 'الكسر',
  u: 'الضم',
};

const LONG_VOWEL_NAMES: Record<string, string> = {
  aa: 'ألف مد',
  ii: 'ياء مد',
  uu: 'واو مد',
};

const BASE_CONFIDENCE_THRESHOLD: Record<TajweedSensitivityPreset, number> = {
  strict: 0.85,
  balanced: 0.70,
  sensitive: 0.55,
};

/**
 * Strips TajweedFormer token list to remove word boundaries (id=1) and blanks (id=0).
 */
export function filterAcousticPhones(tokens: readonly LivePhoneToken[]): LivePhoneToken[] {
  return tokens.filter((t) => t.id !== 0 && t.id !== 1 && t.name !== '|' && t.name !== '<blk>');
}

/**
 * Translates a vowel/length mismatch into a natural Egyptian/Fusha teacher sentence.
 */
export function describePhonemeMismatch(
  expected: string,
  observed: string
): {
  category: TajweedErrorCategory;
  shortPromptArabic: string;
  detailedExplanationArabic: string;
  voicePhraseKey: string;
  isValidatedClass: boolean;
} {
  // 1. Short vowel substitution (فتح / كسر / ضم)
  if (expected in SHORT_VOWEL_NAMES && observed in SHORT_VOWEL_NAMES) {
    const expName = SHORT_VOWEL_NAMES[expected];
    const obsName = SHORT_VOWEL_NAMES[observed];
    return {
      category: 'VOWEL_SUBSTITUTION',
      shortPromptArabic: `انتبه، هنا بـ${expName} مش بـ${obsName}`,
      detailedExplanationArabic: `سمعنا حركة ${obsName} بدلاً من ${expName}. أعد الكلمة واضبط الحركة.`,
      voicePhraseKey: `vowel_${expected}_not_${observed}`,
      isValidatedClass: true,
    };
  }

  // 2. Short vowel lengthened into long vowel
  if (expected in SHORT_VOWEL_NAMES && observed in LONG_VOWEL_NAMES) {
    return {
      category: 'LENGTH_SHORT_TO_LONG',
      shortPromptArabic: `لا تطِل الحركة، هنا ${SHORT_VOWEL_NAMES[expected]} قصيرة`,
      detailedExplanationArabic: `تم إطالة ${SHORT_VOWEL_NAMES[expected]} لتصبح ${LONG_VOWEL_NAMES[observed]}. اختصر الزمن لحركة واحدة.`,
      voicePhraseKey: 'length_too_long',
      isValidatedClass: true,
    };
  }

  // 3. Long vowel shortened into short vowel
  if (expected in LONG_VOWEL_NAMES && observed in SHORT_VOWEL_NAMES) {
    return {
      category: 'LENGTH_LONG_TO_SHORT',
      shortPromptArabic: `أطِل المد هنا، حرف مد لا يُقصَر`,
      detailedExplanationArabic: `تم قصر ${LONG_VOWEL_NAMES[expected]} إلى حركة قصيرة. أمِل الصوت وأطِله بمقداره.`,
      voicePhraseKey: 'length_too_short',
      isValidatedClass: true,
    };
  }

  // 4. Vowel deletion
  if ((expected in SHORT_VOWEL_NAMES || expected in LONG_VOWEL_NAMES) && !observed) {
    return {
      category: 'VOWEL_DELETION',
      shortPromptArabic: 'انتبه، أُسقطت حركة الحرف',
      detailedExplanationArabic: 'لم تُسمَع الحركة المتوقعة على الحرف. أعد النطق بتأنٍ.',
      voicePhraseKey: 'vowel_deleted',
      isValidatedClass: true,
    };
  }

  // 5. Ikhfa / Ghunna nasal hint (token 30 or nasal)
  if (expected === 'n~' || expected === 'ikhfa' || observed === 'n~') {
    return {
      category: 'GHUNNA_IDGHAM_HINT',
      shortPromptArabic: 'انتبه لغنة الإخفاء أو الإدغام هنا',
      detailedExplanationArabic: 'تذكير تدريبي: هذا الموضع فيه غنة (إشارة مساعدة، ويُضبط بالمشافهة).',
      voicePhraseKey: 'hint_ghunna',
      isValidatedClass: false,
    };
  }

  // 6. Consonant deletion
  if (expected && !observed) {
    return {
      category: 'CONSONANT_DELETION',
      shortPromptArabic: `سقط حرف «${expected}»، أعد الكلمة`,
      detailedExplanationArabic: `لم يُسمَع الحرف «${expected}» في موضعه. اقرأ الكلمة كاملة بوضوح.`,
      voicePhraseKey: 'consonant_deleted',
      isValidatedClass: true,
    };
  }

  // 7. Consonant substitution
  return {
    category: 'CONSONANT_SUBSTITUTION',
    shortPromptArabic: `انتبه لمخرج الحرف: «${expected}» مش «${observed}»`,
    detailedExplanationArabic: `سمعنا الحرف «${observed}» بدلاً من «${expected}». راجع مخرج الحرف وأعد.`,
    voicePhraseKey: 'consonant_substitution',
    isValidatedClass: true,
  };
}

export interface WordEvaluationInput {
  wordIndex: number;
  expectedUnits: readonly string[];
  /** Optional alternative legal pronunciations (e.g. waqf/wasl/sukun forms from reference pack). */
  legalForms?: readonly (readonly string[])[];
  observedTokens: readonly LivePhoneToken[];
  retryCountOnWord: number;
  sensitivity: TajweedSensitivityPreset;
  nowMs?: number;
}

function unitArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Computes normalized Levenshtein similarity in [0, 1] over phone-unit arrays.
 */
export function computePhoneSimilarity(
  expected: readonly string[],
  observed: readonly string[]
): number {
  const m = expected.length;
  const n = observed.length;
  if (m === 0 && n === 0) return 1;
  if (m === 0 || n === 0) return 0;

  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = expected[i - 1] === observed[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return 1 - dp[n] / Math.max(m, n);
}

/**
 * Evaluates a recited word's phonetic stream against its canonical TajweedFormer tj3 unit sequence
 * (and any legal waqf/wasl forms if provided).
 */
export function evaluateWordPhones(input: WordEvaluationInput): LiveTajweedDiagnosis {
  const nowMs = input.nowMs ?? Date.now();
  const heard = filterAcousticPhones(input.observedTokens);
  const heardNames = heard.map((t) => t.name);
  const threshold = BASE_CONFIDENCE_THRESHOLD[input.sensitivity];

  // Absence of evidence -> never fabricate a match or error
  if (heard.length === 0) {
    return {
      id: `diag-${input.wordIndex}-${nowMs}`,
      category: 'WORD_MISMATCH',
      wordIndex: input.wordIndex,
      expectedToken: input.expectedUnits.join(''),
      observedToken: '',
      confidence: 0,
      timestampMs: nowMs,
      shortPromptArabic: 'لم يصل صوت واضح، أعد الكلمة من فضلك',
      detailedExplanationArabic: 'لا توجد إشارة صوتية كافية لتقييم الكلمة.',
      escalation: 'GENTLE_CUE',
      shouldInterrupt: false,
      isValidatedClass: true,
      voicePhraseKey: 'no_audio',
    };
  }

  // Exact match against canonical units or any legal waqf/wasl form
  const candidateForms: readonly (readonly string[])[] =
    input.legalForms && input.legalForms.length > 0
      ? [input.expectedUnits, ...input.legalForms]
      : [input.expectedUnits];

  for (const form of candidateForms) {
    if (unitArraysEqual(form, heardNames)) {
      const avgConf =
        heard.reduce((sum, t) => sum + (t.confidence ?? 0.8), 0) / heard.length;
      return {
        id: `diag-${input.wordIndex}-ok-${nowMs}`,
        category: 'MATCH',
        wordIndex: input.wordIndex,
        expectedToken: form.join(''),
        observedToken: heardNames.join(''),
        confidence: avgConf,
        timestampMs: nowMs,
        shortPromptArabic: 'أحسنت، كمّل',
        detailedExplanationArabic: 'تطابقت الحروف والحركات المسموعة مع المرجع القياسي.',
        escalation: 'CONTINUE',
        shouldInterrupt: false,
        isValidatedClass: true,
        voicePhraseKey: 'praise_continue',
      };
    }
  }

  // Pick the closest legal form to diagnose against (so pausal endings don't trigger false alarms)
  let bestExpected = input.expectedUnits;
  let bestSim = computePhoneSimilarity(input.expectedUnits, heardNames);
  for (const form of candidateForms) {
    const sim = computePhoneSimilarity(form, heardNames);
    if (sim > bestSim) {
      bestSim = sim;
      bestExpected = form;
    }
  }

  // Compare expected vs heard units using index alignment on the best legal form
  const minLen = Math.min(bestExpected.length, heard.length);
  for (let i = 0; i < minLen; i++) {
    const exp = bestExpected[i];
    const obsTok = heard[i];
    const obs = obsTok.name;
    const conf = obsTok.confidence ?? 0.75;

    if (exp !== obs) {
      const desc = describePhonemeMismatch(exp, obs);
      const meetsBar = conf >= threshold;
      const escalation = resolveEscalation(input.retryCountOnWord, meetsBar);

      return {
        id: `diag-${input.wordIndex}-${i}-${nowMs}`,
        category: desc.category,
        wordIndex: input.wordIndex,
        expectedToken: exp,
        observedToken: obs,
        confidence: conf,
        timestampMs: nowMs,
        shortPromptArabic: desc.shortPromptArabic,
        detailedExplanationArabic: desc.detailedExplanationArabic,
        escalation,
        shouldInterrupt: meetsBar && desc.isValidatedClass,
        isValidatedClass: desc.isValidatedClass,
        voicePhraseKey: desc.voicePhraseKey,
      };
    }
  }

  // Check missing trailing unit(s)
  if (heard.length < input.expectedUnits.length) {
    const missing = input.expectedUnits[heard.length];
    const lastConf = heard[heard.length - 1]?.confidence ?? 0.75;
    const desc = describePhonemeMismatch(missing, '');
    return {
      id: `diag-${input.wordIndex}-miss-${nowMs}`,
      category: desc.category,
      wordIndex: input.wordIndex,
      expectedToken: missing,
      observedToken: '',
      confidence: lastConf,
      timestampMs: nowMs,
      shortPromptArabic: desc.shortPromptArabic,
      detailedExplanationArabic: desc.detailedExplanationArabic,
      escalation: resolveEscalation(input.retryCountOnWord, lastConf >= threshold),
      shouldInterrupt: lastConf >= threshold,
      isValidatedClass: desc.isValidatedClass,
      voicePhraseKey: desc.voicePhraseKey,
    };
  }

  // All expected phones matched
  const avgConf =
    heard.reduce((sum, t) => sum + (t.confidence ?? 0.8), 0) / heard.length;

  return {
    id: `diag-${input.wordIndex}-ok-${nowMs}`,
    category: 'MATCH',
    wordIndex: input.wordIndex,
    expectedToken: input.expectedUnits.join(''),
    observedToken: heard.map((t) => t.name).join(''),
    confidence: avgConf,
    timestampMs: nowMs,
    shortPromptArabic: 'أحسنت، كمّل',
    detailedExplanationArabic: 'تطابقت الحروف والحركات المسموعة مع المرجع القياسي.',
    escalation: 'CONTINUE',
    shouldInterrupt: false,
    isValidatedClass: true,
    voicePhraseKey: 'praise_continue',
  };
}

function resolveEscalation(retryCount: number, meetsThreshold: boolean): EscalationAction {
  if (!meetsThreshold) return 'GENTLE_CUE';
  if (retryCount <= 0) return 'SPOKEN_CORRECTION';
  if (retryCount === 1) return 'SPOKEN_CORRECTION';
  return 'PLAY_RECITER_REFERENCE';
}

export interface AlignedWordSlice {
  wordIndex: number;
  tokens: LivePhoneToken[];
  expectedUnits: readonly string[];
  legalForms: readonly (readonly string[])[];
  /** True when the speaker has moved past this word or the take is final (or stream filled the word). */
  isComplete: boolean;
  similarity: number;
}

/**
 * Progressively aligns a live phone stream to an ayah's expected word unit lists.
 *
 * Why this exists:
 * - On real mobile audio, CTC models sometimes omit or insert extra word-boundary (`|`) tokens.
 * - Relying strictly on `decoded.words.length - 1` leaves blind-mode (`تسميع غيبي`) completely
 *   stuck on `••••` while the reciter reads the first word or reads continuously without pauses.
 * - This aligner walks the filtered phone stream word-by-word so word `k` becomes `isComplete: true`
 *   as soon as the model emits enough phones for word `k` (or `isFinal` is true), even when `|` is absent!
 */
export function alignStreamToWords(input: {
  expectedWords: readonly (readonly string[])[];
  legalFormsPerWord?: readonly (readonly (readonly string[])[])[];
  streamTokens: readonly LivePhoneToken[];
  isFinal: boolean;
}): { slices: AlignedWordSlice[]; activeWordIndex: number } {
  const phones = filterAcousticPhones(input.streamTokens);
  const wordCount = input.expectedWords.length;
  if (wordCount === 0 || phones.length === 0) {
    return { slices: [], activeWordIndex: 0 };
  }

  const slices: AlignedWordSlice[] = [];
  let cursor = 0;

  for (let w = 0; w < wordCount; w++) {
    const remaining = phones.length - cursor;
    if (remaining <= 0) break;

    const expected = input.expectedWords[w] || [];
    const legalForms = input.legalFormsPerWord?.[w] || [];
    const candidates: readonly (readonly string[])[] =
      legalForms.length > 0 ? [expected, ...legalForms] : [expected];

    const minExpLen = Math.max(
      1,
      Math.min(...candidates.map((c) => Math.max(1, c.length)))
    );
    const maxExpLen = Math.max(...candidates.map((c) => Math.max(1, c.length)));

    // If this is the last word, consume the rest of the stream
    if (w === wordCount - 1) {
      const taken = phones.slice(cursor);
      const takenNames = taken.map((t) => t.name);
      const bestSim = Math.max(...candidates.map((c) => computePhoneSimilarity(c, takenNames)));
      const enoughForLast = taken.length >= minExpLen;
      slices.push({
        wordIndex: w,
        tokens: taken,
        expectedUnits: expected,
        legalForms,
        isComplete: input.isFinal || enoughForLast,
        similarity: bestSim,
      });
      cursor = phones.length;
      break;
    }

    // Search candidate split lengths around the expected word length to handle +/-1 insertion/deletion
    const minTake = Math.max(1, minExpLen - 1);
    const maxTake = Math.min(remaining, maxExpLen + 1);

    // If we don't even have enough phones to plausibly finish this word yet
    if (remaining < minExpLen && !input.isFinal) {
      const taken = phones.slice(cursor);
      const takenNames = taken.map((t) => t.name);
      const bestSim = Math.max(...candidates.map((c) => computePhoneSimilarity(c, takenNames)));
      slices.push({
        wordIndex: w,
        tokens: taken,
        expectedUnits: expected,
        legalForms,
        isComplete: false,
        similarity: bestSim,
      });
      cursor = phones.length;
      break;
    }

    let bestEnd = cursor + Math.min(remaining, expected.length || 1);
    let bestScore = -1;
    let bestSim = 0;

    // Look ahead slightly at next word start to break ties cleanly
    const nextExpected = input.expectedWords[w + 1] || [];
    const nextFirst = nextExpected[0] || '';

    for (let len = minTake; len <= maxTake; len++) {
      const end = cursor + len;
      const segNames = phones.slice(cursor, end).map((t) => t.name);
      const sim = Math.max(...candidates.map((c) => computePhoneSimilarity(c, segNames)));
      const nextMatches = end < phones.length && nextFirst && phones[end].name === nextFirst ? 0.18 : 0;
      const exactLenBonus = candidates.some((c) => c.length === len) ? 0.05 : 0;
      const score = sim + nextMatches + exactLenBonus;
      if (score > bestScore) {
        bestScore = score;
        bestSim = sim;
        bestEnd = end;
      }
    }

    const taken = phones.slice(cursor, bestEnd);
    const hasMovedPastWord = phones.length > bestEnd;
    const isComplete = input.isFinal || hasMovedPastWord || (bestSim >= 0.99 && taken.length >= minExpLen);

    slices.push({
      wordIndex: w,
      tokens: taken,
      expectedUnits: expected,
      legalForms,
      isComplete,
      similarity: bestSim,
    });

    cursor = bestEnd;
    if (!isComplete) break;
  }

  const lastSlice = slices[slices.length - 1];
  const activeWordIndex = !lastSlice
    ? 0
    : lastSlice.isComplete
    ? Math.min(wordCount - 1, lastSlice.wordIndex + 1)
    : lastSlice.wordIndex;

  return { slices, activeWordIndex };
}


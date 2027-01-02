import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import {
  alignStreamToWords,
  describePhonemeMismatch,
  evaluateWordPhones,
  filterAcousticPhones,
} from '../domain/live_tajweed/LiveTajweedFeedbackEngine.ts';
import {
  MEMORIZATION_PLAN_TEMPLATES,
  createDefaultCommitmentState,
  isDailyTargetMet,
  recordDailyPractice,
} from '../domain/live_tajweed/MemorizationPlanEngine.ts';

describe('P0 Regression: CTC tokens exact sync', () => {
  it('matches models/saboorhsn/tokens.txt 251/251 inside inference.worker.ts', () => {
    const tokensPath = path.resolve('models/saboorhsn/tokens.txt');
    const lines = fs.readFileSync(tokensPath, 'utf8').trim().split(/\r?\n/);
    const expected: string[] = [];
    for (const line of lines) {
      const idx = line.lastIndexOf(' ');
      expected[Number(line.slice(idx + 1))] = line.slice(0, idx);
    }

    const workerSrc = fs.readFileSync(
      path.resolve('src/infrastructure/workers/inference.worker.ts'),
      'utf8'
    );
    const match = workerSrc.match(/const QURAN_CTC_TOKENS: string\[\] = (\[[\s\S]*?\]);/);
    expect(match).not.toBeNull();
    const actual = JSON.parse(match![1]) as string[];

    expect(actual.length).toBe(251);
    expect(actual).toEqual(expected);
  });

  it('uses matching onnxruntime-web@1.30.0 WASM path', () => {
    const workerSrc = fs.readFileSync(
      path.resolve('src/infrastructure/workers/inference.worker.ts'),
      'utf8'
    );
    expect(workerSrc).toContain('onnxruntime-web@1.30.0/dist/');
  });

  it('keeps public/sw.js and src/main.tsx cache version synchronized', () => {
    const swSrc = fs.readFileSync(path.resolve('public/sw.js'), 'utf8');
    const mainSrc = fs.readFileSync(path.resolve('src/main.tsx'), 'utf8');
    const swMatch = swSrc.match(/APP_VERSION = '(v[^']+)'/);
    const mainMatch = mainSrc.match(/CURRENT_VERSION = '(v[^']+)'/);
    expect(swMatch).not.toBeNull();
    expect(mainMatch).not.toBeNull();
    expect(swMatch![1]).toBe(mainMatch![1]);
  });
});

describe('LiveTajweedFeedbackEngine', () => {
  it('filters blanks and word boundaries accurately', () => {
    const filtered = filterAcousticPhones([
      { id: 0, name: '<blk>', firstMs: 0, peakMs: 0, lastMs: 0, confidence: 0.9 },
      { id: 3, name: 'ب', firstMs: 40, peakMs: 40, lastMs: 80, confidence: 0.99 },
      { id: 1, name: '|', firstMs: 80, peakMs: 80, lastMs: 80, confidence: 0.99 },
    ]);
    expect(filtered.map((t) => t.name)).toEqual(['ب']);
  });

  it('detects fatha vs damma substitution with clear Arabic coaching', () => {
    const res = describePhonemeMismatch('a', 'u');
    expect(res.category).toBe('VOWEL_SUBSTITUTION');
    expect(res.isValidatedClass).toBe(true);
    expect(res.shortPromptArabic).toContain('الفتح');
    expect(res.shortPromptArabic).toContain('الضم');
  });

  it('returns MATCH when all canonical phones align', () => {
    const diag = evaluateWordPhones({
      wordIndex: 0,
      expectedUnits: ['ب', 'i', 'س', 'م', 'i'],
      observedTokens: [
        { id: 3, name: 'ب', firstMs: 0, peakMs: 0, lastMs: 40, confidence: 0.99 },
        { id: 32, name: 'i', firstMs: 40, peakMs: 40, lastMs: 80, confidence: 0.98 },
        { id: 12, name: 'س', firstMs: 80, peakMs: 80, lastMs: 120, confidence: 0.97 },
        { id: 24, name: 'م', firstMs: 120, peakMs: 120, lastMs: 160, confidence: 0.98 },
        { id: 32, name: 'i', firstMs: 160, peakMs: 160, lastMs: 200, confidence: 0.99 },
      ],
      retryCountOnWord: 0,
      sensitivity: 'balanced',
    });
    expect(diag.category).toBe('MATCH');
    expect(diag.shouldInterrupt).toBe(false);
    expect(diag.escalation).toBe('CONTINUE');
  });

  it('interrupts on high-confidence vowel mistake and escalates to reciter replay on 3rd attempt', () => {
    const observed = [
      { id: 3, name: 'ب', firstMs: 0, peakMs: 0, lastMs: 40, confidence: 0.99 },
      { id: 33, name: 'u', firstMs: 40, peakMs: 40, lastMs: 80, confidence: 0.96 },
    ];
    const first = evaluateWordPhones({
      wordIndex: 0,
      expectedUnits: ['ب', 'i'],
      observedTokens: observed,
      retryCountOnWord: 0,
      sensitivity: 'balanced',
    });
    expect(first.shouldInterrupt).toBe(true);
    expect(first.escalation).toBe('SPOKEN_CORRECTION');

    const third = evaluateWordPhones({
      wordIndex: 0,
      expectedUnits: ['ب', 'i'],
      observedTokens: observed,
      retryCountOnWord: 2,
      sensitivity: 'balanced',
    });
    expect(third.escalation).toBe('PLAY_RECITER_REFERENCE');
  });

  it('never interrupts when confidence is below threshold', () => {
    const diag = evaluateWordPhones({
      wordIndex: 0,
      expectedUnits: ['ب', 'i'],
      observedTokens: [
        { id: 3, name: 'ب', firstMs: 0, peakMs: 0, lastMs: 40, confidence: 0.95 },
        { id: 33, name: 'u', firstMs: 40, peakMs: 40, lastMs: 80, confidence: 0.40 },
      ],
      retryCountOnWord: 0,
      sensitivity: 'strict',
    });
    expect(diag.shouldInterrupt).toBe(false);
    expect(diag.escalation).toBe('GENTLE_CUE');
  });

  it('accepts legal waqf/sukun alternative forms without false alarm', () => {
    const diag = evaluateWordPhones({
      wordIndex: 3,
      expectedUnits: ['ر', 'a', 'ح', 'ii', 'م', 'i'],
      legalForms: [['ر', 'a', 'ح', 'ii', 'م']],
      observedTokens: [
        { id: 10, name: 'ر', firstMs: 0, peakMs: 0, lastMs: 40, confidence: 0.99 },
        { id: 31, name: 'a', firstMs: 40, peakMs: 40, lastMs: 80, confidence: 0.98 },
        { id: 6, name: 'ح', firstMs: 80, peakMs: 80, lastMs: 120, confidence: 0.99 },
        { id: 35, name: 'ii', firstMs: 120, peakMs: 120, lastMs: 240, confidence: 0.98 },
        { id: 24, name: 'م', firstMs: 240, peakMs: 240, lastMs: 280, confidence: 0.99 },
      ],
      retryCountOnWord: 0,
      sensitivity: 'balanced',
    });
    expect(diag.category).toBe('MATCH');
    expect(diag.shouldInterrupt).toBe(false);
  });
});

describe('alignStreamToWords (boundary-less & progressive blind-mode tracking)', () => {
  const mkToks = (names: string[]) =>
    names.map((name, i) => ({
      id: name === '|' ? 1 : i + 2,
      name,
      firstMs: i * 40,
      peakMs: i * 40,
      lastMs: i * 40 + 40,
      confidence: 0.95,
    }));

  const expectedWords = [
    ['ب', 'i', 'س', 'م', 'i'],
    ['ل', 'a', 'ه', 'i'],
    ['ر', 'a', 'ح', 'ii', 'م', 'i'],
  ];

  it('reveals word 0 immediately when its phones match even before word 1 or isFinal', () => {
    const res = alignStreamToWords({
      expectedWords,
      streamTokens: mkToks(['ب', 'i', 'س', 'م', 'i']),
      isFinal: false,
    });
    expect(res.slices.length).toBe(1);
    expect(res.slices[0].isComplete).toBe(true);
    expect(res.slices[0].similarity).toBe(1);
    expect(res.activeWordIndex).toBe(1);
  });

  it('aligns all words correctly when WORD_BOUNDARY (|) tokens are completely absent', () => {
    const res = alignStreamToWords({
      expectedWords,
      streamTokens: mkToks(['ب', 'i', 'س', 'م', 'i', 'ل', 'a', 'ه', 'i', 'ر', 'a', 'ح', 'ii', 'م']),
      legalFormsPerWord: [[], [], [['ر', 'a', 'ح', 'ii', 'م']]],
      isFinal: false,
    });
    expect(res.slices.length).toBe(3);
    expect(res.slices[0].tokens.map((t) => t.name)).toEqual(['ب', 'i', 'س', 'م', 'i']);
    expect(res.slices[1].tokens.map((t) => t.name)).toEqual(['ل', 'a', 'ه', 'i']);
    expect(res.slices[2].tokens.map((t) => t.name)).toEqual(['ر', 'a', 'ح', 'ii', 'م']);
    expect(res.slices.every((s) => s.isComplete)).toBe(true);

    const lastDiag = evaluateWordPhones({
      wordIndex: 2,
      expectedUnits: res.slices[2].expectedUnits,
      legalForms: res.slices[2].legalForms,
      observedTokens: res.slices[2].tokens,
      retryCountOnWord: 0,
      sensitivity: 'balanced',
    });
    expect(lastDiag.category).toBe('MATCH');
  });

  it('ignores spurious extra word-boundary tokens without shifting later words', () => {
    const res = alignStreamToWords({
      expectedWords,
      streamTokens: mkToks(['ب', 'i', '|', 'س', 'م', 'i', '|', '|', 'ل', 'a', 'ه', 'i']),
      isFinal: false,
    });
    expect(res.slices.length).toBe(2);
    expect(res.slices[0].tokens.map((t) => t.name)).toEqual(['ب', 'i', 'س', 'م', 'i']);
    expect(res.slices[1].tokens.map((t) => t.name)).toEqual(['ل', 'a', 'ه', 'i']);
  });
});

describe('MemorizationPlanEngine', () => {
  it('provides 4 distinct daily lifestyle plans', () => {
    expect(MEMORIZATION_PLAN_TEMPLATES.length).toBe(4);
  });

  it('increments streak once daily target is met and deduplicates same day', () => {
    let state = { ...createDefaultCommitmentState(), activePlanId: 'busy_10m' as typeof MEMORIZATION_PLAN_TEMPLATES[number]['id'] };
    state = recordDailyPractice(state, 3, 7, '2027-01-01');
    expect(isDailyTargetMet(state)).toBe(true);
    expect(state.streakDays).toBe(1);

    // Same day extra practice must not double-count streak
    state = recordDailyPractice(state, 1, 2, '2027-01-01');
    expect(state.streakDays).toBe(1);

    // Next consecutive day increments streak
    state = recordDailyPractice(state, 3, 7, '2027-01-02');
    expect(state.streakDays).toBe(2);
  });
});

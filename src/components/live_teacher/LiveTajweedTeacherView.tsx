/**
 * @file LiveTajweedTeacherView.tsx
 * @module components/live_teacher
 * @description Live Speaking Tajweed Teacher powered by TajweedFormer V4 (@quran-lab/tajweedformer).
 *
 * Features:
 * - On-device streaming recognition (offline after first model download).
 * - Word-by-word phonetic & harakat comparison against canonical Quran reference pack.
 * - Half-duplex voice coaching (speaks Arabic feedback & pauses mic to prevent echo).
 * - Personalized daily memorization & commitment plans.
 * - Honest scientific & Sharia disclaimer (NPL-1.3 compliant).
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Mic,
  Square,
  Volume2,
  VolumeX,
  KeyRound,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Calendar,
  Flame,
  Clock,
  Sparkles,
  BookOpen,
  Play,
  RefreshCw,
  Bug,
  Copy,
  FlaskConical,
} from 'lucide-react';
import {
  TajweedFormerService,
  resolveQuranLabKey,
  saveLocalQuranLabKey,
  type TajweedEngineStatus,
} from '../../infrastructure/tajweedformer/TajweedFormerService.ts';
import {
  alignStreamToWords,
  evaluateWordPhones,
  filterAcousticPhones,
} from '../../domain/live_tajweed/LiveTajweedFeedbackEngine.ts';
import {
  DEFAULT_LIVE_TEACHER_CONFIG,
  type LivePhoneToken,
  type LiveTajweedDiagnosis,
  type TajweedSensitivityPreset,
} from '../../domain/live_tajweed/types.ts';
import {
  MEMORIZATION_PLAN_TEMPLATES,
  getPlanById,
  isDailyTargetMet,
  loadCommitmentState,
  recordDailyPractice,
  saveCommitmentState,
  type LearnerCommitmentState,
  type PlanTrackId,
} from '../../domain/live_tajweed/MemorizationPlanEngine.ts';
import { AuthenticReciterFeedbackVoiceProvider } from '../../domain/realtime_teacher/AuthenticReciterFeedbackVoiceProvider.ts';
import { ALL_114_SURAHS_MANIFEST, VerifiedQuranDataProvider } from '../../infrastructure/quran/VerifiedQuranDataProvider.ts';
import { RiwayahType } from '../../domain/quran/types.ts';
import type { TajweedChunk, TajweedEvent } from '@quran-lab/tajweedformer';

const LIVE_BUILD_TAG = 'v4.2-diag';

interface LiveDiagSnapshot {
  build: string;
  mode: 'mic' | 'clip' | 'idle';
  modelVersion: string;
  modelBuild: string;
  activeContext: string;
  defaultContext: string;
  refSource: 'words' | 'units' | 'none';
  refWordCount: number;
  refError: string;
  sampleRef0: string;
  chunks: number;
  speech: boolean;
  tokensCount: number;
  wordsCount: number;
  isFinal: boolean;
  lastEvent: string;
  rawText: string;
  micPerm: string;
  droppedChunks: number;
  sdkLastError: string;
  sampleClipsCount: number;
  lastException: string;
}

const EMPTY_DIAG: LiveDiagSnapshot = {
  build: LIVE_BUILD_TAG,
  mode: 'idle',
  modelVersion: '—',
  modelBuild: '—',
  activeContext: '—',
  defaultContext: '—',
  refSource: 'none',
  refWordCount: 0,
  refError: '',
  sampleRef0: '',
  chunks: 0,
  speech: false,
  tokensCount: 0,
  wordsCount: 0,
  isFinal: false,
  lastEvent: '—',
  rawText: '',
  micPerm: '—',
  droppedChunks: 0,
  sdkLastError: '',
  sampleClipsCount: 0,
  lastException: '',
};

export const LiveTajweedTeacherView: React.FC = () => {
  const [selectedSurah, setSelectedSurah] = useState<number>(1);
  const [selectedAyah, setSelectedAyah] = useState<number>(1);
  const [ayahText, setAyahText] = useState<string>('بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ');
  const [expectedWordCount, setExpectedWordCount] = useState<number>(4);

  // SDK key & engine state
  const [apiKeyInput, setApiKeyInput] = useState<string>(() => resolveQuranLabKey());
  const [engineStatus, setEngineStatus] = useState<TajweedEngineStatus>(() =>
    resolveQuranLabKey() ? 'INITIALIZING' : 'UNCONFIGURED'
  );
  const [statusDetail, setStatusDetail] = useState<string>(
    resolveQuranLabKey()
      ? 'اضغط «تفعيل المحرك» لتحميل النموذج الصوتي مرة واحدة وحفظه أوفلاين.'
      : 'أدخل مفتاح المطور (qlk_v1_...) من sdk.quranlab.ai لتفعيل المحفظ اللايف على جهازك.'
  );
  const [isListening, setIsListening] = useState<boolean>(false);
  const [isClipTesting, setIsClipTesting] = useState<boolean>(false);
  const [isTeacherSpeaking, setIsTeacherSpeaking] = useState<boolean>(false);
  const [heardText, setHeardText] = useState<string>('');
  const [lastDiagnosis, setLastDiagnosis] = useState<LiveTajweedDiagnosis | null>(null);
  const [sensitivity, setSensitivity] = useState<TajweedSensitivityPreset>(DEFAULT_LIVE_TEACHER_CONFIG.sensitivity);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(DEFAULT_LIVE_TEACHER_CONFIG.voiceEnabled);
  // Default false so first-time users see continuous Tarteel-style word reveal/coloring without sudden mic cutoffs
  const [autoInterrupt, setAutoInterrupt] = useState<boolean>(false);
  const [displayMode, setDisplayMode] = useState<'open' | 'blind'>('open');
  const [latencyContext, setLatencyContext] = useState<'c8_l64' | 'c16_l64'>('c16_l64');
  const [silenceTimeoutMs, setSilenceTimeoutMs] = useState<number>(0);
  const [wordStates, setWordStates] = useState<Array<'pending' | 'active' | 'correct' | 'error'>>([]);
  const [chunkCount, setChunkCount] = useState<number>(0);
  const [speechActive, setSpeechActive] = useState<boolean>(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [diagOpen, setDiagOpen] = useState<boolean>(false);
  const [diagInfo, setDiagInfo] = useState<LiveDiagSnapshot>(EMPTY_DIAG);
  const [copiedDiag, setCopiedDiag] = useState<boolean>(false);

  // Daily commitment plan state
  const [commitment, setCommitment] = useState<LearnerCommitmentState>(() => loadCommitmentState());
  const activePlan = useMemo(() => getPlanById(commitment.activePlanId), [commitment.activePlanId]);
  const targetMet = useMemo(() => isDailyTargetMet(commitment, activePlan), [commitment, activePlan]);

  const serviceRef = useRef<TajweedFormerService>(TajweedFormerService.getInstance());
  const voiceProviderRef = useRef<AuthenticReciterFeedbackVoiceProvider>(
    new AuthenticReciterFeedbackVoiceProvider(DEFAULT_LIVE_TEACHER_CONFIG.reciterId)
  );
  const retriesByWordRef = useRef<Map<number, number>>(new Map());
  const lastSpokenDiagIdRef = useRef<string | null>(null);
  const isSpeakingRef = useRef<boolean>(false);
  const evaluatedWordsRef = useRef<Set<number>>(new Set());
  const hasErrorRef = useRef<boolean>(false);
  const sessionRunIdRef = useRef<number>(0);
  const handlingChunkRef = useRef<boolean>(false);
  const autoExpandedDiagRef = useRef<boolean>(false);
  const commitmentRef = useRef<LearnerCommitmentState>(commitment);
  const sensitivityRef = useRef<TajweedSensitivityPreset>(sensitivity);
  const autoInterruptRef = useRef<boolean>(autoInterrupt);

  useEffect(() => { commitmentRef.current = commitment; }, [commitment]);
  useEffect(() => { sensitivityRef.current = sensitivity; }, [sensitivity]);
  useEffect(() => { autoInterruptRef.current = autoInterrupt; }, [autoInterrupt]);

  const ayahWords = useMemo(() => ayahText.trim().split(/\s+/).filter(Boolean), [ayahText]);

  useEffect(() => {
    setWordStates(ayahWords.map((_, i) => (i === 0 ? 'active' : 'pending')));
    setHeardText('');
    setLastDiagnosis(null);
    setLiveError(null);
    setChunkCount(0);
    setSpeechActive(false);
    evaluatedWordsRef.current.clear();
    retriesByWordRef.current.clear();
    hasErrorRef.current = false;
  }, [ayahWords]);

  const currentSurahMeta = useMemo(
    () => ALL_114_SURAHS_MANIFEST.find((s) => s.number === selectedSurah) || ALL_114_SURAHS_MANIFEST[0],
    [selectedSurah]
  );

  // Load canonical ayah text
  useEffect(() => {
    const provider = new VerifiedQuranDataProvider(true);
    let cancelled = false;
    provider
      .getAyahs(selectedSurah, selectedAyah, selectedAyah, RiwayahType.HAFS_AN_ASIM)
      .then((ayahs) => {
        if (cancelled || ayahs.length === 0) return;
        const text = ayahs[0].textUthmani;
        setAyahText(text);
        setExpectedWordCount(text.trim().split(/\s+/).length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedSurah, selectedAyah]);

  // Cleanup active mic session on unmount
  useEffect(() => {
    return () => {
      sessionRunIdRef.current++;
      serviceRef.current.stopSession().catch(() => {});
      voiceProviderRef.current.stop();
    };
  }, []);

  const handleInitEngine = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setEngineStatus('UNCONFIGURED');
      setStatusDetail('يرجى إدخال مفتاح qlk_v1_... أولاً من بوابة sdk.quranlab.ai');
      return;
    }
    saveLocalQuranLabKey(trimmed);
    try {
      await serviceRef.current.initialize(trimmed, (status, detail) => {
        setEngineStatus(status);
        if (detail) setStatusDetail(detail);
      });
    } catch (err: unknown) {
      setEngineStatus('ERROR');
      const msg = err instanceof Error ? err.message : String(err);
      setStatusDetail(`تعذر تشغيل المحرك: ${msg}. تأكد من صلاحية المفتاح وإضافة نطاق الموقع في sdk.quranlab.ai.`);
    }
  };

  const setSpeaking = (speaking: boolean) => {
    isSpeakingRef.current = speaking;
    setIsTeacherSpeaking(speaking);
  };

  const speakCoachMessage = async (diagnosis: LiveTajweedDiagnosis) => {
    if (!voiceEnabled || lastSpokenDiagIdRef.current === diagnosis.id) return;
    lastSpokenDiagIdRef.current = diagnosis.id;

    setSpeaking(true);
    if (diagnosis.escalation === 'PLAY_RECITER_REFERENCE') {
      await voiceProviderRef.current.playAuthenticAyah(
        selectedSurah,
        selectedAyah,
        () => setSpeaking(true),
        () => setSpeaking(false)
      );
      return;
    }

    await voiceProviderRef.current.speakValidatedFeedback(
      {
        message: diagnosis.shortPromptArabic,
      } as any,
      () => setSpeaking(true),
      () => setSpeaking(false)
    );
  };

  const resetSessionUi = (mode: 'mic' | 'clip') => {
    setHeardText('');
    setLastDiagnosis(null);
    setLiveError(null);
    setChunkCount(0);
    setSpeechActive(false);
    setWordStates(ayahWords.map((_, i) => (i === 0 ? 'active' : 'pending')));
    retriesByWordRef.current.clear();
    evaluatedWordsRef.current.clear();
    hasErrorRef.current = false;
    lastSpokenDiagIdRef.current = null;
    autoExpandedDiagRef.current = false;
    handlingChunkRef.current = false;

    const svcDiag = serviceRef.current.getDiagnostics();
    setDiagInfo({
      ...EMPTY_DIAG,
      mode,
      modelVersion: svcDiag.modelVersion ?? '—',
      modelBuild: svcDiag.modelBuild ?? '—',
      defaultContext: svcDiag.defaultContext ?? '—',
      activeContext: latencyContext,
      sampleClipsCount: svcDiag.sampleClipsCount,
      refError: svcDiag.refError ?? '',
    });
  };

  const refreshClientDiag = async () => {
    const cd = await serviceRef.current.getClientDiagnose();
    if (!cd) return;
    setDiagInfo((prev) => ({
      ...prev,
      micPerm: cd.microphone ?? prev.micPerm,
      droppedChunks: cd.droppedChunks ?? prev.droppedChunks,
      sdkLastError: cd.lastError ?? '',
    }));
  };

  const buildChunkProcessor = (
    runId: number,
    mode: 'mic' | 'clip',
    expectedUnitLists: string[][],
    legalFormsPerWord: string[][][]
  ) => {
    let localChunks = 0;

    return async (chunk: TajweedChunk) => {
      if (sessionRunIdRef.current !== runId) return;
      if (handlingChunkRef.current) return;
      handlingChunkRef.current = true;

      try {
        localChunks += 1;
        setChunkCount(localChunks);
        setSpeechActive(Boolean(chunk.speech));

        const decoded = chunk.decoded;
        const rawTokens = decoded.tokens || [];
        const acousticTokens: LivePhoneToken[] = filterAcousticPhones(
          rawTokens.map((t) => ({
            id: t.id,
            name: t.name,
            firstMs: t.firstMs,
            peakMs: t.peakMs,
            lastMs: t.lastMs,
            confidence: t.confidence,
          }))
        );
        const heardWords = decoded.words || [];
        const heardTextNow =
          decoded.text || rawTokens.map((t) => t.name).join(' ');

        if (heardTextNow) {
          setHeardText(heardTextNow);
        }

        setDiagInfo((prev) => ({
          ...prev,
          chunks: localChunks,
          speech: Boolean(chunk.speech),
          tokensCount: acousticTokens.length,
          wordsCount: heardWords.length,
          isFinal: Boolean(decoded.isFinal),
          rawText: heardTextNow.slice(0, 180),
        }));

        // Auto-expand diagnostics if audio is flowing (~2s / 6 chunks) with ZERO decoded tokens
        if (localChunks >= 6 && acousticTokens.length === 0 && !autoExpandedDiagRef.current) {
          autoExpandedDiagRef.current = true;
          setDiagOpen(true);
          refreshClientDiag().catch(() => {});
        }

        // Half-duplex echo guard: never evaluate while teacher voice is speaking
        if (isSpeakingRef.current || voiceProviderRef.current.isTeacherSpeaking) {
          return;
        }

        if (acousticTokens.length === 0) return;

        // Clip self-test only proves decoding + UI streaming (don't judge against unrelated ayah)
        if (mode === 'clip') {
          return;
        }

        // If no canonical reference is available at all, still advance cursor visually using heardWords
        if (expectedUnitLists.length === 0) {
          const fallbackIdx = Math.min(
            Math.max(0, heardWords.length - 1),
            Math.max(0, ayahWords.length - 1)
          );
          setWordStates((prev) =>
            prev.map((s, i) => (i < fallbackIdx ? 'correct' : i === fallbackIdx ? 'active' : s))
          );
          return;
        }

        // Choose exact word-boundary slicing when boundaries cleanly match; otherwise progressive stream aligner
        const useBoundaryWords =
          heardWords.length >= 2 && heardWords.length === expectedUnitLists.length;

        let activeIdx = 0;
        let completedWordSlices: Array<{
          wordIndex: number;
          expectedUnits: readonly string[];
          legalForms: readonly (readonly string[])[];
          tokens: LivePhoneToken[];
        }> = [];

        if (useBoundaryWords) {
          const completedUpTo = decoded.isFinal
            ? heardWords.length
            : Math.max(0, heardWords.length - 1);
          activeIdx = Math.min(heardWords.length - 1, Math.max(0, expectedUnitLists.length - 1));
          for (let idx = 0; idx < completedUpTo; idx++) {
            const hw = heardWords[idx];
            if (!hw) continue;
            completedWordSlices.push({
              wordIndex: idx,
              expectedUnits: expectedUnitLists[idx] || [],
              legalForms: legalFormsPerWord[idx] || [],
              tokens: hw.tokens.map((t) => ({
                id: t.id,
                name: t.name,
                firstMs: t.firstMs,
                peakMs: t.peakMs,
                lastMs: t.lastMs,
                confidence: t.confidence,
              })),
            });
          }
        } else {
          const aligned = alignStreamToWords({
            expectedWords: expectedUnitLists,
            legalFormsPerWord,
            streamTokens: acousticTokens,
            isFinal: Boolean(decoded.isFinal),
          });
          activeIdx = aligned.activeWordIndex;
          completedWordSlices = aligned.slices
            .filter((s) => s.isComplete)
            .map((s) => ({
              wordIndex: s.wordIndex,
              expectedUnits: s.expectedUnits,
              legalForms: s.legalForms,
              tokens: s.tokens,
            }));
        }

        for (const slice of completedWordSlices) {
          const idx = slice.wordIndex;
          if (evaluatedWordsRef.current.has(idx)) continue;
          if (slice.expectedUnits.length === 0) continue;

          const prevRetries = retriesByWordRef.current.get(idx) || 0;
          const diag = evaluateWordPhones({
            wordIndex: idx,
            expectedUnits: slice.expectedUnits,
            legalForms: slice.legalForms,
            observedTokens: slice.tokens,
            retryCountOnWord: prevRetries,
            sensitivity: sensitivityRef.current,
          });

          evaluatedWordsRef.current.add(idx);
          setLastDiagnosis(diag);

          if (diag.category === 'MATCH') {
            setWordStates((prev) =>
              prev.map((s, i) =>
                i === idx ? 'correct' : i === idx + 1 && s === 'pending' ? 'active' : s
              )
            );
          } else {
            hasErrorRef.current = true;
            setWordStates((prev) => prev.map((s, i) => (i === idx ? 'error' : s)));
            if (diag.shouldInterrupt && autoInterruptRef.current) {
              retriesByWordRef.current.set(idx, prevRetries + 1);
              sessionRunIdRef.current++;
              await serviceRef.current.stopSession();
              setIsListening(false);
              setSpeechActive(false);
              setEngineStatus('READY');
              setStatusDetail(`توقّف تصحيح: ${diag.shortPromptArabic}`);
              await speakCoachMessage(diag);
              return;
            }
          }
        }

        // Advance active highlight cursor
        setWordStates((prev) =>
          prev.map((s, i) => (i === activeIdx && s === 'pending' ? 'active' : s))
        );

        // Full ayah completion check
        if (
          evaluatedWordsRef.current.size >= expectedUnitLists.length &&
          !hasErrorRef.current
        ) {
          const updated = recordDailyPractice(commitmentRef.current, 1, 0);
          setCommitment(updated);
          setStatusDetail('أحسنت! تم إتقان الآية وتحديث خطة الحفظ اليومية.');
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('[LiveTajweedTeacherView] onChunk error:', err);
        setLiveError(`خطأ أثناء معالجة الصوت: ${msg}`);
        setDiagInfo((prev) => ({ ...prev, lastException: msg }));
        setDiagOpen(true);
      } finally {
        handlingChunkRef.current = false;
      }
    };
  };

  const buildEventHandler = (runId: number, mode: 'mic' | 'clip') => {
    return (ev: TajweedEvent) => {
      if (sessionRunIdRef.current !== runId) return;
      setDiagInfo((prev) => ({ ...prev, lastEvent: ev.type + ('reason' in ev && ev.reason ? `(${ev.reason})` : '') }));

      if (ev.type === 'speechStarted') {
        setSpeechActive(true);
        if (mode === 'mic') setStatusDetail('🔊 يتم التقاط صوتك الآن...');
      } else if (ev.type === 'speechEnded') {
        setSpeechActive(false);
      } else if (ev.type === 'ended') {
        setIsListening(false);
        setIsClipTesting(false);
        setSpeechActive(false);
        refreshClientDiag().catch(() => {});
        if (ev.reason === 'error' && ev.error) {
          setEngineStatus('ERROR');
          const errMsg = `${ev.error.code}: ${ev.error.fix}`;
          setLiveError(errMsg);
          setDiagOpen(true);
          setStatusDetail(`تعذر الاستماع: ${errMsg}`);
        } else {
          setEngineStatus('READY');
          if (ev.reason === 'silence') {
            setStatusDetail('انتهت الجلسة بعد فترة صمت — اضغط «ابدأ التسميع اللايف» للمتابعة.');
          } else if (mode === 'clip' && ev.reason === 'sourceEnd') {
            setStatusDetail('✅ انتهى اختبار المقطع التجريبي — راجع «المسموع» ولوحة التشخيص.');
          }
        }
      }
    };
  };

  const handleStartLive = async () => {
    if (!serviceRef.current.isReady()) {
      await handleInitEngine();
      if (!serviceRef.current.isReady()) return;
    }

    const runId = ++sessionRunIdRef.current;
    resetSessionUi('mic');

    try {
      const refBundle = await serviceRef.current.getReferenceData(selectedSurah, selectedAyah);
      const expectedUnitLists = refBundle.unitLists.map((uids) =>
        uids.map((uid) => serviceRef.current.getTokenName(uid) || String(uid))
      );
      const legalFormsPerWord = refBundle.legalFormLists.map((forms) =>
        forms.map((uids) => uids.map((uid) => serviceRef.current.getTokenName(uid) || String(uid)))
      );

      setDiagInfo((prev) => ({
        ...prev,
        refSource: refBundle.source,
        refWordCount: expectedUnitLists.length,
        refError: refBundle.error ?? '',
        sampleRef0: expectedUnitLists[0]?.join(' ') ?? '',
      }));

      setEngineStatus('LISTENING');
      setStatusDetail('المايك مفتوح — اقرأ الآية وستظهر/تُلوَّن كل كلمة فور نطقها.');
      setIsListening(true);
      setIsClipTesting(false);

      await serviceRef.current.startMicrophoneSession({
        endOnSilenceMs: silenceTimeoutMs,
        context: latencyContext,
        onChunk: buildChunkProcessor(runId, 'mic', expectedUnitLists, legalFormsPerWord),
        onEvent: buildEventHandler(runId, 'mic'),
      });
      refreshClientDiag().catch(() => {});
    } catch (err: unknown) {
      setIsListening(false);
      setIsClipTesting(false);
      setSpeechActive(false);
      setEngineStatus('ERROR');
      const msg = err instanceof Error ? err.message : String(err);
      setLiveError(msg);
      setDiagInfo((prev) => ({ ...prev, lastException: msg }));
      setDiagOpen(true);
      setStatusDetail(`تعذر بدء الجلسة المباشرة: ${msg}`);
    }
  };

  /**
   * Built-in mic-free self-test: runs the model's bundled sample clip through the
   * exact same decoding pipeline to prove whether the SDK/model/decoder works on this device.
   */
  const handleRunClipTest = async () => {
    if (!serviceRef.current.isReady()) {
      await handleInitEngine();
      if (!serviceRef.current.isReady()) return;
    }

    const clips = serviceRef.current.getSampleClips();
    if (!clips.length) {
      setLiveError('النموذج المحمّل لا يحتوي على مقطع تجريبي مدمج (sampleClips فارغة).');
      setDiagOpen(true);
      return;
    }

    const runId = ++sessionRunIdRef.current;
    resetSessionUi('clip');
    setDiagOpen(true);

    try {
      const refBundle = await serviceRef.current.getReferenceData(selectedSurah, selectedAyah);
      const expectedUnitLists = refBundle.unitLists.map((uids) =>
        uids.map((uid) => serviceRef.current.getTokenName(uid) || String(uid))
      );
      setDiagInfo((prev) => ({
        ...prev,
        refSource: refBundle.source,
        refWordCount: expectedUnitLists.length,
        refError: refBundle.error ?? '',
        sampleRef0: expectedUnitLists[0]?.join(' ') ?? '',
      }));

      setIsClipTesting(true);
      setIsListening(true);
      setEngineStatus('LISTENING');
      setStatusDetail(`🧪 جاري اختبار المقطع المدمج «${clips[0].name}» بدون مايك...`);

      await serviceRef.current.startClipSession(clips[0], {
        context: latencyContext,
        pace: 'fast',
        onChunk: buildChunkProcessor(runId, 'clip', [], []),
        onEvent: buildEventHandler(runId, 'clip'),
      });
    } catch (err: unknown) {
      setIsListening(false);
      setIsClipTesting(false);
      setSpeechActive(false);
      setEngineStatus('ERROR');
      const msg = err instanceof Error ? err.message : String(err);
      setLiveError(`فشل اختبار المقطع التجريبي: ${msg}`);
      setDiagInfo((prev) => ({ ...prev, lastException: msg }));
    }
  };

  const handleStopLive = async () => {
    sessionRunIdRef.current++;
    await serviceRef.current.stopSession();
    voiceProviderRef.current.stop();
    setIsListening(false);
    setIsClipTesting(false);
    setSpeechActive(false);
    setIsTeacherSpeaking(false);
    setEngineStatus(serviceRef.current.isReady() ? 'READY' : 'UNCONFIGURED');
    setStatusDetail('تم إيقاف الجلسة.');
  };

  const handleCopyDiag = async () => {
    try {
      const report = JSON.stringify(
        {
          ...diagInfo,
          surah: selectedSurah,
          ayah: selectedAyah,
          displayMode,
          autoInterrupt,
          silenceTimeoutMs,
          liveError,
          wordStates,
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        },
        null,
        2
      );
      await navigator.clipboard.writeText(report);
      setCopiedDiag(true);
      setTimeout(() => setCopiedDiag(false), 2000);
    } catch {
      // Fallback: ignore if clipboard API unavailable
    }
  };

  const handlePlayHusary = async () => {
    if (isListening) await handleStopLive();
    setIsTeacherSpeaking(true);
    await voiceProviderRef.current.playAuthenticAyah(
      selectedSurah,
      selectedAyah,
      () => setIsTeacherSpeaking(true),
      () => setIsTeacherSpeaking(false)
    );
  };

  const handleSelectPlan = (planId: PlanTrackId) => {
    const next: LearnerCommitmentState = { ...commitment, activePlanId: planId };
    saveCommitmentState(next);
    setCommitment(next);
  };

  const handleLogManualReview = () => {
    setCommitment(recordDailyPractice(commitment, 0, 5));
  };

  const newPct =
    activePlan.newAyahsPerDay > 0
      ? Math.min(100, Math.round((commitment.completedAyahsToday / activePlan.newAyahsPerDay) * 100))
      : 100;
  const revPct =
    activePlan.reviewAyahsPerDay > 0
      ? Math.min(100, Math.round((commitment.reviewedAyahsToday / activePlan.reviewAyahsPerDay) * 100))
      : 100;

  return (
    <div className="space-y-6" dir="rtl">
      {/* Hero Banner */}
      <div className="bg-gradient-to-l from-emerald-950 via-stone-900 to-emerald-900 text-white rounded-3xl p-6 sm:p-8 shadow-xl border border-emerald-500/20">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-xs font-bold">
                <Sparkles className="w-3.5 h-3.5" />
                <span>المحفظ المتكلم اللايف &bull; TajweedFormer V4 (على جهازك أوفلاين)</span>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-white/10 text-amber-200 border border-white/20 text-[11px] font-mono font-bold">
                {LIVE_BUILD_TAG}
              </span>
            </div>
            <h2 className="text-xl sm:text-2xl font-black font-arabic-heading">
              استماع فوري لكل حركة وحرف مع مقاطعة ذكية وتوجيه صوتي
            </h2>
            <p className="text-xs sm:text-sm text-stone-300 max-w-2xl leading-relaxed">
              نموذج صوتي متدفق بدون Language Model (لا يخفي الأخطاء ولا يُصلحها من تلقاء نفسه). يعمل محلياً داخل جهازك بعد أول تحميل.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
                engineStatus === 'LISTENING'
                  ? 'bg-rose-500/20 text-rose-200 border-rose-400/40 animate-pulse'
                  : engineStatus === 'READY'
                  ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40'
                  : engineStatus === 'ERROR'
                  ? 'bg-amber-500/20 text-amber-200 border-amber-400/40'
                  : 'bg-white/10 text-stone-200 border-white/20'
              }`}
            >
              {engineStatus === 'LISTENING'
                ? '🔴 يستمع الآن...'
                : engineStatus === 'READY'
                ? '✅ المحرك جاهز (أوفلاين)'
                : engineStatus === 'DOWNLOADING_MODEL'
                ? '⏳ جاري تحميل النموذج...'
                : engineStatus === 'ERROR'
                ? '⚠️ يحتاج مراجعة'
                : '🔑 بانتظار مفتاح SDK'}
            </span>
          </div>
        </div>
      </div>

      {/* Honest Sharia & Scientific Disclaimer (Mandatory NPL-1.3 compliance) */}
      <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 flex items-start gap-3 text-xs leading-relaxed">
        <ShieldCheck className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
        <div>
          <strong>ضابط الأمانة العلمية والشرعية:</strong> هذا النظام <strong>مساعد تدريبي ذكي</strong> يلتقط أخطاء الحركات والحروف وبعض أزمنة المد بدقة عالية لمساعدتك على الإتقان اليومي، لكنه <strong>لا يُعدّ حكماً شرعياً ولا يمنح إجازة أو سنداً متصلاً</strong>. الإجازة بالسند المتصل إلى النبي ﷺ تبقى حصراً عبر <strong>المشافهة على يد شيخ متقن مجاز</strong>.
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Main Live Recitation Stage */}
        <div className="lg:col-span-8 space-y-5">
          {/* SDK Key Configuration (Saved locally in browser, never sent to chat) */}
          <div className="bg-white rounded-3xl p-5 border border-stone-200 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-stone-900 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-emerald-700" />
                <span>مفتاح تشغيل TajweedFormer V4 (محفوظ محلياً على جهازك فقط)</span>
              </h3>
              <a
                href="https://sdk.quranlab.ai"
                target="_blank"
                rel="noreferrer"
                className="text-2xs font-bold text-emerald-800 hover:underline"
              >
                احصل على مفتاح مجاني ←
              </a>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="qlk_v1_..."
                className="flex-1 px-3 py-2 text-xs font-mono bg-stone-50 border border-stone-300 rounded-xl focus:ring-2 focus:ring-emerald-700 outline-none"
                dir="ltr"
              />
              <button
                onClick={handleInitEngine}
                disabled={engineStatus === 'INITIALIZING' || engineStatus === 'DOWNLOADING_MODEL'}
                className="px-4 py-2 rounded-xl bg-emerald-900 hover:bg-emerald-800 text-white text-xs font-bold transition-all cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${engineStatus === 'DOWNLOADING_MODEL' ? 'animate-spin' : ''}`} />
                <span>تفعيل المحرك</span>
              </button>
            </div>
            <p className="text-2xs text-stone-600">{statusDetail}</p>
          </div>

          {/* Ayah Selection + Mushaf Card */}
          <div className="bg-gradient-to-b from-[#fdfbf7] to-[#f7f2e7] rounded-3xl p-6 border-2 border-[#e7dec7] shadow-sm space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <select
                  value={selectedSurah}
                  onChange={(e) => {
                    setSelectedSurah(Number(e.target.value));
                    setSelectedAyah(1);
                  }}
                  className="px-3 py-1.5 rounded-xl border border-amber-800/30 bg-white text-xs font-bold text-stone-900"
                >
                  {ALL_114_SURAHS_MANIFEST.map((s) => (
                    <option key={s.number} value={s.number}>
                      {s.number}. سورة {s.nameArabic}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={1}
                  max={currentSurahMeta.totalAyahs}
                  value={selectedAyah}
                  onChange={(e) =>
                    setSelectedAyah(
                      Math.max(1, Math.min(currentSurahMeta.totalAyahs, Number(e.target.value) || 1))
                    )
                  }
                  className="w-20 px-2.5 py-1.5 rounded-xl border border-amber-800/30 bg-white text-xs font-bold text-center"
                />
                <span className="text-2xs text-stone-600">/ {currentSurahMeta.totalAyahs}</span>
              </div>

              <button
                onClick={handlePlayHusary}
                className="px-3.5 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>اسمعها بصوت الحصري</span>
              </button>
            </div>

            {/* Mode toggle (Open Mushaf vs Blind Tarteel-style reveal) */}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setDisplayMode('open')}
                className={`px-3.5 py-1.5 rounded-xl text-2xs font-bold border transition-all cursor-pointer ${
                  displayMode === 'open'
                    ? 'bg-emerald-900 text-white border-emerald-900'
                    : 'bg-white text-stone-700 border-stone-300'
                }`}
              >
                📖 مصحف مفتوح (تلوين تلقائي)
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('blind')}
                className={`px-3.5 py-1.5 rounded-xl text-2xs font-bold border transition-all cursor-pointer ${
                  displayMode === 'blind'
                    ? 'bg-emerald-900 text-white border-emerald-900'
                    : 'bg-white text-stone-700 border-stone-300'
                }`}
              >
                🙈 تسميع غيبي (يكشف الكلمة لما تقرأها صح)
              </button>
            </div>

            {/* Word-by-word Tarteel-style Mushaf board */}
            <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3 py-4 px-2" dir="rtl">
              {ayahWords.map((word, idx) => {
                const state = wordStates[idx] || 'pending';
                const hidden = displayMode === 'blind' && state !== 'correct' && state !== 'error';
                const chipClass =
                  state === 'correct'
                    ? 'bg-emerald-100 text-emerald-950 border-emerald-400 shadow-2xs'
                    : state === 'error'
                    ? 'bg-rose-100 text-rose-950 border-rose-400 ring-2 ring-rose-300'
                    : state === 'active'
                    ? 'bg-amber-100 text-amber-950 border-amber-400 ring-2 ring-amber-300/80'
                    : 'bg-white/80 text-stone-800 border-amber-800/15';

                return (
                  <span
                    key={`${selectedSurah}-${selectedAyah}-${idx}`}
                    className={`px-3 py-1.5 sm:px-4 sm:py-2 rounded-2xl border transition-all font-amiri-quran text-2xl sm:text-4xl leading-[1.8] ${chipClass}`}
                  >
                    {hidden ? '••••' : word}
                    {state === 'correct' && (
                      <span className="text-xs text-emerald-700 font-sans mr-1">✓</span>
                    )}
                  </span>
                );
              })}
              <span className="inline-flex items-center justify-center w-9 h-9 rounded-full border-2 border-amber-700/50 bg-amber-50/80 text-amber-900 font-bold text-sm font-mono shadow-2xs">
                {selectedAyah}
              </span>
            </div>

            {/* Live Microphone Telemetry Pill */}
            {(isListening || chunkCount > 0 || liveError) && (
              <div className="flex flex-wrap items-center justify-center gap-2 text-2xs font-bold">
                <span className={`px-2.5 py-1 rounded-full border ${isListening ? 'bg-rose-50 text-rose-800 border-rose-300' : 'bg-stone-100 text-stone-700 border-stone-300'}`}>
                  {isListening ? '🎙️ المايك مفتوح' : '⏸️ متوقف'}
                </span>
                <span className={`px-2.5 py-1 rounded-full border ${isListening && speechActive ? 'bg-emerald-50 text-emerald-800 border-emerald-300 animate-pulse' : 'bg-stone-100 text-stone-600 border-stone-200'}`}>
                  {isListening && speechActive ? '🔊 يلتقط صوتك الآن' : '🤫 صمت'}
                </span>
                <span className="px-2.5 py-1 rounded-full bg-white text-stone-700 border border-stone-200 font-mono">
                  مقاطع: {chunkCount}
                </span>
                <span className="px-2.5 py-1 rounded-full bg-white text-stone-700 border border-stone-200">
                  كلمات: {expectedWordCount}
                </span>
              </div>
            )}

            {/* Instant Above-the-Fold Heard Preview & Diagnosis (Mobile-first!) */}
            {(heardText || lastDiagnosis) && (
              <div className="space-y-2">
                {heardText && (
                  <div
                    className="px-3 py-2 rounded-xl bg-white/90 border border-amber-800/20 text-xs font-mono text-stone-800 text-center break-words"
                    dir="ltr"
                  >
                    <span className="text-stone-500 font-sans ml-1">المسموع:</span>
                    {heardText}
                  </div>
                )}
                {lastDiagnosis && (
                  <div
                    className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold text-center ${
                      lastDiagnosis.category === 'MATCH'
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                        : 'bg-rose-50 border-rose-300 text-rose-950'
                    }`}
                  >
                    {lastDiagnosis.shortPromptArabic}
                    <span className="block font-normal text-[11px] opacity-80 mt-0.5">
                      {lastDiagnosis.detailedExplanationArabic}
                    </span>
                  </div>
                )}
              </div>
            )}

            {liveError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-2xs font-bold text-center">
                ⚠️ {liveError}
              </div>
            )}

            {/* Live Controls */}
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2 border-t border-amber-800/15">
              <button
                onClick={isListening ? handleStopLive : handleStartLive}
                className={`px-6 py-3 rounded-2xl text-xs sm:text-sm font-black flex items-center gap-2 shadow-md transition-all cursor-pointer active:scale-95 ${
                  isListening
                    ? 'bg-rose-600 hover:bg-rose-700 text-white'
                    : 'bg-emerald-900 hover:bg-emerald-800 text-white'
                }`}
              >
                {isListening ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                <span>
                  {isListening
                    ? isClipTesting
                      ? 'إيقاف الاختبار'
                      : 'إيقاف التسميع اللايف'
                    : 'ابدأ التسميع اللايف'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleRunClipTest}
                disabled={isListening}
                className="px-4 py-2.5 rounded-2xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-300 text-indigo-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                title="يختبر نموذج TajweedFormer V4 بمقطع صوتي مدمج بدون استخدام المايك"
              >
                <FlaskConical className="w-4 h-4 text-indigo-700" />
                <span>اختبار بدون مايك</span>
              </button>

              <button
                onClick={() => setVoiceEnabled((v) => !v)}
                className="px-3.5 py-2.5 rounded-xl bg-white border border-stone-300 text-xs font-bold text-stone-800 flex items-center gap-1.5 cursor-pointer"
              >
                {voiceEnabled ? <Volume2 className="w-4 h-4 text-emerald-700" /> : <VolumeX className="w-4 h-4 text-stone-400" />}
                <span>{voiceEnabled ? 'رد صوتي مفعّل' : 'رد صوتي صامت'}</span>
              </button>

              <label className="flex items-center gap-1.5 text-2xs font-bold text-stone-700 bg-white px-3 py-2 rounded-xl border border-stone-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoInterrupt}
                  onChange={(e) => setAutoInterrupt(e.target.checked)}
                />
                <span>إيقاف تلقائي عند الخطأ</span>
              </label>

              <select
                value={silenceTimeoutMs}
                onChange={(e) => setSilenceTimeoutMs(Number(e.target.value))}
                className="px-3 py-2 rounded-xl bg-white border border-stone-300 text-2xs font-bold text-stone-800"
              >
                <option value={0}>استماع مستمر (موصى به للغيبي)</option>
                <option value={6000}>إيقاف بعد 6 ثوانٍ صمت</option>
                <option value={3000}>إيقاف بعد 3 ثوانٍ صمت</option>
              </select>

              <select
                value={latencyContext}
                onChange={(e) => setLatencyContext(e.target.value as 'c8_l64' | 'c16_l64')}
                className="px-3 py-2 rounded-xl bg-white border border-stone-300 text-2xs font-bold text-stone-800"
              >
                <option value="c8_l64">أسرع استجابة (160ms)</option>
                <option value="c16_l64">متوازن (320ms - موصى به)</option>
              </select>

              <select
                value={sensitivity}
                onChange={(e) => setSensitivity(e.target.value as TajweedSensitivityPreset)}
                className="px-3 py-2 rounded-xl bg-white border border-stone-300 text-2xs font-bold text-stone-800"
              >
                <option value="strict">دقة صارمة (إنذارات أقل)</option>
                <option value="balanced">متوازن (موصى به)</option>
                <option value="sensitive">حساس (للتدريب المكثّف)</option>
              </select>
            </div>

            {/* Live Diagnostic Panel (auto-expands on zero-token anomaly or errors) */}
            <div className="pt-2 border-t border-amber-800/10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const next = !diagOpen;
                    setDiagOpen(next);
                    if (next) refreshClientDiag().catch(() => {});
                  }}
                  className="inline-flex items-center gap-1.5 text-2xs font-bold text-stone-600 hover:text-stone-900 cursor-pointer"
                >
                  <Bug className="w-3.5 h-3.5 text-amber-700" />
                  <span>{diagOpen ? 'إخفاء لوحة التشخيص اللحظي' : 'عرض لوحة التشخيص اللحظي'}</span>
                </button>
                <span className="text-[11px] font-mono text-stone-500">
                  {LIVE_BUILD_TAG} &bull; tok:{diagInfo.tokensCount} &bull; w:{diagInfo.wordsCount} &bull; ref:{diagInfo.refSource}({diagInfo.refWordCount})
                </span>
              </div>

              {diagOpen && (
                <div className="mt-2 p-3 rounded-2xl bg-stone-900 text-stone-100 text-[11px] font-mono space-y-2" dir="ltr">
                  {diagInfo.chunks >= 6 && diagInfo.tokensCount === 0 && (
                    <div className="p-2 rounded-lg bg-amber-500/20 border border-amber-400/50 text-amber-200 font-sans text-xs text-right" dir="rtl">
                      ⚠️ وصل {diagInfo.chunks} مقطع لكن <strong>صفر حروف مفككة (tokens=0)</strong>!
                      {diagInfo.speech
                        ? ' طبقة التوقيت التقطت صوتاً، لكن طبقة الحروف (log_probs) فارغة — جرّب زر «اختبار بدون مايك» للتأكد هل المشكلة من المايك أم من النموذج.'
                        : ' لا يوجد صوت واصل للنموذج أو الصوت ضعيف جداً — تأكد من إذن المايك ثم جرّب زر «اختبار بدون مايك».'}
                    </div>
                  )}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1">
                    <div>build: <span className="text-amber-300">{diagInfo.build}</span></div>
                    <div>mode: <span className="text-emerald-300">{diagInfo.mode}</span></div>
                    <div>model: {diagInfo.modelVersion}</div>
                    <div>ctx: {diagInfo.activeContext} (def:{diagInfo.defaultContext})</div>
                    <div>ref: <span className={diagInfo.refWordCount > 0 ? 'text-emerald-300' : 'text-rose-300'}>{diagInfo.refSource} ({diagInfo.refWordCount})</span></div>
                    <div>clips: {diagInfo.sampleClipsCount}</div>
                    <div>chunks: {diagInfo.chunks}</div>
                    <div>speech: {String(diagInfo.speech)}</div>
                    <div>tokens: <span className={diagInfo.tokensCount > 0 ? 'text-emerald-300' : 'text-amber-300'}>{diagInfo.tokensCount}</span></div>
                    <div>words: {diagInfo.wordsCount}</div>
                    <div>isFinal: {String(diagInfo.isFinal)}</div>
                    <div>event: {diagInfo.lastEvent}</div>
                    <div>mic: {diagInfo.micPerm}</div>
                    <div>dropped: {diagInfo.droppedChunks}</div>
                    <div>sdkErr: {diagInfo.sdkLastError || 'none'}</div>
                  </div>
                  {diagInfo.sampleRef0 && (
                    <div className="text-stone-300 break-words">ref[0]: {diagInfo.sampleRef0}</div>
                  )}
                  {diagInfo.rawText && (
                    <div className="text-emerald-200 break-words">raw: {diagInfo.rawText}</div>
                  )}
                  {diagInfo.refError && (
                    <div className="text-rose-300 break-words">refErr: {diagInfo.refError}</div>
                  )}
                  {diagInfo.lastException && (
                    <div className="text-rose-300 break-words">exc: {diagInfo.lastException}</div>
                  )}
                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      onClick={handleCopyDiag}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px] font-sans cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{copiedDiag ? 'تم النسخ!' : 'نسخ تقرير التشخيص'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Live Phoneme Stream & Diagnosis Card */}
          <div className="bg-white rounded-3xl p-5 border border-stone-200 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-stone-600">ما يسمعه النموذج لحظياً:</h4>
              {isTeacherSpeaking && (
                <span className="text-2xs font-bold text-emerald-700 animate-pulse">
                  🔊 المحفظ يتحدث الآن (المايك مكتوم لمنع الصدى)
                </span>
              )}
            </div>
            <div
              className="min-h-[44px] p-3 rounded-xl bg-stone-50 border border-stone-200 font-mono text-sm text-stone-800 text-center"
              dir="ltr"
            >
              {heardText || '— بانتظار بدء التلاوة —'}
            </div>

            {lastDiagnosis && (
              <div
                className={`p-4 rounded-2xl border flex items-start gap-3 ${
                  lastDiagnosis.category === 'MATCH'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : 'bg-rose-50 border-rose-200 text-rose-950'
                }`}
              >
                {lastDiagnosis.category === 'MATCH' ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
                )}
                <div className="space-y-1 text-xs">
                  <div className="font-black text-sm">{lastDiagnosis.shortPromptArabic}</div>
                  <p className="opacity-90">{lastDiagnosis.detailedExplanationArabic}</p>
                  <div className="text-[11px] font-mono opacity-75">
                    ثقة الكشف: {Math.round(lastDiagnosis.confidence * 100)}% &bull; الفئة: {lastDiagnosis.category}
                    {!lastDiagnosis.isValidatedClass ? ' (تذكير غير معياري)' : ''}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Personalized Daily Commitment Plans Sidebar */}
        <aside className="lg:col-span-4 space-y-4">
          <div className="bg-white rounded-3xl p-5 border border-stone-200 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black text-stone-900 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-emerald-700" />
                <span>خطة الحفظ والالتزام اليومي</span>
              </h3>
              <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-100 text-amber-900 text-2xs font-black">
                <Flame className="w-3.5 h-3.5 text-amber-600" />
                <span>{commitment.streakDays} يوم</span>
              </div>
            </div>

            {/* Today's Progress */}
            <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-bold text-emerald-950">
                <span>إنجاز اليوم</span>
                <span>{targetMet ? '✅ اكتمل هدف اليوم!' : 'قيد التنفيذ'}</span>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-2xs text-stone-700">
                  <span>حفظ جديد</span>
                  <span className="font-mono font-bold">
                    {commitment.completedAyahsToday} / {activePlan.newAyahsPerDay} آية
                  </span>
                </div>
                <div className="h-2 bg-white rounded-full overflow-hidden border border-emerald-200">
                  <div className="h-full bg-emerald-700 transition-all" style={{ width: `${newPct}%` }} />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-2xs text-stone-700">
                  <span>مراجعة وتثبيت</span>
                  <span className="font-mono font-bold">
                    {commitment.reviewedAyahsToday} / {activePlan.reviewAyahsPerDay} آية
                  </span>
                </div>
                <div className="h-2 bg-white rounded-full overflow-hidden border border-emerald-200">
                  <div className="h-full bg-amber-600 transition-all" style={{ width: `${revPct}%` }} />
                </div>
              </div>

              <button
                onClick={handleLogManualReview}
                className="w-full py-1.5 rounded-xl bg-white hover:bg-emerald-100 border border-emerald-300 text-emerald-950 text-2xs font-bold cursor-pointer"
              >
                + تسجيل مراجعة 5 آيات
              </button>
            </div>

            {/* Plan Selector */}
            <div className="space-y-2">
              <div className="text-2xs font-bold text-stone-500">اختر الخطة المناسبة ليومك:</div>
              {MEMORIZATION_PLAN_TEMPLATES.map((plan) => {
                const selected = plan.id === commitment.activePlanId;
                return (
                  <button
                    key={plan.id}
                    onClick={() => handleSelectPlan(plan.id)}
                    className={`w-full text-right p-3 rounded-2xl border transition-all cursor-pointer ${
                      selected
                        ? 'bg-emerald-950 text-white border-emerald-900 shadow-xs'
                        : 'bg-stone-50 hover:bg-stone-100 text-stone-800 border-stone-200'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs font-bold">
                      <span>{plan.titleArabic}</span>
                      <span className={`inline-flex items-center gap-1 text-2xs ${selected ? 'text-emerald-300' : 'text-stone-500'}`}>
                        <Clock className="w-3 h-3" />
                        {plan.dailyMinutes} د
                      </span>
                    </div>
                    <p className={`text-2xs mt-0.5 ${selected ? 'text-stone-300' : 'text-stone-500'}`}>
                      {plan.newAyahsPerDay} جديد &bull; {plan.reviewAyahsPerDay} مراجعة يومياً
                    </p>
                  </button>
                );
              })}
            </div>

            <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 text-2xs text-stone-600 flex items-start gap-2">
              <BookOpen className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <span>{activePlan.estimatedCompletionNote}</span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};

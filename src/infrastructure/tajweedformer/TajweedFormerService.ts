/**
 * @file TajweedFormerService.ts
 * @module infrastructure/tajweedformer
 * @description Clean wrapper around the official @quran-lab/tajweedformer v4.1.2 SDK.
 *
 * - Runs completely on-device inside Quran Lab's protected WebAssembly SIMD128 Worker frame.
 * - First visit downloads & verifies the encrypted 55.5 MB model; subsequent visits run offline.
 * - Reads developer key from VITE_QURANLAB_APP_KEY env var or local browser storage (never hardcoded).
 */

import {
  TajweedClient,
  type TajweedChunk,
  type TajweedClip,
  type TajweedDiagnosis,
  type TajweedEvent,
  type TajweedModel,
  type TajweedReferenceWord,
  type TajweedSession,
} from '@quran-lab/tajweedformer';

const LOCAL_KEY_STORAGE = 'quran_teacher_quranlab_key';

export type TajweedEngineStatus =
  | 'UNCONFIGURED'
  | 'INITIALIZING'
  | 'DOWNLOADING_MODEL'
  | 'READY'
  | 'LISTENING'
  | 'ERROR';

export interface TajweedReferenceBundle {
  source: 'words' | 'units' | 'none';
  words: TajweedReferenceWord[];
  unitLists: number[][];
  legalFormLists: number[][][];
  error: string | null;
}

export interface TajweedServiceDiagnostics {
  modelReady: boolean;
  modelVersion: string | null;
  modelBuild: string | null;
  contexts: readonly string[];
  defaultContext: string | null;
  tokenCount: number;
  wordBarId: number | null;
  hasReference: boolean;
  refDownloaded: boolean;
  refError: string | null;
  sampleClipsCount: number;
  sampleClipNames: string[];
}

export function resolveQuranLabKey(): string {
  const envKey = (import.meta.env?.VITE_QURANLAB_APP_KEY || '').trim();
  if (envKey) return envKey;
  if (typeof localStorage !== 'undefined') {
    return (localStorage.getItem(LOCAL_KEY_STORAGE) || '').trim();
  }
  return '';
}

export function saveLocalQuranLabKey(key: string): void {
  if (typeof localStorage === 'undefined') return;
  const trimmed = key.trim();
  if (trimmed) {
    localStorage.setItem(LOCAL_KEY_STORAGE, trimmed);
  } else {
    localStorage.removeItem(LOCAL_KEY_STORAGE);
  }
}

export class TajweedFormerService {
  private static instance: TajweedFormerService | null = null;
  private client: TajweedClient | null = null;
  private model: TajweedModel | null = null;
  private activeSession: TajweedSession | null = null;
  private initializedKey: string | null = null;
  private lastRefError: string | null = null;

  public static getInstance(): TajweedFormerService {
    if (!TajweedFormerService.instance) {
      TajweedFormerService.instance = new TajweedFormerService();
    }
    return TajweedFormerService.instance;
  }

  public isReady(): boolean {
    return this.model !== null;
  }

  public getModelInfo(): { version: string; contexts: readonly string[]; defaultContext: string } | null {
    if (!this.model) return null;
    return {
      version: this.model.version,
      contexts: this.model.contexts,
      defaultContext: this.model.defaultContext,
    };
  }

  public getDiagnostics(): TajweedServiceDiagnostics {
    const m = this.model;
    return {
      modelReady: Boolean(m),
      modelVersion: m?.version ?? null,
      modelBuild: m?.build ?? null,
      contexts: m?.contexts ?? [],
      defaultContext: m?.defaultContext ?? null,
      tokenCount: m?.tokens.count ?? 0,
      wordBarId: m?.tokens.wordBar ?? null,
      hasReference: Boolean(m?.reference),
      refDownloaded: Boolean(m?.reference?.isDownloaded),
      refError: this.lastRefError,
      sampleClipsCount: m?.sampleClips.length ?? 0,
      sampleClipNames: m ? m.sampleClips.map((c) => c.name) : [],
    };
  }

  public async getClientDiagnose(): Promise<TajweedDiagnosis | null> {
    if (!this.client) return null;
    try {
      return await this.client.diagnose();
    } catch {
      return null;
    }
  }

  public getSampleClips(): readonly TajweedClip[] {
    return this.model?.sampleClips ?? [];
  }

  public async initialize(
    explicitKey?: string,
    onStatus?: (status: TajweedEngineStatus, detail?: string) => void
  ): Promise<TajweedModel> {
    const key = (explicitKey ?? resolveQuranLabKey()).trim();
    if (!key) {
      onStatus?.('UNCONFIGURED', 'أدخل مفتاح مطور Quran Lab (qlk_v1_...) من sdk.quranlab.ai لتشغيل المحرك اللايف.');
      throw new Error('QURANLAB_KEY_MISSING');
    }

    if (this.model && this.initializedKey === key) {
      onStatus?.('READY', `محرك TajweedFormer v${this.model.version} جاهز للعمل على جهازك.`);
      return this.model;
    }

    if (this.client && this.initializedKey !== key) {
      await this.dispose();
    }

    this.lastRefError = null;
    onStatus?.('INITIALIZING', 'جاري تهيئة محرك TajweedFormer V4...');
    this.client = await TajweedClient.create({
      key,
      appVersion: '4.2.0',
      storage: 'quran-teacher-ai',
      threads: 'auto',
    });

    onStatus?.('DOWNLOADING_MODEL', 'جاري تحميل والتحقق من النموذج الصوتي (يُحفظ أوفلاين بعد أول مرة)...');
    this.model = await this.client.model();
    this.initializedKey = key;

    // Fetch full 6,236-ayah reference table once so phonetic checks work offline
    if (this.model.reference && !this.model.reference.isDownloaded) {
      await this.model.reference.fetch().catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.lastRefError = `ref.fetch: ${msg}`;
        console.warn('[TajweedFormerService] Reference pack fetch notice:', err);
      });
    }

    onStatus?.('READY', `محرك TajweedFormer v${this.model.version} جاهز للعمل على جهازك.`);
    return this.model;
  }

  /**
   * Loads expected phonetic units per word for an ayah.
   * Primary source: `model.reference.words()` (includes legal waqf/wasl forms).
   * Fallback source: `model.reference.units()` (bundled with the model, works even if pack download failed).
   */
  public async getReferenceData(surah: number, ayah: number): Promise<TajweedReferenceBundle> {
    if (!this.model?.reference) {
      return { source: 'none', words: [], unitLists: [], legalFormLists: [], error: 'model.reference is null' };
    }

    const errors: string[] = [];
    const wordBar = this.model.tokens.wordBar;
    const blank = this.model.tokens.blank;

    try {
      if (!this.model.reference.isDownloaded) {
        await this.model.reference.fetch();
      }
      const words = await this.model.reference.words(surah, ayah);
      if (words.length > 0) {
        this.lastRefError = null;
        return {
          source: 'words',
          words,
          unitLists: words.map((w) => w.units),
          legalFormLists: words.map((w) => (w.forms || []).map((f) => f.units)),
          error: null,
        };
      }
      errors.push('words() returned 0 items');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`words(): ${msg}`);
      console.warn('[TajweedFormerService] reference.words unavailable, trying units():', err);
    }

    // Fallback to model.reference.units() (shipped inside the model build)
    try {
      const res = await this.model.reference.units(surah, ayah);
      const count = res.wordCount || 0;
      if (res.units.length > 0 && count > 0) {
        const grouped: number[][] = Array.from({ length: count }, () => []);
        for (let i = 0; i < res.units.length; i++) {
          const uid = res.units[i];
          const wIdx = res.words[i];
          if (uid === blank || uid === wordBar) continue;
          if (typeof wIdx === 'number' && wIdx >= 0 && wIdx < count) {
            grouped[wIdx].push(uid);
          }
        }
        const nonEmpty = grouped.filter((g) => g.length > 0);
        if (nonEmpty.length > 0) {
          this.lastRefError = errors.length ? errors.join(' | ') : null;
          return {
            source: 'units',
            words: [],
            unitLists: nonEmpty,
            legalFormLists: nonEmpty.map(() => []),
            error: this.lastRefError,
          };
        }
      }
      errors.push(`units() returned ${res.units.length} units / ${count} words`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`units(): ${msg}`);
      console.warn('[TajweedFormerService] reference.units unavailable:', err);
    }

    const joined = errors.join(' | ') || 'reference empty';
    this.lastRefError = joined;
    return { source: 'none', words: [], unitLists: [], legalFormLists: [], error: joined };
  }

  public async getReferenceWords(surah: number, ayah: number): Promise<TajweedReferenceWord[]> {
    const bundle = await this.getReferenceData(surah, ayah);
    return bundle.words;
  }

  public getTokenName(id: number): string | null {
    return this.model?.tokens.name(id) ?? null;
  }

  public async startMicrophoneSession(options: {
    endOnSilenceMs?: number;
    context?: string;
    onChunk: (chunk: TajweedChunk) => void;
    onEvent?: (event: TajweedEvent) => void;
  }): Promise<TajweedSession> {
    if (!this.model) {
      throw new Error('MODEL_NOT_INITIALIZED');
    }
    await this.stopSession();

    const safeContext =
      options.context && this.model.contexts.includes(options.context)
        ? options.context
        : undefined;

    const session = await this.model.listen({
      endOnSilenceMs: options.endOnSilenceMs ?? 0,
      context: safeContext,
      heads: [
        'log_probs',
        'inter1_log_probs',
        'timing_log_probs',
        'conf',
      ],
      onChunk: options.onChunk,
      onEvent: options.onEvent,
    });
    this.activeSession = session;
    return session;
  }

  /**
   * Runs one of the model's built-in self-test sample clips through the EXACT same
   * listen/decode pipeline — zero microphone required!
   */
  public async startClipSession(
    clip: TajweedClip,
    options: {
      context?: string;
      pace?: 'realTime' | 'fast';
      onChunk: (chunk: TajweedChunk) => void;
      onEvent?: (event: TajweedEvent) => void;
    }
  ): Promise<TajweedSession> {
    if (!this.model) {
      throw new Error('MODEL_NOT_INITIALIZED');
    }
    await this.stopSession();

    const safeContext =
      options.context && this.model.contexts.includes(options.context)
        ? options.context
        : undefined;

    const session = await this.model.listen({
      from: clip,
      pace: options.pace ?? 'fast',
      context: safeContext,
      heads: [
        'log_probs',
        'inter1_log_probs',
        'timing_log_probs',
        'conf',
      ],
      onChunk: options.onChunk,
      onEvent: options.onEvent,
    });
    this.activeSession = session;
    return session;
  }

  public async stopSession(): Promise<void> {
    if (!this.activeSession) return;
    const s = this.activeSession;
    this.activeSession = null;
    await s.cancel().catch(() => {});
  }

  public async dispose(): Promise<void> {
    await this.stopSession();
    if (this.model) {
      await this.model.close().catch(() => {});
      this.model = null;
    }
    if (this.client) {
      await this.client.close().catch(() => {});
      this.client = null;
    }
    this.initializedKey = null;
    this.lastRefError = null;
  }
}

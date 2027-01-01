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
      onStatus?.('READY');
      return this.model;
    }

    if (this.client && this.initializedKey !== key) {
      await this.dispose();
    }

    onStatus?.('INITIALIZING', 'جاري تهيئة محرك TajweedFormer V4...');
    this.client = await TajweedClient.create({
      key,
      appVersion: '4.0.0',
      storage: 'quran-teacher-ai',
      threads: 'auto',
    });

    onStatus?.('DOWNLOADING_MODEL', 'جاري تحميل والتحقق من النموذج الصوتي (يُحفظ أوفلاين بعد أول مرة)...');
    this.model = await this.client.model();
    this.initializedKey = key;

    // Fetch full 6,236-ayah reference table once so phonetic checks work offline
    if (this.model.reference && !this.model.reference.isDownloaded) {
      await this.model.reference.fetch().catch((err) => {
        console.warn('[TajweedFormerService] Reference pack fetch notice:', err);
      });
    }

    onStatus?.('READY', `محرك TajweedFormer v${this.model.version} جاهز للعمل على جهازك.`);
    return this.model;
  }

  public async getReferenceWords(surah: number, ayah: number): Promise<TajweedReferenceWord[]> {
    if (!this.model?.reference) return [];
    try {
      if (!this.model.reference.isDownloaded) {
        await this.model.reference.fetch();
      }
      return await this.model.reference.words(surah, ayah);
    } catch (err) {
      console.warn('[TajweedFormerService] Reference words unavailable:', err);
      return [];
    }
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

    const session = await this.model.listen({
      endOnSilenceMs: options.endOnSilenceMs ?? 3000,
      context: options.context,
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
  }
}

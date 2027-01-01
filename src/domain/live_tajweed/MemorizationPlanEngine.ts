/**
 * @file MemorizationPlanEngine.ts
 * @module domain/live_tajweed
 * @description Personalized daily Quran memorization & commitment plans tailored to each learner's schedule.
 */

export type PlanTrackId = 'busy_10m' | 'balanced_25m' | 'intensive_45m' | 'hafiz_review';

export interface MemorizationPlanTemplate {
  id: PlanTrackId;
  titleArabic: string;
  subtitleArabic: string;
  dailyMinutes: number;
  newAyahsPerDay: number;
  reviewAyahsPerDay: number;
  recommendedDaysPerWeek: number;
  estimatedCompletionNote: string;
}

export interface LearnerCommitmentState {
  activePlanId: PlanTrackId;
  preferredTimeSlot: string;
  streakDays: number;
  totalCompletedDays: number;
  completedAyahsToday: number;
  reviewedAyahsToday: number;
  lastActiveDateIso: string | null;
}

export const MEMORIZATION_PLAN_TEMPLATES: readonly MemorizationPlanTemplate[] = [
  {
    id: 'busy_10m',
    titleArabic: 'الخطة المرنة (للمشغولين)',
    subtitleArabic: 'ثبات يومي هادئ بدون انقطاع',
    dailyMinutes: 10,
    newAyahsPerDay: 3,
    reviewAyahsPerDay: 7,
    recommendedDaysPerWeek: 6,
    estimatedCompletionNote: 'مثالية للموظفين والطلبة — ختم جزء عم خلال ~6 أشهر مع تثبيت متين.',
  },
  {
    id: 'balanced_25m',
    titleArabic: 'الخطة المتوازنة (الموصى بها)',
    subtitleArabic: 'توازن عملي بين الحفظ الجديد والمراجعة المتباعدة',
    dailyMinutes: 25,
    newAyahsPerDay: 7,
    reviewAyahsPerDay: 20,
    recommendedDaysPerWeek: 6,
    estimatedCompletionNote: 'نصف صفحة يومياً تقريباً — مناسب لحفظ مستقر وطويل الأمد.',
  },
  {
    id: 'intensive_45m',
    titleArabic: 'خطة الإتقان المكثفة',
    subtitleArabic: 'التزام عالٍ مع تكرار وتسميع غيبي صارم',
    dailyMinutes: 45,
    newAyahsPerDay: 15,
    reviewAyahsPerDay: 40,
    recommendedDaysPerWeek: 6,
    estimatedCompletionNote: 'صفحة كاملة يومياً مع تعاهد مستمر للقديم والجديد.',
  },
  {
    id: 'hafiz_review',
    titleArabic: 'خطة تعاهد الحافظ',
    subtitleArabic: 'مخصصة لتثبيت المحفوظ ومنع التفلّت',
    dailyMinutes: 30,
    newAyahsPerDay: 0,
    reviewAyahsPerDay: 60,
    recommendedDaysPerWeek: 7,
    estimatedCompletionNote: 'مراجعة دورية متواصلة بنظام التكرار المتباعد.',
  },
];

const STORAGE_KEY = 'quran_teacher_commitment_plan_v1';

export function getPlanById(id: PlanTrackId): MemorizationPlanTemplate {
  return MEMORIZATION_PLAN_TEMPLATES.find((p) => p.id === id) || MEMORIZATION_PLAN_TEMPLATES[1];
}

export function createDefaultCommitmentState(): LearnerCommitmentState {
  return {
    activePlanId: 'balanced_25m',
    preferredTimeSlot: 'بعد صلاة الفجر',
    streakDays: 0,
    totalCompletedDays: 0,
    completedAyahsToday: 0,
    reviewedAyahsToday: 0,
    lastActiveDateIso: null,
  };
}

export function loadCommitmentState(): LearnerCommitmentState {
  if (typeof localStorage === 'undefined') return createDefaultCommitmentState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultCommitmentState();
    const parsed = JSON.parse(raw) as Partial<LearnerCommitmentState>;
    const base = createDefaultCommitmentState();
    const todayIso = new Date().toISOString().slice(0, 10);
    const sameDay = parsed.lastActiveDateIso === todayIso;
    return {
      ...base,
      ...parsed,
      activePlanId: getPlanById(parsed.activePlanId || base.activePlanId).id,
      completedAyahsToday: sameDay ? Number(parsed.completedAyahsToday || 0) : 0,
      reviewedAyahsToday: sameDay ? Number(parsed.reviewedAyahsToday || 0) : 0,
    };
  } catch {
    return createDefaultCommitmentState();
  }
}

export function saveCommitmentState(state: LearnerCommitmentState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export function recordDailyPractice(
  current: LearnerCommitmentState,
  newAyahs: number,
  reviewedAyahs: number,
  todayIso: string = new Date().toISOString().slice(0, 10)
): LearnerCommitmentState {
  const plan = getPlanById(current.activePlanId);
  const completedAyahsToday =
    (current.lastActiveDateIso === todayIso ? current.completedAyahsToday : 0) + Math.max(0, newAyahs);
  const reviewedAyahsToday =
    (current.lastActiveDateIso === todayIso ? current.reviewedAyahsToday : 0) + Math.max(0, reviewedAyahs);

  const alreadyCountedToday = current.lastActiveDateIso === todayIso && isDailyTargetMet(current, plan);
  const updated: LearnerCommitmentState = {
    ...current,
    completedAyahsToday,
    reviewedAyahsToday,
    lastActiveDateIso: todayIso,
  };

  if (!alreadyCountedToday && isDailyTargetMet(updated, plan)) {
    const yesterdayIso = new Date(new Date(todayIso).getTime() - 86400000).toISOString().slice(0, 10);
    const continuesStreak = current.lastActiveDateIso === yesterdayIso;
    updated.streakDays = continuesStreak ? current.streakDays + 1 : 1;
    updated.totalCompletedDays = current.totalCompletedDays + 1;
  }

  saveCommitmentState(updated);
  return updated;
}

export function isDailyTargetMet(
  state: LearnerCommitmentState,
  plan: MemorizationPlanTemplate = getPlanById(state.activePlanId)
): boolean {
  const newOk = state.completedAyahsToday >= plan.newAyahsPerDay;
  const revOk = state.reviewedAyahsToday >= plan.reviewAyahsPerDay;
  return newOk && revOk;
}

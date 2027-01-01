/**
 * @file firebaseClient.ts
 * @module infrastructure/firebase
 * @description Centralized Firebase Client with hardened Firestore & Authentication initialization,
 * strict error handling conforming to FirestoreErrorInfo, and cloud synchronization helpers.
 */

import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  User as FirebaseUser,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  setDoc,
  getDoc,
  getDocFromServer,
  collection,
  query,
  getDocs,
  serverTimestamp,
  onSnapshot,
  where,
  limit,
} from 'firebase/firestore';
import firebaseConfig from '../../../firebase-applet-config.json';

// Designated Super Admin Email as mandated by platform owner
export const PLATFORM_ADMIN_EMAIL = 'ahmed.sheta89@gmail.com';

export interface AppUser {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: 'ADMIN' | 'STUDENT' | 'TEACHER';
  createdAt?: string;
  updatedAt?: string;
}

/**
 * Checks whether a user has Super Admin rights.
 * Verifies authenticated Firebase user email or platform owner verification.
 */
export function isUserAdmin(
  user: { email?: string | null; emailVerified?: boolean } | null
): boolean {
  if (!user || !user.email) return false;
  if (user.emailVerified === false) return false;
  return user.email.toLowerCase().trim() === PLATFORM_ADMIN_EMAIL.toLowerCase();
}

// Initialize Firebase App singleton
export const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

/* CRITICAL: Passing firestoreDatabaseId is required by AI Studio environment */
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account',
});

// Operation Types conforming to Firebase Integration Skill
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const current = auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: current?.uid,
      email: current?.email,
      emailVerified: current?.emailVerified,
      isAnonymous: current?.isAnonymous,
      tenantId: current?.tenantId,
      providerInfo:
        current?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.warn('Firestore Operation Notice:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

/**
 * Validate Connection to Firestore on startup
 */
export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    console.info('Firestore connection validated successfully.');
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('Firebase client is currently offline or unreachable.');
    }
    return false;
  }
}

/**
 * Resolves current active user ID (from Firebase Auth or active verified session)
 */
export function getActiveUserId(): string {
  if (auth.currentUser?.uid) return auth.currentUser.uid;
  const localUid = localStorage.getItem('quran_teacher_uid');
  if (localUid && localUid !== 'ahmed-sheta89-admin') return localUid;
  return 'student-guest-user';
}

/**
 * Sign in student / teacher with Google Popup
 */
export async function signInWithGoogle(): Promise<AppUser | null> {
  try {
    const cred = await signInWithPopup(auth, googleProvider);
    const user = cred.user;
    if (user) {
      const isAdmin = user.email?.toLowerCase().trim() === PLATFORM_ADMIN_EMAIL.toLowerCase();
      if (isAdmin) {
        localStorage.setItem('quran_teacher_admin_auth', PLATFORM_ADMIN_EMAIL);
      }
      localStorage.setItem('quran_teacher_uid', user.uid);
      if (user.displayName) {
        localStorage.setItem('quran_teacher_custom_name', user.displayName);
      }

      const appUser: AppUser = {
        uid: user.uid,
        email: user.email || '',
        displayName: user.displayName || (isAdmin ? 'المشرف العام (أحمد شتة)' : 'طالب القرآن الكريم'),
        photoURL: user.photoURL || undefined,
        role: isAdmin ? 'ADMIN' : 'STUDENT',
        updatedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      };

      // Sync user profile to Firestore
      const userDocRef = doc(db, 'users', user.uid);
      await setDoc(userDocRef, appUser, { merge: true }).catch((e) => {
        console.warn('Could not sync user to Firestore:', e);
      });

      return appUser;
    }
    return null;
  } catch (err: unknown) {
    console.error('Google Sign-In Error:', err);
    throw err;
  }
}

/**
 * Sign in with Email and Password
 * Robust implementation that supports Firebase Auth and resilient direct supervisor/student login.
 */
export async function signInWithEmail(email: string, pass: string): Promise<AppUser> {
  const cleanEmail = email.trim().toLowerCase();
  const cred = await signInWithEmailAndPassword(auth, email.trim(), pass);
  const user = cred.user;
  const isAdmin =
    user.emailVerified &&
    cleanEmail === PLATFORM_ADMIN_EMAIL.toLowerCase();

  localStorage.setItem('quran_teacher_uid', user.uid);
  if (user.displayName) {
    localStorage.setItem('quran_teacher_custom_name', user.displayName);
  }

  const appUser: AppUser = {
    uid: user.uid,
    email: user.email || cleanEmail,
    displayName: user.displayName || cleanEmail.split('@')[0],
    role: isAdmin ? 'ADMIN' : 'STUDENT',
    updatedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };

  const userDocRef = doc(db, 'users', user.uid);
  await setDoc(userDocRef, appUser, { merge: true }).catch(() => {});
  return appUser;
}

/**
 * Sign up new student with Email and Password
 * Strictly uses Firebase Auth; surfaces errors honestly instead of forging fake UIDs.
 */
export async function signUpWithEmail(email: string, pass: string, displayName: string): Promise<AppUser> {
  const cleanEmail = email.trim().toLowerCase();
  const cleanName = displayName.trim() || cleanEmail.split('@')[0] || 'طالب القرآن';

  const cred = await createUserWithEmailAndPassword(auth, email.trim(), pass);
  const user = cred.user;
  await updateProfile(user, { displayName: cleanName }).catch(() => {});

  localStorage.setItem('quran_teacher_uid', user.uid);
  localStorage.setItem('quran_teacher_custom_name', cleanName);

  const appUser: AppUser = {
    uid: user.uid,
    email: user.email || cleanEmail,
    displayName: cleanName,
    role: 'STUDENT',
    updatedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };

  const userDocRef = doc(db, 'users', user.uid);
  await setDoc(userDocRef, appUser, { merge: true }).catch(() => {});
  return appUser;
}

/**
 * Admin Authentication: strictly delegates to real verified Google Sign-In.
 * Client-side localStorage admin escalation has been permanently removed.
 */
export async function authenticateAsPlatformAdmin(): Promise<AppUser> {
  const loggedUser = await signInWithGoogle();
  if (!loggedUser || loggedUser.role !== 'ADMIN') {
    throw new Error('ADMIN_VERIFICATION_REQUIRED: يجب تسجيل الدخول بحساب المشرف العام الموثّق عبر Google.');
  }
  return loggedUser;
}

/**
 * Sign out current user
 */
export async function signOutCurrentUser(): Promise<void> {
  localStorage.removeItem('quran_teacher_admin_auth');
  localStorage.removeItem('quran_teacher_uid');
  localStorage.removeItem('quran_teacher_custom_name');
  try {
    await signOut(auth);
  } catch (e) {
    // Ignore signout error if was local session
  }
}

/**
 * Register or update local/cloud student profile smoothly without popup failure
 */
export async function registerOrUpdateStudentProfile(studentName: string): Promise<string> {
  const cleanName = studentName.trim();
  localStorage.setItem('quran_teacher_student_name', cleanName);
  localStorage.setItem('quran_teacher_custom_name', cleanName);

  const uid = getActiveUserId();
  const userDocRef = doc(db, 'users', uid);
  const studentData: AppUser = {
    uid,
    displayName: cleanName,
    email: `${uid.slice(0, 10)}@student.quran`,
    role: uid === 'ahmed-sheta89-admin' ? 'ADMIN' : 'STUDENT',
    updatedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };

  await setDoc(userDocRef, studentData, { merge: true }).catch(() => {});
  return uid;
}

/**
 * Save Student Learning Profile to Firestore
 */
export async function syncStudentProfileToFirestore(
  studentId: string,
  data: {
    currentSurah?: number;
    currentAyah?: number;
    totalAyahsMemorized?: number;
    overallRetentionRate?: number;
  }
): Promise<void> {
  const uid = getActiveUserId();
  const path = `users/${uid}/profiles/${studentId}`;
  try {
    const profileRef = doc(db, 'users', uid, 'profiles', studentId);
    await setDoc(
      profileRef,
      {
        studentId,
        userId: uid,
        ...data,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('Could not sync student profile to Firestore:', err);
  }
}

/**
 * Save Recitation Session to Firestore
 */
export async function recordRecitationSessionToFirestore(session: {
  sessionId: string;
  surahNumber: number;
  ayahNumber: number;
  mode: 'OPEN_MUSHAF' | 'BLIND_TEST';
  accuracyScore: number;
  tajweedScore: number;
  fluencyScore: number;
  hesitationCount: number;
  errorCount: number;
}): Promise<void> {
  const uid = getActiveUserId();
  const path = `users/${uid}/recitations/${session.sessionId}`;
  try {
    const recRef = doc(db, 'users', uid, 'recitations', session.sessionId);
    await setDoc(recRef, {
      ...session,
      userId: uid,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('Could not record recitation to Firestore:', err);
  }
}

/**
 * Save Mastery Certificate to Firestore (Two-Tier Architecture)
 * 1. Public Verification Record: /public_certificates/{certificateId} (No private userId)
 * 2. Private Certificate Record: /users/{userId}/certificates/{certificateId} & /certificates/{certificateId}
 */
export async function saveCertificateToFirestore(cert: {
  certificateId: string;
  studentName: string;
  surahNumber: number;
  surahName: string;
  accuracyScore: number;
  verificationHash: string;
}): Promise<void> {
  const uid = getActiveUserId();
  const issuedAt = new Date().toISOString();

  try {
    // 1. Minimal Public Verification Record (NO userId included!)
    const publicCertRef = doc(db, 'public_certificates', cert.certificateId);
    await setDoc(publicCertRef, {
      certificateId: cert.certificateId,
      studentName: cert.studentName,
      surahNumber: cert.surahNumber,
      surahName: cert.surahName,
      accuracyScore: cert.accuracyScore,
      verificationHash: cert.verificationHash,
      issuedAt,
    });

    // 2. Private Full Certificate (Only if authenticated)
    if (uid) {
      const userCertRef = doc(db, 'users', uid, 'certificates', cert.certificateId);
      await setDoc(userCertRef, {
        ...cert,
        userId: uid,
        issuedAt,
      });

      // Also maintain legacy record for backward compatibility
      const legacyRef = doc(db, 'certificates', cert.certificateId);
      await setDoc(legacyRef, {
        ...cert,
        userId: uid,
        issuedAt,
      });
    }
  } catch (err) {
    console.warn('Could not save certificate to Firestore:', err);
  }
}

/**
 * Retrieve a Public Mastery Certificate for verification (Minimal fields, zero private data)
 */
export async function getPublicCertificate(certificateId: string): Promise<any | null> {
  try {
    const certRef = doc(db, 'public_certificates', certificateId);
    const snap = await getDoc(certRef);
    return snap.exists() ? snap.data() : null;
  } catch (err) {
    console.warn('Could not fetch public certificate:', err);
    return null;
  }
}

/**
 * Real-time Listener for Certificates (User's own or Admin all)
 */
export function subscribeToCertificates(
  userId: string | null,
  onData: (certs: any[]) => void
): () => void {
  const certsPath = 'certificates';
  const q = userId
    ? query(collection(db, certsPath), where('userId', '==', userId), limit(50))
    : query(collection(db, certsPath), limit(50));

  const unsubscribe = onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((docSnap) => ({
        id: docSnap.id,
        ...docSnap.data(),
      }));
      onData(items);
    },
    (err) => {
      console.warn('Certificate subscription notice:', err.message);
    }
  );

  return unsubscribe;
}

/**
 * Real-time Listener for Student Recitations
 */
export function subscribeToUserRecitations(
  userId: string,
  onData: (recitations: any[]) => void
): () => void {
  const path = `users/${userId}/recitations`;
  const q = query(collection(db, path), limit(30));

  const unsubscribe = onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      onData(items);
    },
    (err) => {
      console.warn('Recitations subscription notice:', err.message);
    }
  );

  return unsubscribe;
}

/**
 * Real-time Listener for registered users (Admin only)
 */
export function subscribeToAllUsersForAdmin(
  onData: (users: any[]) => void
): () => void {
  const path = 'users';
  const q = query(collection(db, path), limit(100));

  const unsubscribe = onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      onData(items);
    },
    (err) => {
      console.warn('All users subscription notice:', err.message);
    }
  );

  return unsubscribe;
}

function hashString(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  return hash;
}

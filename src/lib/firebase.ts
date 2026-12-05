import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

// Exact shared Firebase configuration for Nox Studio Store & Nox Studio Control
export const firebaseConfig = {
  apiKey: 'AIzaSyDEo2IvaYGQuIu-Tg3HJNehUGc-TNQDn-A',
  authDomain: 'nox-2-a3244.firebaseapp.com',
  projectId: 'nox-2-a3244',
  storageBucket: 'nox-2-a3244.firebasestorage.app',
  messagingSenderId: '152724821396',
  appId: '1:152724821396:web:be66f6de6c407140166b81',
  measurementId: 'G-57PRCHZ0S6',
};

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export async function signInWithGoogle(): Promise<User> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    const message = (err as Error)?.message || '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('Google sign-in popup was closed before completing.');
    }
    if (code === 'auth/popup-blocked') {
      throw new Error('Popup was blocked by your browser. Allow popups for this site and try again.');
    }
    if (code === 'auth/unauthorized-domain' || message.includes('auth/unauthorized-domain')) {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      throw new Error(
        `Domain "${host}" is not authorized for Google Sign-In. Add "${host}" in Firebase Console > Authentication > Settings > Authorized domains, then try signing in again.`
      );
    }
    throw new Error(message || 'Google sign-in failed.');
  }
}

export const ADMIN_EMAIL = 'sortspagla@gmail.com';

export function isAuthorizedAdminEmail(email: string | null | undefined): boolean {
  return Boolean(email && email.trim().toLowerCase() === ADMIN_EMAIL);
}

export function isAuthorizedAdminUser(user: User | null | undefined): boolean {
  return Boolean(user && user.emailVerified && isAuthorizedAdminEmail(user.email));
}

export async function logoutGoogle(): Promise<void> {
  await signOut(auth);
}

export default app;

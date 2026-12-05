import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';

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
export default app;

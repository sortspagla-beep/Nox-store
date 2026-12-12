import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db, isAuthorizedAdminUser } from './firebase';
import { OperationType, handleFirestoreError } from './firestoreErrors';
import type { AppVersion, Category, StoreAd, StoreSettings, StudioApp } from '../types';

let currentCsrfToken: string | null = null;
let backendApiAvailable: boolean | null = null;

export interface SessionUser {
  uid: string;
  email: string;
  name: string;
  picture: string;
}

export function isApiBackendUnavailableError(err: unknown): boolean {
  const msg = (err as Error)?.message || '';
  return (
    msg.includes('API backend unavailable') ||
    msg.includes('API endpoint not found') ||
    msg.includes('API endpoint returned HTML') ||
    msg.includes('Invalid JSON response') ||
    msg.includes('Firestore Admin permission denied') ||
    msg.includes('Could not load the default credentials') ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('Failed to fetch') ||
    msg.includes('NetworkError') ||
    msg.includes('Load failed') ||
    /Request failed \((404|405|500|502|503|504)\)/.test(msg) ||
    /Session verification failed \((404|405|500|502|503|504)\)/.test(msg)
  );
}

export async function syncAuthSession(idToken: string): Promise<SessionUser | null> {
  let res: Response;
  try {
    res = await fetch('/api/admin/session', {
      method: 'POST',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ idToken }),
    });
  } catch {
    backendApiAvailable = false;
    throw new Error('API backend unavailable on this host.');
  }

  const contentType = res.headers.get('content-type') || '';
  if (
    res.status === 404 ||
    res.status === 405 ||
    res.status >= 500 ||
    contentType.includes('text/html')
  ) {
    backendApiAvailable = false;
    throw new Error(`API backend unavailable (${res.status}).`);
  }

  const data = (await res.json().catch(() => null)) as {
    error?: string;
    csrfToken?: string;
    user?: SessionUser;
  } | null;

  if (!data) {
    backendApiAvailable = false;
    throw new Error('API backend unavailable (invalid response).');
  }

  if (!res.ok) {
    throw new Error(data.error || `Session verification failed (${res.status})`);
  }
  backendApiAvailable = true;
  currentCsrfToken = data.csrfToken || null;
  return data.user || null;
}

export async function clearServerSession(): Promise<void> {
  try {
    if (backendApiAvailable === false) return;
    await fetch('/api/admin/logout', {
      method: 'POST',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(currentCsrfToken ? { 'X-CSRF-Token': currentCsrfToken } : {}),
      },
      body: JSON.stringify({}),
    });
  } finally {
    currentCsrfToken = null;
  }
}

async function ensureSession(): Promise<void> {
  if (backendApiAvailable === false) {
    throw new Error('API backend unavailable on this host.');
  }
  if (currentCsrfToken) return;

  if (auth.currentUser) {
    const idToken = await auth.currentUser.getIdToken();
    await syncAuthSession(idToken);
    return;
  }

  const res = await fetch('/api/admin/session', {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  const contentType = res.headers.get('content-type') || '';
  if (res.status === 404 || res.status === 405 || res.status >= 500 || contentType.includes('text/html')) {
    backendApiAvailable = false;
    throw new Error(`API backend unavailable (${res.status}).`);
  }
  if (res.ok) {
    const data = (await res.json().catch(() => ({}))) as { csrfToken?: string };
    backendApiAvailable = true;
    currentCsrfToken = data.csrfToken || null;
  }
}

async function apiFetch<T>(url: string, options: RequestInit = {}, isRetry = false): Promise<T> {
  if (backendApiAvailable === false) {
    throw new Error('API backend unavailable on this host.');
  }

  const method = (options.method || 'GET').toUpperCase();
  const isMutation = method !== 'GET' && method !== 'HEAD';

  if (isMutation) {
    await ensureSession();
  }

  const headers = new Headers(options.headers || {});
  headers.set('Accept', 'application/json');

  if (isMutation) {
    headers.set('Content-Type', 'application/json');
    headers.set('X-Requested-With', 'XMLHttpRequest');
    if (currentCsrfToken) {
      headers.set('X-CSRF-Token', currentCsrfToken);
    }
  }

  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      credentials: 'include',
      headers,
    });
  } catch {
    backendApiAvailable = false;
    throw new Error('API backend unavailable on this host.');
  }

  const contentType = res.headers.get('content-type') || '';
  if (res.status === 404 || res.status === 405 || contentType.includes('text/html')) {
    backendApiAvailable = false;
    throw new Error(
      contentType.includes('text/html')
        ? 'API endpoint returned HTML instead of JSON.'
        : 'API endpoint not found.'
    );
  }

  if ((res.status === 401 || res.status === 403) && !isRetry && (isMutation || auth.currentUser)) {
    currentCsrfToken = null;
    if (auth.currentUser) {
      const freshToken = await auth.currentUser.getIdToken(true);
      await syncAuthSession(freshToken);
    } else {
      await ensureSession();
    }
    return apiFetch<T>(url, options, true);
  }

  const rawText = await res.text().catch(() => '');
  let data: Record<string, unknown> = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      if (res.ok) {
        backendApiAvailable = false;
        throw new Error('Invalid JSON response received from server.');
      }
    }
  }

  if (!res.ok) {
    if (res.status >= 500) {
      backendApiAvailable = false;
    }
    throw new Error(
      (typeof data.error === 'string' && data.error) || `Request failed (${res.status})`
    );
  }
  backendApiAvailable = true;
  return data as T;
}

function toIsoDate(val: unknown): string {
  if (val && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

function slugifyClient(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function shouldFallbackToClientFirestore(err: unknown): boolean {
  if (!isAuthorizedAdminUser(auth.currentUser)) return false;
  return isApiBackendUnavailableError(err);
}

function mapAppSnapshotDoc(id: string, data: Record<string, unknown>): StudioApp {
  const rawVersions = Array.isArray(data.versions) ? data.versions : [];
  const versions: AppVersion[] = rawVersions
    .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === 'object'))
    .map((v) => ({
      id: String(v.id || ''),
      version: String(v.version || ''),
      externalUrl: String(v.externalUrl || ''),
      ...(typeof v.releaseNotes === 'string' && v.releaseNotes
        ? { releaseNotes: v.releaseNotes }
        : {}),
      releasedAt: toIsoDate(v.releasedAt),
    }))
    .filter((v) => v.version && v.externalUrl);

  return {
    id,
    name: String(data.name || ''),
    slug: String(data.slug || id),
    iconUrl: String(data.iconUrl || ''),
    shortDescription: String(data.shortDescription || ''),
    fullDescription: String(data.fullDescription || ''),
    category: String(data.category || ''),
    screenshots: Array.isArray(data.screenshots) ? data.screenshots.map(String) : [],
    externalUrl: String(data.externalUrl || ''),
    version: String(data.version || '1.0.0'),
    ...(typeof data.latestReleaseNotes === 'string' && data.latestReleaseNotes
      ? { latestReleaseNotes: data.latestReleaseNotes }
      : {}),
    versions,
    featured: Boolean(data.featured),
    status: data.status === 'published' ? 'published' : 'draft',
    createdAt: toIsoDate(data.createdAt),
    updatedAt: toIsoDate(data.updatedAt || data.createdAt),
  };
}

function mapCategorySnapshotDoc(id: string, data: Record<string, unknown>): Category {
  return {
    id,
    name: String(data.name || ''),
    slug: String(data.slug || id),
    description: String(data.description || ''),
    order: Number(data.order || 0),
    createdAt: toIsoDate(data.createdAt),
    updatedAt: toIsoDate(data.updatedAt || data.createdAt),
  };
}

export async function fetchApps(): Promise<StudioApp[]> {
  try {
    const res = await apiFetch<{ apps?: StudioApp[] }>('/api/admin/apps');
    return Array.isArray(res?.apps) ? res.apps : [];
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      const snap = await getDocs(collection(db, 'apps'));
      return snap.docs
        .map((d) => mapAppSnapshotDoc(d.id, d.data() || {}))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.LIST, 'apps');
    }
  }
}

export type AppPayload = Omit<StudioApp, 'id' | 'createdAt' | 'updatedAt'>;

function buildCleanAppFirestoreDoc(payload: AppPayload, slug: string) {
  const cleanNotes = (payload.latestReleaseNotes || '').trim();
  const cleanVersions = Array.isArray(payload.versions)
    ? payload.versions.map((v) => ({
        id: v.id || crypto.randomUUID(),
        version: v.version.trim(),
        externalUrl: v.externalUrl.trim(),
        ...(v.releaseNotes?.trim() ? { releaseNotes: v.releaseNotes.trim() } : {}),
        releasedAt: v.releasedAt || new Date().toISOString(),
      }))
    : [];

  return {
    name: payload.name.trim(),
    slug,
    iconUrl: payload.iconUrl.trim(),
    shortDescription: payload.shortDescription.trim(),
    fullDescription: payload.fullDescription.trim(),
    category: payload.category.trim(),
    screenshots: Array.isArray(payload.screenshots)
      ? payload.screenshots.map((s) => s.trim()).filter(Boolean)
      : [],
    externalUrl: payload.externalUrl.trim(),
    version: payload.version.trim(),
    ...(cleanNotes ? { latestReleaseNotes: cleanNotes } : {}),
    versions: cleanVersions,
    featured: Boolean(payload.featured),
    status: payload.status === 'published' ? 'published' : 'draft',
  };
}

export async function createApp(payload: AppPayload): Promise<StudioApp> {
  try {
    const res = await apiFetch<{ app: StudioApp }>('/api/admin/apps', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.app;
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    const slug = slugifyClient(payload.slug || payload.name);
    if (!slug) {
      throw new Error('A valid application slug is required.');
    }
    try {
      const dup = await getDocs(query(collection(db, 'apps'), where('slug', '==', slug), limit(1)));
      if (!dup.empty) {
        throw new Error(`An application with slug "${slug}" already exists.`);
      }
      const cleanDoc = buildCleanAppFirestoreDoc(payload, slug);
      const ref = await addDoc(collection(db, 'apps'), {
        ...cleanDoc,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      const saved = await getDoc(ref);
      return mapAppSnapshotDoc(ref.id, saved.data() || cleanDoc);
    } catch (fsErr) {
      if ((fsErr as Error)?.message?.includes('already exists')) throw fsErr;
      handleFirestoreError(fsErr, OperationType.CREATE, 'apps');
    }
  }
}

export async function updateApp(id: string, payload: AppPayload): Promise<StudioApp> {
  try {
    const res = await apiFetch<{ app: StudioApp }>(`/api/admin/apps/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return res.app;
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    const slug = slugifyClient(payload.slug || payload.name);
    if (!slug) {
      throw new Error('A valid application slug is required.');
    }
    try {
      const dup = await getDocs(query(collection(db, 'apps'), where('slug', '==', slug), limit(2)));
      if (dup.docs.some((d) => d.id !== id)) {
        throw new Error(`Another application already uses slug "${slug}".`);
      }
      const cleanDoc = buildCleanAppFirestoreDoc(payload, slug);
      const docRef = doc(db, 'apps', id);
      await updateDoc(docRef, {
        ...cleanDoc,
        updatedAt: serverTimestamp(),
      });
      const updated = await getDoc(docRef);
      return mapAppSnapshotDoc(id, updated.data() || cleanDoc);
    } catch (fsErr) {
      if ((fsErr as Error)?.message?.includes('already uses slug')) throw fsErr;
      handleFirestoreError(fsErr, OperationType.UPDATE, `apps/${id}`);
    }
  }
}

export async function setAppStatus(id: string, status: 'draft' | 'published'): Promise<void> {
  try {
    await apiFetch(`/api/admin/apps/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      await updateDoc(doc(db, 'apps', id), {
        status,
        updatedAt: serverTimestamp(),
      });
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.UPDATE, `apps/${id}`);
    }
  }
}

export async function setAppFeatured(id: string, featured: boolean): Promise<void> {
  try {
    await apiFetch(`/api/admin/apps/${encodeURIComponent(id)}/featured`, {
      method: 'PATCH',
      body: JSON.stringify({ featured }),
    });
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      await updateDoc(doc(db, 'apps', id), {
        featured: Boolean(featured),
        updatedAt: serverTimestamp(),
      });
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.UPDATE, `apps/${id}`);
    }
  }
}

export async function deleteApp(id: string): Promise<void> {
  try {
    await apiFetch(`/api/admin/apps/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: JSON.stringify({}),
    });
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      await deleteDoc(doc(db, 'apps', id));
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.DELETE, `apps/${id}`);
    }
  }
}

export async function addAppVersion(
  id: string,
  payload: { version: string; externalUrl: string; releaseNotes?: string }
): Promise<StudioApp> {
  try {
    const res = await apiFetch<{ app: StudioApp }>(
      `/api/admin/apps/${encodeURIComponent(id)}/versions`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return res.app;
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    const nextVersion = payload.version.trim();
    const nextUrl = payload.externalUrl.trim();
    const nextNotes = (payload.releaseNotes || '').trim();
    try {
      const docRef = doc(db, 'apps', id);
      const snap = await getDoc(docRef);
      if (!snap.exists()) {
        throw new Error('Application not found.');
      }
      const currentApp = mapAppSnapshotDoc(id, snap.data() || {});
      const existingVersions = Array.isArray(currentApp.versions) ? currentApp.versions : [];
      if (
        currentApp.version.toLowerCase() === nextVersion.toLowerCase() ||
        existingVersions.some((v) => v.version.toLowerCase() === nextVersion.toLowerCase())
      ) {
        throw new Error(`Version v${nextVersion} already exists for "${currentApp.name}".`);
      }

      const archivedLatest: AppVersion = {
        id: crypto.randomUUID(),
        version: currentApp.version,
        externalUrl: currentApp.externalUrl,
        ...(currentApp.latestReleaseNotes ? { releaseNotes: currentApp.latestReleaseNotes } : {}),
        releasedAt: currentApp.updatedAt || currentApp.createdAt || new Date().toISOString(),
      };
      const nextVersions = [archivedLatest, ...existingVersions].slice(0, 50);

      await updateDoc(docRef, {
        version: nextVersion,
        externalUrl: nextUrl,
        latestReleaseNotes: nextNotes,
        versions: nextVersions,
        updatedAt: serverTimestamp(),
      });
      const updated = await getDoc(docRef);
      return mapAppSnapshotDoc(id, updated.data() || {});
    } catch (fsErr) {
      const msg = (fsErr as Error)?.message || '';
      if (msg.includes('already exists') || msg.includes('not found')) throw fsErr;
      handleFirestoreError(fsErr, OperationType.UPDATE, `apps/${id}`);
    }
  }
}

export async function fetchCategories(): Promise<Category[]> {
  try {
    const res = await apiFetch<{ categories?: Category[] }>('/api/admin/categories');
    return Array.isArray(res?.categories) ? res.categories : [];
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      const snap = await getDocs(collection(db, 'categories'));
      return snap.docs
        .map((d) => mapCategorySnapshotDoc(d.id, d.data() || {}))
        .sort((a, b) => a.order - b.order);
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.LIST, 'categories');
    }
  }
}

export async function createCategory(payload: {
  name: string;
  slug?: string;
  description: string;
  order: number;
}): Promise<Category> {
  try {
    const res = await apiFetch<{ category: Category }>('/api/admin/categories', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.category;
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    const name = payload.name.trim();
    const slug = slugifyClient(payload.slug?.trim() || name);
    const description = payload.description.trim();
    const order = Number.isFinite(Number(payload.order)) ? Number(payload.order) : 0;
    try {
      const snap = await getDocs(collection(db, 'categories'));
      const existing = snap.docs.map((d) => mapCategorySnapshotDoc(d.id, d.data() || {}));
      if (existing.some((c) => c.slug === slug || c.name.toLowerCase() === name.toLowerCase())) {
        throw new Error('A category with that name or slug already exists.');
      }
      const ref = await addDoc(collection(db, 'categories'), {
        name,
        slug,
        description,
        order,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      const saved = await getDoc(ref);
      return mapCategorySnapshotDoc(ref.id, saved.data() || { name, slug, description, order });
    } catch (fsErr) {
      if ((fsErr as Error)?.message?.includes('already exists')) throw fsErr;
      handleFirestoreError(fsErr, OperationType.CREATE, 'categories');
    }
  }
}

export async function updateCategory(
  id: string,
  payload: { name: string; slug?: string; description: string; order: number }
): Promise<Category> {
  try {
    const res = await apiFetch<{ category: Category }>(
      `/api/admin/categories/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
    return res.category;
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    const name = payload.name.trim();
    const slug = slugifyClient(payload.slug?.trim() || name);
    const description = payload.description.trim();
    const order = Number.isFinite(Number(payload.order)) ? Number(payload.order) : 0;
    try {
      const snap = await getDocs(collection(db, 'categories'));
      const existing = snap.docs.map((d) => mapCategorySnapshotDoc(d.id, d.data() || {}));
      if (
        existing.some(
          (c) => c.id !== id && (c.slug === slug || c.name.toLowerCase() === name.toLowerCase())
        )
      ) {
        throw new Error('Another category already uses that name or slug.');
      }
      const docRef = doc(db, 'categories', id);
      await updateDoc(docRef, {
        name,
        slug,
        description,
        order,
        updatedAt: serverTimestamp(),
      });
      const updated = await getDoc(docRef);
      return mapCategorySnapshotDoc(id, updated.data() || { name, slug, description, order });
    } catch (fsErr) {
      if ((fsErr as Error)?.message?.includes('already uses')) throw fsErr;
      handleFirestoreError(fsErr, OperationType.UPDATE, `categories/${id}`);
    }
  }
}

export async function deleteCategory(id: string): Promise<void> {
  try {
    await apiFetch(`/api/admin/categories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: JSON.stringify({}),
    });
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      await deleteDoc(doc(db, 'categories', id));
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.DELETE, `categories/${id}`);
    }
  }
}

export async function fetchStoreSettings(): Promise<StoreSettings> {
  try {
    const res = await apiFetch<{ settings?: StoreSettings }>('/api/admin/settings');
    return {
      storeName: res?.settings?.storeName || 'Nox Studio Store',
      tagline: res?.settings?.tagline || '',
      announcementText: res?.settings?.announcementText || '',
      supportEmail: res?.settings?.supportEmail || '',
      primaryCtaLabel: res?.settings?.primaryCtaLabel || 'Download',
      maintenanceMode: Boolean(res?.settings?.maintenanceMode),
      featuredLimit: Number(res?.settings?.featuredLimit || 6),
      updatedAt: res?.settings?.updatedAt || new Date().toISOString(),
    };
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      const snap = await getDoc(doc(db, 'storeSettings', 'public'));
      const d = snap.exists() ? snap.data() || {} : {};
      return {
        storeName: String(d.storeName || 'Nox Studio Store'),
        tagline: String(d.tagline || ''),
        announcementText: String(d.announcementText || ''),
        supportEmail: String(d.supportEmail || ''),
        primaryCtaLabel: String(d.primaryCtaLabel || 'Download'),
        maintenanceMode: Boolean(d.maintenanceMode),
        featuredLimit: Number(d.featuredLimit || 6),
        updatedAt: toIsoDate(d.updatedAt),
      };
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.GET, 'storeSettings/public');
    }
  }
}

export async function saveStoreSettings(
  payload: Omit<StoreSettings, 'updatedAt'>
): Promise<StoreSettings> {
  try {
    const res = await apiFetch<{ settings: StoreSettings }>('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return res.settings;
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    const cleanSettings = {
      storeName: payload.storeName.trim(),
      tagline: payload.tagline.trim(),
      announcementText: payload.announcementText.trim(),
      supportEmail: payload.supportEmail.trim(),
      primaryCtaLabel: payload.primaryCtaLabel.trim() || 'Get App',
      maintenanceMode: Boolean(payload.maintenanceMode),
      featuredLimit: Math.min(24, Math.max(1, Math.round(Number(payload.featuredLimit) || 6))),
      updatedAt: serverTimestamp(),
    };
    try {
      const docRef = doc(db, 'storeSettings', 'public');
      await setDoc(docRef, cleanSettings, { merge: true });
      const saved = await getDoc(docRef);
      const d = saved.data() || {};
      return {
        storeName: String(d.storeName || cleanSettings.storeName),
        tagline: String(d.tagline || cleanSettings.tagline),
        announcementText: String(d.announcementText || cleanSettings.announcementText),
        supportEmail: String(d.supportEmail || cleanSettings.supportEmail),
        primaryCtaLabel: String(d.primaryCtaLabel || cleanSettings.primaryCtaLabel),
        maintenanceMode: Boolean(d.maintenanceMode),
        featuredLimit: Number(d.featuredLimit || cleanSettings.featuredLimit),
        updatedAt: toIsoDate(d.updatedAt),
      };
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.WRITE, 'storeSettings/public');
    }
  }
}

// Images up to 20 MB: Telegram's Bot API can serve files back (getFile)
// up to 20 MB, which is the end-to-end ceiling for /api/photo/<file_id>.
// Vercel request bodies cap at ~4.5 MB, so files over 3 MB are uploaded
// in 3 MB chunks that the server reassembles from Telegram storage.
export const MAX_IMAGE_UPLOAD_BYTES = 20 * 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 3 * 1024 * 1024;

interface UploadChunkRef {
  fileId: string;
  messageId: number | null;
}

function postUploadChunk(
  chunk: Blob,
  idToken: string,
  onBytesSent: (sent: number) => void
): Promise<UploadChunkRef> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/admin/upload-image');
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('Authorization', `Bearer ${idToken}`);
    xhr.setRequestHeader('X-Upload-Mode', 'chunk');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onBytesSent(event.loaded);
    };
    xhr.onload = () => {
      let data: { fileId?: string; messageId?: number | null; error?: string } | null = null;
      try {
        data = JSON.parse(xhr.responseText) as {
          fileId?: string;
          messageId?: number | null;
          error?: string;
        };
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.fileId) {
        resolve({ fileId: data.fileId, messageId: data.messageId ?? null });
      } else {
        reject(new Error(data?.error || `Image upload failed (${xhr.status}).`));
      }
    };
    xhr.onerror = () =>
      reject(new Error('Image upload server is unavailable. Please try again.'));
    xhr.send(chunk);
  });
}

async function uploadImageInChunks(
  file: File,
  getToken: () => Promise<string>,
  onProgress?: (percent: number) => void
): Promise<string> {
  const totalChunks = Math.ceil(file.size / UPLOAD_CHUNK_BYTES);
  const chunks: UploadChunkRef[] = [];
  let uploadedBytes = 0;

  for (let index = 0; index < totalChunks; index += 1) {
    const start = index * UPLOAD_CHUNK_BYTES;
    const chunk = file.slice(start, Math.min(start + UPLOAD_CHUNK_BYTES, file.size));
    let lastError: Error | null = null;
    let ref: UploadChunkRef | null = null;
    // One retry per chunk with a fresh ID token.
    for (let attempt = 0; attempt < 2 && !ref; attempt += 1) {
      try {
        ref = await postUploadChunk(chunk, await getToken(), (sent) => {
          onProgress?.(
            Math.min(90, Math.round(((uploadedBytes + sent) / file.size) * 90))
          );
        });
      } catch (err) {
        lastError = err as Error;
      }
    }
    if (!ref) throw lastError || new Error('Image upload failed.');
    chunks.push(ref);
    uploadedBytes += chunk.size;
    onProgress?.(Math.min(90, Math.round((uploadedBytes / file.size) * 90)));
  }

  onProgress?.(95);
  let res: Response;
  try {
    res = await fetch('/api/admin/upload-image', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${await getToken()}`,
      },
      body: JSON.stringify({
        chunks,
        name: file.name.replace(/\.[^.]+$/, ''),
        totalSize: file.size,
      }),
    });
  } catch {
    throw new Error('Image upload server is unavailable. Please try again.');
  }
  const data = (await res.json().catch(() => null)) as {
    url?: string;
    error?: string;
  } | null;
  if (!res.ok || !data?.url) {
    throw new Error(data?.error || `Image upload failed (${res.status}).`);
  }
  onProgress?.(100);
  return data.url;
}

export async function uploadImageToBackend(
  file: File,
  onProgress?: (percent: number) => void
): Promise<string> {
  if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error('Image size exceeds the 20 MB limit.');
  }

  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please sign in as admin before uploading images.');
  }
  const getToken = () => currentUser.getIdToken();

  // Large files go through the chunked path; small files keep the
  // original single-request base64 upload.
  if (file.size > UPLOAD_CHUNK_BYTES) {
    onProgress?.(5);
    return uploadImageInChunks(file, getToken, onProgress);
  }

  onProgress?.(15);
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });

  const idToken = await getToken();

  onProgress?.(45);
  let res: Response;
  try {
    res = await fetch('/api/admin/upload-image', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        imageBase64: base64,
        name: file.name.replace(/\.[^.]+$/, ''),
      }),
    });
  } catch {
    throw new Error('Image upload server is unavailable. Please try again.');
  }

  const data = (await res.json().catch(() => null)) as {
    url?: string;
    error?: string;
  } | null;
  if (!res.ok || !data?.url) {
    throw new Error(data?.error || `Image upload failed (${res.status}).`);
  }
  onProgress?.(100);
  return data.url;
}

export async function resolveImageUrl(rawUrl: string): Promise<string> {
  // Uploaded images are stored on Telegram and referenced by same-origin
  // /api/photo/<file_id> URLs, so there is nothing to resolve anymore.
  return rawUrl.trim();
}

export type AdPayload = Omit<StoreAd, 'id' | 'createdAt' | 'updatedAt'>;

export function mapAdSnapshotDoc(id: string, data: Record<string, unknown>): StoreAd {
  const rawType = data.adType;
  const adType: StoreAd['adType'] =
    rawType === 'image' || rawType === 'text' || rawType === 'both' ? rawType : 'both';
  return {
    id,
    adType,
    imageUrl: String(data.imageUrl || ''),
    textContent: String(data.textContent || ''),
    targetUrl: String(data.targetUrl || ''),
    active: Boolean(data.active),
    createdAt: toIsoDate(data.createdAt),
    updatedAt: toIsoDate(data.updatedAt || data.createdAt),
  };
}

export async function fetchAds(): Promise<StoreAd[]> {
  try {
    const res = await apiFetch<{ ads?: StoreAd[] }>('/api/admin/ads');
    return Array.isArray(res?.ads) ? res.ads : [];
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      const snap = await getDocs(collection(db, 'ads'));
      return snap.docs
        .map((d) => mapAdSnapshotDoc(d.id, d.data() || {}))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.LIST, 'ads');
    }
  }
}

export async function createAd(payload: AdPayload): Promise<StoreAd> {
  try {
    const res = await apiFetch<{ ad: StoreAd }>('/api/admin/ads', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.ad;
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      const cleanPayload = {
        adType: payload.adType,
        imageUrl: payload.adType === 'text' ? '' : payload.imageUrl.trim(),
        textContent: payload.textContent.trim(),
        targetUrl: payload.targetUrl.trim(),
        active: Boolean(payload.active),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const ref = await addDoc(collection(db, 'ads'), cleanPayload);
      const saved = await getDoc(ref);
      return mapAdSnapshotDoc(ref.id, saved.data() || { ...payload });
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.CREATE, 'ads');
    }
  }
}

export async function updateAd(id: string, payload: AdPayload): Promise<StoreAd> {
  try {
    const res = await apiFetch<{ ad: StoreAd }>(`/api/admin/ads/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return res.ad;
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      const docRef = doc(db, 'ads', id);
      await updateDoc(docRef, {
        adType: payload.adType,
        imageUrl: payload.adType === 'text' ? '' : payload.imageUrl.trim(),
        textContent: payload.textContent.trim(),
        targetUrl: payload.targetUrl.trim(),
        active: Boolean(payload.active),
        updatedAt: serverTimestamp(),
      });
      const saved = await getDoc(docRef);
      return mapAdSnapshotDoc(id, saved.data() || { ...payload });
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.UPDATE, `ads/${id}`);
    }
  }
}

export async function setAdActive(id: string, active: boolean): Promise<void> {
  try {
    await apiFetch(`/api/admin/ads/${encodeURIComponent(id)}/active`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    });
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      await updateDoc(doc(db, 'ads', id), {
        active: Boolean(active),
        updatedAt: serverTimestamp(),
      });
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.UPDATE, `ads/${id}`);
    }
  }
}

export async function deleteAd(id: string): Promise<void> {
  try {
    await apiFetch(`/api/admin/ads/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: JSON.stringify({}),
    });
  } catch (err) {
    if (!shouldFallbackToClientFirestore(err)) throw err;
    try {
      await deleteDoc(doc(db, 'ads', id));
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.DELETE, `ads/${id}`);
    }
  }
}

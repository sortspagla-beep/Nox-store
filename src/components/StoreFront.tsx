import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Menu,
  Search,
  X,
  ChevronRight,
  Bell,
  Share2,
  SlidersHorizontal,
  LogOut,
  Loader2,
  ArrowLeft,
} from 'lucide-react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  doc,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import {
  auth,
  db,
  signInWithGoogle,
  logoutGoogle,
  isAuthorizedAdminUser,
} from '../lib/firebase';
import { syncAuthSession, clearServerSession, mapAdSnapshotDoc } from '../lib/api';
import { getSafeDisplayImageUrl } from '../lib/urlSafety';
import type { AppVersion, Category, StoreAd, StoreSettings, StudioApp } from '../types';
import { StoreAppDetailPage } from './StoreAppDetailPage';
import { StoreAdModal } from './StoreAdModal';

interface StoreFrontProps {
  pathname: string;
  search: string;
  onNavigate: (url: string, options?: { replace?: boolean; preserveScroll?: boolean }) => void;
  onNavigateAdmin: () => void;
}

function toCollectionSlug(label: string): string {
  return label
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

const DEFAULT_STORE_SETTINGS: StoreSettings = {
  storeName: 'Nox Studio Store',
  tagline: 'Official lightweight client for instant installs',
  announcementText: '',
  supportEmail: 'support@noxstudio.app',
  primaryCtaLabel: 'Download',
  maintenanceMode: false,
  featuredLimit: 12,
  updatedAt: new Date().toISOString(),
};

const CURATED_COLLECTIONS = [
  'Featured Releases',
  'Productivity Tools',
  'Student & Study Apps',
  'Developer Utilities',
] as const;

function toIsoDate(val: unknown): string {
  if (val && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

const SITE_LOGO_URL = '/assets/aistudio/file_00000000c6948207b835e35c1e30485f_c6c1cf99.png';

function StoreBrandMark({ size = 26 }: { size?: number }) {
  return (
    <img
      src={SITE_LOGO_URL}
      alt="Nox Studio Store logo"
      width={size}
      height={size}
      style={{ width: size, height: size }}
      className="shrink-0 rounded-[7px] object-cover ring-1 ring-white/25 bg-black"
    />
  );
}

function AppGridTile({
  app,
  onSelect,
}: {
  app: StudioApp;
  onSelect: (app: StudioApp) => void;
}) {
  const [imgError, setImgError] = useState(false);
  const iconSrc = getSafeDisplayImageUrl(app.iconUrl);

  useEffect(() => {
    setImgError(false);
  }, [iconSrc]);

  return (
    <button
      type="button"
      onClick={() => onSelect(app)}
      className="group flex flex-col items-center text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-[#7D2AE8] rounded-xl p-1 cursor-pointer"
    >
      <div className="w-16 h-16 rounded-[16px] bg-[#F5F0FF] border border-[#EAECF0] overflow-hidden flex items-center justify-center shrink-0 transition-transform duration-150 group-active:scale-95">
        {iconSrc && !imgError ? (
          <img
            src={iconSrc}
            alt={app.name}
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <span className="text-base font-bold text-[#7D2AE8]">
            {(app.name || 'NX').slice(0, 2).toUpperCase()}
          </span>
        )}
      </div>
      <span className="mt-1.5 text-[12px] leading-[1.3] font-medium text-[#0F172A] line-clamp-2 w-full break-words">
        {app.name}
      </span>
    </button>
  );
}

export function StoreFront({ pathname, search, onNavigate, onNavigateAdmin }: StoreFrontProps) {
  const [apps, setApps] = useState<StudioApp[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_STORE_SETTINGS);
  const [loading, setLoading] = useState(true);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const urlSearchQuery = useMemo(() => {
    try {
      return new URLSearchParams(search || '').get('q') || '';
    } catch {
      return '';
    }
  }, [search]);
  const [searchOpen, setSearchOpen] = useState(() => Boolean(urlSearchQuery));
  const [searchQuery, setSearchQuery] = useState(() => urlSearchQuery);

  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [activeAd, setActiveAd] = useState<StoreAd | null>(null);
  const [dismissedAdKey, setDismissedAdKey] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const discoverRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setSearchQuery(urlSearchQuery);
    if (urlSearchQuery) {
      setSearchOpen(true);
    }
  }, [urlSearchQuery]);

  function showToast(msg: string) {
    setToastMsg(msg);
  }

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 3200);
    return () => clearTimeout(t);
  }, [toastMsg]);

  useEffect(() => {
    if (searchOpen) {
      setTimeout(() => searchInputRef.current?.focus(), 40);
    }
  }, [searchOpen]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      setCurrentUser(fbUser);
    });
    return () => unsubscribe();
  }, []);

  const isAdmin = isAuthorizedAdminUser(currentUser);

  async function handleStoreGoogleSignIn() {
    setAuthBusy(true);
    try {
      const user = await signInWithGoogle();
      if (isAuthorizedAdminUser(user)) {
        const idToken = await user.getIdToken();
        await syncAuthSession(idToken).catch(() => {});
      }
      showToast(`Signed in as ${user.displayName || user.email || 'Google user'}`);
    } catch (err) {
      showToast((err as Error)?.message || 'Google sign-in failed.');
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleStoreSignOut() {
    setAuthBusy(true);
    try {
      await clearServerSession().catch(() => {});
      await logoutGoogle();
      showToast('Signed out');
    } catch (err) {
      showToast((err as Error)?.message || 'Sign out failed.');
    } finally {
      setAuthBusy(false);
    }
  }

  // Real-time Firestore subscriptions on shared nox-2-a3244 database
  useEffect(() => {
    const appsQuery = query(
      collection(db, 'apps'),
      where('status', '==', 'published')
    );

    const unsubApps = onSnapshot(
      appsQuery,
      (snapshot) => {
        const list: StudioApp[] = snapshot.docs
          .map((d) => {
            const data = d.data() || {};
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
              id: d.id,
              name: String(data.name || ''),
              slug: String(data.slug || d.id),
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
              status: 'published' as const,
              createdAt: toIsoDate(data.createdAt),
              updatedAt: toIsoDate(data.updatedAt || data.createdAt),
            };
          })
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

        setApps(list);
        setLoading(false);
      },
      () => {
        setLoading(false);
      }
    );

    const unsubCats = onSnapshot(
      collection(db, 'categories'),
      (snapshot) => {
        const list: Category[] = snapshot.docs
          .map((d) => {
            const data = d.data() || {};
            return {
              id: d.id,
              name: String(data.name || ''),
              slug: String(data.slug || d.id),
              description: String(data.description || ''),
              order: Number(data.order || 0),
              createdAt: toIsoDate(data.createdAt),
              updatedAt: toIsoDate(data.updatedAt || data.createdAt),
            };
          })
          .sort((a, b) => a.order - b.order);
        setCategories(list);
      },
      () => {
        // Gracefully ignore category listener failures
      }
    );

    const unsubSettings = onSnapshot(
      doc(db, 'storeSettings', 'public'),
      (snapshot) => {
        if (snapshot.exists()) {
          const data = snapshot.data() || {};
          setSettings({
            storeName: String(data.storeName || 'Nox Studio Store'),
            tagline: String(data.tagline || DEFAULT_STORE_SETTINGS.tagline),
            announcementText: String(data.announcementText || ''),
            supportEmail: String(data.supportEmail || ''),
            primaryCtaLabel: String(data.primaryCtaLabel || 'Download'),
            maintenanceMode: Boolean(data.maintenanceMode),
            featuredLimit: Number(data.featuredLimit || 12),
            updatedAt: toIsoDate(data.updatedAt),
          });
        }
      },
      () => {
        // Gracefully ignore settings listener failures
      }
    );

    const adsQuery = query(
      collection(db, 'ads'),
      where('active', '==', true)
    );

    const unsubAds = onSnapshot(
      adsQuery,
      (snapshot) => {
        const list = snapshot.docs
          .map((d) => mapAdSnapshotDoc(d.id, d.data() || {}))
          .filter((ad) => ad.active)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        setActiveAd(list[0] || null);
      },
      () => {
        // Gracefully ignore ad listener failures
      }
    );

    return () => {
      unsubApps();
      unsubCats();
      unsubSettings();
      unsubAds();
    };
  }, []);

  const currentAdKey = activeAd ? `${activeAd.id}:${activeAd.updatedAt}` : null;
  const visibleStoreAd = activeAd && dismissedAdKey !== currentAdKey ? activeAd : null;
  const handleDismissAd = () => {
    if (currentAdKey) {
      setDismissedAdKey(currentAdKey);
    }
  };

  const visibleCategories = useMemo(() => {
    const names = new Set(categories.map((c) => c.name).filter(Boolean));
    apps.forEach((a) => {
      if (a.category) names.add(a.category);
    });
    return Array.from(names);
  }, [categories, apps]);

  const extraCategories = useMemo(() => {
    const curatedLower = new Set<string>(CURATED_COLLECTIONS.map((c) => c.toLowerCase()));
    return visibleCategories.filter((c) => !curatedLower.has(c.toLowerCase()));
  }, [visibleCategories]);

  const isUpdatesPage = pathname === '/updates' || pathname === '/updates/';

  const activeCollectionSlug = useMemo(() => {
    if (!pathname.startsWith('/collections/')) return null;
    const raw = pathname.slice('/collections/'.length).replace(/\/+$/, '');
    if (!raw) return null;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }, [pathname]);

  const activeFilter = useMemo<string>(() => {
    if (!activeCollectionSlug) return 'all';
    const targetLower = activeCollectionSlug.toLowerCase();
    if (targetLower === 'featured' || targetLower === 'featured-releases') {
      return 'Featured Releases';
    }
    const curatedMatch = CURATED_COLLECTIONS.find((c) => toCollectionSlug(c) === targetLower);
    if (curatedMatch) return curatedMatch;
    const catDocMatch = categories.find(
      (c) => c.slug.toLowerCase() === targetLower || toCollectionSlug(c.name) === targetLower
    );
    if (catDocMatch) return catDocMatch.name;
    const visibleMatch = visibleCategories.find((c) => toCollectionSlug(c) === targetLower);
    return visibleMatch || activeCollectionSlug;
  }, [activeCollectionSlug, categories, visibleCategories]);

  const filteredApps = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return apps.filter((app) => {
      if (activeFilter === 'featured' || activeFilter === 'Featured Releases') {
        if (!app.featured) return false;
      } else if (activeFilter !== 'all') {
        const cat = app.category.toLowerCase();
        const text = `${app.name} ${app.category} ${app.shortDescription}`.toLowerCase();
        if (activeFilter === 'Productivity Tools') {
          if (!cat.includes('productiv') && !text.includes('productiv')) return false;
        } else if (activeFilter === 'Student & Study Apps') {
          if (
            !cat.includes('student') &&
            !cat.includes('study') &&
            !cat.includes('education') &&
            !text.includes('study') &&
            !text.includes('student')
          ) {
            return false;
          }
        } else if (activeFilter === 'Developer Utilities') {
          if (
            !cat.includes('develop') &&
            !cat.includes('utilit') &&
            !cat.includes('tool') &&
            !text.includes('developer') &&
            !text.includes('utility')
          ) {
            return false;
          }
        } else if (cat !== activeFilter.toLowerCase() && toCollectionSlug(app.category) !== toCollectionSlug(activeFilter)) {
          return false;
        }
      }

      if (
        q &&
        !app.name.toLowerCase().includes(q) &&
        !app.category.toLowerCase().includes(q) &&
        !app.shortDescription.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [apps, activeFilter, searchQuery]);

  const recentUpdates = useMemo(() => apps.slice(0, 12), [apps]);

  const activeAppSlug = useMemo(() => {
    if (!pathname.startsWith('/apps/')) return null;
    const raw = pathname.slice('/apps/'.length).replace(/\/+$/, '');
    if (!raw) return null;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }, [pathname]);

  const selectedApp = useMemo(() => {
    if (!activeAppSlug) return null;
    return apps.find((a) => a.slug === activeAppSlug || a.id === activeAppSlug) || null;
  }, [apps, activeAppSlug]);

  useEffect(() => {
    const storeTitle = settings.storeName || 'Nox Studio Store';
    if (selectedApp) {
      document.title = `${selectedApp.name} — ${storeTitle}`;
    } else if (isUpdatesPage) {
      document.title = `Latest Releases — ${storeTitle}`;
    } else if (activeFilter !== 'all') {
      document.title = `${activeFilter} — ${storeTitle}`;
    } else if (searchQuery.trim()) {
      document.title = `Search: ${searchQuery.trim()} — ${storeTitle}`;
    } else {
      document.title = storeTitle;
    }
  }, [settings.storeName, selectedApp, isUpdatesPage, activeFilter, searchQuery]);

  function openAppPage(app: StudioApp) {
    setDrawerOpen(false);
    onNavigate(`/apps/${encodeURIComponent(app.slug || app.id)}`);
  }

  function updateSearchInUrl(nextValue: string) {
    setSearchQuery(nextValue);
    const basePath = activeCollectionSlug
      ? `/collections/${encodeURIComponent(activeCollectionSlug)}`
      : '/';
    const trimmed = nextValue.trim();
    const targetUrl = trimmed ? `${basePath}?q=${encodeURIComponent(trimmed)}` : basePath;
    onNavigate(targetUrl, { replace: true, preserveScroll: true });
  }

  function applyFilterAndScroll(target: 'all' | 'featured' | string) {
    setDrawerOpen(false);
    if (target === 'all') {
      setSearchQuery('');
      onNavigate('/', { preserveScroll: true });
    } else {
      const catDoc = categories.find((c) => c.name.toLowerCase() === target.toLowerCase());
      const colSlug = catDoc?.slug || toCollectionSlug(target);
      const qSuffix = searchQuery.trim() ? `?q=${encodeURIComponent(searchQuery.trim())}` : '';
      onNavigate(`/collections/${encodeURIComponent(colSlug)}${qSuffix}`, { preserveScroll: true });
    }
    setTimeout(() => {
      discoverRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 30);
  }

  async function copyTextToClipboard(text: string): Promise<boolean> {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback
      }
    }
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      textarea.style.left = '-9999px';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }

  async function handleShare(app?: StudioApp) {
    const shareUrl = window.location.href;
    const copied = await copyTextToClipboard(shareUrl);
    if (copied) {
      showToast(app ? `Copied ${app.name} link` : 'Page URL copied to clipboard');
    } else {
      showToast('Copy URL: ' + shareUrl);
    }
  }

  if (activeAppSlug) {
    if (loading) {
      return (
        <div className="min-h-screen bg-white text-[#0F172A] flex flex-col">
          <header className="sticky top-0 z-40 bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] text-white shadow-sm">
            <div className="max-w-5xl mx-auto h-14 px-2 sm:px-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() => onNavigate('/')}
                className="min-h-[44px] px-2.5 flex items-center gap-1.5 text-sm font-semibold rounded-full hover:bg-white/15 cursor-pointer"
              >
                <ArrowLeft className="w-5 h-5" />
                <span>Back</span>
              </button>
              <span className="font-display text-sm font-bold">Loading...</span>
              <span className="w-11" />
            </div>
          </header>
          <main className="max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6 animate-pulse">
            <div className="flex items-start gap-5">
              <div className="w-24 h-24 rounded-[22px] bg-[#F5F0FF]" />
              <div className="flex-1 space-y-3">
                <div className="h-6 w-48 rounded bg-[#EAECF0]" />
                <div className="h-4 w-full max-w-md rounded bg-[#F1F5F9]" />
              </div>
            </div>
            <div className="h-12 w-56 rounded-full bg-[#F5F0FF]" />
            <div className="h-48 rounded-2xl bg-[#F8FAFC]" />
          </main>
        </div>
      );
    }

    if (!selectedApp) {
      return (
        <div className="min-h-screen bg-white text-[#0F172A] flex flex-col">
          <header className="sticky top-0 z-40 bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] text-white shadow-sm">
            <div className="max-w-5xl mx-auto h-14 px-2 sm:px-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() => onNavigate('/')}
                className="min-h-[44px] px-2.5 flex items-center gap-1.5 text-sm font-semibold rounded-full hover:bg-white/15 cursor-pointer"
              >
                <ArrowLeft className="w-5 h-5" />
                <span>Back</span>
              </button>
              <span className="font-display text-sm font-bold">
                {settings.storeName || 'Nox Studio Store'}
              </span>
              <span className="w-11" />
            </div>
          </header>
          <main className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-4">
            <h2 className="text-xl font-bold text-[#0F172A]">Application not found</h2>
            <p className="text-sm text-[#64748B] max-w-sm">
              This application may have been unpublished or removed from Nox Studio Store.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="px-6 py-2.5 bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] text-white text-sm font-semibold rounded-full cursor-pointer"
            >
              Back to Store
            </button>
          </main>
        </div>
      );
    }

    return (
      <>
        <StoreAppDetailPage
          app={selectedApp}
          ctaLabel={settings.primaryCtaLabel || 'Download'}
          onBack={() => onNavigate('/')}
          onShare={handleShare}
        />
        <StoreAdModal ad={visibleStoreAd} onClose={handleDismissAd} />
        {toastMsg && (
          <div
            role="status"
            className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#0F172A] text-white text-xs font-medium shadow-lg whitespace-nowrap"
          >
            {toastMsg}
          </div>
        )}
      </>
    );
  }

  if (isUpdatesPage) {
    return (
      <div className="min-h-screen bg-white text-[#0F172A] flex flex-col">
        <header className="sticky top-0 z-40 bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] text-white shadow-sm">
          <div className="max-w-5xl mx-auto h-14 px-2 sm:px-4 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onNavigate('/')}
              aria-label="Back to Nox Studio Store"
              className="min-h-[44px] px-2.5 flex items-center gap-1.5 text-sm font-semibold rounded-full hover:bg-white/15 active:bg-white/25 transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-5 h-5" />
              <span>Back</span>
            </button>

            <h1 className="font-display text-sm sm:text-base font-bold truncate px-2">
              Latest Releases
            </h1>

            <span className="w-11 shrink-0" />
          </div>
        </header>

        <main className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-6 space-y-4">
          <div>
            <h2 className="text-lg font-bold text-[#0F172A]">Recent App Releases</h2>
            <p className="text-xs text-[#64748B]">
              Latest updates published on {settings.storeName || 'Nox Studio Store'}
            </p>
          </div>

          <div className="bg-white border border-[#EAECF0] rounded-2xl divide-y divide-[#EAECF0] overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-xs text-[#64748B]">Loading releases...</div>
            ) : recentUpdates.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#64748B]">
                No recent releases published yet.
              </div>
            ) : (
              recentUpdates.map((app) => (
                <button
                  key={app.id}
                  type="button"
                  onClick={() => openAppPage(app)}
                  className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-[#F5F0FF]/55 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 rounded-xl bg-[#F5F0FF] border border-[#EAECF0] overflow-hidden shrink-0 flex items-center justify-center">
                      {getSafeDisplayImageUrl(app.iconUrl) ? (
                        <img
                          src={getSafeDisplayImageUrl(app.iconUrl) || undefined}
                          alt={app.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-xs font-bold text-[#7D2AE8]">
                          {(app.name || 'NX').slice(0, 2).toUpperCase()}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#0F172A] truncate">
                        {app.name}
                      </div>
                      <div className="text-xs text-[#64748B] mt-0.5">
                        v{app.version} · Updated {new Date(app.updatedAt).toLocaleDateString()}
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#7D2AE8] shrink-0" />
                </button>
              ))
            )}
          </div>
        </main>

        <StoreAdModal ad={visibleStoreAd} onClose={handleDismissAd} />

        {toastMsg && (
          <div
            role="status"
            className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#0F172A] text-white text-xs font-medium shadow-lg whitespace-nowrap"
          >
            {toastMsg}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white text-[#0F172A] flex flex-col">
      {/* 1. Top App Bar (Sticky Diagonal Gradient: #7D2AE8 -> #00C4CC) */}
      <header className="sticky top-0 z-40 bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] text-white shadow-sm">
        <div className="max-w-6xl mx-auto h-14 px-2 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open menu"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-white/15 active:bg-white/25 transition-colors cursor-pointer"
          >
            <Menu className="w-6 h-6" />
          </button>

          <button
            type="button"
            onClick={() => {
              onNavigate('/');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="flex items-center gap-2 font-display text-base font-bold tracking-tight whitespace-nowrap shrink-0 cursor-pointer"
          >
            <StoreBrandMark size={26} />
            <span>{settings.storeName || 'Nox Studio Store'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSearchOpen((prev) => {
                if (prev && searchQuery) updateSearchInUrl('');
                return !prev;
              });
            }}
            aria-label={searchOpen ? 'Close search' : 'Search apps'}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-white/15 active:bg-white/25 transition-colors cursor-pointer"
          >
            {searchOpen ? <X className="w-5 h-5" /> : <Search className="w-5 h-5" />}
          </button>
        </div>

        {/* Inline Live Search Bar */}
        {searchOpen && (
          <div className="border-t border-white/20 bg-black/15 px-3 py-2">
            <div className="max-w-6xl mx-auto relative flex items-center">
              <Search className="w-4 h-4 text-[#64748B] absolute left-3 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                onChange={(e) => updateSearchInUrl(e.target.value)}
                placeholder="Search apps, packages, or collections..."
                className="w-full bg-white text-[#0F172A] placeholder-[#94A3B8] text-sm rounded-full pl-9 pr-9 py-2 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => updateSearchInUrl('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 p-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </header>

      {/* Optional Storefront Announcement / Maintenance Notice */}
      {(settings.maintenanceMode || settings.announcementText) && (
        <div
          className={`px-4 py-2 text-xs font-medium text-center border-b ${
            settings.maintenanceMode
              ? 'bg-[#FEF3C7] text-[#92400E] border-[#FDE68A]'
              : 'bg-[#F8FAFC] text-[#334155] border-[#EAECF0]'
          }`}
        >
          {settings.maintenanceMode
            ? 'Store maintenance in progress. Some downloads may be temporarily unavailable.'
            : settings.announcementText}
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 bg-white pb-20">
        {/* 3. Discover App Grid (Main Section) */}
        <section ref={discoverRef} className="max-w-6xl mx-auto px-3 sm:px-4 pt-4 pb-5">
          <div className="flex items-center justify-between mb-3 px-1">
            <button
              type="button"
              onClick={() => applyFilterAndScroll('all')}
              className="inline-flex items-center gap-1 text-base font-bold text-[#0F172A] hover:text-[#7D2AE8] transition-colors cursor-pointer"
            >
              <span>
                {activeFilter === 'all'
                  ? 'Discover'
                  : activeFilter === 'featured'
                    ? 'Featured Releases'
                    : activeFilter}
              </span>
              <ChevronRight className="w-4 h-4 text-[#7D2AE8]" />
            </button>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => handleShare()}
                aria-label="Share current page link"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#64748B] hover:text-[#7D2AE8] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Share</span>
              </button>
              {(activeFilter !== 'all' || searchQuery) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    onNavigate('/');
                  }}
                  className="text-xs font-semibold text-[#7D2AE8] hover:text-[#00C4CC] transition-colors whitespace-nowrap cursor-pointer"
                >
                  Show all
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 gap-x-2.5 gap-y-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="flex flex-col items-center p-1 animate-pulse">
                  <div className="w-16 h-16 rounded-[16px] bg-[#F5F0FF]" />
                  <div className="mt-2 h-3 w-12 rounded bg-[#EAECF0]" />
                </div>
              ))}
            </div>
          ) : filteredApps.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-2 border border-[#EAECF0] rounded-2xl bg-[#FAFAFC]">
              <p className="text-sm font-semibold text-[#0F172A]">
                {apps.length === 0
                  ? 'No published apps yet'
                  : 'No apps match this collection'}
              </p>
              <p className="text-xs text-[#64748B] max-w-sm mx-auto">
                {apps.length === 0
                  ? isAdmin
                    ? 'Publish applications in Admin Control to appear in Nox Studio Store.'
                    : 'New applications will appear here once published.'
                  : 'Try another search keyword or view all published apps.'}
              </p>
              {(apps.length > 0 || isAdmin) && (
                <div className="pt-2 flex items-center justify-center gap-3">
                  {apps.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        onNavigate('/');
                      }}
                      className="px-4 py-2 bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] text-white text-xs font-semibold rounded-full cursor-pointer"
                    >
                      View All Apps
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onNavigateAdmin}
                      className="px-4 py-2 bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] text-white text-xs font-semibold rounded-full cursor-pointer"
                    >
                      Open Admin Control
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 gap-x-2 sm:gap-x-3 gap-y-4">
              {filteredApps.map((app) => (
                <AppGridTile key={app.id} app={app} onSelect={openAppPage} />
              ))}
            </div>
          )}
        </section>

        {/* 4. "Browse Collections" Category & Quick-Links List */}
        <section aria-label="Browse Collections" className="max-w-6xl mx-auto">
          <div className="bg-[#F8FAFC] border-t border-[#EAECF0] px-4 py-2.5 text-sm font-bold text-[#0F172A]">
            Browse Collections
          </div>

          <div className="bg-white divide-y divide-[#EAECF0] border-y border-[#EAECF0]">
            {CURATED_COLLECTIONS.map((label) => (
              <button
                key={label}
                type="button"
                onClick={() => applyFilterAndScroll(label)}
                className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between text-sm font-medium text-[#0F172A] hover:bg-[#F5F0FF]/55 active:bg-[#F5F0FF] transition-colors cursor-pointer text-left"
              >
                <span>{label}</span>
                <ChevronRight className="w-4 h-4 text-[#7D2AE8] shrink-0" />
              </button>
            ))}

            {extraCategories.map((catName) => (
              <button
                key={catName}
                type="button"
                onClick={() => applyFilterAndScroll(catName)}
                className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between text-sm font-medium text-[#0F172A] hover:bg-[#F5F0FF]/55 active:bg-[#F5F0FF] transition-colors cursor-pointer text-left"
              >
                <span>{catName}</span>
                <ChevronRight className="w-4 h-4 text-[#7D2AE8] shrink-0" />
              </button>
            ))}

            <button
              type="button"
              onClick={() => applyFilterAndScroll('all')}
              className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between text-sm font-medium text-[#7D2AE8] hover:bg-[#F5F0FF]/55 active:bg-[#F5F0FF] transition-colors cursor-pointer text-left"
            >
              <span>All Categories</span>
              <ChevronRight className="w-4 h-4 text-[#00C4CC] shrink-0" />
            </button>
          </div>
        </section>
      </main>

      {/* 5. Floating Action Buttons (Bottom Right: Electric Violet Bell + Cyan-Teal Share) */}
      <div className="fixed bottom-5 right-4 z-30 flex flex-col gap-3">
        <button
          type="button"
          onClick={() => onNavigate('/updates')}
          aria-label="Recent updates"
          className="w-12 h-12 rounded-full bg-[#7D2AE8] hover:bg-[#6A1FD1] active:scale-95 text-white shadow-lg flex items-center justify-center transition-all cursor-pointer"
        >
          <Bell className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={() => handleShare()}
          aria-label="Share current page"
          className="w-12 h-12 rounded-full bg-[#00C4CC] hover:bg-[#00AEB5] active:scale-95 text-white shadow-lg flex items-center justify-center transition-all cursor-pointer"
        >
          <Share2 className="w-5 h-5" />
        </button>
      </div>

      {/* Left Navigation & Categories Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/45"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="relative w-72 max-w-[82vw] bg-white text-[#0F172A] h-full flex flex-col z-10 shadow-xl">
            <div className="h-14 px-4 bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] text-white flex items-center justify-between">
              <div className="flex items-center gap-2 font-display font-bold text-base">
                <StoreBrandMark size={22} />
                <span>{settings.storeName || 'Nox Studio Store'}</span>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close menu"
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full hover:bg-white/15 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 overflow-y-auto divide-y divide-[#EAECF0]" aria-label="Store navigation">
              <div className="py-1">
                <button
                  type="button"
                  onClick={() => applyFilterAndScroll('all')}
                  className={`w-full min-h-[46px] px-4 flex items-center justify-between text-sm font-medium cursor-pointer ${
                    activeFilter === 'all'
                      ? 'text-[#7D2AE8] bg-[#F5F0FF]'
                      : 'text-[#0F172A] hover:bg-[#F8FAFC]'
                  }`}
                >
                  <span>All Categories</span>
                  <ChevronRight className="w-4 h-4 text-[#7D2AE8]" />
                </button>
                <button
                  type="button"
                  onClick={() => applyFilterAndScroll('Featured Releases')}
                  className={`w-full min-h-[46px] px-4 flex items-center justify-between text-sm font-medium cursor-pointer ${
                    activeFilter === 'Featured Releases'
                      ? 'text-[#7D2AE8] bg-[#F5F0FF]'
                      : 'text-[#0F172A] hover:bg-[#F8FAFC]'
                  }`}
                >
                  <span>Featured Releases</span>
                  <ChevronRight className="w-4 h-4 text-[#7D2AE8]" />
                </button>
              </div>

              <div className="py-1">
                <div className="px-4 py-2 text-xs font-bold text-[#64748B] bg-[#F8FAFC]">
                  Collections
                </div>
                {CURATED_COLLECTIONS.slice(1).map((label) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => applyFilterAndScroll(label)}
                    className={`w-full min-h-[44px] px-4 flex items-center justify-between text-sm cursor-pointer ${
                      activeFilter === label
                        ? 'text-[#7D2AE8] font-semibold bg-[#F5F0FF]'
                        : 'text-[#334155] hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <span>{label}</span>
                    <ChevronRight className="w-4 h-4 text-[#00C4CC]" />
                  </button>
                ))}
                {extraCategories.map((catName) => (
                  <button
                    key={catName}
                    type="button"
                    onClick={() => applyFilterAndScroll(catName)}
                    className={`w-full min-h-[44px] px-4 flex items-center justify-between text-sm cursor-pointer ${
                      activeFilter === catName
                        ? 'text-[#7D2AE8] font-semibold bg-[#F5F0FF]'
                        : 'text-[#334155] hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <span>{catName}</span>
                    <ChevronRight className="w-4 h-4 text-[#00C4CC]" />
                  </button>
                ))}
              </div>

              <div className="py-3 px-3 space-y-2.5 bg-[#FAFAFC]">
                {currentUser ? (
                  <div className="p-2.5 rounded-xl bg-white border border-[#EAECF0] space-y-2">
                    <div className="flex items-center gap-2.5">
                      {getSafeDisplayImageUrl(currentUser.photoURL) ? (
                        <img
                          src={getSafeDisplayImageUrl(currentUser.photoURL) || undefined}
                          alt={currentUser.displayName || 'User'}
                          referrerPolicy="no-referrer"
                          className="w-8 h-8 rounded-full object-cover shrink-0"
                        />
                      ) : (
                        <div className="w-8 h-8 rounded-full bg-[#F5F0FF] text-[#7D2AE8] flex items-center justify-center text-xs font-bold shrink-0">
                          {(currentUser.displayName || currentUser.email || 'U')
                            .slice(0, 1)
                            .toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-[#0F172A] truncate">
                          {currentUser.displayName || 'Google Account'}
                        </div>
                        <div className="text-[11px] text-[#64748B] truncate">
                          {currentUser.email || ''}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleStoreSignOut}
                      disabled={authBusy}
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAECF0] hover:bg-[#FFF1F2] hover:border-[#FECDD3] text-[#E11D48] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer"
                    >
                      {authBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <LogOut className="w-3.5 h-3.5" />
                      )}
                      <span>Sign out</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleStoreGoogleSignIn}
                    disabled={authBusy}
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white hover:bg-[#F8FAFC] border border-[#EAECF0] text-[#0F172A] text-sm font-semibold flex items-center justify-center gap-2.5 shadow-2xs transition-colors disabled:opacity-60 cursor-pointer"
                  >
                    {authBusy ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#7D2AE8]" />
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.09.73-2.48 1.16-4.22 1.16-3.24 0-5.99-2.19-6.97-5.14H1.02v3.14C3.03 21.14 7.18 24 12 24Z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.03 14.01A7.18 7.18 0 0 1 4.65 12c0-.7.13-1.38.38-2.01V6.85H1.02A11.98 11.98 0 0 0 0 12c0 1.94.46 3.77 1.02 5.15l4.01-3.14Z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 4.75c1.8 0 3.41.62 4.68 1.84l3.51-3.51C18.07 1.19 15.3 0 12 0 7.18 0 3.03 2.86 1.02 6.85l4.01 3.14C6.01 6.94 8.76 4.75 12 4.75Z"
                        />
                      </svg>
                    )}
                    <span>{authBusy ? 'Signing in...' : 'Sign in with Google'}</span>
                  </button>
                )}

                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerOpen(false);
                      onNavigateAdmin();
                    }}
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#0F172A] hover:bg-[#1E293B] text-white text-sm font-semibold flex items-center justify-between cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <SlidersHorizontal className="w-4 h-4 text-[#00C4CC]" />
                      <span>Admin Control</span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-white/70" />
                  </button>
                )}
              </div>
            </nav>
          </aside>
        </div>
      )}

      <StoreAdModal ad={visibleStoreAd} onClose={handleDismissAd} />

      {/* Share Confirmation Toast */}
      {toastMsg && (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#0F172A] text-white text-xs font-medium shadow-lg whitespace-nowrap"
        >
          {toastMsg}
        </div>
      )}
    </div>
  );
}

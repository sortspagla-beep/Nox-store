import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  LayoutDashboard,
  AppWindow,
  PlusSquare,
  FolderTree,
  Star,
  Settings,
  Menu,
  X,
  Plus,
  Eye,
  Pencil,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  LogOut,
  Loader2,
  ArrowLeft,
  GitBranch,
  Trash2,
  Megaphone,
} from 'lucide-react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  signInWithGoogle,
  logoutGoogle,
  isAuthorizedAdminUser,
} from '../lib/firebase';
import {
  fetchApps,
  fetchCategories,
  fetchStoreSettings,
  createApp,
  updateApp,
  deleteApp,
  addAppVersion,
  setAppStatus,
  setAppFeatured,
  syncAuthSession,
  clearServerSession,
  isApiBackendUnavailableError,
  type AppPayload,
} from '../lib/api';
import { getSafeDisplayImageUrl } from '../lib/urlSafety';
import type { Category, NavSection, StoreSettings, StudioApp } from '../types';
import { AppsTableView } from './AppsTableView';
import { CategoriesView } from './CategoriesView';
import { AdsView } from './AdsView';
import { SettingsView } from './SettingsView';
import { AppFormModal } from './AppFormModal';
import { AppPreviewModal } from './AppPreviewModal';
import { AddVersionModal } from './AddVersionModal';
import { ConfirmModal } from './ConfirmModal';

const DEFAULT_SETTINGS: StoreSettings = {
  storeName: 'Nox Studio Store',
  tagline: 'Fast and safe APK & software installer',
  announcementText: '',
  supportEmail: 'support@noxstudio.app',
  primaryCtaLabel: 'Download',
  maintenanceMode: false,
  featuredLimit: 6,
  updatedAt: new Date().toISOString(),
};

interface AdminDashboardProps {
  onNavigateStore: () => void;
}

export function AdminDashboard({ onNavigateStore }: AdminDashboardProps) {
  const [section, setSection] = useState<NavSection>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [authChecking, setAuthChecking] = useState(true);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [dataLoading, setDataLoading] = useState(true);
  const [apps, setApps] = useState<StudioApp[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);

  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editingApp, setEditingApp] = useState<StudioApp | null>(null);
  const [versioningApp, setVersioningApp] = useState<StudioApp | null>(null);
  const [previewApp, setPreviewApp] = useState<StudioApp | null>(null);
  const [deletingApp, setDeletingApp] = useState<StudioApp | null>(null);

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const notify = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!active) return;
      if (!fbUser) {
        setAuthUser(null);
        setApps([]);
        setCategories([]);
        setAuthChecking(false);
        return;
      }

      if (!isAuthorizedAdminUser(fbUser)) {
        await clearServerSession().catch(() => {});
        if (!active) return;
        setAuthUser(null);
        setApps([]);
        setCategories([]);
        setAuthError('This Google account is not authorized to access Nox Studio Control.');
        setAuthChecking(false);
        return;
      }

      try {
        const idToken = await fbUser.getIdToken();
        await syncAuthSession(idToken);
        if (!active) return;
        setAuthError(null);
        setAuthUser(fbUser);
      } catch (err) {
        if (!active) return;
        if (isApiBackendUnavailableError(err)) {
          setAuthError(null);
          setAuthUser(fbUser);
        } else {
          setAuthError((err as Error)?.message || 'Failed to verify Google account session.');
          setAuthUser(null);
          await logoutGoogle().catch(() => {});
        }
      } finally {
        if (active) setAuthChecking(false);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    setDataLoading(true);
    try {
      const [loadedApps, loadedCategories, loadedSettings] = await Promise.all([
        fetchApps(),
        fetchCategories(),
        fetchStoreSettings(),
      ]);
      setApps(Array.isArray(loadedApps) ? loadedApps : []);
      setCategories(Array.isArray(loadedCategories) ? loadedCategories : []);
      if (loadedSettings && typeof loadedSettings === 'object') {
        setSettings({ ...DEFAULT_SETTINGS, ...loadedSettings });
      }
    } catch (err) {
      notify((err as Error).message || 'Failed to load store data.', 'error');
    } finally {
      setDataLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    if (authUser) {
      loadWorkspaceData();
    }
  }, [authUser, loadWorkspaceData]);

  async function handleGoogleSignIn() {
    setAuthError(null);
    setAuthLoading(true);
    try {
      const user = await signInWithGoogle();
      if (!isAuthorizedAdminUser(user)) {
        await clearServerSession().catch(() => {});
        await logoutGoogle().catch(() => {});
        setAuthUser(null);
        setAuthError('This Google account is not authorized to access Nox Studio Control.');
        return;
      }
      const idToken = await user.getIdToken();
      try {
        await syncAuthSession(idToken);
      } catch (sessionErr) {
        if (!isApiBackendUnavailableError(sessionErr)) {
          throw sessionErr;
        }
      }
      setAuthUser(user);
      notify(`Signed in as ${user.displayName || user.email || 'Admin'}.`);
    } catch (err) {
      setAuthError((err as Error)?.message || 'Google sign-in failed.');
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleSignOut() {
    setAuthLoading(true);
    try {
      await clearServerSession();
      await logoutGoogle();
      setAuthUser(null);
      setApps([]);
      setCategories([]);
      setMobileNavOpen(false);
    } catch (err) {
      notify((err as Error)?.message || 'Failed to sign out.', 'error');
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleSaveApp(payload: AppPayload, existingId?: string) {
    if (existingId) {
      await updateApp(existingId, payload);
      notify(`Updated "${payload.name}".`);
    } else {
      await createApp(payload);
      notify(`Created "${payload.name}".`);
    }
    await loadWorkspaceData();
  }

  async function handleDeleteApp() {
    if (!deletingApp) return;
    try {
      await deleteApp(deletingApp.id);
      notify(`Deleted "${deletingApp.name}".`);
      setDeletingApp(null);
      await loadWorkspaceData();
    } catch (err) {
      notify((err as Error).message || 'Failed to delete application.', 'error');
    }
  }

  async function handleAddVersion(
    appId: string,
    payload: { version: string; externalUrl: string; releaseNotes?: string }
  ) {
    const updated = await addAppVersion(appId, payload);
    notify(`Published v${updated.version} for "${updated.name}".`);
    await loadWorkspaceData();
  }

  async function handleToggleStatus(app: StudioApp) {
    const nextStatus = app.status === 'published' ? 'draft' : 'published';
    try {
      await setAppStatus(app.id, nextStatus);
      notify(
        nextStatus === 'published'
          ? `"${app.name}" is now published on Nox Studio Store.`
          : `"${app.name}" moved back to draft.`
      );
      await loadWorkspaceData();
    } catch (err) {
      notify((err as Error).message || 'Failed to update status.', 'error');
    }
  }

  async function handleToggleFeatured(app: StudioApp) {
    const nextFeatured = !app.featured;
    try {
      await setAppFeatured(app.id, nextFeatured);
      notify(
        nextFeatured
          ? `"${app.name}" marked as featured.`
          : `"${app.name}" removed from featured.`
      );
      await loadWorkspaceData();
    } catch (err) {
      notify((err as Error).message || 'Failed to update featured state.', 'error');
    }
  }

  const safeApps = useMemo(() => (Array.isArray(apps) ? apps : []), [apps]);
  const safeCategories = useMemo(
    () => (Array.isArray(categories) ? categories : []),
    [categories]
  );

  const stats = useMemo(() => {
    const total = safeApps.length;
    const published = safeApps.filter((a) => a.status === 'published').length;
    const drafts = safeApps.filter((a) => a.status === 'draft').length;
    const featured = safeApps.filter((a) => a.featured).length;
    const recent = [...safeApps]
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      .slice(0, 6);
    return { total, published, drafts, featured, recent };
  }, [safeApps]);

  function openCreateModal() {
    setEditingApp(null);
    setFormModalOpen(true);
  }

  function handleNavClick(target: NavSection) {
    setMobileNavOpen(false);
    if (target === 'create') {
      openCreateModal();
      return;
    }
    setSection(target);
  }

  const navItems: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'apps', label: 'All Applications', icon: AppWindow },
    { id: 'create', label: 'Add New Application', icon: PlusSquare },
    { id: 'categories', label: 'Categories', icon: FolderTree },
    { id: 'featured', label: 'Featured Applications', icon: Star },
    { id: 'ads', label: 'Ads & Promotions', icon: Megaphone },
    { id: 'settings', label: 'Store Settings', icon: Settings },
  ];

  const sectionLabel: Record<NavSection, string> = {
    dashboard: 'Dashboard',
    apps: 'All Applications',
    create: 'Add New Application',
    categories: 'Categories',
    featured: 'Featured Applications',
    ads: 'Ads & Promotions',
    settings: 'Store Settings',
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#090B12] text-[#F5F6FC] flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <Loader2 className="w-7 h-7 text-[#8B7CFF] animate-spin" />
          <p className="text-sm text-[#A3ADC0]">Checking Google session...</p>
        </div>
      </div>
    );
  }

  if (!authUser) {
    return (
      <div className="min-h-screen bg-[#090B12] text-[#F5F6FC] flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-[#141927] border border-[#252D40] rounded-2xl p-6 sm:p-8 shadow-2xl space-y-6">
          <div className="space-y-2 text-center">
            <img
              src="/assets/aistudio/file_00000000c6948207b835e35c1e30485f_c6c1cf99.png"
              alt="Nox Studio logo"
              className="w-12 h-12 rounded-xl object-cover border border-[#252D40] bg-black mx-auto"
            />
            <h1 className="font-display text-xl font-semibold text-[#F5F6FC]">
              Nox Studio Control
            </h1>
            <p className="text-sm text-[#A3ADC0]">
              Sign in with Google to manage applications, categories, and store releases.
            </p>
          </div>

          {authError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3 rounded-xl bg-[#FF647C]/10 border border-[#FF647C]/40 text-xs text-[#FF647C]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}

          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={authLoading}
            className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-white hover:bg-slate-100 active:scale-[0.99] text-[#0F172A] text-sm font-semibold flex items-center justify-center gap-3 transition-all disabled:opacity-60 cursor-pointer"
          >
            {authLoading ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#0F172A]" />
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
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
            <span>{authLoading ? 'Signing in...' : 'Sign in with Google'}</span>
          </button>

          <div className="pt-2 border-t border-[#252D40] flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={onNavigateStore}
              className="inline-flex items-center gap-1.5 text-[#A3ADC0] hover:text-[#F5F6FC] transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Nox Studio Store</span>
            </button>
            <span className="font-mono text-[#A3ADC0]/70">nox-2-a3244</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#090B12] text-[#F5F6FC] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-[260px] lg:flex-col lg:fixed lg:inset-y-0 bg-[#0E111B] border-r border-[#252D40]">
        <div className="h-16 px-5 flex items-center gap-2.5 border-b border-[#252D40]">
          <img
            src="/assets/aistudio/file_00000000c6948207b835e35c1e30485f_c6c1cf99.png"
            alt="Nox Studio logo"
            className="w-7 h-7 rounded-lg object-cover border border-[#252D40] bg-black shrink-0"
          />
          <span className="font-display text-base font-semibold tracking-tight text-[#F5F6FC] whitespace-nowrap">
            Nox Studio Control
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Primary">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#1B2232] text-[#F5F6FC]'
                    : 'text-[#A3ADC0] hover:text-[#F5F6FC] hover:bg-[#141927]'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#8B7CFF]' : ''}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#252D40] space-y-2.5">
          <div className="flex items-center gap-2.5 px-2 py-2 rounded-lg bg-[#141927] border border-[#252D40]">
            {getSafeDisplayImageUrl(authUser.photoURL) ? (
              <img
                src={getSafeDisplayImageUrl(authUser.photoURL) || undefined}
                alt={authUser.displayName || 'Admin'}
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-full object-cover shrink-0"
              />
            ) : (
              <div className="w-8 h-8 rounded-full bg-[#8B7CFF]/20 text-[#8B7CFF] flex items-center justify-center text-xs font-bold shrink-0">
                {(authUser.displayName || authUser.email || 'A').slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-[#F5F6FC] truncate">
                {authUser.displayName || 'Admin User'}
              </div>
              <div className="text-[11px] text-[#A3ADC0] truncate">
                {authUser.email || ''}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onNavigateStore}
            className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-[#F5F6FC] bg-[#141927] hover:bg-[#1B2232] border border-[#252D40] rounded-lg transition-colors cursor-pointer"
          >
            <span>Open Public Store</span>
            <ExternalLink className="w-3.5 h-3.5 text-[#8B7CFF]" />
          </button>

          <button
            type="button"
            onClick={handleSignOut}
            disabled={authLoading}
            className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-[#FF647C] bg-[#141927] hover:bg-[#FF647C]/10 border border-[#252D40] hover:border-[#FF647C]/40 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
          >
            <span>Sign out</span>
            <LogOut className="w-3.5 h-3.5" />
          </button>

          <div className="text-xs text-[#A3ADC0] font-mono px-1">nox-2-a3244</div>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#090B12]/80"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-[#0E111B] border-r border-[#252D40] flex flex-col z-10">
            <div className="h-16 px-5 flex items-center justify-between border-b border-[#252D40]">
              <div className="flex items-center gap-2.5 min-w-0">
                <img
                  src="/assets/aistudio/file_00000000c6948207b835e35c1e30485f_c6c1cf99.png"
                  alt="Nox Studio logo"
                  className="w-7 h-7 rounded-lg object-cover border border-[#252D40] bg-black shrink-0"
                />
                <span className="font-display text-base font-semibold text-[#F5F6FC] truncate">
                  Nox Studio Control
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation"
                className="p-2 text-[#A3ADC0] hover:text-[#F5F6FC]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors ${
                      active
                        ? 'bg-[#1B2232] text-[#F5F6FC]'
                        : 'text-[#A3ADC0] hover:text-[#F5F6FC] hover:bg-[#141927]'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#8B7CFF]' : ''}`} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-[#252D40] space-y-2.5">
              <div className="flex items-center gap-2.5 px-2 py-2 rounded-lg bg-[#141927] border border-[#252D40]">
                {getSafeDisplayImageUrl(authUser.photoURL) ? (
                  <img
                    src={getSafeDisplayImageUrl(authUser.photoURL) || undefined}
                    alt={authUser.displayName || 'Admin'}
                    referrerPolicy="no-referrer"
                    className="w-8 h-8 rounded-full object-cover shrink-0"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full bg-[#8B7CFF]/20 text-[#8B7CFF] flex items-center justify-center text-xs font-bold shrink-0">
                    {(authUser.displayName || authUser.email || 'A').slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-[#F5F6FC] truncate">
                    {authUser.displayName || 'Admin User'}
                  </div>
                  <div className="text-[11px] text-[#A3ADC0] truncate">
                    {authUser.email || ''}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  onNavigateStore();
                }}
                className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-[#F5F6FC] bg-[#141927] hover:bg-[#1B2232] border border-[#252D40] rounded-lg transition-colors cursor-pointer"
              >
                <span>Open Public Store</span>
                <ExternalLink className="w-3.5 h-3.5 text-[#8B7CFF]" />
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                disabled={authLoading}
                className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-[#FF647C] bg-[#141927] hover:bg-[#FF647C]/10 border border-[#252D40] hover:border-[#FF647C]/40 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
              >
                <span>Sign out</span>
                <LogOut className="w-3.5 h-3.5" />
              </button>
              <div className="text-xs text-[#A3ADC0] font-mono px-1">nox-2-a3244</div>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-[260px] flex flex-col min-w-0">
        <header className="h-16 px-4 sm:px-8 border-b border-[#252D40] bg-[#090B12] flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-2 text-[#A3ADC0] hover:text-[#F5F6FC] rounded-lg"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-[#A3ADC0] hidden sm:inline">Nox Studio Control</span>
              <span className="text-[#A3ADC0]/50 hidden sm:inline">/</span>
              <span className="font-semibold text-[#F5F6FC] truncate">
                {sectionLabel[section]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleSignOut}
              disabled={authLoading}
              aria-label="Sign out"
              className="px-2.5 sm:px-3 py-2 bg-[#141927] hover:bg-[#1B2232] border border-[#252D40] text-[#A3ADC0] hover:text-[#FF647C] text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign out</span>
            </button>

            <button
              type="button"
              onClick={openCreateModal}
              className="px-3.5 py-2 bg-[#8B7CFF] hover:bg-[#5E6BFF] text-[#090B12] text-xs sm:text-sm font-semibold rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>New Application</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto">
          {dataLoading && safeApps.length === 0 ? (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((n) => (
                  <div
                    key={n}
                    className="h-28 bg-[#141927] border border-[#252D40] rounded-xl p-5 animate-pulse"
                  />
                ))}
              </div>
              <div className="h-64 bg-[#141927] border border-[#252D40] rounded-xl animate-pulse" />
            </div>
          ) : section === 'dashboard' ? (
            <div className="space-y-8">
              {/* KPI Strip */}
              <section aria-label="Store statistics" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="bg-[#141927] border border-[#252D40] rounded-xl p-5 space-y-2">
                  <div className="text-xs font-medium text-[#A3ADC0]">Total Applications</div>
                  <div className="text-3xl font-semibold font-mono tabular-nums text-[#F5F6FC]">
                    {stats.total}
                  </div>
                </div>
                <div className="bg-[#141927] border border-[#252D40] rounded-xl p-5 space-y-2">
                  <div className="text-xs font-medium text-[#A3ADC0]">Published Applications</div>
                  <div className="text-3xl font-semibold font-mono tabular-nums text-[#40D9A0]">
                    {stats.published}
                  </div>
                </div>
                <div className="bg-[#141927] border border-[#252D40] rounded-xl p-5 space-y-2">
                  <div className="text-xs font-medium text-[#A3ADC0]">Draft Applications</div>
                  <div className="text-3xl font-semibold font-mono tabular-nums text-[#F5F6FC]">
                    {stats.drafts}
                  </div>
                </div>
                <div className="bg-[#141927] border border-[#252D40] rounded-xl p-5 space-y-2">
                  <div className="text-xs font-medium text-[#A3ADC0]">Featured Applications</div>
                  <div className="text-3xl font-semibold font-mono tabular-nums text-[#8B7CFF]">
                    {stats.featured}
                  </div>
                </div>
              </section>

              {/* Recently Updated Applications */}
              <section className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-semibold text-[#F5F6FC]">
                      Recently Updated Applications
                    </h2>
                    <p className="text-xs text-[#A3ADC0]">
                      Latest edits and publication changes across Nox Studio Store.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSection('apps')}
                    className="text-xs font-medium text-[#8B7CFF] hover:text-[#5E6BFF] whitespace-nowrap cursor-pointer"
                  >
                    View All Applications
                  </button>
                </div>

                <div className="bg-[#141927] border border-[#252D40] rounded-xl overflow-hidden">
                  {stats.recent.length === 0 ? (
                    <div className="p-10 text-center space-y-3">
                      <p className="text-sm font-medium text-[#F5F6FC]">No applications yet</p>
                      <p className="text-sm text-[#A3ADC0] max-w-md mx-auto">
                        Create your first application to publish it to Nox Studio Store.
                      </p>
                      <button
                        type="button"
                        onClick={openCreateModal}
                        className="mt-2 px-4 py-2 bg-[#8B7CFF] hover:bg-[#5E6BFF] text-[#090B12] text-sm font-semibold rounded-lg cursor-pointer"
                      >
                        Add New Application
                      </button>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-[#252D40] bg-[#0E111B] text-xs font-medium text-[#A3ADC0]">
                            <th className="py-3 px-4">Application</th>
                            <th className="py-3 px-4">Category</th>
                            <th className="py-3 px-4">Version</th>
                            <th className="py-3 px-4">Status</th>
                            <th className="py-3 px-4">Updated</th>
                            <th className="py-3 px-4 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#252D40] text-sm">
                          {stats.recent.map((app) => (
                            <tr key={app.id} className="hover:bg-[#1B2232]/50 transition-colors">
                              <td className="py-3 px-4">
                                <div className="flex items-center gap-3">
                                  <div className="w-8 h-8 rounded-lg bg-[#0E111B] border border-[#252D40] overflow-hidden shrink-0 flex items-center justify-center">
                                    {getSafeDisplayImageUrl(app.iconUrl) ? (
                                      <img
                                        src={getSafeDisplayImageUrl(app.iconUrl) || undefined}
                                        alt={app.name}
                                        referrerPolicy="no-referrer"
                                        className="w-full h-full object-cover"
                                      />
                                    ) : (
                                      <span className="text-xs font-semibold text-[#8B7CFF]">
                                        {(app.name || 'NA').slice(0, 2).toUpperCase()}
                                      </span>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingApp(app);
                                      setFormModalOpen(true);
                                    }}
                                    className="font-medium text-[#F5F6FC] hover:text-[#8B7CFF] truncate max-w-[200px] text-left cursor-pointer transition-colors"
                                  >
                                    {app.name}
                                  </button>
                                </div>
                              </td>
                              <td className="py-3 px-4 text-[#A3ADC0] whitespace-nowrap">
                                {app.category}
                              </td>
                              <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#F5F6FC] whitespace-nowrap">
                                <span>v{app.version}</span>
                                {Array.isArray(app.versions) && app.versions.length > 0 && (
                                  <span className="ml-1.5 text-[11px] text-[#A3ADC0]">
                                    (+{app.versions.length})
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-4 whitespace-nowrap">
                                <span
                                  className={`text-xs font-medium ${
                                    app.status === 'published'
                                      ? 'text-[#40D9A0]'
                                      : 'text-[#A3ADC0]'
                                  }`}
                                >
                                  {app.status === 'published' ? 'Published' : 'Draft'}
                                </span>
                              </td>
                              <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#A3ADC0] whitespace-nowrap">
                                {new Date(app.updatedAt).toLocaleDateString()}
                              </td>
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setVersioningApp(app)}
                                    aria-label={`Add new version to ${app.name}`}
                                    className="px-2.5 py-1.5 text-xs font-medium text-[#8B7CFF] bg-[#8B7CFF]/10 hover:bg-[#8B7CFF]/20 border border-[#8B7CFF]/30 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                                  >
                                    <GitBranch className="w-3.5 h-3.5" />
                                    <span>New Version</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPreviewApp(app)}
                                    aria-label={`Preview ${app.name}`}
                                    className="p-2 text-[#A3ADC0] hover:text-[#F5F6FC] hover:bg-[#1B2232] rounded-lg cursor-pointer"
                                  >
                                    <Eye className="w-4 h-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingApp(app);
                                      setFormModalOpen(true);
                                    }}
                                    aria-label={`Edit ${app.name}`}
                                    className="px-2.5 py-1.5 text-xs font-medium text-[#F5F6FC] bg-[#1B2232] hover:bg-[#252D40] border border-[#252D40] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                    <span>Edit</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDeletingApp(app)}
                                    aria-label={`Delete ${app.name}`}
                                    className="p-2 text-[#A3ADC0] hover:text-[#FF647C] hover:bg-[#FF647C]/10 rounded-lg cursor-pointer"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </section>
            </div>
          ) : section === 'apps' ? (
            <AppsTableView
              title="All Applications"
              subtitle="Manage drafts, live store listings, versions, and featured placement."
              apps={safeApps}
              categories={safeCategories}
              onCreateNew={openCreateModal}
              onEdit={(app) => {
                setEditingApp(app);
                setFormModalOpen(true);
              }}
              onAddVersion={(app) => setVersioningApp(app)}
              onPreview={setPreviewApp}
              onDelete={setDeletingApp}
              onToggleStatus={handleToggleStatus}
              onToggleFeatured={handleToggleFeatured}
            />
          ) : section === 'featured' ? (
            <AppsTableView
              title="Featured Applications"
              subtitle="Applications promoted in the featured showcase on Nox Studio Store."
              apps={safeApps}
              categories={safeCategories}
              featuredOnly
              onCreateNew={openCreateModal}
              onEdit={(app) => {
                setEditingApp(app);
                setFormModalOpen(true);
              }}
              onAddVersion={(app) => setVersioningApp(app)}
              onPreview={setPreviewApp}
              onDelete={setDeletingApp}
              onToggleStatus={handleToggleStatus}
              onToggleFeatured={handleToggleFeatured}
            />
          ) : section === 'categories' ? (
            <CategoriesView
              categories={safeCategories}
              apps={safeApps}
              onRefresh={loadWorkspaceData}
              onNotify={notify}
            />
          ) : section === 'ads' ? (
            <AdsView onNotify={notify} />
          ) : (
            <SettingsView
              settings={settings}
              onSaved={setSettings}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* Modals */}
      <AppFormModal
        open={formModalOpen}
        editingApp={editingApp}
        categories={safeCategories}
        onClose={() => {
          setFormModalOpen(false);
          setEditingApp(null);
        }}
        onSave={handleSaveApp}
        onDelete={setDeletingApp}
      />

      <AddVersionModal
        app={versioningApp}
        onClose={() => setVersioningApp(null)}
        onSaveVersion={handleAddVersion}
      />

      <AppPreviewModal
        app={previewApp}
        onClose={() => setPreviewApp(null)}
        onEdit={(app) => {
          setEditingApp(app);
          setFormModalOpen(true);
        }}
      />

      <ConfirmModal
        open={Boolean(deletingApp)}
        title={`Delete "${deletingApp?.name}"?`}
        description="This permanently removes the application document from Firestore. Published listings will immediately disappear from Nox Studio Store."
        onCancel={() => setDeletingApp(null)}
        onConfirm={handleDeleteApp}
      />

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 flex items-center gap-2.5 px-4 py-3 rounded-xl border text-sm font-medium bg-[#1B2232] ${
            toast.type === 'error'
              ? 'border-[#FF647C]/50 text-[#FF647C]'
              : 'border-[#40D9A0]/50 text-[#40D9A0]'
          }`}
        >
          {toast.type === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span className="text-[#F5F6FC]">{toast.message}</span>
        </div>
      )}
    </div>
  );
}

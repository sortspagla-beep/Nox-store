import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Loader2,
  Share2,
  X,
} from 'lucide-react';
import { getSafeDisplayImageUrl, getSafeHttpUrl } from '../lib/urlSafety';
import type { StudioApp } from '../types';

interface StoreAppDetailPageProps {
  app: StudioApp;
  ctaLabel?: string;
  onBack: () => void;
  onShare: (app: StudioApp) => void;
}

const DIRECT_FILE_EXTENSIONS = [
  '.apk',
  '.aab',
  '.xapk',
  '.ipa',
  '.zip',
  '.exe',
  '.msi',
  '.dmg',
  '.pkg',
  '.deb',
  '.rpm',
  '.appimage',
  '.tar.gz',
  '.7z',
];

const STORE_HOSTS = new Set([
  'play.google.com',
  'apps.apple.com',
  'itunes.apple.com',
  'f-droid.org',
  'galaxystore.samsung.com',
  'apps.microsoft.com',
]);

function normalizeDirectDownloadUrlClient(rawUrl: string): {
  kind: 'store' | 'direct' | 'proxy';
  url: string;
} | null {
  const safeUrl = getSafeHttpUrl(rawUrl);
  if (!safeUrl) return null;

  try {
    const u = new URL(safeUrl);
    const host = u.hostname.toLowerCase();
    const pathname = u.pathname.toLowerCase();

    if (STORE_HOSTS.has(host)) {
      return { kind: 'store', url: safeUrl };
    }

    if (host === 'drive.google.com') {
      const fileMatch = u.pathname.match(/\/file\/d\/([^/]+)/);
      const id = fileMatch?.[1] || u.searchParams.get('id');
      if (id) {
        return {
          kind: 'direct',
          url: `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`,
        };
      }
      return { kind: 'direct', url: safeUrl };
    }

    if (host === 'drive.usercontent.google.com') {
      if (!u.searchParams.has('export')) u.searchParams.set('export', 'download');
      if (!u.searchParams.has('confirm')) u.searchParams.set('confirm', 't');
      return { kind: 'direct', url: u.toString() };
    }

    if (host === 'www.dropbox.com' || host === 'dropbox.com' || host === 'dl.dropboxusercontent.com') {
      u.searchParams.set('dl', '1');
      return { kind: 'direct', url: u.toString() };
    }

    if (host === 'github.com' || host === 'www.github.com') {
      const blobMatch = u.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
      if (blobMatch) {
        return {
          kind: 'direct',
          url: `https://github.com/${blobMatch[1]}/${blobMatch[2]}/raw/${blobMatch[3]}`,
        };
      }
      if (/^\/[^/]+\/[^/]+\/(?:releases\/download|raw)\//.test(u.pathname)) {
        return { kind: 'direct', url: safeUrl };
      }
    }

    if (
      host === 'objects.githubusercontent.com' ||
      host === 'raw.githubusercontent.com' ||
      host === 'release-assets.githubusercontent.com'
    ) {
      return { kind: 'direct', url: safeUrl };
    }

    if (DIRECT_FILE_EXTENSIONS.some((ext) => pathname.endsWith(ext))) {
      return { kind: 'direct', url: safeUrl };
    }

    return { kind: 'proxy', url: safeUrl };
  } catch {
    return null;
  }
}

function triggerAnchorDownload(url: string, options?: { filename?: string; newTab?: boolean }): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  if (options?.newTab) {
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
  }
  if (options?.filename) {
    anchor.download = options.filename;
  }
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

export function StoreAppDetailPage({
  app,
  ctaLabel = 'Download',
  onBack,
  onShare,
}: StoreAppDetailPageProps) {
  const [iconFailed, setIconFailed] = useState(false);
  const [failedShots, setFailedShots] = useState<Record<number, boolean>>({});
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadFeedback, setDownloadFeedback] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<{ message: string; fallbackUrl?: string } | null>(null);

  const iconSrc = getSafeDisplayImageUrl(app.iconUrl);
  const latestClassified = normalizeDirectDownloadUrlClient(app.externalUrl);
  const screenshots = Array.isArray(app.screenshots)
    ? app.screenshots
        .map((src) => getSafeDisplayImageUrl(src))
        .filter((src): src is string => Boolean(src))
    : [];

  useEffect(() => {
    setIconFailed(false);
    setFailedShots({});
    setLightboxIndex(null);
    setDownloadingKey(null);
    setDownloadFeedback(null);
    setDownloadError(null);
  }, [app.id, app.iconUrl, app.screenshots]);

  useEffect(() => {
    if (!downloadFeedback) return;
    const t = setTimeout(() => setDownloadFeedback(null), 4000);
    return () => clearTimeout(t);
  }, [downloadFeedback]);

  async function handleProxyDownload(rawUrl: string, nameHint: string, key: string) {
    const classified = normalizeDirectDownloadUrlClient(rawUrl);
    if (!classified) {
      setDownloadError({ message: 'Download link is unavailable or invalid.' });
      setDownloadFeedback('Download link is unavailable.');
      return;
    }

    if (classified.kind === 'store') {
      setDownloadError(null);
      triggerAnchorDownload(classified.url, { newTab: true });
      setDownloadFeedback('Opening store listing...');
      return;
    }
    // Direct file links (GitHub release/raw, Drive, Dropbox, .apk etc.) also go
    // through our own /api/download proxy so the download starts from this site
    // and github.com (or any host page) never opens.

    setDownloadingKey(key);
    setDownloadFeedback(null);
    setDownloadError(null);
    try {
      const res = await fetch(
        `/api/download/prepare?url=${encodeURIComponent(classified.url)}&name=${encodeURIComponent(nameHint)}`,
        { headers: { Accept: 'application/json' } }
      );
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        setDownloadError({
          message: 'Direct download server is unavailable here. Use the link below to open the download page directly.',
          fallbackUrl: classified.url,
        });
        return;
      }

      const data = (await res.json().catch(() => null)) as {
        downloadable?: boolean;
        mode?: 'proxy' | 'direct' | 'unavailable';
        proxyUrl?: string;
        directUrl?: string;
        filename?: string;
        error?: string;
      } | null;

      if (
        res.ok &&
        data?.mode === 'proxy' &&
        typeof data.proxyUrl === 'string' &&
        data.proxyUrl.startsWith('/api/download?')
      ) {
        triggerAnchorDownload(data.proxyUrl, { filename: data.filename });
        setDownloadFeedback(
          data.filename ? `Downloading ${data.filename}...` : 'Download started.'
        );
        return;
      }

      const safeDirect = getSafeHttpUrl(data?.directUrl);
      if (res.ok && data?.mode === 'direct' && safeDirect) {
        triggerAnchorDownload(safeDirect, { newTab: true, filename: data.filename });
        setDownloadFeedback(
          data.filename ? `Downloading ${data.filename}...` : 'Starting download...'
        );
        return;
      }

      if (res.status === 400) {
        setDownloadError({
          message: data?.error || 'This download link is invalid or blocked.',
        });
        return;
      }

      setDownloadError({
        message: data?.error || 'Could not start an automatic file download from this link.',
        fallbackUrl: classified.url,
      });
    } catch {
      setDownloadError({
        message: 'Unable to reach the download server right now. You can open the download link directly below.',
        fallbackUrl: classified.url,
      });
    } finally {
      setDownloadingKey(null);
    }
  }

  return (
    <div className="min-h-screen bg-white text-[#0F172A] flex flex-col">
      {/* Full-Page Sticky Header */}
      <header className="sticky top-0 z-40 bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] text-white shadow-sm">
        <div className="max-w-5xl mx-auto h-14 px-2 sm:px-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to Nox Studio Store"
            className="min-h-[44px] px-2.5 flex items-center gap-1.5 text-sm font-semibold rounded-full hover:bg-white/15 active:bg-white/25 transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Back</span>
          </button>

          <h1 className="font-display text-sm sm:text-base font-bold truncate px-2">
            {app.name}
          </h1>

          <button
            type="button"
            onClick={() => onShare(app)}
            aria-label={`Share ${app.name}`}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-white/15 active:bg-white/25 transition-colors cursor-pointer shrink-0"
          >
            <Share2 className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Full-Page Content */}
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-8">
        {/* Hero Info Block */}
        <section className="flex flex-col sm:flex-row sm:items-start gap-5 sm:gap-6">
          <div className="flex items-start gap-4 sm:gap-6 flex-1 min-w-0">
            <div className="w-22 h-22 sm:w-28 sm:h-28 rounded-[22px] bg-[#F5F0FF] border border-[#E9D8FD] overflow-hidden shrink-0 flex items-center justify-center shadow-xs">
              {iconSrc && !iconFailed ? (
                <img
                  src={iconSrc}
                  alt={app.name}
                  referrerPolicy="no-referrer"
                  onError={() => setIconFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-2xl font-bold text-[#7D2AE8]">
                  {(app.name || 'NX').slice(0, 2).toUpperCase()}
                </span>
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-2">
              {app.featured && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-semibold bg-[#ECFEFF] text-[#0891B2] border border-[#A5F3FC]">
                    Featured
                  </span>
                </div>
              )}

              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#0F172A] leading-tight break-words">
                {app.name}
              </h2>

              <p className="text-sm sm:text-base text-[#475569] leading-relaxed">
                {app.shortDescription}
              </p>
            </div>
          </div>
        </section>

        {/* Action Buttons */}
        <section className="space-y-3">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            {!latestClassified ? (
              <button
                type="button"
                onClick={() => {
                  setDownloadError({ message: 'Download link is unavailable.' });
                  setDownloadFeedback('Download link is unavailable.');
                }}
                className="flex-1 sm:flex-initial sm:min-w-[240px] min-h-[48px] px-6 py-3 bg-[#E2E8F0] text-[#64748B] text-sm sm:text-base font-semibold rounded-full flex items-center justify-center gap-2.5 whitespace-nowrap cursor-not-allowed"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>{ctaLabel || 'Download'}</span>
              </button>
            ) : latestClassified.kind === 'store' || latestClassified.kind === 'direct' ? (
              <a
                href={latestClassified.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 sm:flex-initial sm:min-w-[240px] min-h-[48px] px-6 py-3 bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] hover:opacity-95 active:scale-[0.99] text-white text-sm sm:text-base font-semibold rounded-full transition-all flex items-center justify-center gap-2.5 whitespace-nowrap shadow-sm cursor-pointer"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>{ctaLabel || 'Download'}</span>
              </a>
            ) : (
              <button
                type="button"
                disabled={downloadingKey !== null}
                onClick={() =>
                  void handleProxyDownload(
                    app.externalUrl,
                    `${app.slug || app.name || 'app'}-v${app.version || '1.0.0'}`,
                    'latest'
                  )
                }
                className="flex-1 sm:flex-initial sm:min-w-[240px] min-h-[48px] px-6 py-3 bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] hover:opacity-95 active:scale-[0.99] text-white text-sm sm:text-base font-semibold rounded-full transition-all flex items-center justify-center gap-2.5 whitespace-nowrap shadow-sm cursor-pointer disabled:opacity-70"
              >
                {downloadingKey === 'latest' ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                ) : (
                  <Download className="w-4 h-4 shrink-0" />
                )}
                <span>
                  {downloadingKey === 'latest'
                    ? 'Preparing download...'
                    : ctaLabel || 'Download'}
                </span>
              </button>
            )}
          </div>

          {downloadError && (
            <div
              role="alert"
              className="flex items-start justify-between gap-3 p-3.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-xs sm:text-sm text-[#991B1B]"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
                <div className="space-y-2 min-w-0">
                  <p>{downloadError.message}</p>
                  {downloadError.fallbackUrl && (
                    <a
                      href={downloadError.fallbackUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 font-semibold text-[#7D2AE8] hover:underline"
                    >
                      <span>Open download link</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDownloadError(null)}
                aria-label="Dismiss download error"
                className="p-1 text-[#991B1B]/70 hover:text-[#991B1B] cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </section>

        {/* App Metadata Strip (Latest Version & Updated Date) */}
        <section
          aria-label="Application details"
          className="grid grid-cols-2 gap-3"
        >
          <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-[#EAECF0]">
            <div className="text-[11px] font-medium text-[#64748B] uppercase tracking-wide">
              Latest Version
            </div>
            <div className="mt-1 text-sm font-bold font-mono tabular-nums text-[#0F172A]">
              v{app.version || '1.0.0'}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-[#EAECF0]">
            <div className="text-[11px] font-medium text-[#64748B] uppercase tracking-wide">
              Updated
            </div>
            <div className="mt-1 text-sm font-bold text-[#0F172A]">
              {app.updatedAt ? new Date(app.updatedAt).toLocaleDateString() : 'Recently'}
            </div>
          </div>
        </section>

        {/* Screenshots Gallery */}
        {screenshots.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base sm:text-lg font-bold text-[#0F172A]">
                Screenshots
              </h3>
              <span className="text-xs text-[#64748B]">
                {screenshots.length} {screenshots.length === 1 ? 'image' : 'images'}
              </span>
            </div>

            <div className="flex gap-3.5 overflow-x-auto pb-2 snap-x">
              {screenshots.map((src, idx) => (
                <button
                  key={`${src}-${idx}`}
                  type="button"
                  onClick={() => {
                    if (!failedShots[idx]) setLightboxIndex(idx);
                  }}
                  className="w-72 sm:w-88 aspect-video shrink-0 snap-start rounded-2xl overflow-hidden bg-[#F8FAFC] border border-[#EAECF0] hover:border-[#7D2AE8]/50 transition-colors cursor-pointer flex items-center justify-center"
                >
                  {!failedShots[idx] ? (
                    <img
                      src={src}
                      alt={`${app.name} screenshot ${idx + 1}`}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setFailedShots((prev) => ({ ...prev, [idx]: true }))
                      }
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="text-xs text-[#64748B] px-4 text-center">
                      Screenshot unavailable
                    </span>
                  )}
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Other Versions (Above Description) */}
        {Array.isArray(app.versions) && app.versions.length > 0 && (
          <section className="space-y-3 pt-5 border-t border-[#EAECF0]">
            <div className="flex items-center justify-between">
              <h3 className="text-base sm:text-lg font-bold text-[#0F172A]">
                Other Versions
              </h3>
              <span className="text-xs text-[#64748B]">
                {app.versions.length} {app.versions.length === 1 ? 'release' : 'releases'}
              </span>
            </div>

            <div className="bg-white border border-[#EAECF0] rounded-2xl divide-y divide-[#EAECF0] overflow-hidden">
              {app.versions.map((ver, idx) => {
                const verClassified = normalizeDirectDownloadUrlClient(ver.externalUrl);
                const verKey = ver.id || `ver-${idx}`;
                return (
                  <div
                    key={ver.id || `${ver.version}-${idx}`}
                    className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#F8FAFC] transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold font-mono tabular-nums text-[#0F172A]">
                          v{ver.version}
                        </span>
                        <span className="text-xs text-[#64748B]">
                          {ver.releasedAt
                            ? new Date(ver.releasedAt).toLocaleDateString()
                            : ''}
                        </span>
                      </div>
                      {ver.releaseNotes && (
                        <p className="text-xs text-[#475569] mt-0.5 line-clamp-2">
                          {ver.releaseNotes}
                        </p>
                      )}
                    </div>

                    {!verClassified ? (
                      <button
                        type="button"
                        onClick={() => {
                          setDownloadError({ message: 'Download link is unavailable.' });
                          setDownloadFeedback('Download link is unavailable.');
                        }}
                        className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#F1F5F9] text-[#94A3B8] text-xs font-semibold whitespace-nowrap cursor-not-allowed"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download</span>
                      </button>
                    ) : verClassified.kind === 'store' || verClassified.kind === 'direct' ? (
                      <a
                        href={verClassified.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#F5F0FF] hover:bg-[#EDE9FE] text-[#7D2AE8] text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download</span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled={downloadingKey !== null}
                        onClick={() =>
                          void handleProxyDownload(
                            ver.externalUrl,
                            `${app.slug || app.name || 'app'}-v${ver.version}`,
                            verKey
                          )
                        }
                        className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#F5F0FF] hover:bg-[#EDE9FE] text-[#7D2AE8] text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                      >
                        {downloadingKey === verKey ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>{downloadingKey === verKey ? 'Preparing...' : 'Download'}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Full Description */}
        <section className="space-y-3 pt-5 border-t border-[#EAECF0]">
          <h3 className="text-base sm:text-lg font-bold text-[#0F172A]">
            About this app
          </h3>
          {app.latestReleaseNotes && (
            <div className="p-3.5 rounded-xl bg-[#F5F0FF]/60 border border-[#E9D8FD] text-xs sm:text-sm text-[#334155]">
              <span className="font-semibold text-[#7D2AE8] font-mono mr-1.5">
                v{app.version}:
              </span>
              <span>{app.latestReleaseNotes}</span>
            </div>
          )}
          <div className="text-sm sm:text-base text-[#334155] whitespace-pre-line leading-relaxed">
            {app.fullDescription}
          </div>
        </section>
      </main>

      {/* Fullscreen Screenshot Lightbox */}
      {lightboxIndex !== null && screenshots[lightboxIndex] && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxIndex(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxIndex(null)}
            aria-label="Close screenshot viewer"
            className="absolute top-4 right-4 w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>

          {screenshots.length > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxIndex((prev) =>
                  prev === null ? 0 : (prev - 1 + screenshots.length) % screenshots.length
                );
              }}
              aria-label="Previous screenshot"
              className="absolute left-3 sm:left-6 w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
            >
              <ChevronLeft className="w-6 h-6" />
            </button>
          )}

          <img
            src={screenshots[lightboxIndex]}
            alt={`${app.name} screenshot ${lightboxIndex + 1}`}
            referrerPolicy="no-referrer"
            onClick={(e) => e.stopPropagation()}
            className="max-w-full max-h-[85vh] object-contain rounded-xl"
          />

          {screenshots.length > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxIndex((prev) =>
                  prev === null ? 0 : (prev + 1) % screenshots.length
                );
              }}
              aria-label="Next screenshot"
              className="absolute right-3 sm:right-6 w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
            >
              <ChevronRight className="w-6 h-6" />
            </button>
          )}
        </div>
      )}

      {downloadFeedback && (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#0F172A] text-white text-xs font-medium shadow-lg whitespace-nowrap max-w-[90vw] truncate"
        >
          {downloadFeedback}
        </div>
      )}
    </div>
  );
}

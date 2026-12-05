import React from 'react';
import { X, ExternalLink } from 'lucide-react';
import { getSafeDisplayImageUrl, getSafeHttpUrl } from '../lib/urlSafety';
import type { StudioApp } from '../types';

interface AppPreviewModalProps {
  app: StudioApp | null;
  onClose: () => void;
  onEdit: (app: StudioApp) => void;
}

export function AppPreviewModal({ app, onClose, onEdit }: AppPreviewModalProps) {
  if (!app) return null;

  const safeIconUrl = getSafeDisplayImageUrl(app.iconUrl);
  const safeExternalUrl = getSafeHttpUrl(app.externalUrl);
  const safeScreenshots = Array.isArray(app.screenshots)
    ? app.screenshots
        .map((src) => getSafeDisplayImageUrl(src))
        .filter((src): src is string => Boolean(src))
    : [];

  return (
    <div
      className="fixed inset-0 z-50 bg-[#090B12]/80 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="preview-modal-title"
    >
      <div className="w-full max-w-2xl bg-[#141927] border border-[#252D40] rounded-xl my-8 overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#252D40] bg-[#0E111B]">
          <h2 id="preview-modal-title" className="text-base font-semibold text-[#F5F6FC]">
            Store Listing Preview
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="p-2 text-[#A3ADC0] hover:text-[#F5F6FC] rounded-lg hover:bg-[#1B2232] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-6 max-h-[75vh] overflow-y-auto">
          <div className="flex items-start gap-4">
            <div className="w-16 h-16 rounded-xl bg-[#0E111B] border border-[#252D40] overflow-hidden shrink-0 flex items-center justify-center">
              {safeIconUrl ? (
                <img
                  src={safeIconUrl}
                  alt={app.name}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-lg font-semibold text-[#8B7CFF]">
                  {app.name.slice(0, 2).toUpperCase()}
                </span>
              )}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#A3ADC0] mb-1">
                <span>{app.category}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">v{app.version}</span>
                <span aria-hidden="true">·</span>
                <span className={app.status === 'published' ? 'text-[#40D9A0]' : 'text-[#A3ADC0]'}>
                  {app.status === 'published' ? 'Published' : 'Draft'}
                </span>
                {app.featured && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#8B7CFF]">Featured</span>
                  </>
                )}
              </div>
              <h3 className="text-xl font-semibold text-[#F5F6FC] truncate">{app.name}</h3>
              <p className="text-sm text-[#A3ADC0] mt-1">{app.shortDescription}</p>
            </div>
          </div>

          {safeScreenshots.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-xs font-medium text-[#A3ADC0]">Screenshots</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {safeScreenshots.map((src, idx) => (
                  <div
                    key={`${src}-${idx}`}
                    className="aspect-video bg-[#0E111B] border border-[#252D40] rounded-lg overflow-hidden"
                  >
                    <img
                      src={src}
                      alt={`${app.name} screenshot ${idx + 1}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <h4 className="text-xs font-medium text-[#A3ADC0]">Description</h4>
            <p className="text-sm text-[#F5F6FC]/90 whitespace-pre-line leading-relaxed">
              {app.fullDescription}
            </p>
          </div>

          <div className="pt-4 border-t border-[#252D40] flex flex-wrap items-center justify-between gap-3 text-xs text-[#A3ADC0]">
            <div className="font-mono truncate max-w-sm">/{app.slug}</div>
            <div className="flex items-center gap-3">
              {safeExternalUrl ? (
                <a
                  href={safeExternalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-[#8B7CFF] hover:text-[#5E6BFF] font-medium"
                >
                  <span>Open Target URL</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              ) : (
                <span className="text-[#A3ADC0]/60">Target URL unavailable</span>
              )}
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEdit(app);
                }}
                className="px-3.5 py-2 bg-[#1B2232] hover:bg-[#252D40] border border-[#252D40] text-xs font-medium text-[#F5F6FC] rounded-lg cursor-pointer"
              >
                Edit Application
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

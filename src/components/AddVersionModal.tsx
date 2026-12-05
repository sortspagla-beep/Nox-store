import React, { useEffect, useState } from 'react';
import { X, Loader2, GitBranch } from 'lucide-react';
import { getSafeHttpUrl } from '../lib/urlSafety';
import type { StudioApp } from '../types';

interface AddVersionModalProps {
  app: StudioApp | null;
  onClose: () => void;
  onSaveVersion: (
    appId: string,
    payload: { version: string; externalUrl: string; releaseNotes?: string }
  ) => Promise<void>;
}

function suggestNextVersion(current: string): string {
  const parts = current.trim().split('.');
  if (parts.length >= 2) {
    const last = Number(parts[parts.length - 1]);
    if (Number.isInteger(last) && last >= 0) {
      parts[parts.length - 1] = String(last + 1);
      return parts.join('.');
    }
  }
  return '';
}

export function AddVersionModal({ app, onClose, onSaveVersion }: AddVersionModalProps) {
  const [version, setVersion] = useState('');
  const [externalUrl, setExternalUrl] = useState('');
  const [releaseNotes, setReleaseNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!app) return;
    setVersion(suggestNextVersion(app.version));
    setExternalUrl('');
    setReleaseNotes('');
    setError(null);
  }, [app]);

  if (!app) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!app) return;

    const trimmedVersion = version.trim();
    const trimmedUrl = externalUrl.trim();
    const trimmedNotes = releaseNotes.trim();

    if (!trimmedVersion || trimmedVersion.length > 32) {
      setError('New version number is required (max 32 characters).');
      return;
    }

    if (
      trimmedVersion.toLowerCase() === app.version.toLowerCase() ||
      (app.versions || []).some((v) => v.version.toLowerCase() === trimmedVersion.toLowerCase())
    ) {
      setError(`Version v${trimmedVersion} already exists for "${app.name}".`);
      return;
    }

    const safeExternalUrl = getSafeHttpUrl(trimmedUrl);
    if (!safeExternalUrl) {
      setError('Please enter a valid https:// or http:// download URL.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onSaveVersion(app.id, {
        version: trimmedVersion,
        externalUrl: trimmedUrl,
        ...(trimmedNotes ? { releaseNotes: trimmedNotes } : {}),
      });
      onClose();
    } catch (err) {
      setError((err as Error).message || 'Failed to publish new version.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-[#090B12]/80 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-version-modal-title"
    >
      <div className="w-full max-w-lg bg-[#141927] border border-[#252D40] rounded-xl my-8 overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#252D40] bg-[#0E111B]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[#8B7CFF]/15 border border-[#8B7CFF]/30 text-[#8B7CFF] flex items-center justify-center shrink-0">
              <GitBranch className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 id="add-version-modal-title" className="text-base font-semibold text-[#F5F6FC] truncate">
                Add New Version — {app.name}
              </h2>
              <p className="text-xs text-[#A3ADC0]">
                Current latest: <span className="font-mono text-[#F5F6FC]">v{app.version}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 text-[#A3ADC0] hover:text-[#F5F6FC] rounded-lg hover:bg-[#1B2232] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="rounded-lg bg-[#0E111B] border border-[#252D40] px-3.5 py-2.5 text-xs text-[#A3ADC0]">
            This version becomes the active latest download on Nox Studio Store, and{' '}
            <span className="font-mono text-[#F5F6FC]">v{app.version}</span> moves into{' '}
            <span className="text-[#F5F6FC] font-medium">Other Versions</span>.
          </div>

          <div>
            <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
              New Version Number <span className="text-[#FF647C]">*</span>
            </label>
            <input
              type="text"
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              placeholder="1.1.0"
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm font-mono text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
              New Download / Access URL <span className="text-[#FF647C]">*</span>
            </label>
            <input
              type="url"
              value={externalUrl}
              onChange={(e) => setExternalUrl(e.target.value)}
              placeholder="https://releases.noxstudio.app/app-v1.1.0.apk"
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
              Release Notes (Optional)
            </label>
            <textarea
              rows={3}
              maxLength={1000}
              value={releaseNotes}
              onChange={(e) => setReleaseNotes(e.target.value)}
              placeholder="Bug fixes, performance improvements, or new features..."
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF] resize-y"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="bg-[#FF647C]/10 border border-[#FF647C]/40 text-[#FF647C] text-sm rounded-lg px-3.5 py-2.5"
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#252D40]">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-[#A3ADC0] hover:text-[#F5F6FC] bg-[#1B2232] border border-[#252D40] rounded-lg transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-sm font-semibold text-[#090B12] bg-[#8B7CFF] hover:bg-[#5E6BFF] rounded-lg transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Publish New Version</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

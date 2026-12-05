import React, { useEffect, useMemo, useState } from 'react';
import { X, Loader2, Plus, Trash2 } from 'lucide-react';
import type { AppVersion, Category, StudioApp } from '../types';
import { SingleImageUploader, MultiScreenshotUploader } from './ImageUploader';
import type { AppPayload } from '../lib/api';
import { getSafeDisplayImageUrl, getSafeHttpUrl } from '../lib/urlSafety';

interface AppFormModalProps {
  open: boolean;
  editingApp: StudioApp | null;
  categories: Category[];
  onClose: () => void;
  onSave: (payload: AppPayload, existingId?: string) => Promise<void>;
  onDelete?: (app: StudioApp) => void;
}

function toSlug(val: string): string {
  return val
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function AppFormModal({
  open,
  editingApp,
  categories = [],
  onClose,
  onSave,
  onDelete,
}: AppFormModalProps) {
  const safeCategories = useMemo(
    () => (Array.isArray(categories) ? categories : []),
    [categories]
  );
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [iconUrl, setIconUrl] = useState('');
  const [shortDescription, setShortDescription] = useState('');
  const [fullDescription, setFullDescription] = useState('');
  const [category, setCategory] = useState('');
  const [screenshots, setScreenshots] = useState<string[]>([]);
  const [externalUrl, setExternalUrl] = useState('');
  const [version, setVersion] = useState('1.0.0');
  const [latestReleaseNotes, setLatestReleaseNotes] = useState('');
  const [versions, setVersions] = useState<AppVersion[]>([]);
  const [featured, setFeatured] = useState(false);
  const [status, setStatus] = useState<'draft' | 'published'>('draft');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (editingApp) {
      setName(editingApp.name);
      setSlug(editingApp.slug);
      setSlugEdited(true);
      setIconUrl(editingApp.iconUrl);
      setShortDescription(editingApp.shortDescription);
      setFullDescription(editingApp.fullDescription);
      setCategory(editingApp.category);
      setScreenshots(editingApp.screenshots || []);
      setExternalUrl(editingApp.externalUrl);
      setVersion(editingApp.version);
      setLatestReleaseNotes(editingApp.latestReleaseNotes || '');
      setVersions(Array.isArray(editingApp.versions) ? editingApp.versions : []);
      setFeatured(editingApp.featured);
      setStatus(editingApp.status);
    } else {
      setName('');
      setSlug('');
      setSlugEdited(false);
      setIconUrl('');
      setShortDescription('');
      setFullDescription('');
      setCategory(safeCategories[0]?.name || '');
      setScreenshots([]);
      setExternalUrl('');
      setVersion('1.0.0');
      setLatestReleaseNotes('');
      setVersions([]);
      setFeatured(false);
      setStatus('draft');
    }
    setError(null);
  }, [open, editingApp, safeCategories]);

  if (!open) return null;

  function validateClient(): string | null {
    if (name.trim().length < 2) return 'Application Name must be at least 2 characters.';
    if (!toSlug(slug || name)) return 'A valid URL slug is required.';
    if (!getSafeDisplayImageUrl(iconUrl)) {
      return 'Please upload an Application Icon image or enter a valid https:// or http:// URL.';
    }
    if (shortDescription.trim().length < 5 || shortDescription.trim().length > 220) {
      return 'Short Description must be between 5 and 220 characters.';
    }
    if (fullDescription.trim().length < 10) {
      return 'Full Description must be at least 10 characters.';
    }
    if (!category.trim()) {
      return 'Category is required.';
    }
    if (!getSafeHttpUrl(externalUrl)) {
      return 'A valid External Download / Access URL (https:// or http://) is required.';
    }
    if (!version.trim()) {
      return 'Version is required.';
    }
    for (const v of versions) {
      if (!v.version.trim()) {
        return 'Each previous version must have a version number.';
      }
      if (!getSafeHttpUrl(v.externalUrl)) {
        return `Please enter a valid https:// or http:// Download URL for previous version v${v.version}.`;
      }
    }
    return null;
  }

  function handleAddEmptyPreviousVersion() {
    setVersions((prev) => [
      ...prev,
      {
        id: `v-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        version: '',
        externalUrl: '',
        releaseNotes: '',
        releasedAt: new Date().toISOString(),
      },
    ]);
  }

  function handleUpdatePreviousVersion(idx: number, patch: Partial<AppVersion>) {
    setVersions((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  }

  function handleRemovePreviousVersion(idx: number) {
    setVersions((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleSubmit(submitStatus: 'draft' | 'published') {
    const validationErr = validateClient();
    if (validationErr) {
      setError(validationErr);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onSave(
        {
          name: name.trim(),
          slug: toSlug(slug || name),
          iconUrl: iconUrl.trim(),
          shortDescription: shortDescription.trim(),
          fullDescription: fullDescription.trim(),
          category: category.trim(),
          screenshots,
          externalUrl: externalUrl.trim(),
          version: version.trim(),
          ...(latestReleaseNotes.trim() ? { latestReleaseNotes: latestReleaseNotes.trim() } : {}),
          versions: versions.map((v) => ({
            ...v,
            version: v.version.trim(),
            externalUrl: v.externalUrl.trim(),
            ...(v.releaseNotes?.trim() ? { releaseNotes: v.releaseNotes.trim() } : {}),
          })),
          featured,
          status: submitStatus,
        },
        editingApp?.id
      );
      onClose();
    } catch (err) {
      setError((err as Error).message || 'Failed to save application.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-[#090B12]/80 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-modal-title"
    >
      <div className="w-full max-w-3xl bg-[#141927] border border-[#252D40] rounded-xl my-8 overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#252D40] bg-[#0E111B]">
          <div>
            <h2 id="app-modal-title" className="text-lg font-semibold text-[#F5F6FC]">
              {editingApp ? `Edit Application — ${editingApp.name}` : 'Add New Application'}
            </h2>
            <p className="text-xs text-[#A3ADC0]">
              {editingApp
                ? 'Updates the existing Firestore document in place.'
                : 'Creates a new application entry in Nox Studio Store.'}
            </p>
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

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit(editingApp ? status : 'published');
          }}
          className="p-6 space-y-5 max-h-[75vh] overflow-y-auto"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
                Application Name <span className="text-[#FF647C]">*</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  const val = e.target.value;
                  setName(val);
                  if (!slugEdited) setSlug(toSlug(val));
                }}
                placeholder="Nox Vector Studio"
                className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
                URL Slug <span className="text-[#FF647C]">*</span>
              </label>
              <input
                type="text"
                value={slug}
                onChange={(e) => {
                  setSlugEdited(true);
                  setSlug(toSlug(e.target.value));
                }}
                placeholder="nox-vector-studio"
                className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm font-mono text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
              />
            </div>
          </div>

          <SingleImageUploader
            label="Application Icon"
            value={iconUrl}
            onChange={setIconUrl}
            required
            hint="Square 512x512 recommended"
          />

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
                Category <span className="text-[#FF647C]">*</span>
              </label>
              {safeCategories.length > 0 ? (
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
                >
                  <option value="">Select a category</option>
                  {safeCategories.map((cat) => (
                    <option key={cat.id} value={cat.name}>
                      {cat.name}
                    </option>
                  ))}
                  {category && !safeCategories.some((c) => c.name === category) && (
                    <option value={category}>{category}</option>
                  )}
                </select>
              ) : (
                <input
                  type="text"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="Design Tools"
                  className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
                />
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
                Version <span className="text-[#FF647C]">*</span>
              </label>
              <input
                type="text"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="1.0.0"
                className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm font-mono text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
                Visibility Status
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value === 'published' ? 'published' : 'draft')}
                className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
              >
                <option value="draft">Draft (Hidden from Store)</option>
                <option value="published">Published (Live on Store)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
              External Download / Access URL <span className="text-[#FF647C]">*</span>
            </label>
            <input
              type="url"
              value={externalUrl}
              onChange={(e) => setExternalUrl(e.target.value)}
              placeholder="https://releases.noxstudio.app/vector-studio"
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-medium text-[#A3ADC0]">
                Short Description <span className="text-[#FF647C]">*</span>
              </label>
              <span className="text-xs font-mono text-[#A3ADC0]/70">
                {shortDescription.length}/220
              </span>
            </div>
            <input
              type="text"
              maxLength={220}
              value={shortDescription}
              onChange={(e) => setShortDescription(e.target.value)}
              placeholder="Concise summary displayed on store cards"
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
              Full Description <span className="text-[#FF647C]">*</span>
            </label>
            <textarea
              rows={5}
              value={fullDescription}
              onChange={(e) => setFullDescription(e.target.value)}
              placeholder="Detailed overview, system requirements, and release notes..."
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF] resize-y"
            />
          </div>

          <MultiScreenshotUploader screenshots={screenshots} onChange={setScreenshots} />

          <div>
            <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
              Latest Version Release Notes (Optional)
            </label>
            <input
              type="text"
              maxLength={1000}
              value={latestReleaseNotes}
              onChange={(e) => setLatestReleaseNotes(e.target.value)}
              placeholder="What's new in this latest version..."
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
            />
          </div>

          {editingApp && (
            <div className="space-y-3 pt-2 border-t border-[#252D40]">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-[#F5F6FC]">Other Versions (Previous Releases)</p>
                  <p className="text-xs text-[#A3ADC0]">
                    Shown above the app description on the store page.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleAddEmptyPreviousVersion}
                  className="px-3 py-1.5 text-xs font-medium text-[#F5F6FC] bg-[#1B2232] hover:bg-[#252D40] border border-[#252D40] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-[#8B7CFF]" />
                  <span>Add Previous Version</span>
                </button>
              </div>

              {versions.length === 0 ? (
                <div className="rounded-lg bg-[#0E111B] border border-[#252D40] px-3.5 py-3 text-xs text-[#A3ADC0]">
                  No older versions yet. Use &ldquo;New Version&rdquo; in the apps list to release updates automatically, or add one here.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {versions.map((ver, idx) => (
                    <div
                      key={ver.id || idx}
                      className="p-3 rounded-lg bg-[#0E111B] border border-[#252D40] space-y-2.5"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <input
                          type="text"
                          value={ver.version}
                          onChange={(e) => handleUpdatePreviousVersion(idx, { version: e.target.value })}
                          placeholder="Version (e.g. 1.0.0)"
                          className="bg-[#141927] border border-[#252D40] rounded-lg px-3 py-2 text-xs font-mono text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
                        />
                        <input
                          type="url"
                          value={ver.externalUrl}
                          onChange={(e) =>
                            handleUpdatePreviousVersion(idx, { externalUrl: e.target.value })
                          }
                          placeholder="Download URL (https://...)"
                          className="sm:col-span-2 bg-[#141927] border border-[#252D40] rounded-lg px-3 py-2 text-xs text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={ver.releaseNotes || ''}
                          onChange={(e) =>
                            handleUpdatePreviousVersion(idx, { releaseNotes: e.target.value })
                          }
                          placeholder="Release notes (optional)"
                          className="flex-1 bg-[#141927] border border-[#252D40] rounded-lg px-3 py-1.5 text-xs text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
                        />
                        <button
                          type="button"
                          onClick={() => handleRemovePreviousVersion(idx)}
                          aria-label={`Remove version ${ver.version || idx + 1}`}
                          className="p-1.5 text-[#A3ADC0] hover:text-[#FF647C] hover:bg-[#FF647C]/10 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-[#252D40]">
            <div>
              <p className="text-sm font-medium text-[#F5F6FC]">Featured Application</p>
              <p className="text-xs text-[#A3ADC0]">
                Highlight this application in the featured showcase on Nox Studio Store.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={featured}
              onClick={() => setFeatured((prev) => !prev)}
              className={`w-11 h-6 rounded-full transition-colors p-0.5 cursor-pointer ${
                featured ? 'bg-[#8B7CFF]' : 'bg-[#252D40]'
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-[#F5F6FC] transition-transform ${
                  featured ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="bg-[#FF647C]/10 border border-[#FF647C]/40 text-[#FF647C] text-sm rounded-lg px-3.5 py-2.5"
            >
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[#252D40]">
            <div>
              {editingApp && onDelete && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    onClose();
                    onDelete(editingApp);
                  }}
                  className="px-3.5 py-2 text-sm font-medium text-[#FF647C] hover:bg-[#FF647C]/10 border border-[#FF647C]/30 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Delete App</span>
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-3">
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-[#A3ADC0] hover:text-[#F5F6FC] bg-[#1B2232] border border-[#252D40] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSubmit('draft')}
                className="px-4 py-2 text-sm font-medium text-[#F5F6FC] bg-[#1B2232] hover:bg-[#252D40] border border-[#252D40] rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                Save as Draft
              </button>
              <button
                type="submit"
                disabled={saving}
                onClick={(e) => {
                  if (!editingApp) {
                    e.preventDefault();
                    handleSubmit('published');
                  }
                }}
                className="px-4 py-2 text-sm font-semibold text-[#090B12] bg-[#8B7CFF] hover:bg-[#5E6BFF] rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{editingApp ? 'Save Changes' : 'Publish Application'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

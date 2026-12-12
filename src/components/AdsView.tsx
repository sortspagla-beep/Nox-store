import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  Link as LinkIcon,
  Loader2,
  Megaphone,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Type,
  Upload,
  X,
} from 'lucide-react';
import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../lib/firebase';
import {
  createAd,
  deleteAd,
  fetchAds,
  mapAdSnapshotDoc,
  resolveImageUrl,
  setAdActive,
  updateAd,
  uploadImageToBackend,
} from '../lib/api';
import { getSafeDisplayImageUrl, getSafeHttpUrl } from '../lib/urlSafety';
import { IMAGE_ACCEPT, isImageFile, prepareImageFile } from '../lib/imageFormats';
import type { AdType, StoreAd } from '../types';
import { ConfirmModal } from './ConfirmModal';

interface AdsViewProps {
  onNotify: (message: string, type?: 'success' | 'error') => void;
}

const MAX_DATA_URL_LENGTH = 550000;

function isValidHttpUrl(raw: string): boolean {
  return Boolean(getSafeHttpUrl(raw));
}

async function compressImageToDataUrl(file: File): Promise<string> {
  if (file.type === 'image/gif') {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') resolve(reader.result);
        else reject(new Error('Failed to read GIF image.'));
      };
      reader.onerror = () => reject(new Error('Failed to read GIF image.'));
      reader.readAsDataURL(file);
    });
    if (dataUrl.length <= MAX_DATA_URL_LENGTH) {
      return dataUrl;
    }
    throw new Error('GIF file is too large to store inline. Use an external image URL or smaller GIF.');
  }

  return new Promise<string>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scales = [1080, 840, 640, 480];
        const qualities = [0.86, 0.72, 0.56];
        const mimeOrder = file.type === 'image/png' ? ['image/webp', 'image/jpeg'] : ['image/webp', 'image/jpeg'];

        for (const maxDim of scales) {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const ratio = Math.min(maxDim / width, maxDim / height);
            width = Math.max(1, Math.round(width * ratio));
            height = Math.max(1, Math.round(height * ratio));
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;
          ctx.drawImage(img, 0, 0, width, height);

          for (const mime of mimeOrder) {
            for (const q of qualities) {
              const candidate = canvas.toDataURL(mime, q);
              if (
                candidate.startsWith('data:image/') &&
                candidate.length <= MAX_DATA_URL_LENGTH
              ) {
                URL.revokeObjectURL(objectUrl);
                resolve(candidate);
                return;
              }
            }
          }
        }
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Image is too large even after compression. Try a smaller image file.'));
      } catch {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Unable to process image file.'));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Unsupported or corrupted image file.'));
    };
    img.src = objectUrl;
  });
}

function getAdTypeLabel(adType: AdType): string {
  if (adType === 'image') return 'Image Ad';
  if (adType === 'text') return 'Text Ad';
  return 'Image + Text';
}

export function AdsView({ onNotify }: AdsViewProps) {
  const [ads, setAds] = useState<StoreAd[]>([]);
  const [loading, setLoading] = useState(true);

  const [editingAd, setEditingAd] = useState<StoreAd | null>(null);
  const [adType, setAdType] = useState<AdType>('both');
  const [imageUrl, setImageUrl] = useState('');
  const [textContent, setTextContent] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [active, setActive] = useState(true);

  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingAd, setDeletingAd] = useState<StoreAd | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [previewImgError, setPreviewImgError] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    setPreviewImgError(false);
  }, [imageUrl]);

  useEffect(() => {
    const unsubscribe = onSnapshot(
      collection(db, 'ads'),
      (snapshot) => {
        const list = snapshot.docs
          .map((d) => mapAdSnapshotDoc(d.id, d.data() || {}))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        setAds(list);
        setLoading(false);
      },
      async () => {
        try {
          const fallbackList = await fetchAds();
          setAds(fallbackList);
        } catch (err) {
          onNotify((err as Error).message || 'Failed to load ads.', 'error');
        } finally {
          setLoading(false);
        }
      }
    );
    return () => unsubscribe();
  }, [onNotify]);

  function resetForm() {
    setEditingAd(null);
    setAdType('both');
    setImageUrl('');
    setTextContent('');
    setTargetUrl('');
    setActive(true);
    setFormError(null);
    setUploadStatus(null);
    setPreviewImgError(false);
  }

  function startEdit(ad: StoreAd) {
    setEditingAd(ad);
    setAdType(ad.adType);
    setImageUrl(ad.imageUrl);
    setTextContent(ad.textContent);
    setTargetUrl(ad.targetUrl);
    setActive(ad.active);
    setFormError(null);
    setUploadStatus(null);
    setPreviewImgError(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function processImageFile(file: File | undefined) {
    if (!file) return;
    if (!isImageFile(file)) {
      setUploadStatus({
        type: 'error',
        text: 'Please select an image file. All image formats are supported, max 20 MB.',
      });
      return;
    }

    setUploadingImage(true);
    setUploadStatus(null);
    setFormError(null);

    try {
      try {
        const uploadedUrl = await uploadImageToBackend(await prepareImageFile(file));
        setImageUrl(uploadedUrl);
        setPreviewImgError(false);
        setUploadStatus({ type: 'success', text: 'Uploaded image and attached.' });
        return;
      } catch {
        // Fallback to clean client-side compression & conversion when Telegram upload is unavailable
      }

      const compressedDataUrl = await compressImageToDataUrl(file);
      setImageUrl(compressedDataUrl);
      setPreviewImgError(false);
      setUploadStatus({ type: 'success', text: 'Image converted and ready to publish.' });
    } catch (err) {
      setUploadStatus({
        type: 'error',
        text: (err as Error).message || 'Failed to attach image file.',
      });
    } finally {
      setUploadingImage(false);
    }
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    await processImageFile(file);
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    await processImageFile(file);
  }

  async function handleNormalizeExternalUrl(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:')) return;
    const resolved = await resolveImageUrl(trimmed);
    if (resolved && resolved !== trimmed) {
      setImageUrl(resolved);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);

    const cleanImage = adType === 'text' ? '' : imageUrl.trim();
    const cleanText = textContent.trim();
    const cleanTarget = targetUrl.trim();

    if ((adType === 'image' || adType === 'both') && !cleanImage) {
      setFormError('Please upload an image file.');
      return;
    }
    if (
      cleanImage &&
      !isValidHttpUrl(cleanImage) &&
      !/^\/api\/photo\/[A-Za-z0-9_-]+$/.test(cleanImage) &&
      !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(cleanImage)
    ) {
      setFormError('Please upload a valid image file. All image formats are supported, max 20 MB.');
      return;
    }
    if ((adType === 'text' || adType === 'both') && !cleanText) {
      setFormError('Please enter headline or message text for this ad.');
      return;
    }
    if (cleanText.length > 500) {
      setFormError('Text content must be 500 characters or fewer.');
      return;
    }
    if (cleanTarget && !isValidHttpUrl(cleanTarget)) {
      setFormError('Target Link must be a valid URL starting with https:// or http://.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        adType,
        imageUrl: cleanImage,
        textContent: cleanText,
        targetUrl: cleanTarget,
        active,
      };
      if (editingAd) {
        await updateAd(editingAd.id, payload);
        onNotify('Promotional ad updated in real time.');
      } else {
        await createAd(payload);
        onNotify(active ? 'Ad published and now live on the storefront.' : 'Ad saved as paused.');
      }
      resetForm();
    } catch (err) {
      const msg = (err as Error).message || 'Failed to save promotional ad.';
      setFormError(msg);
      onNotify(msg, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(ad: StoreAd) {
    setTogglingId(ad.id);
    try {
      await setAdActive(ad.id, !ad.active);
      onNotify(!ad.active ? 'Ad enabled on storefront.' : 'Ad paused.');
    } catch (err) {
      const msg = (err as Error).message || 'Failed to toggle ad state.';
      onNotify(msg, 'error');
    } finally {
      setTogglingId(null);
    }
  }

  async function handleDeleteConfirm() {
    if (!deletingAd) return;
    try {
      await deleteAd(deletingAd.id);
      if (editingAd?.id === deletingAd.id) {
        resetForm();
      }
      onNotify('Ad deleted from Firestore.');
      setDeletingAd(null);
    } catch (err) {
      onNotify((err as Error).message || 'Failed to delete ad.', 'error');
    }
  }

  const showImageInput = adType === 'image' || adType === 'both';
  const safePreviewImageUrl = getSafeDisplayImageUrl(imageUrl, { allowDataUri: true });
  const showPreviewImage = showImageInput && Boolean(safePreviewImageUrl) && !previewImgError;
  const showPreviewText =
    (adType === 'text' || adType === 'both' || Boolean(textContent.trim())) &&
    Boolean(textContent.trim());

  const activeCount = ads.filter((a) => a.active).length;

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[#F5F6FC]">Ads & Promotions</h2>
          <p className="text-sm text-[#A3ADC0]">
            Publish dismissible storefront popup promotions synced in real time via Firestore.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs font-mono">
          <span className="px-3 py-1.5 rounded-lg bg-[#141927] border border-[#252D40] text-[#40D9A0]">
            {activeCount} Active
          </span>
          <span className="px-3 py-1.5 rounded-lg bg-[#141927] border border-[#252D40] text-[#A3ADC0]">
            {ads.length} Total
          </span>
        </div>
      </div>

      {/* Create / Edit Ad Builder + Live Preview */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleSubmit}
          className="xl:col-span-7 bg-[#141927] border border-[#252D40] rounded-xl p-5 sm:p-6 space-y-5"
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#252D40]">
            <div className="flex items-center gap-2">
              <Megaphone className="w-4 h-4 text-[#8B7CFF]" />
              <h3 className="text-sm font-semibold text-[#F5F6FC]">
                {editingAd ? 'Edit / Replace Promotional Ad' : 'Publish New Promotional Ad'}
              </h3>
            </div>
            {editingAd && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs font-medium text-[#A3ADC0] hover:text-[#F5F6FC] cursor-pointer"
              >
                Cancel Edit
              </button>
            )}
          </div>

          {formError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3 rounded-lg bg-[#FF647C]/10 border border-[#FF647C]/40 text-xs text-[#FF647C]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          {/* Ad Type */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#A3ADC0]">Ad Type</label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'image', label: 'Image Ad', icon: ImageIcon },
                  { id: 'text', label: 'Text Ad', icon: Type },
                  { id: 'both', label: 'Image + Text', icon: Megaphone },
                ] as const
              ).map((option) => {
                const Icon = option.icon;
                const selected = adType === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      setAdType(option.id);
                      setFormError(null);
                    }}
                    className={`px-3 py-2.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#8B7CFF]/15 border-[#8B7CFF] text-[#F5F6FC]'
                        : 'bg-[#0E111B] border-[#252D40] text-[#A3ADC0] hover:text-[#F5F6FC]'
                    }`}
                  >
                    <Icon className={`w-3.5 h-3.5 ${selected ? 'text-[#8B7CFF]' : ''}`} />
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Image Input (File upload or external URL) */}
          {showImageInput && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-medium text-[#A3ADC0]">
                  Ad Image <span className="text-[#FF647C]">*</span>
                </label>
                <span className="text-[11px] text-[#A3ADC0]/70">Upload file or paste URL</span>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
                className={`p-3.5 rounded-xl border transition-colors space-y-3 ${
                  dragging
                    ? 'border-[#8B7CFF] bg-[#8B7CFF]/10'
                    : 'border-[#252D40] bg-[#0E111B]/65'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={IMAGE_ACCEPT}
                    onChange={handleFileSelect}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={uploadingImage}
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3.5 py-2 bg-[#8B7CFF] hover:bg-[#5E6BFF] text-[#090B12] text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    {uploadingImage ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : imageUrl ? (
                      <RefreshCw className="w-3.5 h-3.5" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {uploadingImage
                        ? 'Processing...'
                        : imageUrl
                          ? 'Replace File'
                          : 'Upload Image'}
                    </span>
                  </button>

                  <input
                    type="text"
                    value={imageUrl.startsWith('data:') ? '' : imageUrl}
                    onChange={(e) => {
                      setImageUrl(e.target.value);
                      setUploadStatus(null);
                      setFormError(null);
                    }}
                    onBlur={(e) => void handleNormalizeExternalUrl(e.target.value)}
                    placeholder={
                      imageUrl.startsWith('data:')
                        ? 'Uploaded image attached (or paste external URL to replace)'
                        : 'Or paste external Image URL (https://...)'
                    }
                    className="flex-1 min-w-[200px] bg-[#0E111B] border border-[#252D40] rounded-lg px-3 py-2 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
                  />

                  {imageUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setImageUrl('');
                        setUploadStatus(null);
                      }}
                      aria-label="Remove ad image"
                      className="p-2 bg-[#1B2232] hover:bg-[#FF647C]/15 border border-[#252D40] text-[#A3ADC0] hover:text-[#FF647C] rounded-lg cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                {uploadStatus && (
                  <p
                    className={`text-xs flex items-center gap-1.5 ${
                      uploadStatus.type === 'success' ? 'text-[#40D9A0]' : 'text-[#FF647C]'
                    }`}
                  >
                    {uploadStatus.type === 'success' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{uploadStatus.text}</span>
                  </p>
                )}

                {previewImgError && imageUrl && (
                  <p className="text-xs text-[#FFB020] flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>Preview could not load. Verify this URL points directly to an image.</span>
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Text Content */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-medium text-[#A3ADC0]">
                {adType === 'image' ? 'Optional Headline / Caption Text' : 'Headline / Message Text'}{' '}
                {(adType === 'text' || adType === 'both') && <span className="text-[#FF647C]">*</span>}
              </label>
              <span className="text-[11px] font-mono text-[#A3ADC0]/70">
                {textContent.length}/500
              </span>
            </div>
            <textarea
              rows={3}
              maxLength={500}
              value={textContent}
              onChange={(e) => {
                setTextContent(e.target.value);
                setFormError(null);
              }}
              placeholder={
                adType === 'image'
                  ? 'Optional short message shown below the promotional banner...'
                  : 'Enter promotional announcement, release update, or offer text...'
              }
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
            />
          </div>

          {/* Target Link URL */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#A3ADC0]">
              Target Link (Optional clickable URL)
            </label>
            <div className="relative flex items-center">
              <LinkIcon className="w-4 h-4 text-[#A3ADC0]/60 absolute left-3 pointer-events-none" />
              <input
                type="url"
                value={targetUrl}
                onChange={(e) => {
                  setTargetUrl(e.target.value);
                  setFormError(null);
                }}
                placeholder="https://example.com/promo (leave blank for non-clickable display)"
                className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg pl-9 pr-3.5 py-2.5 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
              />
            </div>
          </div>

          {/* Active Toggle */}
          <div className="flex items-center justify-between pt-3 border-t border-[#252D40]">
            <div>
              <p className="text-sm font-medium text-[#F5F6FC]">Active on Storefront</p>
              <p className="text-xs text-[#A3ADC0]">
                Immediately display this promotion popup to storefront visitors.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={active}
              onClick={() => setActive((prev) => !prev)}
              className={`w-11 h-6 rounded-full transition-colors p-0.5 cursor-pointer ${
                active ? 'bg-[#40D9A0]' : 'bg-[#252D40]'
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-[#F5F6FC] transition-transform ${
                  active ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            {editingAd && (
              <button
                type="button"
                onClick={resetForm}
                className="px-4 py-2 text-xs font-medium text-[#A3ADC0] hover:text-[#F5F6FC] bg-[#1B2232] border border-[#252D40] rounded-lg cursor-pointer"
              >
                Discard Changes
              </button>
            )}
            <button
              type="submit"
              disabled={saving || uploadingImage}
              className="px-4 py-2.5 bg-[#8B7CFF] hover:bg-[#5E6BFF] text-[#090B12] text-sm font-semibold rounded-lg transition-colors inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>{editingAd ? 'Save Changes' : 'Publish Ad'}</span>
            </button>
          </div>
        </form>

        {/* Live Storefront Popup Preview */}
        <div className="xl:col-span-5 bg-[#141927] border border-[#252D40] rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#A3ADC0]">
              Live Storefront Popup Preview
            </h3>
            <span
              className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                active
                  ? 'bg-[#40D9A0]/15 text-[#40D9A0]'
                  : 'bg-[#252D40] text-[#A3ADC0]'
              }`}
            >
              {active ? 'Will Show Live' : 'Paused'}
            </span>
          </div>

          <div className="rounded-xl bg-[#090B12] border border-[#252D40] p-4 sm:p-5 flex items-center justify-center min-h-[280px]">
            <div className="relative w-full max-w-[320px] bg-white text-[#0F172A] rounded-[16px] shadow-2xl overflow-hidden border border-[#EAECF0]">
              <span
                aria-hidden="true"
                className="absolute top-2.5 right-2.5 z-10 w-8 h-8 rounded-full bg-[#0F172A]/75 text-white flex items-center justify-center text-sm font-bold shadow"
              >
                ×
              </span>

              {showPreviewImage && safePreviewImageUrl ? (
                <div className="w-full bg-[#F8FAFC]">
                  <img
                    src={safePreviewImageUrl}
                    alt="Ad preview"
                    referrerPolicy="no-referrer"
                    onError={() => setPreviewImgError(true)}
                    className="w-full max-h-[220px] object-contain mx-auto block"
                  />
                </div>
              ) : showImageInput ? (
                <div className="h-36 bg-[#F5F0FF] flex flex-col items-center justify-center text-[#7D2AE8]/60 gap-1.5 px-4 text-center">
                  <ImageIcon className="w-6 h-6" />
                  <span className="text-xs font-medium">Upload or paste an ad image</span>
                </div>
              ) : null}

              {(showPreviewText || adType === 'text' || isValidHttpUrl(targetUrl)) && (
                <div className="p-4 space-y-3">
                  {showPreviewText ? (
                    <p className="text-sm font-semibold text-[#0F172A] leading-snug whitespace-pre-wrap break-words pr-6">
                      {textContent.trim()}
                    </p>
                  ) : adType === 'text' ? (
                    <p className="text-sm text-[#94A3B8] italic pr-6">
                      Your headline / message text will appear here...
                    </p>
                  ) : null}

                  {isValidHttpUrl(targetUrl) && (
                    <div className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] text-white text-xs font-semibold">
                      <span>Learn More</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <p className="text-xs text-[#A3ADC0]/80">
            Visitors can dismiss the popup anytime with the top-right × button. Dismissals stay temporary per visit and reappear when reopening the store.
          </p>
        </div>
      </div>

      {/* Existing Ads List */}
      <section className="space-y-4">
        <div>
          <h3 className="text-base font-semibold text-[#F5F6FC]">Published & Saved Ads</h3>
          <p className="text-xs text-[#A3ADC0]">
            Toggle ads active/paused, edit content, or delete old promotions in real time.
          </p>
        </div>

        <div className="bg-[#141927] border border-[#252D40] rounded-xl overflow-hidden">
          {loading ? (
            <div className="p-8 text-center text-sm text-[#A3ADC0] flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-[#8B7CFF]" />
              <span>Loading promotional ads...</span>
            </div>
          ) : ads.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Megaphone className="w-7 h-7 text-[#8B7CFF]/60 mx-auto" />
              <p className="text-sm font-medium text-[#F5F6FC]">No promotional ads yet</p>
              <p className="text-xs text-[#A3ADC0]">
                Publish an image, text, or combined promotional popup above.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#252D40]">
              {ads.map((ad) => (
                <div
                  key={ad.id}
                  className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#1B2232]/40 transition-colors"
                >
                  <div className="flex items-start gap-4 min-w-0 flex-1">
                    <div className="w-16 h-16 rounded-xl bg-[#0E111B] border border-[#252D40] overflow-hidden shrink-0 flex items-center justify-center">
                      {ad.adType !== 'text' && getSafeDisplayImageUrl(ad.imageUrl, { allowDataUri: true }) ? (
                        <img
                          src={getSafeDisplayImageUrl(ad.imageUrl, { allowDataUri: true }) || undefined}
                          alt={ad.textContent || 'Promotional ad'}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Type className="w-5 h-5 text-[#8B7CFF]" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 text-[11px] font-medium rounded-md bg-[#1B2232] border border-[#252D40] text-[#F5F6FC]">
                          {getAdTypeLabel(ad.adType)}
                        </span>
                        <span
                          className={`px-2 py-0.5 text-[11px] font-semibold rounded-md ${
                            ad.active
                              ? 'bg-[#40D9A0]/15 text-[#40D9A0]'
                              : 'bg-[#252D40] text-[#A3ADC0]'
                          }`}
                        >
                          {ad.active ? 'Active' : 'Paused'}
                        </span>
                        <span className="text-[11px] font-mono text-[#A3ADC0]/70">
                          Updated {new Date(ad.updatedAt).toLocaleDateString()}
                        </span>
                      </div>

                      <p className="text-sm text-[#F5F6FC] font-medium line-clamp-2 break-words">
                        {ad.textContent || 'Image-only storefront promotion'}
                      </p>

                      {getSafeHttpUrl(ad.targetUrl) && (
                        <a
                          href={getSafeHttpUrl(ad.targetUrl) || undefined}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-[#8B7CFF] hover:text-[#5E6BFF] truncate max-w-full"
                        >
                          <ExternalLink className="w-3 h-3 shrink-0" />
                          <span className="truncate">{ad.targetUrl}</span>
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                    <button
                      type="button"
                      disabled={togglingId === ad.id}
                      onClick={() => handleToggleActive(ad)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer disabled:opacity-60 ${
                        ad.active
                          ? 'bg-[#40D9A0]/15 border-[#40D9A0]/40 text-[#40D9A0] hover:bg-[#40D9A0]/25'
                          : 'bg-[#1B2232] border-[#252D40] text-[#A3ADC0] hover:text-[#F5F6FC]'
                      }`}
                    >
                      {togglingId === ad.id ? 'Updating...' : ad.active ? 'Disable' : 'Enable'}
                    </button>

                    <button
                      type="button"
                      onClick={() => startEdit(ad)}
                      aria-label="Edit promotional ad"
                      className="px-2.5 py-1.5 text-xs font-medium text-[#F5F6FC] bg-[#1B2232] hover:bg-[#252D40] border border-[#252D40] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setDeletingAd(ad)}
                      aria-label="Delete promotional ad"
                      className="p-2 text-[#A3ADC0] hover:text-[#FF647C] hover:bg-[#FF647C]/10 border border-transparent hover:border-[#FF647C]/30 rounded-lg cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <ConfirmModal
        open={Boolean(deletingAd)}
        title="Delete this promotional ad?"
        description="This permanently removes the ad from Firestore and stops displaying it on Nox Studio Store immediately."
        onCancel={() => setDeletingAd(null)}
        onConfirm={handleDeleteConfirm}
      />
    </div>
  );
}

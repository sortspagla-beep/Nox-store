import React, { useEffect, useRef, useState } from 'react';
import { Upload, X, RefreshCw, CheckCircle2, AlertCircle, Image as ImageIcon } from 'lucide-react';
import { resolveImageUrl, uploadImageToBackend } from '../lib/api';
import { getSafeDisplayImageUrl, getSafeHttpUrl } from '../lib/urlSafety';

async function prepareImageFile(file: File): Promise<File> {
  const supported = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  if (file.type === 'image/gif') return file;
  if (supported.includes(file.type) && file.size <= 3.5 * 1024 * 1024) {
    return file;
  }

  return new Promise<File>((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 2048;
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
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          resolve(file);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const targetMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(objectUrl);
            if (!blob) {
              resolve(file);
              return;
            }
            const ext = targetMime === 'image/png' ? 'png' : 'jpg';
            const cleanName = file.name.replace(/\.[^.]+$/, '') || 'image';
            resolve(new File([blob], `${cleanName}.${ext}`, { type: targetMime }));
          },
          targetMime,
          0.9
        );
      } catch {
        URL.revokeObjectURL(objectUrl);
        resolve(file);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}

function isImgbbViewerLink(raw: string): boolean {
  try {
    const host = new URL(raw.trim()).hostname.toLowerCase();
    return (
      host === 'ibb.co' ||
      host === 'www.ibb.co' ||
      host === 'ibb.co.com' ||
      host === 'www.ibb.co.com'
    );
  } catch {
    return false;
  }
}

interface SingleImageUploaderProps {
  label: string;
  value: string;
  onChange: (url: string) => void;
  required?: boolean;
  hint?: string;
}

export function SingleImageUploader({
  label,
  value,
  onChange,
  required,
  hint,
}: SingleImageUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [uploadState, setUploadState] = useState<'idle' | 'success' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);

  useEffect(() => {
    setPreviewError(false);
  }, [value]);

  async function processFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setUploadState('error');
      setErrorMsg('Please choose an image file (PNG, JPG, WEBP, or GIF).');
      return;
    }

    setUploading(true);
    setUploadState('idle');
    setErrorMsg(null);
    setProgress(10);

    try {
      const prepared = await prepareImageFile(file);
      const url = await uploadImageToBackend(prepared, setProgress);
      onChange(url);
      setPreviewError(false);
      setUploadState('success');
    } catch (err) {
      setUploadState('error');
      setErrorMsg((err as Error).message || 'Upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function handleUrlNormalize(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('http://i.ibb.co/') || isImgbbViewerLink(trimmed)) {
      const resolved = await resolveImageUrl(trimmed);
      if (resolved && resolved !== trimmed) {
        onChange(resolved);
        setPreviewError(false);
        setErrorMsg(null);
      }
    }
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    await processFile(file);
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    await processFile(file);
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="block text-xs font-medium text-[#A3ADC0]">
          {label} {required && <span className="text-[#FF647C]">*</span>}
        </label>
        {hint && <span className="text-xs text-[#A3ADC0]/80">{hint}</span>}
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`flex flex-col sm:flex-row gap-3 items-start sm:items-center p-3 rounded-xl border transition-colors ${
          dragging
            ? 'border-[#8B7CFF] bg-[#8B7CFF]/10'
            : 'border-[#252D40] bg-[#0E111B]/60'
        }`}
      >
        <div className="w-16 h-16 rounded-lg bg-[#0E111B] border border-[#252D40] flex items-center justify-center overflow-hidden shrink-0">
          {getSafeDisplayImageUrl(value) && !previewError ? (
            <img
              src={getSafeDisplayImageUrl(value) || undefined}
              alt={label}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
              onError={() => setPreviewError(true)}
            />
          ) : (
            <ImageIcon className="w-5 h-5 text-[#A3ADC0]/50" />
          )}
        </div>

        <div className="flex-1 w-full space-y-2">
          <div className="flex flex-wrap gap-2">
            <input
              ref={inputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={handleFileSelect}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => inputRef.current?.click()}
              className="px-3.5 py-2 bg-[#8B7CFF] hover:bg-[#5E6BFF] text-xs font-semibold text-[#090B12] rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {value ? <RefreshCw className="w-3.5 h-3.5" /> : <Upload className="w-3.5 h-3.5" />}
              <span>
                {uploading
                  ? `Uploading ${progress}%`
                  : value
                    ? 'Replace from File'
                    : 'Choose Image File'}
              </span>
            </button>
            <input
              type="text"
              value={value}
              onChange={(e) => {
                onChange(e.target.value);
                setUploadState('idle');
                setErrorMsg(null);
              }}
              onBlur={(e) => {
                void handleUrlNormalize(e.target.value);
              }}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData('text');
                if (pasted) {
                  setTimeout(() => {
                    void handleUrlNormalize(pasted);
                  }, 20);
                }
              }}
              placeholder="Or paste ImgBB / image URL (https://...)"
              className="flex-1 min-w-[180px] bg-[#0E111B] border border-[#252D40] rounded-lg px-3 py-2 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
            />
            {value && (
              <button
                type="button"
                onClick={() => {
                  onChange('');
                  setUploadState('idle');
                  setErrorMsg(null);
                }}
                aria-label="Remove icon"
                className="px-2.5 py-2 bg-[#1B2232] hover:bg-[#FF647C]/15 border border-[#252D40] text-xs text-[#A3ADC0] hover:text-[#FF647C] rounded-lg transition-colors shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <p className="text-xs text-[#A3ADC0]/70">
            Drag and drop an image file here, choose a file from your device, or paste a URL.
          </p>

          {uploading && (
            <div className="w-full h-1.5 bg-[#0E111B] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#8B7CFF] transition-all duration-200"
                style={{ width: `${progress}%` }}
              />
            </div>
          )}

          {uploadState === 'success' && (
            <p className="text-xs text-[#40D9A0] flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Uploaded to ImgBB and attached.</span>
            </p>
          )}

          {previewError && value && (
            <p className="text-xs text-[#FFB020] flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>Preview unavailable. Make sure this is a direct image URL (e.g. https://i.ibb.co/...).</span>
            </p>
          )}

          {uploadState === 'error' && errorMsg && (
            <p className="text-xs text-[#FF647C] flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

interface MultiScreenshotUploaderProps {
  screenshots: string[];
  onChange: (urls: string[]) => void;
}

export function MultiScreenshotUploader({
  screenshots = [],
  onChange,
}: MultiScreenshotUploaderProps) {
  const safeScreenshots = Array.isArray(screenshots) ? screenshots : [];
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const [replaceIndex, setReplaceIndex] = useState<number | null>(null);
  const [manualUrl, setManualUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  async function processFiles(files: File[]) {
    if (files.length === 0) return;
    setUploading(true);
    setStatusMsg(null);
    const added: string[] = [];

    try {
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        if (!file.type.startsWith('image/')) continue;
        setProgress(Math.round(((i + 0.5) / files.length) * 100));
        const prepared = await prepareImageFile(file);
        const url = await uploadImageToBackend(prepared);
        added.push(url);
      }
      if (added.length > 0) {
        onChange([...safeScreenshots, ...added].slice(0, 12));
        setStatusMsg({
          type: 'success',
          text: `Uploaded ${added.length} screenshot${added.length > 1 ? 's' : ''} to ImgBB.`,
        });
      } else {
        setStatusMsg({
          type: 'error',
          text: 'No valid image files selected (PNG, JPG, WEBP, or GIF).',
        });
      }
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: (err as Error).message || 'Screenshot upload failed.',
      });
    } finally {
      setProgress(100);
      setUploading(false);
    }
  }

  async function handleFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    await processFiles(files);
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (safeScreenshots.length >= 12) return;
    const files = Array.from(e.dataTransfer.files || []);
    await processFiles(files);
  }

  async function handleReplaceFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || replaceIndex === null) return;

    setUploading(true);
    setStatusMsg(null);
    try {
      const prepared = await prepareImageFile(file);
      const url = await uploadImageToBackend(prepared, setProgress);
      const next = [...safeScreenshots];
      next[replaceIndex] = url;
      onChange(next);
      setStatusMsg({ type: 'success', text: 'Screenshot replaced on ImgBB.' });
    } catch (err) {
      setStatusMsg({ type: 'error', text: (err as Error).message || 'Replace failed.' });
    } finally {
      setUploading(false);
      setReplaceIndex(null);
    }
  }

  async function handleAddManualUrl() {
    const safeInputUrl = getSafeHttpUrl(manualUrl);
    if (!manualUrl.trim()) return;
    if (!safeInputUrl) {
      setStatusMsg({ type: 'error', text: 'Screenshot URL must start with https:// or http://' });
      return;
    }
    const resolved = await resolveImageUrl(safeInputUrl);
    const safeResolved = getSafeDisplayImageUrl(resolved);
    if (!safeResolved) {
      setStatusMsg({ type: 'error', text: 'Enter a valid image URL.' });
      return;
    }
    onChange([...safeScreenshots, safeResolved].slice(0, 12));
    setManualUrl('');
    setStatusMsg(null);
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <label className="block text-xs font-medium text-[#A3ADC0]">
          Screenshots <span className="font-mono text-[#A3ADC0]/70">({safeScreenshots.length}/12)</span>
        </label>
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={handleFiles}
            className="hidden"
          />
          <input
            ref={replaceInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={handleReplaceFile}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploading || safeScreenshots.length >= 12}
            onClick={() => inputRef.current?.click()}
            className="px-3.5 py-1.5 bg-[#8B7CFF] hover:bg-[#5E6BFF] text-xs font-semibold text-[#090B12] rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{uploading ? `Uploading ${progress}%` : 'Upload from Files'}</span>
          </button>
        </div>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        onClick={() => {
          if (!uploading && safeScreenshots.length < 12) inputRef.current?.click();
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (!uploading && safeScreenshots.length < 12) inputRef.current?.click();
          }
        }}
        className={`border border-dashed rounded-xl px-4 py-5 text-center transition-colors cursor-pointer ${
          dragging
            ? 'border-[#8B7CFF] bg-[#8B7CFF]/10'
            : 'border-[#252D40] bg-[#0E111B]/50 hover:border-[#8B7CFF]/60'
        }`}
      >
        <p className="text-xs text-[#F5F6FC] font-medium">
          Drop screenshot files here or click to browse from your device
        </p>
        <p className="text-xs text-[#A3ADC0]/70 mt-1">
          Supports multiple PNG, JPEG, WEBP, or GIF files up to 8 MB each
        </p>
      </div>

      <div className="flex gap-2">
        <input
          type="url"
          value={manualUrl}
          onChange={(e) => setManualUrl(e.target.value)}
          placeholder="Or paste screenshot URL (https://...)"
          className="flex-1 bg-[#0E111B] border border-[#252D40] rounded-lg px-3 py-2 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
        />
        <button
          type="button"
          onClick={handleAddManualUrl}
          disabled={!manualUrl.trim() || safeScreenshots.length >= 12}
          className="px-3.5 py-2 bg-[#1B2232] hover:bg-[#252D40] border border-[#252D40] text-xs font-medium text-[#F5F6FC] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          Add URL
        </button>
      </div>

      {uploading && (
        <div className="w-full h-1.5 bg-[#0E111B] rounded-full overflow-hidden">
          <div
            className="h-full bg-[#8B7CFF] transition-all duration-200"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      {statusMsg && (
        <p
          className={`text-xs flex items-center gap-1.5 ${
            statusMsg.type === 'success' ? 'text-[#40D9A0]' : 'text-[#FF647C]'
          }`}
        >
          {statusMsg.type === 'success' ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{statusMsg.text}</span>
        </p>
      )}

      {safeScreenshots.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-1">
          {safeScreenshots.map((url, idx) => {
            const safeShotUrl = getSafeDisplayImageUrl(url);
            return (
            <div
              key={`${url}-${idx}`}
              className="relative aspect-video bg-[#0E111B] border border-[#252D40] rounded-lg overflow-hidden"
            >
              {safeShotUrl ? (
                <img
                  src={safeShotUrl}
                  alt={`Screenshot ${idx + 1}`}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-xs text-[#A3ADC0]/60">
                  Invalid URL
                </div>
              )}
              <div className="absolute top-1.5 right-1.5 flex items-center gap-1 bg-[#090B12]/85 border border-[#252D40] rounded-md p-1">
                {idx > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = [...safeScreenshots];
                      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                      onChange(next);
                    }}
                    title="Move earlier"
                    className="px-1.5 py-0.5 text-[11px] text-[#A3ADC0] hover:text-[#F5F6FC] rounded cursor-pointer"
                  >
                    ←
                  </button>
                )}
                {idx < safeScreenshots.length - 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = [...safeScreenshots];
                      [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                      onChange(next);
                    }}
                    title="Move later"
                    className="px-1.5 py-0.5 text-[11px] text-[#A3ADC0] hover:text-[#F5F6FC] rounded cursor-pointer"
                  >
                    →
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setReplaceIndex(idx);
                    replaceInputRef.current?.click();
                  }}
                  title="Replace screenshot from file"
                  className="p-1 text-[#A3ADC0] hover:text-[#F5F6FC] rounded cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onChange(safeScreenshots.filter((_, i) => i !== idx))}
                  title="Remove screenshot"
                  className="p-1 text-[#FF647C] hover:bg-[#FF647C]/15 rounded cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

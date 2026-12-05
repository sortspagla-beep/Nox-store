import React, { useEffect, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { getSafeDisplayImageUrl, getSafeHttpUrl } from '../lib/urlSafety';
import type { StoreAd } from '../types';

interface StoreAdModalProps {
  ad: StoreAd | null;
  onClose: () => void;
}

export function StoreAdModal({ ad, onClose }: StoreAdModalProps) {
  const [imageError, setImageError] = useState(false);

  useEffect(() => {
    setImageError(false);
  }, [ad?.id, ad?.imageUrl]);

  useEffect(() => {
    if (!ad) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ad, onClose]);

  if (!ad || !ad.active) return null;

  const safeImage =
    ad.adType !== 'text'
      ? getSafeDisplayImageUrl(ad.imageUrl, { allowDataUri: true })
      : null;
  const showImage = Boolean(safeImage) && !imageError;
  const trimmedText = (ad.textContent || '').trim();
  const showText = Boolean(trimmedText);
  const safeTargetUrl = getSafeHttpUrl(ad.targetUrl);

  if (!showImage && !showText) return null;

  const content = (
    <div className="flex flex-col">
      {showImage && safeImage && (
        <div className="w-full bg-[#F8FAFC] overflow-hidden">
          <img
            src={safeImage}
            alt={trimmedText || 'Store promotion'}
            referrerPolicy="no-referrer"
            onError={() => setImageError(true)}
            className="w-full max-h-[54vh] object-contain mx-auto block"
          />
        </div>
      )}

      {(showText || safeTargetUrl) && (
        <div className="p-4 sm:p-5 space-y-3 bg-white">
          {showText && (
            <p className="text-[15px] sm:text-base font-semibold text-[#0F172A] leading-snug whitespace-pre-wrap break-words pr-6">
              {trimmedText}
            </p>
          )}

          {safeTargetUrl && (
            <div className="pt-0.5">
              <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)] text-white text-xs sm:text-sm font-semibold shadow-sm">
                <span>Learn More</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Promotional announcement"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-[92vw] sm:max-w-md max-h-[86vh] overflow-y-auto rounded-[16px] bg-white shadow-2xl border border-white/60 ring-2 ring-[#7D2AE8]/30"
      >
        <div className="h-1 w-full bg-[linear-gradient(135deg,#7D2AE8_0%,#00C4CC_100%)]" />

        <button
          type="button"
          onClick={onClose}
          aria-label="Close promotion"
          className="absolute top-3 right-3 z-20 w-9 h-9 rounded-full bg-[#0F172A]/80 hover:bg-[#0F172A] text-white shadow-md flex items-center justify-center transition-transform active:scale-95 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        {safeTargetUrl ? (
          <a
            href={safeTargetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-[#7D2AE8]"
          >
            {content}
          </a>
        ) : (
          <div>{content}</div>
        )}
      </div>
    </div>
  );
}

export function getSafeHttpUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      !parsed.username &&
      !parsed.password
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function normalizeDisplayImageUrl(raw: string | null | undefined): string {
  return (raw || '').trim();
}

export function getSafeDisplayImageUrl(
  raw: string | null | undefined,
  options?: { allowDataUri?: boolean }
): string | null {
  const trimmed = normalizeDisplayImageUrl(raw);
  if (!trimmed) return null;
  // Images uploaded to Telegram are served same-origin via /api/photo/<file_id>.
  if (/^\/api\/photo\/[A-Za-z0-9_-]+$/.test(trimmed)) {
    return trimmed;
  }
  if (/^\/(uploads|assets)\/[A-Za-z0-9._/-]+$/i.test(trimmed) && !trimmed.includes('..')) {
    return trimmed;
  }
  if (
    options?.allowDataUri &&
    /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)
  ) {
    return trimmed;
  }
  return getSafeHttpUrl(trimmed);
}

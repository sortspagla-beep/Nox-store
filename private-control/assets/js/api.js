let currentCsrfToken = null;

async function ensureSession() {
  if (currentCsrfToken) return;
  const res = await fetch('/api/admin/session', {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  if (res.ok) {
    const data = await res.json().catch(() => ({}));
    currentCsrfToken = data.csrfToken || null;
  }
}

/**
 * @param {string} url
 * @param {RequestInit} [options]
 * @param {boolean} [isRetry]
 */
async function request(url, options = {}, isRetry = false) {
  const method = (options.method || 'GET').toUpperCase();
  const isMutation = method !== 'GET' && method !== 'HEAD';

  if (isMutation) {
    await ensureSession();
  }

  const headers = new Headers(options.headers || {});
  headers.set('Accept', 'application/json');

  if (isMutation) {
    headers.set('Content-Type', 'application/json');
    headers.set('X-Requested-With', 'XMLHttpRequest');
    if (currentCsrfToken) {
      headers.set('X-CSRF-Token', currentCsrfToken);
    }
  }

  const res = await fetch(url, {
    ...options,
    credentials: 'include',
    headers,
  });

  if ((res.status === 401 || res.status === 403) && isMutation && !isRetry) {
    currentCsrfToken = null;
    await ensureSession();
    return request(url, options, true);
  }

  const contentType = res.headers.get('content-type') || '';
  const rawText = await res.text().catch(() => '');
  let data = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      if (res.ok) {
        throw new Error(
          contentType.includes('text/html')
            ? 'API endpoint returned HTML instead of JSON. Check server or API rewrite configuration.'
            : 'Invalid JSON response received from server.'
        );
      }
    }
  }

  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function listApps() {
  const res = await request('/api/admin/apps');
  return Array.isArray(res?.apps) ? res.apps : [];
}

export async function createApp(payload) {
  const res = await request('/api/admin/apps', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.app;
}

export async function updateApp(id, payload) {
  const res = await request(`/api/admin/apps/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return res.app;
}

export async function updateAppStatus(id, status) {
  return request(`/api/admin/apps/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export async function updateAppFeatured(id, featured) {
  return request(`/api/admin/apps/${encodeURIComponent(id)}/featured`, {
    method: 'PATCH',
    body: JSON.stringify({ featured }),
  });
}

export async function deleteApp(id) {
  return request(`/api/admin/apps/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    body: JSON.stringify({}),
  });
}

export async function listCategories() {
  const res = await request('/api/admin/categories');
  return Array.isArray(res?.categories) ? res.categories : [];
}

export async function createCategory(payload) {
  const res = await request('/api/admin/categories', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.category;
}

export async function updateCategory(id, payload) {
  const res = await request(`/api/admin/categories/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return res.category;
}

export async function deleteCategory(id) {
  return request(`/api/admin/categories/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    body: JSON.stringify({}),
  });
}

export async function getSettings() {
  const res = await request('/api/admin/settings');
  return {
    storeName: res?.settings?.storeName || 'Nox Studio Store',
    tagline: res?.settings?.tagline || '',
    announcementText: res?.settings?.announcementText || '',
    supportEmail: res?.settings?.supportEmail || '',
    primaryCtaLabel: res?.settings?.primaryCtaLabel || 'Get App',
    maintenanceMode: Boolean(res?.settings?.maintenanceMode),
    featuredLimit: Number(res?.settings?.featuredLimit || 6),
    updatedAt: res?.settings?.updatedAt || new Date().toISOString(),
  };
}

export async function saveSettings(payload) {
  const res = await request('/api/admin/settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return res.settings;
}

export async function uploadImage(file) {
  const base64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
  const res = await request('/api/admin/upload-image', {
    method: 'POST',
    body: JSON.stringify({
      imageBase64: base64,
      name: file.name.replace(/\.[^.]+$/, ''),
    }),
  });
  return res.url;
}

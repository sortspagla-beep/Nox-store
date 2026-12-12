import './firebase.js';
import * as api from './api.js';

const state = {
  section: 'dashboard',
  apps: [],
  categories: [],
  settings: {
    storeName: 'Nox Studio Store',
    tagline: '',
    announcementText: '',
    supportEmail: '',
    primaryCtaLabel: 'Get App',
    maintenanceMode: false,
    featuredLimit: 6,
  },
  filterSearch: '',
  filterStatus: 'all',
  filterCategory: 'all',
  formScreenshots: [],
  slugEdited: false,
};

const el = (id) => document.getElementById(id);

function showToast(message, type = 'success') {
  const toast = el('toast');
  toast.textContent = message;
  toast.className = `toast ${type}`;
  toast.classList.remove('hidden');
  setTimeout(() => toast.classList.add('hidden'), 3800);
}

function toSlug(val) {
  return String(val || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function createTextEl(tag, text, className = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
}

function getSafeHttpUrl(raw) {
  const trimmed = String(raw || '').trim();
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

function getSafeImageUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (/^\/api\/photo\/[A-Za-z0-9_-]+$/.test(trimmed)) {
    return trimmed;
  }
  if (/^\/(uploads|assets)\/[A-Za-z0-9._/-]+$/i.test(trimmed) && !trimmed.includes('..')) {
    return trimmed;
  }
  return getSafeHttpUrl(trimmed);
}

async function refreshData() {
  const [apps, categories, settings] = await Promise.all([
    api.listApps(),
    api.listCategories(),
    api.getSettings(),
  ]);
  state.apps = Array.isArray(apps) ? apps : [];
  state.categories = Array.isArray(categories) ? categories : [];
  if (settings && typeof settings === 'object') {
    state.settings = { ...state.settings, ...settings };
  }
  renderCurrentSection();
}

function openConfirm(title, description, onConfirm) {
  el('confirm-title').textContent = title;
  el('confirm-desc').textContent = description;
  el('confirm-modal').classList.remove('hidden');

  const okBtn = el('confirm-ok-btn');
  const cancelBtn = el('confirm-cancel-btn');

  const cleanup = () => {
    el('confirm-modal').classList.add('hidden');
    okBtn.onclick = null;
    cancelBtn.onclick = null;
  };

  cancelBtn.onclick = cleanup;
  okBtn.onclick = async () => {
    okBtn.disabled = true;
    try {
      await onConfirm();
      cleanup();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      okBtn.disabled = false;
    }
  };
}

function renderPreviewModal(app) {
  const body = el('preview-modal-body');
  body.replaceChildren();

  const header = document.createElement('div');
  header.className = 'app-cell';

  const thumb = document.createElement('div');
  thumb.className = 'app-thumb';
  thumb.style.width = '56px';
  thumb.style.height = '56px';
  const safeThumbUrl = getSafeImageUrl(app.iconUrl);
  if (safeThumbUrl) {
    const img = document.createElement('img');
    img.src = safeThumbUrl;
    img.alt = app.name;
    img.referrerPolicy = 'no-referrer';
    thumb.appendChild(img);
  }
  header.appendChild(thumb);

  const info = document.createElement('div');
  info.appendChild(
    createTextEl(
      'div',
      `${app.category} · v${app.version} · ${app.status === 'published' ? 'Published' : 'Draft'}`,
      'small muted'
    )
  );
  info.appendChild(createTextEl('h3', app.name));
  info.appendChild(createTextEl('p', app.shortDescription, 'muted'));
  header.appendChild(info);
  body.appendChild(header);

  if (Array.isArray(app.screenshots) && app.screenshots.length > 0) {
    const safeShots = app.screenshots.map(getSafeImageUrl).filter(Boolean);
    if (safeShots.length > 0) {
      const grid = document.createElement('div');
      grid.className = 'screenshots-grid';
      safeShots.forEach((src) => {
        const box = document.createElement('div');
        box.className = 'screenshot-item';
        const img = document.createElement('img');
        img.src = src;
        img.alt = app.name;
        img.referrerPolicy = 'no-referrer';
        box.appendChild(img);
        grid.appendChild(box);
      });
      body.appendChild(grid);
    }
  }

  const desc = createTextEl('p', app.fullDescription);
  desc.style.whiteSpace = 'pre-line';
  body.appendChild(desc);

  const footer = document.createElement('div');
  footer.className = 'inline-between';
  footer.appendChild(createTextEl('span', `/${app.slug}`, 'mono small muted'));

  const actions = document.createElement('div');
  actions.className = 'actions-cell';
  const safeExternalUrl = getSafeHttpUrl(app.externalUrl);
  if (safeExternalUrl) {
    const link = document.createElement('a');
    link.href = safeExternalUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'btn btn-secondary';
    link.textContent = 'Open URL';
    actions.appendChild(link);
  }

  const editBtn = createTextEl('button', 'Edit', 'btn btn-primary');
  editBtn.type = 'button';
  editBtn.onclick = () => {
    el('preview-modal').classList.add('hidden');
    openAppForm(app);
  };
  actions.appendChild(editBtn);
  footer.appendChild(actions);
  body.appendChild(footer);

  el('preview-modal').classList.remove('hidden');
}

function renderIconPreview(url) {
  const box = el('icon-preview-box');
  box.replaceChildren();
  const clearBtn = el('clear-icon-btn');
  const safeUrl = getSafeImageUrl(url);
  if (safeUrl) {
    const img = document.createElement('img');
    img.src = safeUrl;
    img.alt = 'App icon';
    img.referrerPolicy = 'no-referrer';
    box.appendChild(img);
    clearBtn.classList.remove('hidden');
  } else {
    clearBtn.classList.add('hidden');
  }
}

function renderFormScreenshots() {
  const grid = el('screenshots-grid');
  grid.replaceChildren();
  state.formScreenshots.forEach((url, index) => {
    const item = document.createElement('div');
    item.className = 'screenshot-item';

    const safeUrl = getSafeImageUrl(url);
    if (safeUrl) {
      const img = document.createElement('img');
      img.src = safeUrl;
      img.alt = `Screenshot ${index + 1}`;
      img.referrerPolicy = 'no-referrer';
      item.appendChild(img);
    }

    const actions = document.createElement('div');
    actions.className = 'screenshot-actions';

    const removeBtn = createTextEl('button', 'Remove');
    removeBtn.type = 'button';
    removeBtn.onclick = () => {
      state.formScreenshots = state.formScreenshots.filter((_, i) => i !== index);
      renderFormScreenshots();
    };
    actions.appendChild(removeBtn);
    item.appendChild(actions);
    grid.appendChild(item);
  });
}

function openAppForm(editingApp = null) {
  const catSelect = el('app-category');
  catSelect.replaceChildren();
  state.categories.forEach((cat) => {
    const opt = document.createElement('option');
    opt.value = cat.name;
    opt.textContent = cat.name;
    catSelect.appendChild(opt);
  });
  if (editingApp && editingApp.category && !state.categories.some((c) => c.name === editingApp.category)) {
    const opt = document.createElement('option');
    opt.value = editingApp.category;
    opt.textContent = editingApp.category;
    catSelect.appendChild(opt);
  }
  if (catSelect.options.length === 0) {
    const opt = document.createElement('option');
    opt.value = 'General';
    opt.textContent = 'General';
    catSelect.appendChild(opt);
  }

  el('app-form-error').classList.add('hidden');
  el('icon-upload-status').textContent = '';
  el('screenshots-upload-status').textContent = '';

  if (editingApp) {
    el('app-modal-title').textContent = `Edit Application — ${editingApp.name}`;
    el('app-modal-subtitle').textContent = 'Updates the existing Firestore document in place.';
    el('app-id').value = editingApp.id;
    el('app-name').value = editingApp.name;
    el('app-slug').value = editingApp.slug;
    state.slugEdited = true;
    el('app-icon-url').value = editingApp.iconUrl;
    renderIconPreview(editingApp.iconUrl);
    catSelect.value = editingApp.category;
    el('app-version').value = editingApp.version;
    el('app-status').value = editingApp.status;
    el('app-external-url').value = editingApp.externalUrl;
    el('app-short-desc').value = editingApp.shortDescription;
    el('app-full-desc').value = editingApp.fullDescription;
    el('app-featured').checked = Boolean(editingApp.featured);
    state.formScreenshots = [...(editingApp.screenshots || [])];
  } else {
    el('app-modal-title').textContent = 'Add New Application';
    el('app-modal-subtitle').textContent = 'Creates a new application entry in Nox Studio Store.';
    el('app-id').value = '';
    el('app-name').value = '';
    el('app-slug').value = '';
    state.slugEdited = false;
    el('app-icon-url').value = '';
    renderIconPreview('');
    el('app-version').value = '1.0.0';
    el('app-status').value = 'draft';
    el('app-external-url').value = '';
    el('app-short-desc').value = '';
    el('app-full-desc').value = '';
    el('app-featured').checked = false;
    state.formScreenshots = [];
  }

  renderFormScreenshots();
  el('app-modal').classList.remove('hidden');
}

async function submitAppForm(overrideStatus) {
  const errBox = el('app-form-error');
  errBox.classList.add('hidden');

  const id = el('app-id').value.trim();
  const payload = {
    name: el('app-name').value.trim(),
    slug: toSlug(el('app-slug').value.trim() || el('app-name').value.trim()),
    iconUrl: el('app-icon-url').value.trim(),
    category: el('app-category').value.trim(),
    version: el('app-version').value.trim(),
    status: overrideStatus || el('app-status').value,
    externalUrl: el('app-external-url').value.trim(),
    shortDescription: el('app-short-desc').value.trim(),
    fullDescription: el('app-full-desc').value.trim(),
    screenshots: state.formScreenshots,
    featured: el('app-featured').checked,
  };

  try {
    if (id) {
      await api.updateApp(id, payload);
      showToast(`Updated "${payload.name}".`);
    } else {
      await api.createApp(payload);
      showToast(`Created "${payload.name}".`);
    }
    el('app-modal').classList.add('hidden');
    await refreshData();
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  }
}

function buildAppsTable(appsList) {
  const card = document.createElement('div');
  card.className = 'table-card';

  if (appsList.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state stack-md';
    empty.appendChild(createTextEl('p', 'No applications found', 'strong'));
    empty.appendChild(createTextEl('p', 'Add an application or adjust your filters.', 'muted'));
    const btn = createTextEl('button', 'Add Application', 'btn btn-primary');
    btn.type = 'button';
    btn.style.alignSelf = 'center';
    btn.onclick = () => openAppForm(null);
    empty.appendChild(btn);
    card.appendChild(empty);
    return card;
  }

  const scroll = document.createElement('div');
  scroll.className = 'table-scroll';
  const table = document.createElement('table');

  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  ['Application', 'Category', 'Version', 'Status', 'Featured', 'Updated', 'Actions'].forEach((h) => {
    headRow.appendChild(createTextEl('th', h));
  });
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  appsList.forEach((app) => {
    const tr = document.createElement('tr');

    const appTd = document.createElement('td');
    const cell = document.createElement('div');
    cell.className = 'app-cell';
    const thumb = document.createElement('div');
    thumb.className = 'app-thumb';
    const safeIconUrl = getSafeImageUrl(app.iconUrl);
    if (safeIconUrl) {
      const img = document.createElement('img');
      img.src = safeIconUrl;
      img.alt = app.name;
      img.referrerPolicy = 'no-referrer';
      thumb.appendChild(img);
    }
    cell.appendChild(thumb);

    const meta = document.createElement('div');
    const nameBtn = createTextEl('button', app.name, 'link-btn strong');
    nameBtn.type = 'button';
    nameBtn.onclick = () => openAppForm(app);
    meta.appendChild(nameBtn);
    meta.appendChild(createTextEl('div', `/${app.slug}`, 'mono small muted'));
    cell.appendChild(meta);
    appTd.appendChild(cell);
    tr.appendChild(appTd);

    tr.appendChild(createTextEl('td', app.category, 'muted'));
    tr.appendChild(createTextEl('td', `v${app.version}`, 'mono small'));

    const statusTd = document.createElement('td');
    const statusBtn = createTextEl(
      'button',
      app.status === 'published' ? 'Published' : 'Draft',
      `link-btn small ${app.status === 'published' ? 'text-success' : 'muted'}`
    );
    statusBtn.type = 'button';
    statusBtn.onclick = async () => {
      const next = app.status === 'published' ? 'draft' : 'published';
      await api.updateAppStatus(app.id, next);
      showToast(`"${app.name}" marked as ${next}.`);
      await refreshData();
    };
    statusTd.appendChild(statusBtn);
    tr.appendChild(statusTd);

    const featTd = document.createElement('td');
    const featBtn = createTextEl(
      'button',
      app.featured ? 'Featured' : 'Standard',
      `link-btn small ${app.featured ? 'text-accent' : 'muted'}`
    );
    featBtn.type = 'button';
    featBtn.onclick = async () => {
      await api.updateAppFeatured(app.id, !app.featured);
      showToast(app.featured ? `Removed featured from "${app.name}".` : `Featured "${app.name}".`);
      await refreshData();
    };
    featTd.appendChild(featBtn);
    tr.appendChild(featTd);

    tr.appendChild(createTextEl('td', new Date(app.updatedAt).toLocaleDateString(), 'mono small muted'));

    const actTd = document.createElement('td');
    const acts = document.createElement('div');
    acts.className = 'actions-cell';

    const prevBtn = createTextEl('button', 'Preview', 'btn btn-secondary');
    prevBtn.type = 'button';
    prevBtn.onclick = () => renderPreviewModal(app);
    acts.appendChild(prevBtn);

    const editBtn = createTextEl('button', 'Edit', 'btn btn-secondary');
    editBtn.type = 'button';
    editBtn.onclick = () => openAppForm(app);
    acts.appendChild(editBtn);

    const delBtn = createTextEl('button', 'Delete', 'btn btn-secondary text-danger');
    delBtn.type = 'button';
    delBtn.onclick = () => {
      openConfirm(
        `Delete "${app.name}"?`,
        'This permanently deletes the application from Firestore.',
        async () => {
          await api.deleteApp(app.id);
          showToast(`Deleted "${app.name}".`);
          await refreshData();
        }
      );
    };
    acts.appendChild(delBtn);

    actTd.appendChild(acts);
    tr.appendChild(actTd);
    tbody.appendChild(tr);
  });

  table.appendChild(tbody);
  scroll.appendChild(table);
  card.appendChild(scroll);
  return card;
}

function renderDashboard(root) {
  const published = state.apps.filter((a) => a.status === 'published').length;
  const drafts = state.apps.filter((a) => a.status === 'draft').length;
  const featured = state.apps.filter((a) => a.featured).length;

  const kpis = document.createElement('section');
  kpis.className = 'kpi-grid';
  [
    { label: 'Total Applications', value: state.apps.length, cls: '' },
    { label: 'Published Applications', value: published, cls: 'text-success' },
    { label: 'Draft Applications', value: drafts, cls: '' },
    { label: 'Featured Applications', value: featured, cls: 'text-accent' },
  ].forEach((kpi) => {
    const card = document.createElement('div');
    card.className = 'card';
    card.appendChild(createTextEl('div', kpi.label, 'kpi-label'));
    card.appendChild(createTextEl('div', String(kpi.value), `kpi-value ${kpi.cls}`));
    kpis.appendChild(card);
  });
  root.appendChild(kpis);

  const head = document.createElement('div');
  head.className = 'section-header';
  head.appendChild(createTextEl('h2', 'Recently Updated Applications'));
  root.appendChild(head);

  const recent = [...state.apps]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6);
  root.appendChild(buildAppsTable(recent));
}

function renderAppsSection(root, featuredOnly = false) {
  const header = document.createElement('div');
  header.className = 'section-header';
  header.appendChild(
    createTextEl('h2', featuredOnly ? 'Featured Applications' : 'All Applications')
  );
  root.appendChild(header);

  const toolbar = document.createElement('div');
  toolbar.className = 'toolbar';

  const filters = document.createElement('div');
  filters.className = 'toolbar-filters';

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.placeholder = 'Search applications...';
  searchInput.value = state.filterSearch;
  searchInput.oninput = (e) => {
    state.filterSearch = e.target.value;
    renderCurrentSection();
  };
  filters.appendChild(searchInput);

  const catSelect = document.createElement('select');
  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = 'All Categories';
  catSelect.appendChild(allOpt);
  state.categories.forEach((c) => {
    const opt = document.createElement('option');
    opt.value = c.name;
    opt.textContent = c.name;
    catSelect.appendChild(opt);
  });
  catSelect.value = state.filterCategory;
  catSelect.onchange = (e) => {
    state.filterCategory = e.target.value;
    renderCurrentSection();
  };
  filters.appendChild(catSelect);
  toolbar.appendChild(filters);

  const seg = document.createElement('div');
  seg.className = 'segmented';
  ['all', 'published', 'draft'].forEach((tab) => {
    const btn = createTextEl(
      'button',
      tab === 'all' ? 'All' : tab === 'published' ? 'Published' : 'Drafts',
      state.filterStatus === tab ? 'active' : ''
    );
    btn.type = 'button';
    btn.onclick = () => {
      state.filterStatus = tab;
      renderCurrentSection();
    };
    seg.appendChild(btn);
  });
  toolbar.appendChild(seg);
  root.appendChild(toolbar);

  const q = state.filterSearch.trim().toLowerCase();
  const filtered = state.apps.filter((app) => {
    if (featuredOnly && !app.featured) return false;
    if (state.filterStatus !== 'all' && app.status !== state.filterStatus) return false;
    if (state.filterCategory !== 'all' && app.category !== state.filterCategory) return false;
    if (q && !app.name.toLowerCase().includes(q) && !app.slug.toLowerCase().includes(q)) return false;
    return true;
  });

  root.appendChild(buildAppsTable(filtered));
}

function renderCategoriesSection(root) {
  const header = document.createElement('div');
  header.className = 'section-header';
  header.appendChild(createTextEl('h2', 'Store Categories'));

  const addForm = document.createElement('form');
  addForm.className = 'inline-row';
  const nameIn = document.createElement('input');
  nameIn.type = 'text';
  nameIn.placeholder = 'New category name';
  nameIn.required = true;
  const descIn = document.createElement('input');
  descIn.type = 'text';
  descIn.placeholder = 'Description (optional)';
  const submitBtn = createTextEl('button', 'Add Category', 'btn btn-primary');
  submitBtn.type = 'submit';
  addForm.append(nameIn, descIn, submitBtn);

  addForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api.createCategory({
        name: nameIn.value.trim(),
        description: descIn.value.trim(),
        order: state.categories.length,
      });
      showToast('Category created.');
      await refreshData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  header.appendChild(addForm);
  root.appendChild(header);

  const card = document.createElement('div');
  card.className = 'table-card';
  const scroll = document.createElement('div');
  scroll.className = 'table-scroll';
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const hRow = document.createElement('tr');
  ['Name', 'Slug', 'Description', 'Applications', 'Actions'].forEach((h) =>
    hRow.appendChild(createTextEl('th', h))
  );
  thead.appendChild(hRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  state.categories.forEach((cat) => {
    const tr = document.createElement('tr');
    tr.appendChild(createTextEl('td', cat.name, 'strong'));
    tr.appendChild(createTextEl('td', cat.slug, 'mono small muted'));
    tr.appendChild(createTextEl('td', cat.description || '—', 'muted'));
    const count = state.apps.filter((a) => a.category.toLowerCase() === cat.name.toLowerCase()).length;
    tr.appendChild(createTextEl('td', String(count), 'mono'));

    const actTd = document.createElement('td');
    const delBtn = createTextEl('button', 'Delete', 'btn btn-secondary text-danger');
    delBtn.type = 'button';
    delBtn.onclick = () => {
      openConfirm(`Delete category "${cat.name}"?`, 'This removes the category document.', async () => {
        await api.deleteCategory(cat.id);
        showToast('Category deleted.');
        await refreshData();
      });
    };
    actTd.appendChild(delBtn);
    tr.appendChild(actTd);
    tbody.appendChild(tr);
  });

  table.appendChild(tbody);
  scroll.appendChild(table);
  card.appendChild(scroll);
  root.appendChild(card);
}

function renderSettingsSection(root) {
  const header = document.createElement('div');
  header.className = 'section-header';
  header.appendChild(createTextEl('h2', 'Store Settings'));
  root.appendChild(header);

  const form = document.createElement('form');
  form.className = 'card stack-md';
  form.style.maxWidth = '680px';

  const makeField = (label, inputEl) => {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    const lbl = createTextEl('label', label);
    wrap.append(lbl, inputEl);
    return wrap;
  };

  const nameIn = document.createElement('input');
  nameIn.type = 'text';
  nameIn.value = state.settings.storeName || '';

  const taglineIn = document.createElement('input');
  taglineIn.type = 'text';
  taglineIn.value = state.settings.tagline || '';

  const emailIn = document.createElement('input');
  emailIn.type = 'email';
  emailIn.value = state.settings.supportEmail || '';

  const ctaIn = document.createElement('input');
  ctaIn.type = 'text';
  ctaIn.value = state.settings.primaryCtaLabel || 'Get App';

  const bannerIn = document.createElement('input');
  bannerIn.type = 'text';
  bannerIn.value = state.settings.announcementText || '';

  const maintWrap = document.createElement('div');
  maintWrap.className = 'toggle-row';
  maintWrap.appendChild(createTextEl('span', 'Maintenance Mode'));
  const maintCheck = document.createElement('input');
  maintCheck.type = 'checkbox';
  maintCheck.checked = Boolean(state.settings.maintenanceMode);
  maintWrap.appendChild(maintCheck);

  const saveBtn = createTextEl('button', 'Save Settings', 'btn btn-primary');
  saveBtn.type = 'submit';

  form.append(
    makeField('Store Name', nameIn),
    makeField('Tagline', taglineIn),
    makeField('Support Email', emailIn),
    makeField('Primary CTA Label', ctaIn),
    makeField('Announcement Banner', bannerIn),
    maintWrap,
    saveBtn
  );

  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      state.settings = await api.saveSettings({
        storeName: nameIn.value.trim(),
        tagline: taglineIn.value.trim(),
        supportEmail: emailIn.value.trim(),
        primaryCtaLabel: ctaIn.value.trim() || 'Get App',
        announcementText: bannerIn.value.trim(),
        maintenanceMode: maintCheck.checked,
        featuredLimit: state.settings.featuredLimit || 6,
      });
      showToast('Store settings saved.');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  root.appendChild(form);
}

function renderCurrentSection() {
  const titles = {
    dashboard: 'Dashboard',
    apps: 'All Applications',
    categories: 'Categories',
    featured: 'Featured Applications',
    settings: 'Store Settings',
  };
  el('section-title').textContent = titles[state.section] || 'Dashboard';

  document.querySelectorAll('.nav-link[data-nav]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-nav') === state.section);
  });

  const root = el('main-content');
  root.replaceChildren();

  if (state.section === 'dashboard') renderDashboard(root);
  else if (state.section === 'apps') renderAppsSection(root, false);
  else if (state.section === 'featured') renderAppsSection(root, true);
  else if (state.section === 'categories') renderCategoriesSection(root);
  else if (state.section === 'settings') renderSettingsSection(root);
}

function wireEvents() {
  document.querySelectorAll('.nav-link[data-nav]').forEach((btn) => {
    btn.onclick = () => {
      const target = btn.getAttribute('data-nav');
      el('sidebar').classList.remove('open');
      el('mobile-backdrop').classList.add('hidden');
      if (target === 'create') {
        openAppForm(null);
        return;
      }
      state.section = target;
      renderCurrentSection();
    };
  });

  el('open-mobile-nav').onclick = () => {
    el('sidebar').classList.add('open');
    el('mobile-backdrop').classList.remove('hidden');
  };
  el('close-mobile-nav').onclick = () => {
    el('sidebar').classList.remove('open');
    el('mobile-backdrop').classList.add('hidden');
  };
  el('mobile-backdrop').onclick = () => {
    el('sidebar').classList.remove('open');
    el('mobile-backdrop').classList.add('hidden');
  };

  el('header-new-app-btn').onclick = () => openAppForm(null);
  el('close-app-modal').onclick = () => el('app-modal').classList.add('hidden');
  el('cancel-app-modal').onclick = () => el('app-modal').classList.add('hidden');
  el('close-preview-modal').onclick = () => el('preview-modal').classList.add('hidden');

  el('app-name').oninput = (e) => {
    if (!state.slugEdited) {
      el('app-slug').value = toSlug(e.target.value);
    }
  };
  el('app-slug').oninput = () => {
    state.slugEdited = true;
  };
  el('app-icon-url').oninput = (e) => renderIconPreview(e.target.value.trim());
  el('clear-icon-btn').onclick = () => {
    el('app-icon-url').value = '';
    renderIconPreview('');
  };

  el('upload-icon-btn').onclick = () => el('app-icon-file').click();
  el('app-icon-file').onchange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    el('icon-upload-progress').classList.remove('hidden');
    el('icon-upload-status').textContent = 'Uploading to Telegram...';
    try {
      const url = await api.uploadImage(file);
      el('app-icon-url').value = url;
      renderIconPreview(url);
      el('icon-upload-status').textContent = 'Uploaded to Telegram.';
    } catch (err) {
      el('icon-upload-status').textContent = err.message;
    } finally {
      el('icon-upload-progress').classList.add('hidden');
    }
  };

  el('upload-screenshots-btn').onclick = () => el('screenshots-file-input').click();
  el('screenshots-file-input').onchange = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    el('screenshots-upload-progress').classList.remove('hidden');
    el('screenshots-upload-status').textContent = 'Uploading screenshots...';
    try {
      for (const file of files) {
        const url = await api.uploadImage(file);
        state.formScreenshots.push(url);
      }
      state.formScreenshots = state.formScreenshots.slice(0, 12);
      renderFormScreenshots();
      el('screenshots-upload-status').textContent = 'Screenshots uploaded.';
    } catch (err) {
      el('screenshots-upload-status').textContent = err.message;
    } finally {
      el('screenshots-upload-progress').classList.add('hidden');
    }
  };

  el('add-screenshot-url-btn').onclick = () => {
    const rawUrl = el('manual-screenshot-url').value.trim();
    const safeUrl = getSafeImageUrl(rawUrl);
    if (!rawUrl) return;
    if (!safeUrl) {
      showToast('Enter a valid https:// or http:// image URL.', 'error');
      return;
    }
    state.formScreenshots.push(safeUrl);
    state.formScreenshots = state.formScreenshots.slice(0, 12);
    el('manual-screenshot-url').value = '';
    renderFormScreenshots();
  };

  el('save-draft-btn').onclick = () => submitAppForm('draft');
  el('app-form').onsubmit = (e) => {
    e.preventDefault();
    const isEditing = Boolean(el('app-id').value.trim());
    submitAppForm(isEditing ? el('app-status').value : 'published');
  };
}

async function bootstrap() {
  wireEvents();
  try {
    await refreshData();
  } catch (err) {
    const root = el('main-content');
    if (root) {
      root.replaceChildren();
      const notice = document.createElement('div');
      notice.className = 'card empty-state stack-md';
      notice.appendChild(createTextEl('p', 'Sign-in required', 'strong'));
      notice.appendChild(
        createTextEl(
          'p',
          err?.message || 'Please sign in via Nox Studio Control with your authorized Google account.',
          'muted'
        )
      );
      root.appendChild(notice);
    }
    showToast(err.message || 'Failed to load store data.', 'error');
  }
}

bootstrap();

import React, { useMemo, useState } from 'react';
import { Eye, Pencil, Trash2, Star, Search, Plus, GitBranch } from 'lucide-react';
import { getSafeDisplayImageUrl } from '../lib/urlSafety';
import type { Category, StudioApp } from '../types';

interface AppsTableViewProps {
  title: string;
  subtitle: string;
  apps: StudioApp[];
  categories: Category[];
  featuredOnly?: boolean;
  onCreateNew: () => void;
  onEdit: (app: StudioApp) => void;
  onAddVersion: (app: StudioApp) => void;
  onPreview: (app: StudioApp) => void;
  onDelete: (app: StudioApp) => void;
  onToggleStatus: (app: StudioApp) => Promise<void>;
  onToggleFeatured: (app: StudioApp) => Promise<void>;
}

export function AppsTableView({
  title,
  subtitle,
  apps = [],
  categories = [],
  featuredOnly = false,
  onCreateNew,
  onEdit,
  onAddVersion,
  onPreview,
  onDelete,
  onToggleStatus,
  onToggleFeatured,
}: AppsTableViewProps) {
  const safeApps = Array.isArray(apps) ? apps : [];
  const safeCategories = Array.isArray(categories) ? categories : [];
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all');
  const [categoryFilter, setCategoryFilter] = useState('all');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return safeApps.filter((app) => {
      if (featuredOnly && !app.featured) return false;
      if (statusFilter !== 'all' && app.status !== statusFilter) return false;
      if (categoryFilter !== 'all' && app.category !== categoryFilter) return false;
      if (
        q &&
        !(app.name || '').toLowerCase().includes(q) &&
        !(app.slug || '').toLowerCase().includes(q) &&
        !(app.category || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [safeApps, featuredOnly, statusFilter, categoryFilter, search]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-[#F5F6FC]">{title}</h2>
          <p className="text-sm text-[#A3ADC0]">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={onCreateNew}
          className="px-4 py-2 bg-[#8B7CFF] hover:bg-[#5E6BFF] text-[#090B12] text-sm font-semibold rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Add Application</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#141927] border border-[#252D40] rounded-xl p-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-[#A3ADC0] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, slug, or category..."
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg pl-9 pr-3 py-2 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
            />
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            className="bg-[#0E111B] border border-[#252D40] rounded-lg px-3 py-2 text-sm text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
          >
            <option value="all">All Categories</option>
            {safeCategories.map((c) => (
              <option key={c.id} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#0E111B] border border-[#252D40] rounded-lg">
          {(['all', 'published', 'draft'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                statusFilter === tab
                  ? 'bg-[#1B2232] text-[#F5F6FC]'
                  : 'text-[#A3ADC0] hover:text-[#F5F6FC]'
              }`}
            >
              {tab === 'all' ? 'All' : tab === 'published' ? 'Published' : 'Drafts'}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-[#141927] border border-[#252D40] rounded-xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <p className="text-sm font-medium text-[#F5F6FC]">
              {safeApps.length === 0
                ? 'No applications in Nox Studio Store yet'
                : 'No applications match the active filters'}
            </p>
            <p className="text-sm text-[#A3ADC0] max-w-md mx-auto">
              {safeApps.length === 0
                ? 'Add your first application to populate the store catalog.'
                : 'Adjust your search query or status filter to view other listings.'}
            </p>
            {safeApps.length === 0 && (
              <button
                type="button"
                onClick={onCreateNew}
                className="mt-2 px-4 py-2 bg-[#1B2232] hover:bg-[#252D40] border border-[#252D40] text-sm font-medium text-[#F5F6FC] rounded-lg cursor-pointer"
              >
                Add First Application
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#252D40] bg-[#0E111B] text-xs font-medium text-[#A3ADC0]">
                  <th className="py-3 px-4">Application</th>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4">Version</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Featured</th>
                  <th className="py-3 px-4">Updated</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#252D40] text-sm">
                {filtered.map((app) => (
                  <tr key={app.id} className="hover:bg-[#1B2232]/50 transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3 min-w-[200px]">
                        <div className="w-9 h-9 rounded-lg bg-[#0E111B] border border-[#252D40] overflow-hidden shrink-0 flex items-center justify-center">
                          {getSafeDisplayImageUrl(app.iconUrl) ? (
                            <img
                              src={getSafeDisplayImageUrl(app.iconUrl) || undefined}
                              alt={app.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span className="text-xs font-semibold text-[#8B7CFF]">
                              {app.name.slice(0, 2).toUpperCase()}
                            </span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onEdit(app)}
                            className="font-medium text-[#F5F6FC] hover:text-[#8B7CFF] truncate max-w-[220px] block text-left cursor-pointer transition-colors"
                          >
                            {app.name}
                          </button>
                          <div className="text-xs font-mono text-[#A3ADC0] truncate max-w-[220px]">
                            /{app.slug}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-[#A3ADC0] whitespace-nowrap">
                      {app.category}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#F5F6FC] whitespace-nowrap">
                      <span>v{app.version}</span>
                      {Array.isArray(app.versions) && app.versions.length > 0 && (
                        <span className="ml-1.5 text-[11px] text-[#A3ADC0]">
                          (+{app.versions.length})
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onToggleStatus(app)}
                        title={
                          app.status === 'published'
                            ? 'Click to unpublish (set to draft)'
                            : 'Click to publish live'
                        }
                        className={`text-xs font-medium cursor-pointer hover:underline ${
                          app.status === 'published' ? 'text-[#40D9A0]' : 'text-[#A3ADC0]'
                        }`}
                      >
                        {app.status === 'published' ? 'Published' : 'Draft'}
                      </button>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onToggleFeatured(app)}
                        aria-label={
                          app.featured ? `Remove featured from ${app.name}` : `Feature ${app.name}`
                        }
                        className={`inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer ${
                          app.featured
                            ? 'text-[#8B7CFF]'
                            : 'text-[#A3ADC0]/60 hover:text-[#A3ADC0]'
                        }`}
                      >
                        <Star
                          className={`w-3.5 h-3.5 ${app.featured ? 'fill-[#8B7CFF]' : ''}`}
                        />
                        <span>{app.featured ? 'Featured' : 'Standard'}</span>
                      </button>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#A3ADC0] whitespace-nowrap">
                      {new Date(app.updatedAt).toLocaleDateString()}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onAddVersion(app)}
                          aria-label={`Add new version to ${app.name}`}
                          className="px-2.5 py-1.5 text-xs font-medium text-[#8B7CFF] bg-[#8B7CFF]/10 hover:bg-[#8B7CFF]/20 border border-[#8B7CFF]/30 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <GitBranch className="w-3.5 h-3.5" />
                          <span>New Version</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onPreview(app)}
                          aria-label={`Preview ${app.name}`}
                          className="p-2 text-[#A3ADC0] hover:text-[#F5F6FC] hover:bg-[#1B2232] rounded-lg transition-colors cursor-pointer"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onEdit(app)}
                          aria-label={`Edit ${app.name}`}
                          className="px-2.5 py-1.5 text-xs font-medium text-[#F5F6FC] bg-[#1B2232] hover:bg-[#252D40] border border-[#252D40] rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDelete(app)}
                          aria-label={`Delete ${app.name}`}
                          className="p-2 text-[#A3ADC0] hover:text-[#FF647C] hover:bg-[#FF647C]/10 rounded-lg transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

import React, { useState } from 'react';
import { Plus, Pencil, Trash2, Loader2, X } from 'lucide-react';
import type { Category, StudioApp } from '../types';
import { createCategory, updateCategory, deleteCategory } from '../lib/api';
import { ConfirmModal } from './ConfirmModal';

interface CategoriesViewProps {
  categories: Category[];
  apps: StudioApp[];
  onRefresh: () => Promise<void>;
  onNotify: (message: string, type?: 'success' | 'error') => void;
}

export function CategoriesView({
  categories = [],
  apps = [],
  onRefresh,
  onNotify,
}: CategoriesViewProps) {
  const safeCategories = Array.isArray(categories) ? categories : [];
  const safeApps = Array.isArray(apps) ? apps : [];
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Category | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [order, setOrder] = useState(0);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deletingTarget, setDeletingTarget] = useState<Category | null>(null);

  function openCreate() {
    setEditing(null);
    setName('');
    setSlug('');
    setDescription('');
    setOrder(safeCategories.length);
    setFormError(null);
    setModalOpen(true);
  }

  function openEdit(cat: Category) {
    setEditing(cat);
    setName(cat.name);
    setSlug(cat.slug);
    setDescription(cat.description);
    setOrder(cat.order);
    setFormError(null);
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2) {
      setFormError('Category name must be at least 2 characters.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      if (editing) {
        await updateCategory(editing.id, {
          name: name.trim(),
          slug: slug.trim() || undefined,
          description: description.trim(),
          order: Number(order) || 0,
        });
        onNotify(`Category "${name.trim()}" updated.`);
      } else {
        await createCategory({
          name: name.trim(),
          slug: slug.trim() || undefined,
          description: description.trim(),
          order: Number(order) || 0,
        });
        onNotify(`Category "${name.trim()}" created.`);
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      setFormError((err as Error).message || 'Failed to save category.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!deletingTarget) return;
    try {
      await deleteCategory(deletingTarget.id);
      onNotify(`Category "${deletingTarget.name}" deleted.`);
      setDeletingTarget(null);
      await onRefresh();
    } catch (err) {
      onNotify((err as Error).message || 'Failed to delete category.', 'error');
    }
  }

  function getAppCount(categoryName: string): number {
    return safeApps.filter((a) => (a.category || '').toLowerCase() === categoryName.toLowerCase()).length;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-[#F5F6FC]">Store Categories</h2>
          <p className="text-sm text-[#A3ADC0]">
            Organize Nox Studio Store listings. Changes sync to the shared categories collection.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="px-4 py-2 bg-[#8B7CFF] hover:bg-[#5E6BFF] text-[#090B12] text-sm font-semibold rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Add Category</span>
        </button>
      </div>

      <div className="bg-[#141927] border border-[#252D40] rounded-xl overflow-hidden">
        {safeCategories.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <p className="text-sm font-medium text-[#F5F6FC]">No categories created yet</p>
            <p className="text-sm text-[#A3ADC0] max-w-md mx-auto">
              Create categories to group applications in Nox Studio Store.
            </p>
            <button
              type="button"
              onClick={openCreate}
              className="mt-2 px-4 py-2 bg-[#1B2232] hover:bg-[#252D40] border border-[#252D40] text-sm font-medium text-[#F5F6FC] rounded-lg cursor-pointer"
            >
              Create First Category
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#252D40] bg-[#0E111B] text-xs font-medium text-[#A3ADC0]">
                  <th className="py-3 px-4">Order</th>
                  <th className="py-3 px-4">Category Name</th>
                  <th className="py-3 px-4">Slug</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4 text-right">Applications</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#252D40] text-sm">
                {safeCategories.map((cat) => (
                  <tr key={cat.id} className="hover:bg-[#1B2232]/50 transition-colors">
                    <td className="py-3 px-4 font-mono tabular-nums text-[#A3ADC0]">
                      {cat.order}
                    </td>
                    <td className="py-3 px-4 font-medium text-[#F5F6FC] whitespace-nowrap">
                      {cat.name}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#A3ADC0] whitespace-nowrap">
                      {cat.slug}
                    </td>
                    <td className="py-3 px-4 text-[#A3ADC0] max-w-xs truncate">
                      {cat.description || '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-[#F5F6FC]">
                      {getAppCount(cat.name)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEdit(cat)}
                          aria-label={`Edit ${cat.name}`}
                          className="p-2 text-[#A3ADC0] hover:text-[#F5F6FC] hover:bg-[#1B2232] rounded-lg transition-colors cursor-pointer"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingTarget(cat)}
                          aria-label={`Delete ${cat.name}`}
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

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 bg-[#090B12]/80 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-[#141927] border border-[#252D40] rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#252D40] bg-[#0E111B]">
              <h3 className="text-base font-semibold text-[#F5F6FC]">
                {editing ? 'Edit Category' : 'Add Category'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 text-[#A3ADC0] hover:text-[#F5F6FC] rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
                  Name <span className="text-[#FF647C]">*</span>
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Creative Tools"
                  className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
                  Slug (optional, auto-generated if empty)
                </label>
                <input
                  type="text"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="creative-tools"
                  className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm font-mono text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
                  Description
                </label>
                <textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Brief description of this category..."
                  className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
                  Display Order
                </label>
                <input
                  type="number"
                  value={order}
                  onChange={(e) => setOrder(Number(e.target.value))}
                  className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm font-mono text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
                />
              </div>

              {formError && (
                <div className="bg-[#FF647C]/10 border border-[#FF647C]/40 text-[#FF647C] text-sm rounded-lg px-3.5 py-2">
                  {formError}
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-sm text-[#A3ADC0] bg-[#1B2232] border border-[#252D40] rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-sm font-semibold text-[#090B12] bg-[#8B7CFF] hover:bg-[#5E6BFF] rounded-lg flex items-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{editing ? 'Update Category' : 'Create Category'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deletingTarget)}
        title={`Delete "${deletingTarget?.name}"?`}
        description="Deleting this category removes it from the categories collection. Existing applications referencing this category keep their category label until edited."
        onCancel={() => setDeletingTarget(null)}
        onConfirm={handleDelete}
      />
    </div>
  );
}

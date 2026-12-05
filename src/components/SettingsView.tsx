import React, { useEffect, useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import type { StoreSettings } from '../types';
import { saveStoreSettings } from '../lib/api';

interface SettingsViewProps {
  settings: StoreSettings;
  onSaved: (updated: StoreSettings) => void;
  onNotify: (message: string, type?: 'success' | 'error') => void;
}

export function SettingsView({ settings, onSaved, onNotify }: SettingsViewProps) {
  const [storeName, setStoreName] = useState(settings.storeName);
  const [tagline, setTagline] = useState(settings.tagline);
  const [announcementText, setAnnouncementText] = useState(settings.announcementText);
  const [supportEmail, setSupportEmail] = useState(settings.supportEmail);
  const [primaryCtaLabel, setPrimaryCtaLabel] = useState(settings.primaryCtaLabel);
  const [maintenanceMode, setMaintenanceMode] = useState(settings.maintenanceMode);
  const [featuredLimit, setFeaturedLimit] = useState(settings.featuredLimit);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setStoreName(settings.storeName);
    setTagline(settings.tagline);
    setAnnouncementText(settings.announcementText);
    setSupportEmail(settings.supportEmail);
    setPrimaryCtaLabel(settings.primaryCtaLabel);
    setMaintenanceMode(settings.maintenanceMode);
    setFeaturedLimit(settings.featuredLimit);
  }, [settings]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanEmail = supportEmail.trim();
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      onNotify('Please enter a valid support email address.', 'error');
      return;
    }
    setSaving(true);
    try {
      const updated = await saveStoreSettings({
        storeName: storeName.trim(),
        tagline: tagline.trim(),
        announcementText: announcementText.trim(),
        supportEmail: cleanEmail,
        primaryCtaLabel: primaryCtaLabel.trim() || 'Get App',
        maintenanceMode,
        featuredLimit: Math.min(24, Math.max(1, Number(featuredLimit) || 6)),
      });
      onSaved(updated);
      onNotify('Store settings saved.');
    } catch (err) {
      onNotify((err as Error).message || 'Failed to save store settings.', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-[#F5F6FC]">Store Settings</h2>
        <p className="text-sm text-[#A3ADC0]">
          Configure public storefront metadata stored in <span className="font-mono">storeSettings/public</span>.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="bg-[#141927] border border-[#252D40] rounded-xl p-6 space-y-5"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
              Store Name
            </label>
            <input
              type="text"
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
              Support Email
            </label>
            <input
              type="email"
              value={supportEmail}
              onChange={(e) => setSupportEmail(e.target.value)}
              placeholder="support@noxstudio.app"
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
            Store Tagline
          </label>
          <input
            type="text"
            value={tagline}
            onChange={(e) => setTagline(e.target.value)}
            className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
            Storefront Announcement Banner (leave blank to hide)
          </label>
          <input
            type="text"
            value={announcementText}
            onChange={(e) => setAnnouncementText(e.target.value)}
            placeholder="Optional notice shown at the top of Nox Studio Store"
            className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] placeholder-[#A3ADC0]/50 focus:outline-none focus:border-[#8B7CFF]"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
              Primary Action Button Label
            </label>
            <input
              type="text"
              value={primaryCtaLabel}
              onChange={(e) => setPrimaryCtaLabel(e.target.value)}
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#A3ADC0] mb-1.5">
              Featured Apps Limit
            </label>
            <input
              type="number"
              min={1}
              max={24}
              value={featuredLimit}
              onChange={(e) => setFeaturedLimit(Number(e.target.value))}
              className="w-full bg-[#0E111B] border border-[#252D40] rounded-lg px-3.5 py-2.5 text-sm font-mono text-[#F5F6FC] focus:outline-none focus:border-[#8B7CFF]"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-3 border-t border-[#252D40]">
          <div>
            <p className="text-sm font-medium text-[#F5F6FC]">Maintenance Mode</p>
            <p className="text-xs text-[#A3ADC0]">
              Display a maintenance notice on the public Nox Studio Store website.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={maintenanceMode}
            onClick={() => setMaintenanceMode((prev) => !prev)}
            className={`w-11 h-6 rounded-full transition-colors p-0.5 cursor-pointer ${
              maintenanceMode ? 'bg-[#FF647C]' : 'bg-[#252D40]'
            }`}
          >
            <span
              className={`block w-5 h-5 rounded-full bg-[#F5F6FC] transition-transform ${
                maintenanceMode ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div className="flex items-center justify-between pt-4 border-t border-[#252D40]">
          <span className="text-xs text-[#A3ADC0] font-mono tabular-nums">
            Last updated: {new Date(settings.updatedAt).toLocaleString()}
          </span>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 bg-[#8B7CFF] hover:bg-[#5E6BFF] text-[#090B12] text-sm font-semibold rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>Save Settings</span>
          </button>
        </div>
      </form>
    </div>
  );
}

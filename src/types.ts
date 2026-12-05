export type AppStatus = 'draft' | 'published';

export interface AppVersion {
  id: string;
  version: string;
  externalUrl: string;
  releaseNotes?: string;
  releasedAt: string;
}

export interface StudioApp {
  id: string;
  name: string;
  slug: string;
  iconUrl: string;
  shortDescription: string;
  fullDescription: string;
  category: string;
  screenshots: string[];
  externalUrl: string;
  version: string;
  latestReleaseNotes?: string;
  versions?: AppVersion[];
  featured: boolean;
  status: AppStatus;
  createdAt: string;
  updatedAt: string;
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  description: string;
  order: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoreSettings {
  storeName: string;
  tagline: string;
  announcementText: string;
  supportEmail: string;
  primaryCtaLabel: string;
  maintenanceMode: boolean;
  featuredLimit: number;
  updatedAt: string;
}

export type AdType = 'image' | 'text' | 'both';

export interface StoreAd {
  id: string;
  adType: AdType;
  imageUrl: string;
  textContent: string;
  targetUrl: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export type NavSection =
  | 'dashboard'
  | 'apps'
  | 'create'
  | 'categories'
  | 'featured'
  | 'ads'
  | 'settings';


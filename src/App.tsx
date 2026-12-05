import React, { useCallback, useEffect, useState } from 'react';
import { StoreFront } from './components/StoreFront';
import { AdminDashboard } from './components/AdminDashboard';

function isAdminPath(pathname: string): boolean {
  return pathname === '/admin' || pathname.startsWith('/admin/');
}

export default function App() {
  const [locationState, setLocationState] = useState<{ pathname: string; search: string }>(() => ({
    pathname: typeof window !== 'undefined' ? window.location.pathname : '/',
    search: typeof window !== 'undefined' ? window.location.search : '',
  }));

  useEffect(() => {
    const onPopState = () => {
      setLocationState({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const adminMode = isAdminPath(locationState.pathname);

  useEffect(() => {
    if (adminMode) {
      document.title = 'Nox Studio Control';
      document.documentElement.classList.add('dark');
      document.body.style.backgroundColor = '#090B12';
      document.body.style.color = '#F5F6FC';
    } else {
      document.title = 'Nox Studio Store';
      document.documentElement.classList.remove('dark');
      document.body.style.backgroundColor = '#FFFFFF';
      document.body.style.color = '#0F172A';
    }
  }, [adminMode]);

  const navigate = useCallback((targetUrl: string, options?: { replace?: boolean; preserveScroll?: boolean }) => {
    const current = `${window.location.pathname}${window.location.search}`;
    if (current === targetUrl) return;
    if (options?.replace) {
      window.history.replaceState({}, '', targetUrl);
    } else {
      window.history.pushState({}, '', targetUrl);
    }
    const parsed = new URL(targetUrl, window.location.origin);
    setLocationState({
      pathname: parsed.pathname,
      search: parsed.search,
    });
    if (!options?.preserveScroll) {
      window.scrollTo({ top: 0 });
    }
  }, []);

  if (adminMode) {
    return <AdminDashboard onNavigateStore={() => navigate('/')} />;
  }

  return (
    <StoreFront
      pathname={locationState.pathname}
      search={locationState.search}
      onNavigate={navigate}
      onNavigateAdmin={() => navigate('/admin')}
    />
  );
}

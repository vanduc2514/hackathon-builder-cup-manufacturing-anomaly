import React, { useEffect, useState } from 'react';
import ArCapturePage from './pages/ArCapturePage';
import LogsViewerPage from './pages/LogsViewerPage';
import SinkViewerPage from './pages/SinkViewerPage';
import type { ArRoute } from './components/NavBar';

const ROUTES: ArRoute[] = ['/', '/logs', '/sink'];

function routeFromLocation(): ArRoute {
  const path = typeof window === 'undefined' ? '/' : window.location.pathname.replace(/\/+$/, '') || '/';
  return ROUTES.includes(path as ArRoute) ? (path as ArRoute) : '/';
}

export default function App(): React.ReactElement {
  // Read the path once so a direct visit to /logs or /sink keeps stored artifacts
  // intact instead of bootstrapping (and clearing) the AR capture session.
  const [route, setRoute] = useState<ArRoute>(routeFromLocation);

  useEffect(() => {
    const onPopState = (): void => setRoute(routeFromLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleNavigate = (nextRoute: ArRoute): void => {
    setRoute(nextRoute);
    window.history.pushState(null, '', nextRoute);
  };

  if (route === '/logs') {
    return <LogsViewerPage onNavigate={handleNavigate} />;
  }

  if (route === '/sink') {
    return <SinkViewerPage onNavigate={handleNavigate} />;
  }

  return <ArCapturePage onNavigate={handleNavigate} />;
}

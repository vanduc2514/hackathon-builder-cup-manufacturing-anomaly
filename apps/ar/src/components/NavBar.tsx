import React from 'react';

export type ArRoute = '/' | '/logs' | '/sink';

interface NavBarProps {
  currentRoute: ArRoute;
  onNavigate: (route: ArRoute) => void;
  screenshotCount?: number;
}

export default function NavBar({
  currentRoute,
  onNavigate,
  screenshotCount = 0,
}: NavBarProps): React.ReactElement {
  const go = (e: React.MouseEvent<HTMLAnchorElement>, route: ArRoute): void => {
    e.preventDefault();
    onNavigate(route);
  };

  return (
    <nav className="ar-nav" aria-label="AR App Navigation">
      <a
        href="/"
        onClick={(e) => go(e, '/')}
        className={`ar-nav-link ${currentRoute === '/' ? 'is-active' : ''}`}
      >
        <span className="material-symbols-outlined">view_in_ar</span>
        <span>AR Feed</span>
      </a>
      <a
        href="/logs"
        onClick={(e) => go(e, '/logs')}
        className={`ar-nav-link ${currentRoute === '/logs' ? 'is-active' : ''}`}
      >
        <span className="material-symbols-outlined">fact_check</span>
        <span>Logs</span>
        {screenshotCount > 0 && <span className="ar-nav-badge">{screenshotCount}</span>}
      </a>
      <a
        href="/sink"
        onClick={(e) => go(e, '/sink')}
        className={`ar-nav-link ${currentRoute === '/sink' ? 'is-active' : ''}`}
      >
        <span className="material-symbols-outlined">cast_connected</span>
        <span>Sink</span>
      </a>
    </nav>
  );
}

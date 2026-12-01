import React from 'react';
import AuthGate from './components/mobile/AuthGate';
import IncidentDevice from './components/mobile/IncidentDevice';
import './components/mobile/mobile.css';

/** Root surface: the technician webapp fills the browser viewport at every size. */
export default function App(): React.ReactElement {
  return (
    <div className="m-root">
      <AuthGate>
        <IncidentDevice />
      </AuthGate>
    </div>
  );
}

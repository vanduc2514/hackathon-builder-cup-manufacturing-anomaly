import React from 'react';
import { useIncidentStream } from '../../hooks/useIncidentStream';
import MobileApp from './MobileApp';
import { StreamStatusContext } from './streamStatusContext';

/** Signed-in webapp: opens the incident stream (needs the token) and renders the app. */
export default function IncidentDevice(): React.ReactElement {
  const { incident, history, status } = useIncidentStream();

  return (
    <StreamStatusContext.Provider value={status}>
      <MobileApp incident={incident} history={history} />
    </StreamStatusContext.Provider>
  );
}

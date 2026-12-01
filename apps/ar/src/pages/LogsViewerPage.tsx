import React, { useCallback, useEffect, useState } from 'react';
import NavBar, { type ArRoute } from '../components/NavBar';
import {
  clearArStorage,
  exportArReportJson,
  formatBytes,
  readArStorage,
} from '../lib/storage';
import type { ArLogCategory, ArScreenshotEntry, ArStorageSnapshot } from '../types/ar';

interface LogsViewerPageProps {
  onNavigate: (route: ArRoute) => void;
}

export default function LogsViewerPage({ onNavigate }: LogsViewerPageProps): React.ReactElement {
  const [snapshot, setSnapshot] = useState<ArStorageSnapshot>(() => readArStorage());
  const [filterCategory, setFilterCategory] = useState<'ALL' | ArLogCategory>('ALL');
  const [selectedShot, setSelectedShot] = useState<ArScreenshotEntry | null>(null);

  const refresh = useCallback(() => {
    setSnapshot(readArStorage());
  }, []);

  useEffect(() => {
    refresh();
    const id = window.setInterval(refresh, 2500);
    return () => window.clearInterval(id);
  }, [refresh]);

  const handleDownloadJson = (): void => {
    const json = exportArReportJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kaizen-ar-logs-${snapshot.session?.sessionId ?? 'session'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleManualClear = (): void => {
    clearArStorage(snapshot.session?.streamId ?? 'kaizen-ar-live');
    refresh();
  };

  const filteredLogs =
    filterCategory === 'ALL'
      ? [...snapshot.logs].reverse()
      : [...snapshot.logs].filter((l) => l.category === filterCategory).reverse();

  return (
    <div className="ar-page-wrap">
      <div className="app-backdrop" />
      <div className="ar-page-content">
        <header className="ar-page-header glass-card">
          <div>
            <p className="ar-eyebrow">DEVICE LOCALSTORAGE VERIFICATION · /LOGS</p>
            <h1 className="ar-page-title">5-Second Screenshots &amp; Stream Logs</h1>
            <p className="ar-page-sub">
              Reading <code>window.localStorage</code> on this device. Storage is preserved here and
              automatically cleaned whenever you open <code>/</code>.
            </p>
          </div>
          <NavBar
            currentRoute="/logs"
            onNavigate={onNavigate}
            screenshotCount={snapshot.screenshots.length}
          />
        </header>

        {/* Session & Quota KPIs */}
        <section className="ar-kpi-grid">
          <div className="glass-card ar-kpi-card">
            <span className="ar-eyebrow">SESSION ID</span>
            <strong className="ar-kpi-mono">{snapshot.session?.sessionId ?? 'None yet'}</strong>
            <span className="ar-kpi-hint">
              Cleaned: {snapshot.session ? new Date(snapshot.session.cleanedAt).toLocaleTimeString() : '—'}
            </span>
          </div>

          <div className="glass-card ar-kpi-card">
            <span className="ar-eyebrow">5S SCREENSHOTS</span>
            <strong className="ar-kpi-value">{snapshot.screenshots.length}</strong>
            <span className="ar-kpi-hint">Captured every 5 seconds</span>
          </div>

          <div className="glass-card ar-kpi-card">
            <span className="ar-eyebrow">LOG ENTRIES</span>
            <strong className="ar-kpi-value">{snapshot.logs.length}</strong>
            <span className="ar-kpi-hint">Camera, AR, Sink &amp; Snapshot events</span>
          </div>

          <div className="glass-card ar-kpi-card">
            <span className="ar-eyebrow">LOCALSTORAGE USED</span>
            <strong className="ar-kpi-value">{formatBytes(snapshot.bytesUsed)}</strong>
            <span className="ar-kpi-hint">Auto-cleaned on next / access</span>
          </div>
        </section>

        {/* Action Toolbar */}
        <div className="ar-toolbar glass-card">
          <div className="ar-toolbar-left">
            <button type="button" className="ar-btn-secondary" onClick={refresh}>
              <span className="material-symbols-outlined">refresh</span>
              <span>Refresh</span>
            </button>
            <button type="button" className="ar-btn-secondary" onClick={handleDownloadJson}>
              <span className="material-symbols-outlined">download</span>
              <span>Export JSON</span>
            </button>
            <button type="button" className="ar-btn-danger" onClick={handleManualClear}>
              <span className="material-symbols-outlined">delete_sweep</span>
              <span>Clear Storage</span>
            </button>
          </div>
          <button type="button" className="ar-btn-primary" onClick={() => onNavigate('/')}>
            <span className="material-symbols-outlined">videocam</span>
            <span>Start Fresh AR Session (/)</span>
          </button>
        </div>

        {/* 5-Second Screenshot Verification Gallery */}
        <section className="glass-card ar-section-card">
          <div className="ar-section-head">
            <div>
              <h2 className="ar-section-title">5-Second Interval Screenshots</h2>
              <p className="ar-page-sub">
                Each frame is captured directly from the AR composite canvas sent to the sink.
              </p>
            </div>
          </div>

          {snapshot.screenshots.length === 0 ? (
            <div className="ar-empty-state">
              <span className="material-symbols-outlined">photo_library</span>
              <p>
                No screenshots recorded yet in this session. Open <code>/</code>, turn on video, and
                keep streaming for at least 5 seconds.
              </p>
            </div>
          ) : (
            <div className="ar-shot-grid">
              {snapshot.screenshots.map((shot, idx) => (
                <button
                  key={shot.id}
                  type="button"
                  className="ar-shot-card"
                  onClick={() => setSelectedShot(shot)}
                >
                  <img
                    src={shot.dataUrl}
                    alt={`AR screenshot #${idx + 1} at t+${shot.elapsedSec}s`}
                    className="ar-shot-img"
                  />
                  <div className="ar-shot-meta">
                    <div className="ar-shot-row">
                      <span className="ar-chip is-accent">#{idx + 1} · t+{shot.elapsedSec}s</span>
                      <span className="ar-mono-sm">{shot.arObject}</span>
                    </div>
                    <div className="ar-shot-row">
                      <span>{new Date(shot.timestamp).toLocaleTimeString()}</span>
                      <span>
                        {shot.fps} fps · {formatBytes(shot.bytesStreamed)}
                      </span>
                    </div>
                    <div className="ar-shot-row">
                      <span>Sink: {shot.sinkState}</span>
                      <span>WebRTC: {shot.webrtcState}</span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Structured Event Logs */}
        <section className="glass-card ar-section-card">
          <div className="ar-section-head">
            <h2 className="ar-section-title">Verification Event Logs</h2>
            <div className="ar-filter-row">
              {(['ALL', 'SNAPSHOT', 'STREAM', 'WEBRTC', 'AR', 'CAMERA', 'STORAGE'] as const).map(
                (cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`ar-filter-pill ${filterCategory === cat ? 'is-active' : ''}`}
                    onClick={() => setFilterCategory(cat)}
                  >
                    {cat}
                  </button>
                ),
              )}
            </div>
          </div>

          {filteredLogs.length === 0 ? (
            <div className="ar-empty-state">
              <p>No log entries match this filter.</p>
            </div>
          ) : (
            <div className="ar-log-list">
              {filteredLogs.map((log) => (
                <div key={log.id} className={`ar-log-row is-${log.level}`}>
                  <span className="ar-mono-sm">{new Date(log.timestamp).toLocaleTimeString()}</span>
                  <span className="ar-chip is-neutral">{log.category}</span>
                  <span className="ar-mono-sm">t+{log.elapsedSec}s</span>
                  <span className="ar-log-text">{log.message}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Lightbox Modal for Full Screenshot Inspection */}
      {selectedShot && (
        <div
          className="ar-modal-scrim"
          role="dialog"
          aria-modal="true"
          onClick={() => setSelectedShot(null)}
        >
          <div className="ar-modal-card glass-card" onClick={(e) => e.stopPropagation()}>
            <div className="ar-section-head">
              <h3>
                Snapshot t+{selectedShot.elapsedSec}s ({selectedShot.resolution})
              </h3>
              <button
                type="button"
                className="ar-btn-secondary"
                onClick={() => setSelectedShot(null)}
              >
                Close
              </button>
            </div>
            <img
              src={selectedShot.dataUrl}
              alt={`AR full screenshot at t+${selectedShot.elapsedSec}s`}
              className="ar-modal-img"
            />
            <p className="ar-page-sub">
              Object: <strong>{selectedShot.arObject}</strong> · Sink:{' '}
              <strong>{selectedShot.sinkState}</strong> · Streamed:{' '}
              <strong>{formatBytes(selectedShot.bytesStreamed)}</strong> ({selectedShot.chunksSent}{' '}
              chunks)
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

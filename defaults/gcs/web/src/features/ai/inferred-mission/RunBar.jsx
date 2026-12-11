// The bar above a run: which run is shown, its status, and the run actions
// (rename, archive or restore, pause, resume, stop, new run).
import { Button } from 'primereact/button';
import { label } from './format.js';
import { runName } from './runReport.js';

// runs is useInferredMission's result; onRename opens the rename dialog with
// the run's name, and onUpdate archives or restores it.
export default function RunBar({ runs, panelId, onRename, onUpdate }) {
    const { session, sections, queuedCount, visibleRuns, showArchived, showNewRun, busy, active } = runs;
    return (
        <div className="im-run-bar">
            <div className="im-actions im-run-selection">
                <label>
                    {showArchived ? 'Archived run' : 'Run'}{' '}
                    <select
                        value={runs.sessionId}
                        disabled={busy}
                        onChange={(event) => runs.selectRun(event.target.value)}
                    >
                        <option value="">
                            {showArchived && !visibleRuns.length ? 'No archived runs' : 'Select an analysis run'}
                        </option>
                        {visibleRuns.map((run) => (
                            <option value={run.id} key={run.id}>
                                {runName(run)} · {new Date(run.created_at * 1000).toLocaleString()}
                            </option>
                        ))}
                    </select>
                </label>
                {session && (
                    <>
                        <span className="im-badge">{label(session.status)}</span>
                        <span className="im-muted">
                            {sections.length}
                            {session.total_sections ? ` / ${session.total_sections}` : ''} sections
                            {queuedCount > 0 && ` · ${queuedCount} queued`}
                        </span>
                    </>
                )}
            </div>
            <div className="im-actions">
                {session && (
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                            runs.setError('');
                            onRename(runName(session));
                        }}
                    >
                        Rename
                    </button>
                )}
                {session &&
                    (showArchived ? (
                        <button type="button" disabled={busy} onClick={() => onUpdate({ archived: false })}>
                            Restore
                        </button>
                    ) : (
                        <button type="button" disabled={busy || active} onClick={() => onUpdate({ archived: true })}>
                            Archive
                        </button>
                    ))}
                <button type="button" disabled={busy} onClick={runs.switchArchiveView}>
                    {showArchived ? 'Analysis runs' : 'Archived runs'}
                </button>
                {!showArchived && session?.status === 'analyzing' && (
                    <button type="button" disabled={busy} onClick={() => runs.changeRun('pause')}>
                        Pause
                    </button>
                )}
                {!showArchived && session?.status === 'paused' && (
                    <button type="button" disabled={busy} onClick={() => runs.changeRun('resume')}>
                        Resume
                    </button>
                )}
                {!showArchived && (active || session?.status === 'paused') && (
                    <button
                        type="button"
                        disabled={busy || session.status === 'stopping'}
                        onClick={() => runs.changeRun('stop')}
                    >
                        Stop
                    </button>
                )}
                <Button
                    type="button"
                    label="New run"
                    icon={showNewRun ? 'pi pi-chevron-up' : 'pi pi-chevron-down'}
                    size="small"
                    outlined
                    disabled={busy || showArchived}
                    aria-expanded={showNewRun}
                    aria-controls={panelId}
                    onClick={() => runs.setNewRunOpen(!showNewRun)}
                />
            </div>
        </div>
    );
}

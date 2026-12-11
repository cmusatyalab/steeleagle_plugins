// The Inferred Mission tab of the Plan page: infers a mission from live
// camera footage or an uploaded MP4, section by section, and applies one to
// the Mission Builder.
//
// The folder:
//   useInferredMission.js  runs: the list, the shown run and its live
//                          updates, the selected section, run actions
//   useNewRun.js           the new-run form, the camera list, uploads
//   api.js                 the calls to /api/inferred-mission
//   RunBar.jsx, RenameDialog.jsx, NewRunPanel.jsx, RunReport.jsx,
//   SectionDetail.jsx, RunInfo.jsx   the parts of the page
//   runReport.js, format.js          pure helpers
import { useId, useState } from 'react';
import * as api from './api.js';
import NewRunPanel from './NewRunPanel.jsx';
import RenameDialog from './RenameDialog.jsx';
import RunBar from './RunBar.jsx';
import RunReport from './RunReport.jsx';
import { useInferredMission } from './useInferredMission.js';
import { useNewRun } from './useNewRun.js';
import './inferredMission.css';

export default function InferredMissionPage({ activeTab, onApplyArtifact, getPlanningContext }) {
    const runs = useInferredMission({ activeTab });
    const form = useNewRun({
        activeTab,
        config: runs.config,
        busy: runs.busy,
        task: runs.task,
        showError: runs.setError,
    });
    // The name being typed in the rename dialog; null when it's closed.
    const [renameValue, setRenameValue] = useState(null);
    const newRunPanelId = useId();

    function start() {
        runs.task(async () => {
            const body = form.startBody(getPlanningContext?.());
            runs.addRun(api.must(await api.startRun(body)));
        });
    }

    async function updateRun(changes) {
        if (await runs.updateRun(changes)) setRenameValue(null);
    }

    return (
        <section className="im-page" aria-label="Inferred Mission">
            <RunBar runs={runs} panelId={newRunPanelId} onRename={setRenameValue} onUpdate={updateRun} />
            <RenameDialog
                value={renameValue}
                busy={runs.busy}
                error={runs.error}
                onChange={setRenameValue}
                onClose={() => setRenameValue(null)}
                onSave={(name) => updateRun({ display_name: name })}
            />
            <NewRunPanel
                id={newRunPanelId}
                hidden={!runs.showNewRun}
                form={form}
                config={runs.config}
                busy={runs.busy}
                onStart={start}
            />
            {runs.error && renameValue === null && (
                <p role="alert" className="im-error">
                    {runs.error}
                </p>
            )}
            {runs.session && <RunReport runs={runs} onApply={onApplyArtifact} />}
        </section>
    );
}

// The panel that starts a run: the footage source (a live camera or an
// uploaded MP4), the detectors, advanced options, the models, and Start.
import { useRef } from 'react';
import { Button } from 'primereact/button';
import { ModelStages } from './RunInfo.jsx';

// form is useNewRun's result.
export default function NewRunPanel({ id, hidden, form, config, busy, onStart }) {
    const videoInput = useRef(null);
    const { videoMode, asset, progress, streams, selectedCamera } = form;
    const startTargetId = `${id}-start-target`;
    return (
        <div className="im-input" id={id} hidden={hidden}>
            <div className="im-run-settings">
                <div className="im-source" aria-label="Footage source">
                    <button type="button" aria-pressed={!videoMode} onClick={() => form.setSource('live')}>
                        Live observation
                    </button>
                    <button type="button" aria-pressed={videoMode} onClick={() => form.setSource('uploaded_video')}>
                        Upload MP4
                    </button>
                </div>
                {videoMode ? (
                    <div
                        className={asset ? 'im-upload im-upload-ready' : 'im-upload'}
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => {
                            event.preventDefault();
                            form.chooseFile(event.dataTransfer.files[0]);
                        }}
                    >
                        <input
                            ref={videoInput}
                            type="file"
                            accept=".mp4,video/mp4"
                            disabled={busy}
                            hidden
                            onChange={(event) => {
                                form.chooseFile(event.target.files[0]);
                                event.target.value = '';
                            }}
                        />
                        <div className="im-upload-row">
                            <div className="im-upload-info">
                                {asset ? (
                                    <>
                                        <strong>{asset.name}</strong>
                                        <p className="im-muted">
                                            {asset.duration.toFixed(1)} s · {form.videoSections} sections
                                        </p>
                                    </>
                                ) : progress != null ? (
                                    <p role="status">{progress < 100 ? `Uploading ${progress}%` : 'Checking video…'}</p>
                                ) : (
                                    <p className="im-muted">Drop an MP4 here</p>
                                )}
                            </div>
                            <Button
                                type="button"
                                label={asset ? 'Change file' : 'Choose MP4'}
                                icon="pi pi-folder-open"
                                size="small"
                                outlined
                                severity="secondary"
                                disabled={busy}
                                onClick={() => videoInput.current?.click()}
                            />
                        </div>
                        {config && !config.media_available && (
                            <p className="im-note">Install FFmpeg and ffprobe on the GCS backend.</p>
                        )}
                    </div>
                ) : (
                    <div className="im-live-fields">
                        <label className="im-vehicle-field">
                            Camera{' '}
                            <select
                                value={selectedCamera?.producer ?? ''}
                                onChange={(event) => form.setProducer(event.target.value)}
                            >
                                <option value="">{streams.length ? 'Select a camera' : 'No cameras streaming'}</option>
                                {streams.map((stream) => (
                                    <option key={stream.producer} value={stream.producer}>
                                        {stream.producer}
                                    </option>
                                ))}
                            </select>
                        </label>
                        {selectedCamera && (
                            <>
                                <label className="im-vehicle-field">
                                    Detector{' '}
                                    <select
                                        value={form.detector}
                                        onChange={(event) => form.setDetector(event.target.value)}
                                    >
                                        <option value="">
                                            {config?.settings.detector
                                                ? `Default (${config.settings.detector})`
                                                : 'Automatic (the one in the active flow)'}
                                        </option>
                                        {form.evidenceDetectors.map((option) => (
                                            <option key={option.engine} value={option.engine}>
                                                {option.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label className="im-vehicle-field">
                                    Track detector{' '}
                                    <select
                                        value={form.localDetector}
                                        onChange={(event) => form.setLocalDetector(event.target.value)}
                                    >
                                        <option value="">
                                            {config?.settings.local_detector
                                                ? `Default (${config.settings.local_detector})`
                                                : 'Automatic (the one in the planning flow)'}
                                        </option>
                                        {form.detectors.map((option) => (
                                            <option key={option.name} value={option.name}>
                                                {option.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <p className="im-note">
                                    The detector's boxes go to the model; the Track detector is the engine a Track
                                    mission follows its target with, connected to the camera in the planning flow.
                                </p>
                            </>
                        )}
                    </div>
                )}
                <details className="im-advanced">
                    <summary>Advanced options</summary>
                    <div className="im-actions im-advanced-fields">
                        <label>
                            Section window{' '}
                            <select
                                value={form.sectionMode}
                                onChange={(event) => form.setSectionMode(event.target.value)}
                            >
                                <option value="">
                                    Default ({form.defaultSectionMode === 'sliding' ? 'Sliding' : 'Non-overlapping'})
                                </option>
                                <option value="non_overlapping">Non-overlapping</option>
                                <option value="sliding">
                                    {videoMode
                                        ? 'Sliding (1-second step, up to 5 in parallel)'
                                        : 'Sliding (1-second step)'}
                                </option>
                            </select>
                        </label>
                        <label>
                            History{' '}
                            <select
                                value={form.historyMode}
                                onChange={(event) => form.setHistoryMode(event.target.value)}
                            >
                                <option value="">Default ({config?.settings.history_mode || 'recency'})</option>
                                <option value="recency">Recency</option>
                                <option value="uniform">Uniform</option>
                                <option value="no_memory">No memory</option>
                            </select>
                        </label>
                        {videoMode ? (
                            asset && (
                                <label>
                                    Takeoff offset in seconds (optional){' '}
                                    <input
                                        type="number"
                                        min="0"
                                        max={asset.duration}
                                        step="0.1"
                                        value={form.videoTakeoff}
                                        onChange={(event) => form.setVideoTakeoff(event.target.value)}
                                    />
                                </label>
                            )
                        ) : (
                            <label>
                                Takeoff time (optional){' '}
                                <input
                                    type="datetime-local"
                                    value={form.takeoff}
                                    aria-describedby="im-takeoff-help"
                                    onChange={(event) => form.setTakeoff(event.target.value)}
                                />
                            </label>
                        )}
                    </div>
                    {!videoMode && (
                        <p className="im-note" id="im-takeoff-help">
                            Leave blank to start the timeline at the first valid frame after you start observing.
                        </p>
                    )}
                </details>
                {config ? (
                    <ModelStages label="New run models" models={config.models} promptVersion={config.prompt_version} />
                ) : (
                    <span className="im-muted">Loading model settings…</span>
                )}
                {config && !config.configured && (
                    <p className="im-note">Configure the vision model and its API key on the backend.</p>
                )}
            </div>
            <div className="im-start-panel">
                <Button
                    type="button"
                    label={videoMode ? 'Start analysis' : 'Start observing'}
                    icon="pi pi-play"
                    onClick={onStart}
                    disabled={!form.canStart}
                    aria-describedby={startTargetId}
                />
                <p className="im-muted" id={startTargetId}>
                    {form.startTarget}
                </p>
            </div>
        </div>
    );
}

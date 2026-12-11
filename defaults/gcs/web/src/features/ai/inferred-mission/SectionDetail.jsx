// One section of a run: its inference, video or sampled frames, the DSL and
// graph it produced, its history, and Apply to Mission Builder.
import { useEffect, useRef, useState } from 'react';
import { Button } from 'primereact/button';
import { Menu } from 'primereact/menu';
import { TabPanel, TabView } from 'primereact/tabview';
import * as api from './api.js';
import { label, timestamp } from './format.js';
import { compiledDSLReady } from './runReport.js';
import { ModelStages, TimingMetrics } from './RunInfo.jsx';

export default function SectionDetail({ row, session, onApply }) {
    const [frameIndex, setFrameIndex] = useState(0);
    const [applying, setApplying] = useState(false);
    const [applyError, setApplyError] = useState('');
    const videoRef = useRef(null);
    const downloadMenu = useRef(null);
    const mediaUrl = session.video ? api.videoMediaUrl(session.video.id) : '';
    const path = api.sectionUrl(session.id, row.index);
    const shownFrame = Math.min(frameIndex, Math.max(0, (row.frame_count || 1) - 1));
    const frameTime = row.frame_times?.[shownFrame];
    const frameLabel =
        `Frame ${shownFrame + 1} of ${row.frame_count}` +
        (Number.isFinite(frameTime) ? ` · +${frameTime.toFixed(2)} s` : '');
    const offset = session.video_takeoff_offset || 0;
    const hasVision = Boolean(row.vision_inference || row.vision_evidence);
    const separateProposal = row.vision_inference && row.vision_inference !== row.inference_text;
    const visionEvidence = row.vision_evidence && (
        <p className="im-note">
            <strong>Why</strong> {row.vision_evidence}
        </p>
    );
    const missionHeading = row.compile_status === 'compiled' ? 'Compiled mission' : 'Mission candidate';
    const downloads = [
        { label: 'Download DSL', url: `${path}/files/mission.dsl`, visible: Boolean(row.dsl) },
        { label: 'Download V4 graph JSON', url: `${path}/files/mission.json`, visible: Boolean(row.mission_json) },
        { label: 'Download record', url: `${path}/files/inference.json` },
    ];

    useEffect(() => {
        const video = videoRef.current;
        if (video && video.readyState > 0) video.currentTime = row.start;
    }, [row.start, mediaUrl]);

    async function apply() {
        setApplying(true);
        setApplyError('');
        try {
            await onApply('fsm-builder', { payload: { normalized_dsl: row.dsl } });
        } catch (error) {
            setApplyError(error.message);
        } finally {
            setApplying(false);
        }
    }

    return (
        <article className="im-detail">
            <div className="im-detail-title">
                <h3>Section {String(row.index).padStart(3, '0')}</h3>
                <span>
                    {timestamp(row.start - offset)}–{timestamp(row.end - offset)} · {label(row.input_quality)}
                </span>
            </div>
            <div className="im-inference">
                {separateProposal && (
                    <div className="im-vision-summary">
                        <h4>{session.source_type === 'uploaded_video' ? 'Video inference' : 'Live inference'}</h4>
                        <p>{row.vision_inference}</p>
                        {visionEvidence}
                    </div>
                )}
                {hasVision && (
                    <h4>
                        {missionHeading}
                        {row.inference_status === 'fallback' && ' · fallback'}
                    </h4>
                )}
                <p className="im-mission">{row.inference_text || `Inference ${label(row.inference_status)}.`}</p>
                {!separateProposal && visionEvidence}
                {row.adaptation && <p className="im-note">{row.adaptation}</p>}
                {row.error && (
                    <p role="alert" className="im-error">
                        {row.error}
                    </p>
                )}
                {row.unresolved?.map((message) => (
                    <p key={message} className="im-note">
                        {message}
                    </p>
                ))}
            </div>
            <TimingMetrics
                label="Section timing"
                metrics={[
                    [
                        'Vision ready',
                        row.inference_elapsed,
                        'From section processing start to a validated visual inference',
                    ],
                    [
                        'DSL ready',
                        compiledDSLReady(row) && row.dsl ? row.elapsed : null,
                        'From section processing start to compiled DSL',
                    ],
                    ['Frame prep', row.frame_preparation_elapsed],
                    ['History wait', row.history_wait_elapsed],
                    [
                        'Vision request',
                        row.vision_request_elapsed,
                        'Time spent preparing and making the vision request',
                    ],
                    [
                        'DSL generation',
                        row.generation_elapsed,
                        'Includes preparing the DSL reference and compiling the result',
                    ],
                ]}
            />
            <div className="im-detail-grid">
                <div className="im-evidence">
                    {mediaUrl && (
                        <video
                            ref={videoRef}
                            className="im-media"
                            src={mediaUrl}
                            controls
                            preload="metadata"
                            onLoadedMetadata={(event) => {
                                event.currentTarget.currentTime = row.start;
                            }}
                            onTimeUpdate={(event) => {
                                if (event.currentTarget.currentTime >= row.end) event.currentTarget.pause();
                            }}
                        />
                    )}
                    {row.frame_count ? (
                        <details className="im-sampled-frames" open={!mediaUrl}>
                            <summary>
                                Sampled frames <span className="im-muted">{row.frame_count} frames</span>
                            </summary>
                            <img
                                className="im-media"
                                src={`${path}/frames/${shownFrame}`}
                                alt={`Sampled frame ${shownFrame + 1}`}
                            />
                            <label className="im-frame-control">
                                <input
                                    aria-label="Sampled frame"
                                    aria-valuetext={frameLabel}
                                    type="range"
                                    min="0"
                                    max={row.frame_count - 1}
                                    value={shownFrame}
                                    onChange={(event) => setFrameIndex(Number(event.target.value))}
                                />
                                <span>{frameLabel}</span>
                            </label>
                        </details>
                    ) : (
                        !mediaUrl && <p className="im-muted">No sampled frames for this section.</p>
                    )}
                </div>
                <div className="im-artifacts">
                    <div className="im-artifact-toolbar">
                        <span className="im-badge">{label(row.compile_status)}</span>
                        <Button
                            type="button"
                            label="Download"
                            icon="pi pi-download"
                            size="small"
                            outlined
                            severity="secondary"
                            aria-haspopup="menu"
                            onClick={(event) => downloadMenu.current.toggle(event)}
                        />
                        <Menu ref={downloadMenu} model={downloads} popup />
                    </div>
                    <TabView className="im-artifact-tabs">
                        <TabPanel header="SteelEagle DSL">
                            {row.dsl ? (
                                <pre>
                                    <code>{row.dsl}</code>
                                </pre>
                            ) : (
                                <p className="im-muted">
                                    {row.status === 'failed' ||
                                    row.status === 'skipped' ||
                                    row.status === 'gap' ||
                                    row.compile_status === 'unsupported_task'
                                        ? 'No validated DSL candidate for this section.'
                                        : 'Waiting for a validated DSL candidate.'}
                                </p>
                            )}
                        </TabPanel>
                        <TabPanel header="V4 Graph" disabled={!row.mission_json}>
                            {row.mission_json && (
                                <>
                                    <ul className="im-transitions">
                                        {row.mission_json.graph?.edges?.map((edge) => (
                                            <li key={`${edge.source}/${edge.event_id}/${edge.target}`}>
                                                {edge.source} → {edge.target} <span>({edge.event_id})</span>
                                            </li>
                                        ))}
                                    </ul>
                                    <pre>
                                        <code>{JSON.stringify(row.mission_json, null, 2)}</code>
                                    </pre>
                                </>
                            )}
                        </TabPanel>
                        <TabPanel header="History">
                            {session.models && (
                                <ModelStages
                                    label="Selected run models"
                                    models={session.models}
                                    promptVersion={session.prompt_version}
                                />
                            )}
                            {row.history?.length ? (
                                <ol>
                                    {row.history.map((item) => (
                                        <li key={item.section}>
                                            Section {item.section} · weight {item.weight.toFixed(3)} · {item.text}
                                        </li>
                                    ))}
                                </ol>
                            ) : (
                                <p>No prior inferred missions used.</p>
                            )}
                            {(row.attempts || []).map((attempt, index) => (
                                <details key={index} className="im-fold">
                                    <summary>
                                        Attempt {index + 1} · {label(attempt.status)}
                                    </summary>
                                    {attempt.errors.map((error) => (
                                        <p key={error} className="im-error">
                                            {error}
                                        </p>
                                    ))}
                                    <pre>
                                        <code>{attempt.normalized_dsl}</code>
                                    </pre>
                                </details>
                            ))}
                            {row.telemetry && <pre>{JSON.stringify(row.telemetry, null, 2)}</pre>}
                            {row.evidence && (
                                <details>
                                    <summary>Matched frame evidence</summary>
                                    <pre>{JSON.stringify(row.evidence, null, 2)}</pre>
                                </details>
                            )}
                            {row.vision_reply && (
                                <details>
                                    <summary>Vision model reply</summary>
                                    <pre>{row.vision_reply}</pre>
                                </details>
                            )}
                            {row.vision_prompt && (
                                <details>
                                    <summary>Vision prompt</summary>
                                    <pre>{row.vision_prompt}</pre>
                                </details>
                            )}
                            {row.dsl_reference && (
                                <details>
                                    <summary>DSL reference</summary>
                                    <pre>{JSON.stringify(row.dsl_reference, null, 2)}</pre>
                                </details>
                            )}
                        </TabPanel>
                    </TabView>
                    {row.dsl && (
                        <div className="im-artifact-actions">
                            <Button
                                type="button"
                                label="Apply to Mission Builder"
                                icon="pi pi-arrow-right"
                                size="small"
                                disabled={applying}
                                onClick={apply}
                            />
                            {applyError && (
                                <p role="alert" className="im-error">
                                    {applyError}
                                </p>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </article>
    );
}

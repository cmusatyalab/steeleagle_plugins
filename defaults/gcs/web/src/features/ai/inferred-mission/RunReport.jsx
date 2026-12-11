// The shown run's report: how its time is counted, its timing, the section
// timeline, and the selected section in full.
import { durationLabel, label, timestamp } from './format.js';
import { compiledDSLReady } from './runReport.js';
import { TimingMetrics } from './RunInfo.jsx';
import SectionDetail from './SectionDetail.jsx';

// runs is useInferredMission's result, with a session to show; onApply
// applies a section's DSL to the Mission Builder.
export default function RunReport({ runs, onApply }) {
    const { session, active, sections, index, selectedIndex, summary, row, now } = runs;
    const offset = session.video_takeoff_offset || 0;
    const frameAge = session.last_frame_received ? Math.max(0, Math.floor(now - session.last_frame_received)) : null;
    return (
        <>
            {(!session.video || session.video_takeoff_offset != null) && (
                <p className="im-run-summary" role="status">
                    {session.video_takeoff_offset != null
                        ? 'Time relative to supplied takeoff offset'
                        : session.time_basis === 'takeoff'
                          ? 'Time since takeoff'
                          : 'Time since observation began'}
                    {active && session.source_type === 'live' && ` · ${session.source_notice}`}
                    {active &&
                        session.collecting_section != null &&
                        ` Section ${session.collecting_section} collecting (${session.collecting_frames} frames).`}
                    {active && frameAge != null && ` Last frame ${frameAge}s ago${frameAge > 5 ? ' (stale)' : ''}.`}
                </p>
            )}
            {session.error && <p className="im-note">{session.error}</p>}
            <TimingMetrics
                label="Run timing"
                metrics={[
                    ['Run elapsed', runs.runElapsed, 'Wall time since analysis started, including pauses'],
                    ['Avg. vision inference', runs.averageVision, 'Average time to vision ready'],
                    ['Avg. section to DSL ready', runs.averageDSL, 'Average time to compiled DSL'],
                ]}
            />
            <div className="im-report">
                <aside className="im-timeline" aria-label="Section timeline">
                    <div className="im-detail-title">
                        <h3>Timeline</h3>
                        {selectedIndex != null && (
                            <button type="button" onClick={() => runs.selectSection(null)}>
                                Follow latest
                            </button>
                        )}
                    </div>
                    {sections.map((item) => (
                        <button
                            type="button"
                            key={item.index}
                            aria-current={item.index === index ? 'true' : undefined}
                            onClick={() => runs.selectSection(item.index)}
                            className="im-section"
                        >
                            <span>
                                <strong>#{String(item.index).padStart(3, '0')}</strong> {timestamp(item.start - offset)}
                                –{timestamp(item.end - offset)}
                            </span>
                            {item.status !== 'completed' && <span className="im-muted">{label(item.status)}</span>}
                            <span className="im-section-nl">
                                {item.vision_inference || item.inference_text || item.error || 'Preparing section'}
                            </span>
                            {item.vision_inference &&
                                item.vision_inference !== item.inference_text &&
                                item.inference_status === 'fallback' && (
                                    <span className="im-muted">Fallback mission</span>
                                )}
                            {(Number.isFinite(item.inference_elapsed) || compiledDSLReady(item)) && (
                                <span className="im-section-timing">
                                    <span>Vision {durationLabel(item.inference_elapsed)}</span>
                                    {compiledDSLReady(item) && <span>DSL ready {durationLabel(item.elapsed)}</span>}
                                </span>
                            )}
                        </button>
                    ))}
                    {!sections.length && <p className="im-muted">Waiting for the first section.</p>}
                </aside>
                {row ? (
                    <SectionDetail
                        key={`${runs.sessionId}/${row.index}`}
                        row={row}
                        session={session}
                        onApply={onApply}
                    />
                ) : (
                    <div className="im-empty">{summary ? 'Loading section…' : 'Section details will appear here.'}</div>
                )}
            </div>
        </>
    );
}

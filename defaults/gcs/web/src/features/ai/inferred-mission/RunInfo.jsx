// Small read-only blocks the run report and new-run panel share: timing
// figures and the models a run uses.
import { durationLabel } from './format.js';

export function TimingMetrics({ label, metrics }) {
    return (
        <dl className="im-timing" aria-label={label}>
            {metrics.map(([name, seconds, description]) => (
                <div key={name} title={description}>
                    <dt>{name}</dt>
                    <dd>{durationLabel(seconds)}</dd>
                </div>
            ))}
        </dl>
    );
}

export function ModelStages({ label, models, promptVersion }) {
    return (
        <div className="im-models" role="group" aria-label={label}>
            <span>
                Vision analysis <strong>{models.vision_model || 'Unknown'}</strong>
                {promptVersion && ` · prompt ${promptVersion.toUpperCase()}`}
                {models.vision_temperature != null &&
                    models.vision_temperature !== '' &&
                    ` · temperature ${models.vision_temperature}`}
            </span>
            <span>
                DSL generation <strong>{models.dsl_model || 'Unknown'}</strong>
                {models.dsl_temperature != null &&
                    models.dsl_temperature !== '' &&
                    ` · temperature ${models.dsl_temperature}`}
            </span>
        </div>
    );
}

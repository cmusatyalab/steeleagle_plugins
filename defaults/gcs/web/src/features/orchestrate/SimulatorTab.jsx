// The Configure dialog's Simulator tab: whether the daemon runs a simulator,
// its package, the services it simulates (edited on their own cards), the
// simulator entries no service claims, its actors and its other args.
// editor is useConfigEditor's.
import React from 'react';
import { Button } from 'primereact/button';
import { Checkbox } from 'primereact/checkbox';
import { InputText } from 'primereact/inputtext';
import { Message } from 'primereact/message';
import KeyValueEditor from './KeyValueEditor.jsx';
import { ActorEditor } from './SimEditors.jsx';
import { DEFAULT_INTERFACE, SIM_LISTS, newActor } from './simForm.js';

const formatPoint = (p) => [p.lat, p.lon, p.alt ?? 0].join(', ');

function SimulatorTab({ editor }) {
    const { state, setState, shown, busy, showService, setSimulator, updateActor, removeOrphan, adoptOrphan } = editor;
    const simulated = state.services.filter((s) => s.simulate && SIM_LISTS[s.type]);
    const actorErrors = shown['simulator.actors'] ?? {};
    // Errors on simulator arg rows that the rows editor doesn't show itself
    const simArgErrors = Object.values(shown['simulator.args'] ?? {}).filter((e) => e.endsWith('is edited above'));
    return (
        <div className="flex flex-column gap-3">
            <div className="flex align-items-center gap-2">
                <Checkbox
                    inputId="sim-present"
                    checked={state.simulator.present}
                    onChange={(e) => setState((s) => ({ ...s, simulator: { ...s.simulator, present: !!e.checked } }))}
                    disabled={busy}
                />
                <label htmlFor="sim-present" className="text-sm">
                    This daemon runs a simulator
                </label>
            </div>
            {state.simulator.present && (
                <>
                    <div className="flex flex-column gap-1">
                        <label className="text-sm">Package</label>
                        <InputText
                            value={state.simulator.package}
                            placeholder="repo[//subdir][@version]"
                            onChange={(e) =>
                                setState((s) => ({ ...s, simulator: { ...s.simulator, package: e.target.value } }))
                            }
                            disabled={busy}
                        />
                    </div>
                    <div className="flex flex-column gap-2">
                        <span className="font-semibold text-sm">Simulated vehicles and engines</span>
                        <small className="text-color-secondary">
                            Edited on their service cards (Services tab): tick Simulated on a vehicle or engine service.
                        </small>
                        {simulated.length === 0 && <div className="text-color-secondary text-sm">None.</div>}
                        {simulated.map((s) => (
                            <div key={s.key} className="flex align-items-center gap-3 text-sm">
                                <Button
                                    label={s.name.trim() || '(unnamed)'}
                                    link
                                    size="small"
                                    className="p-0"
                                    onClick={() => showService(s.key)}
                                />
                                <span className="text-color-secondary">{s.type}</span>
                                <span className="text-color-secondary">
                                    {s.sim.interface.trim() || DEFAULT_INTERFACE[s.type]}
                                </span>
                                {s.type === 'vehicle' && (
                                    <span className="text-color-secondary">
                                        {s.sim.originRaw !== undefined
                                            ? JSON.stringify(s.sim.originRaw)
                                            : s.sim.origin.lat !== null && s.sim.origin.lon !== null
                                              ? formatPoint(s.sim.origin)
                                              : 'no origin'}
                                    </span>
                                )}
                                {shown[`services.${s.key}.sim`] && (
                                    <i
                                        className="pi pi-exclamation-circle"
                                        style={{ color: 'var(--red-500)' }}
                                        title="Has errors"
                                    />
                                )}
                            </div>
                        ))}
                        {state.simulator.orphans.map((o) => (
                            <div key={o.key} className="flex align-items-center gap-2">
                                <Message
                                    severity="warn"
                                    className="flex-1"
                                    text={`The simulator has ${o.kind} "${o.entry.name ?? '(unnamed)'}", but no simulated ${o.kind} service has that name, so the daemon won't use it.`}
                                />
                                <Button
                                    label="Create service"
                                    size="small"
                                    text
                                    onClick={() => adoptOrphan(o)}
                                    disabled={busy}
                                />
                                <Button
                                    label="Remove"
                                    size="small"
                                    text
                                    severity="danger"
                                    onClick={() => removeOrphan(o.key)}
                                    disabled={busy}
                                />
                            </div>
                        ))}
                    </div>
                    <div className="flex flex-column gap-2">
                        <span className="font-semibold text-sm">Actors ({state.simulator.actors.length})</span>
                        <small className="text-color-secondary">
                            Objects in the simulated world, such as people or cars, that simulated detectors report.
                        </small>
                        {state.simulator.actors.map((a) => (
                            <ActorEditor
                                key={a.key}
                                actor={a}
                                errors={actorErrors[a.key]}
                                onChange={(actor) => updateActor(a.key, actor)}
                                onRemove={() =>
                                    setSimulator({ actors: state.simulator.actors.filter((x) => x.key !== a.key) })
                                }
                                disabled={busy}
                            />
                        ))}
                        <div>
                            <Button
                                label="Add actor"
                                icon="pi pi-plus"
                                text
                                size="small"
                                onClick={() => setSimulator({ actors: [...state.simulator.actors, newActor()] })}
                                disabled={busy}
                            />
                        </div>
                    </div>
                    <span className="font-semibold text-sm">Other simulator args</span>
                    <KeyValueEditor
                        rows={state.simulator.argRows}
                        onChange={(argRows) => setSimulator({ argRows })}
                        disabled={busy}
                    />
                    {simArgErrors.map((e) => (
                        <small key={e} className="p-error">
                            {e}
                        </small>
                    ))}
                </>
            )}
        </div>
    );
}

export default SimulatorTab;

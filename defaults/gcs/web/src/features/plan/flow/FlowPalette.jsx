import { Button } from 'primereact/button';
import {
    daemonLabel,
    engineLocation,
    templateName,
    vehicleLabel,
    vehicleOptions,
} from '../../../shared/flows/flowCatalog.js';
import {
    availableStreams,
    engineProducerProblem,
    isEnginePlaced,
    isEngineProducerPlaced,
} from '../../../shared/flows/flowModel.js';
import { FLOW_DRAG_TYPE, paletteTitle } from '../../../shared/flows/flowView.js';
import { shortType } from '../../../shared/flows/flowCatalog.js';
import { displayName } from '../../../shared/vehicles/vehicleNames.js';

const sectionHeader = {
    fontSize: 12,
    color: 'var(--palette-header)',
    textTransform: 'uppercase',
    letterSpacing: 1,
    padding: '6px 10px',
    borderBottom: '1px solid var(--palette-border)',
    textAlign: 'center',
};

function Tag({ children, color, title }) {
    return (
        <span
            title={title}
            style={{
                fontSize: 8,
                padding: '1px 4px',
                borderRadius: 3,
                background: color,
                color: '#000',
                marginLeft: 'auto',
            }}
        >
            {children}
        </span>
    );
}

function Item({ payload, disabled, title, indent = false, children }) {
    return (
        <div
            draggable={!disabled}
            onDragStart={(e) => {
                e.dataTransfer.setData(FLOW_DRAG_TYPE, JSON.stringify(payload));
                e.dataTransfer.effectAllowed = 'move';
            }}
            title={title}
            style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: indent ? '4px 10px 4px 24px' : '5px 10px',
                fontSize: indent ? 12 : 13,
                cursor: disabled ? 'not-allowed' : 'grab',
                opacity: disabled ? 0.4 : 1,
                borderBottom: '1px solid var(--palette-item-div)',
                color: 'var(--palette-item-text)',
            }}
        >
            {children}
        </div>
    );
}

// What can go on the canvas: the flow's vehicle (dropped as a producer for
// its next unplaced stream) and every engine in the catalog, grouped by
// daemon, each followed by the producers it advertises. Items already
// placed, or on neither the vehicle's daemon nor the orchestrator, are
// disabled. Daemons the GCS couldn't list are noted.
function FlowPalette({ flow, catalog, loading, onRefresh }) {
    const free = catalog ? availableStreams(flow, catalog) : [];
    return (
        <div
            style={{
                width: 180,
                background: 'var(--palette-bg)',
                height: '100%',
                overflowY: 'auto',
                borderRight: '1px solid var(--palette-border)',
            }}
        >
            <div style={{ ...sectionHeader, position: 'relative' }}>
                <span style={{ lineHeight: '32px' }}>Producer</span>
                <Button
                    icon="pi pi-refresh"
                    text
                    rounded
                    size="small"
                    loading={loading}
                    style={{ position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)' }}
                    onClick={onRefresh}
                    tooltip="Refresh catalog"
                    tooltipOptions={{ position: 'bottom' }}
                />
            </div>
            {!flow.vehicle ? (
                <div className="p-2 text-sm text-color-secondary">Select a vehicle in the toolbar.</div>
            ) : (
                <Item
                    payload={{ kind: 'vehicle' }}
                    disabled={free.length === 0}
                    title={
                        free.length
                            ? `Drop to add a producer (${free.join(', ')})`
                            : 'Every stream is already on the canvas'
                    }
                >
                    <i className="pi pi-send" style={{ fontSize: 11 }} />
                    <span>{vehicleLabel(flow.vehicle, catalog ? vehicleOptions(catalog, flow.vehicle) : [])}</span>
                </Item>
            )}

            <div style={{ ...sectionHeader, marginTop: 8 }}>Engines</div>
            {catalog === null && <div className="p-2 text-sm text-color-secondary">Loading catalog…</div>}
            {catalog?.error && (
                <div className="p-2 text-sm" style={{ color: '#e8c87a' }}>
                    {catalog.error}
                </div>
            )}
            {catalog?.unavailable.map((u) => (
                <div key={u.ip} className="px-2 py-1 text-xs" style={{ color: '#e8c87a' }} title={u.reason}>
                    {u.hostname || u.ip} is unavailable
                </div>
            ))}
            {catalog?.daemons.map((daemon) => (
                <div key={daemon.ip}>
                    <div
                        className="px-2 pt-2 pb-1"
                        style={{ fontSize: 11, color: 'var(--palette-header)' }}
                        title={daemon.ip}
                    >
                        {daemonLabel(daemon)}
                        {daemon.local ? ' (orchestrator)' : ''}
                    </div>
                    {daemon.engines.length === 0 && (
                        <div className="px-2 pb-2 text-xs text-color-secondary">No engines</div>
                    )}
                    {daemon.engines.map((engine) => {
                        const placed = isEnginePlaced(flow, catalog, engine.name);
                        const location = engineLocation(catalog, flow.vehicle, templateName(catalog, engine.name));
                        const unreachable = flow.vehicle && location === null;
                        const unavailable = !flow.vehicle
                            ? 'Select a vehicle first'
                            : unreachable
                              ? "Not on the vehicle's daemon or the orchestrator"
                              : null;
                        return (
                            <div key={engine.name}>
                                <Item
                                    disabled={placed || !flow.vehicle || unreachable}
                                    payload={{ kind: 'engine', engine: engine.name }}
                                    title={placed ? 'Already on the canvas' : (unavailable ?? paletteTitle(engine))}
                                >
                                    <i className="pi pi-microchip" style={{ fontSize: 11 }} />
                                    <span>{displayName(engine.name)}</span>
                                    {engine.category && (
                                        <span style={{ fontSize: 9, opacity: 0.7 }}>{engine.category}</span>
                                    )}
                                    {!engine.typed && (
                                        <Tag color="#e8c87a" title={engine.problem ?? undefined}>
                                            untyped
                                        </Tag>
                                    )}
                                    {flow.vehicle && (
                                        <Tag
                                            color={location === 'local' ? '#a3e8a0' : location ? '#7ecfff' : '#ff8888'}
                                        >
                                            {location ?? 'unreachable'}
                                        </Tag>
                                    )}
                                </Item>
                                {(engine.producers ?? []).map((producer) => {
                                    const producerPlaced = isEngineProducerPlaced(
                                        flow,
                                        catalog,
                                        engine.name,
                                        producer.name,
                                    );
                                    // Only a local engine's producers can feed the vehicle's flow
                                    const notLocal =
                                        flow.vehicle && location !== 'local'
                                            ? engineProducerProblem(flow, catalog, templateName(catalog, engine.name))
                                            : null;
                                    return (
                                        <Item
                                            key={producer.name}
                                            indent
                                            disabled={producerPlaced || Boolean(unavailable) || Boolean(notLocal)}
                                            payload={{
                                                kind: 'engineProducer',
                                                engine: engine.name,
                                                producer: producer.name,
                                            }}
                                            title={
                                                producerPlaced
                                                    ? 'Already on the canvas'
                                                    : (unavailable ??
                                                      notLocal ??
                                                      `Producer of ${shortType(producer.type)}; drop to add`)
                                            }
                                        >
                                            <i className="pi pi-send" style={{ fontSize: 10 }} />
                                            <span>{producer.name}</span>
                                            <span style={{ fontSize: 9, opacity: 0.7, marginLeft: 'auto' }}>
                                                {shortType(producer.type)}
                                            </span>
                                        </Item>
                                    );
                                })}
                            </div>
                        );
                    })}
                </div>
            ))}
        </div>
    );
}

export default FlowPalette;

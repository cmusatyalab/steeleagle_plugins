// The Orchestrate page's left column: every daemon the GCS's daemon knows
// of, with a status dot, the selected one highlighted.
import React from 'react';
import { Message } from 'primereact/message';
import { daemonName, stateText } from './daemonName.js';

const STATE_COLORS = { up: 'var(--green-500)', services_failed: 'var(--orange-500)', unreachable: 'var(--red-500)' };

function StatusDot({ daemon, restarting }) {
    const color = restarting ? 'var(--blue-500)' : (STATE_COLORS[daemon.state] ?? STATE_COLORS.unreachable);
    return (
        <span
            title={restarting ? 'Restarting' : stateText(daemon)}
            style={{
                width: '10px',
                height: '10px',
                borderRadius: '50%',
                flexShrink: 0,
                backgroundColor: color,
                border: `2px solid ${color}`,
            }}
        />
    );
}

// daemons is null until the first list; follows marks those restarting.
function DaemonList({ daemons, error, selectedIp, onSelect, follows }) {
    return (
        <div
            className="border-round p-2"
            style={{ backgroundColor: 'var(--surface-card)', border: '1px solid var(--surface-border)' }}
        >
            <div className="font-bold mb-2 px-1">Daemons</div>
            {error && <Message severity="error" text={error} className="w-full mb-2" />}
            {daemons === null && !error && (
                <div className="text-color-secondary text-sm px-1 pb-2">Loading daemons...</div>
            )}
            <div style={{ maxHeight: '60vh', overflowY: 'auto' }}>
                {(daemons ?? []).map((d) => (
                    <div
                        key={d.ip}
                        onClick={() => onSelect(d.ip)}
                        className="flex align-items-center gap-2 p-2 border-round cursor-pointer mb-1"
                        style={{
                            backgroundColor: d.ip === selectedIp ? 'var(--surface-hover)' : undefined,
                            borderLeft:
                                d.ip === selectedIp ? '3px solid var(--primary-color)' : '3px solid transparent',
                        }}
                    >
                        <StatusDot daemon={d} restarting={!!follows[d.ip]} />
                        <div className="flex-1" style={{ minWidth: 0 }}>
                            <div className="text-sm font-semibold white-space-nowrap overflow-hidden text-overflow-ellipsis">
                                {daemonName(d)}
                                {d.local ? ' (this GCS)' : ''}
                            </div>
                            <div className="text-xs text-color-secondary white-space-nowrap overflow-hidden text-overflow-ellipsis">
                                {d.ip} ·{' '}
                                {follows[d.ip]
                                    ? 'restarting'
                                    : `${d.services.length} service${d.services.length === 1 ? '' : 's'}`}
                            </div>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}

export default DaemonList;

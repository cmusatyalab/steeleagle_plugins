import { bytePercent, byteProgressLabel } from '../byteProgress.js';

// Client side of the mission upload/deploy NDJSON streams -- see
// docs/superpowers/specs/2026-09-28-mission-upload-streaming-design.md.

// Splits buffered NDJSON text into parsed complete lines plus the trailing
// partial line still waiting for more bytes.
export function splitNdjson(buffer) {
    const parts = buffer.split('\n');
    const rest = parts.pop();
    const events = parts.filter((line) => line.trim() !== '').map((line) => JSON.parse(line));
    return { events, rest };
}

// Reads a fetch Response body as NDJSON, calling onEvent per event.
export async function readNdjson(response, onEvent) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const { events, rest } = splitNdjson(buffer);
        buffer = rest;
        events.forEach(onEvent);
    }
    buffer += decoder.decode();
    if (buffer.trim() !== '') onEvent(JSON.parse(buffer));
}

// POSTs and relays the NDJSON response; throws Error(detail) on non-2xx.
export async function streamUpload(url, init, onEvent) {
    const response = await fetch(url, init);
    if (!response.ok) {
        let detail = `Server error ${response.status}`;
        try {
            const body = await response.json();
            if (body.detail) detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
        } catch {
            /* keep the status-code message */
        }
        throw new Error(detail);
    }
    await readNdjson(response, onEvent);
}

export function initialUploadState(vehicles) {
    return {
        stage: null,
        error: null,
        errors: [],
        vehicles: Object.fromEntries(vehicles.map((v) => [v, { sent: 0, total: 0, status: 'pending', details: '' }])),
    };
}

const DONE = new Set(['success', 'failed']);

export function applyUploadEvent(state, ev) {
    switch (ev.type) {
        case 'stage':
            return { ...state, stage: ev.stage };
        case 'progress': {
            const cur = state.vehicles[ev.vehicle] ?? { sent: 0, total: 0, status: 'pending', details: '' };
            if (DONE.has(cur.status)) return state;
            return {
                ...state,
                vehicles: {
                    ...state.vehicles,
                    [ev.vehicle]: { ...cur, sent: ev.sent, total: ev.total, status: 'uploading' },
                },
            };
        }
        case 'result': {
            const cur = state.vehicles[ev.vehicle] ?? { sent: 0, total: 0, status: 'pending', details: '' };
            return {
                ...state,
                vehicles: {
                    ...state.vehicles,
                    [ev.vehicle]: { ...cur, status: ev.success ? 'success' : 'failed', details: ev.details ?? '' },
                },
            };
        }
        case 'error':
            return { ...state, error: ev.detail, errors: ev.errors ?? [] };
        default:
            return state;
    }
}

export function isUploadFinished(state) {
    return state.error !== null || Object.values(state.vehicles).every((v) => DONE.has(v.status));
}

// Called once streamUpload's promise resolves (the NDJSON stream ended
// cleanly). If some vehicle never got a result and there was no error line,
// the state would otherwise stay "in progress" forever (Dismiss disabled,
// Deploy/Upload spinning) -- surface that as a terminal error instead.
export function finishUpload(state) {
    if (!isUploadFinished(state)) {
        return applyUploadEvent(state, { type: 'error', detail: 'Stream ended before all vehicles reported a result' });
    }
    return state;
}

// sent and total are bytes the vehicle has acknowledged, and the mission's size
export function progressPercent(v) {
    if (v.status === 'success') return 100;
    return bytePercent(v.sent, v.total);
}

// A vehicle's line in the upload dialog: its bytes uploaded while uploading,
// else its result.
export function vehicleStatusText(v) {
    switch (v.status) {
        case 'success':
            return `✓ ${v.details || 'Uploaded'}`;
        case 'failed':
            return `✗ ${v.details || 'Failed'}`;
        case 'uploading':
            return byteProgressLabel(v.sent, v.total);
        default:
            return 'Waiting…';
    }
}

export const MISSION_NAME_RULE = "mission name must be 1-64 letters, digits, '_', '-' or '.', not starting with '.'";

// Returns null for a valid mission name, else the rule message. Mirrors the
// GCS's ValidName.
export function validMissionName(name) {
    return /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/.test(name ?? '') ? null : MISSION_NAME_RULE;
}

// A mission name from a file name: the extension is dropped and characters the
// rule doesn't allow become '_'. Empty when nothing usable is left.
export function defaultMissionName(fileName) {
    const stem = (fileName ?? '').replace(/\.[^.]*$/, '');
    return stem
        .replace(/[^A-Za-z0-9_.-]/g, '_')
        .replace(/^\./, '_')
        .slice(0, 64);
}

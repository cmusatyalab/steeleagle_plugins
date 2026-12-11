// The detection pins' calls to the GCS. Each resolves to the answer's body
// and throws an Error with the reason on failure, so callers use try/catch.
// The changes are sent as JSON, which the GCS requires of them.
import { request } from '../../shared/api.js';

async function call(method, path, body) {
    const { data, error } = await request(method, path, { body });
    if (error) throw new Error(error);
    return data;
}

// The pins and the shared settings: {settings, pins}.
export function fetchPins() {
    return call('GET', '/api/pins');
}

// Replaces the shared settings; resolves to them as the server keeps them.
export function putPinSettings(settings) {
    return call('PUT', '/api/pins/settings', settings);
}

// Removes every pin for everyone; resolves to {cleared}.
export function clearPins() {
    return call('POST', '/api/pins/clear', {});
}

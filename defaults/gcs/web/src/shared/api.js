// The one way the web UI calls the GCS's HTTP API.
//
// Every call resolves, never rejects, to { ok, status, data, error }:
//   ok      whether the call succeeded (a 2xx answer with a JSON body, or 204)
//   status  the HTTP status; 0 when no answer came at all
//   data    the parsed JSON body, or null when there was none
//   error   one line for the operator saying why the call failed, else null
//
// A feature wraps the routes it uses in its own api.js (see
// features/orchestrate/api.js), whose functions resolve to { data, error }.

// Paths are relative, so the calls go to whichever host served the page.
function withQuery(path, query) {
    if (!query) return path;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) params.append(key, value);
    }
    const encoded = params.toString();
    return encoded ? `${path}?${encoded}` : path;
}

// Why a call that got an answer failed. The GCS answers an error with
// {"detail": "why"}; the config routes give a located {message, line, column}.
function errorText(status, data) {
    const detail = data?.detail;
    if (typeof detail === 'string') return detail;
    if (detail && typeof detail === 'object' && detail.message) {
        return detail.line ? `${detail.message} (line ${detail.line}, column ${detail.column})` : detail.message;
    }
    return `Request rejected (HTTP ${status}).`;
}

export async function request(method, path, { body, query } = {}) {
    let response;
    try {
        response = await fetch(withQuery(path, query), {
            method,
            headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    } catch (err) {
        return { ok: false, status: 0, data: null, error: `Request failed: ${err.message}` };
    }
    const { status } = response;
    if (status === 204) return { ok: true, status, data: null, error: null };
    let data;
    try {
        data = await response.json();
    } catch {
        return { ok: false, status, data: null, error: `Server returned a non-JSON response (status ${status}).` };
    }
    if (status >= 400) return { ok: false, status, data, error: errorText(status, data) };
    return { ok: true, status, data, error: null };
}

export const get = (path, query) => request('GET', path, { query });
export const post = (path, body) => request('POST', path, { body });
export const put = (path, body) => request('PUT', path, { body });

// The URL of a websocket route on the host that served the page.
export function wsUrl(path) {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}${path}`;
}

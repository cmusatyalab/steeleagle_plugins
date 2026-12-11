// The one way the web UI calls the GCS's HTTP API.
//
// Every call resolves, never rejects, to { ok, status, data, error }:
//   ok      whether the call succeeded (a 2xx answer with a JSON body, or 204)
//   status  the HTTP status; 0 when no answer came at all
//   data    the parsed JSON body, or null when there was none
//   error   one line for the operator saying why the call failed, else null
//
// A call given an AbortSignal that is aborted resolves to
// { ok: false, status: 0, data: null, error: null, aborted: true }: nothing
// to show, since the caller asked for it.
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

const ABORTED = { ok: false, status: 0, data: null, error: null, aborted: true };

// Sends the request; resolves to { response }, or to { failed }, the call's
// result, when no answer came.
async function send(method, path, { body, query, signal }) {
    try {
        const response = await fetch(withQuery(path, query), {
            method,
            headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal,
        });
        return { response };
    } catch (err) {
        if (signal?.aborted) return { failed: ABORTED };
        return { failed: { ok: false, status: 0, data: null, error: `Request failed: ${err.message}` } };
    }
}

export async function request(method, path, { body, query, signal } = {}) {
    const { response, failed } = await send(method, path, { body, query, signal });
    if (failed) return failed;
    const { status } = response;
    if (status === 204) return { ok: true, status, data: null, error: null };
    let data;
    try {
        data = await response.json();
    } catch {
        if (signal?.aborted) return ABORTED;
        return { ok: false, status, data: null, error: `Server returned a non-JSON response (status ${status}).` };
    }
    if (status >= 400) return { ok: false, status, data, error: errorText(status, data) };
    return { ok: true, status, data, error: null };
}

// POSTs JSON and resolves to the answer as a Blob (a file to download), or,
// on failure, to the server's reason as request does.
export async function postBlob(path, body) {
    const { response, failed } = await send('POST', path, { body });
    if (failed) return failed;
    const { status } = response;
    if (status >= 400) {
        const data = await response.json().catch(() => null);
        return { ok: false, status, data: null, error: errorText(status, data) };
    }
    try {
        return { ok: true, status, data: await response.blob(), error: null };
    } catch (err) {
        // The answer broke off partway through the file
        return { ok: false, status, data: null, error: `Request failed: ${err.message}` };
    }
}

export const get = (path, query) => request('GET', path, { query });
export const post = (path, body) => request('POST', path, { body });
export const put = (path, body) => request('PUT', path, { body });

// The absolute URL of a route on the host that served the page, for what
// can't take a relative path: EventSource, XHR uploads, media and links.
export function apiUrl(path) {
    return `${window.location.protocol}//${window.location.host}${path}`;
}

// A call's { data, error, aborted }, with no data when it failed or was
// aborted, for api.js functions that pass a request's answer on.
export function result({ data, error, aborted }) {
    return { data: error || aborted ? null : data, error, aborted: !!aborted };
}

// The URL of a websocket route on the host that served the page.
export function wsUrl(path) {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}${path}`;
}

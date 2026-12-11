// The AI settings' calls to the GCS: the chat status and the saved API keys.
// Each resolves to { data, error, aborted } (see shared/api.js).
//
// Chat's replies (chat/hooks/useChatSessions.js) and Inferred Mission's run
// events stream, so they use fetchEventSource and EventSource instead;
// Inferred Mission's other calls are in inferred-mission/api.js.
import { request } from '../../shared/api.js';

const CREDENTIALS = '/api/ai/credentials';

// A call's { data, error, aborted }, with no data when it failed.
const result = ({ data, error, aborted }) => ({ data: error || aborted ? null : data, error, aborted: !!aborted });

// The chat model in use and whether its provider has a key.
export async function fetchChatStatus(signal) {
    return result(await request('GET', '/api/chat/status', { signal }));
}

// Which providers have a key, where it came from, and whether this page may
// change them (can_manage).
export async function fetchCredentials(signal) {
    return result(await request('GET', CREDENTIALS, { signal }));
}

// Saves a provider's key on the GCS; data is the new credential status.
export async function saveKey(provider, key, signal) {
    return result(await request('PUT', `${CREDENTIALS}/${provider}`, { body: { key }, signal }));
}

// Clears a provider's saved key; data is the new credential status.
export async function clearKey(provider, signal) {
    return result(await request('DELETE', `${CREDENTIALS}/${provider}`, { signal }));
}

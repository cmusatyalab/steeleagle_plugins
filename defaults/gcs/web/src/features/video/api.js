// The video feature's call to the GCS, resolving to { data, error, aborted }
// (see shared/api.js). The WebRTC offer is webrtcVideo.js's, since it is
// made with an injected fetch the tests drive.
import { request } from '../../shared/api.js';

// The streams the GCS receives, one per producer, with the vehicle and when
// it was last seen.
export async function fetchStreams(signal) {
    const { data, error, aborted } = await request('GET', '/api/streams', { signal });
    return { data: error || aborted ? null : data, error, aborted: !!aborted };
}

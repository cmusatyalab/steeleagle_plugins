import { useEffect, useRef, useState } from 'react';
import { fetchStreams } from './api.js';
import { createVideoSession, startStreamMonitor } from './webrtcVideo.js';

const IDLE = { stream: null, status: 'idle', error: null };
const WAITING = { stream: null, status: 'waiting', error: null };

// Live video of `vehicle` (full vehicle name) over WebRTC. Polls /api/streams
// until the vehicle has a video producer, then connects; the peer connection
// is closed when the vehicle changes or the component unmounts.
//
// `engine` (a full engine service name, or null) is the engine whose results
// are wanted; each one, about the camera shown, is passed to `onResult` as the
// GCS sends it (rtc.DataMessage). Changing either doesn't reconnect.
export function useVehicleVideo(vehicle, engine = null, onResult = null) {
    // The video's state, with the vehicle it is for. A new vehicle starts it
    // over (derived state, reset while rendering; React re-renders at once).
    const [shown, setShown] = useState(() => ({ vehicle, state: vehicle ? WAITING : IDLE }));
    if (shown.vehicle !== vehicle) {
        setShown({ vehicle, state: vehicle ? WAITING : IDLE });
    }
    const sessionRef = useRef(null);
    const engineRef = useRef(engine);
    const onResultRef = useRef(onResult);

    useEffect(() => {
        onResultRef.current = onResult;
    }, [onResult]);

    useEffect(() => {
        engineRef.current = engine;
        sessionRef.current?.setResultsEngine(engine);
    }, [engine]);

    useEffect(() => {
        if (!vehicle) return undefined;
        let cancelled = false;

        const session = createVideoSession({
            fetchImpl: (...args) => fetch(...args),
            PeerConnection: RTCPeerConnection,
            onChange: (s) => {
                if (!cancelled) setShown({ vehicle, state: s });
            },
            onResult: (message) => {
                if (!cancelled) onResultRef.current?.(message);
            },
        });
        session.setResultsEngine(engineRef.current);
        sessionRef.current = session;

        const stop = startStreamMonitor({
            vehicle,
            session,
            // null when the streams can't be read, so this poll is skipped
            fetchStreams: async () => (await fetchStreams()).data,
        });

        return () => {
            cancelled = true;
            sessionRef.current = null;
            stop();
            session.close();
        };
    }, [vehicle]);

    return shown.vehicle === vehicle ? shown.state : vehicle ? WAITING : IDLE;
}

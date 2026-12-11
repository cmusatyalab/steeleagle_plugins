import { useEffect, useState } from 'react';
import { fetchStreams } from './api.js';
import { createVideoFeedTracker } from './videoFeeds.js';

// Whether each vehicle's video is reaching the GCS, as
// {vehicle: {live, ageMs}} (see createVideoFeedTracker), from one poll of
// /api/streams shared by every vehicle.
export function useVideoFeeds(pollMs = 1000) {
    const [feeds, setFeeds] = useState({});

    useEffect(() => {
        const tracker = createVideoFeedTracker();
        let cancelled = false;
        const poll = async () => {
            // On a failure the last feeds stay: the GCS is unreachable, and the
            // rest of the UI says so
            const { data: streams, error } = await fetchStreams();
            if (!error && !cancelled) setFeeds(tracker.observe(streams));
        };
        poll();
        const timer = setInterval(poll, pollMs);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [pollMs]);

    return feeds;
}

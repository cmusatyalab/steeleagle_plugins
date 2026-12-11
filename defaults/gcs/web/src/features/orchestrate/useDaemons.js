// The Orchestrate page's daemons: the list from the GCS's daemon, polled, and
// what the page tracks about each of them.
//
//   daemons   the list (each with its services), null until the first answer;
//             a failed poll keeps the last list
//   error     why the last poll failed, else null. None is shown while the
//             GCS's own daemon restarts: the GCS goes with it.
//   follows   the daemons being followed after a restart or an applied
//             config, by IP: {startedAt, sawDown, name, own}. A toast says
//             when each is back, back with failed services, or not back in
//             time (see restart.js).
//   pending   package changes made since each daemon's last restart, by IP:
//             {uri: 'install' | 'remove'}; cleared once it restarts.
//
// The list is polled every 5 s (admin status, not telemetry; contrast
// app/useVehicles.js's 500 ms poll), and every second while following.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '../../shared/toast.jsx';
import { fetchDaemons, restartDaemon } from './api.js';
import { daemonName } from './daemonName.js';
import { applyOutcome, followStep } from './restart.js';

const POLL_INTERVAL_MS = 5000;
const FOLLOW_POLL_INTERVAL_MS = 1000;

export function useDaemons() {
    const show = useToast();
    const [daemons, setDaemons] = useState(null);
    const [error, setError] = useState(null);
    const [follows, setFollows] = useState({});
    const [pending, setPending] = useState({});
    const latest = useRef(0);
    // The polls read the follows through a ref, so they needn't restart on
    // every change
    const followsRef = useRef(follows);
    useEffect(() => {
        followsRef.current = follows;
    }, [follows]);

    // One step of following each followed daemon, given the new list
    const settle = useCallback(
        (list, listError) => {
            const now = Date.now();
            const current = followsRef.current;
            if (!Object.keys(current).length) return;
            const next = { ...current };
            for (const [ip, f] of Object.entries(current)) {
                const d = list?.find((x) => x.ip === ip) ?? null;
                const step = followStep(f, listError ? null : d, now);
                if (step.outcome === 'waiting') {
                    next[ip] = { ...f, sawDown: step.sawDown };
                    continue;
                }
                delete next[ip];
                if (step.outcome === 'back' || step.outcome === 'failed') {
                    setPending((p) => {
                        const rest = { ...p };
                        delete rest[ip];
                        return rest;
                    });
                }
                show(
                    {
                        back: { severity: 'success', summary: f.name, detail: `${f.name} is back.` },
                        failed: {
                            severity: 'error',
                            summary: f.name,
                            detail: `${f.name} is back, but its services failed to start: ${d?.error}`,
                            sticky: true,
                        },
                        timeout: {
                            severity: 'warn',
                            summary: f.name,
                            detail: `${f.name} hasn't come back; check it on its host with eagle.`,
                            sticky: true,
                        },
                    }[step.outcome],
                );
            }
            setFollows(next);
        },
        [show],
    );

    // Lists the daemons; only the newest answer counts.
    const refresh = useCallback(async () => {
        const request = ++latest.current;
        const result = await fetchDaemons();
        if (request !== latest.current) return;
        const ownRestarting = Object.values(followsRef.current).some((f) => f.own);
        setError(result.error && !ownRestarting ? result.error : null);
        if (result.data) setDaemons(result.data);
        settle(result.data, result.error);
    }, [settle]);

    const following = Object.keys(follows).length > 0;
    useEffect(() => {
        // refresh sets state only after its request answers, not during the
        // effect; the rule can't see past the call
        // eslint-disable-next-line react-hooks/set-state-in-effect
        refresh();
        const id = setInterval(refresh, following ? FOLLOW_POLL_INTERVAL_MS : POLL_INTERVAL_MS);
        return () => clearInterval(id);
    }, [refresh, following]);

    const follow = useCallback(
        (daemon) =>
            setFollows((f) => ({
                ...f,
                [daemon.ip]: { startedAt: Date.now(), sawDown: false, name: daemonName(daemon), own: daemon.local },
            })),
        [],
    );

    // Restarts the daemon and follows it back, or says why it can't.
    const restart = useCallback(
        async (daemon) => {
            const result = await restartDaemon(daemon.ip);
            const outcome = applyOutcome(result, { own: daemon.local });
            if (outcome === 'applied' || outcome === 'restarting') {
                show({ severity: 'info', summary: daemonName(daemon), detail: 'Restarting...' });
                follow(daemon);
            } else {
                show({ severity: 'error', summary: `Restart ${daemonName(daemon)}`, detail: result.error });
            }
        },
        [show, follow],
    );

    const addPending = useCallback(
        (ip, uri, action) =>
            setPending((p) => ({
                ...p,
                [ip]: { ...(p[ip] ?? {}), [uri]: action },
            })),
        [],
    );

    return { daemons, error, follows, pending, refresh, follow, restart, addPending };
}

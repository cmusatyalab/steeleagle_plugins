// What restarting a daemon means to the Orchestrate page, whether by Restart
// Daemon or by applying a config (which restarts it): the warning shown
// first, what the answer means, and following the daemon until it is back.
// The GCS's own daemon (own) runs this GCS too, so its restart can cut the
// answer off and the page loses the GCS until it returns.

// The warning before anything that restarts a daemon.
export function restartWarning({ own }) {
    const base =
        'This restarts the daemon and every service on it, vehicles included. Do not do this while a vehicle is flying or running a mission.';
    return own
        ? `${base} This daemon also runs this GCS: the GCS restarts and this page disconnects until it is back.`
        : base;
}

// What an apply or restart result means. On the GCS's own daemon the GCS
// restarts too, which can cut the answer off: that is a restart, not a
// failure.
export function applyOutcome(result, { own }) {
    if (!result.error) return 'applied';
    if (result.conflict) return 'conflict';
    if (result.errors) return 'refused';
    if (result.networkError && own) return 'restarting';
    return 'failed';
}

// How long after an apply or restart a daemon listed up counts as back even
// if the page never saw it go, and how long to wait for it at all.
export const FOLLOW_GRACE_MS = 5000;
export const FOLLOW_TIMEOUT_MS = 60000;

// One step of following a daemon after an apply or restart, given how it is
// listed now (null if it isn't, or the list failed): {outcome, sawDown},
// outcome 'waiting', 'back', 'failed' (its services didn't start) or
// 'timeout'.
export function followStep({ startedAt, sawDown }, daemon, now) {
    // Right after an apply the daemon can still be listed as it was, failed
    // services included, so a state only counts once it has gone and come
    // back, or after the grace period
    const settled = sawDown || now - startedAt >= FOLLOW_GRACE_MS;
    if (daemon?.state === 'services_failed' && settled) return { outcome: 'failed', sawDown };
    if (daemon?.state === 'up' && settled) return { outcome: 'back', sawDown };
    const down = sawDown || (daemon?.state !== 'up' && daemon?.state !== 'services_failed');
    if (now - startedAt > FOLLOW_TIMEOUT_MS) return { outcome: 'timeout', sawDown: down };
    return { outcome: 'waiting', sawDown: down };
}

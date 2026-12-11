import { describe, it, expect } from 'vitest';
import { FOLLOW_GRACE_MS, FOLLOW_TIMEOUT_MS, applyOutcome, followStep, restartWarning } from './restart.js';

describe('restartWarning', () => {
    it('warns of the restart, and of the GCS on its own daemon', () => {
        const base =
            'This restarts the daemon and every service on it, vehicles included. Do not do this while a vehicle is flying or running a mission.';
        expect(restartWarning({ own: false })).toBe(base);
        expect(restartWarning({ own: true })).toBe(
            `${base} This daemon also runs this GCS: the GCS restarts and this page disconnects until it is back.`,
        );
    });
});

describe('applyOutcome', () => {
    const ok = { conflict: false, errors: null, error: null, networkError: false };
    it('classifies the result of an apply or restart', () => {
        expect(applyOutcome(ok, { own: false })).toBe('applied');
        expect(applyOutcome({ ...ok, networkError: true, error: 'Request failed' }, { own: true })).toBe('restarting');
        expect(applyOutcome({ ...ok, networkError: true, error: 'Request failed' }, { own: false })).toBe('failed');
        expect(applyOutcome({ ...ok, conflict: true, error: 'changed' }, { own: false })).toBe('conflict');
        expect(applyOutcome({ ...ok, errors: ['e'], error: 'refused' }, { own: true })).toBe('refused');
        expect(applyOutcome({ ...ok, error: 'denied' }, { own: false })).toBe('failed');
    });
});

describe('followStep', () => {
    it('waits until the daemon has gone and come back up', () => {
        const start = { startedAt: 0, sawDown: false };
        const up = { state: 'up' };
        // Still listed up right after Apply: not back yet
        expect(followStep(start, up, 1000)).toEqual({ outcome: 'waiting', sawDown: false });
        // Gone (unlisted, or the list failed), then up
        const gone = followStep(start, null, 1500);
        expect(gone).toEqual({ outcome: 'waiting', sawDown: true });
        expect(followStep({ ...start, ...gone }, up, 2000).outcome).toBe('back');
        expect(followStep(start, { state: 'unreachable', error: 'restarting' }, 1500)).toEqual({
            outcome: 'waiting',
            sawDown: true,
        });
        // Up past the grace period counts even if it was never seen down
        expect(followStep(start, up, FOLLOW_GRACE_MS).outcome).toBe('back');
        // Still listed failed right after a fix is applied: the old reason, not the outcome
        expect(followStep(start, { state: 'services_failed', error: 'old' }, 500)).toEqual({
            outcome: 'waiting',
            sawDown: false,
        });
        expect(
            followStep({ startedAt: 0, sawDown: true }, { state: 'services_failed', error: 'x' }, 1500).outcome,
        ).toBe('failed');
        expect(followStep(start, { state: 'services_failed', error: 'x' }, FOLLOW_GRACE_MS).outcome).toBe('failed');
        expect(followStep({ startedAt: 0, sawDown: true }, null, FOLLOW_TIMEOUT_MS + 1).outcome).toBe('timeout');
    });
});

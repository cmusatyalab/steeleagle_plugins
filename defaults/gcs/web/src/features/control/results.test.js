import { describe, it, expect } from 'vitest';
import { resultMessage } from './results.js';

const ok = (vehicle, command = 'Land') => ({ vehicle, command, success: true, details: '' });
const failed = (vehicle, details, command = 'Land') => ({ vehicle, command, success: false, details });
const A = '100.64.0.1.alpha';
const B = '100.64.0.2.bravo';

describe('resultMessage', () => {
    it('reports a request that failed outright', () => {
        expect(resultMessage('Land', { data: null, error: 'boom' })).toEqual({
            severity: 'error',
            summary: 'Land failed',
            detail: 'boom',
        });
    });

    it('reports success when every vehicle succeeded', () => {
        expect(resultMessage('Land', { data: { results: [ok(A), ok(B)] }, error: null })).toEqual({
            severity: 'success',
            summary: 'Land',
            detail: 'Sent to alpha, bravo',
        });
    });

    it('reports every failed vehicle and why when all failed', () => {
        expect(resultMessage('Land', { data: { results: [failed(A, 'no'), failed(B, 'no')] }, error: null })).toEqual({
            severity: 'error',
            summary: 'Land failed',
            detail: 'Failed: alpha: no; bravo: no',
        });
    });

    it('reports both the failed and the succeeded vehicles of a mix', () => {
        expect(resultMessage('Land', { data: { results: [failed(A, 'no'), ok(B)] }, error: null })).toEqual({
            severity: 'error',
            summary: 'Land failed on 1 of 2',
            detail: 'Failed: alpha: no. Succeeded: bravo',
        });
    });

    it('names the failed call of a vehicle with several, and counts it as failed', () => {
        const results = [ok(A, 'Hold'), failed(A, 'why', 'StopMission'), ok(B, 'Hold'), ok(B, 'StopMission')];
        expect(resultMessage('Hold', { data: { results }, error: null })).toEqual({
            severity: 'error',
            summary: 'Hold failed on 1 of 2',
            detail: 'Failed: alpha (StopMission): why. Succeeded: bravo',
        });
    });

    it('says so when no vehicle answered', () => {
        expect(resultMessage('Land', { data: { results: [] }, error: null })).toEqual({
            severity: 'success',
            summary: 'Land',
            detail: 'No vehicles answered',
        });
    });

    it('says a failure without details failed', () => {
        expect(resultMessage('Land', { data: { results: [failed(A, '')] }, error: null }).detail).toBe(
            'Failed: alpha: failed',
        );
    });
});

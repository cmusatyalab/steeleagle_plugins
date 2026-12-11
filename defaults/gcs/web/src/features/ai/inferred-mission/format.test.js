import { describe, expect, it } from 'vitest';
import { durationLabel, label, timestamp } from './format.js';

describe('format', () => {
    it('writes timestamps as mm:ss, with hundredths when needed and a minus sign before takeoff', () => {
        expect(timestamp(75.5)).toBe('01:15.50');
        expect(timestamp(75)).toBe('01:15');
        expect(timestamp(-3)).toBe('−00:03');
        expect(timestamp(undefined)).toBe('00:00');
    });

    it('writes durations in seconds under a minute, and as timestamps from one minute', () => {
        expect(durationLabel(2)).toBe('2.00 s');
        expect(durationLabel(90)).toBe('01:30');
        expect(durationLabel(NaN)).toBe('—');
        expect(durationLabel(null)).toBe('—');
    });

    it('turns status names into words', () => {
        expect(label('in_progress')).toBe('in progress');
        expect(label()).toBe('pending');
    });
});

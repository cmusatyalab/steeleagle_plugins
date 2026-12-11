import { describe, it, expect, vi, beforeEach } from 'vitest';
import { post } from '../../shared/api.js';
import { sendCommand, sendJoystick, sendGimbal, startMission } from './api.js';

vi.mock('../../shared/api.js', () => ({ post: vi.fn() }));

const answer = { results: [{ vehicle: 'a', command: 'Land', success: true, details: '' }] };

beforeEach(() => {
    post.mockReset();
    post.mockResolvedValue({ ok: true, status: 200, data: answer, error: null });
});

describe('control api', () => {
    it('sends a command to the vehicles', async () => {
        expect(await sendCommand({ land: true }, ['a'])).toEqual({ data: answer, error: null });
        expect(post).toHaveBeenCalledWith('/api/command', { land: true, vehicles: ['a'] });
    });

    it('sends a velocity', async () => {
        await sendJoystick({ xvel: 1, yvel: 0, zvel: 0, angularvel: 0 }, ['a', 'b']);
        expect(post).toHaveBeenCalledWith('/api/joystick', {
            xvel: 1,
            yvel: 0,
            zvel: 0,
            angularvel: 0,
            vehicles: ['a', 'b'],
        });
    });

    it('sends gimbal offsets', async () => {
        await sendGimbal({ pitch: 15, yaw: 0, roll: 0 }, ['a']);
        expect(post).toHaveBeenCalledWith('/api/gimbal', { pitch: 15, yaw: 0, roll: 0, vehicles: ['a'] });
    });

    it('starts missions', async () => {
        await startMission(['a']);
        expect(post).toHaveBeenCalledWith('/api/start', { vehicles: ['a'] });
    });

    it('resolves a failure to its error, without data', async () => {
        post.mockResolvedValue({ ok: false, status: 503, data: { detail: 'no daemon' }, error: 'no daemon' });
        expect(await sendCommand({ land: true }, ['a'])).toEqual({ data: null, error: 'no daemon' });
    });
});

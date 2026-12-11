import { describe, it, expect } from 'vitest';
import { keyActions, gamepadActions } from './controlKeys.js';

const settings = { manualControl: true, takeOffAltitude: 4, gimbalVelocity: 15 };
const off = { ...settings, manualControl: false };
const key = (code, mods = {}) => ({ code, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...mods });
const pressed = (...indices) => Object.fromEntries(indices.map((i) => [i, { pressed: true, value: 1 }]));

describe('keyActions', () => {
    it('holds and takes manual control on Escape, manual or not', () => {
        const want = [
            { type: 'command', body: { hold: true } },
            { type: 'manual', on: true },
        ];
        expect(keyActions(key('Escape'), off)).toEqual(want);
        expect(keyActions(key('Escape'), settings)).toEqual(want);
    });

    it('assigns a control group on Shift+digit and recalls it on the digit', () => {
        expect(keyActions(key('Digit2', { shiftKey: true }), off)).toEqual([{ type: 'assignGroup', digit: '2' }]);
        expect(keyActions(key('Digit2'), off)).toEqual([{ type: 'recallGroup', digit: '2' }]);
    });

    it('ignores a digit with any other modifier', () => {
        expect(keyActions(key('Digit2', { ctrlKey: true }), off)).toEqual([]);
        expect(keyActions(key('Digit2', { shiftKey: true, ctrlKey: true }), off)).toEqual([]);
    });

    it('maps the manual control keys', () => {
        expect(keyActions(key('KeyT'), settings)).toEqual([{ type: 'command', body: { takeoff: 4 } }]);
        expect(keyActions(key('KeyG'), settings)).toEqual([{ type: 'command', body: { land: true } }]);
        expect(keyActions(key('Home'), settings)).toEqual([{ type: 'command', body: { rth: true } }]);
        expect(keyActions(key('KeyW'), settings)).toEqual([{ type: 'move', code: 'KeyW' }]);
        expect(keyActions(key('Digit0'), settings)).toEqual([{ type: 'stop' }]);
        expect(keyActions(key('KeyR'), settings)).toEqual([{ type: 'gimbal', body: { pitch: 15, yaw: 0, roll: 0 } }]);
        expect(keyActions(key('KeyF'), settings)).toEqual([{ type: 'gimbal', body: { pitch: -15, yaw: 0, roll: 0 } }]);
    });

    it('ignores the manual control keys without manual control', () => {
        for (const code of ['KeyT', 'KeyG', 'Home', 'KeyW', 'Digit0', 'KeyR']) {
            expect(keyActions(key(code), off)).toEqual([]);
        }
    });
});

describe('gamepadActions', () => {
    it('turns manual control off on Back and holds on Start, manual or not', () => {
        expect(gamepadActions(pressed(8), off)).toEqual([{ type: 'manual', on: false }]);
        expect(gamepadActions(pressed(9), off)).toEqual([
            { type: 'command', body: { hold: true } },
            { type: 'manual', on: true },
        ]);
    });

    it('maps the manual control buttons', () => {
        expect(gamepadActions(pressed(3), settings)).toEqual([{ type: 'command', body: { takeoff: 4 } }]);
        expect(gamepadActions(pressed(0), settings)).toEqual([{ type: 'command', body: { land: true } }]);
        expect(gamepadActions(pressed(4), settings)).toEqual([{ type: 'command', body: { rth: true } }]);
        expect(gamepadActions(pressed(12), settings)).toEqual([
            { type: 'gimbal', body: { pitch: 15, yaw: 0, roll: 0 } },
        ]);
        expect(gamepadActions(pressed(13), settings)).toEqual([
            { type: 'gimbal', body: { pitch: -15, yaw: 0, roll: 0 } },
        ]);
    });

    it('ignores the manual control buttons without manual control, and unpressed buttons', () => {
        expect(gamepadActions(pressed(3, 0), off)).toEqual([]);
        expect(gamepadActions({ 9: { pressed: false, value: 0 } }, settings)).toEqual([]);
        expect(gamepadActions({}, settings)).toEqual([]);
    });
});

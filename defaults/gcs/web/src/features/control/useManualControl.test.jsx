// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { useManualControl } from './useManualControl.js';
import { sendCommand, sendGimbal, sendJoystick } from './api.js';
import { resultMessage } from './results.js';

const show = vi.hoisted(() => vi.fn());
vi.mock('../../shared/toast.jsx', () => ({ useToast: () => show }));
vi.mock('./api.js', () => ({
    sendCommand: vi.fn(),
    sendGimbal: vi.fn(),
    sendJoystick: vi.fn(),
    startMission: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ZERO = { xvel: 0, yvel: 0, zvel: 0, angularvel: 0 };
const settings = { planar: 3, angular: 120, gimbal: 15, deadzone: 10, takeoff: 3 };
const answered = (vehicles, command) => ({
    data: { results: vehicles.map((vehicle) => ({ vehicle, command, success: true, details: '' })) },
    error: null,
});
const flush = () =>
    act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });

let root;
let seen;

beforeEach(() => {
    sendCommand.mockImplementation(async (command, vehicles) => answered(vehicles, 'Land'));
    sendGimbal.mockImplementation(async (offsets, vehicles) => answered(vehicles, 'SetGimbalAngleTarget'));
    sendJoystick.mockImplementation(async (velocity, vehicles) => answered(vehicles, 'SetVelocityTarget'));
});

afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    vi.clearAllMocks();
    document.body.innerHTML = '';
});

function Probe({ onValue, ...props }) {
    onValue(useManualControl(props));
    return null;
}

async function render(props) {
    const all = {
        squadList: ['a'],
        setSquadList: vi.fn(),
        controlGroups: {},
        setControlGroups: vi.fn(),
        active: true,
        settings,
        ...props,
    };
    const report = (v) => {
        seen = v;
    };
    if (!root) {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    }
    await act(async () => root.render(<Probe onValue={report} {...all} />));
    return all;
}

const key = (type, code) =>
    act(async () => {
        document.dispatchEvent(new KeyboardEvent(type, { code }));
    });

describe('useManualControl', () => {
    it('warns and sends nothing without a squad', async () => {
        await render({ squadList: [] });
        await act(async () => seen.onCommand({ land: true }));
        expect(show).toHaveBeenCalledWith(
            expect.objectContaining({ severity: 'warn', summary: 'No Vehicles in Squad' }),
        );
        expect(sendCommand).not.toHaveBeenCalled();
    });

    it('sends a command to the squad and shows how each vehicle did', async () => {
        await render({ squadList: ['a', 'b'] });
        await act(async () => seen.onCommand({ land: true }));
        expect(sendCommand).toHaveBeenCalledWith({ land: true }, ['a', 'b']);
        expect(show).toHaveBeenLastCalledWith(resultMessage('Land', answered(['a', 'b'], 'Land')));
    });

    it('takes manual control once a hold is answered', async () => {
        await render();
        expect(seen.manualControl).toBe(false);
        await act(async () => seen.onCommand({ hold: true }));
        expect(seen.manualControl).toBe(true);
    });

    it('holds on Escape while the Control page is shown, and not otherwise', async () => {
        await render({ active: false });
        await key('keydown', 'Escape');
        expect(sendCommand).not.toHaveBeenCalled();
        await render({ active: true });
        await key('keydown', 'Escape');
        await flush();
        expect(sendCommand).toHaveBeenCalledWith({ hold: true }, ['a']);
        expect(seen.manualControl).toBe(true);
    });

    it('sends a zero to the vehicles that leave the squad while moving', async () => {
        await render({ squadList: ['a', 'b'] });
        act(() => seen.setManualControl(true));
        await key('keydown', 'KeyW');
        expect(sendJoystick).toHaveBeenCalledWith({ xvel: 3, yvel: 0, zvel: 0, angularvel: 0 }, ['a', 'b']);
        await render({ squadList: ['a'] });
        await flush();
        expect(sendJoystick).toHaveBeenCalledWith(ZERO, ['b']);
    });

    it('stops with a zero when the Control page is left while a key is held', async () => {
        await render();
        act(() => seen.setManualControl(true));
        await key('keydown', 'KeyW');
        await render({ active: false });
        await flush();
        expect(sendJoystick).toHaveBeenLastCalledWith(ZERO, ['a']);
    });

    it('holds on the gamepad Start button on any page', async () => {
        await render({ active: false });
        await act(async () => seen.setGamepadButton({ 9: { pressed: true, value: 1 } }));
        await flush();
        expect(sendCommand).toHaveBeenCalledWith({ hold: true }, ['a']);
    });

    it('acts on the other gamepad buttons on any page while manual control is on', async () => {
        await render({ active: false });
        await act(async () => seen.setGamepadButton({ 0: { pressed: true, value: 1 } }));
        await flush();
        expect(sendCommand).not.toHaveBeenCalled();
        act(() => seen.setManualControl(true));
        await act(async () => seen.setGamepadButton({ 0: { pressed: true, value: 1 } }));
        await flush();
        expect(sendCommand).toHaveBeenCalledWith({ land: true }, ['a']);
    });

    it('moves the squad with the gamepad sticks on any page while manual control is on', async () => {
        await render({ active: false });
        await act(async () => seen.setGamepadAxis({ 3: -1 }));
        expect(sendJoystick).not.toHaveBeenCalled();
        act(() => seen.setManualControl(true));
        await flush();
        expect(sendJoystick).toHaveBeenCalledWith({ xvel: 3, yvel: 0, zvel: 0, angularvel: 0 }, ['a']);
        await act(async () => seen.setGamepadAxis({}));
        await flush();
        expect(sendJoystick).toHaveBeenLastCalledWith(ZERO, ['a']);
    });

    it('ignores held keys once the Control page is left, but not the sticks', async () => {
        await render();
        act(() => seen.setManualControl(true));
        await key('keydown', 'KeyW');
        await act(async () => seen.setGamepadAxis({ 2: 1 }));
        await render({ active: false });
        await flush();
        expect(sendJoystick).toHaveBeenLastCalledWith({ xvel: 0, yvel: 3, zvel: 0, angularvel: 0 }, ['a']);
    });

    it('reports a gimbal move only when it failed', async () => {
        await render();
        await act(async () => seen.onGimbal({ pitch: 15, yaw: 0, roll: 0 }));
        expect(show).not.toHaveBeenCalled();
        sendGimbal.mockResolvedValueOnce({ data: null, error: 'down' });
        await act(async () => seen.onGimbal({ pitch: 15, yaw: 0, roll: 0 }));
        expect(show).toHaveBeenCalledWith({ severity: 'error', summary: 'Gimbal failed', detail: 'down' });
    });
});

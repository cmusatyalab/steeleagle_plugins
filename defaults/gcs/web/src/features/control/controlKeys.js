// What the keyboard and the gamepad do on the Control page, as actions for
// useManualControl to carry out. The keys and buttons are listed for the
// operator in controlMappings.js; keep the two in step.
//
// Actions:
//   { type: 'command', body }      a command for the squad, e.g. { land: true }
//   { type: 'gimbal', body }       gimbal offsets for the squad
//   { type: 'manual', on }         turn manual control on or off
//   { type: 'move', code }         a movement key went down (see MOVEMENT_KEYS)
//   { type: 'stop' }               stop moving now, with an explicit zero
//   { type: 'assignGroup', digit } save the squad as a control group
//   { type: 'recallGroup', digit } make a control group the squad
import { MOVEMENT_KEYS } from './joystick.js';

const hold = [
    { type: 'command', body: { hold: true } },
    { type: 'manual', on: true },
];
const gimbal = (pitch) => ({ type: 'gimbal', body: { pitch, yaw: 0, roll: 0 } });

// The actions for a keydown. Esc (hold) and the control-group digits work
// whether or not manual control is on; the rest only with it.
export function keyActions(e, { manualControl, takeOffAltitude, gimbalVelocity }) {
    if (e.code === 'Escape') return hold;
    const digit = e.code.match(/^Digit([1-3])$/)?.[1];
    if (digit) {
        // Any other modifier (e.g. Ctrl+1, a browser tab switch) does nothing
        if (e.altKey || e.metaKey || e.ctrlKey) return [];
        return [{ type: e.shiftKey ? 'assignGroup' : 'recallGroup', digit }];
    }
    if (!manualControl) return [];
    switch (e.code) {
        case 'KeyT':
            return [{ type: 'command', body: { takeoff: takeOffAltitude } }];
        case 'KeyG':
            return [{ type: 'command', body: { land: true } }];
        case 'Home':
            return [{ type: 'command', body: { rth: true } }];
        case 'Digit0':
            return [{ type: 'stop' }];
        case 'KeyR':
            return [gimbal(gimbalVelocity)];
        case 'KeyF':
            return [gimbal(-gimbalVelocity)];
        default:
            return MOVEMENT_KEYS[e.code] ? [{ type: 'move', code: e.code }] : [];
    }
}

// The actions for the gamepad's pressed buttons ({index: {pressed}}). Back
// (8) and Start (9, hold) work whether or not manual control is on; the
// rest only with it.
export function gamepadActions(buttons, { manualControl, takeOffAltitude, gimbalVelocity }) {
    const actions = [];
    for (const [index, state] of Object.entries(buttons)) {
        if (!state.pressed) continue;
        const i = Number(index);
        if (i === 8) actions.push({ type: 'manual', on: false });
        else if (i === 9) actions.push(...hold);
        if (!manualControl) continue;
        if (i === 3) actions.push({ type: 'command', body: { takeoff: takeOffAltitude } });
        else if (i === 0) actions.push({ type: 'command', body: { land: true } });
        else if (i === 4) actions.push({ type: 'command', body: { rth: true } });
        else if (i === 12) actions.push(gimbal(gimbalVelocity));
        else if (i === 13) actions.push(gimbal(-gimbalVelocity));
    }
    return actions;
}

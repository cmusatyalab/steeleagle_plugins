// Manual control of the squad: commands (takeoff, land, RTH, hold), gimbal
// moves, and continuous velocity from the keyboard and the gamepad.
//
// App calls this hook, not ControlPage, so manual control and a velocity in
// progress survive switching pages: ControlPage is mounted only while shown.
// The keyboard acts only while the Control page is shown (active). The
// gamepad is the pilot's safety control and acts on every page (the user's
// decision): Start (Hold) and Back always, and, while manual control is on,
// the sticks and every other button (takeoff, land, RTH, gimbal). What each
// key and button does is in controlKeys.js.
//
// Velocity is re-sent every 150 ms while a key or stick is held and ends with
// an explicit zero (see joystick.js), including when manual control is
// turned off, the window loses focus, or vehicles leave the squad. Leaving
// the Control page releases held keys, but not the sticks.
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useToast } from '../../shared/toast.jsx';
import { assignControlGroup, recallControlGroup } from '../../shared/vehicles/squadUtils.js';
import { sendCommand, sendGimbal, sendJoystick } from './api.js';
import { resultMessage } from './results.js';
import { keyActions, gamepadActions } from './controlKeys.js';
import { createJoystickSender, createSerialPoster, velocityFrom } from './joystick.js';

const ZERO_VELOCITY = { xvel: 0, yvel: 0, zvel: 0, angularvel: 0 };
const NO_SQUAD = {
    severity: 'warn',
    summary: 'No Vehicles in Squad',
    detail: 'Please select at least one vehicle to control.',
};
const COMMAND_LABELS = {
    takeoff: 'Takeoff',
    land: 'Land',
    rth: 'Return to home',
    hold: 'Hold',
    stop_mission: 'Stop mission',
};
// How long a command waits for a velocity request already in flight
const JOYSTICK_DRAIN_MS = 300;

const commandLabel = (command) => COMMAND_LABELS[Object.keys(command).find((k) => k in COMMAND_LABELS)] ?? 'Command';
const isEmpty = (squad) => squad == null || squad.length === 0;
const isZero = (v) => v.xvel === 0 && v.yvel === 0 && v.zvel === 0 && v.angularvel === 0;

// settings: { planar, angular, gimbal, deadzone, takeoff } (useControlSettings)
export function useManualControl({ squadList, setSquadList, controlGroups, setControlGroups, active, settings }) {
    const show = useToast();
    const [manualControl, setManualControl] = useState(false);
    const [gamepadAxis, setGamepadAxis] = useState({});
    const [gamepadButtons, setGamepadButton] = useState({});
    // Movement keys held down: a ref, as keyboard auto-repeat mustn't re-render
    const heldKeys = useRef(new Set());
    const joystickFailing = useRef(false);
    const noSquadWarned = useRef(false);
    const prevSquad = useRef(null);
    // Sends one velocity to the current squad; set below, read by the sender
    const sendVelocity = useRef(() => {});

    // Velocity requests, one in flight at a time (see createSerialPoster). A
    // failure streak, e.g. the 150 ms repeat against a down server, toasts
    // once and resets on success.
    const poster = useRef(null);
    if (poster.current === null) {
        poster.current = createSerialPoster(async ({ velocity, vehicles }) => {
            const { error } = await sendJoystick(velocity, vehicles);
            if (!error) {
                joystickFailing.current = false;
            } else if (!joystickFailing.current) {
                joystickFailing.current = true;
                show({ severity: 'error', summary: 'Joystick Error', detail: error });
            }
        });
    }
    const sender = useRef(null);
    if (sender.current === null) {
        sender.current = createJoystickSender({ send: (v) => sendVelocity.current(v) });
    }

    // Declared first: the effects below send through it.
    useEffect(() => {
        sendVelocity.current = (v) => {
            if (isEmpty(squadList)) {
                if (!isZero(v) && !noSquadWarned.current) {
                    noSquadWarned.current = true;
                    show(NO_SQUAD);
                }
                return;
            }
            noSquadWarned.current = false;
            poster.current.submit({ velocity: v, vehicles: squadList }, squadList.join(','));
        };
    }, [squadList, show]);

    // Vehicles that just left the squad would keep the last velocity until
    // their own 3 s self-hold, so send them one zero.
    useEffect(() => {
        const prev = prevSquad.current;
        prevSquad.current = squadList;
        if (!prev || prev.length === 0 || !sender.current.isMoving()) return;
        const now = new Set(squadList ?? []);
        const left = prev.filter((id) => !now.has(id));
        if (left.length > 0) poster.current.submit({ velocity: ZERO_VELOCITY, vehicles: left }, left.join(','));
    }, [squadList]);

    const onCommand = useCallback(
        async (command) => {
            if (isEmpty(squadList)) {
                show(NO_SQUAD);
                return;
            }
            if (!command.hold) {
                // The command takes over the vehicle: drop the velocity stream
                // without a trailing zero, which could pre-empt Land/RTH/Takeoff,
                // and briefly wait for a velocity request in flight, which could
                // land after the command and replace it.
                sender.current.cancel();
                poster.current.clear(squadList.join(','));
                setManualControl(false);
                let timer;
                await Promise.race([
                    poster.current.idle(),
                    new Promise((resolve) => {
                        timer = setTimeout(resolve, JOYSTICK_DRAIN_MS);
                    }),
                ]);
                clearTimeout(timer);
            }
            show({
                severity: 'info',
                summary: 'Command Sent',
                detail: JSON.stringify({ ...command, vehicles: squadList }),
            });
            const outcome = await sendCommand(command, squadList);
            show(resultMessage(commandLabel(command), outcome));
            if (command.hold && !outcome.error) setManualControl(true);
        },
        [squadList, show],
    );

    // Gimbal moves are frequent nudges: only a failure is shown.
    const onGimbal = useCallback(
        async (offsets) => {
            if (isEmpty(squadList)) {
                show(NO_SQUAD);
                return;
            }
            const message = resultMessage('Gimbal', await sendGimbal(offsets, squadList));
            if (message.severity !== 'success') show(message);
        },
        [squadList, show],
    );

    // Recomputes the velocity from the held keys and the gamepad's sticks.
    const applyVelocity = useEffectEvent(() => {
        sender.current.update(
            manualControl
                ? velocityFrom({
                      keys: heldKeys.current,
                      axes: gamepadAxis,
                      planar: settings.planar,
                      angular: settings.angular,
                  })
                : ZERO_VELOCITY,
        );
    });

    const run = useEffectEvent((actions) => {
        for (const a of actions) {
            switch (a.type) {
                case 'command':
                    onCommand(a.body);
                    break;
                case 'gimbal':
                    onGimbal(a.body);
                    break;
                case 'manual':
                    setManualControl(a.on);
                    break;
                case 'move':
                    heldKeys.current.add(a.code);
                    applyVelocity();
                    break;
                case 'stop':
                    // Always a zero, even if we think the vehicles are still:
                    // the last zero may have been lost
                    heldKeys.current.clear();
                    sender.current.forceStop();
                    break;
                case 'assignGroup':
                    setControlGroups((prev) => assignControlGroup(prev, a.digit, squadList));
                    break;
                case 'recallGroup':
                    setSquadList(recallControlGroup(controlGroups, a.digit));
                    break;
            }
        }
    });

    const onKeyDown = useEffectEvent((e) =>
        run(
            keyActions(e, {
                manualControl,
                takeOffAltitude: settings.takeoff,
                gimbalVelocity: settings.gimbal,
            }),
        ),
    );
    const onKeyUp = useEffectEvent((e) => {
        if (heldKeys.current.delete(e.code)) applyVelocity();
    });

    useEffect(() => {
        if (!active) return undefined;
        const down = (e) => onKeyDown(e);
        const up = (e) => onKeyUp(e);
        document.addEventListener('keydown', down);
        document.addEventListener('keyup', up);
        return () => {
            document.removeEventListener('keydown', down);
            document.removeEventListener('keyup', up);
        };
    }, [active]);

    // The gamepad acts on every page, all its buttons while manual control is
    // on (see the top of this file).
    useEffect(() => {
        run(
            gamepadActions(gamepadButtons, {
                manualControl,
                takeOffAltitude: settings.takeoff,
                gimbalVelocity: settings.gimbal,
            }),
        );
        // Only a change of buttons fires them, not a change of settings
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [gamepadButtons]);

    useEffect(() => {
        if (!manualControl) {
            // Manual control off: forget held keys and stop with an explicit
            // zero.
            heldKeys.current.clear();
            sender.current.stop();
            return;
        }
        // The keyboard is the Control page's: leaving it releases held keys
        // (their keyup won't arrive), while the sticks keep flying.
        if (!active) heldKeys.current.clear();
        applyVelocity();
    }, [gamepadAxis, manualControl, active, settings.planar, settings.angular]);

    // A key released while the window is unfocused never reaches keyup.
    useEffect(() => {
        const onBlur = () => {
            heldKeys.current.clear();
            sender.current.stop();
        };
        window.addEventListener('blur', onBlur);
        return () => window.removeEventListener('blur', onBlur);
    }, []);

    // Unmount: stop repeating and send the final zero.
    useEffect(() => () => sender.current.stop(), []);

    return { manualControl, setManualControl, onCommand, onGimbal, setGamepadAxis, setGamepadButton };
}

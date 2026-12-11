// Reads the gamepad and hands its sticks and buttons to useManualControl
// (setAxis, setButton). Rendered in the menu bar, so it works on every page;
// it says, bottom right, when a gamepad connects or disconnects.
import React, { useEffect, useRef } from 'react';
import { useGamepad } from 'react-gamepad-tl';
import { Toast } from 'primereact/toast';

function GameControls({ setAxis, setButton, deadzone }) {
    const gamePadToast = useRef(null);
    const { isGamepadConnected, gamepads, buttonStates, axisStates } = useGamepad({
        deadzone: deadzone / 100,
        pollInterval: 100,
    });

    useEffect(() => {
        if (!isGamepadConnected) return;
        Object.values(buttonStates).forEach((buttons) => setButton(buttons));
        Object.values(axisStates).forEach((axes) => setAxis(axes));
    }, [buttonStates, axisStates, isGamepadConnected, setAxis, setButton]);

    useEffect(() => {
        if (Object.keys(gamepads).length === 0) {
            // The hook drops a disconnected pad's axisStates without reporting
            // them, so a deflected stick would stay latched. Reset to neutral so
            // the sender releases with a zero.
            setAxis({});
            setButton({});
        }
        if (Object.keys(gamepads).length > 0) {
            gamePadToast.current.replace({
                severity: 'success',
                summary: 'Gamepad',
                detail: `Gamepad connected.`,
                sticky: false,
            });
        } else {
            gamePadToast.current.replace({
                severity: 'warn',
                summary: 'Gamepad',
                detail: 'No gamepad detected. Please connect a controller.',
                sticky: false,
            });
        }
    }, [gamepads, setAxis, setButton]);

    return (
        <>
            <Toast ref={gamePadToast} position="bottom-right" />
        </>
    );
}

export default GameControls;

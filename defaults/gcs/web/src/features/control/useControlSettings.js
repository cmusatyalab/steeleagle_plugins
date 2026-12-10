// The operator's manual control settings, set in the cog pop-up
// (ControlSettings): velocities, gamepad deadzone and takeoff altitude.
// They last until the page is reloaded.
import { useState } from 'react';

export function useControlSettings() {
    const [planar, setPlanar] = useState(3); // m/s
    const [angular, setAngular] = useState(120); // degrees/s
    const [gimbal, setGimbal] = useState(15); // degrees/s
    const [deadzone, setDeadzone] = useState(10); // percent
    const [takeoff, setTakeoff] = useState(3); // m
    return { planar, angular, gimbal, deadzone, takeoff, setPlanar, setAngular, setGimbal, setDeadzone, setTakeoff };
}

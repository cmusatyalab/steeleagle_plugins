// The Control page's cog button and its pop-up: the manual control settings
// (see useControlSettings), the key and button mappings, and the detection
// pins' settings.
import React, { useRef } from 'react';
import { Button } from 'primereact/button';
import { OverlayPanel } from 'primereact/overlaypanel';
import { TabView, TabPanel } from 'primereact/tabview';
import { Knob } from 'primereact/knob';
import { Chip } from 'primereact/chip';
import { Divider } from 'primereact/divider';
import ControlMappingsTable from './ControlMappingsTable.jsx';
import DetectionSettings from '../pins/DetectionSettings.jsx';

function Setting({ label, icon, value, onChange, min, max, step = 1, unit }) {
    return (
        <div className="flex flex-column flex-wrap align-content-center m-2">
            <Knob
                className="flex align-items-center justify-content-center"
                value={value}
                onChange={(e) => onChange(e.value)}
                min={min}
                max={max}
                step={step}
                valueTemplate={`{value}${unit}`}
            />
            <Chip className="flex align-items-center justify-content-center" label={label} icon={icon} />
        </div>
    );
}

function ControlSettings({ settings: s }) {
    const panel = useRef(null);
    return (
        <>
            <Button size="small" rounded text label="" icon="pi pi-cog" onClick={(e) => panel.current.toggle(e)} />
            <OverlayPanel ref={panel}>
                <TabView>
                    <TabPanel header="Controls">
                        <div className="flex flex-row gap-2">
                            <Setting
                                label="Base Planar Velocity"
                                icon="pi pi-sliders-v"
                                value={s.planar}
                                onChange={s.setPlanar}
                                min={1}
                                max={10}
                                unit="m/s"
                            />
                            <Setting
                                label="Base Angular Velocity"
                                icon="pi pi-chart-pie"
                                value={s.angular}
                                onChange={s.setAngular}
                                min={15}
                                max={180}
                                step={15}
                                unit="°/s"
                            />
                            <Setting
                                label="Gimbal Velocity"
                                icon="pi pi-expand"
                                value={s.gimbal}
                                onChange={s.setGimbal}
                                min={5}
                                max={45}
                                step={5}
                                unit="°/s"
                            />
                        </div>
                        <div className="flex flex-row gap-2">
                            <Setting
                                label="Gamepad Deadzone"
                                icon="pi pi-bullseye"
                                value={s.deadzone}
                                onChange={s.setDeadzone}
                                min={5}
                                max={50}
                                step={5}
                                unit="%"
                            />
                            <Setting
                                label="Takeoff Altitude"
                                icon="pi pi-sort-numeric-up-alt"
                                value={s.takeoff}
                                onChange={s.setTakeoff}
                                min={1}
                                max={10}
                                unit="m"
                            />
                        </div>
                        <Divider />
                        <div className="flex flex-column m-2">
                            <span className="font-bold mb-2">Control Mappings</span>
                            <ControlMappingsTable />
                        </div>
                    </TabPanel>
                    <TabPanel header="Detections">
                        <DetectionSettings />
                    </TabPanel>
                </TabView>
            </OverlayPanel>
        </>
    );
}

export default ControlSettings;

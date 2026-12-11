// Asks for the mission's name and the vehicles to deploy it to. visible and
// onHide are the dialog's; targets/setTargets and name/setName its fields
// (the Mission Builder sets the targets to the squad when it opens it);
// vehicles are the running vehicles; flow is the Flow Builder's, named in
// the dialog; onDeploy starts the deploy.
import React from 'react';
import { Button } from 'primereact/button';
import { Dialog } from 'primereact/dialog';
import { InputText } from 'primereact/inputtext';
import { MultiSelect } from 'primereact/multiselect';
import { validMissionName } from '../../../shared/missionUpload/missionUpload.js';

function DeployDialog({ visible, onHide, targets, setTargets, name, setName, vehicles, flow, onDeploy }) {
    const nameError = validMissionName(name);
    return (
        <Dialog
            header="Deploy mission"
            visible={visible}
            style={{ width: '28rem' }}
            onHide={onHide}
            footer={
                <Button
                    label="Deploy"
                    icon="pi pi-send"
                    disabled={targets.length === 0 || nameError !== null}
                    onClick={onDeploy}
                />
            }
        >
            <label htmlFor="deploy-name" className="block mb-2">
                Mission name
            </label>
            <InputText
                id="deploy-name"
                className="w-full"
                value={name}
                onChange={(e) => setName(e.target.value)}
                invalid={name !== '' && nameError !== null}
                placeholder="e.g. survey_north"
            />
            {name !== '' && nameError && <small className="block mt-1 p-error">{nameError}</small>}
            <label htmlFor="deploy-targets" className="block mt-3 mb-2">
                Target vehicles
            </label>
            <MultiSelect
                id="deploy-targets"
                className="w-full"
                display="chip"
                value={targets}
                options={vehicles.map((v) => v.name)}
                onChange={(e) => setTargets(e.value)}
                placeholder="Select vehicles"
            />
            <p id="deploy-flow" className="mt-3 mb-0">
                {flow.nodes.length > 0
                    ? `Flow: ${flow.name} (${flow.nodes.filter((n) => n.kind === 'engine').length} engines)`
                    : 'No flow'}
            </p>
        </Dialog>
    );
}

export default DeployDialog;

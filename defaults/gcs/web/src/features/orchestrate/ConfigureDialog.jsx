// Edits a daemon's whole config and applies it with Configure, which
// replaces the config and restarts the daemon and every service it runs.
// The form's plugin args come from the daemon's installed packages. Apply
// checks the config first (validation, packages the daemon lacks), then asks
// for confirmation with the restart warning (ConfirmStep). `focus`, a
// service's name, opens on that service's card.
//
// The state and steps are useConfigEditor's; this file is the frame, the
// Daemon and Services tabs, and the footer's buttons. The Simulator tab is
// SimulatorTab.jsx.
import React from 'react';
import { Dialog } from 'primereact/dialog';
import { Button } from 'primereact/button';
import { InputNumber } from 'primereact/inputnumber';
import { InputText } from 'primereact/inputtext';
import { InputTextarea } from 'primereact/inputtextarea';
import { Message } from 'primereact/message';
import { SelectButton } from 'primereact/selectbutton';
import { TabPanel, TabView } from 'primereact/tabview';
import ServiceEditor from './ServiceEditor.jsx';
import SimulatorTab from './SimulatorTab.jsx';
import ConfirmStep from './ConfirmStep.jsx';
import { duplicateService, newService } from './configForm.js';
import { useConfigEditor } from './useConfigEditor.js';

const MODES = [
    { label: 'Form', value: 'form' },
    { label: 'Raw TOML', value: 'raw' },
];
const DAEMON_FIELDS = [
    { key: 'hostname', label: 'Hostname', type: 'text' },
    { key: 'port', label: 'Port', type: 'port' },
    { key: 'lcs', label: 'LCS port', type: 'port' },
    { key: 'orchestrator', label: 'Orchestrator', type: 'text', placeholder: 'host:port; empty for none' },
    { key: 'cert', label: 'Cert', type: 'text' },
];

function ConfigureDialog({ daemon, focus, onHide, onApplied }) {
    const editor = useConfigEditor(daemon, focus, onApplied);
    const {
        name,
        loading,
        loadError,
        notice,
        loaded,
        packages,
        mode,
        state,
        setState,
        raw,
        setRaw,
        expanded,
        tab,
        setTab,
        busy,
        error,
        errorList,
        conflict,
        confirm,
        setConfirm,
        ticked,
        shown,
        guard,
        load,
        switchMode,
        review,
        apply,
        updateService,
        removeService,
        toggle,
        addService,
        serviceErrors,
    } = editor;

    const daemonField = ({ key, label, type, placeholder }) => {
        const err = shown[`daemon.${key}`];
        const warn = guard.fieldWarnings[`daemon.${key}`];
        const value = state.daemon[key];
        const set = (v) => setState((s) => ({ ...s, daemon: { ...s.daemon, [key]: v } }));
        return (
            <div key={key} className="flex flex-column gap-1" style={{ minWidth: '14rem' }}>
                <label className="text-sm">{label}</label>
                {type === 'port' ? (
                    <InputNumber
                        value={value}
                        onValueChange={(e) => set(e.value ?? null)}
                        useGrouping={false}
                        disabled={busy}
                        invalid={!!err}
                    />
                ) : (
                    <InputText
                        value={value ?? ''}
                        placeholder={placeholder}
                        onChange={(e) => set(e.target.value === '' ? null : e.target.value)}
                        disabled={busy}
                        invalid={!!err}
                    />
                )}
                {err && <small className="p-error">{err}</small>}
                {warn && <small style={{ color: 'var(--orange-500)' }}>{warn}</small>}
            </div>
        );
    };

    const footer = confirm ? (
        <div className="flex justify-content-end gap-2">
            <Button label="Back" text onClick={() => setConfirm(null)} disabled={busy} />
            <Button
                label={busy ? 'Applying...' : 'Apply and restart'}
                severity="danger"
                icon="pi pi-refresh"
                onClick={apply}
                disabled={busy || confirm.blocking || confirm.confirmations.some((_, i) => !ticked.has(i))}
            />
        </div>
    ) : (
        <div className="flex justify-content-end gap-2">
            <Button label="Cancel" text onClick={onHide} disabled={busy} />
            <Button
                label="Apply..."
                icon="pi pi-check"
                onClick={review}
                disabled={busy || loading || !!loadError || conflict}
            />
        </div>
    );

    return (
        <Dialog
            header={`Configure ${name}`}
            visible
            onHide={onHide}
            footer={footer}
            style={{ width: 'min(60rem, 95vw)' }}
            maximizable
            modal
        >
            {loading && <div className="text-color-secondary">Loading the config...</div>}
            {loadError && <Message severity="error" text={loadError} className="w-full" />}
            {!loading && !loadError && confirm && <ConfirmStep editor={editor} />}
            {!loading && !loadError && !confirm && (
                <div className="flex flex-column gap-3">
                    {notice && <Message severity="warn" text={notice} className="w-full" />}
                    {conflict && (
                        <div className="flex align-items-center gap-2">
                            <Message
                                severity="error"
                                text="The config changed on the daemon since it was loaded."
                                className="flex-1"
                            />
                            <Button label="Reload" icon="pi pi-refresh" size="small" onClick={load} />
                        </div>
                    )}
                    {error && <Message severity="error" text={error} className="w-full" />}
                    {errorList &&
                        errorList.map((e) => <Message key={e} severity="error" text={e} className="w-full" />)}
                    <SelectButton value={mode} options={MODES} onChange={(e) => switchMode(e.value)} disabled={busy} />
                    {mode === 'raw' && (
                        <InputTextarea
                            value={raw}
                            onChange={(e) => setRaw(e.target.value)}
                            rows={24}
                            disabled={busy}
                            style={{ fontFamily: 'monospace', width: '100%' }}
                        />
                    )}
                    {mode === 'form' && state && (
                        <TabView activeIndex={tab} onTabChange={(e) => setTab(e.index)}>
                            <TabPanel header="Daemon">
                                <div className="flex flex-wrap gap-3">{DAEMON_FIELDS.map(daemonField)}</div>
                            </TabPanel>
                            <TabPanel
                                header={`Simulator${Object.keys(shown).some((k) => k.startsWith('simulator.')) ? ' ⚠' : ''}`}
                            >
                                <SimulatorTab editor={editor} />
                            </TabPanel>
                            <TabPanel
                                header={`Services (${state.services.length})${Object.keys(shown).some((k) => k.startsWith('services.')) ? ' ⚠' : ''}`}
                            >
                                <div className="flex flex-column gap-2">
                                    {state.services.map((svc) => (
                                        <ServiceEditor
                                            key={svc.key}
                                            svc={svc}
                                            packages={packages}
                                            currentGCS={loaded?.own && svc.origName === loaded.selfService}
                                            hasSimulator={state.simulator.present}
                                            simPackage={state.simulator.package}
                                            errors={serviceErrors(svc.key)}
                                            expanded={expanded.has(svc.key)}
                                            onToggle={() => toggle(svc.key)}
                                            onChange={(next) => updateService(svc.key, next)}
                                            onRemove={() => removeService(svc.key)}
                                            onDuplicate={() => addService(duplicateService(svc))}
                                            disabled={busy}
                                        />
                                    ))}
                                    <div>
                                        <Button
                                            label="Add service"
                                            icon="pi pi-plus"
                                            text
                                            size="small"
                                            onClick={() => addService(newService())}
                                            disabled={busy}
                                        />
                                    </div>
                                </div>
                            </TabPanel>
                        </TabView>
                    )}
                </div>
            )}
        </Dialog>
    );
}

export default ConfigureDialog;

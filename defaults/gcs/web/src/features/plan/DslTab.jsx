// The DSL tab: the mission as DSL text, editable. An edit is applied to the
// canvas with Apply, or dropped with Discard.
//
// dsl is useDslPreview's; hasNodes enables Export; onExport saves the DSL,
// onApply(text) loads edited text into the Mission Builder, and applying
// says it is being applied.
import React from 'react';
import { Button } from 'primereact/button';
import { InputTextarea } from 'primereact/inputtextarea';

function DslTab({ dsl, hasNodes, onExport, onApply, applying }) {
    return (
        <div className="flex flex-column" style={{ height: 'calc(100vh - 180px)' }}>
            <div
                className="flex gap-2 align-items-center p-2"
                style={{ borderBottom: '1px solid #2a3a4a', flexShrink: 0 }}
            >
                <Button
                    label="Export DSL"
                    icon="pi pi-file-export"
                    size="small"
                    outlined
                    disabled={!hasNodes}
                    onClick={onExport}
                />
                {dsl.dslEdited && (
                    <>
                        <Button
                            label="Apply"
                            icon="pi pi-check"
                            size="small"
                            severity="success"
                            loading={applying}
                            onClick={() => onApply(dsl.dslText)}
                        />
                        <Button
                            label="Discard"
                            icon="pi pi-times"
                            size="small"
                            outlined
                            disabled={applying}
                            onClick={dsl.discard}
                        />
                        <span className="text-sm" style={{ color: '#e8c87a' }}>
                            ⚠ unapplied edits — canvas changes won't appear here until Apply/Discard
                        </span>
                    </>
                )}
            </div>
            <InputTextarea
                style={{ flex: 1, width: '100%', fontFamily: 'monospace', fontSize: 12, resize: 'none' }}
                value={dsl.displayDsl}
                onChange={(e) => dsl.edit(e.target.value)}
            />
        </div>
    );
}

export default DslTab;

// The Configure dialog's last step, before Apply and restart: the restart
// warning, the check's warnings (or why it can't be applied to the GCS's own
// daemon), the fields whose change may lose the daemon, and the boxes the
// operator must tick (configForm.js's guards). editor is useConfigEditor's.
import React from 'react';
import { Checkbox } from 'primereact/checkbox';
import { Message } from 'primereact/message';
import { restartWarning } from './restart.js';

function ConfirmStep({ editor }) {
    const { confirm, loaded, guard, ticked, setTicked } = editor;
    return (
        <div className="flex flex-column gap-3">
            <Message severity="warn" text={restartWarning({ own: loaded.own })} className="w-full" />
            {confirm.blocking && (
                <Message
                    severity="error"
                    className="w-full"
                    text={`This can't be applied to the GCS's own daemon: it would take the GCS down with it. ${confirm.warnings.join('; ')}`}
                />
            )}
            {!confirm.blocking &&
                confirm.warnings.map((w) => <Message key={w} severity="warn" text={w} className="w-full" />)}
            {Object.values(guard.fieldWarnings)
                .filter((w, i, a) => a.indexOf(w) === i)
                .map((w) => (
                    <Message key={w} severity="warn" text={w} className="w-full" />
                ))}
            {confirm.confirmations.map((c, i) => (
                <div key={c} className="flex align-items-center gap-2">
                    <Checkbox
                        inputId={`confirm-${i}`}
                        checked={ticked.has(i)}
                        onChange={(e) =>
                            setTicked((prev) => {
                                const next = new Set(prev);
                                if (e.checked) next.add(i);
                                else next.delete(i);
                                return next;
                            })
                        }
                    />
                    <label htmlFor={`confirm-${i}`} className="text-sm">
                        {c}
                    </label>
                </div>
            ))}
        </div>
    );
}

export default ConfirmStep;

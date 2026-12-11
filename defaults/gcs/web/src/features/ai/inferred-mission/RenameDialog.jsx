// The dialog that renames a run. value is the name being typed, or null
// when the dialog is closed.
import { Button } from 'primereact/button';
import { Dialog } from 'primereact/dialog';
import { InputText } from 'primereact/inputtext';

const MAX_NAME = 120;

export default function RenameDialog({ value, busy, error, onChange, onClose, onSave }) {
    const length = [...(value ?? '').trim()].length;
    const valid = length > 0 && length <= MAX_NAME;
    return (
        <Dialog
            header="Rename analysis run"
            visible={value !== null}
            modal
            closable={!busy}
            closeOnEscape={!busy}
            onHide={() => {
                if (!busy) onClose();
            }}
        >
            <form
                className="im-actions im-rename"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (!busy && valid) onSave(value.trim());
                }}
            >
                <label>
                    Display name{' '}
                    <InputText
                        autoFocus
                        value={value ?? ''}
                        required
                        disabled={busy}
                        aria-invalid={length > MAX_NAME}
                        onChange={(event) => onChange(event.target.value)}
                    />
                </label>
                <Button type="submit" label="Save" size="small" disabled={busy || !valid} />
                {length > MAX_NAME && <small role="alert">Use at most {MAX_NAME} characters.</small>}
                {error && <small role="alert">{error}</small>}
            </form>
        </Dialog>
    );
}

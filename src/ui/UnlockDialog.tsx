import { useState } from 'react';
import { unlock } from '../state.ts';
import { Dialog } from './controls.tsx';

export function UnlockDialog({ onClose, onUnlocked }: { onClose: () => void; onUnlocked?: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title="Show private models" onClose={onClose}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          try {
            await unlock(password);
            onClose();
            onUnlocked?.();
          } catch (problem) {
            setError((problem as Error).message);
            setBusy(false);
          }
        }}
      >
        <div className="field">
          <label htmlFor="private-password">Private password</label>
          <input
            id="private-password"
            type="password"
            autoComplete="off"
            data-first
            value={password}
            aria-invalid={error !== ''}
            onChange={(event) => {
              setPassword(event.target.value);
              setError('');
            }}
          />
          {error ? <small className="error" role="alert">{error}</small> : <small>They lock again after an hour without use.</small>}
        </div>
        <div className="dialog-actions">
          <button type="submit" className="button main" disabled={busy || !password}>
            Show private models
          </button>
        </div>
      </form>
    </Dialog>
  );
}

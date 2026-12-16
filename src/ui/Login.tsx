import { useState } from 'react';
import { login } from '../state.ts';
import { Credit } from './Credit.tsx';

export function Login() {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <main className="login">
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          try {
            await login(password);
          } catch (problem) {
            setError((problem as Error).message);
            setBusy(false);
          }
        }}
      >
        <h1>Meshelf</h1>
        <input type="text" name="username" autoComplete="username" value="Meshelf" readOnly hidden />
        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            aria-invalid={error !== ''}
            onChange={(event) => {
              setPassword(event.target.value);
              setError('');
            }}
          />
          {error && <small className="error" role="alert">{error}</small>}
        </div>
        <button type="submit" className="button main" disabled={busy || !password}>
          Open my models
        </button>
      </form>
      <Credit />
    </main>
  );
}

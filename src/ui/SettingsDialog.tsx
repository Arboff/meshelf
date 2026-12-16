import { Download, LogOut } from 'lucide-react';
import { useState } from 'react';
import { changeSettings, complain, logout, useApp } from '../state.ts';
import { getTheme, setTheme, type Theme } from '../theme.ts';
import { Dialog, Segments } from './controls.tsx';
import { Credit } from './Credit.tsx';

const CURRENCIES = ['€', '$', '£', 'лв', 'ден', 'дин', 'zł', 'Kč', 'kr', 'CHF', '₺', '₴', '¥', '₹'];

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const settings = useApp((s) => s.settings);
  const session = useApp((s) => s.session)!;
  const count = useApp((s) => s.models?.length ?? 0);
  const [theme, changeTheme] = useState<Theme>(getTheme);
  return (
    <Dialog title="Settings" onClose={onClose}>
      <div className="field">
        <span>Show sizes in</span>
        <Segments
          label="Show sizes in"
          value={settings.displayUnit}
          options={[{ id: 'mm', label: 'Millimetres' }, { id: 'in', label: 'Inches' }]}
          onChange={(displayUnit) => changeSettings((s) => ({ ...s, displayUnit }))}
        />
      </div>
      <div className="field">
        <span>Appearance on this device</span>
        <Segments
          label="Appearance"
          value={theme}
          options={[{ id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }, { id: 'auto', label: 'Match device' }]}
          onChange={(next) => {
            changeTheme(next);
            setTheme(next);
          }}
        />
      </div>
      <div className="field">
        <label htmlFor="currency">Currency for material cost</label>
        <select id="currency" value={settings.currency} onChange={(event) => changeSettings((s) => ({ ...s, currency: event.target.value }))}>
          {CURRENCIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <span>Backup</span>
        <a className={count ? 'button' : 'button off'} href={count ? '/api/backup' : undefined} download>
          <Download /> Download everything as a ZIP
        </a>
        <small>
          Includes the STL files, attached AutoCAD files and the trash.
          {session.privateEnabled && !session.privateUnlocked && ' Private models are only included while they are unlocked.'}
        </small>
      </div>
      <div className="dialog-actions spread">
        <Credit />
        <button type="button" className="button" onClick={() => logout().catch(complain)}>
          <LogOut /> Sign out
        </button>
      </div>
    </Dialog>
  );
}

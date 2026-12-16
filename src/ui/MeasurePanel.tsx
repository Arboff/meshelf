import { Trash2 } from 'lucide-react';
import { Quaternion } from 'three';
import { MM_PER, type Model } from '../../shared/types.ts';
import { changeSettings, useApp } from '../state.ts';
import type { DisplayUnit } from '../viewer/format.ts';
import { detailsOf, labelOf, valueOf } from '../viewer/measure.ts';
import { Switch } from './controls.tsx';
import { TOOL_ICONS } from './ModelPage.tsx';

export function MeasurePanel({ model, unit, selected, onSelect, onRemove, onClear }: {
  model: Model;
  unit: DisplayUnit;
  selected: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}) {
  const dims = useApp((s) => s.settings.look.dims);
  const mm = MM_PER[model.units];
  const turn = new Quaternion().fromArray(model.orientation);
  return (
    <>
      <Switch
        label="Overall size"
        hint="Width, depth and height around the model."
        value={dims}
        onChange={(value) => changeSettings((s) => ({ ...s, look: { ...s.look, dims: value } }))}
      />
      {model.measurements.length === 0 ? (
        <div className="panel-empty">
          <p>Choose a tool, then pick points on the model. Points snap to corners, midpoints and edges.</p>
          <p>Measurements are saved with the model.</p>
        </div>
      ) : (
        <>
          <ul className="measures">
            {model.measurements.map((m) => {
              const Icon = TOOL_ICONS[m.kind];
              const on = m.id === selected;
              const details = detailsOf(m, mm, unit, turn);
              return (
                <li key={m.id} className={on ? 'on' : ''}>
                  <button type="button" className="measure" aria-expanded={on} onClick={() => onSelect(m.id)}>
                    <Icon aria-hidden />
                    <span>{labelOf(m)}</span>
                    <strong>{valueOf(m, mm, unit)}</strong>
                  </button>
                  <button type="button" className="icon-button" aria-label="Remove this measurement" onClick={() => onRemove(m.id)}>
                    <Trash2 />
                  </button>
                  {on && details.length > 0 && (
                    <dl>
                      {details.map(([label, value]) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </li>
              );
            })}
          </ul>
          {model.measurements.length > 1 && (
            <div className="row-actions">
              <button type="button" className="button small" onClick={onClear}>
                Remove all
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

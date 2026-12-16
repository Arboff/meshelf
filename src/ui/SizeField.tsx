import { Lock, LockOpen } from 'lucide-react';
import { useState } from 'react';
import { Quaternion, Vector3 } from 'three';
import { isEven, isOriginal, MAX_SCALE, MIN_SCALE, ORIGINAL } from '../../shared/scale.ts';
import { MM_PER, type Model, type Vec3 } from '../../shared/types.ts';
import { resizeModel } from '../state.ts';
import { size, type DisplayUnit } from '../viewer/format.ts';
import { NumberField } from './controls.tsx';

/** Which side of the drawing is the width, depth and height of the part as it stands; null when it stands at an angle. */
function sidesOf(orientation: Model['orientation']): [number, number, number] | null {
  const turn = new Quaternion(...orientation);
  const sides = [-1, -1, -1];
  for (let k = 0; k < 3; k++) {
    const to = new Vector3().setComponent(k, 1).applyQuaternion(turn);
    const shown = [0, 1, 2].find((d) => Math.abs(to.getComponent(d)) > 0.9999);
    if (shown === undefined) return null;
    sides[shown] = k;
  }
  return sides as [number, number, number];
}

const round = (value: number, digits: number) => +value.toFixed(digits);

/** Resizes a model by millimetres or percent. `trying` is a size that is shown but not saved yet. */
export function SizeField({ model, unit, trying, ready, onTry }: {
  model: Model;
  unit: DisplayUnit;
  trying: Vec3 | null;
  ready: boolean;
  onTry: (scale: Vec3 | null) => void;
}) {
  const [locked, setLocked] = useState(() => isEven(model.scale));
  const [saving, setSaving] = useState(false);
  const scale = trying ?? model.scale;
  const per = unit === 'in' ? 25.4 : 1;
  /** Length of each side as drawn, in the unit on screen. */
  const drawn = model.stats.max.map((hi, k) => ((hi - model.stats.min[k]) / model.scale[k]) * (MM_PER[model.units] / per));
  const sides = sidesOf(model.orientation);
  const changed = trying !== null && trying.some((s, k) => Math.abs(s - model.scale[k]) > 1e-9 * s);

  const set = (side: number, value: number) => {
    const by = value / scale[side];
    const next = (locked ? (isEven(scale) ? [value, value, value] : scale.map((s) => s * by)) : scale.map((s, k) => (k === side ? value : s))) as Vec3;
    if (next.every((s) => s >= MIN_SCALE && s <= MAX_SCALE)) onTry(next);
  };
  const save = async (next: Vec3) => {
    setSaving(true);
    onTry(next);
    await resizeModel(model, next);
    setSaving(false);
    onTry(null);
  };

  return (
    <div className="field sizes">
      <span>Size</span>
      <button type="button" className="quiet-button" aria-pressed={locked} onClick={() => setLocked(!locked)}>
        {locked ? <Lock /> : <LockOpen />}
        {locked ? 'Proportions locked' : 'Proportions free'}
      </button>
      <fieldset
        disabled={!ready || saving}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && changed) void save(trying);
        }}
      >
        {(sides ?? [0, 1, 2]).map((side, shown) => {
          const name = sides ? ['Width', 'Depth', 'Height'][shown] : `Along ${'XYZ'[side]}`;
          // A flat part has no thickness to change.
          if (!(drawn[side] > 0)) return null;
          return (
            <div key={side} className="size-row">
              <span aria-hidden>{name}</span>
              <NumberField
                label={`${name} in ${unit}`}
                unit={unit}
                value={round(drawn[side] * scale[side], unit === 'in' ? 3 : 2)}
                min={round(Math.max(drawn[side] * MIN_SCALE, 0.001), 3)}
                max={round(drawn[side] * MAX_SCALE, 0)}
                step={unit === 'in' ? 0.05 : 1}
                onChange={(value) => set(side, value / drawn[side])}
              />
              <NumberField
                label={`${name} in percent`}
                unit="%"
                value={round(scale[side] * 100, 2)}
                min={MIN_SCALE * 100}
                max={MAX_SCALE * 100}
                step={5}
                onChange={(value) => set(side, value / 100)}
              />
            </div>
          );
        })}
      </fieldset>
      {changed ? (
        <div className="row-actions">
          <button type="button" className="button main" disabled={saving} onClick={() => void save(trying)}>
            {saving ? 'Saving' : 'Save this size'}
          </button>
          <button type="button" className="button" disabled={saving} onClick={() => onTry(null)}>
            Cancel
          </button>
        </div>
      ) : (
        !isOriginal(model.scale) && (
          <div className="row-actions">
            <button type="button" className="button small" disabled={saving || !ready} onClick={() => void save(ORIGINAL)}>
              Back to the original size
            </button>
          </div>
        )
      )}
      <small>
        {changed || isOriginal(model.scale)
          ? 'The size is saved in Meshelf. Your uploaded file is never changed.'
          : `Drawn at ${size({ units: model.units, stats: { min: [0, 0, 0], max: model.stats.max.map((hi, k) => (hi - model.stats.min[k]) / model.scale[k]) } }, unit)}. Downloads have the new size.`}
      </small>
    </div>
  );
}

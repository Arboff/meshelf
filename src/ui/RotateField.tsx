import { RotateCcw, RotateCw, Rotate3d } from 'lucide-react';
import { useState } from 'react';
import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { isUnturned } from '../../shared/scale.ts';
import type { Model, Vec3 } from '../../shared/types.ts';
import { rotateModel } from '../state.ts';
import { RING_COLORS } from '../viewer/colors.ts';
import { NumberField } from './controls.tsx';

export type Turn = Model['orientation'];
const AXES = ['X', 'Y', 'Z'] as const;

// Turned around X first, then Y, then Z, always the ones drawn on the plate.
const turnOf = (angles: Vec3) => new Quaternion().setFromEuler(new Euler(...(angles.map(MathUtils.degToRad) as Vec3), 'ZYX'));
const anglesOf = (q: Quaternion): Vec3 => {
  const { x, y, z } = new Euler().setFromQuaternion(q, 'ZYX');
  return [x, y, z].map(MathUtils.radToDeg) as Vec3;
};
const same = (a: Quaternion, b: Quaternion) => Math.abs(a.dot(b)) > 1 - 1e-9;
/** No minus in front of zero, and no more digits than anyone can set. */
const shown = (angle: number) => Math.round(angle * 100) / 100 + 0;

/** Turns a model by degrees or by hand. `trying` is a rotation that is shown but not saved yet. */
export function RotateField({ model, trying, ready, rings, laying, onTry, onRings, onLay }: {
  model: Model;
  trying: Turn | null;
  ready: boolean;
  rings: boolean;
  laying: boolean;
  onTry: (turn: Turn | null) => void;
  onRings: (on: boolean) => void;
  onLay: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const saved = new Quaternion(...model.orientation), now = trying ? new Quaternion(...trying) : saved;
  // What was typed is kept as it is: other angles can stand for the same rotation.
  const [angles, setAngles] = useState(() => anglesOf(now));
  if (!same(turnOf(angles), now)) setAngles(anglesOf(now));
  const changed = !same(now, saved);

  const attempt = (q: Quaternion) => onTry(q.normalize().toArray() as Turn);
  const quarter = (axis: number, sign: number) =>
    attempt(new Quaternion().setFromAxisAngle(new Vector3().setComponent(axis, 1), (sign * Math.PI) / 2).multiply(now));
  const save = async (turn: Turn) => {
    setSaving(true);
    if (await rotateModel(model, turn)) onRings(false);
    setSaving(false);
    onTry(null);
  };

  return (
    <div className="field turns">
      <span>Rotation</span>
      <button type="button" className="quiet-button" aria-pressed={rings} disabled={!ready || saving} onClick={() => onRings(!rings)}>
        <Rotate3d /> Turn by hand
      </button>
      <fieldset
        disabled={!ready || saving}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && changed && (event.target as HTMLElement).tagName === 'INPUT') void save(now.toArray() as Turn);
        }}
      >
        {AXES.map((name, axis) => (
          <div key={name} className="turn-row">
            <span aria-hidden>
              <i style={{ background: RING_COLORS[axis] }} />
              {name}
            </span>
            <NumberField
              label={`Degrees around ${name}`}
              unit="°"
              value={shown(angles[axis])}
              min={-360}
              max={360}
              step={5}
              onChange={(value) => {
                const next = angles.map((a, k) => (k === axis ? value : a)) as Vec3;
                setAngles(next);
                attempt(turnOf(next));
              }}
            />
            <button type="button" className="button small" aria-label={`90 degrees back around ${name}`} title="90° back" onClick={() => quarter(axis, -1)}>
              <RotateCw />
            </button>
            <button type="button" className="button small" aria-label={`90 degrees around ${name}`} title="90°" onClick={() => quarter(axis, 1)}>
              <RotateCcw />
            </button>
          </div>
        ))}
      </fieldset>
      {changed && (
        <div className="row-actions">
          <button type="button" className="button main" disabled={saving} onClick={() => void save(now.toArray() as Turn)}>
            {saving ? 'Saving' : 'Save this rotation'}
          </button>
          <button type="button" className="button" disabled={saving} onClick={() => onTry(null)}>
            Cancel
          </button>
        </div>
      )}
      <div className="row-actions">
        <button type="button" className="button small" aria-pressed={laying} disabled={!ready || saving} onClick={onLay}>
          Lay on a face
        </button>
        {!changed && !isUnturned(model.orientation) && (
          <button type="button" className="button small" disabled={!ready || saving} onClick={() => void save([0, 0, 0, 1])}>
            Back to how it was drawn
          </button>
        )}
      </div>
      {rings && <small>Drag a ring on the model. It turns in steps of 5°, and you can type anything in between.</small>}
    </div>
  );
}

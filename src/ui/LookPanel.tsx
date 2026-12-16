import { ImageDown } from 'lucide-react';
import { useState } from 'react';
import type { LookSettings, Model } from '../../shared/types.ts';
import { changeSettings, patchModel, useApp } from '../state.ts';
import { BACKGROUNDS, COLORS, DISPLAYS, FINISHES, LIGHTS } from '../viewer/look.ts';
import type { Section } from '../viewer/Viewer.ts';
import { Choices, Switch } from './controls.tsx';

const AXES = [
  { id: 'none', label: 'No cut' },
  { id: 'x', label: 'Side' },
  { id: 'y', label: 'Front' },
  { id: 'z', label: 'Top' },
] as const;

export function LookPanel({ model, section, onSection, onSaveImage, ready }: {
  model: Model;
  section: Section | null;
  onSection: (section: Section | null) => void;
  onSaveImage: (transparent: boolean, overlay: boolean) => Promise<void>;
  ready: boolean;
}) {
  const look = useApp((s) => s.settings.look);
  const [transparent, setTransparent] = useState(false);
  const [overlay, setOverlay] = useState(true);
  const [busy, setBusy] = useState(false);
  const change = (patch: Partial<LookSettings>) => changeSettings((s) => ({ ...s, look: { ...s.look, ...patch } }));
  const custom = !COLORS.includes(model.color.toLowerCase());

  return (
    <>
      <Choices label="Show as" value={look.display} options={DISPLAYS} onChange={(display) => change({ display })} />

      <Choices
        label="Cut open from"
        value={section?.axis ?? 'none'}
        options={AXES}
        onChange={(axis) => onSection(axis === 'none' ? null : { axis, at: 0.5, flip: axis === 'y' })}
      />
      {section && (
        <div className="cut">
          <label className="slider">
            <span>
              Cut at <b>{Math.round(section.at * 100)}%</b>
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.005}
              value={section.at}
              style={{ '--at': `${section.at * 100}%` } as React.CSSProperties}
              onChange={(event) => onSection({ ...section, at: Number(event.target.value) })}
            />
          </label>
          <button type="button" className="button small" onClick={() => onSection({ ...section, flip: !section.flip })}>
            Other side
          </button>
        </div>
      )}

      <fieldset className="swatches">
        <legend>Model colour</legend>
        <div>
          {COLORS.map((color) => (
            <label key={color} style={{ background: color }}>
              <input
                type="radio"
                name="model-color"
                aria-label={color}
                checked={model.color.toLowerCase() === color}
                onChange={() => void patchModel(model.id, { color })}
              />
            </label>
          ))}
          <label className={custom ? 'custom on' : 'custom'} style={custom ? { background: model.color } : undefined} title="Pick any colour">
            <input type="color" aria-label="Any colour" value={model.color} onChange={(event) => void patchModel(model.id, { color: event.target.value })} />
          </label>
        </div>
      </fieldset>

      <Choices label="Surface" value={look.finish} options={FINISHES} onChange={(finish) => change({ finish })} />

      <fieldset className="swatches wide">
        <legend>Background</legend>
        <div>
          {BACKGROUNDS.map((b) => (
            <label key={b.id} title={b.label} style={{ background: `linear-gradient(${b.from}, ${b.to})` }}>
              <input type="radio" name="background" aria-label={b.label} checked={look.background === b.id} onChange={() => change({ background: b.id })} />
            </label>
          ))}
        </div>
      </fieldset>

      <Choices label="Light" value={look.light} options={LIGHTS} onChange={(light) => change({ light })} />

      <div className="switches">
        <Switch label="Smooth curves" value={look.smooth} onChange={(smooth) => change({ smooth })} />
        <Switch label="Ruler plate" value={look.plate} onChange={(plate) => change({ plate })} />
        <Switch label="Shadow" value={look.shadow} onChange={(shadow) => change({ shadow })} />
        <Switch label="Perspective" value={look.perspective} onChange={(perspective) => change({ perspective })} />
      </div>

      <div className="field">
        <span>Picture</span>
        <div className="switches">
          <Switch label="Transparent background" value={transparent} onChange={setTransparent} />
          <Switch label="Include sizes and measurements" value={overlay} onChange={setOverlay} />
        </div>
        <button
          type="button"
          className="button"
          disabled={!ready || busy}
          onClick={async () => {
            setBusy(true);
            await onSaveImage(transparent, overlay);
            setBusy(false);
          }}
        >
          <ImageDown /> Save picture
        </button>
      </div>
    </>
  );
}

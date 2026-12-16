import { Box, Play } from 'lucide-react';
import { useMemo } from 'react';
import type { FilamentSettings, Model, PrintSettings, ResinSettings } from '../../shared/types.ts';
import { changeSettings, patchModel, toast, useApp } from '../state.ts';
import { estimate, MATERIALS, solidVolume } from '../viewer/estimate.ts';
import { amount, duration } from '../viewer/format.ts';
import type { Samples } from '../viewer/mesh-core.ts';
import { NumberField, Segments, Switch } from './controls.tsx';
import type { Printing } from './PrintShow.tsx';

const CUSTOM = 'Other';

export function PrintPanel({ model, print, samples, openEdges, failed, ready, simulating, printing, onSimulate }: {
  model: Model;
  print: PrintSettings;
  samples: Samples | null;
  openEdges: number;
  failed: boolean;
  ready: boolean;
  simulating: boolean;
  /** What the simulation found out, as long as it belongs to these settings. */
  printing: Printing | null;
  onSimulate: (on: boolean) => void;
}) {
  const currency = useApp((s) => s.settings.currency);
  const result = useMemo(() => (samples ? estimate(model, samples, print) : null), [model.stats, model.units, samples, print]);
  const save = (next: PrintSettings) => void patchModel(model.id, { print: next });
  const filament = (change: Partial<FilamentSettings>) => save({ ...print, filament: { ...print.filament, ...change } });
  const resin = (change: Partial<ResinSettings>) => save({ ...print, resin: { ...print.resin, ...change } });
  const isResin = print.process === 'resin';
  const material = isResin ? print.resin.material : print.filament.material;
  const solid = solidVolume(model, samples ?? undefined);

  return (
    <>
      <Segments
        label="Printer type"
        value={print.process}
        options={[{ id: 'filament', label: 'Filament' }, { id: 'resin', label: 'Resin' }]}
        onChange={(process) => save({ ...print, process })}
      />

      <div className="result" aria-live="polite">
        {result ? (
          <>
            <p className="result-main">
              <strong>{isResin ? amount(result.volume) : amount(result.grams)}</strong>
              <span>{isResin ? 'ml' : 'g'}</span>
            </p>
            <dl>
              <div>
                <dt>{material === CUSTOM ? 'Material' : material}</dt>
                <dd>{isResin ? `${amount(result.grams)} g` : `${amount(result.metres)} m`}</dd>
              </div>
              <div>
                <dt>Cost</dt>
                <dd>
                  {result.cost.toFixed(2)} {currency}
                </dd>
              </div>
            </dl>
            <Split parts={result.parts} total={result.volume} unit={isResin ? 'ml' : 'cm³'} />
            {simulating && printing?.process === print.process && (
              <dl>
                <div>
                  <dt>Printing time</dt>
                  <dd>about {duration(printing.seconds)}</dd>
                </div>
                <div>
                  <dt>Layers</dt>
                  <dd>{printing.layers}</dd>
                </div>
              </dl>
            )}
            {simulating && printing?.process === 'filament' && printing.every > 1 && (
              <p className="hint">This is a long print, so the simulation draws {printing.every} layers as one.</p>
            )}
          </>
        ) : (
          <p className="result-wait">{failed ? 'No estimate, because the model could not be read.' : 'Working out the material'}</p>
        )}
      </div>

      <button type="button" className={simulating ? 'button' : 'button main'} disabled={!ready} onClick={() => onSimulate(!simulating)}>
        {simulating ? <Box /> : <Play />}
        {simulating ? 'Back to the model' : 'Simulate the print'}
      </button>

      {openEdges > 0 && (
        <p className="notice">
          This mesh has gaps ({openEdges} open {openEdges === 1 ? 'edge' : 'edges'}), so the estimate may be off. In AutoCAD, check that every
          part is a closed solid before exporting.
        </p>
      )}
      {samples && samples.unionRatio < 0.99 && (
        <p className="notice">
          Some solids overlap. The shared space is counted once here. Use UNION in AutoCAD before exporting to get one clean part.
        </p>
      )}

      {isResin ? (
        <>
          <MaterialPick
            list={MATERIALS.resin}
            value={print.resin.material}
            onChange={(name, density) => resin({ material: name, ...(density ? { density } : {}) })}
          />
          <div className="number-grid">
            <NumberField label="Price per litre" unit={currency} value={print.resin.pricePerL} min={0} max={10_000} step={1} onChange={(pricePerL) => resin({ pricePerL })} />
            <NumberField label="Density" unit="g/ml" value={print.resin.density} min={0.1} max={25} step={0.01} onChange={(density) => resin({ density })} />
            <NumberField label="Extra for supports" unit="%" value={print.resin.supportPct} min={0} max={200} step={1} onChange={(supportPct) => resin({ supportPct })} />
            {print.resin.hollow && (
              <NumberField label="Wall thickness" unit="mm" value={print.resin.wall} min={0.1} max={20} step={0.1} onChange={(wall) => resin({ wall })} />
            )}
            <NumberField label="Layer height" unit="mm" value={print.resin.layerHeight} min={0.005} max={1} step={0.01} onChange={(layerHeight) => resin({ layerHeight })} />
            <NumberField label="Light per layer" unit="s" value={print.resin.exposure} min={0.1} max={600} step={0.1} onChange={(exposure) => resin({ exposure })} />
            <NumberField label="First layers" value={print.resin.bottomLayers} min={0} max={100} step={1} onChange={(bottomLayers) => resin({ bottomLayers })} />
            <NumberField label="Light for these" unit="s" value={print.resin.bottomExposure} min={0.1} max={600} step={1} onChange={(bottomExposure) => resin({ bottomExposure })} />
            <NumberField label="Lifting per layer" unit="s" value={print.resin.lift} min={0} max={600} step={0.5} onChange={(lift) => resin({ lift })} />
          </div>
          <Switch label="Print it hollow" hint="Counts only the outer shell." value={print.resin.hollow} onChange={(hollow) => resin({ hollow })} />
        </>
      ) : (
        <>
          <label className="slider">
            <span>
              Infill <b>{print.filament.infill}%</b>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={print.filament.infill}
              style={{ '--at': `${print.filament.infill}%` } as React.CSSProperties}
              onChange={(event) => filament({ infill: Number(event.target.value) })}
            />
          </label>
          <MaterialPick
            list={MATERIALS.filament}
            value={print.filament.material}
            onChange={(name, density) => filament({ material: name, ...(density ? { density } : {}) })}
          />
          <div className="number-grid">
            <NumberField label="Price per kg" unit={currency} value={print.filament.pricePerKg} min={0} max={10_000} step={1} onChange={(pricePerKg) => filament({ pricePerKg })} />
            <NumberField label="Density" unit="g/cm³" value={print.filament.density} min={0.1} max={25} step={0.01} onChange={(density) => filament({ density })} />
            <NumberField label="Walls" value={print.filament.walls} min={0} max={50} step={1} onChange={(walls) => filament({ walls })} />
            <NumberField label="Line width" unit="mm" value={print.filament.lineWidth} min={0.05} max={5} step={0.05} onChange={(lineWidth) => filament({ lineWidth })} />
            <NumberField label="Top and bottom layers" value={print.filament.topBottomLayers} min={0} max={50} step={1} onChange={(topBottomLayers) => filament({ topBottomLayers })} />
            <NumberField label="Layer height" unit="mm" value={print.filament.layerHeight} min={0.01} max={2} step={0.04} onChange={(layerHeight) => filament({ layerHeight })} />
            <NumberField label="Filament diameter" unit="mm" value={print.filament.diameter} min={0.5} max={5} step={0.05} onChange={(diameter) => filament({ diameter })} />
            <NumberField label="Speed" unit="mm/s" value={print.filament.speed} min={1} max={2000} step={10} onChange={(speed) => filament({ speed })} />
            <NumberField label="Acceleration" unit="mm/s²" value={print.filament.acceleration} min={10} max={100_000} step={500} onChange={(acceleration) => filament({ acceleration })} />
          </div>
          <Switch
            label="Supports"
            hint="Under surfaces steeper than 45°. See them in Look, Overhangs."
            value={print.filament.supports}
            onChange={(supports) => filament({ supports })}
          />
        </>
      )}

      <p className="fine">
        The part itself is {amount(solid)} cm³ when solid. This is an estimate: your slicer has the final number.
      </p>
      {model.print && (
        <div className="row-actions">
          <button
            type="button"
            className="button small"
            onClick={() => {
              changeSettings((s) => ({ ...s, print }));
              void patchModel(model.id, { print: null });
              toast('New models will start with these print settings.');
            }}
          >
            Use for all models
          </button>
          <button type="button" className="button small" onClick={() => void patchModel(model.id, { print: null })}>
            Reset
          </button>
        </div>
      )}
    </>
  );
}

function MaterialPick({ list, value, onChange }: {
  list: readonly { name: string; density: number }[];
  value: string;
  onChange: (name: string, density?: number) => void;
}) {
  return (
    <div className="field">
      <label htmlFor="material">Material</label>
      <select
        id="material"
        value={list.some((m) => m.name === value) ? value : CUSTOM}
        onChange={(event) => onChange(event.target.value, list.find((m) => m.name === event.target.value)?.density)}
      >
        {list.map((m) => (
          <option key={m.name}>{m.name}</option>
        ))}
        <option>{CUSTOM}</option>
      </select>
    </div>
  );
}

/** One bar showing where the material goes. */
function Split({ parts, total, unit }: { parts: { label: string; volume: number }[]; total: number; unit: string }) {
  const used = parts.map((p, i) => ({ ...p, i })).filter((p) => p.volume > 0);
  if (!total) return null;
  return (
    <div className="split">
      <div className="split-bar" aria-hidden>
        {used.map((p) => (
          <i key={p.label} data-part={p.i} style={{ flexGrow: p.volume / total }} />
        ))}
      </div>
      <ul>
        {used.map((p) => (
          <li key={p.label}>
            <i data-part={p.i} aria-hidden />
            {p.label}
            <span>
              {amount(p.volume)} {unit}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

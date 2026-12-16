import { ChevronLeft, ChevronRight, Pause, Play, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { RATES, type Simulation, type SimulationState } from '../sim/Simulation.ts';
import { duration } from '../viewer/format.ts';

const rateName = (rate: number) => (rate === 1 ? 'Real time' : `${rate}× speed`);

/** Plays a simulated print. Sits at the bottom of the stage, where the view buttons are otherwise. */
export function Player({ state, simulation, byPart, onByPart, onClose }: {
  state: SimulationState;
  simulation: React.RefObject<Simulation | null>;
  byPart: boolean;
  onByPart: (on: boolean) => void;
  onClose: () => void;
}) {
  const { time, seconds, layer, layers, playing, process } = state;
  const screen = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.screen) screen.current?.replaceChildren(state.screen);
  }, [state.screen]);

  const resin = process === 'resin';
  return (
    <>
      {resin && state.screen && (
        <figure className="lcd">
          <div ref={screen} />
          <figcaption>On the printer’s screen</figcaption>
        </figure>
      )}
      {!resin && seconds > 0 && byPart && (
        <ul className="legend">
          {state.parts.map((p) => (
            <li key={p.kind}>
              <i style={{ background: p.color }} />
              {p.label}
            </li>
          ))}
        </ul>
      )}
      <div className="player" role="group" aria-label="Print simulation">
        {seconds > 0 ? (
          <>
            <button type="button" className="play" aria-label={playing ? 'Pause' : 'Play'} onClick={() => simulation.current?.play(!playing)}>
              {playing ? <Pause /> : <Play />}
            </button>
            <input
              type="range"
              aria-label="Point of the print"
              aria-valuetext={`Layer ${layer} of ${layers}`}
              min={0}
              max={1}
              step={0.0005}
              value={time / seconds}
              style={{ '--at': `${(time / seconds) * 100}%` } as React.CSSProperties}
              onPointerDown={() => simulation.current?.play(false)}
              onChange={(event) => simulation.current?.seek(Number(event.target.value) * seconds)}
            />
            <button type="button" className="icon-button" aria-label="Back to the model" title="Back to the model" onClick={onClose}>
              <X />
            </button>
            <div className="player-info">
              <span className="player-layer">
                <button type="button" aria-label="Previous layer" onClick={() => simulation.current?.step(-1)}>
                  <ChevronLeft />
                </button>
                <span>
                  Layer <b>{layer}</b> of {layers}
                </span>
                <button type="button" aria-label="Next layer" onClick={() => simulation.current?.step(1)}>
                  <ChevronRight />
                </button>
              </span>
              <span className="player-time">
                <b>{duration(time)}</b> of {duration(seconds)}
              </span>
              <select aria-label="Speed" value={state.rate} onChange={(event) => simulation.current?.setRate(Number(event.target.value))}>
                {RATES.map((r) => (
                  <option key={r} value={r}>
                    {rateName(r)}
                  </option>
                ))}
              </select>
              {!resin && (
                <label className="player-parts">
                  <input type="checkbox" checked={byPart} onChange={(event) => onByPart(event.target.checked)} />
                  Colour by part
                </label>
              )}
            </div>
          </>
        ) : (
          <>
            <span className="player-wait" role="status">
              {state.problem || `Working out the print ${Math.round((state.slicing ?? 0) * 100)}%`}
            </span>
            <button type="button" className="icon-button" aria-label="Back to the model" onClick={onClose}>
              <X />
            </button>
          </>
        )}
      </div>
    </>
  );
}

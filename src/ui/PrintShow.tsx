import { useEffect, useRef, useState } from 'react';
import type { Model, PrintSettings } from '../../shared/types.ts';
import { Simulation, type SimulationState } from '../sim/Simulation.ts';
import type { Viewer } from '../viewer/Viewer.ts';
import { Player } from './Player.tsx';
import { coverStage, useWide } from './stage.tsx';

export interface Printing {
  process: PrintSettings['process'];
  seconds: number;
  layers: number;
  /** How many layers are drawn as one. */
  every: number;
}

/** Runs the simulation on the stage for as long as it is there, and follows the print settings. */
export default function PrintShow({ model, print, viewer, ready, loadedAt, onPlan, onClose }: {
  model: Model;
  print: PrintSettings;
  viewer: React.RefObject<Viewer | null>;
  ready: boolean;
  /** Changes when the model on screen is loaded anew. */
  loadedAt: string;
  onPlan: (printing: Printing | null) => void;
  onClose: () => void;
}) {
  const [state, setState] = useState<SimulationState | null>(null);
  const [byPart, setByPart] = useState(false);
  const simulation = useRef<Simulation | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const wide = useWide();

  useEffect(() => {
    const made = new Simulation(viewer.current!, setState);
    simulation.current = made;
    return () => {
      simulation.current = null;
      made.dispose();
      onPlan(null);
    };
  }, []);

  // Prices and names of materials change nothing about how it is printed.
  const { filament: f, resin: r } = print;
  const settings =
    print.process === 'filament'
      ? [f.lineWidth, f.walls, f.layerHeight, f.topBottomLayers, f.infill, f.supports, f.speed, f.acceleration]
      : [r.hollow, r.hollow && r.wall, r.supportPct > 0, r.layerHeight, r.exposure, r.bottomExposure, r.bottomLayers, r.lift];
  const key = [print.process, ...settings, loadedAt, ...model.orientation, model.units].join();
  const first = useRef(true);
  useEffect(() => {
    if (!ready) return;
    // Typing a number should not start over with every digit.
    const timer = setTimeout(() => simulation.current?.plan(print), first.current ? 0 : 450);
    first.current = false;
    return () => clearTimeout(timer);
  }, [key, ready]);

  useEffect(() => simulation.current?.paint(model.color, byPart), [model.color, byPart]);
  useEffect(() => {
    if (state && state.seconds > 0) onPlan({ process: state.process, seconds: state.seconds, layers: state.layers, every: state.every });
  }, [state?.process, state?.seconds, state?.layers, state?.every]);

  // The print is centred in what the controls leave free.
  const process = state?.process, playable = (state?.seconds ?? 0) > 0;
  useEffect(() => {
    const stage = bar.current!.closest<HTMLElement>('.stage')!;
    const cover = () => coverStage(viewer.current, stage, wide);
    cover();
    const watch = new ResizeObserver(cover);
    watch.observe(stage);
    const player = stage.querySelector('.player');
    if (player) watch.observe(player);
    return () => watch.disconnect();
  }, [wide, process, playable, byPart]);

  return (
    <div ref={bar}>
      {state && <Player state={state} simulation={simulation} byPart={byPart} onByPart={setByPart} onClose={onClose} />}
    </div>
  );
}

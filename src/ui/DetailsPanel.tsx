import { Download, Paperclip, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { isOriginal, isUnturned } from '../../shared/scale.ts';
import { MM_PER, UNITS, type Model, type Unit, type Vec3 } from '../../shared/types.ts';
import { api } from '../api.ts';
import { complain, patchModel, putModel, trashModel, useApp } from '../state.ts';
import { solidVolume } from '../viewer/estimate.ts';
import { amount, bytes, size } from '../viewer/format.ts';
import type { Samples } from '../viewer/mesh-core.ts';
import { SavedText, Switch, TagEditor } from './controls.tsx';
import { FolderSelect } from './folders.tsx';
import { RotateField, type Turn } from './RotateField.tsx';
import { SizeField } from './SizeField.tsx';
import { UnlockDialog } from './UnlockDialog.tsx';
import { UNIT_NAMES } from './UploadDialog.tsx';

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function DetailsPanel({ model, openEdges, samples, laying, ready, trying, turning, rings, onTry, onTurn, onRings, onLay, onTrashed }: {
  model: Model;
  openEdges: number;
  samples: Samples | null;
  laying: boolean;
  ready: boolean;
  trying: Vec3 | null;
  /** A rotation that is being tried out, and whether the rings for it are shown. */
  turning: Turn | null;
  rings: boolean;
  onTry: (scale: Vec3 | null) => void;
  onTurn: (turn: Turn | null) => void;
  onRings: (on: boolean) => void;
  onLay: () => void;
  onTrashed: () => void;
}) {
  const unit = useApp((s) => s.settings.displayUnit);
  const session = useApp((s) => s.session)!;
  const models = useApp((s) => s.models)!;
  const [unlocking, setUnlocking] = useState(false);
  const [sending, setSending] = useState<{ name: string; share: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const save = (patch: Parameters<typeof patchModel>[1]) => void patchModel(model.id, patch);

  const asDrawn = isOriginal(model.scale) && isUnturned(model.orientation);

  const attach = async (files: File[]) => {
    for (const file of files) {
      if (file.size > session.maxUpload) {
        complain(new Error(`${file.name} is larger than the ${Math.round(session.maxUpload / 1048576)} MB limit set in .env.`));
        continue;
      }
      setSending({ name: file.name, share: 0 });
      try {
        putModel(await api.uploadSource(model.id, file, (share) => setSending({ name: file.name, share })));
      } catch (error) {
        complain(error);
      }
    }
    setSending(null);
  };

  return (
    <>
      <SavedText label="Name" required value={model.name} onSave={(name) => save({ name })} />
      <SizeField model={model} unit={unit} trying={trying} ready={ready} onTry={onTry} />
      <RotateField model={model} trying={turning} ready={ready} rings={rings} laying={laying} onTry={onTurn} onRings={onRings} onLay={onLay} />
      <FolderSelect value={model.folder} onChange={(folder) => save({ folder })} />
      <TagEditor tags={model.tags} known={[...new Set(models.flatMap((m) => m.tags))].sort()} onChange={(tags) => save({ tags })} />
      <SavedText label="Notes" multiline value={model.notes} placeholder="Screws, tolerances, what it fits" onSave={(notes) => save({ notes })} />
      {session.privateEnabled && (
        <Switch
          label="Private"
          hint={model.share ? 'Hidden until the private password is entered. Turning it on ends the shared link.' : 'Hidden until the private password is entered.'}
          value={model.private}
          onChange={(value) => (value && !session.privateUnlocked ? setUnlocking(true) : save({ private: value }))}
        />
      )}

      <div className="field">
        <label htmlFor="unit">Drawn in</label>
        <select id="unit" value={model.units} onChange={(event) => save({ units: event.target.value as Unit })}>
          {UNITS.map((u) => (
            <option key={u} value={u}>
              {UNIT_NAMES[u]}
            </option>
          ))}
        </select>
        <small>
          That makes it {size(model, unit)}. If that looks wrong, choose another unit.
        </small>
      </div>

      <div className="field">
        <span>AutoCAD and other source files</span>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            void attach([...(event.target.files ?? [])]);
            event.target.value = '';
          }}
        />
        {model.attachments.length > 0 && (
          <ul className="sources">
            {model.attachments.map((a) => (
              <li key={a.name}>
                <a href={api.sourceUrl(model.id, a.name)} download={a.name}>
                  {a.name}
                </a>
                <span>{bytes(a.size)}</span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Delete ${a.name}`}
                  onClick={() => confirm(`Delete ${a.name} for good?`) && api.detach(model.id, a.name).then(putModel, complain)}
                >
                  <Trash2 />
                </button>
              </li>
            ))}
          </ul>
        )}
        {sending ? (
          <progress value={sending.share} max={1} aria-label={`Uploading ${sending.name}`} />
        ) : (
          <button type="button" className="button" onClick={() => input.current?.click()}>
            <Paperclip /> Attach a file
          </button>
        )}
      </div>

      <dl className="facts">
        <div>
          <dt>Solid volume</dt>
          <dd>{amount(solidVolume(model, samples ?? undefined))} cm³</dd>
        </div>
        <div>
          <dt>Surface</dt>
          <dd>{amount((model.stats.area * MM_PER[model.units] ** 2) / 100)} cm²</dd>
        </div>
        <div>
          <dt>Triangles</dt>
          <dd>{model.stats.triangles.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Mesh</dt>
          <dd>{!ready ? 'Checking' : openEdges ? `${openEdges} open edges` : 'Closed, ready to print'}</dd>
        </div>
        <div>
          <dt>File</dt>
          <dd>
            {model.fileName}, {bytes(model.size)}
          </dd>
        </div>
        <div>
          <dt>Added</dt>
          <dd>{date.format(new Date(model.createdAt))}</dd>
        </div>
      </dl>

      <div className="row-actions">
        {!asDrawn && (
          <a className="button" href={api.savedUrl(model.id)} download>
            <Download /> Download STL
          </a>
        )}
        <a className="button" href={api.fileUrl(model.id)} download={model.fileName}>
          <Download /> {asDrawn ? 'Download STL' : 'Original file'}
        </a>
        <button type="button" className="button danger" onClick={() => void trashModel(model).then(onTrashed)}>
          <Trash2 /> Move to trash
        </button>
      </div>
      {unlocking && <UnlockDialog onClose={() => setUnlocking(false)} onUnlocked={() => save({ private: true })} />}
    </>
  );
}

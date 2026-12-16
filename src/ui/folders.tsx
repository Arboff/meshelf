import { Folder as FolderIcon } from 'lucide-react';
import { useId, useState } from 'react';
import type { Folder, Model } from '../../shared/types.ts';
import { api } from '../api.ts';
import { folderUrl, tree } from '../folders.ts';
import { link } from '../router.ts';
import { addFolder, complain, editFolder, moveInto, useApp } from '../state.ts';
import { Dialog } from './controls.tsx';

/** Asks for a name, for a new folder or for one that is being renamed. */
export function FolderDialog({ folder, parent, onClose }: { folder?: Folder; parent: string | null; onClose: () => void }) {
  const inside = useApp((s) => s.folders.find((f) => f.id === parent)?.name);
  const [name, setName] = useState(folder?.name ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={folder ? 'Rename folder' : 'New folder'} onClose={onClose}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          try {
            if (folder) await editFolder(folder.id, { name });
            else await addFolder(name, parent);
            onClose();
          } catch (problem) {
            setError((problem as Error).message);
            setBusy(false);
          }
        }}
      >
        <div className="field">
          <label htmlFor="folder-name">Name</label>
          <input
            id="folder-name"
            data-first
            maxLength={80}
            autoComplete="off"
            value={name}
            aria-invalid={error !== ''}
            onFocus={(event) => event.target.select()}
            onChange={(event) => {
              setName(event.target.value);
              setError('');
            }}
          />
          {error ? <small className="error" role="alert">{error}</small> : !folder && inside && <small>It goes inside “{inside}”.</small>}
        </div>
        <div className="dialog-actions">
          <button type="submit" className="button main" disabled={busy || !name.trim()}>
            {folder ? 'Rename' : 'Create folder'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** A list of folders that can also make a new one, so nobody has to leave what they are doing for it. */
export function FolderSelect({ value, onChange, without, label = 'Folder', first }: {
  value: string | null;
  onChange: (id: string | null) => void;
  /** Folders that make no sense as a place to move to. */
  without?: Set<string>;
  label?: string;
  /** Takes the focus when the dialog around it opens. */
  first?: boolean;
}) {
  const folders = useApp((s) => s.folders);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const id = useId();
  const current = folders.find((f) => f.id === value);

  const create = async () => {
    if (!name.trim()) return setNaming(false);
    try {
      onChange((await addFolder(name, current?.id ?? null)).id);
      setNaming(false);
      setName('');
    } catch (error) {
      complain(error);
    }
  };

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {naming ? (
        <div className="naming">
          <input
            id={id}
            autoFocus
            maxLength={80}
            autoComplete="off"
            enterKeyHint="done"
            placeholder={current ? `New folder in ${current.name}` : 'Name of the new folder'}
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void create();
              else if (event.key === 'Escape') setNaming(false);
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
          />
          <button type="button" className="button" onClick={() => void create()}>
            {name.trim() ? 'Create' : 'Cancel'}
          </button>
        </div>
      ) : (
        <select
          id={id}
          data-first={first || undefined}
          value={current?.id ?? ''}
          onChange={(event) => (event.target.value === 'new' ? setNaming(true) : onChange(event.target.value || null))}
        >
          <option value="">No folder</option>
          {tree(folders)
            .filter(({ folder }) => !without?.has(folder.id))
            .map(({ folder, depth }) => (
              <option key={folder.id} value={folder.id}>
                {' '.repeat(depth) + folder.name}
              </option>
            ))}
          <option value="new">{current ? `New folder in “${current.name}”…` : 'New folder…'}</option>
        </select>
      )}
    </div>
  );
}

export function MoveDialog({ title, from, without, onMove, onClose }: {
  title: string;
  /** Undefined when they are in different folders now. */
  from: string | null | undefined;
  without?: Set<string>;
  onMove: (target: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [target, setTarget] = useState(from ?? null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={title} onClose={onClose}>
      <FolderSelect first label="Move to" value={target} without={without} onChange={setTarget} />
      <div className="dialog-actions">
        <button
          type="button"
          className="button main"
          disabled={busy || target === from}
          onClick={async () => {
            setBusy(true);
            await onMove(target);
            onClose();
          }}
        >
          Move
        </button>
      </div>
    </Dialog>
  );
}

// --- Dragging ----------------------------------------------------------------

type Cargo = { models: Model[]; folders: Folder[] };
/** Browsers hide what is being dragged until it is dropped, and folders need to know sooner. */
let cargo: Cargo | null = null;

export const dragging = (load: () => Cargo) => ({
  draggable: true,
  onDragStart: (event: React.DragEvent) => {
    cargo = load();
    event.dataTransfer.clearData();
    event.dataTransfer.setData('application/x-meshelf', '1');
    event.dataTransfer.effectAllowed = 'move';
    event.stopPropagation();
  },
  onDragEnd: () => {
    cargo = null;
  },
});

/** Makes an element accept dragged models and folders. What is on screen is never above its target, so only itself is refused. */
export function useDropTarget(target: string | null) {
  const [over, setOver] = useState(false);
  const fits = () => cargo !== null && !cargo.folders.some((f) => f.id === target);
  const accept = (event: React.DragEvent) => {
    if (!fits()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setOver(true);
  };
  return {
    'data-over': over || undefined,
    onDragEnter: accept,
    onDragOver: accept,
    onDragLeave: (event: React.DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (event: React.DragEvent) => {
      setOver(false);
      if (!fits()) return;
      event.preventDefault();
      void moveInto(target, cargo!);
      cargo = null;
    },
  };
}

/** A drawer front: a name on the left, a peek at what is inside on the right. */
export function FolderTile({ folder, models, count }: { folder: Folder; models: Model[]; count: number }) {
  const drop = useDropTarget(folder.id);
  return (
    <li className="drawer" {...dragging(() => ({ models: [], folders: [folder] }))} {...drop}>
      <a draggable={false} {...link(folderUrl(folder.id))}>
        <span>
          <strong>{folder.name}</strong>
          {count === 0 ? 'Empty' : count === 1 ? '1 model' : `${count} models`}
        </span>
        <span className="drawer-peek" aria-hidden>
          {models.slice(0, 2).map((m) => (
            <img key={m.id} src={api.thumbUrl(m)} alt="" draggable={false} loading="lazy" decoding="async" />
          ))}
          {models.length === 0 && <FolderIcon />}
        </span>
      </a>
    </li>
  );
}

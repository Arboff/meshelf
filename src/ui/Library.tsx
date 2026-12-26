import {
  Box,
  Check,
  CheckSquare,
  Folder as FolderIcon,
  FolderInput,
  FolderPlus,
  Link2,
  LockKeyhole,
  LockKeyholeOpen,
  Pencil,
  Search,
  Settings2,
  Trash2,
  Upload as UploadIcon,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Folder, Model } from '../../shared/types.ts';
import { MM_PER } from '../../shared/types.ts';
import { api } from '../api.ts';
import { prefetchMesh } from '../meshes.ts';
import { childrenOf, folderUrl, lastFolder, pathOf, trail, within } from '../folders.ts';
import { go, link } from '../router.ts';
import { complain, destroyModels, lock, moveInto, removeFolder, restoreModel, toast, trashModels, useApp } from '../state.ts';
import { amount, size } from '../viewer/format.ts';
import { Confirm } from './controls.tsx';
import { Credit } from './Credit.tsx';
import { dragging, FolderDialog, FolderTile, MoveDialog, useDropTarget } from './folders.tsx';
import { SettingsDialog } from './SettingsDialog.tsx';
import { ThemeButton } from './ThemeButton.tsx';
import { UnlockDialog } from './UnlockDialog.tsx';

type Sort = 'newest' | 'changed' | 'name' | 'largest';
const SORTS: Record<Sort, { label: string; compare: (a: Model, b: Model) => number }> = {
  newest: { label: 'Newest first', compare: (a, b) => b.createdAt.localeCompare(a.createdAt) },
  changed: { label: 'Last changed', compare: (a, b) => b.updatedAt.localeCompare(a.updatedAt) },
  name: { label: 'Name', compare: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) },
  largest: { label: 'Largest first', compare: (a, b) => volume(b) - volume(a) },
};
const volume = (m: Model) => (m.stats.volume * MM_PER[m.units] ** 3) / 1000;

/** So many models are drawn at a time. */
const PORTION = 60;
/** Remembers filters while a model is open, so going back lands where you were. */
const kept = { room: PORTION, query: '', tags: [] as string[], shared: false, sort: 'newest' as Sort, trash: false, scroll: new Map<string, number>() };

type Open = 'settings' | 'unlock' | 'empty' | 'new-folder' | 'rename' | 'move-folder' | 'delete-folder' | 'move-models' | null;

export function Library({ folderId, onUpload }: { folderId: string | null; onUpload: () => void }) {
  const models = useApp((s) => s.models)!;
  const folders = useApp((s) => s.folders);
  const session = useApp((s) => s.session)!;
  const uploads = useApp((s) => s.uploads);
  const [query, setQuery] = useState(kept.query);
  const [tags, setTags] = useState(kept.tags);
  const [sort, setSort] = useState(kept.sort);
  const [trash, setTrash] = useState(kept.trash);
  const [onlyShared, setOnlyShared] = useState(kept.shared);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [dialog, setDialog] = useState<Open>(null);
  const search = useRef<HTMLInputElement>(null);
  /** How many models are drawn. More are added while scrolling, so a large library opens as fast as a small one. */
  const [room, setRoom] = useState(kept.room);
  Object.assign(kept, { room, query, tags, sort, trash, shared: onlyShared });

  const path = trail(folders, folderId);
  const folder = path.at(-1);
  const current = folder?.id ?? null;
  useEffect(() => {
    // The folder was deleted, perhaps on another device.
    if (folderId && !folder) go('/', true);
  }, [folderId, folder]);

  useEffect(() => {
    document.title = folder ? `${folder.name} - Meshelf` : 'Meshelf';
  }, [folder?.name]);
  useEffect(() => setPicked(null), [folderId, trash]);
  useLayoutEffect(() => {
    const place = folderUrl(folderId);
    lastFolder.url = place;
    scrollTo(0, kept.scroll.get(place) ?? 0);
    const onScroll = () => kept.scroll.set(place, scrollY);
    addEventListener('scroll', onScroll, { passive: true });
    return () => removeEventListener('scroll', onScroll);
  }, [folderId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      event.preventDefault();
      search.current?.focus();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  const selecting = picked !== null;
  useEffect(() => {
    if (!selecting) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && !document.querySelector('dialog[open]') && setPicked(null);
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [selecting]);

  // Searching and tags look through the open folder and everything below it. The trash has no folders.
  const here = useMemo(() => {
    const inside = current ? within(folders, current) : null;
    return models.filter((m) => Boolean(m.deletedAt) === trash && (trash || !inside || (m.folder !== null && inside.has(m.folder))));
  }, [models, folders, current, trash]);
  const inTrash = models.filter((m) => m.deletedAt).length;
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of here) for (const t of m.tags) map.set(t, (map.get(t) ?? 0) + 1);
    return [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [here]);
  const chosen = tags.filter((t) => counts.some(([tag]) => tag === t));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const sharedCount = trash ? 0 : here.filter((m) => m.share).length;
  const filtering = words.length > 0 || chosen.length > 0 || (onlyShared && sharedCount > 0);
  const drawers = filtering || trash ? [] : childrenOf(folders, current);
  const known = new Set(folders.map((f) => f.id));
  const place = (m: Model) => (m.folder && known.has(m.folder) ? m.folder : null);
  const shown = here
    .filter((m) => filtering || trash || place(m) === current)
    .filter((m) => !(onlyShared && sharedCount > 0) || m.share)
    .filter((m) => chosen.every((t) => m.tags.includes(t)))
    .filter((m) => {
      const text = [m.name, m.fileName, m.notes, ...m.tags].join(' ').toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .sort(SORTS[sort].compare);
  const chosenModels = picked ? shown.filter((m) => picked.has(m.id)) : [];
  const clear = () => {
    setQuery('');
    setTags([]);
    setOnlyShared(false);
  };
  const contents = (id: string) => {
    const inside = within(folders, id);
    return models.filter((m) => !m.deletedAt && m.folder !== null && inside.has(m.folder)).sort(SORTS[sort].compare);
  };

  const sending = uploads.some((u) => u.status === 'sending');
  const progress = uploads.length ? uploads.reduce((sum, u) => sum + (u.status === 'waiting' ? 0 : u.progress), 0) / uploads.length : 0;

  return (
    <div className="library">
      <header className="library-head">
        <a className="wordmark" 
          href="/"
          onClick={(event) => {
            link('/').onClick(event);
            setTrash(false);
            clear();
          }}
        >
          Meshelf
        </a>
        <label className="search">
          <Search aria-hidden />
          <input
            ref={search}
            type="search"
            value={query}
            placeholder={folder && !trash ? `Search in ${folder.name}` : 'Search names, tags and notes'}
            aria-label={folder && !trash ? `Search in ${folder.name}` : 'Search models'}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <nav>
          {session.privateEnabled && (
            <button
              type="button"
              className="head-button"
              aria-label={session.privateUnlocked ? 'Lock private models' : 'Show private models'}
              onClick={() =>
                session.privateUnlocked ? lock().then(() => toast('Private models are locked.'), complain) : setDialog('unlock')
              }
            >
              {session.privateUnlocked ? <LockKeyholeOpen /> : <LockKeyhole />}
              <span>{session.privateUnlocked ? 'Lock private' : 'Private'}</span>
            </button>
          )}
          <ThemeButton className="head-button" />
          <button type="button" className="head-button" aria-label="Settings" onClick={() => setDialog('settings')}>
            <Settings2 />
          </button>
          <button type="button" className="head-button main" aria-label={sending ? undefined : 'Add models'} onClick={onUpload}>
            <UploadIcon />
            {sending ? (
              <span>
                <span className="roomy">Uploading </span>
                {Math.round(progress * 100)}%
              </span>
            ) : (
              <span>
                Add<span className="roomy"> models</span>
              </span>
            )}
          </button>
        </nav>
      </header>

      <main>
        {folder && !trash && (
          <div className="folder-head">
            <nav aria-label="Folders above this one">
              <Crumb folder={null} />
              {path.slice(0, -1).map((f) => (
                <Crumb key={f.id} folder={f} />
              ))}
            </nav>
            <h1>{folder.name}</h1>
            <div>
              <button type="button" className="icon-button" aria-label="Rename this folder" title="Rename" onClick={() => setDialog('rename')}>
                <Pencil />
              </button>
              <button type="button" className="icon-button" aria-label="Move this folder" title="Move" onClick={() => setDialog('move-folder')}>
                <FolderInput />
              </button>
              <button type="button" className="icon-button" aria-label="Delete this folder" title="Delete" onClick={() => setDialog('delete-folder')}>
                <Trash2 />
              </button>
            </div>
          </div>
        )}
        {(models.length > 0 || folders.length > 0 || trash) && (
          <div className="filters">
            <div className="filter-tags">
              {trash ? (
                <button type="button" className="filter on" onClick={() => setTrash(false)}>
                  Trash <X aria-label="Back to all models" />
                </button>
              ) : (
                <>
                  {sharedCount > 0 && (
                    <button type="button" className={onlyShared ? 'filter on' : 'filter'} aria-pressed={onlyShared} onClick={() => setOnlyShared(!onlyShared)}>
                      <Link2 aria-hidden /> Shared <i>{sharedCount}</i>
                    </button>
                  )}
                  {counts.map(([tag, count]) => {
                    const on = chosen.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={on ? 'filter on' : 'filter'}
                        aria-pressed={on}
                        onClick={() => setTags(on ? chosen.filter((t) => t !== tag) : [...chosen, tag])}
                      >
                        {tag} <i>{count}</i>
                      </button>
                    );
                  })}
                </>
              )}
            </div>
            <div className="filter-end">
              {!trash && !filtering && (
                <button type="button" className="quiet-button" onClick={() => setDialog('new-folder')}>
                  <FolderPlus /> New folder
                </button>
              )}
              {!trash && shown.length > 0 && (
                <button type="button" className="quiet-button" aria-pressed={selecting} onClick={() => setPicked(selecting ? null : new Set())}>
                  <CheckSquare /> Select
                </button>
              )}
              {!trash && inTrash > 0 && (
                <button type="button" className="quiet-button" onClick={() => setTrash(true)}>
                  <Trash2 /> Trash ({inTrash})
                </button>
              )}
              {trash && here.length > 0 && (
                <button type="button" className="quiet-button" onClick={() => setDialog('empty')}>
                  <Trash2 /> Empty trash
                </button>
              )}
              <select aria-label="Sort by" value={sort} onChange={(event) => setSort(event.target.value as Sort)}>
                {Object.entries(SORTS).map(([id, { label }]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {drawers.length > 0 && (
          <ul className="drawers">
            {drawers.map((f) => {
              const inside = contents(f.id);
              return <FolderTile key={f.id} folder={f} models={inside.filter((m) => m.thumb)} count={inside.length} />;
            })}
          </ul>
        )}
        {shown.length > 0 ? (
          <ul className="shelf">
            {shown.slice(0, room).map((model) => (
              <Tile
                key={model.id}
                model={model}
                where={filtering && place(model) !== current ? pathOf(folders, place(model)) : ''}
                picked={picked ? picked.has(model.id) : null}
                load={() => ({ models: picked?.has(model.id) ? chosenModels : [model], folders: [] })}
                onPick={() =>
                  setPicked((now) => {
                    const next = new Set(now);
                    if (!next.delete(model.id)) next.add(model.id);
                    return next;
                  })
                }
              />
            ))}
            {shown.length > room && <More key={room} onSeen={() => setRoom(room + PORTION)} />}
          </ul>
        ) : (
          drawers.length === 0 && <Empty trash={trash} filtered={filtering} folder={folder} onUpload={onUpload} onClear={clear} />
        )}
      </main>
      <footer className="library-foot">
        <Credit />
      </footer>

      {picked && shown.length > 0 && (
        <div className="pick-bar" role="toolbar" aria-label="Selected models">
          <strong role="status">{chosenModels.length ? `${chosenModels.length} selected` : 'Choose models'}</strong>
          <button type="button" className="button small" onClick={() => setPicked(new Set(chosenModels.length === shown.length ? [] : shown.map((m) => m.id)))}>
            {chosenModels.length === shown.length ? 'None' : 'All'}
          </button>
          <button type="button" className="button small" disabled={!chosenModels.length} onClick={() => setDialog('move-models')}>
            <FolderInput /> Move
          </button>
          <button
            type="button"
            className="button small danger"
            disabled={!chosenModels.length}
            onClick={() => void trashModels(chosenModels).then(() => setPicked(null))}
          >
            <Trash2 /> Trash
          </button>
          <button type="button" className="icon-button" aria-label="Stop selecting" onClick={() => setPicked(null)}>
            <X />
          </button>
        </div>
      )}

      {dialog === 'settings' && <SettingsDialog onClose={() => setDialog(null)} />}
      {dialog === 'unlock' && <UnlockDialog onClose={() => setDialog(null)} />}
      {dialog === 'new-folder' && <FolderDialog parent={current} onClose={() => setDialog(null)} />}
      {dialog === 'move-models' && (
        <MoveDialog
          title={chosenModels.length === 1 ? 'Move 1 model' : `Move ${chosenModels.length} models`}
          from={filtering ? undefined : current}
          onMove={(target) => moveInto(target, { models: chosenModels }).then(() => setPicked(null))}
          onClose={() => setDialog(null)}
        />
      )}
      {folder && dialog === 'rename' && <FolderDialog folder={folder} parent={folder.parent} onClose={() => setDialog(null)} />}
      {folder && dialog === 'move-folder' && (
        <MoveDialog
          title={`Move “${folder.name}”`}
          from={folder.parent}
          without={within(folders, folder.id)}
          onMove={(target) => moveInto(target, { folders: [folder] })}
          onClose={() => setDialog(null)}
        />
      )}
      {folder && dialog === 'delete-folder' && (
        <Confirm
          title={`Delete the folder “${folder.name}”?`}
          text={`Only the folder is deleted. The models and folders in it move to ${path.length > 1 ? `“${path.at(-2)!.name}”` : 'the main page'}.`}
          action="Delete folder"
          onClose={() => setDialog(null)}
          onConfirm={() =>
            removeFolder(folder).then(() => {
              go(folderUrl(folder.parent), true);
              toast(`Folder “${folder.name}” deleted.`);
            }, complain)
          }
        />
      )}
      {dialog === 'empty' && (
        <Confirm
          title="Empty the trash?"
          text={`${here.length === 1 ? 'One model' : `${here.length} models`} will be deleted for good, along with any AutoCAD files attached. This cannot be undone.`}
          action="Delete for good"
          onClose={() => setDialog(null)}
          onConfirm={() => destroyModels(here).then(() => setTrash(false), complain)}
        />
      )}
    </div>
  );
}

function Crumb({ folder }: { folder: Folder | null }) {
  const drop = useDropTarget(folder?.id ?? null);
  return (
    <a {...link(folderUrl(folder?.id ?? null))} {...drop} draggable={false}>
      {folder?.name ?? 'All models'}
    </a>
  );
}

/** Stands where the next models will be, and asks for them before anyone gets there. */
function More({ onSeen }: { onSeen: () => void }) {
  const place = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const watch = new IntersectionObserver(([entry]) => entry.isIntersecting && onSeen(), { rootMargin: '1500px' });
    watch.observe(place.current!);
    return () => watch.disconnect();
  }, []);
  return <li ref={place} aria-hidden />;
}

function Tile({ model, where, picked, load, onPick }: {
  model: Model;
  /** The folder it is in, when that is not the one on screen. */
  where: string;
  /** Null when models are not being selected. */
  picked: boolean | null;
  load: () => { models: Model[]; folders: Folder[] };
  onPick: () => void;
}) {
  const unit = useApp((s) => s.settings.displayUnit);
  const trashed = model.deletedAt !== null;
  const picture = (
    <div className="tile-picture">
      {model.thumb ? <img src={api.thumbUrl(model)} alt="" draggable={false} loading="lazy" decoding="async" /> : <Box className="tile-blank" aria-hidden />}
      {picked !== null && <span className="tile-check">{picked && <Check />}</span>}
    </div>
  );
  const text = (
    <div className="tile-text">
      <strong>
        {model.private && <LockKeyhole aria-label="Private" />}
        {model.share && <Link2 aria-label="Shared with a link" />}
        {model.name}
      </strong>
      <span>{size(model, unit)}</span>
      <span>{amount(volume(model))} cm³</span>
      {where && (
        <span className="tile-where">
          <FolderIcon aria-label="In folder" /> {where}
        </span>
      )}
    </div>
  );
  if (trashed) {
    return (
      <li className="tile">
        {picture}
        {text}
        <button type="button" className="button small" onClick={() => void restoreModel(model)}>
          Restore
        </button>
      </li>
    );
  }
  if (picked !== null) {
    return (
      <li className="tile" {...dragging(load)}>
        <button type="button" aria-pressed={picked} onClick={onPick}>
          {picture}
          {text}
        </button>
      </li>
    );
  }
  // Pointing at a model is a good sign that it is about to be opened; on a phone, touching it is.
  let pointing = 0;
  const fetchEarly = () => prefetchMesh(api.mesh(model));
  return (
    <li className="tile" {...dragging(load)}>
      <a
        draggable={false}
        {...link(`/model/${model.id}`)}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') pointing = window.setTimeout(fetchEarly, 70);
        }}
        onPointerLeave={() => clearTimeout(pointing)}
        onPointerDown={fetchEarly}
      >
        {picture}
        {text}
      </a>
    </li>
  );
}

function Empty({ trash, filtered, folder, onUpload, onClear }: {
  trash: boolean;
  filtered: boolean;
  folder?: Folder;
  onUpload: () => void;
  onClear: () => void;
}) {
  if (filtered) {
    return (
      <div className="empty">
        <h1>No model matches</h1>
        <p>Try fewer words or remove a tag.{folder && !trash && ` Only “${folder.name}” was searched.`}</p>
        <div className="empty-actions">
          <button type="button" className="button" onClick={onClear}>
            Clear search and tags
          </button>
          {folder && !trash && (
            <a className="button" {...link('/')}>
              Search all models
            </a>
          )}
        </div>
      </div>
    );
  }
  if (trash) {
    return (
      <div className="empty">
        <h1>The trash is empty</h1>
        <p>Deleted models wait here until you empty it.</p>
      </div>
    );
  }
  if (folder) {
    return (
      <div className="empty">
        <h1>This folder is empty</h1>
        <p>Models you add from here go into “{folder.name}”. To bring in models you already have, use Select and then Move.</p>
        <button type="button" className="button main" onClick={onUpload}>
          <UploadIcon /> Add models
        </button>
      </div>
    );
  }
  return (
    <div className="empty">
      <h1>Add your first model</h1>
      <p>
        Drop STL files anywhere on this page. In AutoCAD, the STLOUT command saves the solids you select as an STL. Drop the DWG with the
        same name too and it is kept with the model.
      </p>
      <button type="button" className="button main" onClick={onUpload}>
        <UploadIcon /> Add models
      </button>
    </div>
  );
}

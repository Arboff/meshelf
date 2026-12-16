import { Box, LockKeyhole, LockKeyholeOpen, Search, Settings2, Trash2, Upload as UploadIcon, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Model } from '../../shared/types.ts';
import { MM_PER } from '../../shared/types.ts';
import { api } from '../api.ts';
import { link } from '../router.ts';
import { complain, destroyModels, lock, restoreModel, toast, useApp } from '../state.ts';
import { amount, size } from '../viewer/format.ts';
import { Confirm } from './controls.tsx';
import { SettingsDialog } from './SettingsDialog.tsx';
import { UnlockDialog } from './UnlockDialog.tsx';

type Sort = 'newest' | 'changed' | 'name' | 'largest';
const SORTS: Record<Sort, { label: string; compare: (a: Model, b: Model) => number }> = {
  newest: { label: 'Newest first', compare: (a, b) => b.createdAt.localeCompare(a.createdAt) },
  changed: { label: 'Last changed', compare: (a, b) => b.updatedAt.localeCompare(a.updatedAt) },
  name: { label: 'Name', compare: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) },
  largest: { label: 'Largest first', compare: (a, b) => volume(b) - volume(a) },
};
const volume = (m: Model) => (m.stats.volume * MM_PER[m.units] ** 3) / 1000;

/** Remembers filters while a model is open, so going back lands where you were. */
const kept = { query: '', tags: [] as string[], sort: 'newest' as Sort, trash: false, scroll: 0 };

export function Library({ onUpload }: { onUpload: () => void }) {
  const models = useApp((s) => s.models)!;
  const session = useApp((s) => s.session)!;
  const uploads = useApp((s) => s.uploads);
  const [query, setQuery] = useState(kept.query);
  const [tags, setTags] = useState(kept.tags);
  const [sort, setSort] = useState(kept.sort);
  const [trash, setTrash] = useState(kept.trash);
  const [dialog, setDialog] = useState<'settings' | 'unlock' | 'empty' | null>(null);
  const search = useRef<HTMLInputElement>(null);
  Object.assign(kept, { query, tags, sort, trash });

  useEffect(() => {
    document.title = 'Meshelf';
    scrollTo(0, kept.scroll);
    const onScroll = () => {
      kept.scroll = scrollY;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      event.preventDefault();
      search.current?.focus();
    };
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('keydown', onKey);
    return () => {
      removeEventListener('scroll', onScroll);
      removeEventListener('keydown', onKey);
    };
  }, []);

  const here = useMemo(() => models.filter((m) => Boolean(m.deletedAt) === trash), [models, trash]);
  const inTrash = models.filter((m) => m.deletedAt).length;
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of here) for (const t of m.tags) map.set(t, (map.get(t) ?? 0) + 1);
    return [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [here]);
  const chosen = tags.filter((t) => counts.some(([tag]) => tag === t));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = here
    .filter((m) => chosen.every((t) => m.tags.includes(t)))
    .filter((m) => {
      const text = [m.name, m.fileName, m.notes, ...m.tags].join(' ').toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .sort(SORTS[sort].compare);

  const sending = uploads.some((u) => u.status === 'sending');
  const progress = uploads.length ? uploads.reduce((sum, u) => sum + (u.status === 'waiting' ? 0 : u.progress), 0) / uploads.length : 0;

  return (
    <div className="library">
      <header className="library-head">
        <a className="wordmark" {...link('/')} onClick={() => { setTrash(false); setTags([]); setQuery(''); }}>
          Meshelf
        </a>
        <label className="search">
          <Search aria-hidden />
          <input
            ref={search}
            type="search"
            value={query}
            placeholder="Search names, tags and notes"
            aria-label="Search models"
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
        {(here.length > 0 || trash || inTrash > 0) && (
          <div className="filters">
            <div className="filter-tags">
              {trash ? (
                <button type="button" className="filter on" onClick={() => setTrash(false)}>
                  Trash <X aria-label="Back to all models" />
                </button>
              ) : (
                counts.map(([tag, count]) => {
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
                })
              )}
            </div>
            <div className="filter-end">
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

        {shown.length > 0 ? (
          <ul className="shelf">
            {shown.map((model) => (
              <Tile key={model.id} model={model} />
            ))}
          </ul>
        ) : (
          <Empty trash={trash} filtered={here.length > 0} onUpload={onUpload} onClear={() => { setQuery(''); setTags([]); }} />
        )}
      </main>

      {dialog === 'settings' && <SettingsDialog onClose={() => setDialog(null)} />}
      {dialog === 'unlock' && <UnlockDialog onClose={() => setDialog(null)} />}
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

function Tile({ model }: { model: Model }) {
  const unit = useApp((s) => s.settings.displayUnit);
  const trashed = model.deletedAt !== null;
  const picture = (
    <div className="tile-picture">
      {model.thumb ? <img src={api.thumbUrl(model)} alt="" loading="lazy" decoding="async" /> : <Box className="tile-blank" aria-hidden />}
    </div>
  );
  const text = (
    <div className="tile-text">
      <strong>
        {model.private && <LockKeyhole aria-label="Private" />}
        {model.name}
      </strong>
      <span>{size(model, unit)}</span>
      <span>{amount(volume(model))} cm³</span>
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
  return (
    <li className="tile">
      <a {...link(`/model/${model.id}`)}>
        {picture}
        {text}
      </a>
    </li>
  );
}

function Empty({ trash, filtered, onUpload, onClear }: { trash: boolean; filtered: boolean; onUpload: () => void; onClear: () => void }) {
  if (filtered) {
    return (
      <div className="empty">
        <h1>No model matches</h1>
        <p>Try fewer words or remove a tag.</p>
        <button type="button" className="button" onClick={onClear}>
          Clear search and tags
        </button>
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

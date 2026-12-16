import { Check, CircleAlert, Copy, File as FileIcon, LoaderCircle, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { UNITS, type Unit } from '../../shared/types.ts';
import { link } from '../router.ts';
import { addFiles, changeSettings, clearUploads, removeUpload, sendAll, sendUpload, useApp, type Upload } from '../state.ts';
import { bytes } from '../viewer/format.ts';
import { Dialog, Switch, TagEditor } from './controls.tsx';
import { FolderSelect } from './folders.tsx';

export const UNIT_NAMES: Record<Unit, string> = { mm: 'Millimetres', cm: 'Centimetres', m: 'Metres', in: 'Inches', ft: 'Feet' };

/** Phones often refuse to show .stl files when a page asks for that type, so there any file can be picked. */
const ACCEPT = matchMedia('(pointer: coarse)').matches ? undefined : '.stl,.dwg,.dxf,.step,.stp,.f3d,.ipt,.iam,.sldprt,.3dm,.3mf,.obj';

export function UploadDialog({ folder: current, loose, onLoose, onClose }: { folder: string | null; loose: File[]; onLoose: (files: File[]) => void; onClose: () => void }) {
  const uploads = useApp((s) => s.uploads);
  const unit = useApp((s) => s.settings.uploadUnit);
  const session = useApp((s) => s.session)!;
  const models = useApp((s) => s.models)!;
  const [tags, setTags] = useState<string[]>([]);
  const [folder, setFolder] = useState(current);
  const [isPrivate, setPrivate] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const waiting = uploads.filter((u) => u.status === 'waiting').length;
  const sending = uploads.some((u) => u.status === 'sending');
  const options = { units: unit, private: isPrivate && session.privateUnlocked, folder, tags };
  const close = () => {
    if (!sending) clearUploads();
    onLoose([]);
    onClose();
  };

  return (
    <Dialog title="Add models" onClose={close} wide>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={ACCEPT}
        onChange={(event) => {
          onLoose(addFiles([...(event.target.files ?? [])]));
          event.target.value = '';
        }}
      />
      <button type="button" className="drop" onClick={() => input.current?.click()}>
        <strong>{uploads.length ? 'Choose more files' : 'Choose STL files'}</strong>
        <span>You can also drop them here, together with the DWG files they came from.</span>
      </button>

      {loose.length > 0 && (
        <p className="notice">
          {loose.map((f) => f.name).join(', ')} {loose.length === 1 ? 'has' : 'have'} no STL with the same name, so{' '}
          {loose.length === 1 ? 'it was' : 'they were'} left out. Export an STL from AutoCAD with STLOUT, or attach{' '}
          {loose.length === 1 ? 'the file' : 'the files'} to a model from its details.
        </p>
      )}

      {uploads.length > 0 && (
        <ul className="upload-list">
          {uploads.map((upload) => (
            <UploadRow key={upload.key} upload={upload} onRetry={(duplicate) => void sendUpload(upload.key, options, duplicate)} onOpen={close} />
          ))}
        </ul>
      )}

      {waiting > 0 && (
        <>
          <div className="field">
            <label htmlFor="upload-unit">Unit the models were drawn in</label>
            <select
              id="upload-unit"
              value={unit}
              onChange={(event) => changeSettings((s) => ({ ...s, uploadUnit: event.target.value as Unit }))}
            >
              {UNITS.map((u) => (
                <option key={u} value={u}>
                  {UNIT_NAMES[u]}
                </option>
              ))}
            </select>
            <small>STL files do not store their unit. You can change it later.</small>
          </div>
          <FolderSelect value={folder} onChange={setFolder} />
          <TagEditor
            label={waiting > 1 ? 'Tags for all of them' : 'Tags'}
            tags={tags}
            known={[...new Set(models.flatMap((m) => m.tags))].sort()}
            onChange={setTags}
          />
          {session.privateUnlocked && (
            <Switch label="Private" hint="Only visible after the private password is entered." value={isPrivate} onChange={setPrivate} />
          )}
        </>
      )}

      {uploads.length > 0 && (
        <div className="dialog-actions">
          {waiting > 0 ? (
            <button type="button" className="button main" disabled={sending} onClick={() => void sendAll(options)}>
              {sending ? 'Uploading' : waiting === 1 ? 'Upload 1 model' : `Upload ${waiting} models`}
            </button>
          ) : (
            <button type="button" className="button main" onClick={close}>
              {sending ? 'Continue in the background' : 'Done'}
            </button>
          )}
        </div>
      )}
    </Dialog>
  );
}

function UploadRow({ upload, onRetry, onOpen }: { upload: Upload; onRetry: (duplicate: boolean) => void; onOpen: () => void }) {
  const { status, file, sources, message, modelId, key, progress } = upload;
  const icon = { waiting: <FileIcon />, sending: <LoaderCircle className="spin" />, saved: <Check />, duplicate: <Copy />, failed: <CircleAlert /> }[status];
  const open = modelId ? link(`/model/${modelId}`) : null;
  return (
    <li className={`upload ${status}`}>
      {icon}
      <div>
        <strong>{file.name}</strong>
        <span>
          {message ??
            (status === 'sending'
              ? progress < 1
                ? `${Math.round(progress * 100)}% of ${bytes(file.size)}`
                : 'Checking the file'
              : status === 'saved'
                ? 'Saved'
                : bytes(file.size) + (sources.length ? `, with ${sources.map((s) => s.name).join(', ')}` : ''))}
        </span>
        {status === 'sending' && <progress value={progress} max={1} aria-label={`Uploading ${file.name}`} />}
      </div>
      {open && (
        <a
          className="button small"
          href={open.href}
          onClick={(event) => {
            onOpen();
            open.onClick(event);
          }}
        >
          Open
        </a>
      )}
      {status === 'duplicate' && (
        <button type="button" className="button small" onClick={() => onRetry(true)}>
          Keep both
        </button>
      )}
      {status === 'failed' && (
        <button type="button" className="button small" onClick={() => onRetry(false)}>
          Try again
        </button>
      )}
      {status !== 'sending' && status !== 'saved' && (
        <button type="button" className="icon-button" aria-label={`Remove ${file.name} from the list`} onClick={() => removeUpload(key)}>
          <X />
        </button>
      )}
    </li>
  );
}

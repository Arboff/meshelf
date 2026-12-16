import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Model } from '../../shared/types.ts';
import { patchModel } from '../state.ts';
import { COLORS } from '../viewer/colors.ts';

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    // Opening a dialog puts the focus on its first button, which is Close.
    dialog.querySelector<HTMLElement>('[data-first]')?.focus();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? 'dialog wide' : 'dialog'}
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => event.target === ref.current && onClose()}
    >
      <div className="dialog-body">
        <header>
          <h2 id={heading}>{title}</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function Confirm({ title, text, action, onConfirm, onClose }: {
  title: string;
  text: string;
  action: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{text}</p>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="button danger"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onConfirm();
            onClose();
          }}
        >
          {action}
        </button>
      </div>
    </Dialog>
  );
}

export function Choices<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: readonly { id: T; label: string }[];
  onChange: (id: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className="choices">
      <legend>{label}</legend>
      <div>
        {options.map((option) => (
          <label key={option.id} className={option.id === value ? 'choice on' : 'choice'}>
            <input type="radio" name={name} checked={option.id === value} onChange={() => onChange(option.id)} />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ModelColor({ model }: { model: Model }) {
  const custom = !COLORS.includes(model.color.toLowerCase());
  return (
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
  );
}

/** Two or three options that share one bar, for switching what is shown below it. */
export function Segments<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: readonly { id: T; label: string }[];
  onChange: (id: T) => void;
}) {
  const name = useId();
  return (
    <div className="segments" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.id} className={option.id === value ? 'on' : ''}>
          <input type="radio" name={name} checked={option.id === value} onChange={() => onChange(option.id)} />
          {option.label}
        </label>
      ))}
    </div>
  );
}

export function Switch({ label, hint, value, onChange, disabled }: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="switch">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" role="switch" checked={value} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

/** Accepts both 0.4 and 0,4, and only reports numbers that make sense. */
export function NumberField({ label, unit, value, min, max, step, onChange }: {
  label: string;
  unit?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const focused = useRef(false);
  useEffect(() => {
    // While typing, the text is left alone unless the value was changed from somewhere else.
    const typed = Number(text.replace(',', '.'));
    if (!focused.current || Math.abs(typed - value) > Math.abs(value) * 0.001 + 0.01) setText(String(value));
  }, [value]);
  const parsed = Number(text.replace(',', '.'));
  const valid = text.trim() !== '' && Number.isFinite(parsed) && parsed >= min && parsed <= max;
  const nudge = (by: number) => {
    const next = Math.min(max, Math.max(min, +((valid ? parsed : value) + by).toFixed(4)));
    setText(String(next));
    onChange(next);
  };
  return (
    <label className={valid ? 'number' : 'number wrong'}>
      <span>{label}</span>
      <span className="number-box">
        <input
          inputMode="decimal"
          value={text}
          aria-invalid={!valid}
          onFocus={(event) => {
            focused.current = true;
            event.target.select();
          }}
          onBlur={() => {
            focused.current = false;
            setText(String(value));
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            nudge(event.key === 'ArrowUp' ? step : -step);
          }}
          onChange={(event) => {
            setText(event.target.value);
            const next = Number(event.target.value.replace(',', '.'));
            if (event.target.value.trim() !== '' && Number.isFinite(next) && next >= min && next <= max) onChange(next);
          }}
        />
        {unit && <i>{unit}</i>}
      </span>
      {!valid && (
        <small>
          Between {min} and {max}
        </small>
      )}
    </label>
  );
}

export function TagEditor({ tags, known, onChange, label = 'Tags' }: {
  tags: string[];
  known: string[];
  onChange: (tags: string[]) => void;
  label?: string;
}) {
  const [text, setText] = useState('');
  const id = useId();
  const has = (tag: string) => tags.some((t) => t.toLowerCase() === tag.toLowerCase());
  const add = (raw: string) => {
    const fresh = raw.split(',').map((t) => t.trim().slice(0, 40)).filter((t, i, all) => t && !has(t) && all.indexOf(t) === i);
    if (fresh.length) onChange([...tags, ...fresh]);
    setText('');
  };
  const query = text.trim().toLowerCase();
  const ideas = known.filter((t) => !has(t) && (!query || t.toLowerCase().includes(query))).slice(0, 8);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="tag-box">
        {tags.map((tag) => (
          <span key={tag} className="tag">
            {tag}
            <button type="button" aria-label={`Remove tag ${tag}`} onClick={() => onChange(tags.filter((t) => t !== tag))}>
              <X />
            </button>
          </span>
        ))}
        <input
          id={id}
          value={text}
          placeholder={tags.length ? 'Add another' : 'For example: bracket, door'}
          enterKeyHint="done"
          autoComplete="off"
          onChange={(event) => (event.target.value.endsWith(',') ? add(event.target.value) : setText(event.target.value))}
          onBlur={() => add(text)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add(text);
            } else if (event.key === 'Backspace' && !text && tags.length) onChange(tags.slice(0, -1));
          }}
        />
      </div>
      {ideas.length > 0 && (
        <div className="tag-ideas">
          {ideas.map((tag) => (
            // Runs before the text box loses focus, so half-typed text is replaced rather than added.
            <button key={tag} type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => add(tag)}>
              {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A text box that saves when you leave it, so typing does not send a request per letter. */
export function SavedText({ label, value, onSave, multiline, required, placeholder }: {
  label: string;
  value: string;
  onSave: (value: string) => void;
  multiline?: boolean;
  required?: boolean;
  placeholder?: string;
}) {
  const [text, setText] = useState(value);
  const id = useId();
  const latest = useRef({ text, value, onSave });
  latest.current = { text, value, onSave };
  useEffect(() => setText(value), [value]);
  const save = () => {
    const now = latest.current;
    const next = multiline ? now.text : now.text.trim();
    if (next === now.value) return;
    if (required && !next) setText(now.value);
    else now.onSave(next);
  };
  // Leaving the screen with the box still focused must not lose what was typed.
  useEffect(() => () => save(), []);
  const common = {
    id,
    value: text,
    placeholder,
    onBlur: save,
    onChange: (event: { target: { value: string } }) => setText(event.target.value),
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {multiline ? (
        <textarea rows={3} maxLength={20_000} {...common} />
      ) : (
        <input maxLength={120} {...common} onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()} />
      )}
    </div>
  );
}

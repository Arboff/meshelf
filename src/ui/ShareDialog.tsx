import { Copy, Link2Off, Send } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Model } from '../../shared/types.ts';
import { api } from '../api.ts';
import { reachOf, shareUrl } from '../share.ts';
import { complain, putModel, useApp } from '../state.ts';
import { Dialog } from './controls.tsx';
import { REPO } from './Credit.tsx';

export function ShareDialog({ model, onClose }: { model: Model; onClose: () => void }) {
  const session = useApp((s) => s.session)!;
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const base = session.publicUrl || location.origin;
  const url = model.share && shareUrl(base, model.share.token);

  const run = async (work: Promise<Model>) => {
    setBusy(true);
    setCopied(false);
    await work.then(putModel, complain);
    setBusy(false);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url!);
    } catch {
      // Browsers only offer the clipboard on https, and most home servers are on http.
      box.current!.select();
      if (!document.execCommand('copy')) return;
    }
    setCopied(true);
  };

  if (model.private) {
    return (
      <Dialog title="Share with a link" onClose={onClose}>
        <p>Private models cannot be shared. Turn off Private in Details first.</p>
      </Dialog>
    );
  }
  return (
    <Dialog title="Share with a link" onClose={onClose}>
      <p>
        Anyone with the link can look at this model, measure it and download the STL, without a password. Your notes, tags, attached files and
        other models stay hidden.
      </p>
      <ReachNotice base={base} />
      {url ? (
        <>
          <div className="field">
            <label htmlFor="share-link">Link</label>
            <div className="naming">
              <input id="share-link" ref={box} readOnly value={url} onFocus={(event) => event.target.select()} />
              <button type="button" className="button main" data-first onClick={() => void copy()}>
                <Copy /> {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
          <div className="dialog-actions spread">
            <button type="button" className="button danger" disabled={busy} onClick={() => void run(api.unshare(model.id))}>
              <Link2Off /> Stop sharing
            </button>
            {'share' in navigator && (
              <button type="button" className="button" onClick={() => navigator.share({ title: model.name, url }).catch(() => {})}>
                <Send /> Send
              </button>
            )}
          </div>
        </>
      ) : (
        <div className="dialog-actions">
          <button type="button" className="button main" data-first disabled={busy} onClick={() => void run(api.share(model.id))}>
            Create link
          </button>
        </div>
      )}
    </Dialog>
  );
}

function ReachNotice({ base }: { base: string }) {
  const reach = reachOf(base);
  if (reach === 'anywhere') return null;
  return (
    <div className="notice">
      <strong>{reach === 'computer' ? 'This link only opens on this computer' : 'This link only opens on your home network'}</strong>
      <p>
        {reach === 'computer'
          ? 'You opened Meshelf through localhost. Open it by the network address of this computer to make links for other devices at home. '
          : 'People outside it will not be able to open it. '}
        For links that work anywhere, give Meshelf a domain, with a reverse proxy, a tunnel such as Cloudflare Tunnel, or port forwarding on your
        router. Then set PUBLIC_URL in .env to that address.{' '}
        <a href={`${REPO}#share-a-model-with-a-link`} target="_blank" rel="noopener">
          How to set it up
        </a>
      </p>
    </div>
  );
}

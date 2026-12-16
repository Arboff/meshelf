/**
 * How far a link travels. An address on a home network looks like any other link,
 * but whoever gets it outside sees nothing, so the app says so before it is sent.
 */
export type Reach = 'computer' | 'home' | 'anywhere';

export function reachOf(address: string): Reach {
  const host = new URL(address).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host)) return 'computer';
  if (host.includes(':')) return /^(f[cd]|fe[89ab])/.test(host) ? 'home' : 'anywhere';
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    const local = a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254);
    // 100.64 to 100.127 is what Tailscale and some internet providers use inside their own network.
    return local || (a === 100 && b >= 64 && b < 128) ? 'home' : 'anywhere';
  }
  if (!host.includes('.') || /\.(local|lan|home|internal|intranet|localdomain|home\.arpa|test)$/.test(host)) return 'home';
  return 'anywhere';
}

export const shareUrl = (base: string, token: string) => `${base}/s/${token}`;

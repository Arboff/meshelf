import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const DAY = 86_400_000;
export const SESSION_DAYS = 30;
/** Private models lock themselves again after this long without use. */
const PRIVATE_IDLE = 60 * 60_000;

const WINDOW = 5 * 60_000;
const MAX_FAILURES = 10;

export class Auth {
  private key: Buffer;
  private compareKey = randomBytes(32);
  private unlocked = new Map<string, number>();
  private failures = new Map<string, { count: number; since: number }>();
  private sitePassword: string;
  private privatePassword: string;

  constructor(secret: Buffer, sitePassword: string, privatePassword: string) {
    this.sitePassword = sitePassword;
    this.privatePassword = privatePassword;
    // The password is part of the signing key, so changing it signs every device out.
    this.key = createHmac('sha256', secret).update(`session\0${sitePassword}`).digest();
  }

  get privateEnabled() {
    return this.privatePassword !== '';
  }

  private same(a: string, b: string) {
    const hash = (s: string) => createHmac('sha256', this.compareKey).update(s).digest();
    return timingSafeEqual(hash(a), hash(b));
  }

  isSitePassword(input: string) {
    return this.same(input, this.sitePassword);
  }

  isPrivatePassword(input: string) {
    return this.privateEnabled && this.same(input, this.privatePassword);
  }

  issue(): { token: string; sid: string } {
    const sid = randomBytes(18).toString('base64url');
    const body = `${sid}.${Date.now() + SESSION_DAYS * DAY}`;
    return { token: `${body}.${this.sign(body)}`, sid };
  }

  private sign(body: string) {
    return createHmac('sha256', this.key).update(body).digest('base64url');
  }

  /** Returns the session id, or null when the cookie is missing, forged or expired. */
  verify(token: string | undefined): string | null {
    const parts = token?.split('.');
    if (!parts || parts.length !== 3) return null;
    const [sid, expires, signature] = parts;
    if (!this.same(signature, this.sign(`${sid}.${expires}`))) return null;
    return Number(expires) > Date.now() ? sid : null;
  }

  unlock(sid: string) {
    this.unlocked.set(sid, Date.now());
  }

  lock(sid: string) {
    this.unlocked.delete(sid);
  }

  /** `touch` counts this as use; a plain status check must not keep models open. */
  isUnlocked(sid: string, touch = true) {
    const last = this.unlocked.get(sid);
    if (last === undefined) return false;
    if (Date.now() - last > PRIVATE_IDLE) {
      this.unlocked.delete(sid);
      return false;
    }
    if (touch) this.unlocked.set(sid, Date.now());
    return true;
  }

  /** Seconds to wait before another password may be tried, or 0. */
  retryAfter(address: string): number {
    const entry = this.failures.get(address);
    if (!entry) return 0;
    const left = entry.since + WINDOW - Date.now();
    if (left <= 0) {
      this.failures.delete(address);
      return 0;
    }
    return entry.count >= MAX_FAILURES ? Math.ceil(left / 1000) : 0;
  }

  fail(address: string) {
    const entry = this.failures.get(address);
    if (entry) entry.count++;
    else {
      if (this.failures.size > 10_000) this.failures.clear();
      this.failures.set(address, { count: 1, since: Date.now() });
    }
  }

  succeed(address: string) {
    this.failures.delete(address);
  }
}

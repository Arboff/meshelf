export interface Box {
  l: number;
  t: number;
  r: number;
  b: number;
}

/** Room around the subject, as a share of its longer side. */
const ROOM = 0.09;
/** Very long things get more room on their long sides, so that the picture stays easy to look at. */
const FLATTEST = 2.4, TALLEST = 0.5;

/**
 * Cuts a view of w by h to its subject. Where the subject runs out of the view, the picture ends with
 * the view; everywhere else it gets the same room on each side.
 */
export function cropTo(box: Box, w: number, h: number) {
  let l = Math.max(0, box.l), t = Math.max(0, box.t), r = Math.min(w, box.r), b = Math.min(h, box.b);
  if (!(r - l > 1) || !(b - t > 1)) return { x: 0, y: 0, w, h };
  const room = Math.max(r - l, b - t) * ROOM;
  if (box.l >= 0) l -= room;
  if (box.t >= 0) t -= room;
  if (box.r <= w) r += room;
  if (box.b <= h) b += room;
  const wide = r - l, tall = b - t;
  if (wide / tall > FLATTEST) {
    const more = (wide / FLATTEST - tall) / 2;
    t -= more;
    b += more;
  } else if (wide / tall < TALLEST) {
    const more = (tall * TALLEST - wide) / 2;
    l -= more;
    r += more;
  }
  return { x: l, y: t, w: r - l, h: b - t };
}

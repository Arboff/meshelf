export const COLORS = ['#e08a2e', '#f1f1ec', '#b9bfbd', '#5b6462', '#23282a', '#c8352f', '#f0c62d', '#2f9d58', '#2878c8', '#7c4dbd'];

/** The rings for turning a model around X, Y and Z. */
export const RING_COLORS = ['#d8574c', '#3fa268', '#3d8fd6'];

/** For telling the parts of a cut model apart. */
const PARTS = ['#3d8fd6', '#f0c62d', '#48b072', '#d8574c', '#8f6bd0', '#3fb8b4', '#e08a2e', '#a8b2af', '#a9784a'];

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** One colour for each part. The first keeps that of the model, and the others stay clear of it. */
export function partColors(model: string, count: number): string[] {
  const own = channels(model);
  const others = PARTS.filter((c) => Math.hypot(...channels(c).map((v, k) => v - own[k])) > 90);
  return Array.from({ length: count }, (_, i) => (i ? others[(i - 1) % others.length] : model));
}

/** Whether dark writing reads better than white on a colour. */
export const isLight = (hex: string) => {
  const [r, g, b] = channels(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b > 150;
};

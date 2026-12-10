const targetSamples = 15;
const minimumSamples = 3;
const sampleWindowMS = 360;
const sampleExpiryMS = 3000;

/** Sample delivered cadence during movement, including GPU backpressure. */
export class FrameBudget {
  private previousFrame?: number;
  private lastSample?: number;
  private intervals: number[] = [];
  constructor(private readonly slowFrameMS = 28) {}

  reset() {
    this.pause();
    this.lastSample = undefined;
    this.intervals = [];
  }

  // An idle pause is not an interval, but recent movement still informs quality.
  pause() { this.previousFrame = undefined; }

  sample(now: number) {
    if (this.lastSample !== undefined && now - this.lastSample > sampleExpiryMS) this.intervals = [];
    this.lastSample = now;
    const previous = this.previousFrame;
    this.previousFrame = now;
    if (previous === undefined) return false;
    const interval = now - previous;
    if (interval <= 0 || interval > 250) { this.intervals = []; return false; }
    this.intervals.push(interval);
    if (this.intervals.length < minimumSamples || (this.intervals.length < targetSamples &&
      this.intervals.reduce((sum, interval) => sum + interval, 0) < sampleWindowMS)) return false;
    const slow = this.intervals.filter(value => value > this.slowFrameMS).length * 3 >= this.intervals.length * 2;
    this.intervals = [];
    return slow;
  }
}
export function renderPixelRatio(width: number, height: number, dpr: number, high: boolean) {
  const pixelBudget = high ? 5_000_000 : 3_000_000;
  return Math.min(dpr || 1, high ? 2 : 1.5, Math.max(1, Math.sqrt(pixelBudget / Math.max(1, width * height))));
}

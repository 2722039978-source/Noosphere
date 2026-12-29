const targetSamples = 15;
const minimumSamples = 3;
const sampleWindowMS = 360;
const sampleExpiryMS = 3000;

// Keep driver details local to the canvas. With a masked or missing renderer
// name the frame budget still handles slow hardware after the first draw.
export function softwareRenderer(name: string) {
  return /swiftshader|llvmpipe|softpipe|software rasterizer|microsoft basic render driver/i.test(name);
}

export function archiveBuffers(software: boolean, high: boolean, studio: boolean) {
  if (software) return { shadow: 512, transmission: 0 };
  if (!high) return { shadow: 1024, transmission: .5 };
  return studio ? { shadow: 2048, transmission: 1 } : { shadow: 1024, transmission: .7 };
}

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
    if (interval <= 0 || interval > sampleExpiryMS) { this.intervals = []; return false; }
    this.intervals.push(interval);
    if (this.intervals.length < minimumSamples || (this.intervals.length < targetSamples &&
      this.intervals.reduce((sum, interval) => sum + interval, 0) < sampleWindowMS)) return false;
    const slow = this.intervals.filter(value => value > this.slowFrameMS).length * 3 >= this.intervals.length * 2;
    this.intervals = [];
    return slow;
  }
}
export function renderPixelRatio(width: number, height: number, dpr: number, high: boolean, inspecting = false, studio = false, software = false) {
  // Limit only the low-quality software surface. The DOM, project names,
  // controls and explicit high-quality inspection keep native resolution.
  const pixelBudget = high ? 5_000_000 : software ? 720_000 : 3_000_000;
  const pixels = Math.max(1, width * height);
  // MSAA smooths silhouettes, but misses subpixel glints *inside* the glass.
  // Auto keeps the array at native resolution. A deliberate high-quality
  // choice can use spare pixels on the laid-out cases as well as the reader.
  const limit = inspecting ? 3_800_000 : 3_100_000;
  const extra = (inspecting || studio) && high && dpr >= 1
    ? Math.min(inspecting ? 1.65 : 1.45, Math.sqrt(limit / pixels)) : 0;
  return Math.min(Math.max(dpr || 1, extra), high ? 2 : 1.5, Math.max(high ? 1 : 0, Math.sqrt(pixelBudget / pixels)));
}

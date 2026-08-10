export type KnotCurveToNext = "hold" | "linear";

export interface TempoKnot {
  time: number;
  bpm: number;
  curveToNext: KnotCurveToNext;
}

/**
 * {@link TimeBeatFrame} options. Default `frameRate` is 30.
 * Without `knots`, use constant `bpm`. With `knots`, time before the first knot uses that knot's BPM (hold).
 */
export interface TimeBeatFrameOptions {
  frameRate?: number;
  knots?: TempoKnot[];
  bpm?: number;
}

interface ResolvedKnot {
  time: number;
  bpm: number;
  curveToNext: KnotCurveToNext;
}

/** Converts seconds, beats, and frames. Beats follow ∫(BPM/60)dt along `knots` when set; else see {@link TimeBeatFrameOptions.bpm}. */
export class TimeBeatFrame {
  readonly frameRate: number;

  private static idx<T>(arr: readonly T[], i: number): T {
    const v = arr[i];
    if (v === undefined) {
      throw new Error("TimeBeatFrame: internal error (index out of bounds)");
    }
    return v;
  }

  private readonly knots: ResolvedKnot[];
  private readonly fallbackBpm: number | undefined;
  private readonly beatAtKnot: number[];

  constructor(options: TimeBeatFrameOptions = {}) {
    this.frameRate = options.frameRate ?? 30;
    this.fallbackBpm = options.bpm;

    const raw = options.knots;
    if (raw !== undefined && raw.length > 0) {
      this.knots = TimeBeatFrame.normalizeKnots(raw);
      this.beatAtKnot = TimeBeatFrame.buildBeatAtKnots(this.knots);
    } else {
      this.knots = [];
      this.beatAtKnot = [];
    }
  }

  timeToFrame(timeSeconds: number): number {
    return timeSeconds * this.frameRate;
  }

  frameToTime(frame: number): number {
    return frame / this.frameRate;
  }

  timeToBeat(timeSeconds: number): number {
    if (this.knots.length === 0) {
      return this.timeToBeatFixedBpm(timeSeconds);
    }
    return this.beatAtTime(timeSeconds);
  }

  beatToTime(beat: number): number {
    if (this.knots.length === 0) {
      return this.beatToTimeFixedBpm(beat);
    }
    return this.timeAtBeat(beat);
  }

  frameToBeat(frame: number): number {
    return this.timeToBeat(this.frameToTime(frame));
  }

  beatToFrame(beat: number): number {
    return this.timeToFrame(this.beatToTime(beat));
  }

  atTime(timeSeconds: number): TimeBeatFrameCursor {
    return new TimeBeatFrameCursor(this, timeSeconds);
  }

  atBeat(beat: number): TimeBeatFrameCursor {
    return new TimeBeatFrameCursor(this, this.beatToTime(beat));
  }

  atFrame(frame: number): TimeBeatFrameCursor {
    return new TimeBeatFrameCursor(this, this.frameToTime(frame));
  }

  private timeToBeatFixedBpm(timeSeconds: number): number {
    const bpm = this.requireFallbackBpm();
    return (timeSeconds * bpm) / 60;
  }

  private beatToTimeFixedBpm(beat: number): number {
    const bpm = this.requireFallbackBpm();
    return (beat * 60) / bpm;
  }

  private requireFallbackBpm(): number {
    if (this.fallbackBpm === undefined || this.fallbackBpm <= 0) {
      throw new Error("TimeBeatFrame: positive bpm is required when there are no knots");
    }
    return this.fallbackBpm;
  }

  private beatAtTime(t: number): number {
    const k = this.knots;

    const k0 = TimeBeatFrame.idx(k, 0);
    if (t <= k0.time) {
      return TimeBeatFrame.integralSegment(t, 0, k0.time, k0.bpm, k0.bpm, "hold");
    }

    let i = 0;
    while (i < k.length - 1 && t > TimeBeatFrame.idx(k, i + 1).time) {
      i += 1;
    }

    if (i < k.length - 1 && t <= TimeBeatFrame.idx(k, i + 1).time) {
      const seg0 = TimeBeatFrame.idx(k, i);
      const seg1 = TimeBeatFrame.idx(k, i + 1);
      const t0 = seg0.time;
      const t1 = seg1.time;
      return (
        TimeBeatFrame.idx(this.beatAtKnot, i) +
        TimeBeatFrame.integralSegment(t, t0, t1, seg0.bpm, seg1.bpm, seg0.curveToNext)
      );
    }

    const last = TimeBeatFrame.idx(k, k.length - 1);
    return (
      TimeBeatFrame.idx(this.beatAtKnot, k.length - 1) +
      TimeBeatFrame.integralSegment(t, last.time, last.time + 1e15, last.bpm, last.bpm, "hold")
    );
  }

  private timeAtBeat(targetBeat: number): number {
    const k = this.knots;

    const k0 = TimeBeatFrame.idx(k, 0);
    if (targetBeat <= 0) {
      return TimeBeatFrame.invertIntegral(0, targetBeat, 0, k0.time, k0.bpm, k0.bpm, "hold");
    }

    if (targetBeat <= TimeBeatFrame.idx(this.beatAtKnot, 0)) {
      return TimeBeatFrame.invertIntegral(0, targetBeat, 0, k0.time, k0.bpm, k0.bpm, "hold");
    }

    for (let i = 0; i < k.length - 1; i++) {
      const bEnd = TimeBeatFrame.idx(this.beatAtKnot, i + 1);
      if (targetBeat <= bEnd) {
        const seg0 = TimeBeatFrame.idx(k, i);
        const seg1 = TimeBeatFrame.idx(k, i + 1);
        const t0 = seg0.time;
        const t1 = seg1.time;
        return TimeBeatFrame.invertIntegral(
          TimeBeatFrame.idx(this.beatAtKnot, i),
          targetBeat,
          t0,
          t1,
          seg0.bpm,
          seg1.bpm,
          seg0.curveToNext,
        );
      }
    }

    const last = TimeBeatFrame.idx(k, k.length - 1);
    const bLast = TimeBeatFrame.idx(this.beatAtKnot, k.length - 1);
    return TimeBeatFrame.invertIntegral(
      bLast,
      targetBeat,
      last.time,
      last.time + 1e15,
      last.bpm,
      last.bpm,
      "hold",
    );
  }

  private static normalizeKnots(knots: TempoKnot[]): ResolvedKnot[] {
    const sorted = [...knots].sort((a, b) => a.time - b.time);
    for (let i = 1; i < sorted.length; i++) {
      if (TimeBeatFrame.idx(sorted, i).time === TimeBeatFrame.idx(sorted, i - 1).time) {
        throw new Error("TimeBeatFrame: multiple knots at the same time are not allowed");
      }
    }
    for (const kn of sorted) {
      if (kn.bpm <= 0 || !Number.isFinite(kn.bpm)) {
        throw new Error("TimeBeatFrame: each knot's bpm must be a positive finite number");
      }
      if (kn.curveToNext !== "hold" && kn.curveToNext !== "linear") {
        throw new Error('TimeBeatFrame: curveToNext must be "hold" or "linear"');
      }
    }
    return sorted.map((kn) => ({
      time: kn.time,
      bpm: kn.bpm,
      curveToNext: kn.curveToNext,
    }));
  }

  private static buildBeatAtKnots(knots: ResolvedKnot[]): number[] {
    const n = knots.length;
    const out: number[] = Array.from({ length: n });
    let beat = 0;
    const k0 = TimeBeatFrame.idx(knots, 0);
    beat += TimeBeatFrame.integralSegment(k0.time, 0, k0.time, k0.bpm, k0.bpm, "hold");
    out[0] = beat;

    for (let i = 0; i < n - 1; i++) {
      const seg0 = TimeBeatFrame.idx(knots, i);
      const seg1 = TimeBeatFrame.idx(knots, i + 1);
      const t0 = seg0.time;
      const t1 = seg1.time;
      beat += TimeBeatFrame.integralSegment(t1, t0, t1, seg0.bpm, seg1.bpm, seg0.curveToNext);
      out[i + 1] = beat;
    }
    return out;
  }

  private static integralSegment(
    t: number,
    t0: number,
    t1: number,
    b0: number,
    b1: number,
    curve: KnotCurveToNext,
  ): number {
    const DT = t1 - t0;
    if (DT <= 0 || t <= t0) return 0;
    const te = Math.min(t, t1);
    const δ = te - t0;

    switch (curve) {
      case "hold":
        return (δ * b0) / 60;
      case "linear": {
        return (1 / 60) * (b0 * δ + ((b1 - b0) * δ * δ) / (2 * DT));
      }
      default: {
        const _: never = curve;
        return _;
      }
    }
  }

  private static invertIntegral(
    beatStart: number,
    targetBeat: number,
    t0: number,
    t1: number,
    b0: number,
    b1: number,
    curve: KnotCurveToNext,
  ): number {
    const deltaBeat = targetBeat - beatStart;
    const DT = t1 - t0;
    if (deltaBeat <= 0) return t0;

    switch (curve) {
      case "hold": {
        return t0 + (deltaBeat * 60) / b0;
      }
      case "linear": {
        const a = (b1 - b0) / (2 * DT);
        const b = b0;
        const c = -60 * deltaBeat;
        if (Math.abs(a) < 1e-18) {
          return t0 + (60 * deltaBeat) / b0;
        }
        const disc = b * b - 4 * a * c;
        if (disc < 0) return t1;
        const s = Math.sqrt(disc);
        const δ1 = (-b + s) / (2 * a);
        const δ2 = (-b - s) / (2 * a);
        const δ = δ1 >= 0 && δ1 <= DT ? δ1 : δ2 >= 0 && δ2 <= DT ? δ2 : Math.max(δ1, δ2);
        return t0 + Math.min(Math.max(δ, 0), DT);
      }
      default: {
        const _: never = curve;
        return _;
      }
    }
  }
}

/** Position on a {@link TimeBeatFrame} in seconds; `add*` returns a new instance. */
export class TimeBeatFrameCursor {
  constructor(
    private readonly tbf: TimeBeatFrame,
    private readonly timeSeconds: number,
  ) {}

  addTime(deltaSeconds: number): TimeBeatFrameCursor {
    return new TimeBeatFrameCursor(this.tbf, this.timeSeconds + deltaSeconds);
  }

  addBeat(deltaBeats: number): TimeBeatFrameCursor {
    const b = this.tbf.timeToBeat(this.timeSeconds) + deltaBeats;
    return new TimeBeatFrameCursor(this.tbf, this.tbf.beatToTime(b));
  }

  addFrame(deltaFrames: number): TimeBeatFrameCursor {
    return new TimeBeatFrameCursor(this.tbf, this.timeSeconds + deltaFrames / this.tbf.frameRate);
  }

  toTime(): number {
    return this.timeSeconds;
  }

  toBeat(): number {
    return this.tbf.timeToBeat(this.timeSeconds);
  }

  toFrame(): number {
    return this.tbf.timeToFrame(this.timeSeconds);
  }
}

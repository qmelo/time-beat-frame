export type TimeUnit = "beats" | "seconds";

export type Interpolation = "hold" | "linear";

export interface Point {
  time: number;
  value: number;
  interpolation: Interpolation;
}

export interface TempoAutomation {
  timeUnit: TimeUnit;
  points: Point[];
}

/**
 * {@link TimeBeatFrame} options. Default `frameRate` is 30.
 * Provide exactly one of `tempo` (constant) or `tempoAutomation`.
 * With automation, time before the first point uses that point's tempo (hold).
 */
export interface TimeBeatFrameOptions {
  frameRate?: number;
  tempo?: number;
  tempoAutomation?: TempoAutomation;
}

/** Resolved automation point in seconds. */
interface ResolvedPoint {
  time: number;
  value: number;
  interpolation: Interpolation;
}

/** Converts seconds, beats, and frames. Beats follow ∫(tempo/60)dt along automation when set; else constant {@link TimeBeatFrameOptions.tempo}. */
export class TimeBeatFrame {
  readonly frameRate: number;

  private static idx<T>(arr: readonly T[], i: number): T {
    const v = arr[i];
    if (v === undefined) {
      throw new Error("TimeBeatFrame: internal error (index out of bounds)");
    }
    return v;
  }

  private readonly points: ResolvedPoint[];
  private readonly fixedTempo: number | undefined;
  private readonly beatAtPoint: number[];

  constructor(options: TimeBeatFrameOptions = {}) {
    this.frameRate = options.frameRate ?? 30;

    const hasTempo = options.tempo !== undefined;
    const hasAutomation = options.tempoAutomation !== undefined;

    if (hasTempo === hasAutomation) {
      throw new Error("TimeBeatFrame: provide exactly one of tempo or tempoAutomation");
    }

    if (hasTempo) {
      const tempo = options.tempo!;
      if (tempo <= 0 || !Number.isFinite(tempo)) {
        throw new Error("TimeBeatFrame: tempo must be a positive finite number");
      }
      this.fixedTempo = tempo;
      this.points = [];
      this.beatAtPoint = [];
      return;
    }

    const automation = options.tempoAutomation!;
    if (automation.points.length === 0) {
      throw new Error("TimeBeatFrame: tempoAutomation.points must not be empty");
    }

    this.fixedTempo = undefined;
    this.points = TimeBeatFrame.normalizeAutomation(automation);
    this.beatAtPoint = TimeBeatFrame.buildBeatAtPoints(this.points);
  }

  timeToFrame(timeSeconds: number): number {
    return timeSeconds * this.frameRate;
  }

  frameToTime(frame: number): number {
    return frame / this.frameRate;
  }

  timeToBeat(timeSeconds: number): number {
    if (this.points.length === 0) {
      return this.timeToBeatFixedTempo(timeSeconds);
    }
    return this.beatAtTime(timeSeconds);
  }

  beatToTime(beat: number): number {
    if (this.points.length === 0) {
      return this.beatToTimeFixedTempo(beat);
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

  parse(expression: string): number {
    if (typeof expression !== "string") {
      throw new Error("TimeBeatFrame: expression must be a string");
    }

    const input = expression.trim();
    if (input.length === 0) {
      throw new Error("TimeBeatFrame: expression must not be empty");
    }

    const token = /([+-]?)(\d+(?:\.\d+)?|\.\d+)([msbf])/y;
    let cursor = this.atTime(0);
    let previousUnit: string | undefined;
    let index = 0;

    while (index < input.length) {
      const separator = index > 0 && /\s/.test(input[index]!);
      while (index < input.length && /\s/.test(input[index]!)) index += 1;
      token.lastIndex = index;
      const match = token.exec(input);
      if (match === null) {
        throw new Error(`TimeBeatFrame: invalid time expression: ${expression}`);
      }

      const sign = match[1] === "-" ? -1 : 1;
      const value = Number(match[2]) * sign;
      const unit = match[3];
      if (!Number.isFinite(value) || (index > 0 && match[1] === "" && !separator && !(previousUnit === "m" && unit === "s"))) {
        throw new Error(`TimeBeatFrame: invalid time expression: ${expression}`);
      }

      switch (unit) {
        case "m":
          cursor = cursor.addTime(value * 60);
          break;
        case "s":
          cursor = cursor.addTime(value);
          break;
        case "b":
          cursor = cursor.addBeat(value);
          break;
        case "f":
          cursor = cursor.addFrame(value);
          break;
        default:
          throw new Error(`TimeBeatFrame: invalid time expression: ${expression}`);
      }

      previousUnit = unit;
      index = token.lastIndex;
    }

    return cursor.toTime();
  }

  private timeToBeatFixedTempo(timeSeconds: number): number {
    return (timeSeconds * this.requireFixedTempo()) / 60;
  }

  private beatToTimeFixedTempo(beat: number): number {
    return (beat * 60) / this.requireFixedTempo();
  }

  private requireFixedTempo(): number {
    if (this.fixedTempo === undefined || this.fixedTempo <= 0) {
      throw new Error("TimeBeatFrame: positive tempo is required when there is no automation");
    }
    return this.fixedTempo;
  }

  private beatAtTime(t: number): number {
    const p = this.points;

    const p0 = TimeBeatFrame.idx(p, 0);
    if (t <= p0.time) {
      return TimeBeatFrame.integralSegment(t, 0, p0.time, p0.value, p0.value, "hold");
    }

    let i = 0;
    while (i < p.length - 1 && t > TimeBeatFrame.idx(p, i + 1).time) {
      i += 1;
    }

    if (i < p.length - 1 && t <= TimeBeatFrame.idx(p, i + 1).time) {
      const seg0 = TimeBeatFrame.idx(p, i);
      const seg1 = TimeBeatFrame.idx(p, i + 1);
      return (
        TimeBeatFrame.idx(this.beatAtPoint, i) +
        TimeBeatFrame.integralSegment(
          t,
          seg0.time,
          seg1.time,
          seg0.value,
          seg1.value,
          seg0.interpolation,
        )
      );
    }

    const last = TimeBeatFrame.idx(p, p.length - 1);
    return (
      TimeBeatFrame.idx(this.beatAtPoint, p.length - 1) +
      TimeBeatFrame.integralSegment(t, last.time, last.time + 1e15, last.value, last.value, "hold")
    );
  }

  private timeAtBeat(targetBeat: number): number {
    const p = this.points;

    const p0 = TimeBeatFrame.idx(p, 0);
    if (targetBeat <= 0) {
      return TimeBeatFrame.invertIntegral(0, targetBeat, 0, p0.time, p0.value, p0.value, "hold");
    }

    if (targetBeat <= TimeBeatFrame.idx(this.beatAtPoint, 0)) {
      return TimeBeatFrame.invertIntegral(0, targetBeat, 0, p0.time, p0.value, p0.value, "hold");
    }

    for (let i = 0; i < p.length - 1; i++) {
      const bEnd = TimeBeatFrame.idx(this.beatAtPoint, i + 1);
      if (targetBeat <= bEnd) {
        const seg0 = TimeBeatFrame.idx(p, i);
        const seg1 = TimeBeatFrame.idx(p, i + 1);
        return TimeBeatFrame.invertIntegral(
          TimeBeatFrame.idx(this.beatAtPoint, i),
          targetBeat,
          seg0.time,
          seg1.time,
          seg0.value,
          seg1.value,
          seg0.interpolation,
        );
      }
    }

    const last = TimeBeatFrame.idx(p, p.length - 1);
    const bLast = TimeBeatFrame.idx(this.beatAtPoint, p.length - 1);
    return TimeBeatFrame.invertIntegral(
      bLast,
      targetBeat,
      last.time,
      last.time + 1e15,
      last.value,
      last.value,
      "hold",
    );
  }

  private static normalizeAutomation(automation: TempoAutomation): ResolvedPoint[] {
    const { timeUnit, points } = automation;
    if (timeUnit !== "beats" && timeUnit !== "seconds") {
      throw new Error('TimeBeatFrame: timeUnit must be "beats" or "seconds"');
    }

    const sorted = [...points].sort((a, b) => a.time - b.time);
    for (let i = 1; i < sorted.length; i++) {
      if (TimeBeatFrame.idx(sorted, i).time === TimeBeatFrame.idx(sorted, i - 1).time) {
        throw new Error("TimeBeatFrame: multiple points at the same time are not allowed");
      }
    }
    for (const pt of sorted) {
      if (pt.value <= 0 || !Number.isFinite(pt.value)) {
        throw new Error("TimeBeatFrame: each point's value must be a positive finite number");
      }
      if (pt.interpolation !== "hold" && pt.interpolation !== "linear") {
        throw new Error('TimeBeatFrame: interpolation must be "hold" or "linear"');
      }
    }

    if (timeUnit === "seconds") {
      return sorted.map((pt) => ({
        time: pt.time,
        value: pt.value,
        interpolation: pt.interpolation,
      }));
    }

    return TimeBeatFrame.beatsToSecondsPoints(sorted);
  }

  /** Convert beat-domain points to second-domain points via ∫(60/tempo) db. */
  private static beatsToSecondsPoints(beatPoints: Point[]): ResolvedPoint[] {
    const n = beatPoints.length;
    const out: ResolvedPoint[] = Array.from({ length: n });
    const p0 = TimeBeatFrame.idx(beatPoints, 0);

    // From beat 0 to first point: hold first tempo
    let t = TimeBeatFrame.timeIntegralOverBeats(0, p0.time, p0.value, p0.value, "hold");
    out[0] = { time: t, value: p0.value, interpolation: p0.interpolation };

    for (let i = 0; i < n - 1; i++) {
      const seg0 = TimeBeatFrame.idx(beatPoints, i);
      const seg1 = TimeBeatFrame.idx(beatPoints, i + 1);
      t += TimeBeatFrame.timeIntegralOverBeats(
        seg0.time,
        seg1.time,
        seg0.value,
        seg1.value,
        seg0.interpolation,
      );
      out[i + 1] = { time: t, value: seg1.value, interpolation: seg1.interpolation };
    }

    return out;
  }

  /** Seconds elapsed from beat b0 to b1 under tempo ramp. */
  private static timeIntegralOverBeats(
    b0: number,
    b1: number,
    v0: number,
    v1: number,
    interpolation: Interpolation,
  ): number {
    const DB = b1 - b0;
    if (DB <= 0) return 0;

    switch (interpolation) {
      case "hold":
        return (60 * DB) / v0;
      case "linear": {
        if (Math.abs(v1 - v0) < 1e-18) {
          return (60 * DB) / v0;
        }
        // ∫_0^DB 60 / (v0 + (v1-v0)/DB * u) du = 60 * DB/(v1-v0) * ln(v1/v0)
        return ((60 * DB) / (v1 - v0)) * Math.log(v1 / v0);
      }
      default: {
        const _: never = interpolation;
        return _;
      }
    }
  }

  private static buildBeatAtPoints(points: ResolvedPoint[]): number[] {
    const n = points.length;
    const out: number[] = Array.from({ length: n });
    let beat = 0;
    const p0 = TimeBeatFrame.idx(points, 0);
    beat += TimeBeatFrame.integralSegment(p0.time, 0, p0.time, p0.value, p0.value, "hold");
    out[0] = beat;

    for (let i = 0; i < n - 1; i++) {
      const seg0 = TimeBeatFrame.idx(points, i);
      const seg1 = TimeBeatFrame.idx(points, i + 1);
      beat += TimeBeatFrame.integralSegment(
        seg1.time,
        seg0.time,
        seg1.time,
        seg0.value,
        seg1.value,
        seg0.interpolation,
      );
      out[i + 1] = beat;
    }
    return out;
  }

  private static integralSegment(
    t: number,
    t0: number,
    t1: number,
    v0: number,
    v1: number,
    interpolation: Interpolation,
  ): number {
    const DT = t1 - t0;
    if (DT <= 0 || t <= t0) return 0;
    const te = Math.min(t, t1);
    const δ = te - t0;

    switch (interpolation) {
      case "hold":
        return (δ * v0) / 60;
      case "linear": {
        return (1 / 60) * (v0 * δ + ((v1 - v0) * δ * δ) / (2 * DT));
      }
      default: {
        const _: never = interpolation;
        return _;
      }
    }
  }

  private static invertIntegral(
    beatStart: number,
    targetBeat: number,
    t0: number,
    t1: number,
    v0: number,
    v1: number,
    interpolation: Interpolation,
  ): number {
    const deltaBeat = targetBeat - beatStart;
    const DT = t1 - t0;
    if (deltaBeat <= 0) return t0;

    switch (interpolation) {
      case "hold": {
        return t0 + (deltaBeat * 60) / v0;
      }
      case "linear": {
        const a = (v1 - v0) / (2 * DT);
        const b = v0;
        const c = -60 * deltaBeat;
        if (Math.abs(a) < 1e-18) {
          return t0 + (60 * deltaBeat) / v0;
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
        const _: never = interpolation;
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

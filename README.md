# time-beat-frame

秒・拍・フレーム数を相互変換するTypeScriptライブラリです。

固定BPMのほか、時刻ごとのBPM変化にも対応します。

## Installation

```bash
npm i time-beat-frame
```

## Usage

固定BPM（`knots`なし）では`bpm`が必須です。既定のフレームレートは30fpsです。

```ts
import { TimeBeatFrame } from "time-beat-frame";

const tbf = new TimeBeatFrame({ bpm: 120, frameRate: 30 });

tbf.timeToBeat(2); // 秒 → 拍
tbf.beatToTime(4); // 拍 → 秒
tbf.timeToFrame(2); // 秒 → フレーム
```

時刻ごとにBPMを変える場合は`knots`を渡します。

```ts
const tbf = new TimeBeatFrame({
  knots: [
    { time: 0, bpm: 120, curveToNext: "hold" },
    { time: 4, bpm: 150, curveToNext: "hold" },
  ],
});

tbf.atTime(4).addBeat(1).toTime(); // 4秒地点から1拍進めた時間
```

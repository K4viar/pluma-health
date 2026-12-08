import { expect, test } from "bun:test";
import { frameDeltaSeconds, glide, stepGlide } from "./glide";

const rates = [24, 30, 48, 60, 90, 120, 144, 165, 240];

test("active animation time is identical at all display refresh rates", () => {
  for (const hz of rates) {
    let previous: number | null = null;
    let elapsed = 0;
    for (let frame = 0; frame <= hz * 5; frame++) {
      const now = (frame * 1000) / hz;
      elapsed += frameDeltaSeconds(previous, now);
      previous = now;
    }
    expect(elapsed).toBeCloseTo(5, 12);
  }
});

test("refresh switches and dropped frames preserve elapsed time; resume rebases it", () => {
  const times = [0, 16, 24, 274, 280];
  let elapsed = 0;
  let previous: number | null = null;
  for (const now of times) {
    elapsed += frameDeltaSeconds(previous, now);
    previous = now;
  }
  expect(elapsed).toBeCloseTo(0.28, 12);
  expect(frameDeltaSeconds(null, 20_000)).toBe(0);
  expect(frameDeltaSeconds(20_000, 20_010)).toBeCloseTo(0.01, 12);
});

test("critically damped interpolation is invariant to frame subdivision", () => {
  const whole = glide(0);
  whole.target = 1;
  stepGlide(whole, 0.5, 0.2);
  for (const hz of rates) {
    const split = glide(0);
    split.target = 1;
    const frames = Math.floor(hz / 2);
    for (let frame = 0; frame < frames; frame++) stepGlide(split, 1 / hz, 0.2);
    const remainder = 0.5 - frames / hz;
    if (remainder > 0) stepGlide(split, remainder, 0.2);
    expect(split.value).toBeCloseTo(whole.value, 12);
    expect(split.velocity).toBeCloseTo(whole.velocity, 12);
  }
});

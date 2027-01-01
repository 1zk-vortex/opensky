const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { Speech } = require("../app/speech");
const report = readFileSync(join(__dirname, "fixtures/daily-report.pcm"));

// A synthetic fan and a recorded computer voice. Each tick is one
// microphone block. No timer, sound device or speech service is involved.
function room(local, noise, rate = 16000) {
  const clips = [];
  const speech = new Speech(
    () => {},
    (audio) =>
      clips.push(Buffer.from(audio.split(",")[1], "base64").subarray(44)),
    undefined,
    rate,
  );
  if (local) speech.useLocalTranscription(async () => "make a report");
  const frames = rate / 50;
  let sample = 0;
  const push = (level, voice, offset = 0) => {
    const data = Buffer.alloc(frames * 2);
    for (let j = 0; j < frames; j++) {
      const k = offset + 2 * j;
      const word = voice && k < voice.length ? voice.readInt16LE(k) : 0;
      const value = word + noise(sample++ / rate) * level;
      data.writeInt16LE(
        Math.max(-32768, Math.min(32767, Math.round(value))),
        j * 2,
      );
    }
    speech.push(data);
  };
  for (let i = 0; i < 230; i++) push(900);
  clips.length = 0;
  const speak = () => {
    for (let i = 0; i < report.length; i += frames * 2) push(900, report, i);
  };
  return { clips, push, speak, speech };
}
const tone = (t) => Math.SQRT2 * Math.sin(2 * Math.PI * 200 * t);
const pulse = (i, period = 50, phase = 0) =>
  2250 - 1350 * Math.cos(2 * Math.PI * (i / period + phase));

test("changing room noise cannot hold a general request until the two-minute limit", () => {
  for (const local of [false, true])
    for (const period of [25, 50, 75])
      for (const phase of [0, 0.25, 0.5, 0.75]) {
        const r = room(local, tone);
        r.speak();
        for (let i = 1; i <= 85; i++) r.push(pulse(i, period, phase));
        assert.equal(
          r.clips.length,
          1,
          JSON.stringify({ local, period, phase }),
        );
        assert.ok(r.clips[0].length >= report.length);
        r.speech.reset();
      }
});

test("breathing fan noise alone does not start another request", () => {
  let seed = 3;
  const fan = () =>
    (((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1) *
    Math.sqrt(3);
  const drone = (t) =>
    Math.sin(2 * Math.PI * 137 * t) + Math.sin(2 * Math.PI * 311 * t);
  for (const background of [tone, drone, fan])
    for (const rate of [16000, 24000]) {
      const r = room(false, background, rate);
      for (let i = 0; i < 300; i++) r.push(pulse(i));
      assert.equal(r.clips.length, 0, background.name);
      assert.equal(r.speech.active, false, background.name);
    }
});
test("a speaker can pause over a rising fan and continue the same request", () => {
  for (const background of [
    tone,
    (t) => Math.sin(2 * Math.PI * 137 * t) + Math.sin(2 * Math.PI * 311 * t),
  ]) {
    const r = room(true, background);
    for (let i = 0; i < 4; i++) {
      r.speak();
      for (let j = 0; j < 25; j++) r.push(pulse(j));
      assert.equal(r.clips.length, 0);
    }
    for (let j = 1; j < 90; j++) r.push(pulse(j));
    assert.equal(r.clips.length, 1);
    assert.ok(r.clips[0].length >= report.length * 4);
    r.speech.reset();
  }
});

test("a repeating change of pitch does not hide the end of an instruction", () => {
  const motor = (t) =>
    1.4 *
    (Math.sin(300 * Math.PI * t) * Math.sin(2 * Math.PI * t) +
      Math.sin(780 * Math.PI * t) * Math.sin(4 * Math.PI * t));
  for (const local of [false, true]) {
    const r = room(local, motor);
    r.speak();
    for (let i = 0; i < 100; i++) r.push(pulse(i));
    assert.equal(r.clips.length, 1);
    assert.ok(r.clips[0].length >= report.length);
    r.speech.reset();
  }
});

test("a fan already pulsing at startup does not go to Whisper as a request", async () => {
  const reads = [];
  const speech = new Speech(
    () => {},
    () => {},
    undefined,
    16000,
  );
  speech.useLocalTranscription(async (audio) => {
    reads.push(audio);
    return "Stop";
  });
  for (let i = 0; i < 250; i++) {
    const data = Buffer.alloc(640);
    for (let j = 0; j < 320; j++)
      data.writeInt16LE(
        Math.round(pulse(i) * tone((320 * i + j) / 16000)),
        j * 2,
      );
    speech.push(data);
  }
  await new Promise(setImmediate);
  assert.equal(speech.active, false);
  assert.equal(reads.length, 0);
});

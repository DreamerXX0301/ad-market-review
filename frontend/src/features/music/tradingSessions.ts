// Each 32-bar arrangement has a quieter middle section. The chord voicings
// below are MIDI pitches, with a separate bass or thumb note in column one.
const changes = {
  opening: [
    [43, 54, 59, 62, 69],
    [45, 52, 57, 61, 66],
    [42, 52, 57, 61, 64],
    [35, 50, 54, 57, 62],
    [40, 50, 55, 59, 66],
    [45, 55, 59, 61, 66],
    [38, 54, 57, 61, 64],
    [38, 54, 57, 59, 64],
  ],
  focus: [
    [44, 55, 60, 63, 67],
    [43, 53, 58, 62, 65],
    [41, 51, 56, 60, 67],
    [46, 56, 60, 62, 67],
    [39, 55, 58, 62, 65],
    [36, 51, 55, 58, 62],
    [41, 51, 56, 60, 63],
    [34, 53, 56, 60, 62],
  ],
  close: [
    [48, 52, 55, 59, 64],
    [47, 50, 55, 59, 67],
    [45, 52, 55, 60, 64],
    [40, 47, 55, 59, 64],
    [41, 48, 57, 60, 67],
    [40, 48, 55, 60, 64],
    [38, 50, 57, 60, 65],
    [43, 50, 55, 59, 64],
  ],
};

type Voice = "bass" | "keys" | "pluck" | "pad" | "guitar";
const envelopes = {
  bass: [0.018, 0.51],
  keys: [0.023, 0.85],
  pluck: [0.006, 0.29],
  pad: [0.45, 1.85],
  guitar: [0.005, 0.67],
};

function instrument(voice: Voice, pitch: number, rate: number) {
  const [attack, decay] = envelopes[voice];
  const speed = (2 * Math.PI * 440 * 2 ** ((pitch - 69) / 12)) / rate;
  const frames = new Float32Array(Math.min(6, decay * 5) * rate);
  const release = Math.exp(-1 / (decay * rate));
  const damp = Math.exp(-5 / rate);
  let amplitude = 1,
    brightness = 1;
  for (let i = 0; i < frames.length; i++) {
    const angle = speed * i;
    let sound = Math.sin(angle);
    if (voice === "keys")
      sound =
        Math.sin(angle + 0.5 * brightness * Math.sin(2 * angle)) +
        0.26 * Math.sin(0.998 * angle);
    if (voice === "pad")
      sound =
        0.55 * sound +
        0.45 * Math.sin(1.003 * angle) +
        0.12 * Math.sin(2 * angle);
    if (voice === "guitar" || voice === "pluck")
      sound +=
        0.3 * Math.sin(angle * 2.0007) +
        brightness *
          (0.41 * Math.sin(angle * 3.002) +
            0.14 * Math.sin(angle * 5.009) +
            0.09 * Math.sin(angle * 7.018));
    if (voice === "bass") sound += 0.28 * Math.sin(2 * angle);
    frames[i] = sound * amplitude * Math.min(1, i / (attack * rate));
    amplitude *= release;
    brightness *= damp;
  }
  return frames;
}

export function renderSession(
  id: keyof typeof changes,
  mix: Float32Array,
  rate: number,
) {
  const beat = mix.length / 128;
  const sounds = new Map<string, Float32Array>();
  function note(
    at: number,
    voice: Voice,
    pitch: number,
    level: number,
    length: number,
  ) {
    const key = voice + pitch;
    if (!sounds.has(key)) sounds.set(key, instrument(voice, pitch, rate));
    const samples = sounds.get(key)!;
    const end = Math.min(samples.length, Math.floor(length * beat));
    const tail = Math.min(end * 0.45, rate * (voice === "pad" ? 0.72 : 0.065));
    let pos = Math.round(at * beat);
    for (let i = 0; i < end; i++) {
      mix[pos] += samples[i] * level * Math.min(1, (end - i) / tail);
      if (++pos === mix.length) pos = 0;
    }
  }
  const upbeat = id === "opening";
  for (let bar = 0; bar < 32; bar++) {
    const part = Math.floor(bar / 8);
    const bridge = part === 2;
    const phrase = bar % 8;
    const chord =
      changes[id][bridge ? [4, 2, 5, 3, 4, 1, 2, 7][phrase] : phrase];
    const start = bar * 4;
    if (id === "close") {
      const pattern =
        bar % 2 ? [0, 3, 2, 4, 1, 2, 3, 2] : [0, 2, 3, 2, 4, 3, 1, 2];
      for (let i = 0; i < pattern.length; i++) {
        if (phrase === 7 && i > 4) break;
        const string = pattern[i];
        note(
          start + i / 2 + (i % 2 ? 0.027 : 0),
          "guitar",
          chord[string],
          [0.45, 0.25, 0.19, 0.23, 0.33][string],
          string === 0 ? 3.8 : 2.4,
        );
      }
      if (part !== 0) {
        note(start, "pad", chord[2], 0.16, 4.5);
        note(start + 0.14, "pad", chord[3], 0.13, 4.35);
        if (bar % 2 === 0)
          note(start + 3.5, "guitar", chord[3] + 12, 0.13, 1.7);
      }
      continue;
    }
    const root = chord[0];
    note(start, "bass", root, 0.46, 1.48);
    if (!bridge) note(start + 1.53, "bass", root + 7, 0.24, 0.45);
    note(
      start + (upbeat ? 2.02 : 2.55),
      "bass",
      root + (upbeat ? 12 : 0),
      0.29,
      1.2,
    );
    if (upbeat) note(start + 3.45, "bass", root + 7, 0.23, 0.46);
    for (let i = 1; i <= 4; i++) {
      if (upbeat) {
        for (const offset of bridge ? [0, 2.5] : [0.51, 1.76, 2.52])
          note(
            start + offset + i * 0.012,
            "pluck",
            chord[i],
            0.135,
            offset === 1.76 ? 0.24 : 0.69,
          );
      } else {
        note(start + i * 0.022, "keys", chord[i], 0.19, 3.8);
        if (i < 4 && !bridge)
          note(start + 2.55 + i * 0.018, "keys", chord[i], 0.102, 1.6);
      }
    }
    if (upbeat && !bridge && phrase !== 7) {
      const hook = [
        [71, 69, 66],
        [69, 73, 76],
        [73, 69, 66],
        [62, 66, 69],
        [71, 67, 64],
        [69, 71, 73],
        [74, 69, 66],
      ][phrase];
      const rhythm = part === 1 ? [0.25, 1, 2.75] : [0, 1.26, 2.25];
      hook.forEach((pitch, i) =>
        note(start + rhythm[i], "keys", pitch, 0.19, i === 2 ? 1.35 : 0.83),
      );
    } else if (!upbeat && bar % 2 === 0) {
      note(start + 1.57, "keys", chord[2] + 12, 0.12, 2);
      note(start + 3.06, "keys", chord[1] + 12, 0.1, 1.6);
    }
  }
  // Early reflections on the instruments only. Keep the beat dry and soft.
  const dry = mix.slice();
  for (const delay of [0.067, 0.128, 0.219]) {
    let pos = mix.length - Math.round(delay * rate);
    for (let i = 0; i < mix.length; i++) {
      mix[i] += dry[pos] * (id === "close" ? 0.14 : 0.07);
      if (++pos === mix.length) pos = 0;
    }
  }
  if (id === "close") return;
  let seed = 49;
  const tau = 2 * Math.PI;
  for (let tick = 0; tick < 256; tick++) {
    if (tick >= 128 && tick < 144 && tick % 4 !== 0) continue;
    const offbeat = tick % 2 === 1;
    const kick = tick % 4 === 0 || (upbeat && tick % 16 === 11);
    const snare = tick % 4 === 2;
    const start = Math.round((tick / 2 + (offbeat ? 0.04 : 0)) * beat);
    let previous = 0;
    for (let i = 0; i < 0.26 * rate; i++) {
      const t = i / rate;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = seed / 2 ** 31 - 1;
      let sound =
        (noise - previous) * (offbeat ? 0.042 : 0.02) * Math.exp(-55 * t);
      previous = noise;
      if (kick)
        sound +=
          0.5 *
          Math.sin(tau * (52 * t - 2 * Math.exp(-33 * t))) *
          Math.exp(-18 * t);
      if (snare)
        sound +=
          (0.13 * noise + 0.11 * Math.sin(tau * 182 * t)) * Math.exp(-26 * t);
      mix[start + i] += sound * (upbeat ? 1 : 0.64) * Math.min(1, t * 280);
    }
  }
}

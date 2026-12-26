import { renderSession } from "./tradingSessions";
import type { Original } from "./music";

// Three original 16-bar pieces. Each row is bass + chord tones, in MIDI notes.
const scores = {
  sunset: [
    [41, 57, 60, 64, 67, 72],
    [40, 55, 59, 64, 67, 71],
    [38, 53, 57, 60, 64, 69],
    [43, 53, 59, 62, 69, 71],
    [36, 52, 59, 62, 67, 71],
    [45, 55, 59, 60, 64, 67],
    [38, 53, 57, 60, 64, 69],
    [43, 53, 57, 60, 62, 67],
  ],
  rain: [
    [38, 53, 57, 60, 64, 69],
    [34, 53, 57, 62, 65, 69],
    [41, 53, 57, 60, 64, 67],
    [36, 52, 55, 60, 62, 67],
    [43, 53, 58, 62, 65, 69],
    [38, 53, 57, 60, 64, 69],
    [34, 53, 57, 62, 65, 69],
    [36, 55, 58, 62, 65, 67],
  ],
  stars: [
    [39, 55, 58, 62, 65, 70],
    [46, 53, 58, 62, 65, 70],
    [36, 55, 58, 62, 63, 67],
    [44, 55, 58, 60, 63, 67],
    [41, 56, 60, 63, 67, 68],
    [39, 55, 58, 62, 65, 67],
    [44, 55, 58, 60, 63, 67],
    [46, 53, 56, 60, 65, 70],
  ],
};

const rate = 22050;
function wave(samples: Float32Array) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const tag = (start: number, text: string) => {
    for (let i = 0; i < text.length; i++)
      view.setUint8(start + i, text.charCodeAt(i));
  };
  tag(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, 2 * rate, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, buffer.byteLength - 44, true);
  // Keep perceived levels close across the set, with headroom for the attack.
  let peak = 0,
    energy = 0;
  for (let i = 0; i < samples.length; i++) {
    peak = Math.max(peak, Math.abs(samples[i]));
    energy += samples[i] ** 2;
  }
  const gain = Math.min(
    25000 / peak,
    3600 / Math.sqrt(energy / samples.length),
  );
  for (let i = 0; i < samples.length; i++)
    view.setInt16(44 + i * 2, Math.round(samples[i] * gain), true);
  return buffer;
}

// Render off the UI thread only after a play request. Notes and delay tails wrap
// into bar one so repeating the same recording does not cut off its final chord.
export function renderOriginal({ id, seconds }: Original) {
  const mix = new Float32Array(seconds * rate);
  if (id === "opening" || id === "focus" || id === "close") {
    renderSession(id, mix, rate);
    return wave(mix);
  }
  const beat = mix.length / 64;
  const rain = id === "rain";
  const stars = id === "stars";
  const samples = new Map<number, Float32Array>();
  function note(at: number, pitch: number, gain: number) {
    let sample = samples.get(pitch);
    if (!sample) {
      const bass = pitch < 48;
      const attack = bass ? 0.06 : rain ? 0.05 : stars ? 0.005 : 0.012;
      const decay = bass ? 1.15 : stars ? 0.62 : rain ? 1.36 : 0.8;
      const speed = 2 * Math.PI * 440 * 2 ** ((pitch - 69) / 12);
      sample = new Float32Array(5 * rate);
      const overtone = stars ? 4.008 : 3.002;
      for (let i = 0; i < sample.length; i++) {
        const t = i / rate;
        const p = t * speed;
        const envelope =
          Math.min(1, t / attack, 5 * (5 - t)) * Math.exp(-t / decay);
        const body = 0.68 * Math.sin(p) + 0.32 * Math.sin(1.002 * p);
        const strike =
          0.26 * Math.sin(2.001 * p) +
          (stars ? 0.48 : 0.11) * Math.sin(overtone * p);
        sample[i] =
          envelope * (body + strike * Math.exp(-t * (stars ? 2.4 : 4)));
      }
      samples.set(pitch, sample);
    }
    let pos = Math.round(beat * at) % mix.length;
    for (let i = 0; i < sample.length; i++) {
      mix[pos] += gain * sample[i];
      if (++pos === mix.length) pos = 0;
    }
  }
  for (let bar = 0; bar < 16; bar++) {
    const chord = scores[id][bar % 8];
    const start = bar * 4;
    note(start, chord[0], stars ? 0.29 : 0.38);
    for (let i = 1; i <= 4; i++)
      note(start + (stars ? i * 0.5 : i * 0.037), chord[i], 0.24);
    if (id === "sunset") {
      note(start + 1.66, chord[2], 0.17);
      note(start + 2.57, chord[0] + 12, 0.25);
      note(start + 2.6, chord[3], 0.22);
    }
    if (bar % 4 === 3) {
      note(start + 0.05, chord[4], 0.32);
      continue;
    }
    const tone = (bar < 8 ? [3, 4, 2] : [2, 3, 4])[bar % 4];
    note(start + (rain ? 1.5 : 0.54), chord[tone] + 12, stars ? 0.21 : 0.26);
    note(start + 2, chord[5], 0.25);
    if (!rain || bar % 2 === 0) note(start + 3.04, chord[tone - 1] + 12, 0.18);
    if (stars) note(start + 3.52, chord[2] + 12, 0.13);
    if (bar >= 8 && !rain) note(start + 1.33, chord[3] + 12, 0.13);
  }
  const dry = mix.slice();
  for (const [delay, level] of [
    [0.094, 0.11],
    [0.173, 0.07],
    [(seconds / 64) * 0.75, 0.15],
    [(seconds / 64) * 1.5, 0.08],
  ]) {
    let pos = mix.length - Math.round(delay * rate);
    for (let i = 0; i < mix.length; i++) {
      mix[i] += dry[pos] * level;
      if (++pos === mix.length) pos = 0;
    }
  }
  // Seed the rain and brushed backbeat for a stable texture at each repeat.
  let seed = 71;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 31 - 1;
  }
  if (rain) {
    let noise = 0;
    for (let i = 0; i < mix.length; i++) {
      noise = 0.86 * noise + 0.14 * random();
      mix[i] +=
        noise *
        (0.074 + 0.017 * Math.sin(i / rate)) *
        Math.min(1, i / 800, (mix.length - i) / 800);
    }
  } else if (!stars) {
    for (let tick = 0; tick < 64; tick++) {
      const start = Math.round((tick + (tick % 2 ? 0.026 : 0)) * beat);
      let previous = 0;
      for (let i = 0; i < rate * 0.24; i++) {
        const t = i / rate;
        const noise = random();
        const sound =
          tick % 2
            ? 0.03 * (noise - previous) * Math.exp(-t * 28)
            : 0.14 *
              Math.sin(2 * Math.PI * (55 * t - 1.7 * Math.exp(-30 * t))) *
              Math.exp(-t * 21);
        mix[start + i] += sound * Math.min(1, t * 220);
        previous = noise;
      }
    }
  }
  return wave(mix);
}

import { renderOriginal } from "./ambient";
import type { Original } from "./music";

self.onmessage = ({ data }: MessageEvent<Original>) => {
  const wav = renderOriginal(data);
  self.postMessage(wav, { transfer: [wav] });
};

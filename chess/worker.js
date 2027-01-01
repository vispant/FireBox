import { search } from "./engine.js";

self.onmessage = (e) => {
  const { id, fen, options } = e.data;
  self.postMessage({ id, result: search(fen, options) });
};

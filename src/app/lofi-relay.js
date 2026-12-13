import { Channel } from "@tauri-apps/api/core";
import { invoke } from "./tauri.js";

const MIME = "audio/mpeg";
const KEEP_SEC = 30;

let lastToken = Date.now();

export const relaySupported = () => !!window.MediaSource?.isTypeSupported?.(MIME)
  && typeof window.HTMLMediaElement.prototype.captureStream === "function";

export function openRelay(station, audio, onEnd) {
  const media = new window.MediaSource();
  const url = URL.createObjectURL(media);
  const token = ++lastToken;
  const queue = [];
  let buffer = null;
  let closed = false;

  const stopRelay = () => { invoke("lofi_relay_stop", { token }).catch(() => {}); };
  const end = () => {
    if (closed) return;
    close();
    onEnd();
  };
  const pump = () => {
    if (closed || !buffer || buffer.updating) return;
    try {
      const old = audio.currentTime - KEEP_SEC;
      if (buffer.buffered.length && buffer.buffered.start(0) < old - KEEP_SEC) buffer.remove(0, old);
      else if (queue.length) buffer.appendBuffer(queue.shift());
    } catch (_) {
      end();
    }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    queue.length = 0;
    URL.revokeObjectURL(url);
    stopRelay();
  };

  media.addEventListener("sourceopen", () => {
    if (closed) return;
    buffer = media.addSourceBuffer(MIME);
    buffer.addEventListener("updateend", pump);
    pump();
  }, { once: true });

  const channel = new Channel();
  channel.onmessage = chunk => {
    if (closed) return stopRelay();
    queue.push(chunk);
    pump();
  };
  invoke("lofi_relay", { station, token, onChunk: channel }).then(end, end);

  return { url, close };
}


import { state } from "./state.js";
import { apiPost } from "./api.js";
import { onUpdateSignal } from "./settings.js";

const PING_INTERVAL_MS = 60_000;

export async function pingPresence() {
  if (!state.token) return;
  try { onUpdateSignal((await apiPost("/presence/ping", {})).latest); } catch (_) { }
}

pingPresence();
setInterval(pingPresence, PING_INTERVAL_MS);

// Что участник сейчас делает с отчётом у себя (скачивание с Nyaa, загрузка файла и т.п.):
// сервер держит это ~45 с, поэтому пока операция идёт, клиент напоминает о ней раз в 15 с.
import { apiPost } from "./api.js";

export function liveStart(publicId, kind, label = "", id = "") {
  if (!publicId) return { update() { }, end() { } };
  let cur = { label, fraction: null };
  let sentAt = 0;
  let ended = false;
  const send = () => {
    if (ended) return;
    sentAt = Date.now();
    apiPost(`/report/${publicId}/live`, { kind, id, label: cur.label, fraction: cur.fraction }).catch(() => { });
  };
  const beat = setInterval(send, 15000);
  send();
  return {
    update(label, fraction = null) {
      cur = { label: label ?? cur.label, fraction };
      if (Date.now() - sentAt > 4000) send();
    },
    end() {
      if (ended) return;
      ended = true;
      clearInterval(beat);
      apiPost(`/report/${publicId}/live`, { kind, id, end: true }).catch(() => { });
    },
  };
}

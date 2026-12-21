export function productionNow({ hasVideo, hasFinal, pipeLeft = "", hasPipeline = true, released = false, canAssemble = false, canPost = false, rejected = null }) {
  if (released) return null;
  if (pipeLeft) {
    return { tone: "wait", title: "Ожидаем команду", sub: `${pipeLeft[0].toUpperCase()}${pipeLeft.slice(1)}. Видео и сборка начнутся, когда сдадут все.`, label: "К пайплайну", act: { jump: ".rd-pipe" } };
  }
  if (!hasVideo) {
    return hasPipeline
      ? { tone: "go", title: "Команда сдала, нужно видео", sub: "Добавьте исходник или скачайте его на сервер, и можно собирать финал.", label: "Добавить видео", act: { click: "#report-file-add" } }
      : { tone: "wait", title: "Нет видео", sub: "Пока видео нет, сборка финала не начнётся.", label: "Добавить видео", act: { click: "#report-file-add" } };
  }
  if (!hasPipeline && !hasFinal) return null;
  if (!hasFinal) {
    return canAssemble ? { tone: "go", title: "Можно собирать финал", sub: hasPipeline ? "Видео прикреплено, пайплайн пройден." : "Видео прикреплено, пайплайн не задан.", label: "Собрать финал", act: { click: "#report-assemble" } } : null;
  }
  if (rejected) {
    const sub = rejected.note ? `${rejected.by ? `${rejected.by}: ` : ""}${rejected.note}` : rejected.by ? `Отклонил(а) ${rejected.by}.` : "";
    if (rejected.finalChanged) return { tone: "go", rejected: true, title: "Финал обновлён, повторите заявку", sub: sub && `Прошлую отклонили. ${sub}`, label: "Повторить заявку", act: { click: "[data-rd-pub-new]" } };
    return { tone: "wait", rejected: true, title: "Заявку на заливку отклонили", sub, label: "Собрать заново", act: canAssemble ? { click: "#report-assemble" } : null };
  }
  return canPost ? { tone: "go", title: "Финал готов, можно делать пост", sub: "", label: "Пост в канал", act: { click: "#report-post" } } : null;
}

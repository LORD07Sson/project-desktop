export function productionNow({ hasVideo, hasFinal, pipeLeft = "", hasPipeline = true, released = false, canAssemble = false, canPost = false }) {
  if (released) return null;
  if (pipeLeft) {
    return { tone: "wait", title: "Сейчас ждём озвучку", sub: `${pipeLeft[0].toUpperCase()}${pipeLeft.slice(1)}. Видео и сборка начнутся, когда сдадут все.`, label: "К пайплайну", act: { jump: ".rd-pipe" } };
  }
  if (!hasVideo) {
    return hasPipeline
      ? { tone: "go", title: "Озвучка собрана, нужно видео", sub: "Добавьте исходник или скачайте его на сервер, и можно собирать финал.", label: "Добавить видео", act: { click: "#report-file-add" } }
      : { tone: "wait", title: "Сейчас блокирует: нет видео", sub: "Пока видео нет, сборка финала не начнётся.", label: "Добавить видео", act: { click: "#report-file-add" } };
  }
  if (!hasPipeline && !hasFinal) return null;
  if (!hasFinal) {
    return canAssemble ? { tone: "go", title: "Можно собирать финал", sub: hasPipeline ? "Видео прикреплено, пайплайн пройден." : "Видео прикреплено, пайплайн не задан.", label: "Собрать финал", act: { click: "#report-assemble" } } : null;
  }
  return canPost ? { tone: "go", title: "Финал готов, можно готовить пост", sub: "", label: "Пост в канал", act: { click: "#report-post" } } : null;
}

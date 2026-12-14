export function plainEpisodes(t) {
  return Array.from({ length: t.total }, (_, i) => ({ n: i + 1, ok: i < t.done }));
}

export function adaptDetails(t, raw, names = {}) {
  const d = raw.details || {}, votes = raw.votes_by_role || {};
  const eps = (raw.episodes || []).map((e, i, all) => {
    const m = String(e.label || "").match(/(\d+)\D*$/);
    return { n: m ? +m[1] : all.length - i, ok: e.total > 0 && e.completed >= e.total };
  }).sort((a, b) => a.n - b.n);
  return {
    ...t,
    eps: eps.length ? eps : plainEpisodes(t),
    orig: d.name_original, studio: d.studio || t.studio, director: d.director, author: d.author, genres: d.genres || [], rating: d.rating_label, score: d.score,
    desc: d.description, next: d.next_episode_at, nextN: d.next_episode,
    art: names.art,
    heroes: (raw.characters || []).slice(0, 8).map(c => ({ n: c.name, i: names.image ? names.image(c.image_url) : c.image_url, r: c.role, va: typeof c.voiced_by === "string" ? c.voiced_by : c.voiced_by?.name })),
    want: { dub: votes.dub_names || [], sound: votes.sound_names || [], subs: votes.subs_names || [] },
    crew: raw.crew || [],
  };
}

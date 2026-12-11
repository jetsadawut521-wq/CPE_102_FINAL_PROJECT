import { cleanSongTitle, normalizeLine, trackNameVariants } from "./highlight-analysis";
import type { VideoItem } from "./youtube";

const CLIP_SUFFIX = /\b(?:dance|live)\s+performance(?:\s+(?:stage|video))?\b|\b(?:performance stage|stage mix|music video|dance rehearsal|dance tutorial|mirror version|fancam|mirrored?)\b|\b\d{3,4}p\b/gi;
const clean = (value: string) => cleanSongTitle(value.replace(CLIP_SUFFIX, " "));
const containsPhrase = (value: string, phrase: string) => Boolean(phrase) && ` ${value} `.includes(` ${phrase} `);

export function practiceSong(video: VideoItem) {
  const title = video.title.normalize("NFKC").replace(/^\s*\[[^\]]+\]\s*/, "").trim();
  const quoted = /(?:^|[\s-])(?:'(.+?)'(?=\s|[|:.,!?-]|$)|‘([^’]+)’|“([^”]+)”|"([^"]+)")/.exec(title);
  const parts = title.split(/\s+\|\s*/)[0].split(/\s+[-–—]\s+/);
  const beforeQuote = quoted ? title.slice(0, quoted.index) : "";
  const channel = normalizeLine(video.channel);
  const trackFirst = parts.length > 1 && !!channel && normalizeLine(clean(parts[1])) === normalizeLine(clean(video.channel));
  const artist = clean(beforeQuote || (parts.length > 1 ? parts[trackFirst ? 1 : 0] : ""));
  const rawSong = (quoted?.[1] ?? quoted?.[2] ?? quoted?.[3] ?? quoted?.[4] ?? (parts.length > 1 && !trackFirst ? parts[1] : parts[0]))
    .split(/\s+[|/]\s+/)[0].replace(CLIP_SUFFIX, " ");
  const primary = clean(rawSong);
  const names = [...new Set([normalizeLine(primary), ...trackNameVariants(rawSong, artist).map((name) => normalizeLine(clean(name)))])].filter(Boolean);
  const subtitledNames = [rawSong];
  if (!quoted && parts.length > 1 && !trackFirst && normalizeLine(artist) !== channel) subtitledNames.push(parts[0]);
  return { artist, primary, names, title: normalizeLine(clean(title)), titleWithAliases: normalizeLine(title),
    subtitledNames: subtitledNames.filter((name) => /\([^)]+\)/.test(name)).map(normalizeLine), channel,
    hasQuotedSong: !!quoted && !/\s+[|/]\s+/.test(quoted[0]) };
}

export function isSamePracticeSong(a: ReturnType<typeof practiceSong>, b: ReturnType<typeof practiceSong>) {
  const artistA = normalizeLine(a.artist);
  const artistB = normalizeLine(b.artist);
  if (artistA && artistB && artistA !== artistB && artistA === a.channel && artistB === b.channel) return false;
  const sameArtist = [b.title, b.channel, artistB].some((text) => containsPhrase(text, artistA)) ||
    [a.title, a.channel].some((text) => containsPhrase(text, artistB));
  if (a.names.some((name) => b.names.includes(name)) && (sameArtist || !artistA || !artistB)) return true;
  // A tutorial can omit the artist while still spelling out the complete title and subtitle.
  const includesSubtitle = (song: ReturnType<typeof practiceSong>, title: string) =>
    song.subtitledNames.some((name) => name.split(" ").length >= 3 && containsPhrase(title, name));
  if (includesSubtitle(a, b.titleWithAliases) || includesSubtitle(b, a.titleWithAliases)) return true;
  if (!sameArtist || (a.hasQuotedSong && b.hasQuotedSong)) return false;
  // Cover titles may put the song first or add tutorial text around it.
  const nameA = normalizeLine(a.primary);
  const nameB = normalizeLine(b.primary);
  return (nameA !== artistB && containsPhrase(b.title, nameA)) ||
    (nameB !== artistA && containsPhrase(a.title, nameB)) ||
    (nameA === artistB && nameB === artistA);
}

export function groupPracticeRecommendations(current: VideoItem, candidates: VideoItem[]) {
  const song = practiceSong(current);
  const seen = new Set([current.id]);
  const sameSong: VideoItem[] = [];
  const otherTracks: VideoItem[] = [];
  for (const video of candidates) {
    if (seen.has(video.id)) continue;
    seen.add(video.id);
    (isSamePracticeSong(song, practiceSong(video)) ? sameSong : otherTracks).push(video);
  }
  return { sameSong, otherTracks };
}

export function pickOtherTrackClips(matches: VideoItem[]) {
  const picks: VideoItem[] = [];
  const pickedSongs: ReturnType<typeof practiceSong>[] = [];
  for (const video of matches) {
    if (video.category !== "follow" && video.category !== "tutorial" &&
        !/\b(?:dance|choreography|music video|official mv|m\/v)\b|เต้น|안무/i.test(video.title)) continue;
    const song = practiceSong(video);
    if (pickedSongs.some((picked) => isSamePracticeSong(picked, song))) continue;
    picks.push(video);
    pickedSongs.push(song);
    if (picks.length === 4) break;
  }
  return picks;
}

function clipKind(title: string) {
  if (/dance cover|คัฟเวอร์|커버댄스/i.test(title)) return "cover";
  if (/mirrored?|mirror version/i.test(title)) return "mirror";
  if (/dance practice|ซ้อมเต้น|안무\s*연습/i.test(title)) return "practice";
  if (/performance|live stage|stage mix/i.test(title)) return "performance";
  if (/music video|\bm\/?v\b/i.test(title)) return "music";
  return "other";
}

export function pickSameSongClips(current: VideoItem, matches: VideoItem[]) {
  const { artist, channel } = practiceSong(current);
  const originalUploader = (video: VideoItem) => {
    const uploader = normalizeLine(video.channel);
    return Boolean(uploader) && (uploader === channel || uploader === normalizeLine(artist));
  };
  const ordered = matches.filter((video) => !/\b(?:behind(?: the scenes)?|reaction)\b/i.test(video.title))
    .sort((a, b) => Number(originalUploader(b)) - Number(originalUploader(a)));
  const uniqueKinds = new Map<string, VideoItem>();
  for (const video of ordered) {
    const kind = clipKind(video.title);
    if (!uniqueKinds.has(kind)) uniqueKinds.set(kind, video);
  }
  const picks = [...uniqueKinds.values()];
  const pickedIds = new Set(picks.map((video) => video.id));
  return [...picks, ...ordered.filter((video) => !pickedIds.has(video.id))].slice(0, 4);
}

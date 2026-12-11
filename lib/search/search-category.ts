import type { PracticeVideoType } from "../youtube";

export type VideoCategory = "follow" | "tutorial" | "other";

// Tutorial takes precedence over mirrored/slow/practice: tutorials often include those words too.
const TUTORIAL = /tutorial|สอนเต้น|สอนท่า|วิธีเต้น|ฝึกเต้นทีละ|step[\s-]*by[\s-]*step|breakdown|how\s+to\s+(?:dance|learn)|learn\s+(?:the\s+)?(?:dance|choreo(?:graphy)?)|안무\s*설명|춤\s*강좌/i;
const WORKOUT = /workout|aerobic|zumba|fitness|cardio|exercise|ซุมบ้า|แอโรบิก|ออกกำลังกาย/i;
const FOLLOW = /dance[\s_-]*practice|dance[\s_-]*cover|dance[\s_-]*along|choreo(?:graphy)?|mirrored|dance[\s_-]*performance|performance[\s_-]*video|เต้นตาม|เต้นคัฟเวอร์|ซ้อมเต้น|안무\s*영상/i;

const PRACTICE = /\bdance[\s_-]*(?:practice|cover|along)\b|\bchoreo(?:graphy)?\b|\bmirrored\b|ซ้อมเต้น|ฝึกเต้น|เต้นตาม|เต้นคัฟเวอร์|แกะท่า|안무\s*(?:연습|영상)|연습\s*영상/i;
const REHEARSAL = /\b(?:dance|choreography)[\s_-]*(?:practice|rehearsal|along)\b|ซ้อมเต้น|ฝึกเต้น|เต้นตาม|แกะท่า|안무\s*연습|연습\s*영상/i;
const STAGE = /\b(?:dance performance|performance (?:stage|video)|live (?:stage|performance)|comeback (?:stage|special)|stage mix|fancam|inkigayo|music bank|m\s*countdown|music core|show champion)\b|인기가요|뮤직뱅크|엠카운트다운|무대|직캠|เวที/i;
const MUSIC_VIDEO = /\b(?:music video|m\s*\/?\s*v)\b|뮤직비디오|มิวสิกวิดีโอ/i;
const VERIFIED_REHEARSALS = new Set(["WhHEQ-W3x5Y", "Z-pAsnR3lsM"]);

export function isPracticeVideo(title: string, tags: string[] = [], description = ""): boolean {
  const name = title.normalize("NFKC");
  if (TUTORIAL.test(name)) return true;
  if (WORKOUT.test(name)) return false;
  if (PRACTICE.test(name)) return true;
  if (FOLLOW.test(name) || /\b(?:official\s+mv|music\s+video|m\s*\/\s*v|reaction)\b/i.test(name)) return false;
  const metadata = `${tags.join(" ")} ${description.split(/\r?\n/).slice(0, 2).join(" ").slice(0, 300)}`;
  return !WORKOUT.test(metadata) && (TUTORIAL.test(metadata) || PRACTICE.test(metadata));
}

export function practiceVideoType(title: string, videoId?: string): PracticeVideoType | undefined {
  const name = title.normalize("NFKC");
  if (WORKOUT.test(name) || /\b(?:reaction|teaser|trailer|behind the scenes)\b|รีแอค/i.test(name)) return;
  if (videoId && VERIFIED_REHEARSALS.has(videoId)) return "practice";
  if (STAGE.test(name)) return "performance";
  if (MUSIC_VIDEO.test(name)) return "music";
  if (REHEARSAL.test(name) || TUTORIAL.test(name)) return "practice";
}

export function classifyVideo(title: string, tags: string[] = [], description = ""): VideoCategory {
  const name = title.normalize("NFKC");
  if (TUTORIAL.test(name)) return "tutorial";
  if (WORKOUT.test(name)) return "other";
  if (FOLLOW.test(name) || PRACTICE.test(name)) return "follow";
  // A clear title wins over promotional tags or links to other video types in the description.
  const metadata = `${tags.join(" ")} ${description.split(/\r?\n/).slice(0, 2).join(" ").slice(0, 300)}`;
  if (TUTORIAL.test(metadata)) return "tutorial";
  if (WORKOUT.test(metadata)) return "other";
  if (FOLLOW.test(metadata)) return "follow";
  return "other";
}

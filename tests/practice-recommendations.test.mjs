import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = ts.transpileModule(fs.readFileSync(new URL("../lib/practice-recommendations.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2017 },
}).outputText.replace('"./highlight-analysis"', JSON.stringify(new URL("../lib/highlight-analysis.ts", import.meta.url).href));
const { groupPracticeRecommendations, pickOtherTrackClips } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const video = (id, title, channel) => ({ id, title, channel, durationSec: 130, thumbnail: "" });

test("covers and tutorials for the current song stay out of Try Another Track", () => {
  const current = video("original", "ILLIT (아일릿) ‘Cherish (My Love)’ Dance Practice", "ILLIT");
  const versions = [
    video("mirror", '" ILLIT / Cherish " Dance Mirrored', "Nana Kpop Dance CH"),
    video("tutorial", "How difficult is: CHERISH (MY LOVE) dance?", "Ploopy678"),
    video("cover", "Cherish (My Love) - ILLIT | Dance Cover", "Akainote"),
    video("outside", "💝 Cherish (My Love) - ILLIT | Dance in Public", "Akainote"),
    video("short-title", "Cherish Dance Tutorial", "Dance channel"),
  ];
  const different = [
    video("magnetic", "Magnetic - ILLIT | Dance Cover", "Akainote"),
    video("lucky", "ILLIT (아일릿) 'Lucky Girl Syndrome' Dance Practice", "ILLIT"),
    video("ditto", "NewJeans (뉴진스) 'Ditto' Dance Practice", "NewJeans"),
  ];
  const groups = groupPracticeRecommendations(current, [current, ...versions, ...different]);
  assert.deepEqual(groups.sameSong, versions);
  assert.deepEqual(pickOtherTrackClips(groups.otherTracks), different);
  assert.deepEqual(groupPracticeRecommendations(versions[2], [versions[1], ...different]).otherTracks, different);
});

test("alternate track cards show one video per song and distinguish similarly named songs", () => {
  const love = video("love", "Artist A 'Love' Dance Practice", "Artist A");
  const loveCover = video("cover", "Love - Artist A | Dance Cover", "Dance channel");
  const loveStory = video("love-story", "Artist A 'Love Story' Dance Practice", "Artist A");
  const homonym = video("different-love", "Artist B 'Love' Dance Practice", "Artist B");
  assert.deepEqual(pickOtherTrackClips([love, loveCover, loveStory, homonym]), [love, loveStory, homonym]);
});

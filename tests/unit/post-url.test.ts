/* つぶやきの URL の判定（lib/post-url.ts）。DB の public.contains_url（0041）と同じ形か・同じ例を通すかも見る */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { containsUrl, POST_URL_PATTERN } from "../../lib/post-url.ts";

const sql = (path: string) => readFileSync(new URL(`../../supabase/${path}`, import.meta.url), "utf8");

/** 試験の SQL の「-- 載せられない」「-- 載せられる」の array[...] の中の文字 */
function sqlCases(name: string): string[] {
  const m = new RegExp(`-- ${name}\\r?\\n[^\\[]*array\\[([\\s\\S]*?)\\n\\s*\\]`).exec(sql("tests/32_held_mail_post_url.sql"));
  assert.ok(m, `32_held_mail_post_url.sql に「${name}」の一覧がありません`);
  return [...m[1]!.matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1]!.replaceAll("''", "'"));
}

const NG = sqlCases("載せられない");
const OK = sqlCases("載せられる");

test("例は、DB の試験と同じ物を使う（どちらも10件以上）", () => {
  assert.ok(NG.length >= 10 && OK.length >= 10, `${NG.length} / ${OK.length}`);
});

for (const s of NG) test(`URL とみなす: ${s}`, () => assert.equal(containsUrl(s), true));
for (const s of OK) test(`URL とみなさない: ${s}`, () => assert.equal(containsUrl(s), false));

test("見えない文字を挟んでも、URL とみなす", () => {
  assert.equal(containsUrl("exam\u200bple.c\u200dom"), true);
  assert.equal(containsUrl("\ufeffhttps\u2060://a"), true);
});

test("改行をまたいだ文・空の文", () => {
  assert.equal(containsUrl("新作です\nくわしくは\nexample.com/abc\nまで"), true);
  assert.equal(containsUrl("おはよう。\n3.5cm の花です"), false);
  assert.equal(containsUrl(""), false);
});

test("DB の contains_url と同じ形（正規表現が1文字も違わない）", () => {
  const body = /function public\.contains_url[\s\S]*?as \$\$([\s\S]*?)\$\$;/.exec(sql("migrations/20261226000041_held_mail_post_url.sql"))?.[1] ?? "";
  const re = /~ \(([\s\S]*)\)\s*;?\s*$/.exec(body)?.[1] ?? "";
  const joined = [...re.matchAll(/'([^']*)'/g)].map((x) => x[1]).join("");
  assert.equal(joined, POST_URL_PATTERN);
});

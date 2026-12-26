/* つぶやき（posts の本文）に URL が入っているかの判定。画面（PostComposer・MyPostItem）と server action（lib/post-input.ts）で使う。
   最後の砦は DB の public.contains_url（supabase/migrations/20261226000041）で、正規表現は1文字も違わない物を両方に置く
   （tests/unit/post-url.test.ts が照らし、同じ例を通す。変えるときは新しい migration と一緒に変える）。
   ・https:// などのほか、裸のドメイン（example.com・lin.ee/xxx）も URL とみなす。メールアドレスもドメインを含むので当たる
   ・「3.5cm」「No.1」「え...」は通す。末尾の一覧は、日本語の文でふつうに出ない物だけ
   ・me・to・be のように英単語と紛れる末尾は、後ろに「/文字」が続くときだけ当てる
   node:test と画面の両方から読めるよう、import は持たない。 */

export const POST_URL_ERROR = "つぶやきにURLは載せられません。URLを消してから投稿してください。";

/** 見えない文字（間に挟んで判定をすり抜けるのを防ぐ） */
const INVISIBLE = /[\u00ad\u200b-\u200f\u2060\ufeff]/g;

/** NFKC で半角に寄せ、小文字にした文に当てる */
export const POST_URL_PATTERN = [
  "[a-z]{2,}\\s*:\\s*/\\s*/",
  "|hxxp",
  "|(^|[^a-z0-9])www\\.[a-z0-9-]+\\.[a-z]",
  "|[a-z][0-9-]*\\.(com|net|org|jp|info|biz|io|co|tv|cc|xyz|site|online|shop|store|app|dev|link|website|tokyo|asia|cn|kr|tw|ru|uk|ly|gl|gg|gd|ee|icu)(?![a-z0-9])",
  "|[0-9]{3}\\.(com|net|org|jp)(?![a-z0-9])",
  "|[ぁ-んァ-ヶー一-龠]\\.(com|net|org|jp)(?![a-z0-9])",
  "|[a-z][0-9-]*\\.(me|to|be|in|us|it|la|de|fr|eu|ai|sh|one|love|life|work|live|fun|art|top|pro|space|club|page|blog|chat|fans|cam|bio|click|cloud|vip|moe|sex)/[a-z0-9@_~-]",
].join("");

const RE = new RegExp(POST_URL_PATTERN);

export function containsUrl(text: string): boolean {
  return RE.test(text.replace(INVISIBLE, "").normalize("NFKC").toLowerCase());
}

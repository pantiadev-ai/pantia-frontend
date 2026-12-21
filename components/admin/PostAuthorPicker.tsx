"use client";
/* だれとしてつぶやくかを選ぶ欄（管理画面のつぶやき）。選べるのは運営のキャラだけ。
   人前に出せないキャラ（停止中・本人確認の前）は、理由を付けて選べないようにする。
   選び方を替えるとき（店舗のキャラを足すなど）は、この部品だけを替える。 */

export type PostAuthorOption = {
  id: string;
  name: string;
  /** 運営のメモ（見分けるため） */
  note: string;
  /** 選べない理由。選べるなら null */
  blocked: string | null;
};

export default function PostAuthorPicker({
  options,
  value,
  onChange,
  disabled = false,
}: {
  options: PostAuthorOption[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const chosen = options.find((o) => o.id === value);
  return (
    <div className="adm-post-author">
      <label className="adm-label" htmlFor="adm-post-author">
        つぶやくキャラ
      </label>
      <select
        id="adm-post-author"
        className="adm-select"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      >
        <option value="">キャラを選んでください</option>
        {options.map((o) => (
          <option key={o.id} value={o.id} disabled={!!o.blocked}>
            {o.name}
            {o.note ? `（${o.note}）` : ""}
            {o.blocked ? ` — ${o.blocked}` : ""}
          </option>
        ))}
      </select>
      {chosen && <p className="adm-hint">「{chosen.name}」としてつぶやきます。つぶやきにはキャラの名前が出ます（管理者の名前は出ません）。</p>}
    </div>
  );
}

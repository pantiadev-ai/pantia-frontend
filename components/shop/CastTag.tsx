/* どのキャストの行かの印（出品・注文の一覧）。アイコンと名前 */
import { CastIcon } from "./CastSwitch";

export default function CastTag({ name, icon, own = false }: { name: string; icon: string | null; own?: boolean }) {
  return (
    <span className="cast-tag" data-testid="cast-tag">
      <CastIcon name={name} icon={icon} own={own} />
      <span className="cast-tag-name">{name}</span>
    </span>
  );
}

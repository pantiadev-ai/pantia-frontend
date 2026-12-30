/* ユーザーの詳細（管理画面）。プロフィール・取引の数・通報・処分の記録・売上の残高と、警告／停止／退会の操作。
   メールアドレスはこの1人分だけ Auth から読む（一覧には出さない）。 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import ActionButton from "@/components/admin/ActionButton";
import AdminProfileForm from "@/components/admin/AdminProfileForm";
import AdminShell from "@/components/admin/AdminShell";
import { characterBadge, kycAppBadge, kycBadge, orderBadge, reportBadge, reportTypeBadge, roleBadge, userStatusBadge } from "@/components/admin/badges";
import CharacterBank from "@/components/admin/CharacterBank";
import LedgerAdjustForm from "@/components/admin/LedgerAdjustForm";
import ShopToggle from "@/components/admin/ShopToggle";
import { list, s } from "@/components/admin/json";
import { Badge, Card, Dl, Empty } from "@/components/admin/parts";
import type { UploadedImage } from "@/components/ImageUploader";
import type { ProfileInitial } from "@/components/mypage/ProfileForm";
import { nicknamesOf, requireAdminPage } from "@/lib/admin";
import { canMarkCharacter, characterBlockReason, type CharacterCandidate } from "@/lib/character";
import { feePercentLabel, feeRateFor } from "@/lib/fee-rate";
import { dateJst, dateTimeJst, excerpt, isOnline, num, orderNo, ratingAvg, relTime, san, yen } from "@/lib/format";
import { labelOf, LEDGER_KINDS, REPORT_REASONS } from "@/lib/labels";
import { isUuid } from "@/lib/search";
import { shopStatusLabel } from "@/lib/shop-rules";
import { avatarImage } from "@/lib/storage";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "ユーザーの詳細" };

const OPEN_ORDER = ["pending", "paid", "preparing", "shipped"];

/** 店舗の印（0034。販売手数料が店舗の率になる） */
const SHOP_BADGE = { cls: "badge-active", label: "店舗" };

const SANCTION: Record<string, { label: string; cls: string }> = {
  warning: { label: "警告", cls: "badge-warn" },
  suspend: { label: "利用停止", cls: "badge-suspend" },
  unsuspend: { label: "停止の解除", cls: "badge-active" },
  withdraw: { label: "強制退会", cls: "badge-reject" },
};

function image(path: string | null): UploadedImage | null {
  const url = avatarImage(path);
  return path && url ? { path, url } : null;
}

export default async function AdminUserDetailPage({ params }: PageProps<"/admin/users/[id]">) {
  const me = await requireAdminPage();
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const service = createServiceClient();
  const { data: p, error } = await service
    .from("profiles")
    .select(
      "id, nickname, avatar_path, role, status, kyc_status, created_at, last_seen_at, sales_count, purchase_count, rating_sum, rating_count, follower_count, bio, cover_path, photo_paths, age, occupation, height_cm, body_type, ship_estimate, supported_options, ng_note, accept_messages, is_shop",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) console.error("[admin] user", error.message);
  if (!p) notFound();

  const head = { count: "exact" as const, head: true };
  // 販売手数料の率（個人・店舗。0034）。下の Promise.all と並べて読む（then を呼ぶと、その場で問い合わせが始まる）
  const ratesQuery = service
    .from("site_settings")
    .select("fee_rate, shop_fee_rate")
    .limit(1)
    .maybeSingle()
    .then((r) => r);
  // 店舗プラン（0037）。この人の店（店舗のとき）と、持ち主の店（店のキャストのとき）
  const shopQuery = Promise.all([
    service.from("shops").select("user_id, name, status").eq("user_id", id).maybeSingle(),
    service.from("shop_casts").select("shop_id, shop:shops!shop_casts_shop_id_fkey(name, status)").eq("cast_id", id).maybeSingle(),
  ]);
  const [auth, asSeller, asBuyer, openOrders, listings, ledger, ledgerRecent, reports, sanctions, kycApps, orders, proxy, character, adminRow, threads] = await Promise.all([
    service.auth.admin.getUserById(id),
    service.from("orders").select("id", head).eq("seller_id", id),
    service.from("orders").select("id", head).eq("buyer_id", id),
    service.from("orders").select("id", head).or(`seller_id.eq.${id},buyer_id.eq.${id}`).in("status", OPEN_ORDER),
    service.from("listings").select("id", head).eq("seller_id", id).neq("status", "deleted"),
    // 残高は DB で足す（0009 admin_user_balance）。行を読んで足すと PostgREST の行数の上限で欠ける
    service.rpc("admin_user_balance", { p_admin: me.id, p_user: id }),
    service.from("ledger_entries").select("id, amount, kind, note, created_at").eq("user_id", id).order("created_at", { ascending: false }).limit(20),
    service
      .from("reports")
      .select("id, report_no, reporter_id, target_type, reason, detail, status, created_at")
      .or(`target_owner.eq.${id},and(target_type.eq.user,target_id.eq.${id})`)
      .order("created_at", { ascending: false })
      .limit(20),
    service.from("user_sanctions").select("id, admin_id, kind, reason, created_at").eq("user_id", id).order("created_at", { ascending: false }).limit(30),
    service.from("kyc_applications").select("id, app_no, status, reject_reason, created_at, decided_at").eq("user_id", id).order("created_at", { ascending: false }).limit(10),
    service
      .from("orders")
      .select("id, order_no, title, category, total, status, seller_id, buyer_id, created_at")
      .or(`seller_id.eq.${id},buyer_id.eq.${id}`)
      .order("created_at", { ascending: false })
      .limit(10),
    // 運営が代理で登録した人か（lib/actions/proxy.ts）
    service.from("proxy_registrations").select("user_id, handed_over_at").eq("user_id", id).maybeSingle(),
    // 運営で入れたキャラか（印の付け外しはこの画面。lib/actions/admin.ts の markCharacter）
    service.from("character_accounts").select("user_id, marked_at, created_via").eq("user_id", id).maybeSingle(),
    // 管理者にはキャラの印を付けない（DB の admin_mark_character も断る）
    service.from("admin_users").select("user_id").eq("user_id", id).maybeSingle(),
    // 利用者同士の会話の一覧（相手・どちら側か・最後の時刻・開けるか。中身は返さず、記録もしない。0023）
    service.rpc("admin_list_user_threads", { p_admin: me.id, p_user: id }),
  ]);
  for (const [name, r] of Object.entries({ asSeller, asBuyer, openOrders, listings, ledger, ledgerRecent, reports, sanctions, kycApps, orders, proxy, character, adminRow, threads })) {
    if (r.error) console.error(`[admin] user ${name}`, r.error.message);
  }
  const rates = await ratesQuery;
  const [ownShop, castOf] = await shopQuery;
  if (rates.error) console.error("[admin] user fee rates", rates.error.message);
  const user = auth.data?.user ?? null;
  const threadRows = list(threads.data).map((t) => ({
    id: s(t.thread_id),
    partnerId: s(t.partner_id),
    side: s(t.side),
    lastAt: s(t.last_message_at),
    viewable: t.viewable === true,
  }));
  const names = await nicknamesOf(service, [
    ...(sanctions.data ?? []).map((s) => s.admin_id),
    ...(reports.data ?? []).map((r) => r.reporter_id),
    ...threadRows.map((t) => t.partnerId),
  ]);
  const self = me.id === id;
  // 店舗プランを却下・取り消した人に、申込みの前（0034）からの店舗の印が残っているときは、印を外すことだけできる（#48 の点検 P1）
  const markOffOnly =
    p.is_shop && !!ownShop.data && (ownShop.data.status === "rejected" || ownShop.data.status === "revoked") && !castOf.data && !castOf.error;
  const name = p.nickname || "（名前なし）";
  const isCharacter = character.data !== null;
  // メール無しで作ったキャラ（ログインできない。0043）。印は外せない（外すとだれも操作できない。DB も断る）
  const managed = character.data?.created_via === "managed";
  // 印・代理登録・管理者の表を読めなかったときは「キャラにする」を出さない（重ねて押させない・本物の売手に出さない）
  const characterUnread = Boolean(character.error || adminRow.error || proxy.error);
  const candidate: CharacterCandidate = {
    role: p.role,
    status: p.status,
    kycStatus: p.kyc_status,
    isProxy: proxy.data !== null,
    isAdmin: adminRow.data !== null,
    isSelf: self,
    marked: isCharacter,
  };
  const markable = !characterUnread && canMarkCharacter(candidate);
  // 「キャラにする」が出ないときは、その理由を操作の欄に出す（出ない理由がわからないと、運営が迷う）
  const characterNote = isCharacter || markable ? null : characterUnread ? "キャラの状態を読めませんでした。" : characterBlockReason(candidate);
  const photo = avatarImage(p.avatar_path);
  // プロフィールの編集の初めの値（本人の編集画面 app/mypage/profile と同じ組み立て）
  const profileInitial: ProfileInitial = {
    nickname: p.nickname ?? "",
    bio: p.bio ?? "",
    avatar: image(p.avatar_path),
    cover: image(p.cover_path),
    photos: (p.photo_paths ?? []).map(image).filter((x): x is UploadedImage => x !== null),
    age: p.age ?? null,
    occupation: p.occupation ?? "",
    heightCm: p.height_cm ?? null,
    bodyType: p.body_type ?? null,
    shipEstimate: p.ship_estimate ?? null,
    supportedOptions: p.supported_options ?? [],
    ngNote: p.ng_note ?? "",
    acceptMessages: p.accept_messages ?? true,
  };
  const bannedUntil = user?.banned_until && !Number.isNaN(Date.parse(user.banned_until)) ? user.banned_until : null;

  return (
    <AdminShell active="users" title="ユーザーの詳細">
      <Link href="/admin/users" className="adm-back">
        ← ユーザー一覧へ
      </Link>

      {p.status === "suspended" && <div className="alert-banner danger">⛔ この利用者は利用停止中です。</div>}
      {p.status === "withdrawn" && <div className="alert-banner warn">この利用者は退会済みです。</div>}
      {/* .alert-banner は横並び（flex）なので、文とリンクを1つの <span> に入れる。分けると 375px でリンクが細く潰れて縦に折れる */}
      {proxy.data && (
        <div className="alert-banner warn">
          <span>
            🤝 運営が代理で登録した人です（{proxy.data.handed_over_at ? `本人に渡し済み・${dateJst(proxy.data.handed_over_at)}` : "まだ本人に渡していません"}）。{" "}
            <Link href={`/admin/proxy/${p.id}`} className="adm-link">
              代理登録の詳細
            </Link>
          </span>
        </div>
      )}
      {character.data && (
        <div className="alert-banner warn">
          <span>
            🎭 運営で入れたキャラです（{dateJst(character.data.marked_at)}に印を付けました）。出品・つぶやき・注文・メッセージは、キャラの管理の画面で扱います。{" "}
            <Link href={`/admin/characters/${p.id}`} className="adm-link">
              キャラを管理する
            </Link>
          </span>
        </div>
      )}

      <div className="dual-grid">
        <Card
          icon="👤"
          title={name}
          right={
            <>
              {isCharacter && <Badge b={characterBadge} />} {p.is_shop && <Badge b={SHOP_BADGE} />} <Badge b={userStatusBadge(p.status)} />
            </>
          }
        >
          <Dl
            rows={[
              [
                "プロフィールの写真",
                photo ? (
                  <a href={photo} target="_blank" rel="noopener noreferrer" key="photo" aria-label="プロフィールの写真を原寸で開く">
                    <img src={photo} alt="" className="adm-user-photo" referrerPolicy="no-referrer" />
                  </a>
                ) : (
                  <span className="adm-muted" key="photo">登録なし</span>
                ),
              ],
              ["ユーザーID", <span className="adm-mono" key="id">{p.id}</span>],
              ["ロール", <Badge b={roleBadge(p.role)} key="role" />],
              ["本人確認", <Badge b={kycBadge(p.kyc_status)} key="kyc" />],
              ["メールアドレス", managed ? "なし（運営が管理するキャラ）" : user?.email ?? (auth.error ? "読めませんでした" : "")],
              ["メールの確認", user ? (user.email_confirmed_at ? `済み（${dateJst(user.email_confirmed_at)}）` : "まだ") : ""],
              ["登録日", dateTimeJst(p.created_at)],
              ["最後のログイン", user?.last_sign_in_at ? dateTimeJst(user.last_sign_in_at) : ""],
              [
                "最後に画面を開いた時刻",
                p.last_seen_at ? `${isOnline(p.last_seen_at) ? "🟢 オンライン" : relTime(p.last_seen_at)}（${dateTimeJst(p.last_seen_at)}）` : "記録なし",
              ],
              ["ログインの停止期限", bannedUntil ? dateJst(bannedUntil) : ""],
              ["自己紹介", p.bio ? <span className="adm-pre" key="bio">{p.bio}</span> : ""],
            ]}
          />
        </Card>

        <Card icon="📊" tone="green" title="取引とお金">
          <div className="adm-stat-grid">
            <div className="adm-stat">
              <b>{num(asSeller.count ?? 0)}</b>
              <span>売った注文</span>
            </div>
            <div className="adm-stat">
              <b>{num(asBuyer.count ?? 0)}</b>
              <span>買った注文</span>
            </div>
            <div className="adm-stat">
              <b style={{ color: (openOrders.count ?? 0) > 0 ? "var(--yellow2)" : undefined }}>{num(openOrders.count ?? 0)}</b>
              <span>取引中</span>
            </div>
            <div className="adm-stat">
              <b>{num(listings.count ?? 0)}</b>
              <span>出品（削除を除く）</span>
            </div>
          </div>
          <div style={{ marginTop: 14 }}>
            <div className="adm-statline">
              <span>売上の残高</span>
              <b>
                {ledger.error ? "読めませんでした" : yen(ledger.data ?? 0)}
              </b>
            </div>
            <div className="adm-statline">
              <span>評価</span>
              <b>
                {ratingAvg(p.rating_sum, p.rating_count)}（{num(p.rating_count)}件）
              </b>
            </div>
            <div className="adm-statline">
              <span>フォロワー</span>
              <b>{num(p.follower_count)}人</b>
            </div>
          </div>
          <div className="adm-actions" style={{ marginTop: 14 }}>
            <Link href={`/admin/orders?user=${p.id}`} className="action-btn">
              注文を見る
            </Link>
            <Link href={`/admin/items?seller=${p.id}`} className="action-btn">
              出品を見る
            </Link>
            {p.role === "seller" && p.status !== "withdrawn" && (
              <Link href={`/sellers/${p.id}`} className="action-btn">
                公開ページ
              </Link>
            )}
          </div>
        </Card>
      </div>

      {(ownShop.data || castOf.data) && (
        <Card icon="🏪" tone="blue" title="店舗プラン">
          {ownShop.data ? (
            <p style={{ margin: 0 }}>
              店舗「
              <Link href={`/admin/shops/${id}`} className="adm-link">
                {ownShop.data.name}
              </Link>
              」のアカウントです（{shopStatusLabel(ownShop.data.status)}）。承認・キャストの上限・メールの変更は店舗の詳細で行います。
            </p>
          ) : castOf.data ? (
            <p style={{ margin: 0 }}>
              店舗「
              <Link href={`/admin/shops/${castOf.data.shop_id}`} className="adm-link">
                {castOf.data.shop?.name ?? "（読めませんでした）"}
              </Link>
              」のキャストです。ログインはせず、店舗が代わりに出品・投稿します。年齢と本人の確認は店舗の記録によります。
            </p>
          ) : null}
        </Card>
      )}

      {/* 店舗の印と販売手数料の率（0034）。印を替えられるのは管理者だけ（本人は替えられない。DB の admin_set_shop） */}
      {(p.role === "seller" || p.is_shop) && (
        <Card icon="🏪" tone="yellow" title="販売手数料">
          <div className="adm-statline">
            <span>いまの率</span>
            <b>
              {!rates.data
                ? "読めませんでした"
                : `${p.is_shop ? "店舗（承認済み）" : "個人"}・手数料 ${feePercentLabel(feeRateFor(p.is_shop, { feeRate: rates.data.fee_rate, shopFeeRate: rates.data.shop_fee_rate }))}`}
            </b>
          </div>
          {self ? (
            <p className="adm-muted" style={{ marginTop: 10, fontSize: 12 }}>
              自分自身の店舗の印は替えられません。
            </p>
          ) : p.status === "withdrawn" ? (
            <p className="adm-muted" style={{ marginTop: 10, fontSize: 12 }}>
              退会済みの利用者の店舗の印は替えられません。
            </p>
          ) : (ownShop.data && !markOffOnly) || castOf.data || ownShop.error || castOf.error ? (
            // 店舗プランの店とキャラの印は、承認・取り消し・直接の作成だけが替える（DB の admin_set_shop も断る）
            <p className="adm-muted" style={{ marginTop: 10, fontSize: 12 }}>
              店舗プランの{castOf.data ? "キャスト" : "店舗"}です。店舗の印は、店舗の画面の承認・取り消しで替わります。{" "}
              <Link href={`/admin/shops/${ownShop.data ? id : (castOf.data?.shop_id ?? "")}`} className="adm-link">
                店舗の画面へ
              </Link>
            </p>
          ) : (
            rates.data && (
              <div className="adm-actions" style={{ marginTop: 12 }}>
                {markOffOnly && ownShop.data && (
                  // 申込みの前から付いていた印（0034）は、却下・取り消しでは外れない。外すことだけできる（DB の admin_set_shop。#48 の点検 P1）
                  <p className="adm-muted" style={{ margin: "0 0 8px", fontSize: 12, flexBasis: "100%" }}>
                    店舗プランの申込みは{ownShop.data.status === "revoked" ? "承認を取り消し済み" : "お断り済み"}です。申込みの前から付いていた店舗の印は、ここで外せます（付け直しはできません）。
                  </p>
                )}
                <ShopToggle
                  userId={p.id}
                  userName={san(name)}
                  isShop={p.is_shop}
                  shopRate={rates.data.shop_fee_rate}
                  baseRate={rates.data.fee_rate}
                />
              </div>
            )
          )}
          <p className="adm-hint" style={{ marginTop: 10 }}>
            店舗の率と個人の率は「サイト設定」で替えます。印を替えると、これからの注文から替わります。
          </p>
        </Card>
      )}

      {/* キャラの売上は運営の口座に入るので、運営が全桁を見られる（一般の売手は出さない。DB でも断る） */}
      {isCharacter && (
        <Card icon="🏦" tone="green" title="振込先の口座">
          <CharacterBank userId={p.id} />
        </Card>
      )}

      <Card icon="🛠" tone="red" title="この利用者への操作">
        {self ? (
          <Empty>自分自身には操作できません。</Empty>
        ) : p.status === "withdrawn" ? (
          <Empty>退会済みの利用者には操作できません。</Empty>
        ) : (
          <>
            <div className="adm-actions">
              <ActionButton
                op="user.warn"
                id={p.id}
                label="⚠️ 警告を送る"
                className="warn"
                title={`${san(name)}に警告を送りますか？`}
                body="本人に通知が届き、処分の記録に残ります。"
                reason="required"
                reasonLabel="警告の内容"
                reasonMax={500}
                confirmLabel="警告を送る"
              />
              {/* 代理登録の人は本人のアカウントのこともあるので、注意を出し、理由のメモを必須にする（2026-11-27。DB も 0024 で断る）。
                  本人に渡したかどうかと、キャラにすると口座が全桁で見られる（viewCharacterBank）ことも出す（2026-11-28）。
                  文は iPhone mini の窓（約22字）でも語の途中で割れないよう、21字以内で行を分ける（e2e 90） */}
              {markable && candidate.isProxy && (
                <ActionButton
                  op="character.mark"
                  id={p.id}
                  label="キャラにする"
                  className="approve"
                  title={`${san(name)}をキャラにする`}
                  body={[
                    "代理登録の人を、運営のキャラにします。",
                    proxy.data?.handed_over_at ? `本人に渡し済みです（${dateJst(proxy.data.handed_over_at)}）。` : "まだ本人に渡していません。",
                    "本人から頼まれて代理で登録した人には、",
                    "使わないでください。",
                    "本人のアカウントを運営が使ってしまいます。",
                    "キャラにすると、振込先の口座を",
                    "全桁で見られるようになります。",
                    "管理者の全員が、注文・お届け先・会話を見て、",
                    "この人として返事や発送ができます。",
                    "代理登録の記録は残ります。",
                    "「キャラを外す」で戻せます。",
                  ].join("\n")}
                  reason="required"
                  reasonLabel="キャラにする理由"
                  reasonMax={200}
                  confirmLabel="キャラにする"
                />
              )}
              {markable && !candidate.isProxy && (
                <ActionButton
                  op="character.mark"
                  id={p.id}
                  label="キャラにする"
                  className="approve"
                  title={`${san(name)}をキャラにする`}
                  body={"運営で入れた売手として印を付けます。本人確認は省いて「確認済み」になり、アクティビティログに残ります。\nキャラにすると、管理者の全員が、この人の出品・注文（購入者のお届け先を含む）・メッセージを見て、この人として返事や発送ができるようになります。本人が自分で使っているアカウントには使わないでください。"}
                  reason="optional"
                  reasonLabel="メモ"
                  reasonMax={200}
                  confirmLabel="キャラにする"
                />
              )}
              {isCharacter && !managed && (
                <ActionButton
                  op="character.unmark"
                  id={p.id}
                  label="キャラを外す"
                  title={`${san(name)}のキャラを外す`}
                  body="本人確認と出品はそのまま残ります。"
                  confirmLabel="外す"
                />
              )}
              {p.status === "active" && (
                <ActionButton
                  op="user.suspend"
                  id={p.id}
                  label="⛔ 利用を停止"
                  className="reject"
                  title={`${san(name)}の利用を停止しますか？`}
                  body="停止すると、ログインしても出品・購入・メッセージなどができなくなり、出品は表に出なくなります。"
                  reason="required"
                  reasonLabel="停止の理由"
                  reasonMax={500}
                  confirmLabel="停止する"
                  danger
                />
              )}
              {p.status === "suspended" && (
                <>
                  <ActionButton
                    op="user.unsuspend"
                    id={p.id}
                    label="停止を解除"
                    className="approve"
                    title={`${san(name)}の停止を解除しますか？`}
                    body="解除すると、もとどおり使えるようになります。"
                    reason="optional"
                    reasonLabel="解除の理由"
                    reasonMax={500}
                    confirmLabel="解除する"
                  />
                  <ActionButton
                    op="user.withdraw"
                    id={p.id}
                    label="強制退会"
                    className="reject"
                    title={`${san(name)}を強制退会させますか？`}
                    body={"元に戻せません。ログインできなくなり、プロフィール・出品・つぶやきの画像を消します。\n取引中の注文・処理中の振込申請があるとできません。売上の残高は台帳に残ります（振込は個別に対応）。"}
                    reason="required"
                    reasonLabel="退会の理由"
                    reasonMax={500}
                    confirmLabel="退会させる"
                    danger
                  />
                </>
              )}
            </div>
            {characterNote && (
              <p className="adm-muted" style={{ marginTop: 10, fontSize: 12 }}>
                {characterNote}
              </p>
            )}
            <p className="adm-hint" style={{ marginTop: 10 }}>
              強制退会は、先に利用を停止してからできます。
            </p>
          </>
        )}
      </Card>

      {!self && p.status !== "withdrawn" && (
        <Card icon="✏️" tone="blue" title="プロフィールの編集">
          <AdminProfileForm userId={p.id} userName={p.nickname} isSeller={p.role === "seller"} initial={profileInitial} />
        </Card>
      )}

      <div className="dual-grid">
        <Card icon="📋" tone="yellow" title="処分の記録">
          {(sanctions.data ?? []).length === 0 ? (
            <Empty>処分の記録はありません。</Empty>
          ) : (
            <div>
              {(sanctions.data ?? []).map((s) => {
                const k = SANCTION[s.kind] ?? { label: s.kind, cls: "badge-muted" };
                return (
                  <div className="adm-row" key={s.id}>
                    <div>
                      <div className="adm-row-title">
                        <span className={`badge ${k.cls}`}>{k.label}</span> <span className="adm-muted">{dateTimeJst(s.created_at)}</span>
                      </div>
                      <div className="adm-row-note adm-pre">{s.reason || "（理由なし）"}</div>
                    </div>
                    <div className="adm-muted">{s.admin_id ? (names.get(s.admin_id) ?? "管理者") : "自動"}</div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <Card icon="🚩" tone="red" title="この利用者への通報" right={<Link href="/admin/reports?status=all" className="adm-link">通報の一覧 →</Link>}>
          {(reports.data ?? []).length === 0 ? (
            <Empty>通報はありません。</Empty>
          ) : (
            <div>
              {(reports.data ?? []).map((r) => (
                <div className="adm-row" key={r.id}>
                  <div>
                    <div className="adm-row-title">
                      <Badge b={reportTypeBadge(r.target_type)} /> {labelOf(REPORT_REASONS, r.reason) || r.reason}{" "}
                      <span className="adm-muted">#{r.report_no}</span>
                    </div>
                    <div className="adm-row-note">
                      {excerpt(r.detail, 80) || "（詳しい内容なし）"}
                      <span className="adm-muted">
                        {" "}
                        ・{r.reporter_id ? (names.get(r.reporter_id) ?? "退会したユーザー") : "不明"}・{dateTimeJst(r.created_at)}
                      </span>
                    </div>
                  </div>
                  <Badge b={reportBadge(r.status)} />
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card icon="💬" tone="yellow" title="利用者同士の会話">
        <p className="adm-hint">
          中身を見るには、会話ごとに理由を書いて開きます。開いたことと中身を見たことは操作ログに残ります。見られるのは、両方が同意したあとのメッセージだけです。
        </p>
        {threads.error ? (
          <Empty>会話を読めませんでした。</Empty>
        ) : threadRows.length === 0 ? (
          <Empty>会話はありません。</Empty>
        ) : (
          <div>
            {threadRows.map((t) => (
              <div className="adm-row" key={t.id}>
                <div>
                  {/* 名前のすぐ後ろに「この人が出品者」と書くと相手の方が出品者に読めたので、相手と、この利用者の側を分けて書く */}
                  <div className="adm-row-title">相手: {names.get(t.partnerId) ?? "退会したユーザー"}</div>
                  <div className="adm-row-note">
                    この利用者は{t.side === "seller" ? "出品者" : "購入者"} ・ 最後のやり取り: {t.lastAt ? dateTimeJst(t.lastAt) : "—"}
                  </div>
                </div>
                {t.viewable ? (
                  // 先読みしない（先読みで会話の画面が作られると、開いているあいだは見ていなくても「見た」と記録されるため）
                  <Link href={`/admin/users/${p.id}/threads/${t.id}`} className="action-btn" prefetch={false}>
                    開く
                  </Link>
                ) : (
                  <span className="adm-muted">同意が無いため開けません</span>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="dual-grid">
        <Card icon="🛍" title="最近の注文" right={<Link href={`/admin/orders?user=${p.id}`} className="adm-link">すべて見る →</Link>}>
          {(orders.data ?? []).length === 0 ? (
            <Empty>注文はありません。</Empty>
          ) : (
            <div>
              {(orders.data ?? []).map((o) => (
                <div className="adm-row" key={o.id}>
                  <div>
                    <div className="adm-row-title">
                      <Link href={`/admin/orders/${o.id}`} className="adm-link">
                        {orderNo(o.order_no)}
                      </Link>{" "}
                      {excerpt(o.title, 30)}
                    </div>
                    <div className="adm-row-note">
                      {o.seller_id === id ? "売った" : "買った"}・{yen(o.total)}・{dateJst(o.created_at)}
                    </div>
                  </div>
                  <Badge b={orderBadge(o.status, o.category)} />
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card icon="🪪" tone="blue" title="本人確認の申請">
          {(kycApps.data ?? []).length === 0 ? (
            <Empty>申請はありません。</Empty>
          ) : (
            <div>
              {(kycApps.data ?? []).map((k) => (
                <div className="adm-row" key={k.id}>
                  <div>
                    <div className="adm-row-title">
                      <Link href={`/admin/kyc/${k.id}`} className="adm-link">
                        申請 #{k.app_no}
                      </Link>{" "}
                      <span className="adm-muted">{dateTimeJst(k.created_at)}</span>
                    </div>
                    {k.reject_reason && <div className="adm-row-note">理由: {k.reject_reason}</div>}
                  </div>
                  <Badge b={kycAppBadge(k.status)} />
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <div className="dual-grid">
        <Card icon="📒" tone="green" title="売上の台帳（新しい20件）">
          {(ledgerRecent.data ?? []).length === 0 ? (
            <Empty>台帳の記録はありません。</Empty>
          ) : (
            <div>
              {(ledgerRecent.data ?? []).map((e) => (
                <div className="adm-row" key={e.id}>
                  <div>
                    <div className="adm-row-title">{LEDGER_KINDS[e.kind] ?? e.kind}</div>
                    <div className="adm-row-note">
                      {e.note ? `${excerpt(e.note, 60)}・` : ""}
                      {dateTimeJst(e.created_at)}
                    </div>
                  </div>
                  <b className={e.amount >= 0 ? "adm-ok-text" : "adm-danger-text"}>
                    {e.amount >= 0 ? "+" : "−"}
                    {yen(Math.abs(e.amount))}
                  </b>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card icon="✏️" tone="yellow" title="台帳の調整">
          {p.status === "withdrawn" ? <Empty>退会済みの利用者の台帳は調整できません。</Empty> : <LedgerAdjustForm userId={p.id} userName={name} />}
        </Card>
      </div>
    </AdminShell>
  );
}

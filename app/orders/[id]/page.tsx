/* /orders/<id> 注文の詳細（見本なし。pg-app の型）。見られるのは購入者と出品者だけ（RLS）。
   お届け先: 購入者は自分の分。出品者は代理配送でなければ発送まで（RLS）、代理配送なら運営の送り先（service_role で読む）。
   入金前（pending）の注文も出品者に見せる（先方の声 ㊳ 2026-12-04。振込の「入金待ち」のお知らせのリンク先）。
   出すのは商品・選ばれたオプション・金額の内訳・売上になる額と「発送しないで」の帯だけ。
   購入者の名前・お届け先・メッセージ・発送の操作は、入金のあとだけ。
   郵便局留め（0030）: 出品者には自宅住所ではなく「局の住所・〇〇郵便局留・購入者の氏名」を出す（受取先がそのまま order_addresses に入っている）。
   配送方法と送料は入金前から両方に見せる。金額の内訳は components/commerce/OrderMoney（購入者と出品者で分ける。配送仕様書 2026-12-21）。
   代理配送料も送料と同じく箱に1回（0032）。料金の付いていない注文には「同じ箱の注文で払い済み」と出す。
   出品者の取り消しで料金が同じ箱の注文へ移るときは、確認の文に移る額と実際の返金の額を出す（lib/shipping.ts の boxFeeMove）。
   店舗プラン（0040）: 店舗は店のキャラの注文を出品者として開き、発送・取り消しができる（DB の acts_for。お届け先も今の出品者と同じ範囲）。
   「メッセージ」は、店舗ならキャラとして購入者との会話を開く（DB の shop_open_thread）。
   運営のキャラ（0043）: 管理者（二段階認証まで済み）は、運営のキャラの注文を店舗と同じように出品者として開ける。戻り先はキャラの管理の画面。 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import "@/styles/app.css";
import { BuyerReceive, ContactButton, ReviewForm, SellerActions } from "@/components/commerce/OrderActions";
import PendingGroupActions from "@/components/commerce/PendingGroupActions";
import ProxyReshipStatus from "@/components/commerce/ProxyReshipStatus";
import { publicNames } from "@/components/mypage/data";
import SiteFooter from "@/components/SiteFooter";
import SiteHeader from "@/components/SiteHeader";
import OrderMoney from "@/components/commerce/OrderMoney";
import { requireViewer } from "@/lib/auth";
import { cancelReasonLabel, optionLabels, ORDER_COLUMNS } from "@/lib/commerce";
import { dateTimeJst, displayName, maskName, orderNo, stars, yen } from "@/lib/format";
import { CARRIERS, labelOf, ORDER_STATUS, orderStatusLabel } from "@/lib/labels";
import { MEDIA_DELIVERY_NOTE, isMedia } from "@/lib/media-category";
import { refreshGroupForBuyer, resumeUrlForBuyer } from "@/lib/order-view";
import { isUuid } from "@/lib/search";
import { getSettings } from "@/lib/settings";
import {
  autoCompleteDaysFor,
  boxOrderOf,
  sellerCancelPlan,
  POST_OFFICE_NOTES,
  postOfficeLabel,
  PROXY_FEE_NAME,
  PROXY_NAME,
  sellerPostOfficeNote,
  sellerProxyNote,
  shipMethodOf,
} from "@/lib/shipping";
import { listingImage } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { sellerMoneyFor, withSellerMoney } from "@/lib/seller-money";
import { characterHref } from "@/lib/operated-character";
import { getOperableIds, getShopCasts } from "@/lib/shop";

export const metadata: Metadata = { title: "注文の詳細", robots: { index: false } };

async function readOrder(id: string, sellers: ReadonlySet<string>) {
  const supabase = await createClient();
  const { data, error } = await supabase.from("orders").select(ORDER_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  // 出品者の手数料の率・手数料・入金額は表から読まない（0035 の 13）。呼ぶのは見ている人が出品者のときだけ。購入者は 0 で埋め、
  // この関数が落ちても購入者の画面（支払いの再開・受け取り）は開ける（4回目の再点検 P2）
  const row = await sellerMoneyFor(supabase, data, sellers);
  if (!row) throw new Error("seller money");
  return row;
}

export default async function OrderDetailPage({ params }: PageProps<"/orders/[id]">) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const viewer = await requireViewer(`/orders/${id}`);

  // 出品者として開ける出品者（本人と、店舗なら店のキャラ。0040。管理者なら運営のキャラ。0043）。購入者は本人だけ
  const sellers = viewer.role === "seller" || viewer.isAdmin ? await getOperableIds(viewer.id) : new Set([viewer.id]);
  let order = await readOrder(id, sellers);
  if (!order) notFound();
  const isBuyer = order.buyer_id === viewer.id;
  // 自分が買った注文は、いつも購入者として見る
  const isSeller = !isBuyer && !!order.seller_id && sellers.has(order.seller_id);
  // 店舗が店のキャストの注文を、または管理者が運営のキャラの注文を開いている
  const actAs = isSeller && order.seller_id && order.seller_id !== viewer.id ? order.seller_id : null;
  // その注文が自分の店のキャストの物か（追跡番号なしで発送を連絡できるのはこのときだけ。DB の ship_tracking_optional と同じ。0046）
  const shopCast = !!actAs && (await getShopCasts()).some((c) => c.id === actAs);
  // 管理者も、運営のキャラでない注文は RLS で見えない。念のため当事者以外は 404
  if (!isBuyer && !isSeller) notFound();
  // 出品者が入金前の注文を開いたとき（振込の「入金待ち」のお知らせから来る）。金額とオプションだけを見せる
  const sellerPending = isSeller && order.status === "pending";

  let resume: string | null = null;
  if (isBuyer && order.status === "pending") {
    await refreshGroupForBuyer(order.group_id, viewer.id);
    order = (await readOrder(id, sellers)) ?? order;
    if (order.status === "pending") resume = await resumeUrlForBuyer(order.group_id, viewer.id);
  }

  const supabase = await createClient();
  const otherId = isBuyer ? order.seller_id : order.buyer_id;
  // 入金前の出品者には、購入者の名前もお届け先も読まない（お届け先は RLS でも paid〜shipped だけ）
  const [settings, names, addressRes, reviewRes, boxRes] = await Promise.all([
    getSettings(),
    publicNames(otherId && !sellerPending ? [otherId] : []),
    sellerPending
      ? Promise.resolve({ data: null, error: null })
      : supabase
          .from("order_addresses")
          .select("name, postal, prefecture, address1, address2, phone, delivery, post_office")
          .eq("order_id", id)
          .maybeSingle(),
    supabase.from("reviews").select("rating, body, created_at").eq("order_id", id).maybeSingle(),
    // 同じ箱で届く注文（同じ購入・同じ出品者・同じ代理配送か。0030）。RLS で当事者の分だけ
    supabase
      .from("orders")
      .select("id, order_no, title, status, anonymous, anonymous_fee, shipping_fee, shipping_fee_operator, shipping_fee_to")
      .eq("shipment_id", order.shipment_id)
      .neq("id", id)
      .order("order_no"),
  ]);
  if (boxRes.error) console.error("[orders] box", boxRes.error.message);
  // 取り消しの確認に出す入金額・出品者の負担は出品者だけが読む（購入者には要らない）。読めなければ null
  const boxMoney = isSeller && !boxRes.error ? await withSellerMoney(supabase, boxRes.data ?? []) : null;
  const box = boxRes.data ?? [];
  // 同じ箱のほかの注文が代理配送料を払っている（この注文は ¥0。0032）
  const anonPaidInBox = order.anonymous && order.anonymous_fee === 0 && box.some((b) => b.anonymous_fee > 0);
  // 出品者が取り消すと、箱の料金（送料・代理配送料・出品者の負担）が同じ箱の注文へ移るか（DB の box_fee_target・box_fee_give と
  // 同じ決まり）。同じ箱の注文の入金額を読めなかったときは、入金額 0 として誤った額を出さず、取り消しを止める
  const cancelPlan = sellerCancelPlan(boxOrderOf(order), boxMoney ? boxMoney.map(boxOrderOf) : null, order.total);
  // まとめて進められる、同じ箱のほかの注文（準備は支払い済みだけ、発送は支払い済み・準備中）
  const boxOthers = box.filter((b) => (order.status === "paid" ? b.status === "paid" : b.status === "paid" || b.status === "preparing")).length;
  if (addressRes.error) console.error("[orders] address", addressRes.error.message);
  const address = addressRes.data;
  const review = reviewRes.data;

  // 代理配送の出品者には、運営の送り先だけを見せる（購入者の氏名・住所は見せない）
  let forwarding: string | null = null;
  if (isSeller && order.anonymous && (order.status === "paid" || order.status === "preparing")) {
    const { data } = await createServiceClient().from("site_settings").select("forwarding_address").limit(1).maybeSingle();
    forwarding = data?.forwarding_address?.trim() || null;
  }

  // 画像・動画は発送もお届け先も無い（取引のメッセージで渡す。0042）
  const media = isMedia(order.category);
  // 店舗が追跡番号なしで発送を連絡した注文（0046）。代理配送の購入者には、運営からの再発送の追跡番号を別の欄で出すので何も書かない
  const noTracking = !media && !!order.shipped_at && !order.tracking_no && !(isBuyer && order.anonymous);
  const st = ORDER_STATUS[order.status];
  const otherName = otherId ? (isBuyer ? displayName(names.get(otherId)) : maskName(names.get(otherId))) : "退会したユーザー";
  const img = listingImage(order.image_path);
  const opts = optionLabels(order.options);
  const ship = shipMethodOf(order.ship_method);
  // 代理配送の注文の、出品者への一言（配送方法と負担から。運営の送り先へどう送るか）
  const proxyNote = sellerProxyNote(order.ship_method, order.anonymous, order.anonymous_by === "seller" ? "seller" : "buyer");
  const postOffice = address?.delivery === "post_office";
  // 郵便局留めは発送から14日（局の保管の間に完了させない。0031）
  const autoDays = autoCompleteDaysFor(order.delivery, settings.autoCompleteDays);
  const autoDue = order.shipped_at ? new Date(new Date(order.shipped_at).getTime() + autoDays * 86_400_000) : null;
  const autoNote = autoDue
    ? `受け取りの連絡がないときは、${dateTimeJst(autoDue)}ごろに自動で取引を完了します。`
    : `${media ? "送付" : "発送"}から${autoDays}日たつと、自動で取引を完了します。`;

  return (
    <div className="pg-app">
      <SiteHeader variant="app" />
      <main className="app-main">
        <nav className="breadcrumb" aria-label="パンくず">
          {actAs && viewer.isAdmin ? (
            <>
              <Link href="/admin/characters">キャラ</Link>›<Link href={characterHref(actAs, "orders")}>キャラの注文</Link>›
            </>
          ) : (
            <>
              <Link href="/">ホーム</Link>›<Link href="/orders">注文</Link>›
            </>
          )}
          <span>{orderNo(order.order_no)}</span>
        </nav>
        <div className="row between wrap">
          <h1 className="page-title">注文の詳細</h1>
          <span className={`chip ${st?.tone ?? "gray"}`}>{orderStatusLabel(order.status, order.category)}</span>
        </div>
        <p className="page-sub">
          注文番号 {orderNo(order.order_no)}・{dateTimeJst(order.created_at)}
        </p>

        {isBuyer && order.status === "pending" && (
          <div className="notice warn">
            <p>お支払いをお待ちしています。{order.expires_at && `期限は ${dateTimeJst(order.expires_at)} です（過ぎると自動で取り消されます）。`}</p>
            <PendingGroupActions groupId={order.group_id} resumeUrl={resume} />
          </div>
        )}
        {sellerPending && (
          <div className="notice warn" role="status">
            <p>入金待ちです。入金の確認が済むまで{media ? "画像・動画を送らないで" : "発送しないで"}ください。</p>
            <p className="sub">
              確認できたらお知らせします。
              {order.expires_at && `期限（${dateTimeJst(order.expires_at)}）までに入金がないと、注文は自動で取り消されます。`}
            </p>
          </div>
        )}
        {order.status === "cancelled" && (
          <div className="notice">
            <p>
              この注文は取り消されました{order.cancel_reason ? `（${cancelReasonLabel(order.cancel_reason)}）` : ""}。
            </p>
            {/* 返金が済むと needs_refund は false に戻り、refunded_at が入る（0004 mark_refunded） */}
            {(order.needs_refund || order.refunded_at) && (
              <p className="sub">
                {order.refunded_at
                  ? `${dateTimeJst(order.refunded_at)} に返金しました。カード会社・銀行での反映には数日かかることがあります。`
                  : "返金の手続き中です。返金が済むとお知らせします。"}
              </p>
            )}
          </div>
        )}

        <div className="grid-side">
          <div className="stack">
            <section className="card">
              <div className="list-row">
                {img ? (
                  <img className="thumb" src={img} alt="" />
                ) : (
                  <span className="thumb" aria-hidden="true" />
                )}
                <div className="grow">
                  {order.listing_id ? (
                    <Link className="strong" href={`/items/${order.listing_id}`}>
                      {order.title}
                    </Link>
                  ) : (
                    <span className="strong">{order.title}</span>
                  )}
                  {opts.length > 0 && <div className="muted">{opts.join("・")}</div>}
                </div>
              </div>
              <OrderMoney order={order} as={isSeller ? "seller" : "buyer"} boxed={box.length > 0} proxyPaidInBox={anonPaidInBox} />
            </section>

            <section className="card">
              <h2 className="section-title">取引の流れ</h2>
              <dl className="kv">
                <dt>注文</dt>
                <dd>{dateTimeJst(order.created_at)}</dd>
                {order.paid_at && (
                  <>
                    <dt>支払い</dt>
                    <dd>{dateTimeJst(order.paid_at)}</dd>
                  </>
                )}
                {order.preparing_at && (
                  <>
                    <dt>発送の準備</dt>
                    <dd>{dateTimeJst(order.preparing_at)}</dd>
                  </>
                )}
                {order.shipped_at && (
                  <>
                    <dt>{media ? "画像・動画の送付" : "発送"}</dt>
                    <dd>
                      {dateTimeJst(order.shipped_at)}
                      {order.carrier && `　${labelOf(CARRIERS, order.carrier)}`}
                      {order.tracking_no && `　追跡番号 ${order.tracking_no}`}
                      {noTracking && (isBuyer ? "　追跡番号は出品した店舗が管理しています。届かないときは、メッセージでお問い合わせください。" : "　追跡番号は店舗で管理")}
                    </dd>
                  </>
                )}
                {order.completed_at && (
                  <>
                    <dt>取引完了</dt>
                    <dd>
                      {dateTimeJst(order.completed_at)}
                      {order.auto_completed && "（自動で完了）"}
                    </dd>
                  </>
                )}
                {order.cancelled_at && (
                  <>
                    <dt>取り消し</dt>
                    <dd>{dateTimeJst(order.cancelled_at)}</dd>
                  </>
                )}
              </dl>
            </section>

            {isSeller && (order.status === "paid" || order.status === "preparing") && (
              <SellerActions
                orderId={order.id}
                media={media}
                status={order.status}
                defaultCarrier={ship?.carrier}
                shopCast={shopCast}
                boxOthers={boxOthers}
                cancelNote={cancelPlan.note}
                cancelBlocked={cancelPlan.blocked}
                cancelShown={cancelPlan.shown}
              />
            )}
            {box.length > 0 && (
              <section className="card" data-testid="box-orders">
                <h2 className="section-title">同じ箱で届く注文</h2>
                <p className="hint">
                  同じ出品者の商品は、1つの箱でまとめて届きます。送料
                  {order.anonymous ? (order.anonymous_by === "seller" ? `と${PROXY_NAME}の費用` : `と${PROXY_FEE_NAME}`) : ""}
                  は箱に1回で、箱のうち料金の付いた注文1件に入っています（取り消しがあると、取引中の残りの注文へ移ります）。
                </p>
                <ul>
                  {box.map((b) => (
                    <li key={b.id}>
                      <Link href={`/orders/${b.id}`}>
                        {orderNo(b.order_no)} {b.title}
                      </Link>
                      （{ORDER_STATUS[b.status]?.label ?? b.status}）
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {/* 代理配送は運営からの再発送の欄と受け取り（再発送のあと）を部品に任せる（0036）。出品者には出さない */}
            {isBuyer && order.anonymous && <ProxyReshipStatus order={order} autoCompleteDays={settings.autoCompleteDays} />}
            {isBuyer && !order.anonymous && order.status === "shipped" && <BuyerReceive orderId={order.id} media={media} autoCompleteNote={autoNote} />}
            {isBuyer && order.status === "completed" && !review && <ReviewForm orderId={order.id} />}
            {review && (
              <section className="card">
                <h2 className="section-title">{isBuyer ? "あなたのレビュー" : "購入者のレビュー"}</h2>
                <p aria-label={`星${review.rating}つ`}>{stars(review.rating)}</p>
                {review.body && <p>{review.body}</p>}
                <p className="hint">{dateTimeJst(review.created_at)}</p>
              </section>
            )}
          </div>

          <aside className="stack">
            {sellerPending ? (
              <section className="card">
                <h2 className="section-title">{media ? "購入者" : "購入者・お届け先"}</h2>
                <p className="muted">入金の確認が済むと、{media ? "購入者と送付の手続き" : "購入者とお届け先・発送の手続き"}が出ます。</p>
              </section>
            ) : (
              <>
                <section className="card">
                  <h2 className="section-title">{isBuyer ? "出品者" : "購入者"}</h2>
                  <div className="row between">
                    {isBuyer && otherId ? <Link href={`/sellers/${otherId}`}>{otherName}</Link> : <span>{otherName}</span>}
                    {otherId && order.status !== "pending" && (
                      <ContactButton otherUserId={otherId} label="メッセージ" asCast={actAs ?? undefined} />
                    )}
                  </div>
                  {actAs && (
                    <p className="sub">
                      {viewer.isAdmin ? "運営のキャラの注文です。「メッセージ」はキャラとして購入者に送ります。" : "店舗のキャストの注文です。「メッセージ」はキャストとして購入者に送ります。"}
                    </p>
                  )}
                </section>

{media ? (
                  <section className="card" data-testid="order-media">
                    <h2 className="section-title">お渡し方法</h2>
                    <p>{MEDIA_DELIVERY_NOTE}</p>
                  </section>
                ) : (                  <section className="card">
                    <h2 className="section-title">お届け先</h2>
                    {ship && (
                      <p className="sub" data-testid="ship-method">
                        配送方法：{ship.label}
                        {/* 代理配送の送り方（運営の送り先へ）は下の一言（sellerProxyNote）で出す */}
                        {isSeller && !order.anonymous && ship.cod && "。送料着払いで発送してください（購入者が受け取りのときに払います）。"}
                        {isSeller && !order.anonymous && !ship.cod && order.shipping_fee > 0 && `。送料 ${yen(order.shipping_fee)} は購入者が払い済みです。`}
                        {isSeller && !order.anonymous && !ship.cod && order.shipping_fee === 0 && box.length > 0 && "。送料は同じ箱の注文で払い済みです。"}
                      </p>
                    )}
                    {forwarding ? (
                      <>
                        <p className="notice" data-testid="proxy-note">
                          {PROXY_NAME}の注文です。{proxyNote ?? "運営の送り先へ発送してください。"}送り先は下のとおりです（購入者の氏名・住所はお知らせしません）。
                        </p>
                        <p style={{ whiteSpace: "pre-wrap" }}>{forwarding}</p>
                      </>
                    ) : isSeller && order.anonymous && (order.status === "paid" || order.status === "preparing") ? (
                      <p className="notice warn">{PROXY_NAME}の送り先を準備中です。運営からのお知らせをお待ちください。</p>
                    ) : address ? (
                      <>
                        {isBuyer && order.anonymous && <p className="hint">{PROXY_NAME}です。出品者にこの住所は伝わりません。</p>}
                        {postOffice && isSeller && (
                          <p className="notice" role="note">
                            郵便局留めの注文です。{sellerPostOfficeNote(order.ship_method)}
                            宛先は、下の郵便局の住所・「{postOfficeLabel(address.post_office)}」・購入者の氏名です（購入者の自宅の住所はお知らせしません）。
                          </p>
                        )}
                        {postOffice && isBuyer && !order.anonymous && (
                          <p className="hint">郵便局留めです。出品者には、郵便局の住所と受取人の氏名だけが伝わります。</p>
                        )}
                        <p data-testid="order-address">
                          〒{address.postal}
                          <br />
                          {address.prefecture}
                          {address.address1}
                          {address.address2 && (
                            <>
                              <br />
                              {address.address2}
                            </>
                          )}
                          {postOffice && (
                            <>
                              <br />
                              {postOfficeLabel(address.post_office)}
                            </>
                          )}
                          <br />
                          {address.name} 様
                          {address.phone && (
                            <>
                              <br />
                              {address.phone}
                            </>
                          )}
                        </p>
                        {postOffice && isBuyer && (
                          <ul className="hint">
                            {POST_OFFICE_NOTES.map((t) => (
                              <li key={t}>{t}</li>
                            ))}
                          </ul>
                        )}
                      </>
                    ) : (
                      <p className="muted">
                        {isSeller ? "取引が終わったため、お届け先は表示されません。" : "お届け先の記録は、取引の終了から90日で消えます。"}
                      </p>
                    )}
                  </section>)}
              </>
            )}

            <p className="hint">
              困ったときは、まず相手にメッセージで相談してください。解決しないときは<Link href="/contact">お問い合わせ</Link>へ。
            </p>
          </aside>
        </div>
      </main>
      <SiteFooter variant="app" />
    </div>
  );
}

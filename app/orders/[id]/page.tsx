/* /orders/<id> 注文の詳細（見本なし。pg-app の型）。見られるのは購入者と出品者だけ（RLS）。
   お届け先: 購入者は自分の分。出品者は匿名配送でなければ発送まで（RLS）、匿名配送なら運営の転送先（service_role で読む）。
   入金前（pending）の注文も出品者に見せる（先方の声 ㊳ 2026-12-04。振込の「入金待ち」のお知らせのリンク先）。
   出すのは商品・選ばれたオプション・金額の内訳・売上になる額と「発送しないで」の帯だけ。
   購入者の名前・お届け先・メッセージ・発送の操作は、入金のあとだけ。
   郵便局留め（0030）: 出品者には自宅住所ではなく「局の住所・〇〇郵便局留・購入者の氏名」を出す（受取先がそのまま order_addresses に入っている）。
   配送方法と送料は入金前から両方に見せる。送料の行き先は注文に写した shipping_fee_to で書き分ける。
   匿名配送の料金も送料と同じく箱に1回（0032）。料金の付いていない注文には「同じ箱の注文で払い済み」と出す。
   出品者の取り消しで料金が同じ箱の注文へ移るときは、確認の文に移る額と実際の返金の額を出す（lib/shipping.ts の boxFeeMove）。 */
import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import "@/styles/app.css";
import { BuyerReceive, ContactButton, ReviewForm, SellerActions } from "@/components/commerce/OrderActions";
import PendingGroupActions from "@/components/commerce/PendingGroupActions";
import { publicNames } from "@/components/mypage/data";
import SiteFooter from "@/components/SiteFooter";
import SiteHeader from "@/components/SiteHeader";
import { requireViewer } from "@/lib/auth";
import { cancelReasonLabel, optionLabels, ORDER_COLUMNS, orderExtras } from "@/lib/commerce";
import { dateTimeJst, displayName, maskName, orderNo, stars, yen } from "@/lib/format";
import { CARRIERS, labelOf, ORDER_STATUS, PAYMENT_METHODS } from "@/lib/labels";
import { refreshGroupForBuyer, resumeUrlForBuyer } from "@/lib/order-view";
import { isUuid } from "@/lib/search";
import { operatorShipping, type ShippingFeeTo } from "@/lib/price-estimate";
import { getSettings } from "@/lib/settings";
import {
  autoCompleteDaysFor,
  boxFeeMove,
  boxFeeMoveText,
  POST_OFFICE_NOTES,
  postOfficeLabel,
  SELLER_POST_OFFICE_NOTE,
  shipMethodOf,
  type BoxOrder,
} from "@/lib/shipping";
import { listingImage } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "注文の詳細", robots: { index: false } };

async function readOrder(id: string) {
  const { data, error } = await (await createClient()).from("orders").select(ORDER_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export default async function OrderDetailPage({ params }: PageProps<"/orders/[id]">) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const viewer = await requireViewer(`/orders/${id}`);

  let order = await readOrder(id);
  if (!order) notFound();
  const isBuyer = order.buyer_id === viewer.id;
  const isSeller = order.seller_id === viewer.id;
  // 管理者も RLS では見えないので、ここに来るのは当事者だけ。念のため当事者以外は 404
  if (!isBuyer && !isSeller) notFound();
  // 出品者が入金前の注文を開いたとき（振込の「入金待ち」のお知らせから来る）。金額とオプションだけを見せる
  const sellerPending = isSeller && order.status === "pending";

  let resume: string | null = null;
  if (isBuyer && order.status === "pending") {
    await refreshGroupForBuyer(order.group_id, viewer.id);
    order = (await readOrder(id)) ?? order;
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
    // 同じ箱で届く注文（同じ購入・同じ出品者・同じ匿名配送か。0030）。RLS で当事者の分だけ
    supabase
      .from("orders")
      .select("id, order_no, title, status, anonymous, anonymous_fee, shipping_fee")
      .eq("shipment_id", order.shipment_id)
      .neq("id", id)
      .order("order_no"),
  ]);
  if (boxRes.error) console.error("[orders] box", boxRes.error.message);
  const box = boxRes.data ?? [];
  // 同じ箱のほかの注文が匿名配送の料金を払っている（この注文は ¥0。0032）
  const anonPaidInBox = order.anonymous && order.anonymous_fee === 0 && box.some((b) => b.anonymous_fee > 0);
  // 出品者が取り消すと、箱の料金（送料・匿名配送の料金）が同じ箱の注文へ移るか（DB の box_fee_target・box_fee_give と同じ決まり）
  const asBox = (o: { id: string; order_no: number; status: string; anonymous: boolean; anonymous_fee: number; shipping_fee: number }): BoxOrder => ({
    id: o.id,
    orderNo: o.order_no,
    status: o.status,
    anonymous: o.anonymous,
    anonymousFee: o.anonymous_fee,
    shippingFee: o.shipping_fee,
  });
  const cancelMove = boxFeeMove(asBox(order), box.map(asBox));
  const cancelNote = cancelMove ? boxFeeMoveText(cancelMove, order.total - cancelMove.shipping - cancelMove.anonymous) : null;
  // まとめて進められる、同じ箱のほかの注文（準備は支払い済みだけ、発送は支払い済み・準備中）
  const boxOthers = box.filter((b) => (order.status === "paid" ? b.status === "paid" : b.status === "paid" || b.status === "preparing")).length;
  if (addressRes.error) console.error("[orders] address", addressRes.error.message);
  const address = addressRes.data;
  const review = reviewRes.data;

  // 匿名配送の出品者には、運営の転送先だけを見せる（購入者の住所は見せない）
  let forwarding: string | null = null;
  if (isSeller && order.anonymous && (order.status === "paid" || order.status === "preparing")) {
    const { data } = await createServiceClient().from("site_settings").select("forwarding_address").limit(1).maybeSingle();
    forwarding = data?.forwarding_address?.trim() || null;
  }

  const st = ORDER_STATUS[order.status];
  const otherName = otherId ? (isBuyer ? displayName(names.get(otherId)) : maskName(names.get(otherId))) : "退会したユーザー";
  const img = listingImage(order.image_path);
  const opts = optionLabels(order.options);
  const extras = orderExtras(order.options);
  const ship = shipMethodOf(order.ship_method);
  const shipTo = order.shipping_fee_to as ShippingFeeTo;
  const postOffice = address?.delivery === "post_office";
  // 郵便局留めは発送から14日（局の保管の間に完了させない。0031）
  const autoDays = autoCompleteDaysFor(order.delivery, settings.autoCompleteDays);
  const autoDue = order.shipped_at ? new Date(new Date(order.shipped_at).getTime() + autoDays * 86_400_000) : null;
  const autoNote = autoDue
    ? `受け取りの連絡がないときは、${dateTimeJst(autoDue)}ごろに自動で取引を完了します。`
    : `発送から${autoDays}日たつと、自動で取引を完了します。`;

  return (
    <div className="pg-app">
      <SiteHeader variant="app" />
      <main className="app-main">
        <nav className="breadcrumb" aria-label="パンくず">
          <Link href="/">ホーム</Link>›<Link href="/orders">注文</Link>›<span>{orderNo(order.order_no)}</span>
        </nav>
        <div className="row between wrap">
          <h1 className="page-title">注文の詳細</h1>
          <span className={`chip ${st?.tone ?? "gray"}`}>{st?.label ?? order.status}</span>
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
            <p>入金待ちです。入金の確認が済むまで発送しないでください。</p>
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
              <dl className="kv">
                <dt>商品</dt>
                <dd>{yen(order.base_price)}</dd>
                {order.worn_surcharge > 0 && (
                  <>
                    <dt>着用の延長</dt>
                    <dd>{yen(order.worn_surcharge)}</dd>
                  </>
                )}
                {order.video_fee > 0 && (
                  <>
                    <dt>動画</dt>
                    <dd>{yen(order.video_fee)}</dd>
                  </>
                )}
                {order.anonymous_fee > 0 && (
                  <>
                    <dt>匿名配送</dt>
                    <dd>{yen(order.anonymous_fee)}</dd>
                  </>
                )}
                {anonPaidInBox && (
                  <>
                    <dt>匿名配送</dt>
                    <dd>{yen(0)}（同じ箱の注文で払い済み）</dd>
                  </>
                )}
                {extras.map((x) => (
                  <Fragment key={x.id}>
                    <dt>{x.name}</dt>
                    <dd>{yen(x.price)}</dd>
                  </Fragment>
                ))}
                {ship && (
                  <>
                    <dt>送料（{ship.label}）</dt>
                    <dd>
                      {ship.cod
                        ? "着払い（受け取りのときに払う）"
                        : order.shipping_fee === 0 && box.length > 0
                          ? `${yen(0)}（同じ箱の注文で払い済み）`
                          : yen(order.shipping_fee)}
                    </dd>
                  </>
                )}
                <dt>合計（税込）</dt>
                <dd className="strong">{yen(order.total)}</dd>
                {/* 匿名配送の料金は運営が受け取り、転送に使う（手数料と売上の計算に入らない）。合計から引いて売上になる額に合うように出す */}
                {isSeller && order.anonymous_fee > 0 && (
                  <>
                    <dt>匿名配送の料金（運営が受け取ります）</dt>
                    <dd>−{yen(order.anonymous_fee)}</dd>
                  </>
                )}
                {/* 送料の行き先が運営のときだけ（行き先は出品者に決定 2026-12-20 社長。売上になる額にそのまま入るので、今は出ない） */}
                {isSeller && operatorShipping(order.shipping_fee, shipTo) > 0 && (
                  <>
                    <dt>送料（運営が受け取ります）</dt>
                    <dd>−{yen(operatorShipping(order.shipping_fee, shipTo))}</dd>
                  </>
                )}
                {isSeller && (
                  <>
                    <dt>販売手数料</dt>
                    <dd>−{yen(order.fee)}</dd>
                    <dt>売上になる額</dt>
                    <dd className="strong">{yen(order.seller_net)}</dd>
                  </>
                )}
                {isBuyer && (
                  <>
                    <dt>お支払い方法</dt>
                    <dd>{labelOf(PAYMENT_METHODS, order.payment_method)}</dd>
                  </>
                )}
              </dl>
              {isSeller && order.shipping_fee > 0 && shipTo !== "operator" && (
                <p className="hint">
                  送料 {yen(order.shipping_fee)} は売上になる額に入っています
                  {shipTo === "seller_fee" ? "（販売手数料の計算にも入ります）" : "（販売手数料はかかりません）"}。
                </p>
              )}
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
                    <dt>発送</dt>
                    <dd>
                      {dateTimeJst(order.shipped_at)}
                      {order.carrier && `　${labelOf(CARRIERS, order.carrier)}`}
                      {order.tracking_no && `　追跡番号 ${order.tracking_no}`}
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
                status={order.status}
                defaultCarrier={ship?.carrier}
                boxOthers={boxOthers}
                cancelNote={cancelNote}
              />
            )}
            {box.length > 0 && (
              <section className="card" data-testid="box-orders">
                <h2 className="section-title">同じ箱で届く注文</h2>
                <p className="hint">
                  同じ出品者の商品は、1つの箱でまとめて届きます。送料{order.anonymous ? "と匿名配送の料金" : ""}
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
            {isBuyer && order.status === "shipped" && <BuyerReceive orderId={order.id} autoCompleteNote={autoNote} />}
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
                <h2 className="section-title">購入者・お届け先</h2>
                <p className="muted">入金の確認が済むと、購入者とお届け先・発送の手続きが出ます。</p>
              </section>
            ) : (
              <>
                <section className="card">
                  <h2 className="section-title">{isBuyer ? "出品者" : "購入者"}</h2>
                  <div className="row between">
                    {isBuyer && otherId ? <Link href={`/sellers/${otherId}`}>{otherName}</Link> : <span>{otherName}</span>}
                    {otherId && order.status !== "pending" && (
                      <ContactButton otherUserId={otherId} label="メッセージ" />
                    )}
                  </div>
                </section>

                <section className="card">
                  <h2 className="section-title">お届け先</h2>
                  {ship && (
                    <p className="sub" data-testid="ship-method">
                      配送方法：{ship.label}
                      {isSeller && ship.cod && "。送料着払いで発送してください（購入者が受け取りのときに払います）。"}
                      {isSeller && !ship.cod && order.shipping_fee > 0 && `。送料 ${yen(order.shipping_fee)} は購入者が払い済みです。`}
                      {isSeller && !ship.cod && order.shipping_fee === 0 && box.length > 0 && "。送料は同じ箱の注文で払い済みです。"}
                    </p>
                  )}
                  {forwarding ? (
                    <>
                      <p className="notice">匿名配送の注文です。下の運営の転送先へ発送してください。購入者の住所はお知らせしません。</p>
                      <p style={{ whiteSpace: "pre-wrap" }}>{forwarding}</p>
                    </>
                  ) : isSeller && order.anonymous && (order.status === "paid" || order.status === "preparing") ? (
                    <p className="notice warn">匿名配送の転送先を準備中です。運営からのお知らせをお待ちください。</p>
                  ) : address ? (
                    <>
                      {isBuyer && order.anonymous && <p className="hint">匿名配送です。出品者にこの住所は伝わりません。</p>}
                      {postOffice && isSeller && (
                        <p className="notice" role="note">
                          郵便局留めの注文です。{SELLER_POST_OFFICE_NOTE}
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
                </section>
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

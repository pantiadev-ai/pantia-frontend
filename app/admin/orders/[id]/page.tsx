/* 注文の詳細（管理画面）。金額の内訳・決済・配送・流れと、運営によるキャンセル（→ 返金）。
   送り先の住所は管理画面でも出さない（要るときは出品者・購入者に聞く）。受け取り方（自宅など・郵便局留め）だけは出す（0030）。 */
import type { Metadata } from "next";
import { isMedia } from "@/lib/media-category";
import Link from "next/link";
import { notFound } from "next/navigation";
import ActionButton from "@/components/admin/ActionButton";
import AdminShell from "@/components/admin/AdminShell";
import { describeAudit } from "@/components/admin/audit";
import { orderBadge } from "@/components/admin/badges";
import ProxyReshipCard from "@/components/admin/ProxyReshipCard";
import { Badge, Card, Dl, Empty } from "@/components/admin/parts";
import { nicknamesOf, requireAdminPage } from "@/lib/admin";
import { orderExtras } from "@/lib/commerce";
import { feePercentLabel } from "@/lib/fee-rate";
import { proxyByLabel, sellerChargeWhat, splitOrderMoney } from "@/lib/order-money";
import { adminCancelBody, boxOrderOf, cancelShownOf, PROXY_FEE_NAME, PROXY_NAME, sellerCancelPlan, shipMethodOf } from "@/lib/shipping";
import { dateTimeJst, num, orderNo, yen } from "@/lib/format";
import { CARRIERS, categoryLabel, labelOf, LEDGER_KINDS, PAYMENT_METHODS } from "@/lib/labels";
import { isUuid } from "@/lib/search";
import { listingImage } from "@/lib/storage";
import { createServiceClient } from "@/lib/supabase/service";

export const metadata: Metadata = { title: "注文の詳細" };

export default async function AdminOrderDetailPage({ params }: PageProps<"/admin/orders/[id]">) {
  await requireAdminPage();
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const service = createServiceClient();
  const { data: o, error } = await service
    .from("orders")
    .select(
      "id, order_no, group_id, listing_id, seller_id, buyer_id, title, category, image_path, total, subtotal, fee, fee_rate, seller_net, base_price, worn_days, worn_surcharge, video_fee, anonymous, anonymous_fee, options, extras_fee, payment_method, payment_ref, refund_ref, needs_refund, refunded_at, status, cancel_reason, cancelled_at, paid_at, preparing_at, shipped_at, completed_at, auto_completed, carrier, tracking_no, expires_at, created_at, delivery, shipment_id, ship_method, shipping_fee, shipping_fee_to, shipping_fee_operator, anonymous_by, seller_charge",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) console.error("[admin] order", error.message);
  if (!o) notFound();
  const extras = orderExtras(o.options);

  const ship = shipMethodOf(o.ship_method);
  // 購入者が払った額・出品者の額・運営の受け取りに分ける（配送仕様書 2026-12-21。lib/order-money.ts）
  const money = splitOrderMoney(o);

  const [ledger, logs, siblings, boxRes] = await Promise.all([
    service.from("ledger_entries").select("id, user_id, amount, kind, note, created_at").eq("order_id", id).order("created_at", { ascending: true }).limit(50),
    service
      .from("audit_logs")
      .select("id, action, actor_id, target_type, target_id, detail, created_at")
      .eq("target_type", "order")
      .eq("target_id", id)
      .order("created_at", { ascending: false })
      .limit(30),
    service.from("orders").select("id, order_no").eq("group_id", o.group_id).neq("id", id).limit(20),
    // 同じ箱（同じ購入・同じ出品者・同じ代理配送か）の注文（0030）。取り消しで箱の料金が移るかを見る（0032）
    service
      .from("orders")
      .select("id, order_no, status, anonymous, anonymous_fee, shipping_fee, shipping_fee_operator, shipping_fee_to, seller_charge, seller_net")
      .eq("shipment_id", o.shipment_id)
      .neq("id", id)
      .order("order_no")
      .limit(20),
  ]);
  // 受け取り方は注文の写しを読む（住所・氏名・電話は読まない。お届け先が消えたあとも残る）
  // 画像・動画は発送が無い（0042）
  const media = isMedia(o.category);
  const deliveryLabel = media ? "取引のメッセージ（配送なし）" : o.delivery === "post_office" ? "郵便局留め" : "自宅など";
  if (boxRes.error) console.error("[admin] order box", boxRes.error.message);
  // 読めなかったときは null（空の箱として「運営の負担」と見せない。5回目の再点検 P1）
  const box = boxRes.error ? null : (boxRes.data ?? []);
  const boxOthers = box?.length ?? 0;
  // 取り消すと、送料・代理配送料が同じ箱の取引中の注文へ移る（DB の box_fee_target・box_fee_give と同じ決まり。返金はその分だけ減る）。
  // 確認で見せた額（shown）を取り消しの関数に渡し、DB が実際に動く額と照らす（違えば止めて今の額を返す）。支払い前の注文は何も動かない
  const cancelPlan =
    o.status === "pending"
      ? { note: null, blocked: null, shown: cancelShownOf(null, o.total) }
      : sellerCancelPlan(boxOrderOf(o), box ? box.map(boxOrderOf) : null, o.total);
  // 代理配送料は同じ箱のほかの注文が払っている（この注文は ¥0。0032）
  const anonPaidInBox = o.anonymous && o.anonymous_fee === 0 && (box ?? []).some((b) => b.anonymous_fee > 0);
  if (ledger.error) console.error("[admin] order ledger", ledger.error.message);
  if (logs.error) console.error("[admin] order logs", logs.error.message);
  const names = await nicknamesOf(service, [o.seller_id, o.buyer_id, ...(logs.data ?? []).map((l) => l.actor_id), ...(ledger.data ?? []).map((e) => e.user_id)]);
  const who = (uid: string | null) => (uid ? (names.get(uid) ?? "退会したユーザー") : "自動");

  const img = listingImage(o.image_path);
  const refundPending = o.needs_refund && !o.refunded_at;
  const canCancel = o.status !== "cancelled" && o.status !== "completed";
  const steps: [string, string | null][] = [
    ["注文", o.created_at],
    ["支払い", o.paid_at],
    ...(media ? [] : ([["発送準備", o.preparing_at]] as [string, string | null][])),
    [media ? "画像・動画の送付" : "発送", o.shipped_at],
    [o.auto_completed ? "取引完了（自動）" : "取引完了", o.completed_at],
    ["キャンセル", o.cancelled_at],
    ["返金", o.refunded_at],
  ];

  return (
    <AdminShell active="orders" title={`注文 ${orderNo(o.order_no)}`}>
      <Link href="/admin/orders" className="adm-back">
        ← 注文一覧へ
      </Link>

      {refundPending && (
        <div className="alert-banner danger">
          <span>
            💸 <strong>返金の手続きが要ります。</strong>キャンセル済みですが、決済の返金が済んでいません。
          </span>
        </div>
      )}

      <div className="dual-grid">
        <Card icon="🛍" title={`${orderNo(o.order_no)} ${o.title}`} right={<Badge b={orderBadge(o.status, o.category)} />}>
          {img && <img src={img} alt="" width={96} height={96} referrerPolicy="no-referrer" style={{ borderRadius: 10, objectFit: "cover", marginBottom: 12 }} />}
          <Dl
            rows={[
              ["注文ID", <span className="adm-mono" key="id">{o.id}</span>],
              ["カテゴリ", categoryLabel(o.category) || o.category],
              [
                "出品者",
                <Link href={`/admin/users/${o.seller_id}`} className="adm-link" key="s">
                  {who(o.seller_id)}
                </Link>,
              ],
              [
                "購入者",
                <Link href={`/admin/users/${o.buyer_id}`} className="adm-link" key="b">
                  {who(o.buyer_id)}
                </Link>,
              ],
              [
                "商品",
                <Link href={`/admin/items?q=${o.listing_id}`} className="adm-link" key="l">
                  商品を管理画面で見る
                </Link>,
              ],
              ["着用日数", o.worn_days > 0 ? `${num(o.worn_days)}日` : ""],
              [PROXY_NAME, proxyByLabel(money.proxyBy)],
              ["受け取り方", deliveryLabel],
              ["配送方法", ship ? `${ship.label}${ship.cod ? "（着払い）" : ""}` : ""],
              [
                "同じ箱の注文",
                boxOthers > 0
                  ? `ほか${num(boxOthers)}件（送料${o.anonymous ? (money.proxyBy === "seller" ? "・出品者の負担" : `・${PROXY_FEE_NAME}`) : ""}は箱に1回。料金の付いた注文1件に入る）`
                  : "",
              ],
              ["動画オプション", o.video_fee > 0 ? "あり" : "なし"],
              ["追加オプション", extras.map((x) => x.name).join("・")],
              ["支払いの期限", o.status === "pending" ? dateTimeJst(o.expires_at) : ""],
              ["キャンセルの理由", o.cancel_reason ? <span className="adm-pre" key="cr">{o.cancel_reason}</span> : ""],
              [
                "同時に買った注文",
                (siblings.data ?? []).length > 0 ? (
                  <span key="sib">
                    {(siblings.data ?? []).map((s, i) => (
                      <span key={s.id}>
                        {i > 0 && "・"}
                        <Link href={`/admin/orders/${s.id}`} className="adm-link">
                          {orderNo(s.order_no)}
                        </Link>
                      </span>
                    ))}
                  </span>
                ) : (
                  ""
                ),
              ],
            ]}
          />
        </Card>

        <Card icon="💴" tone="green" title="金額の内訳">
          {/* 購入者が払った額・出品者・運営の3つに分ける（配送仕様書 2026-12-21。分け方は lib/order-money.ts）。
              先方の声 ㊳（2026-12-04）: 説明のない「小計」は出さない（代理配送料・送料を含まない額で、購入者の払った額と合わなかった） */}
          <div className="adm-label">購入者が払った額</div>
          <div className="adm-statline">
            <span>商品の価格</span>
            <b>{yen(o.base_price)}</b>
          </div>
          {o.worn_surcharge > 0 && (
            <div className="adm-statline">
              <span>着用日数の延長</span>
              <b>{yen(o.worn_surcharge)}</b>
            </div>
          )}
          {o.video_fee > 0 && (
            <div className="adm-statline">
              <span>動画オプション</span>
              <b>{yen(o.video_fee)}</b>
            </div>
          )}
          {extras.map((x) => (
            <div className="adm-statline" key={x.id}>
              <span>{x.name}</span>
              <b>{yen(x.price)}</b>
            </div>
          ))}
          {o.subtotal !== o.base_price && (
            <div className="adm-statline">
              <span>商品代金（小計。手数料の計算の元）</span>
              <b>{yen(o.subtotal)}</b>
            </div>
          )}
          {money.proxyBy === "seller" ? (
            <div className="adm-statline">
              <span>{PROXY_FEE_NAME}（出品者の負担。購入者は払わない）</span>
              <b>{yen(0)}</b>
            </div>
          ) : o.anonymous_fee > 0 ? (
            <div className="adm-statline">
              <span>{PROXY_FEE_NAME}（購入者の負担）</span>
              <b>{yen(o.anonymous_fee)}</b>
            </div>
          ) : anonPaidInBox ? (
            <div className="adm-statline">
              <span>{PROXY_FEE_NAME}（同じ箱の注文で払い済み）</span>
              <b>{yen(0)}</b>
            </div>
          ) : null}
          {o.shipping_fee > 0 && (
            <div className="adm-statline">
              <span>送料（{ship?.label ?? o.ship_method}）</span>
              <b>{yen(o.shipping_fee)}</b>
            </div>
          )}
          {money.buyer.shippingOperator > 0 && (
            <div className="adm-statline">
              <span>うち運営の分の送料（運営 → お届け先）</span>
              <b>{yen(money.buyer.shippingOperator)}</b>
            </div>
          )}
          <div className="adm-statline">
            <span>お支払い（購入者の合計）</span>
            <b className="adm-price">{yen(o.total)}</b>
          </div>

          <div className="adm-label" style={{ marginTop: 14 }}>
            出品者
          </div>
          <div className="adm-statline">
            <span>販売手数料（{feePercentLabel(o.fee_rate)}）</span>
            <b>−{yen(o.fee)}</b>
          </div>
          {o.shipping_fee > 0 && (
            <div className="adm-statline">
              <span>送料（出品者の分。入金額に足す）</span>
              <b>+{yen(money.seller.shipping)}</b>
            </div>
          )}
          {money.seller.charge > 0 && (
            <div className="adm-statline">
              <span>出品者の負担（{sellerChargeWhat(o.ship_method)}）</span>
              <b>−{yen(money.seller.charge)}</b>
            </div>
          )}
          <div className="adm-statline">
            <span>出品者の受け取り（入金額）</span>
            <b className="adm-ok-text">{yen(o.seller_net)}</b>
          </div>

          <div className="adm-label" style={{ marginTop: 14 }}>
            運営
          </div>
          <div className="adm-statline">
            <span>
              運営の受け取り（
              {[
                "手数料",
                money.operator.proxyFee > 0 ? PROXY_FEE_NAME : "",
                money.operator.shipping > 0 ? "運営の分の送料" : "",
                money.operator.charge > 0 ? "出品者の負担" : "",
              ]
                .filter(Boolean)
                .join("＋")}
              ）
            </span>
            <b>{yen(money.operator.total)}</b>
          </div>
          <div style={{ marginTop: 14 }}>
            <Dl
              rows={[
                ["支払い方法", labelOf(PAYMENT_METHODS, o.payment_method) || o.payment_method],
                ["決済の番号", o.payment_ref ? <span className="adm-mono" key="pr">{o.payment_ref}</span> : ""],
                ["返金の番号", o.refund_ref ? <span className="adm-mono" key="rr">{o.refund_ref}</span> : ""],
                ["配送会社", o.carrier ? labelOf(CARRIERS, o.carrier) || o.carrier : ""],
                ["追跡番号", o.tracking_no ? <span className="adm-mono" key="tn">{o.tracking_no}</span> : o.shipped_at && !media ? "なし（店舗が管理）" : ""],
              ]}
            />
          </div>
        </Card>
      </div>

      {/* 代理配送の到着・再発送（0036）。部品の中で記録を読む */}
      {o.anonymous && <ProxyReshipCard order={o} />}

      <Card icon="🛠" tone="red" title="この注文への操作">
        {!canCancel && !refundPending ? (
          <Empty>{o.status === "completed" ? "取引が完了した注文はキャンセルできません。" : "この注文に今できる操作はありません。"}</Empty>
        ) : (
          <div className="adm-actions">
            {canCancel && cancelPlan.blocked && (
              <p className="adm-msg error" role="alert" data-testid="admin-cancel-blocked">
                {cancelPlan.blocked}
              </p>
            )}
            {canCancel && cancelPlan.shown && (
              <ActionButton
                op="order.cancel"
                id={o.id}
                sub={JSON.stringify(cancelPlan.shown)}
                label="注文をキャンセル"
                className="reject"
                title={`${orderNo(o.order_no)} をキャンセルしますか？`}
                body={
                  o.status === "pending"
                    ? "支払い前の注文を取り消します。出品者・購入者に通知が届きます。"
                    : adminCancelBody(cancelPlan.note, o.total)
                }
                reason="required"
                reasonLabel="キャンセルの理由"
                reasonMax={500}
                confirmLabel="キャンセルする"
                danger
              />
            )}
            {refundPending && (
              <ActionButton
                op="order.refund"
                id={o.id}
                label="返金をやり直す"
                className="warn"
                title="返金をやり直しますか？"
                body={`${yen(o.total)} の返金を、決済会社にもう一度頼みます。`}
                confirmLabel="返金する"
              />
            )}
          </div>
        )}
      </Card>

      <div className="dual-grid">
        <Card icon="🕒" tone="blue" title="取引の流れ">
          <Dl rows={steps.filter(([, at]) => !!at).map(([label, at]) => [label, dateTimeJst(at)])} />
        </Card>

        <Card icon="📒" tone="yellow" title="この注文の台帳">
          {(ledger.data ?? []).length === 0 ? (
            <Empty>台帳の記録はありません。</Empty>
          ) : (
            <div>
              {(ledger.data ?? []).map((e) => (
                <div className="adm-row" key={e.id}>
                  <div>
                    <div className="adm-row-title">
                      {LEDGER_KINDS[e.kind] ?? e.kind}（{who(e.user_id)}）
                    </div>
                    <div className="adm-row-note">
                      {e.note ? `${e.note}・` : ""}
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
      </div>

      <Card icon="📋" title="この注文の記録">
        {(logs.data ?? []).length === 0 ? (
          <Empty>記録はありません。</Empty>
        ) : (
          <div className="activity-list">
            {(logs.data ?? []).map((l) => {
              const view = describeAudit(l, l.actor_id ? (names.get(l.actor_id) ?? null) : null);
              return (
                <div className="activity-item" key={l.id}>
                  <div className={`act-icon ${view.tone}`} aria-hidden="true">
                    {view.icon}
                  </div>
                  <div className="act-text">
                    <strong>[{view.tag}]</strong> {view.text}
                  </div>
                  <div className="act-time">{dateTimeJst(l.created_at)}</div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </AdminShell>
  );
}

"use server";
/* 購入の手続き。
   ・値段とオプションは画面から受け取らない。カートの中身（RLS で本人の分だけ）を読み、create_checkout がその時の値段で計算する。
   ・注文は service_role で作る（create_checkout は service_role だけ）。その前に、ログイン・購入者・本人確認・回数を確かめる。
   ・決済会社の画面へは、画面が URL を受け取って移る（外へのリダイレクトを server action で返さない。CSP の form-action に触れない）。
   ・決済会社の準備に失敗したら、作った支払い待ちをその場で取り消す（1点物を押さえたままにしない）。
   ・運営の口座への振込（transfer）は決済会社を通さない。create_checkout が振込名義の番号を決め、案内の画面へ移る。
   ・受け取り方（自宅など・郵便局留め）は p_address、配送方法は p_items の物ごとに渡す。送料は create_checkout が
     発送のまとまり（同じ出品者・代理配送か）ごとに1回だけ付ける（0030）。画面に出した箱の送料も物ごとに "ship_fee" で渡し、
     DB の額と違えば DB が止める（0035。代理配送＋ライトは2枚分）。
     画面に出した箱の区分（直接配送・購入者の負担の代理配送・出品者の負担の代理配送）は "proxy"、お支払い合計は "shown_total" で
     渡し、DB が決め直した区分・合計と違えば DB が止める（0035。出品者が「代理配送で送る」を替えたあとのずれを止める）。
     郵便局留めの受取先は「次回のために保存」しない（保存先は自宅などの1件だけ）。 */
import { revalidatePath } from "next/cache";
import {
  cancelProviderPayment,
  checkoutMethods,
  mockAllowed,
  settleGroup,
  startPayment,
  syncGroupPayment,
} from "@/lib/adapters/payment";
import { actionViewer, ActionError, assertKyc, runAction, type ActionResult } from "@/lib/auth";
import { parsePlaceInput, type PlaceOrderInput } from "@/lib/checkout-input";
import { dbCode, dbMessage, throwDb } from "@/lib/db-errors";
import { expireStaleOrders } from "@/lib/order-sweep";
import { RULES, takeRateLimit } from "@/lib/rate-limit";
import { isUuid } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { PROXY_UNSET_TEXT, proxyNetText } from "@/lib/shipping";
import type { Json } from "@/lib/database.types";

// 入力の決まりと誤りの文は lib/checkout-input.ts（tests/unit/checkout-input.test.ts で試す）
export type { PlaceOrderInput };

/** 注文を作って、決済会社の画面（テスト決済なら /checkout/mock、振込なら /checkout/transfer）の URL を返す */
export async function placeOrder(input: PlaceOrderInput): Promise<ActionResult<{ url: string }>> {
  return runAction(async () => {
    const v = await actionViewer();
    if (v.role !== "buyer") throw new ActionError("購入は購入者のアカウントで行えます。");
    assertKyc(v);
    const parsed = parsePlaceInput(input);
    if (!parsed.ok) throw new ActionError(parsed.message);
    const { listingIds, method, ships, shipFees, proxies, shownTotal, address, saveAddress } = parsed.data;
    if (!(await checkoutMethods()).includes(method)) throw new ActionError("この支払い方法は、いまは使えません。");
    const limit = await takeRateLimit([{ rule: RULES.checkoutUser, kind: "user", id: v.id }], { failClosed: true });
    if (!limit.ok) throw new ActionError(limit.message);

    const supabase = await createClient();
    const ids = [...new Set(listingIds)];
    const { data: cart, error: cartErr } = await supabase
      .from("cart_items")
      .select("listing_id, options, shown_proxy")
      .eq("user_id", v.id)
      .in("listing_id", ids);
    throwDb(cartErr);
    if (!cart || cart.length !== ids.length) throw new ActionError("カートの中身が変わりました。カートを確かめてください。");
    // 出品者の負担の代理配送と見せてカートに入れた物は、購入の画面でも出品者の負担の代理配送のはず。違えば（画面を開いたあとに
    // 出品者が指定を外した等）、カートで選び直してもらう。画面に出した区分と DB の今の区分の違いは、create_checkout が
    // pantia:ship_changed で止める（3回目の再点検 P1）
    if (cart.some((c) => c.shown_proxy === "seller" && proxies[c.listing_id] !== "seller" && proxies[c.listing_id] !== "media")) throw new ActionError(PROXY_UNSET_TEXT);
    // 配送方法・画面に出した送料・箱の区分は物ごと（同じ箱の物は同じ値。違えば DB が pantia:bad_ship で止める）。
    // お支払い合計は全部の物に同じ値を入れる
    const items: Json = ids.map((id) => ({
      listing_id: id,
      options: cart.find((c) => c.listing_id === id)?.options ?? {},
      ship: ships[id] ?? null,
      ship_fee: shipFees[id] ?? null,
      proxy: proxies[id] ?? null,
      shown_total: shownTotal,
    }));

    const service = createServiceClient();
    // 画像・動画だけの購入にはお届け先が無い（DB も確かめず、残さない）
    const home = address && { name: address.name, postal: address.postal, prefecture: address.prefecture, address1: address.address1, address2: address.address2, phone: address.phone };
    const pAddress: Json = address ? { ...home, delivery: address.delivery, post_office: address.postOffice } : {};
    const create = () => service.rpc("create_checkout", { p_buyer: v.id, p_items: items, p_method: method, p_address: pAddress });
    let { data, error } = await create();
    const code = dbCode(error);
    if (code === "reserved" || code === "too_many_pending") {
      // 期限の切れた支払い待ちが残っているだけのことがある（cron は1日1回）。片付けてから1回だけやり直す
      await expireStaleOrders().catch((e: unknown) => console.error("[checkout] 期限切れの片付けに失敗", e instanceof Error ? e.message : e));
      ({ data, error } = await create());
    }
    // 「代理配送で送る」の出品で、出品者の入金額が 0 円を下回る物（DB が商品の名前を detail に入れる）。どの商品かを書く（6回目の再点検 P2）
    if (dbCode(error) === "proxy_net") throw new ActionError(proxyNetText(error?.details));
    // 画像・動画だけの画面を開いたあとに、出品者がカテゴリを物に替えた。この画面にお届け先の欄は無いので、読み込み直しを案内する（0042）
    if (!address && dbCode(error) === "bad_address") throw new ActionError(dbMessage({ message: "pantia:ship_changed" }));
    throwDb(error, "注文を作れませんでした。時間をおいて、もう一度お試しください。");
    const created = data as { group_id?: unknown; total?: unknown } | null;
    if (!created || !isUuid(created.group_id) || typeof created.total !== "number") {
      throw new ActionError("注文を作れませんでした。時間をおいて、もう一度お試しください。");
    }
    const groupId = created.group_id;

    if (saveAddress && home && address.delivery === "home") {
      const { error: saveErr } = await supabase.from("saved_addresses").upsert(home, { onConflict: "user_id" });
      // 住所の保存に失敗しても、購入は止めない
      if (saveErr) console.error("[checkout] お届け先を保存できませんでした", saveErr.code, saveErr.message);
    }

    if (method === "transfer") {
      // 振込名義の番号と振込先の案内は DB が作った（payment_ref も結び済み）
      revalidatePath("/cart");
      revalidatePath("/orders");
      return { ok: true, data: { url: `/checkout/transfer?group=${groupId}` } };
    }

    const started = await startPayment({ groupId, total: created.total, method, buyerId: v.id, buyerEmail: v.email });
    if (!started.ok) {
      await releaseGroup(groupId);
      throw new ActionError(started.error);
    }
    const { error: refErr } = await service.rpc("attach_payment_ref", { p_group: groupId, p_ref: started.ref });
    if (refErr) {
      // 決済会社の番号を結べないと、戻ってきたときに入金を確かめられない。決済会社の側も止めて、やり直してもらう
      console.error("[checkout] 決済の番号を結べませんでした", groupId, refErr.message);
      await cancelProviderPayment(method, started.ref, groupId);
      await releaseGroup(groupId);
      throw new ActionError("お支払いの準備ができませんでした。時間をおいて、もう一度お試しください。");
    }
    revalidatePath("/cart");
    revalidatePath("/orders");
    return { ok: true, data: { url: started.redirectUrl } };
  });
}

async function releaseGroup(groupId: string): Promise<void> {
  const { error } = await (await createClient()).rpc("cancel_my_pending_group", { p_group: groupId });
  if (error) console.error("[checkout] 支払い待ちを取り消せませんでした（期限切れで消えます）", groupId, error.message);
}

/** 支払い待ちの注文を、購入者が自分で取り消す（決済をやめた・PayPay の QR を閉じた・別の方法で買い直す） */
export async function cancelPendingGroup(groupId: string): Promise<ActionResult> {
  return runAction(async () => {
    const v = await actionViewer();
    if (!isUuid(groupId)) throw new ActionError("注文が見つかりません。");
    const supabase = await createClient();
    // 本人の注文か（RLS で購入者・出品者の分しか見えない。さらに購入者に絞る）
    const { data: mine, error } = await supabase
      .from("orders")
      .select("id, status, payment_method")
      .eq("group_id", groupId)
      .eq("buyer_id", v.id);
    throwDb(error);
    if (!mine || mine.length === 0) throw new ActionError("注文が見つかりません。");
    if (!mine.some((o) => o.status === "pending")) throw new ActionError("この注文は、もう取り消せません。画面を読み込み直してください。");

    // 決済会社の番号は利用者からは読めない（列の権限）。本人の確認が済んだので service_role で読む
    const { data: refRow } = await createServiceClient()
      .from("orders")
      .select("payment_ref")
      .eq("group_id", groupId)
      .not("payment_ref", "is", null)
      .limit(1)
      .maybeSingle();
    const outcome = await cancelProviderPayment(mine[0]!.payment_method, refRow?.payment_ref ?? null, groupId);
    if (outcome === "paid") {
      await syncGroupPayment(groupId);
      revalidatePath("/orders");
      return { ok: true, message: "お支払いは完了していました。注文の内容を確かめてください。" };
    }
    if (outcome === "error") throw new ActionError("決済会社の手続きを止められませんでした。時間をおいて、もう一度お試しください。");

    const { error: cancelErr } = await supabase.rpc("cancel_my_pending_group", { p_group: groupId });
    throwDb(cancelErr);
    revalidatePath("/orders");
    return { ok: true, message: "注文を取り消しました。" };
  });
}

/** テスト決済（PAYMENT_MODE=mock・本番以外だけ）。決済会社の代わりに「払われた」と DB に書く */
export async function mockPay(groupId: string): Promise<ActionResult<{ url: string }>> {
  return runAction(async () => {
    if (!mockAllowed()) throw new ActionError("テスト決済は使えません。");
    const v = await actionViewer();
    if (!isUuid(groupId)) throw new ActionError("注文が見つかりません。");
    const { data: rows, error } = await (await createClient())
      .from("orders")
      .select("total, status, payment_method")
      .eq("group_id", groupId)
      .eq("buyer_id", v.id);
    throwDb(error);
    if (!rows || rows.length === 0) throw new ActionError("注文が見つかりません。");
    if (rows.some((o) => o.payment_method !== "mock")) throw new ActionError("この注文はテスト決済ではありません。");
    if (!rows.some((o) => o.status === "pending")) throw new ActionError("この注文は、もう支払い待ちではありません。");
    const total = rows.reduce((s, o) => s + o.total, 0);
    const result = await settleGroup(groupId, `mock:${groupId}`, total);
    if (result === "amount_mismatch" || result === "not_found") throw new ActionError("テスト決済に失敗しました。");
    revalidatePath("/orders");
    revalidatePath("/cart");
    return { ok: true, data: { url: `/orders?group=${groupId}` } };
  });
}

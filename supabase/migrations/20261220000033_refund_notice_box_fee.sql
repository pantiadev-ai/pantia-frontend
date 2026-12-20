-- 0033 取り消しで購入者へ出す返金の文を、実際の返金額に合わせる（0032 の点検の指摘 P2。2026-12-20）
--
-- 何が起きていたか:
--   同じ箱（orders.shipment_id）で買った注文の、料金（送料・匿名配送の料金）の付いた方を返金つきで取り消すと、
--   同じ箱に取引中の注文が残っていれば、料金はそちらへ移る（trigger orders_shipping_on_cancel → box_fee_give。0032）。
--   返金は移したあとの total（例: X ¥3,000・Y ¥2,000 を匿名配送 ¥900・レターパックプラス ¥600 で買い、A ¥4,500 を取り消すと、
--   返すのは ¥3,000 で、¥1,500 は B へ移る）。お金は合っているが、購入者への通知とチャットは「代金は全額返金します」と書いていた
--
-- 決まり:
--   ・通知とチャットに、返金する額（取り消したあとの total）を書く（例:「¥3,000 を返金します」）。料金が同じ箱のほかの注文へ
--     移ったときは、移った物を書いて一言足す（「送料・匿名配送の料金は、同じ箱で届くほかの注文に移りました」。片方だけ移ったら、その物だけ）
--   ・文を作るのは public.refund_notice の1か所。取り消す前の行と、取り消したあと（trigger が料金を移したあと）の行を比べる
--     （trigger は BEFORE UPDATE で total を書き換えるので、あとの行は update … returning で読む）
--   ・seller_cancel_order・admin_cancel_order の中身は 0016 のまま。変えたのは、取り消す前と後の行を読む所と文だけ。
--     admin_cancel_order が返す total も返金する額（移したあと）にする（アプリはこの値を使っていない）
--   ・引数・戻り値の形・SECURITY DEFINER・search_path・権限は 0016 と同じ。本番は migration が先・アプリが後で、古いアプリが呼んでも止まらない

-- -----------------------------------------------------------------------------
-- 1. 返金の一言（購入者への通知とチャットに使う）
-- -----------------------------------------------------------------------------
-- p_before は取り消す前の行、p_after は取り消したあとの行。句点は付けない（呼ぶ側の文に合わせる）
create or replace function public.refund_notice(p_before public.orders, p_after public.orders)
returns text
language sql
stable
set search_path = ''
as $$
  select '¥' || to_char(p_after.total, 'FM999,999,990') || ' を返金します'
    || case
         when p_after.shipping_fee < p_before.shipping_fee and p_after.anonymous_fee < p_before.anonymous_fee
           then '。送料・匿名配送の料金は、同じ箱で届くほかの注文に移りました'
         when p_after.shipping_fee < p_before.shipping_fee then '。送料は、同じ箱で届くほかの注文に移りました'
         when p_after.anonymous_fee < p_before.anonymous_fee then '。匿名配送の料金は、同じ箱で届くほかの注文に移りました'
         else ''
       end;
$$;
revoke all on function public.refund_notice(public.orders, public.orders) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. 出品者: 発送前に取り消す（0016 のまま。返金の文だけ変えた）
-- -----------------------------------------------------------------------------
create or replace function public.seller_cancel_order(p_order uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_was public.orders;
  v_o   public.orders;
begin
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 200 then
    raise exception 'pantia:bad_reason' using errcode = '22023';
  end if;
  -- 取り消す前の行（料金が同じ箱の注文へ移ったかを、取り消したあとの行と比べて文にする）
  select * into v_was from public.orders
  where id = p_order and seller_id = (select auth.uid()) and status in ('paid', 'preparing')
  for update;
  -- 見つからない（入金前など）ときは、ここで止める。鍵を取らずに先へ進むと、すき間で入金された行を
  -- 次の update が取り消し、v_was が空のまま「移りました」の一言が抜ける（#41 の点検 P2）
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  update public.orders
  set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason), needs_refund = true
  where id = p_order and seller_id = (select auth.uid()) and status in ('paid', 'preparing')
  returning * into v_o;
  if not found then
    raise exception 'pantia:bad_state';
  end if;
  update public.listings set sales_count = greatest(sales_count - 1, 0),
         status = case when status = 'sold'
                        and not exists (select 1 from public.listing_manual_sold m where m.listing_id = v_o.listing_id)
                       then 'private' else status end
  where id = v_o.listing_id;
  update public.profiles set purchase_count = greatest(purchase_count - 1, 0) where id = v_o.buyer_id;
  perform public.notify(v_o.buyer_id, 'order', '注文がキャンセルされました',
    '注文 #' || v_o.order_no || ' は出品者の都合でキャンセルされました。' || public.refund_notice(v_was, v_o) || '。',
    '/orders/' || v_o.id::text);
  perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'system',
    '注文 #' || v_o.order_no || ' は出品者の都合でキャンセルされました（' || public.refund_notice(v_was, v_o) || '）', v_o.id, v_o.listing_id);
  perform public.audit(v_o.seller_id, 'order.seller_cancel', 'order', v_o.id::text,
    jsonb_build_object('order_no', v_o.order_no, 'reason', left(btrim(p_reason), 200)));
end;
$$;
revoke all on function public.seller_cancel_order(uuid, text) from public, anon;
grant execute on function public.seller_cancel_order(uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. 管理画面: 注文の取り消し（0016 のまま。返金の文と、返す total を返金する額にした所だけ変えた）
-- -----------------------------------------------------------------------------
create or replace function public.admin_cancel_order(p_admin uuid, p_order uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o    public.orders;
  v_now  public.orders;
  v_paid boolean;
begin
  perform public.assert_admin(p_admin);
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 200 then
    raise exception 'pantia:bad_reason' using errcode = '22023';
  end if;
  select * into v_o from public.orders where id = p_order for update;
  if not found or v_o.status not in ('pending', 'paid', 'preparing', 'shipped') then
    raise exception 'pantia:bad_state';
  end if;
  v_paid := v_o.status <> 'pending';
  -- 取り消したあとの行（trigger が箱の料金を移したあとの額。返金するのはこの total）
  update public.orders
  set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason), needs_refund = v_paid
  where id = p_order
  returning * into v_now;
  if v_paid then
    update public.listings set sales_count = greatest(sales_count - 1, 0),
           status = case when status = 'sold'
                          and not exists (select 1 from public.listing_manual_sold m where m.listing_id = v_o.listing_id)
                         then 'private' else status end
    where id = v_o.listing_id;
    update public.profiles set purchase_count = greatest(purchase_count - 1, 0) where id = v_o.buyer_id;
    perform public.notify(v_o.seller_id, 'order', '注文が運営によりキャンセルされました', '注文 #' || v_o.order_no || '　' || btrim(p_reason),
      '/orders/' || v_o.id::text);
    perform public.post_system_message(v_o.seller_id, v_o.buyer_id, 'system',
      '注文 #' || v_o.order_no || ' は運営によりキャンセルされました（' || public.refund_notice(v_o, v_now) || '）', v_o.id, v_o.listing_id);
  end if;
  perform public.notify(v_o.buyer_id, 'order', '注文がキャンセルされました',
    '注文 #' || v_o.order_no || case when v_paid then '。' || public.refund_notice(v_o, v_now) || '。' else '' end, '/orders/' || v_o.id::text);
  perform public.audit(p_admin, 'order.cancel', 'order', p_order::text,
    jsonb_build_object('order_no', v_o.order_no, 'reason', left(btrim(p_reason), 200), 'refund', v_paid));
  return jsonb_build_object('order_no', v_o.order_no, 'needs_refund', v_paid, 'payment_method', v_o.payment_method,
                            'payment_ref', v_o.payment_ref, 'total', v_now.total);
end;
$$;
revoke all on function public.admin_cancel_order(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_cancel_order(uuid, uuid, text) to service_role;

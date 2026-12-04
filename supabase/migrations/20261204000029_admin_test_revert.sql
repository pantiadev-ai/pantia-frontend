-- =============================================================================
-- 0029 admin test revert — 運営がテストで買った注文を、管理画面のボタン1つで戻す（リリースまでの道具）
-- -----------------------------------------------------------------------------
-- 決まり
--   ・呼べるのは service_role だけ。最初の引数 p_admin を assert_admin で確かめる（ほかの admin_* と同じ。違えば 42501）
--   ・押すと: 注文を取り消す（返金の印は付けない）・数えた売上と販売数を戻す・商品を公開に戻す。お知らせ・メールは出さない
--   ・数えた物は注文の状態で違う（0004・0006・0011・0016 の作りから）
--       入金待ち（pending）              … まだ何も数えていない。取り消すだけ（1点物の押さえも外れる）
--       支払い済み・準備中・発送済み     … 入金の確定（mark_group_paid）で商品の販売数＋1・購入者の購入数＋1。両方を戻す
--       取引完了（completed）            … 上に加えて、完了（finish_order）で売手の台帳に受け取り額・売手の販売数＋1。
--                                          台帳は消さずに調整の行（adjustment・注文つき）で引き、売手の販売数を戻す
--       取り消し済み（cancelled）        … 取り消しの道（admin_cancel_order・seller_cancel_order・期限切れ・購入者の取り消し）が
--                                          数を戻し済み。返金の印を外し、商品を公開に戻すだけ（数は二重に引かない）
--   ・取り消しの理由は「テスト取引のため運営が取り消し（日付）」にする。'expired' でなくなるので、遅れて入金されても
--     注文は生き返らず、返金待ちになる（mark_group_paid の決まりのまま）
--   ・商品を公開に戻すのは、売り切れ（運営の手動の印が無い物）と非公開だけ。運営の非表示・削除・下書きはそのまま。
--     ほかの1点物の注文（取り消し以外）が押さえている商品は触らない（あとで本当に売れた物を公開に戻さない）。
--     売手がいま公開できない（停止・本人確認が切れた等）なら非公開にする（admin_unmark_sold と同じ）。
--     出品日（published_at）は残るので、フォロワーへの新着のお知らせ（listings_announce）は出ない
--   ・止める（何も変えない）:
--       もう戻した（test_reverted）・レビューがある（revert_review）・
--       受け取り額が入ったあとに売手の振込申請（申請中・振込済み）がある（revert_payout）・
--       引くと売手の残高が負になる（revert_balance）・台帳のこの注文の合計が状態と合わない（revert_ledger）
--   ・戻した印は order_test_reverts に1行（注文ごとに1回）。読めるのは service_role（管理画面）だけで、書けるのは関数だけ
--   ・記録は order.test_revert（元の状態・元の理由・返金の印・商品の状態の前後・引いた額）
--   ・本番の取引には使わない（確かめの窓にも書く）。返金の手続きはしない
--   ・レビューの投稿（post_review）と同時に走っても「レビューのある注文は戻さない」を守るため、post_review を作り直し、
--     注文の行を for share で押さえてから状態を見る（ほかは 0004 のまま）。戻しが先なら、投稿は戻しの確定を待ってから
--     取り消し済みを見て断る。投稿が先なら、戻しは投稿の確定を待ってからレビューを見て止まる
-- =============================================================================

create table public.order_test_reverts (
  order_id      uuid primary key references public.orders (id) on delete cascade,
  prev_status   text not null check (prev_status in ('pending', 'paid', 'preparing', 'shipped', 'completed', 'cancelled')),
  ledger_amount integer not null default 0 check (ledger_amount <= 0),
  reverted_by   uuid not null references public.profiles (id),
  reverted_at   timestamptz not null default now()
);
alter table public.order_test_reverts enable row level security;
revoke all on public.order_test_reverts from anon, authenticated;
revoke insert, update, delete, truncate on public.order_test_reverts from service_role;

create or replace function public.admin_revert_test_order(p_admin uuid, p_order uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o       public.orders;
  v_l       public.listings;
  v_counted boolean;  -- 商品の販売数・購入者の購入数を数えている（支払い済み〜完了）
  v_done    boolean;  -- 台帳に受け取り額・売手の販売数が入っている（完了）
  v_sum     integer;
  v_balance integer;
  v_to      text;     -- 商品の戻し先（変えないときは null）
  v_ledger  integer;
  v_reason  text := left('テスト取引のため運営が取り消し（' || to_char(now() at time zone 'Asia/Tokyo', 'YYYY-MM-DD') || '）', 200);
begin
  perform public.assert_admin(p_admin);
  -- 順番は mark_group_paid・admin_mark_sold と同じ「注文が先、出品があと」
  select * into v_o from public.orders where id = p_order for update;
  if not found then
    raise exception 'pantia:not_found';
  end if;
  if exists (select 1 from public.order_test_reverts r where r.order_id = p_order) then
    raise exception 'pantia:test_reverted' using hint = 'この注文はもうテスト取引として戻してあります';
  end if;
  if exists (select 1 from public.reviews r where r.order_id = p_order) then
    raise exception 'pantia:revert_review' using hint = 'レビューがある注文は戻せません';
  end if;
  v_counted := v_o.status in ('paid', 'preparing', 'shipped', 'completed');
  v_done := v_o.status = 'completed';
  v_ledger := case when v_done then -v_o.seller_net else 0 end;

  -- 台帳: 振込申請（request_payout）と同じ鍵で、売手の残高の読み書きを1本ずつにする
  perform pg_advisory_xact_lock(hashtext('pantia.payout:' || v_o.seller_id::text));
  select coalesce(sum(e.amount), 0) into v_sum from public.ledger_entries e where e.order_id = p_order;
  if v_sum <> -v_ledger then
    raise exception 'pantia:revert_ledger' using hint = '台帳のこの注文の合計が、注文の状態と合いません';
  end if;
  if v_done then
    if exists (select 1 from public.payouts p
               where p.user_id = v_o.seller_id and p.status in ('requested', 'paid') and p.requested_at >= v_o.completed_at) then
      raise exception 'pantia:revert_payout' using hint = '売上が入ったあとに、売手の振込申請があります';
    end if;
    select coalesce(sum(e.amount), 0) into v_balance from public.ledger_entries e where e.user_id = v_o.seller_id;
    if v_balance < v_o.seller_net then
      raise exception 'pantia:revert_balance' using hint = '引くと売手の残高が負になります';
    end if;
  end if;

  -- 注文
  update public.orders
  set status = 'cancelled', cancelled_at = coalesce(cancelled_at, now()), needs_refund = false, cancel_reason = v_reason
  where id = p_order;

  -- 商品
  select * into v_l from public.listings where id = v_o.listing_id for update;
  if (v_l.status = 'private'
      or (v_l.status = 'sold' and not exists (select 1 from public.listing_manual_sold m where m.listing_id = v_l.id)))
     and not exists (select 1 from public.orders o2
                     where o2.listing_id = v_l.id and o2.single_stock and o2.status <> 'cancelled' and o2.id <> p_order) then
    v_to := case when public.seller_is_public(v_l.seller_id) then 'published' else 'private' end;
    if v_to = v_l.status then
      v_to := null;
    end if;
  end if;
  if v_counted or v_to is not null then
    update public.listings
    set sales_count = case when v_counted then greatest(sales_count - 1, 0) else sales_count end,
        status = coalesce(v_to, status)
    where id = v_l.id;
  end if;

  -- 件数と台帳
  if v_counted then
    update public.profiles set purchase_count = greatest(purchase_count - 1, 0) where id = v_o.buyer_id;
  end if;
  if v_done then
    update public.profiles set sales_count = greatest(sales_count - 1, 0) where id = v_o.seller_id;
    insert into public.ledger_entries (user_id, kind, amount, order_id, note)
    values (v_o.seller_id, 'adjustment', v_ledger, v_o.id, left('テスト取引 #' || v_o.order_no || ' の取り消し', 100));
  end if;

  insert into public.order_test_reverts (order_id, prev_status, ledger_amount, reverted_by)
  values (p_order, v_o.status, v_ledger, p_admin);
  perform public.audit(p_admin, 'order.test_revert', 'order', p_order::text, jsonb_build_object(
    'order_no', v_o.order_no, 'prev_status', v_o.status, 'prev_reason', left(coalesce(v_o.cancel_reason, ''), 200),
    'prev_needs_refund', v_o.needs_refund, 'listing_id', v_l.id, 'listing_from', v_l.status,
    'listing_to', coalesce(v_to, v_l.status), 'ledger', v_ledger, 'counted', v_counted));
  return jsonb_build_object('order_no', v_o.order_no, 'prev_status', v_o.status,
                            'listing_status', coalesce(v_to, v_l.status), 'ledger', v_ledger);
end;
$$;
revoke all on function public.admin_revert_test_order(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_revert_test_order(uuid, uuid) to service_role;

-- レビューを書く（0004 のまま。注文の行を for share で押さえてから状態を見る所だけ変えた）
create or replace function public.post_review(p_order uuid, p_rating integer, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o  public.orders;
  v_id uuid;
begin
  if p_rating not between 1 and 5 or char_length(coalesce(p_body, '')) > 500 then
    raise exception 'pantia:bad_review' using errcode = '22023';
  end if;
  select * into v_o from public.orders
  where id = p_order and buyer_id = (select auth.uid()) and status = 'completed'
  for share;
  if not found or not exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.status = 'active') then
    raise exception 'pantia:bad_state';
  end if;
  begin
    insert into public.reviews (order_id, seller_id, buyer_id, listing_id, title, category, rating, body)
    values (v_o.id, v_o.seller_id, v_o.buyer_id, v_o.listing_id, v_o.title, v_o.category, p_rating, btrim(coalesce(p_body, '')))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'pantia:already_reviewed';
  end;
  update public.profiles set rating_sum = rating_sum + p_rating, rating_count = rating_count + 1 where id = v_o.seller_id;
  perform public.notify(v_o.seller_id, 'review', 'レビューが届きました', '★' || p_rating || '　' || v_o.title,
    '/sellers/' || v_o.seller_id::text);
  perform public.audit(v_o.buyer_id, 'review.post', 'review', v_id::text, jsonb_build_object('order_no', v_o.order_no, 'rating', p_rating));
  return v_id;
end;
$$;
revoke all on function public.post_review(uuid, integer, text) from public, anon;
grant execute on function public.post_review(uuid, integer, text) to authenticated;

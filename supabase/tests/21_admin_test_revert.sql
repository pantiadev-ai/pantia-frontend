-- 21 テスト取引を管理画面から戻す（0029 admin_revert_test_order）
-- 決まり:
--   ・押すと: 注文を取り消す（返金の印は付けない）・数えた売上と販売数を戻す・商品を公開に戻す。お知らせは出さない
--   ・状態ごとに戻す物が違う: 入金待ち＝取り消すだけ／支払い済み〜発送済み＝商品の販売数と購入者の購入数／
--     取引完了＝さらに売手の台帳（調整の行で引く）と売手の販売数／取り消し済み＝返金の印を外して商品を公開に戻すだけ
--   ・止める: 管理者でない（42501）・レビューがある・売上が入ったあとの振込申請・残高が負になる・台帳が状態と合わない・もう戻した
--   ・商品が削除・運営の非表示なら、そのまま。あとで本当に売れた商品は触らない。売手がいま公開できないなら非公開
create function pg_temp.co(p_buyer uuid, p_listing uuid) returns jsonb language plpgsql as $f$
declare r text;
begin
  r := pg_temp.val(null, 'service_role', format('select public.create_checkout(%L, %L::jsonb, %L, %L::jsonb)::text',
    p_buyer, jsonb_build_array(jsonb_build_object('listing_id', p_listing, 'options', '{}'::jsonb)), 'mock', pg_temp.addr()));
  if r like 'ERR %' then raise exception 'checkout 失敗: %', r; end if;
  return r::jsonb;
end $f$;
-- 買って、p_to の状態まで進める（pending / paid / preparing / shipped / completed）。注文の id を返す
create function pg_temp.order_to(p_buyer uuid, p_listing uuid, p_to text) returns uuid language plpgsql as $f$
declare j jsonb; o uuid; s uuid; r text;
begin
  j := pg_temp.co(p_buyer, p_listing);
  o := (j -> 'order_ids' ->> 0)::uuid;
  select seller_id into s from public.orders where id = o;
  if p_to = 'pending' then return o; end if;
  r := pg_temp.val(null, 'service_role', format('select public.mark_group_paid(%L, %L, %s)', j ->> 'group_id', 'pi_test', j ->> 'total'));
  if r is distinct from 'paid' then raise exception '入金に失敗: %', r; end if;
  if p_to = 'paid' then return o; end if;
  if p_to = 'preparing' then
    r := pg_temp.run(s, 'authenticated', format('select public.prepare_order(%L)', o));
    if r <> 'ok' then raise exception '準備に失敗: %', r; end if;
    return o;
  end if;
  r := pg_temp.run(s, 'authenticated', format('select public.ship_order(%L, %L, %L)', o, 'yamato', '1234-5678'));
  if r <> 'ok' then raise exception '発送に失敗: %', r; end if;
  if p_to = 'shipped' then return o; end if;
  r := pg_temp.run(p_buyer, 'authenticated', format('select public.complete_order(%L)', o));
  if r <> 'ok' then raise exception '受け取りに失敗: %', r; end if;
  return o;
end $f$;
-- 注文・商品・売手・購入者・売手の残高を1行の文に
create function pg_temp.snap(p_order uuid) returns text language sql as $f$
  select concat_ws(' ', 'o=' || o.status || '/' || o.needs_refund::text, 'l=' || l.status || '/' || l.sales_count,
    's=' || s.sales_count, 'b=' || b.purchase_count,
    'bal=' || (select coalesce(sum(e.amount), 0) from public.ledger_entries e where e.user_id = o.seller_id))
  from public.orders o
  join public.listings l on l.id = o.listing_id
  join public.profiles s on s.id = o.seller_id
  join public.profiles b on b.id = o.buyer_id
  where o.id = p_order;
$f$;
-- 管理画面と同じ道（service_role）で戻す。成功は 'ok'
create function pg_temp.rv(p_admin uuid, p_order uuid) returns text language sql as $f$
  select pg_temp.run(null, 'service_role', format('select public.admin_revert_test_order(%L, %L)', p_admin, p_order));
$f$;
-- 失敗したときの SQLSTATE（成功なら 00000）
create function pg_temp.state(p_uid uuid, p_role text, p_sql text) returns text language plpgsql as $f$
declare s text;
begin
  perform set_config('request.jwt.claims', coalesce(json_build_object('sub', p_uid, 'role', p_role)::text, ''), true);
  execute format('set local role %I', p_role);
  execute p_sql;
  execute 'reset role';
  return '00000';
exception when others then
  get stacked diagnostics s = returned_sqlstate;
  return s;
end $f$;
-- 使い捨ての売手・購入者・商品（数を人ごとに見るため、場面ごとに作る）
create function pg_temp.cast3(p_tag text, p_set text default '', out s uuid, out b uuid, out l uuid) language plpgsql as $f$
begin
  s := pg_temp.mkuser('売手' || p_tag, 'seller');
  b := pg_temp.mkuser('購入者' || p_tag, 'buyer');
  l := pg_temp.listing(s, 'published', p_set);
end $f$;
-- その人たちあてのお知らせの数
create function pg_temp.nc(variadic p_ids uuid[]) returns integer language sql as $f$
  select count(*)::integer from public.notifications where user_id = any(p_ids);
$f$;

do $t$
declare
  adm uuid; s uuid; b uuid; l uuid; o uuid; o2 uuid; b2 uuid;
  net integer; n0 integer; r text; j jsonb; snap0 text; st text;
  call text;
begin
  adm := pg_temp.mkuser('運営', 'buyer');
  insert into public.admin_users (user_id) values (adm);

  -- 取引完了 ------------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('完了');
  o := pg_temp.order_to(b, l, 'completed');
  select seller_net into net from public.orders where id = o;
  perform pg_temp.chk('C00 前: 完了・売り切れ・販売数1・売手の販売数1・購入数1・残高＝受け取り額',
    pg_temp.snap(o) = format('o=completed/false l=sold/1 s=1 b=1 bal=%s', net), pg_temp.snap(o));

  -- 呼べる人 --------------------------------------------------------------------------
  snap0 := pg_temp.snap(o);
  call := format('select public.admin_revert_test_order(%L, %L)', s, o);
  perform pg_temp.chk('P01 管理者でない id は 42501', pg_temp.state(null, 'service_role', call) = '42501',
    pg_temp.state(null, 'service_role', call));
  perform pg_temp.ng('P01b 管理者でない id は not_admin', null, 'service_role',
    format('select public.admin_revert_test_order(%L, %L)', b, o), 'not_admin');
  call := format('select public.admin_revert_test_order(%L, %L)', adm, o);
  perform pg_temp.chk('P02 画面（ログイン中の管理者）からは呼べない（42501）', pg_temp.state(adm, 'authenticated', call) = '42501',
    pg_temp.state(adm, 'authenticated', call));
  perform pg_temp.chk('P03 匿名からは呼べない（42501）', pg_temp.state(null, 'anon', call) = '42501', pg_temp.state(null, 'anon', call));
  perform pg_temp.chk('P04 拒否のあとデータはそのまま', pg_temp.snap(o) = snap0, pg_temp.snap(o));
  perform pg_temp.chk('P04b 拒否のあと戻しの印も記録も無い',
    not exists (select 1 from public.order_test_reverts x where x.order_id = o)
      and not exists (select 1 from public.audit_logs a where a.action = 'order.test_revert' and a.target_id = o::text), '');
  perform pg_temp.ng('P05 無い注文は not_found', null, 'service_role',
    format('select public.admin_revert_test_order(%L, %L)', adm, gen_random_uuid()), 'not_found');

  -- 取引完了を戻す ----------------------------------------------------------------------
  n0 := pg_temp.nc(s, b);
  r := pg_temp.val(null, 'service_role', format('select public.admin_revert_test_order(%L, %L)::text', adm, o));
  perform pg_temp.chk('C01 取引完了を戻せる', r not like 'ERR %', r);
  perform pg_temp.chk('C02 後: 取り消し・返金の印なし・公開・販売数0・売手の販売数0・購入数0・残高0',
    pg_temp.snap(o) = 'o=cancelled/false l=published/0 s=0 b=0 bal=0', pg_temp.snap(o));
  perform pg_temp.chk('C03 台帳は調整の行で受け取り額を引く（注文つき）',
    (select count(*) from public.ledger_entries e where e.order_id = o and e.kind = 'adjustment' and e.amount = -net) = 1, '');
  perform pg_temp.chk('C04 取り消しの理由はテスト取引。取り消しの日時が入る',
    (select cancel_reason like 'テスト取引のため運営が取り消し%' and cancelled_at is not null from public.orders where id = o),
    (select cancel_reason from public.orders where id = o));
  perform pg_temp.chk('C05 お知らせを出さない', pg_temp.nc(s, b) = n0, (pg_temp.nc(s, b) - n0)::text);
  perform pg_temp.chk('C06 記録は order.test_revert（実行した管理者・元の状態）',
    exists (select 1 from public.audit_logs a where a.action = 'order.test_revert' and a.actor_id = adm
              and a.target_id = o::text and a.detail ->> 'prev_status' = 'completed'), '');
  if r not like 'ERR %' then
    j := r::jsonb;
    perform pg_temp.chk('C07 戻り値に商品の戻し先と引いた額', j ->> 'listing_status' = 'published' and (j ->> 'ledger')::integer = -net, r);
  else
    perform pg_temp.chk('C07 戻り値に商品の戻し先と引いた額', false, r);
  end if;
  perform pg_temp.chk('C08 戻しの印が1行', (select count(*) from public.order_test_reverts x where x.order_id = o) = 1, '');
  perform pg_temp.ng('C09 2回目は断る', null, 'service_role', format('select public.admin_revert_test_order(%L, %L)', adm, o), 'test_reverted');
  perform pg_temp.chk('C10 2回押しても二重に引かない',
    pg_temp.snap(o) = 'o=cancelled/false l=published/0 s=0 b=0 bal=0'
      and (select count(*) from public.ledger_entries e where e.order_id = o) = 2, pg_temp.snap(o));

  -- 支払い済み・発送の準備中・発送済み ---------------------------------------------------
  foreach st in array array['paid', 'preparing', 'shipped'] loop
    select * into s, b, l from pg_temp.cast3(st);
    o := pg_temp.order_to(b, l, st);
    perform pg_temp.chk('D00 ' || st || ' 前: 売り切れ・販売数1・購入数1・台帳0',
      pg_temp.snap(o) = format('o=%s/false l=sold/1 s=0 b=1 bal=0', st), pg_temp.snap(o));
    n0 := pg_temp.nc(s, b);
    r := pg_temp.rv(adm, o);
    perform pg_temp.chk('D01 ' || st || ' を戻せる', r = 'ok', r);
    perform pg_temp.chk('D02 ' || st || ' 後: 取り消し・公開・販売数0・購入数0',
      pg_temp.snap(o) = 'o=cancelled/false l=published/0 s=0 b=0 bal=0', pg_temp.snap(o));
    perform pg_temp.chk('D03 ' || st || ' 台帳の行を足さない', not exists (select 1 from public.ledger_entries e where e.order_id = o), '');
    perform pg_temp.chk('D04 ' || st || ' お知らせを出さない', pg_temp.nc(s, b) = n0, (pg_temp.nc(s, b) - n0)::text);
  end loop;

  -- 入金待ち ----------------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('入金待ち');
  j := pg_temp.co(b, l);
  o := (j -> 'order_ids' ->> 0)::uuid;
  perform pg_temp.chk('W00 前: 入金待ち・公開・数は0', pg_temp.snap(o) = 'o=pending/false l=published/0 s=0 b=0 bal=0', pg_temp.snap(o));
  r := pg_temp.rv(adm, o);
  perform pg_temp.chk('W01 入金待ちを戻せる', r = 'ok', r);
  perform pg_temp.chk('W02 後: 取り消し・公開のまま・数は0のまま', pg_temp.snap(o) = 'o=cancelled/false l=published/0 s=0 b=0 bal=0', pg_temp.snap(o));
  perform pg_temp.chk('W03 商品の押さえが外れる（入金待ちの注文が残らない）',
    not exists (select 1 from public.orders x where x.listing_id = l and x.status = 'pending'), '');
  r := pg_temp.val(null, 'service_role', format('select public.mark_group_paid(%L, %L, %s)', j ->> 'group_id', 'pi_late', j ->> 'total'));
  perform pg_temp.chk('W04 戻したあとに遅れて入金されても生き返らず、返金待ちになる',
    r = 'refund_needed' and pg_temp.snap(o) = 'o=cancelled/true l=published/0 s=0 b=0 bal=0', r || ' ' || pg_temp.snap(o));

  -- 取り消し済み（運営が支払い済みを取り消した。商品は非公開・返金の印あり） ----------------
  select * into s, b, l from pg_temp.cast3('取消済');
  o := pg_temp.order_to(b, l, 'paid');
  perform pg_temp.ok('X00 運営が取り消す（今までの道）', null, 'service_role',
    format('select public.admin_cancel_order(%L, %L, %L)', adm, o, 'テスト'));
  perform pg_temp.chk('X01 前: 取り消し・返金の印あり・商品は非公開・販売数0・購入数0',
    pg_temp.snap(o) = 'o=cancelled/true l=private/0 s=0 b=0 bal=0', pg_temp.snap(o));
  n0 := pg_temp.nc(s, b);
  r := pg_temp.rv(adm, o);
  perform pg_temp.chk('X02 取り消し済みも戻せる', r = 'ok', r);
  perform pg_temp.chk('X03 後: 返金の印を外し、商品を公開に戻す。数は二重に引かない',
    pg_temp.snap(o) = 'o=cancelled/false l=published/0 s=0 b=0 bal=0', pg_temp.snap(o));
  perform pg_temp.chk('X04 お知らせを出さない', pg_temp.nc(s, b) = n0, (pg_temp.nc(s, b) - n0)::text);

  -- 取り消し済み（入金の期限切れ） ------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('期限切れ');
  o := pg_temp.order_to(b, l, 'pending');
  update public.orders set expires_at = now() - interval '1 minute' where id = o;
  perform pg_temp.ok('Y00 期限切れで取り消す（今までの道）', null, 'service_role', 'select count(*) from public.cancel_expired_orders()');
  r := pg_temp.rv(adm, o);
  perform pg_temp.chk('Y01 期限切れの取り消し済みも戻せる。数はそのまま',
    r = 'ok' and pg_temp.snap(o) = 'o=cancelled/false l=published/0 s=0 b=0 bal=0', r || ' ' || pg_temp.snap(o));
  perform pg_temp.chk('Y02 取り消しの理由はテスト取引に変わる（遅れた入金で生き返らない）',
    (select cancel_reason like 'テスト取引%' from public.orders where id = o), (select cancel_reason from public.orders where id = o));

  -- 在庫が複数の商品の取引完了 ------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('複数', $s$stock_mode = 'multiple'$s$);
  o := pg_temp.order_to(b, l, 'completed');
  select seller_net into net from public.orders where id = o;
  perform pg_temp.chk('M00 前: 在庫が複数の物は公開のまま',
    pg_temp.snap(o) = format('o=completed/false l=published/1 s=1 b=1 bal=%s', net), pg_temp.snap(o));
  r := pg_temp.rv(adm, o);
  perform pg_temp.chk('M01 後: 公開のまま・数と残高を戻す', r = 'ok' and pg_temp.snap(o) = 'o=cancelled/false l=published/0 s=0 b=0 bal=0',
    r || ' ' || pg_temp.snap(o));

  -- 商品が削除済み ----------------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('削除');
  o := pg_temp.order_to(b, l, 'completed');
  perform pg_temp.ok('E00 売手が売り切れの商品を消す', s, 'authenticated', format('select public.delete_my_listing(%L)', l));
  r := pg_temp.val(null, 'service_role', format('select public.admin_revert_test_order(%L, %L)::text', adm, o));
  perform pg_temp.chk('E01 商品は削除のまま。注文と売上は戻す',
    r not like 'ERR %' and pg_temp.snap(o) = 'o=cancelled/false l=deleted/0 s=0 b=0 bal=0', r || ' ' || pg_temp.snap(o));
  perform pg_temp.chk('E02 戻り値の商品の状態は deleted', r not like 'ERR %' and r::jsonb ->> 'listing_status' = 'deleted', r);

  -- 運営の非表示 ------------------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('非表示');
  o := pg_temp.order_to(b, l, 'paid');
  perform pg_temp.ok('H00 運営が非表示にする', null, 'service_role',
    format('select public.admin_set_listing_status(%L, %L, %L, %L)', adm, l, 'hidden', 'x'));
  r := pg_temp.rv(adm, o);
  perform pg_temp.chk('H01 運営の非表示はそのまま。数は戻す', r = 'ok' and pg_temp.snap(o) = 'o=cancelled/false l=hidden/0 s=0 b=0 bal=0',
    r || ' ' || pg_temp.snap(o));

  -- あとで本当に売れた商品 ------------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('売れ直し');
  o := pg_temp.order_to(b, l, 'paid');
  perform pg_temp.ok('R00 運営が取り消す', null, 'service_role', format('select public.admin_cancel_order(%L, %L, %L)', adm, o, 'テスト'));
  perform pg_temp.ok('R00b 売手が公開し直す', s, 'authenticated', format('update public.listings set status = %L where id = %L', 'published', l));
  b2 := pg_temp.mkuser('購入者売れ直し2', 'buyer');
  o2 := pg_temp.order_to(b2, l, 'paid');
  r := pg_temp.rv(adm, o);
  perform pg_temp.chk('R01 あとで本当に売れた商品は売り切れのまま（公開に戻さない）',
    r = 'ok' and (select status || '/' || sales_count from public.listings where id = l) = 'sold/1',
    r || ' ' || (select status || '/' || sales_count from public.listings where id = l));
  perform pg_temp.chk('R02 本当の注文と購入者の数はそのまま',
    (select status from public.orders where id = o2) = 'paid' and (select purchase_count from public.profiles where id = b2) = 1, '');

  -- 売手がいま公開できない ---------------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('停止');
  o := pg_temp.order_to(b, l, 'paid');
  update public.profiles set status = 'suspended' where id = s;
  r := pg_temp.rv(adm, o);
  perform pg_temp.chk('N01 売手がいま公開できないなら非公開にする',
    r = 'ok' and pg_temp.snap(o) = 'o=cancelled/false l=private/0 s=0 b=0 bal=0', r || ' ' || pg_temp.snap(o));

  -- 止める: レビュー ----------------------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('レビュー');
  o := pg_temp.order_to(b, l, 'completed');
  perform pg_temp.ok('V00 購入者がレビューを書く', b, 'authenticated', format('select public.post_review(%L, 5, %L)', o, 'よかった'));
  snap0 := pg_temp.snap(o);
  perform pg_temp.ng('V01 レビューがある注文は止める', null, 'service_role',
    format('select public.admin_revert_test_order(%L, %L)', adm, o), 'revert_review');
  perform pg_temp.chk('V02 止めたあとデータはそのまま', pg_temp.snap(o) = snap0, pg_temp.snap(o));
  -- 同時に走ったとき: レビューの投稿は注文の行を押さえてから状態を見る（戻しの for update と並ぶ）
  perform pg_temp.chk('V03 post_review は注文の行を for share で押さえる',
    (select prosrc from pg_proc where oid = to_regprocedure('public.post_review(uuid,integer,text)')) like '%for share%', '');
  select * into s, b, l from pg_temp.cast3('戻し後レビュー');
  o := pg_temp.order_to(b, l, 'completed');
  r := pg_temp.rv(adm, o);
  perform pg_temp.ng('V04 戻したあとの注文にはレビューを書けない', b, 'authenticated',
    format('select public.post_review(%L, 5, %L)', o, 'x'), 'bad_state');
  perform pg_temp.ok('V05 ふつうの取引完了の注文には今までどおり書ける', b, 'authenticated',
    format('select public.post_review(%L, 4, %L)', pg_temp.order_to(b, pg_temp.listing(s), 'completed'), 'ありがとう'));

  -- 止める: 売上が入ったあとの振込申請 -------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('振込');
  o := pg_temp.order_to(b, l, 'completed');
  select seller_net into net from public.orders where id = o;
  insert into public.payouts (user_id, amount, fee, net, bank_name, branch_name, account_type, account_number, account_last4, holder_kana)
  values (s, net, 0, net, 'テスト銀行', '本店', 'ordinary', '1234567', '4567', 'テスト');
  insert into public.ledger_entries (user_id, kind, amount, note) values (s, 'payout', -net, '振込申請');
  snap0 := pg_temp.snap(o);
  perform pg_temp.ng('F01 売上が入ったあとに振込申請があれば止める', null, 'service_role',
    format('select public.admin_revert_test_order(%L, %L)', adm, o), 'revert_payout');
  perform pg_temp.chk('F02 止めたあとデータはそのまま', pg_temp.snap(o) = snap0, pg_temp.snap(o));

  -- 止めない: 売上が入る前の振込（振込済み） ------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('前の振込');
  insert into public.ledger_entries (user_id, kind, amount, note) values (s, 'adjustment', 5000, '前の売上');
  insert into public.payouts (user_id, amount, fee, net, bank_name, branch_name, account_type, account_number, account_last4, holder_kana,
                              status, requested_at, decided_at)
  values (s, 5000, 250, 4750, 'テスト銀行', '本店', 'ordinary', '1234567', '4567', 'テスト', 'paid', now() - interval '1 day', now() - interval '1 day');
  insert into public.ledger_entries (user_id, kind, amount, note) values (s, 'payout', -5000, '振込申請');
  o := pg_temp.order_to(b, l, 'completed');
  r := pg_temp.rv(adm, o);
  perform pg_temp.chk('F03 売上が入る前の振込は止めない', r = 'ok' and pg_temp.snap(o) = 'o=cancelled/false l=published/0 s=0 b=0 bal=0',
    r || ' ' || pg_temp.snap(o));

  -- 止める: 引くと残高が負になる --------------------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('残高');
  o := pg_temp.order_to(b, l, 'completed');
  insert into public.ledger_entries (user_id, kind, amount, note) values (s, 'adjustment', -100, '別の差し引き');
  snap0 := pg_temp.snap(o);
  perform pg_temp.ng('G01 引くと残高が負になるなら止める', null, 'service_role',
    format('select public.admin_revert_test_order(%L, %L)', adm, o), 'revert_balance');
  perform pg_temp.chk('G02 止めたあとデータはそのまま', pg_temp.snap(o) = snap0, pg_temp.snap(o));

  -- 止める: 台帳の注文の合計が状態と合わない ---------------------------------------------------------------------
  select * into s, b, l from pg_temp.cast3('台帳');
  o := pg_temp.order_to(b, l, 'completed');
  insert into public.ledger_entries (user_id, kind, amount, order_id, note) values (s, 'adjustment', 500, o, '上乗せ');
  snap0 := pg_temp.snap(o);
  perform pg_temp.ng('G03 台帳の注文の合計が状態と合わなければ止める', null, 'service_role',
    format('select public.admin_revert_test_order(%L, %L)', adm, o), 'revert_ledger');
  perform pg_temp.chk('G04 止めたあとデータはそのまま', pg_temp.snap(o) = snap0, pg_temp.snap(o));
end $t$;

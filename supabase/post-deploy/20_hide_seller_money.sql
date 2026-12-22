-- =============================================================================
-- 新しいアプリ（0035 の seller_order_money で出品者の額を読む版）を本番に出して動きを確かめた「あと」に流す
--   ・注文の手数料の率・手数料・入金額を、画面の利用者（購入者・出品者）に表から読ませない
--     （店舗の率 10% から、購入者が出品者が店舗かを知れてしまうため。SECURITY.md の「店舗の印」）
--   ・出品者は public.seller_order_money(uuid[]) で自分の注文の分だけ読む。運営の画面は service_role で読む（変わらない）
--   ・出品者の負担（seller_charge）は 0035 で足した列で、初めから画面の利用者に select の許可を渡していない（ここでは触らない）
--   ・前のアプリ（今の main）はこの3つを表から読むので、先に流すと取引の画面・売上の画面が開かなくなる
--   ・戻すとき: grant select (fee_rate, fee, seller_net) on public.orders to authenticated;
--   ・前の出品者の取り消し seller_cancel_order(uuid, text)（確認で見せた額を照らさない）も、画面から呼べなくする。
--     新しいアプリは seller_cancel_order_shown（見せた額が必ず要る）だけを呼ぶ。前のアプリは前の関数を呼ぶので、先に流すと
--     出品者の取り消しができなくなる（0035 の 14。6回目の再点検 P2）。運営の admin_cancel_order は service_role だけなので触らない
--   ・戻すとき: grant execute on function public.seller_cancel_order(uuid, text) to authenticated;
-- =============================================================================
revoke select (fee_rate, fee, seller_net) on public.orders from authenticated;
revoke execute on function public.seller_cancel_order(uuid, text) from public, anon, authenticated;

-- 確かめ: 3つとも authenticated の select の許可が無い（3 行とも false）。関数は authenticated が呼べる（true）
select c.column_name, has_column_privilege('authenticated', 'public.orders', c.column_name, 'SELECT') as authenticated_can_read
from (values ('fee_rate'), ('fee'), ('seller_net')) c(column_name);
select has_function_privilege('authenticated', 'public.seller_order_money(uuid[])', 'EXECUTE') as seller_money_callable;
-- 確かめ: 前の出品者の取り消しは画面から呼べない（3つとも false）。新しい入口は呼べる（true）
select has_function_privilege('authenticated', 'public.seller_cancel_order(uuid,text)', 'EXECUTE') as old_cancel_authenticated,
       has_function_privilege('anon', 'public.seller_cancel_order(uuid,text)', 'EXECUTE') as old_cancel_anon,
       has_function_privilege('public', 'public.seller_cancel_order(uuid,text)', 'EXECUTE') as old_cancel_public,
       has_function_privilege('authenticated', 'public.seller_cancel_order_shown(uuid,text,jsonb)', 'EXECUTE') as new_cancel_callable;

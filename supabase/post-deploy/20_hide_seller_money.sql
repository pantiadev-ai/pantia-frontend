-- =============================================================================
-- 新しいアプリ（0035 の seller_order_money で出品者の額を読む版）を本番に出して動きを確かめた「あと」に流す
--   ・注文の手数料の率・手数料・入金額を、画面の利用者（購入者・出品者）に表から読ませない
--     （店舗の率 10% から、購入者が出品者が店舗かを知れてしまうため。SECURITY.md の「店舗の印」）
--   ・出品者は public.seller_order_money(uuid[]) で自分の注文の分だけ読む。運営の画面は service_role で読む（変わらない）
--   ・出品者の負担（seller_charge）は 0035 で足した列で、初めから画面の利用者に select の許可を渡していない（ここでは触らない）
--   ・前のアプリ（今の main）はこの3つを表から読むので、先に流すと取引の画面・売上の画面が開かなくなる
--   ・戻すとき: grant select (fee_rate, fee, seller_net) on public.orders to authenticated;
-- =============================================================================
revoke select (fee_rate, fee, seller_net) on public.orders from authenticated;

-- 確かめ: 3つとも authenticated の select の許可が無い（3 行とも false）。関数は authenticated が呼べる（true）
select c.column_name, has_column_privilege('authenticated', 'public.orders', c.column_name, 'SELECT') as authenticated_can_read
from (values ('fee_rate'), ('fee'), ('seller_net')) c(column_name);
select has_function_privilege('authenticated', 'public.seller_order_money(uuid[])', 'EXECUTE') as seller_money_callable;

/* 注文管理の一覧で、もうテスト取引として戻した注文（order_test_reverts・0029）を見分ける */
import "server-only";
import type { createServiceClient } from "@/lib/supabase/service";

type Service = ReturnType<typeof createServiceClient>;

/** 渡した注文のうち、もう戻した物の id。読めなかったときは空（ボタンが出るだけで、DB が2回目を止める） */
export async function testRevertedIds(service: Service, orderIds: string[]): Promise<Set<string>> {
  if (orderIds.length === 0) return new Set();
  const { data, error } = await service.from("order_test_reverts").select("order_id").in("order_id", orderIds);
  if (error) console.error("[admin] test reverts", error.message);
  return new Set((data ?? []).map((r) => r.order_id));
}

/* 運営の口座への振込の振込先（site_settings の transfer_*）。管理画面のサイト設定で決める。
   利用者には列の権限が無いので service_role で読む。読むのは振込の案内（/checkout/transfer）と購入の流れ（/how-to-buy）だけ。 */
import "server-only";
import { createServiceClient } from "@/lib/supabase/service";

export type TransferAccount = { bank: string; branch: string; type: string; number: string; holder: string };

/** 振込先。銀行名か口座番号が空なら null。読めなかったら投げる */
export async function loadTransferAccount(): Promise<TransferAccount | null> {
  const { data, error } = await createServiceClient()
    .from("site_settings")
    .select("transfer_bank, transfer_branch, transfer_type, transfer_number, transfer_holder")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || !data.transfer_bank || !data.transfer_number) return null;
  return {
    bank: data.transfer_bank,
    branch: data.transfer_branch,
    type: data.transfer_type === "checking" ? "当座" : "普通",
    number: data.transfer_number,
    holder: data.transfer_holder,
  };
}

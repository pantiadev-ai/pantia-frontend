"use client";
/* 商品ページの「出品者の負担の代理配送か」を、購入欄（PurchasePanel）の最新の見積もりにそろえる（3回目の再点検 P2）。
   ページは出品の印（listings.anonymous_only）で初めの値を決め、購入欄が見積もりを取り直すたびに値を替える。
   印（バッジ）と「配送方法と追加料金」の代理配送の行は、ここから読んで出し分ける。 */
import { createContext, useContext, useState, type ReactNode } from "react";

type Value = { sellerProxy: boolean; setSellerProxy: (v: boolean) => void };

const Ctx = createContext<Value | null>(null);

export function ProxyDesignationProvider({ initial, children }: { initial: boolean; children: ReactNode }) {
  const [sellerProxy, setSellerProxy] = useState(initial);
  return <Ctx.Provider value={{ sellerProxy, setSellerProxy }}>{children}</Ctx.Provider>;
}

/** 購入欄が最新の見積もりの区分を知らせる先（ページの外で使うときは何もしない） */
export function useSetSellerProxy(): (v: boolean) => void {
  return useContext(Ctx)?.setSellerProxy ?? noop;
}

/** 出品者の負担の代理配送なら seller、そうでなければ other を出す（ページの外で使うときは initial で決める） */
export function SellerProxySwitch({ seller, other = null, initial = false }: { seller: ReactNode; other?: ReactNode; initial?: boolean }) {
  const v = useContext(Ctx);
  return <>{(v ? v.sellerProxy : initial) ? seller : other}</>;
}

function noop() {}

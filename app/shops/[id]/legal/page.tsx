/* 店舗の特定商取引法に基づく表記（公開・ログインなしで見られる。0037 の shop_legal）。
   店舗プランの販売では、販売業者は店舗。承認済みの店でなければ 404。運営の /legal と同じ部品（StaticShell・Section・Table）で出す。
   電話番号は、店舗が「出さない」を選んだときは「請求があれば遅滞なく開示します」と出す。 */
import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Hero, Section, StaticShell, Table } from "@/components/static/StaticParts";
import { dateJst } from "@/lib/format";
import { isUuid } from "@/lib/search";
import { legalPhoneText } from "@/lib/shop-rules";
import { SITE_NAME } from "@/lib/site";
import { createClient } from "@/lib/supabase/server";

type Legal = {
  shop_id: string;
  name: string;
  rep_name: string;
  address: string;
  phone: string | null;
  email: string;
  legal_price: string;
  legal_shipping: string;
  legal_payment: string;
  legal_delivery: string;
  legal_returns: string;
  updated_at: string;
};

const getLegal = cache(async (id: string): Promise<Legal | null> => {
  if (!isUuid(id)) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("shop_legal", { p_shop: id });
  if (error) {
    console.error("[shop] shop_legal", error.code);
    return null;
  }
  return ((Array.isArray(data) ? data[0] : data) as Legal | undefined) ?? null;
});

export async function generateMetadata({ params }: PageProps<"/shops/[id]/legal">): Promise<Metadata> {
  const l = await getLegal((await params).id);
  return {
    title: l ? `特定商取引法に基づく表記（${l.name}）` : "特定商取引法に基づく表記",
    robots: { index: false, follow: true },
  };
}

const TOC = [
  { id: "s1", label: "1. 販売業者" },
  { id: "s2", label: "2. 代金と支払い" },
  { id: "s3", label: "3. 引き渡し・返品" },
];

const pre = (k: string, s: string) => (
  <span key={k} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
    {s}
  </span>
);

export default async function ShopLegalPage({ params }: PageProps<"/shops/[id]/legal">) {
  const l = await getLegal((await params).id);
  if (!l) notFound();
  const updated = dateJst(l.updated_at);

  return (
    <StaticShell toc={TOC} updated={updated}>
      <Hero icon="🏪" title="特定商取引法に基づく表記" updated={`最終更新：${updated}`}>
        この表記は、{SITE_NAME}の店舗プランで販売する「{l.name}」のものです。
        <br />
        サイトの運営者の表記は<Link href="/legal">こちら</Link>です。
      </Hero>

      <Section id="s1" num={1} icon="🏪" title="販売業者">
        <Table
          head={["項目", "内容"]}
          rows={[
            ["販売業者", pre("n", l.name)],
            // 代表者名は登録で聞かない（0046）。空なら行を出さない
            ...(l.rep_name ? [["代表者", pre("r", l.rep_name)] as [string, ReactNode]] : []),
            ["所在地", pre("a", l.address)],
            ["電話番号", pre("t", legalPhoneText(l.phone))],
            ["メールアドレス", pre("m", l.email)],
          ]}
        />
      </Section>

      <Section id="s2" num={2} icon="💴" title="代金と支払い">
        <Table
          head={["項目", "内容"]}
          rows={[
            ["販売価格", pre("p", l.legal_price)],
            ["商品代金以外の必要料金", pre("s", l.legal_shipping)],
            ["支払いの方法と時期", pre("y", l.legal_payment)],
          ]}
        />
      </Section>

      <Section id="s3" num={3} icon="📦" title="引き渡し・返品">
        <Table
          head={["項目", "内容"]}
          rows={[
            ["引き渡しの時期", pre("d", l.legal_delivery)],
            ["返品・交換", pre("x", l.legal_returns)],
          ]}
        />
      </Section>
    </StaticShell>
  );
}

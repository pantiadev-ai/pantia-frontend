/* 特定商取引法に基づく表記。運営者の情報は、運営会社から受け取った特商法の文（2026-12-07）のとおり。
   会社名と運営統括責任者名は、先方の依頼（2026-12-29）で画像にした。文字に戻さない。変えるときは SVG を作り直す（Noto Sans JP・太さ500 の輪郭） */
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import officerImage from "@/components/static/legal-officer.svg";
import operatorImage from "@/components/static/legal-operator.svg";
import { Hero, Section, StaticShell, Table } from "@/components/static/StaticParts";
import { payLimitText, payMethods } from "@/components/static/facts";
import { feePercentLabel } from "@/lib/fee-rate";
import { yen } from "@/lib/format";
import { getSettings } from "@/lib/settings";
import { ANONYMOUS_FEE_PER_BOX_SHORT, PROXY_FEE_NAME, PROXY_NAME, proxyFeeYen, shippingChargeText } from "@/lib/shipping";
import { SITE_NAME } from "@/lib/site";

export const metadata: Metadata = {
  title: "特定商取引法に基づく表記",
  description: `${SITE_NAME}の特定商取引法に基づく表記です。`,
};

/** 運営者の情報を入れた日（利用規約の日付とは別に持つ） */
const LEGAL_UPDATED = "2026年12月29日";

const TOC = [
  { id: "l1", label: "1. 運営者の情報" },
  { id: "l2", label: "2. 代金と支払い" },
  { id: "l3", label: "3. 引き渡し・返品" },
];

export default async function LegalPage() {
  const s = await getSettings();
  // 販売手数料の率は出品者ごと（店舗の出品者は店舗の率。lib/fee-rate.ts）
  const feePct = feePercentLabel(s.feeRate);
  const shopPct = feePercentLabel(s.shopFeeRate);
  const available = await payMethods();
  const methods = available.map((m) => m.name).join("、");
  const payLimit = payLimitText(available);

  return (
    <StaticShell toc={TOC} updated={LEGAL_UPDATED}>
      <Hero icon="🏢" title="特定商取引法に基づく表記" updated={`最終更新：${LEGAL_UPDATED}`}>
        {SITE_NAME}は、出品者と購入者をつなぐ個人間取引の場です。
        <br />
        各商品の販売者は、それぞれの出品者です。運営会社は、取引の場とサービス手数料・代理配送にかかわる役務を提供します。
      </Hero>

      <Section id="l1" num={1} icon="🏢" title="運営者の情報">
        <Table
          head={["項目", "内容"]}
          rows={[
            ["サービス名", SITE_NAME],
            ["運営事業者（販売業者）", <Image key="o" className="legal-name" src={operatorImage} alt="運営事業者の会社名（画像。読めないときはお問い合わせください）" unoptimized />],
            ["運営統括責任者", <Image key="n" className="legal-name" src={officerImage} alt="運営統括責任者の氏名（画像。読めないときはお問い合わせください）" unoptimized />],
            ["所在地", <span key="a">〒980-0013<br />宮城県仙台市青葉区花京院2-1-61 オークツリー仙台2階</span>],
            ["電話番号", <span key="t">070-8556-1794<br />※お電話でのお問い合わせは受け付けておりません。お問い合わせは下記メールアドレスまでお願いいたします。</span>],
            ["メールアドレス", <a key="m" href="mailto:info@pan-tia.com">info@pan-tia.com</a>],
            ["お問い合わせ", <Link key="c" href="/contact">お問い合わせフォーム</Link>],
          ]}
        />
      </Section>

      <Section id="l2" num={2} icon="💴" title="代金と支払い">
        <Table
          head={["項目", "内容"]}
          rows={[
            ["販売価格", "各商品ページに表示した金額（出品者が決めます）"],
            [
              "商品代金以外の料金",
              `オプションを選んだ場合のみ：着用日数の延長 1日${yen(s.extendFeePerDay)}、動画 ${yen(s.videoFee)}、${PROXY_NAME}を選んだときの${PROXY_FEE_NAME} ${proxyFeeYen(s.anonymousFee)}（購入者の負担のときだけ。${ANONYMOUS_FEE_PER_BOX_SHORT}）。${shippingChargeText()}。インターネットの通信料はお客さまのご負担です`,
            ],
            ["支払い方法", methods || "ただいま準備中です"],
            ["支払いの時期", payLimit ? `注文のときにお支払いください（期限：${payLimit}）` : "注文のときにお支払いください"],
            ["出品者の手数料", `取引が完了したときに、売上からサービス手数料 ${feePct}（店舗の出品者は ${shopPct}）を差し引きます。手数料は送料にはかかりません。出品者が「${PROXY_NAME}で送る」を選んだ商品は、${PROXY_FEE_NAME}と、レターパックライトのときは運営からお届け先への送料（1枚分）を売上から差し引きます（着払いのときの運営からお届け先への送料は、購入者が受け取りのときに払います）。振込の申請は ${yen(s.minPayout)} から`],
          ]}
        />
      </Section>

      <Section id="l3" num={3} icon="📦" title="引き渡し・返品">
        <Table
          head={["項目", "内容"]}
          rows={[
            [
              "引き渡しの時期",
              `お支払いを確かめたあと、各商品ページに記載の発送目安に従って出品者が発送します（${PROXY_NAME}の注文は、運営の送り先に届いたあと、運営がお届け先へ発送します）。カテゴリが「画像・動画」の商品は配送がなく、お支払いを確かめたあと、商品ページに記載の目安に従って出品者が取引のメッセージでお渡しします（送料はかかりません）`,
            ],
            [
              "返品・キャンセル",
              <>
                商品の性質上、お支払い後の購入者都合による返品・キャンセルはお受けできません。商品説明と大きく異なる・届かないなどの場合は
                <Link href="/contact">お問い合わせ</Link>ください。詳しくは<Link href="/terms#s9">利用規約 9</Link>をご覧ください
              </>,
            ],
            ["動作環境", "最新版の Safari・Chrome・Edge・Firefox"],
            ["ご利用の条件", "18歳以上で、本人確認が済んだ方に限ります"],
          ]}
        />
      </Section>
    </StaticShell>
  );
}

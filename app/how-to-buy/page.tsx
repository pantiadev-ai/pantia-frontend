/* 購入の流れ（先方の依頼 2026-12-07「利用規約と同様のレイアウトで購入の流れページ追加」）。
   先方の文（スプレッドシート）をもとに、このサイトの実際の画面・ボタンの名前に合わせた。
   支払い方法・期限・振込先・オプションの料金・自動の取引完了の日数は、文に書き込まず設定から出す
   （出どころは特商法・利用規約と同じ: payMethods・payLimitText・getSettings。振込先は site_settings の transfer_*）。 */
import type { Metadata } from "next";
import Link from "next/link";
import { Flow, Hero, Q, Rule, RuleList, Section, StaticShell, Sub, Table } from "@/components/static/StaticParts";
import { KYC_DOCS_TEXT, kycMethodText, payLimitText, payMethods } from "@/components/static/facts";
import { MAX_PER_CHECKOUT } from "@/lib/commerce";
import { publicEnv } from "@/lib/env";
import { yen } from "@/lib/format";
import { getSettings } from "@/lib/settings";
import {
  ANONYMOUS_FEE_PER_BOX_SHORT,
  COD_NOTE,
  OFFERED_SHIP_METHODS,
  PROXY_BURDEN_RULE,
  PROXY_FEE_NAME,
  PROXY_NAME,
  autoCompleteDaysFor,
  boxShipFee,
  buyerProxyFee,
  proxyFeeYen,
  shipChoiceLabel,
  shipFeeText,
  shipMethodsFor,
  shippingChargeText,
} from "@/lib/shipping";
import { SITE_NAME } from "@/lib/site";
import { loadTransferAccount, type TransferAccount } from "@/lib/transfer-account";

export const metadata: Metadata = {
  title: "購入の流れ",
  description: `${SITE_NAME}でのお買い物の手順。会員登録・本人確認から、お支払い・商品の受け取り・取引の完了まで。`,
};

/** このページの最終更新日（文を変えたらここを直す） */
const UPDATED = "2026年12月21日";

/** 先方の文の問い合わせ窓口（スプレッドシートのまま） */
const CONTACT_MAIL = "info@pan-tia.com";

const TOC = [
  { id: "step1", label: "STEP 1. 会員登録・ログイン" },
  { id: "step2", label: "STEP 2. 本人確認" },
  { id: "step3", label: "STEP 3. 商品を探す" },
  { id: "step4", label: "STEP 4. 購入手続き・支払い" },
  { id: "step5", label: "STEP 5. 発送・受け取り" },
  { id: "step6", label: "STEP 6. 受け取りの連絡" },
  { id: "faq", label: "よくある質問" },
];

/** 送料の例に使う商品の値段（配送仕様書 2026-12-21 の例と同じ 4,000円） */
const EXAMPLE_PRICE = 4000;

/** 代理配送で選べる配送方法（自宅で受け取るとき。代理配送かどうかでは変わらない。決まりは lib/shipping.ts の shipAllowed） */
const proxyShips = shipMethodsFor("home");

/** 購入者の負担の代理配送＋レターパックライトの箱の送料（2枚分） */
const proxyLightFee = boxShipFee("letterpack_light", true, "buyer");

/** 例の表の1行（額は lib/shipping.ts の部品から出す。代理配送料は設定の額）。代理配送料を読めないとき（null）は、
    購入者の負担の代理配送の行を出さない（前の既定の額で計算しない） */
function exampleRow(
  value: "yupack_cod" | "letterpack_light",
  anonymous: boolean,
  proxyBy: "buyer" | "seller",
  proxyFee: number | null,
): string[] | null {
  if (proxyFee === null && anonymous && proxyBy === "buyer") return null;
  const cod = value === "yupack_cod";
  const ship = boxShipFee(value, anonymous, proxyBy);
  const fee = buyerProxyFee(anonymous, proxyBy, proxyFee ?? 0);
  const name = `${anonymous ? `${PROXY_NAME}＋` : ""}${cod ? "着払い" : "レターパックライト"}${
    anonymous ? (proxyBy === "seller" ? "（出品者の負担）" : "（購入者の負担）") : ""
  }`;
  const parts = [fee > 0 ? `${PROXY_FEE_NAME} ${yen(fee)}` : "", ship > 0 ? `送料 ${yen(ship)}` : ""].filter(Boolean);
  return [name, `${yen(EXAMPLE_PRICE + fee + ship)}${parts.length > 0 ? `（${parts.join("・")}）` : ""}`, cod ? COD_NOTE : "なし"];
}

/** 振込先。振込を受け付けているときだけ読む。読めないときは案内の画面とメールに任せる（ページは出す） */
async function transferAccount(on: boolean): Promise<TransferAccount | null> {
  if (!on) return null;
  try {
    return await loadTransferAccount();
  } catch (e) {
    console.error("[how-to-buy] 振込先を読めませんでした", e instanceof Error ? e.message : e);
    return null;
  }
}

export default async function HowToBuyPage() {
  const s = await getSettings();
  const methods = await payMethods();
  const payLimit = payLimitText(methods);
  const transfer = methods.find((m) => m.key === "transfer");
  const account = await transferAccount(!!transfer);
  const sns = publicEnv.oauthProviders.map((p) => (p === "google" ? "Google" : "X")).join("・");

  return (
    <StaticShell toc={TOC} updated={UPDATED}>
      <Hero icon="🛒" title="購入の流れ" updated={`最終更新：${UPDATED}`}>
        {SITE_NAME}でのお買い物の手順をご案内します。
        <br />
        会員登録から商品の受け取り・取引の完了まで、すべてオンラインで完結します。
      </Hero>

      <div className="important-banner fade-in" role="note">
        <div className="ib-icon" aria-hidden="true">
          ⚠️
        </div>
        <div>
          <div className="ib-title">購入できるのは、18歳以上で本人確認が済んだ方だけです</div>
          <div className="ib-text">
            購入には、購入者としての会員登録と、本人確認（18歳以上であることの確認）が必要です。商品を見たり、カートに入れたりするのは本人確認の前でもできます。
          </div>
        </div>
      </div>

      <Section id="step1" num={1} kicker="STEP 1" icon="📝" title="無料会員登録・ログイン">
        <div className="prose">
          <p>商品の購入には、購入者としての会員登録（無料）が必要です。</p>
        </div>
        <Flow
          steps={[
            {
              title: "「新規登録」を開く",
              desc: (
                <>
                  画面右上の「ログイン」を押し、「新規登録」に切り替えます（<Link href="/auth?tab=register&role=buyer">新規登録の画面</Link>
                  へ直接進むこともできます）。
                </>
              ),
            },
            {
              title: "「購入者」を選んで、基本情報を入力する",
              desc: "「購入者」を選び、メールアドレス・パスワード・ニックネームを入れます。利用規約とプライバシーポリシーへの同意、18歳以上であることの確認にチェックを入れて、「登録する」を押します。",
            },
            {
              title: "登録の完了",
              desc: "「購入者の登録が完了しました」と出て、そのままログインした状態になります。続けて「本人確認へ進む」を押してください。",
            },
          ]}
        />
        <RuleList>
          {sns ? <Rule kind="note">{sns}のアカウントでも登録できます（購入者として始まります）</Rule> : null}
          <Rule kind="note">すでにアカウントをお持ちの方は、画面右上の「ログイン」から進んでください</Rule>
          <Rule kind="note">出品者のアカウントでは購入できません。購入には購入者のアカウントが必要です</Rule>
        </RuleList>
      </Section>

      <Section id="step2" num={2} kicker="STEP 2" icon="🔞" title="本人確認（18歳以上の確認）">
        <div className="prose">
          <p>
            購入の前に、本人確認が必要です。登録が終わると本人確認へ進めます。あとからでも、
            <Link href="/kyc">本人確認の画面</Link>から始められます。
          </p>
        </div>
        <RuleList>
          <Rule kind="ok">
            <strong>対応書類：</strong>
            {KYC_DOCS_TEXT}のいずれか1点
          </Rule>
          <Rule kind="ok">
            <strong>確認方法：</strong>
            {kycMethodText()}
          </Rule>
          <Rule kind="note">確認が済むと、お知らせでお伝えします。確認が済むまでは、購入の手続きに進めません</Rule>
        </RuleList>
      </Section>

      <Section id="step3" num={3} kicker="STEP 3" icon="🔍" title="商品を探す">
        <div className="prose">
          <p>
            <Link href="/items">商品一覧</Link>の検索欄や、カテゴリ・価格の絞り込みから、ご希望の商品を探します。
            <Link href="/sellers">女の子の一覧</Link>や<Link href="/ranking">ランキング</Link>から探すこともできます。
          </p>
          <p>商品ページでは、次の内容を必ずご確認ください。</p>
        </div>
        <RuleList>
          <Rule kind="ok">着用日数・サイズ・素材・色・商品説明</Rule>
          <Rule kind="ok">価格（税込）。ほかにかかるのは、選んだオプションの料金と、購入の手続きで選ぶ配送方法の送料です（着払いは受け取りのときに払います）</Rule>
          <Rule kind="ok">発送方法（出品者が「{PROXY_NAME}で送る」を選んだ商品か）と発送目安</Rule>
          <Rule kind="ok">
            カテゴリが「画像・動画」の商品は配送がなく、取引のメッセージで届きます。送料はかからず、お届け先・配送方法・{PROXY_NAME}の選択もありません
          </Rule>
          <Rule kind="note">
            「この商品は購入の前に、出品者へメッセージでの相談が必要です」と書かれた商品は、「出品者に相談する」からメッセージを送り、出品者の返信があってから購入できます
          </Rule>
        </RuleList>
      </Section>

      <Section id="step4" num={4} kicker="STEP 4" icon="💳" title="購入手続き・お支払い">
        <Flow
          steps={[
            {
              title: "着用日数とオプションを選んで「今すぐ購入する」",
              desc: `商品ページで着用日数とオプション（${PROXY_NAME}にするかもここで選びます。出品者が「${PROXY_NAME}で送る」を選んだ商品は${PROXY_NAME}に決まっていて、費用は出品者の負担です）を選び、「今すぐ購入する」を押します。いくつかまとめて買うときは「カートに入れる」で集め、カートの「購入手続きへ」から進みます（1回に${MAX_PER_CHECKOUT}点まで）。`,
            },
            {
              title: "受け取り方とお届け先を入力する",
              desc: "購入手続きの画面で、受け取り方を選びます。「自宅などで受け取る」なら、お届け先（お名前・郵便番号・都道府県・市区町村・番地・建物名・部屋番号・電話番号）を入力します。「このお届け先を次回のために保存する」を選ぶと、次から入力を省けます。「郵便局留め」なら、受取郵便局名・郵便局の郵便番号と住所・受取人氏名（フルネーム）を入力します（電話番号は任意）。出品者には自宅の住所が伝わりません。",
            },
            {
              title: "配送方法を選ぶ",
              desc: `配送方法は、出品者ごとの箱に1つ選びます。選べるのは、日本郵便のゆうパック（送料着払い）とレターパックライトの2つです。選ぶと、送料を足したお支払い合計が出ます。同じ出品者の商品は1つの箱で届き、送料は1回です（${PROXY_NAME}の商品は別の箱）。郵便局留めはレターパックライトだけ選べます（${PROXY_NAME}でも選べます）。`,
            },
            {
              title: "お支払い方法を選んで確定する",
              desc: "お支払い方法を選び、利用規約と特定商取引法に基づく表記を確かめたチェックを入れて、「注文を確定してお支払いへ」を押します。",
            },
          ]}
        />
        <Sub title="選べるオプション">
          <div className="prose">
            <p>出品者が受け付けている商品だけ選べます（{PROXY_NAME}は、どの商品でも選べます）。料金は、商品の代金と一緒にお支払いいただきます。</p>
          </div>
          <RuleList>
            <Rule kind="ok" icon="📅">
              <strong>着用日数の延長：</strong>1日{yen(s.extendFeePerDay)}
            </Rule>
            <Rule kind="ok" icon="🎬">
              <strong>着用動画：</strong>
              {yen(s.videoFee)}
            </Rule>
            <Rule kind="ok" icon="📦">
              <strong>{PROXY_NAME}：</strong>
              {PROXY_FEE_NAME} {proxyFeeYen(s.anonymousFee)}（{ANONYMOUS_FEE_PER_BOX_SHORT}。運営の送り先を経由して届けるので、出品者に購入者の名前・住所が見えず、届く荷物の差出人は「代行センター」になります）。
              {PROXY_BURDEN_RULE}
            </Rule>
            <Rule kind="ok" icon="📸">
              <strong>着用写真・手紙同封：</strong>無料
            </Rule>
            <Rule kind="ok" icon="✨">
              <strong>出品者が決めた有料オプション：</strong>料金は商品ページに表示しています
            </Rule>
          </RuleList>
        </Sub>
        <Sub title="配送方法と送料">
          <RuleList>
            {OFFERED_SHIP_METHODS.map((m) => (
              <Rule key={m.value} kind="ok" icon="🚚">
                <strong>{m.label}：</strong>
                {shipFeeText(m)}
              </Rule>
            ))}
            {proxyShips.map((m) => (
              <Rule key={`proxy-${m.value}`} kind="ok" icon="📦">
                <strong>{shipChoiceLabel(m, true)}（購入者の負担）：</strong>
                {PROXY_FEE_NAME} {proxyFeeYen(s.anonymousFee)} ＋ {shipFeeText(m, true, "buyer")}
              </Rule>
            ))}
            {proxyShips.map((m) => (
              <Rule key={`proxy-seller-${m.value}`} kind="ok" icon="📦">
                <strong>{shipChoiceLabel(m, true)}（出品者の負担）：</strong>
                {shipFeeText(m, true, "seller")}
              </Rule>
            ))}
          </RuleList>
          <div className="prose" style={{ marginTop: 10 }}>
            <p>{shippingChargeText(s.anonymousFee)}。</p>
            <p>{PROXY_NAME}＋着払いのときは、出品者は運営の送り先へ着払いで送り、その送料は運営が払います（どちらの負担でも同じです）。</p>
            <p>例えば{yen(EXAMPLE_PRICE)}の商品1点なら、お支払いは次のとおりです。</p>
          </div>
          <Table
            head={["配送方法", "商品の代金と一緒に払う額", "受け取りのとき"]}
            rows={[
              exampleRow("yupack_cod", false, "buyer", s.anonymousFee),
              exampleRow("letterpack_light", false, "buyer", s.anonymousFee),
              exampleRow("yupack_cod", true, "buyer", s.anonymousFee),
              exampleRow("letterpack_light", true, "buyer", s.anonymousFee),
              exampleRow("yupack_cod", true, "seller", s.anonymousFee),
              exampleRow("letterpack_light", true, "seller", s.anonymousFee),
            ].filter((r): r is string[] => r !== null)}
          />
          <div className="prose" style={{ marginTop: 10 }}>
            <p>
              出品者の負担のときは、購入者が払う額は直接送るときと同じです。{PROXY_FEE_NAME}と、レターパックライトのときは運営からお届け先への送料（1枚分）を、出品者の売上から引きます（着払いのときの運営からお届け先への送料は、購入者が受け取りのときに払います）。
            </p>
            {s.anonymousFee !== null ? (
              <p>
                購入者の負担のときに、同じ出品者の{yen(EXAMPLE_PRICE)}の商品2点を、{PROXY_NAME}＋レターパックライトでまとめて買うと、
                {yen(EXAMPLE_PRICE * 2 + s.anonymousFee + proxyLightFee)}です（送料と{PROXY_FEE_NAME}は1つの箱に1回）。
              </p>
            ) : null}
          </div>
        </Sub>
        <Sub title="お支払い方法">
          <div data-testid="howto-pay-methods">
            {methods.length > 0 ? (
              <RuleList>
                {methods.map((m) => (
                  <Rule key={m.key} kind="ok" icon={m.icon}>
                    <strong>{m.name}：</strong>
                    {m.desc}
                  </Rule>
                ))}
              </RuleList>
            ) : (
              <div className="prose">
                <p>ただいま準備中です。</p>
              </div>
            )}
          </div>
          {payLimit ? (
            <div className="prose" style={{ marginTop: 10 }}>
              <p>お支払いの期限は、{payLimit}です。期限までにお支払いが済まない注文は、自動で取り消されます。</p>
            </div>
          ) : null}
        </Sub>
        {transfer ? (
          <Sub title="銀行振込のとき">
            <div className="prose">
              <p>注文を確定すると、振込先・振込名義・金額・期限をお知らせする画面に移ります。同じ内容を、お知らせとメールでもお送りします。</p>
            </div>
            <Table
              head={["項目", "内容"]}
              rows={[
                [
                  "振込先",
                  account ? (
                    <span data-testid="howto-transfer-account">
                      {account.bank} {account.branch}
                      <br />
                      {account.type} {account.number}
                      <br />
                      {account.holder}
                    </span>
                  ) : (
                    "注文のあとの画面とメールでお知らせします"
                  ),
                ],
                ["振込名義", "注文ごとの番号＋お名前（番号は、注文のあとの画面とメールでお知らせします）"],
                ["お支払いの期限", `注文から${transfer.limit}以内`],
                ["振込手数料", "お客さまのご負担です"],
              ]}
            />
            <RuleList>
              <Rule kind="note" icon="⚠️">
                <strong>必ず注文を確定してから</strong>お振り込みください。振込名義の先頭に注文ごとの番号が無いと、どの注文のお振込か分かりません
              </Rule>
              <Rule kind="note">金額はちょうどでお振り込みください</Rule>
              <Rule kind="note">期限までにお振込を確かめられないと、注文は自動で取り消されます</Rule>
            </RuleList>
          </Sub>
        ) : null}
      </Section>

      <Section id="step5" num={5} kicker="STEP 5" icon="📦" title="商品の発送・お受け取り">
        <Flow
          steps={[
            {
              title: "お支払いの確認",
              desc: "お支払いが確認されると、出品者が発送の準備に入ります。銀行振込のときは、運営が入金を確かめてからになり、確かめたことをお知らせとメールでお伝えします。",
            },
            {
              title: "出品者が発送",
              desc: (
                <>
                  出品者が発送の準備に入ったとき・発送したときに、お知らせ（画面右上の🔔）とメールでお伝えします。配送会社と追跡番号は、
                  <Link href="/orders">注文の画面</Link>（マイページの「注文」）で確かめられます（店舗の商品は、追跡番号が出ないことがあります。そのときはメッセージで店舗にお問い合わせください）。
                </>
              ),
            },
            {
              title: "商品が届いたら中身を確認",
              desc: "ご注文の内容や商品の状態に問題がないか、すぐにご確認ください。",
            },
          ]}
        />
        <RuleList>
          <Rule kind="note">入金を確かめるまで、商品は発送されません</Rule>
          <Rule kind="note">
            {PROXY_NAME}の注文は、出品者から運営に届いたあと、運営が中身を確かめて、運営の名義でお届け先へ発送します（荷物の差出人は「代行センター」）。運営から発送したときに、配送会社と追跡番号をお知らせします。{PROXY_NAME}＋着払いのときは、受け取りのときに着払いの送料を払います
          </Rule>
        </RuleList>
      </Section>

      <Section id="step6" num={6} kicker="STEP 6" icon="✅" title="受け取りの連絡（取引完了）">
        <div className="prose">
          <p>
            商品に問題がないことを確かめたら、<Link href="/orders">注文の画面</Link>からその注文を開き、「受け取りの手続き」の
            <strong>「受け取りました」</strong>を押してください。受け取りの連絡をもって、取引は完了です。
          </p>
        </div>
        <RuleList>
          <Rule kind="note" icon="⏰">
            受け取りの連絡がないときは、発送から{s.autoCompleteDays}日たつと自動で取引が完了します（郵便局留めは、保管の期間を見込んで
            {autoCompleteDaysFor("post_office", s.autoCompleteDays)}日）。{PROXY_NAME}は、運営からお届け先へ発送した日から数えます。受け取りの連絡も、運営からの発送のあとにできます
          </Rule>
          <Rule kind="ok" icon="⭐">
            取引が完了すると、注文の画面から出品者へのレビュー（星の評価と感想）を書けます（任意）
          </Rule>
          <Rule kind="ng" icon="⚠️">
            届いた商品が説明と大きく異なる場合や、発送から7日以上たっても届かない場合は、「受け取りました」を押す前に、
            <Link href="/contact">お問い合わせフォーム</Link>かメール（{CONTACT_MAIL}）でご連絡ください
          </Rule>
        </RuleList>
      </Section>

      <Section id="faq" num={7} kicker="FAQ" icon="❓" title="よくあるご質問（購入について）">
        <div className="pt-faq">
          <Q q="購入後のキャンセルや返品はできますか？">
            <p>
              お支払いの前（銀行振込は、入金を確かめる前）なら、<Link href="/orders">注文の画面</Link>
              の「注文を取り消す」から、ご自身で取り消せます。お支払いの期限を過ぎた注文も、自動で取り消されます。
            </p>
            <p>
              お支払いのあとは、商品の性質上、お客さまのご都合によるキャンセル・返品・交換は原則お受けできません（発送の前であれば、出品者の同意のもとで対応を検討しますが、お約束はできません）。商品説明をよくご確認のうえ、ご購入ください。出品者が発送の前に注文を取り消した場合は、その注文の代金を返金します（同じ箱のほかの注文が届くときは、送料・{PROXY_FEE_NAME}はそちらに移ります。
              <Link href="/terms#s9">利用規約 9</Link>）。
            </p>
          </Q>
          <Q q="お知らせのメールが届きません">
            <p>迷惑メールのフォルダに振り分けられていないか、ご確認ください。お知らせは、画面右上の🔔でも確かめられます。</p>
          </Q>
        </div>
        <div className="prose" style={{ marginTop: 14 }}>
          <p>
            そのほかのご質問は<Link href="/help">ヘルプ</Link>をご覧いただくか、<Link href="/contact">お問い合わせ</Link>からご連絡ください。
          </p>
        </div>
      </Section>
    </StaticShell>
  );
}

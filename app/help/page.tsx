/* ヘルプ（よくある質問）。答えの数は設定・環境変数から取る */
import type { Metadata } from "next";
import Link from "next/link";
import { Hero, Q, Section, StaticShell } from "@/components/static/StaticParts";
import { KYC_DOCS_TEXT, kycMethodText, kycStorageText, payLimitText, payMethods } from "@/components/static/facts";
import { feePercentLabel } from "@/lib/fee-rate";
import { yen } from "@/lib/format";
import { orderMoney, proxyChargeNote, shippingNetNote } from "@/lib/price-estimate";
import { getSettings } from "@/lib/settings";
import {
  ANONYMOUS_FEE_PER_BOX,
  ANONYMOUS_FEE_PER_BOX_SHORT,
  LIGHT_FEE,
  PROXY_BURDEN_RULE,
  PROXY_CHOICE_BUYER,
  PROXY_CHOICE_SELLER,
  PROXY_FEE_NAME,
  PROXY_NAME,
  autoCompleteDaysFor,
  boxShipFee,
  proxyFeeYen,
  PROXY_CANCEL_RULE,
  sellerCharge,
} from "@/lib/shipping";
import { SITE_NAME } from "@/lib/site";
import { VIDEO_SIZE_HINT } from "@/lib/video-meta";

export const metadata: Metadata = {
  title: "ヘルプ",
  description: `${SITE_NAME}のよくある質問。出品・購入・本人確認・発送・郵便局留め・代理配送・振込・退会について。`,
};

const TOC = [
  { id: "h1", label: "1. はじめての方" },
  { id: "h2", label: "2. 本人確認" },
  { id: "h3", label: "3. 出品" },
  { id: "h4", label: "4. 購入・支払い" },
  { id: "h5", label: "5. メッセージ" },
  { id: "h6", label: "6. 発送・受け取り" },
  { id: "h7", label: "7. 代理配送" },
  { id: "h8", label: "8. 売上・振込" },
  { id: "h9", label: "9. アカウント・退会" },
  { id: "h10", label: "10. 困ったときは" },
];

export default async function HelpPage() {
  const s = await getSettings();
  // 販売手数料の率は出品者ごと（店舗の出品者は店舗の率。lib/fee-rate.ts）
  const feePct = feePercentLabel(s.feeRate);
  const shopPct = feePercentLabel(s.shopFeeRate);
  const autoDays = s.autoCompleteDays;
  const postOfficeDays = autoCompleteDaysFor("post_office", s.autoCompleteDays);
  // 「代理配送で送る」の受け取り額の例（個人の出品者・購入者がレターパックライトを選んだとき。式は DB の order_money・ship_seller_charge と同じ部品）
  const examplePrice = 4000;
  const exampleFee = orderMoney({ subtotal: examplePrice, shippingFee: 0, feeRate: s.feeRate }).fee;
  // 代理配送料を読めないとき（null）は、例を出さない（前の既定の額で計算しない）
  const exampleNet =
    s.anonymousFee === null
      ? null
      : orderMoney({ subtotal: examplePrice, shippingFee: LIGHT_FEE, feeRate: s.feeRate }).sellerNet -
        sellerCharge("letterpack_light", true, "seller", s.anonymousFee);
  const available = await payMethods();
  const methods = available.map((m) => m.name).join("・");
  const payLimit = payLimitText(available);

  return (
    <StaticShell toc={TOC}>
      <Hero icon="💡" title="ヘルプ">
        {SITE_NAME}の使い方と、よくある質問をまとめました。
        <br />
        ここで解決しないときは、<Link href="/contact">お問い合わせ</Link>からご連絡ください。
      </Hero>

      <Section id="h1" num={1} icon="🌸" title="はじめての方">
        <div className="pt-faq">
          <Q q="どんなサービスですか？">
            <p>
              18歳以上で本人確認が済んだ方だけが使える、着用済みの下着・衣類などの個人間取引の場です。出品者（女性）が出品し、購入者（男性）が購入します。運営は取引の場を用意し、取引の当事者にはなりません。
            </p>
          </Q>
          <Q q="出品者と購入者、何ができますか？">
            <p>
              <strong>出品者</strong>：出品・つぶやき・メッセージ。<strong>購入者</strong>
              ：購入・フォロー・お気に入り・いいね・コメント・メッセージ。
            </p>
            <p>役割はあとから設定で変更を申請できます（運営が確認します）。</p>
          </Q>
          <Q q="登録にお金はかかりますか？">
            <p>無料です。出品者は、商品が売れたときにだけサービス手数料（{feePct}。店舗の出品者は{shopPct}）がかかります。</p>
          </Q>
          <Q q="確認のメールが届きません">
            <p>迷惑メールのフォルダをご確認ください。リンクの期限が切れたときは、もう一度登録するか、ログイン画面の「パスワードを忘れた方」からやり直してください。</p>
          </Q>
        </div>
      </Section>

      <Section id="h2" num={2} icon="🪪" title="本人確認">
        <div className="pt-faq">
          <Q q="なぜ本人確認が要るのですか？">
            <p>18歳以上であることを確かめるためです。本人確認が済むまで、出品の公開・購入・メッセージ・つぶやき・コメントは使えません（フォロー・いいね・お気に入りはログインだけで使えます）。</p>
          </Q>
          <Q q="使える書類とやり方は？">
            <p>
              {KYC_DOCS_TEXT}のどれか1点です。{kycMethodText()}。<Link href="/kyc">本人確認の画面</Link>から始められます。
            </p>
          </Q>
          <Q q="送った書類の写真はどうなりますか？">
            <p>{kycStorageText()}。ほかのユーザーには一切見えません。</p>
          </Q>
          <Q q="確認が通りませんでした">
            <p>お知らせに理由が届きます。写真がぼやけている・書類の一部が切れている・有効期限が切れている、などが多い理由です。再提出できるときは、直してからもう一度送ってください。</p>
          </Q>
        </div>
      </Section>

      <Section id="h3" num={3} icon="👗" title="出品">
        <div className="pt-faq">
          <Q q="出品するには？">
            <p>
              出品者として登録し、本人確認を済ませてから、<Link href="/listings/new">出品の画面</Link>
              で写真・説明・価格を入れます。下書きは本人確認の前でも保存できますが、公開できるのは本人確認が済んでからです。
            </p>
          </Q>
          <Q q="画像・動画を出品するには？">
            <p>
              カテゴリで「画像・動画」を選びます。着用日数と配送の設定は要りません。乳首や女性器の露出がある出品画像は、アイコンやモザイクで隠してから載せてください。
            </p>
            <p>売れたら、取引のメッセージで購入者に送り、注文のページで「画像・動画を送ったことを連絡する」を押します。メッセージで送れるのは今は画像だけです（1通に4枚まで。動画のファイルはまだ送れません）。送料と{PROXY_NAME}はありません。</p>
          </Q>
          <Q q="オプションの料金は？">
            <p>
              着用日数の延長は1日{yen(s.extendFeePerDay)}、動画は{yen(s.videoFee)}、写真・手紙は無料です。{PROXY_NAME}の{PROXY_FEE_NAME}は{proxyFeeYen(s.anonymousFee)}です（{ANONYMOUS_FEE_PER_BOX_SHORT}）。{PROXY_FEE_NAME}は運営が受け取り、売上には入りません。
            </p>
            <p>{PROXY_BURDEN_RULE}（くわしくは<Link href="#h7">7. {PROXY_NAME}</Link>）。</p>
            <p>{shippingNetNote()}</p>
          </Q>
          <Q q="「購入前にメッセージ必須」とは？">
            <p>この設定にした商品は、購入者がメッセージで相談し、出品者が返信してから購入できるようになります。条件を先に話し合いたいときに使います。</p>
          </Q>
          <Q q="写真の位置情報は大丈夫？">
            <p>送った写真の位置情報など（EXIF）は自動で消します。ただ、背景に部屋の様子や郵便物などが写らないよう、ご自身でも確かめてください。顔が分かる写真は出品できません。</p>
          </Q>
          <Q q="つぶやきに動画を付けられますか？">
            <p>
              1つのつぶやきに動画を1本（60秒・50MBまで、MP4・MOV。WebM は使えません）付けられます。{VIDEO_SIZE_HINT}写真とは一緒に付けられません。スマホの動画に入っている撮った場所の情報（位置情報）や機種・日時は、上げる前にお使いの端末で消し、運営のサーバーでも残っていないか確かめてから公開します。
            </p>
            <p>窓の外の景色・郵便物・声や物音など、場所や人が分かる物が映り込まないよう、ご自身でも確かめてください。他人の顔や声が入った動画は投稿できません。</p>
          </Q>
        </div>
      </Section>

      <Section id="h4" num={4} icon="🛍" title="購入・支払い">
        <div className="prose">
          <p>
            会員登録から商品の受け取りまでの手順は、<Link href="/how-to-buy">購入の流れ</Link>にまとめています。
          </p>
        </div>
        <div className="pt-faq">
          <Q q="購入するには？">
            <p>購入者として登録し、本人確認を済ませてから、商品をカートに入れて購入の手続きに進みます。</p>
          </Q>
          <Q q="支払い方法と期限は？">
            <p>{methods ? `${methods}が使えます。` : "ただいま支払い方法を準備しています。"}</p>
            {payLimit ? <p>お支払いの期限は、{payLimit}です。期限を過ぎた注文は自動で取り消され、商品はほかの人が買えるようになります。</p> : null}
          </Q>
          <Q q="支払う前の注文を取り消したい">
            <p>
              <Link href="/orders">注文の画面</Link>から、お支払い前の注文はご自身で取り消せます。
            </p>
          </Q>
          <Q q="支払ったあとにキャンセルできますか？">
            <p>
              商品の性質上、購入者のご都合によるキャンセル・返品はお受けできません。出品者が発送前に取り消した場合は、その注文の代金を返金します（同じ箱のほかの注文が届くときは、送料・{PROXY_FEE_NAME}はそちらに移ります）。詳しくは
              <Link href="/terms#s9">利用規約 9</Link>をご覧ください。
            </p>
          </Q>
        </div>
      </Section>

      <Section id="h5" num={5} icon="💬" title="メッセージ">
        <div className="pt-faq">
          <Q q="出品者にメッセージを送れますか？">
            <p>本人確認が済んだ購入者は、メッセージを受け付けている出品者か、取引したことのある出品者に送れます。</p>
          </Q>
          <Q q="出品者から購入者に送れますか？">
            <p>出品者からは、自分の商品を購入（支払い済み）した購入者にだけ送れます。</p>
          </Q>
          <Q q="嫌なメッセージが来ました">
            <p>相手をブロックし、メッセージの画面から通報してください。ブロックした相手とは、メッセージのやりとりができなくなります。</p>
          </Q>
        </div>
      </Section>

      <Section id="h6" num={6} icon="📦" title="発送・受け取り">
        <div className="pt-faq">
          <Q q="発送したら何をすればいい？（出品者）">
            <p>取引の画面の「発送」から、配送会社（日本郵便）と追跡番号を入れてください。購入者に自動で知らせます。</p>
            <p>店舗プランの店舗は、追跡番号を入れずに発送を連絡できます。追跡番号・伝票・送る前の商品写真は、店舗で保存してください。</p>
          </Q>
          <Q q="受け取ったら何をすればいい？（購入者）">
            <p>
              取引の画面で受け取りの操作をしてください。操作がなくても、発送から{autoDays}日たつと自動で取引が完了します（郵便局留めは、保管の期間を見込んで{postOfficeDays}日）。{PROXY_NAME}は、運営からお届け先へ発送した日から数えます。
            </p>
          </Q>
          <Q q="商品が届きません">
            <p>
              まず追跡番号で配送の状況を確かめてください。発送から7日以上たっても届かないときは、<Link href="/contact">お問い合わせ</Link>
              からご連絡ください。出品者に確認します。
            </p>
            <p>店舗の商品は、追跡番号が画面に出ないことがあります。そのときは、取引のメッセージで店舗にお問い合わせください。</p>
          </Q>
          <Q q="郵便局留めとは？">
            <p>
              ご自宅ではなく、指定した郵便局の窓口で商品を受け取る方法です。購入の画面で「郵便局留め」を選び、受け取る郵便局の名前・郵便番号・住所と、受取人の氏名（フルネーム）を入れます（電話番号は任意です）。ご自宅の住所は出品者に伝わりません。
            </p>
            <p>荷物のあて名に要るため、受け取る郵便局の名前・住所と、受取人の氏名は出品者に見えます（代理配送の注文では、運営から郵便局へ送るため、出品者には見えません）。</p>
          </Q>
          <Q q="郵便局留めで受け取るときの注意は？">
            <p>・配送方法は、日本郵便のレターパックライトだけ選べます（{PROXY_NAME}でも選べます）。着払いのゆうパックは、郵便局留めにできません</p>
            <p>・受け取りのときに、郵便局の窓口で本人確認書類（運転免許証など）を見せます。受取人の氏名は、本人確認書類と同じ氏名で入れてください</p>
            <p>・保管期限は、郵便局に届いた日の翌日から原則10日間です。郵便局から到着の連絡はないため、追跡番号で到着を確かめてください（店舗の商品で追跡番号が画面に出ないときは、取引のメッセージで店舗に確かめてください）</p>
          </Q>
          <Q q="郵便局留めの保管期限が過ぎてしまいました">
            <p>
              保管期限が過ぎると、商品は出品者へ戻ります（{PROXY_NAME}の注文は運営へ戻ります）。この場合は購入者のご都合として扱い、原則キャンセル・返金はできません。再送を希望するときは、
              <Link href="/contact">お問い合わせ</Link>からご連絡ください。再送にかかる送料は購入者のご負担です。詳しくは
              <Link href="/terms#s9">利用規約 9</Link>をご覧ください。
            </p>
          </Q>
          <Q q="郵便局留めの注文はどう送ればいい？（出品者）">
            <p>
              日本郵便のレターパックライトで、取引の画面に出る郵便局あてに送ってください。あて名は「〇〇郵便局留」と受取人の氏名です。ヤマト運輸・佐川急便など、ほかの配送会社では郵便局留めにできません。
            </p>
            <p>代理配送の注文は、郵便局ではなく、取引の画面に出る運営の送り先へ送ってください（運営から郵便局へ送ります）。</p>
          </Q>
        </div>
      </Section>

      <Section id="h7" num={7} icon="🕶" title="代理配送">
        <div className="pt-faq">
          <Q q={`${PROXY_NAME}とは？`}>
            <p>
              運営の送り先を経由して届ける方法です。出品者は運営の送り先（代行センター）へ送り、代行センターから購入者へ届けます。出品者に購入者の名前・住所は見えず、購入者に届く荷物の差出人は「代行センター」になります。
            </p>
            <p>
              {PROXY_NAME}の注文は、出品者から運営に届いたあと、運営が中身を確かめて、運営の名義でお届け先へ発送します。運営から発送したときに、配送会社と追跡番号をお知らせします（出品者には伝わりません）。
            </p>
            <p>
              {PROXY_FEE_NAME}は{proxyFeeYen(s.anonymousFee)}です。{PROXY_BURDEN_RULE}。
            </p>
            <p>
              {PROXY_FEE_NAME}は、{ANONYMOUS_FEE_PER_BOX}。購入者の負担のときは、同じ出品者の商品を2点まとめて{PROXY_NAME}で買っても、1つの箱で届くので{proxyFeeYen(s.anonymousFee)}
              です（出品者が違えば、箱ごとにかかります）。同じ箱の一部の注文が取り消しになったときは、{PROXY_FEE_NAME}は取引中の残りの注文に付け替え、残りが無いときに返金します。
            </p>
          </Q>
          <Q q={`${PROXY_NAME}の送料は？`}>
            <p>配送方法は、ゆうパック（送料着払い）とレターパックライトから選べます。</p>
            <p>
              <strong>購入者の負担のとき</strong>（出品者が「{PROXY_NAME}で送る」を選んでいない商品で、購入者が{PROXY_NAME}を選んだとき）
            </p>
            <p>
              ・{PROXY_NAME}＋着払い：商品の代金に{PROXY_FEE_NAME}{proxyFeeYen(s.anonymousFee)}を足して払います。送料は、受け取りのときに着払いで払います
            </p>
            <p>
              ・{PROXY_NAME}＋レターパックライト：商品の代金に、{PROXY_FEE_NAME}{proxyFeeYen(s.anonymousFee)}と、送料2枚分の{yen(boxShipFee("letterpack_light", true, "buyer"))}（{yen(LIGHT_FEE)} × 2枚。出品者 → 運営・運営 → お届け先）を足して払います
            </p>
            <p>
              <strong>出品者の負担のとき</strong>（出品者が「{PROXY_NAME}で送る」を選んだ商品）
            </p>
            <p>
              ・購入者が払う額は、直接送るときと同じです。着払いは商品の代金だけで、送料は受け取りのときに着払いで払います。レターパックライトは、商品の代金に送料{yen(LIGHT_FEE)}を足して払います
            </p>
            <p>送料と{PROXY_FEE_NAME}は、{ANONYMOUS_FEE_PER_BOX}。</p>
          </Q>
          <Q q="どの商品でも使えますか？">
            <p>どの商品でも選べます。{PROXY_NAME}にするかは、商品のページで選びます。</p>
            <p>出品者が「{PROXY_NAME}で送る」を選んだ商品は、{PROXY_NAME}（着払い・レターパックライト）でだけ買えます。費用は出品者の負担です。</p>
            <p>郵便局留めと一緒に使うときは、配送方法はレターパックライトだけです。</p>
          </Q>
          <Q q={`${PROXY_NAME}の受け取りの連絡は？（購入者）`}>
            <p>
              {PROXY_NAME}の注文は、運営からの発送のあとに受け取りの連絡ができます。連絡がないときは、運営からの発送から{autoDays}日（郵便局留めは{postOfficeDays}日）で自動で取引が完了します。
            </p>
          </Q>
          <Q q={`「${PROXY_NAME}で送る」とは？（出品者）`}>
            <p>
              出品の設定で選ぶ、配送の決め方です。「{PROXY_CHOICE_BUYER}」にすると、購入者が着払い・レターパックライト・{PROXY_NAME}＋着払い・{PROXY_NAME}＋レターパックライトから選び、{PROXY_NAME}の費用は購入者の負担です。「{PROXY_CHOICE_SELLER}」にすると、購入者は{PROXY_NAME}＋着払い・{PROXY_NAME}＋レターパックライトからだけ選び、購入者へ直接送ることはありません。
            </p>
            <p>{proxyChargeNote(s.anonymousFee)}</p>
            {exampleNet !== null ? (
              <p>
                例えば、個人の出品者が{yen(examplePrice)}の商品を「{PROXY_NAME}で送る」にして、購入者がレターパックライトを選ぶと、受け取り額は{yen(exampleNet)}です（{yen(examplePrice)}
                − 手数料{yen(exampleFee)} ＋ ライト{yen(LIGHT_FEE)} − {PROXY_FEE_NAME}{proxyFeeYen(s.anonymousFee)} − ライト{yen(LIGHT_FEE)}）。
              </p>
            ) : null}
            <p>
              受け取り額が0円を下回る価格では、「{PROXY_NAME}で送る」にできません。手数料の率や{PROXY_FEE_NAME}が変わって受け取り額が0円を下回るようになった商品は、価格を見直すまで購入できません（出品の編集の画面に出ます）。どちらも販売価格で見て、オプション料金は含めません。
            </p>
            <p>
              {PROXY_CANCEL_RULE}
            </p>
          </Q>
          <Q q={`${PROXY_NAME}の注文はどう送ればいい？（出品者）`}>
            <p>
              取引の画面に出る運営の送り先へ送ってください。購入者が着払いを選んだときは着払いで（その送料は運営が払います）、レターパックライトを選んだときはレターパックライトで送ります（ライト1枚分の送料
              {yen(LIGHT_FEE)}は売上に入ります）。
            </p>
          </Q>
          <Q q="通常配送だと何が見えますか？">
            <p>支払いから発送までの間だけ、出品者に購入者のお届け先が見えます。出品者から直接送るため、差出人の書き方によっては出品者の住所が伝わることがあります。</p>
          </Q>
        </div>
      </Section>

      <Section id="h8" num={8} icon="💰" title="売上・振込">
        <div className="pt-faq">
          <Q q="売上はいつ残高に入りますか？">
            <p>
              取引が完了したときです。商品の代金とオプション料金（着用日数の延長・動画など）の合計から、サービス手数料 {feePct}
              （店舗の出品者は {shopPct}）を引いた額が入ります。手数料は送料にはかかりません。{PROXY_FEE_NAME}は運営が受け取り、売上に入りません。
            </p>
            <p>{shippingNetNote()}</p>
            <p>
              「{PROXY_NAME}で送る」にした商品は、売上から{PROXY_FEE_NAME}などを引きます（<Link href="#h7">7. {PROXY_NAME}</Link>）。
              {PROXY_CANCEL_RULE}
            </p>
            <p>
              {PROXY_NAME}の注文の売上は、運営から購入者へ発送したあと、購入者の受け取りの連絡か、発送から{autoDays}日（郵便局留めは{postOfficeDays}日）で申請できる額に入ります。
            </p>
          </Q>
          <Q q="振込を申請するには？">
            <p>
              <Link href="/payout">振込の画面</Link>で口座を登録し、残高が{yen(s.minPayout)}以上になったら申請できます（本人確認が済んでいることが条件です）。
              {s.payoutFee > 0 ? `振込1回につき手数料${yen(s.payoutFee)}を差し引きます。` : "振込手数料はかかりません。"}
            </p>
          </Q>
          <Q q="いつ振り込まれますか？">
            <p>申請のあと、運営が確認してから振り込みます。目安は数営業日です。</p>
          </Q>
        </div>
      </Section>

      <Section id="h9" num={9} icon="👤" title="アカウント・退会">
        <div className="pt-faq">
          <Q q="パスワードを忘れました">
            <p>
              <Link href="/auth/reset">パスワードの再設定</Link>から、登録したメールアドレスに再設定のリンクを送れます。
            </p>
          </Q>
          <Q q="メールアドレスやお届け先を変えたい">
            <p>
              <Link href="/settings">設定</Link>から変えられます。
            </p>
          </Q>
          <Q q="退会したい">
            <p>
              <Link href="/settings">設定</Link>から退会できます。ただし、次のどれかがあるうちは退会できません。
            </p>
            <p>・取引中の注文がある　・残高が残っている（先に振込を申請してください）　・振込の手続き中</p>
            <p>退会すると、プロフィール・出品・つぶやきはほかのユーザーから見えなくなります。</p>
          </Q>
          <Q q="アカウントが止められました">
            <p>
              <Link href="/contact">お問い合わせ</Link>の「利用停止について」からご連絡ください。
            </p>
          </Q>
        </div>
      </Section>

      <Section id="h10" num={10} icon="📧" title="困ったときは">
        <div className="prose">
          <p>
            ここで解決しないときは、<Link href="/contact">お問い合わせ</Link>からご連絡ください。規則は<Link href="/terms">利用規約</Link>、情報の扱いは
            <Link href="/privacy">プライバシーポリシー</Link>にまとめています。
          </p>
        </div>
      </Section>
    </StaticShell>
  );
}

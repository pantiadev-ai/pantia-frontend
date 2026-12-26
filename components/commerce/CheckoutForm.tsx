"use client";
/* お届け先と支払い方法を入れて注文する。サーバーが注文を作り、決済会社の画面の URL を返すので、そこへ移る。
   受け取り方は「自宅など」と「郵便局留め」（先方の依頼 2026-12-20）。
   配送方法は発送のまとまり（箱 = 出品者 × 代理配送か）ごとに1つ選ぶ。送料は箱に1回（社長の答え 2026-12-20）。
   代理配送料も箱に1回（0032）。proxyTotal は箱に1回にした額をページが渡す。
   選べる物は lib/shipping.ts の shipMethodsFor（ゆうパック着払い・レターパックライト。郵便局留めはライトだけ。代理配送は着払いも選べる）。
   箱の送料は boxShipFee（購入者の負担の代理配送のライトは2枚分、出品者の負担は1枚分。0035）。
   商品代金・代理配送料・送料・決済額を分けて出し、着払いには「受取時に別途送料がかかります」と書く（配送仕様書 05）。
   ここの合計は見せるためと、画面に出した箱の送料を DB に確かめさせるため（shipFees → create_checkout の "ship_fee"。額は DB が決める） */
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { PREFECTURES } from "@/components/account/options";
import { FormMessage, useAction } from "@/components/useAction";
import { placeOrder } from "@/lib/actions/checkout";
import { yen } from "@/lib/format";
import { MEDIA_DELIVERY, MEDIA_DELIVERY_NOTE } from "@/lib/media-category";
import {
  COD_NOTE,
  POST_OFFICE_NOTES,
  PROXY_FEE_NAME,
  PROXY_NAME,
  boxShipFee,
  postOfficeFieldHints,
  sellerBurdenText,
  shipAllowed,
  shipChoiceLabel,
  shipFeeText,
  shipMethodOf,
  shipMethodsFor,
  type Delivery,
  type ProxyBy,
  type ShipMethod,
} from "@/lib/shipping";

export type AddressValue = { name: string; postal: string; prefecture: string; address1: string; address2: string; phone: string };
export type MethodChoice = { value: "card" | "bank" | "paypay" | "transfer" | "mock"; label: string; note: string };
/** 発送のまとまり（箱）。同じ出品者・同じ代理配送かの物は1つの箱で届き、送料（代理配送の箱は代理配送料も）は1回 */
export type ShipUnitChoice = {
  key: string;
  sellerName: string;
  /** 画像・動画（配送方法も送料も無い。1件ずつ） */
  media: boolean;
  anonymous: boolean;
  /** 代理配送の負担（"seller" = 出品者が「代理配送で送る」を選んだ商品が入っている）。代理配送でなければ null */
  by: ProxyBy | null;
  listingIds: string[];
};

type PostOfficeValue = { postOffice: string; postal: string; prefecture: string; address1: string; name: string; phone: string };

const EMPTY: AddressValue = { name: "", postal: "", prefecture: "", address1: "", address2: "", phone: "" };
const EMPTY_PO: PostOfficeValue = { postOffice: "", postal: "", prefecture: "", address1: "", name: "", phone: "" };

export default function CheckoutForm({
  listingIds,
  methods,
  initialAddress,
  closed,
  goodsTotal,
  proxyTotal,
  units,
}: {
  listingIds: string[];
  methods: MethodChoice[];
  initialAddress: AddressValue | null;
  /** メンテナンス中など、受け付けないとき */
  closed: boolean;
  /** 商品代金（オプションを含む。代理配送料・送料は含まない）の合計 */
  goodsTotal: number;
  /** 購入者が払う代理配送料（箱に1回。出品者の負担の箱は 0）の合計 */
  proxyTotal: number;
  /** 発送のまとまり（送料は箱に1回） */
  units: ShipUnitChoice[];
}) {
  const { pending, error, message, run, setError } = useAction();
  const [delivery, setDelivery] = useState<Delivery>("home");
  const [addr, setAddr] = useState<AddressValue>(initialAddress ?? EMPTY);
  const [po, setPo] = useState<PostOfficeValue>(EMPTY_PO);
  const [ships, setShips] = useState<Record<string, ShipMethod | "">>({});
  const [method, setMethod] = useState<MethodChoice["value"] | "">(methods.length === 1 ? methods[0]!.value : "");
  const [save, setSave] = useState(initialAddress === null);
  const [agree, setAgree] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const set = (k: keyof AddressValue) => (e: { target: { value: string } }) => setAddr((a) => ({ ...a, [k]: e.target.value }));
  const setP = (k: keyof PostOfficeValue) => (e: { target: { value: string } }) => setPo((a) => ({ ...a, [k]: e.target.value }));

  // 送る物の箱だけに、配送方法と送料がある。1つも無ければ（画像・動画だけ）、お届け先・配送方法・送料を出さない（先方の声 ㊷）
  const boxes = units.filter((u) => !u.media);
  const shipped = boxes.length > 0;
  const chosen = boxes.map((u) => shipMethodOf(ships[u.key]));
  // 箱の送料（DB の ship_box_fee と同じ）
  const boxFees = boxes.map((u, i) => boxShipFee(chosen[i]?.value, u.anonymous, u.by));
  const shippingTotal = boxFees.reduce((sum, f) => sum + f, 0);
  const paidBoxes = boxFees.filter((f) => f > 0).length;
  const allChosen = chosen.every((m) => m !== null);
  const allCod = allChosen && chosen.every((m) => m?.cod);
  const someCod = chosen.some((m) => m?.cod);
  const proxyBoxes = boxes.filter((u) => u.anonymous);
  const sellerProxy = proxyBoxes.some((u) => u.by === "seller");
  // 郵便局留めの氏名・電話が出品者に見えるか（代理配送の箱は運営が転送するので見えない）
  const proxyKind = proxyBoxes.length === 0 ? "none" : proxyBoxes.length === boxes.length ? "all" : "some";

  function chooseDelivery(d: Delivery) {
    setDelivery(d);
    // 受け取り方を替えたら、その受け取り方で選べない配送方法（郵便局留めなら着払い）を外す
    setShips((cur) => Object.fromEntries(boxes.map((u) => [u.key, shipAllowed(cur[u.key], d) ? cur[u.key]! : ""])));
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    // 配送方法を選んだかは、お届け先の欄と一緒にサーバーで確かめる（画面の上の欄の誤りを先に出す）
    if (!method) {
      setError("支払い方法を選んでください。");
      return;
    }
    if (!agree) {
      setError("利用規約と特定商取引法に基づく表記を確かめて、チェックを入れてください。");
      return;
    }
    run(
      () =>
        placeOrder({
          listingIds,
          method,
          // 箱の物には箱の配送方法を入れる（DB は同じ箱の物が同じ配送方法かを確かめる）
          ships: Object.fromEntries(boxes.flatMap((u) => u.listingIds.map((id) => [id, ships[u.key] ?? ""]))),
          // 画面に出した箱の送料（DB が自分の額と違えば止める。画面の額と決済の額をずらさない）
          shipFees: Object.fromEntries(boxes.flatMap((u, i) => u.listingIds.map((id) => [id, boxFees[i]!]))),
          // 画面に出した箱の区分と、お支払い合計（DB が決め直した区分・合計と違えば止める。出品者が「代理配送で送る」を
          // 替えたあとに、代理配送が外れる・箱が分かれて高くなる、を止める）
          proxies: Object.fromEntries(
            units.flatMap((u) => u.listingIds.map((id) => [id, u.media ? "media" : u.anonymous ? (u.by === "seller" ? "seller" : "buyer") : "none"] as const)),
          ),
          shownTotal: goodsTotal + proxyTotal + shippingTotal,
          ...(shipped && {
            address: delivery === "home" ? { delivery, ...addr } : { delivery, ...po },
            saveAddress: delivery === "home" && save,
          }),
        }),
      (data) => {
        if (!data?.url) return;
        setLeaving(true);
        window.location.assign(data.url);
      },
    );
  }

  const busy = pending || leaving;
  return (
    <form className="card" onSubmit={submit} noValidate>
      {shipped ? (
        <>
        <h2 className="section-title">受け取り方</h2>
        <div className="stack" role="radiogroup" aria-label="受け取り方">
          <label className="check">
            <input type="radio" name="delivery" value="home" checked={delivery === "home"} onChange={() => chooseDelivery("home")} />
            <span className="strong">自宅などで受け取る</span>
          </label>
          <label className="check">
            <input type="radio" name="delivery" value="post_office" checked={delivery === "post_office"} onChange={() => chooseDelivery("post_office")} />
            <span>
              <span className="strong">郵便局留め</span>
              <span className="hint" style={{ display: "block" }}>
                自宅の住所を出品者に知らせず、指定の郵便局で受け取ります（日本郵便だけ）。
              </span>
            </span>
          </label>
        </div>

        <hr className="divider" />
        {delivery === "post_office" ? (
          <PostOfficeFields po={po} setP={setP} proxy={proxyKind} />
        ) : (
          <>
            <h2 className="section-title">お届け先</h2>
            <div className="field">
              <label htmlFor="co-name">
                お名前<span className="req">必須</span>
              </label>
              <input id="co-name" type="text" autoComplete="name" maxLength={30} value={addr.name} onChange={set("name")} required />
            </div>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="co-postal">
                  郵便番号<span className="req">必須</span>
                </label>
                <input
                  id="co-postal"
                  type="text"
                  inputMode="numeric"
                  autoComplete="postal-code"
                  placeholder="123-4567"
                  maxLength={8}
                  value={addr.postal}
                  onChange={set("postal")}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="co-pref">
                  都道府県<span className="req">必須</span>
                </label>
                <select id="co-pref" autoComplete="address-level1" value={addr.prefecture} onChange={set("prefecture")} required>
                  <option value="">選んでください</option>
                  {PREFECTURES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="co-addr1">
                市区町村・番地<span className="req">必須</span>
              </label>
              <input id="co-addr1" type="text" autoComplete="address-line1" maxLength={100} value={addr.address1} onChange={set("address1")} required />
            </div>
            <div className="field">
              <label htmlFor="co-addr2">建物名・部屋番号</label>
              <input id="co-addr2" type="text" autoComplete="address-line2" maxLength={100} value={addr.address2} onChange={set("address2")} />
            </div>
            <div className="field">
              <label htmlFor="co-phone">
                電話番号<span className="req">必須</span>
              </label>
              <input id="co-phone" type="tel" autoComplete="tel" placeholder="09012345678" maxLength={15} value={addr.phone} onChange={set("phone")} required />
              <p className="hint">配送の連絡にだけ使います。代理配送のときは、出品者には見えません。</p>
            </div>
            <label className="check">
              <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
              <span>このお届け先を次回のために保存する</span>
            </label>
          </>
        )}
        </>
      ) : (
        <div data-testid="checkout-media">
          <h2 className="section-title">お渡し方法</h2>
          <p>{MEDIA_DELIVERY_NOTE}</p>
        </div>
      )}

      <hr className="divider" />
      {shipped ? (
        <>
        <h2 className="section-title">配送方法</h2>
        {boxes.map((u) => (
          <ShipUnitField
            key={u.key}
            unit={u}
            many={boxes.length > 1}
            delivery={delivery}
            value={ships[u.key] ?? ""}
            onChange={(m) => setShips((cur) => ({ ...cur, [u.key]: m }))}
          />
        ))}
        {delivery === "post_office" && <p className="hint">郵便局留めで選べるのは、レターパックライトだけです。</p>}
        </>
      ) : (
        <h2 className="section-title">お支払い金額</h2>
      )}
      {shipped && boxes.length < units.length && <p className="hint">画像・動画の商品は配送がなく、送料もかかりません（{MEDIA_DELIVERY}します）。</p>}
      <dl className="kv" aria-label="お支払いの合計">
        <dt>商品代金</dt>
        <dd data-testid="checkout-goods">{yen(goodsTotal)}</dd>
        {proxyBoxes.length > 0 && (
          <>
            <dt>{PROXY_FEE_NAME}</dt>
            <dd data-testid="checkout-proxy">
              {yen(proxyTotal)}
              {sellerProxy && `（出品者が${PROXY_NAME}を選んだ商品は出品者の負担）`}
            </dd>
          </>
        )}
        {shipped && (
          <>
          <dt>送料{paidBoxes > 1 ? `（${paidBoxes}箱分）` : ""}</dt>
          <dd data-testid="checkout-shipping">
            {!allChosen
              ? "配送方法を選んでください"
              : allCod
                ? `${yen(0)}（着払い。${COD_NOTE}）`
                : `${yen(shippingTotal)}${someCod ? `（ほかは着払い。${COD_NOTE}）` : ""}`}
          </dd>
          </>
        )}
        <dt>お支払い合計（税込）</dt>
        <dd className="strong" data-testid="checkout-total">
          {yen(goodsTotal + proxyTotal + shippingTotal)}
        </dd>
      </dl>
      {someCod && (
        <p className="hint" data-testid="checkout-cod-note">
          着払いの箱は、{COD_NOTE}（受け取りのときに配送会社へ払います）。
        </p>
      )}
      {shipped && (
        <p className="hint">
          送料は、同じ出品者の商品ならまとめて1回です（1つの箱で届きます）。出品者が違う商品・{PROXY_NAME}の商品は、別の箱で届きます。
          {PROXY_FEE_NAME}も、1つの箱につき1回です。
        </p>
      )}

      <hr className="divider" />
      <h2 className="section-title">お支払い方法</h2>
      {methods.length === 0 ? (
        <p className="notice warn">ただいま購入を受け付けていません。時間をおいてお試しください。</p>
      ) : (
        <div className="stack" role="radiogroup" aria-label="お支払い方法">
          {methods.map((m) => (
            <label className="check" key={m.value}>
              <input type="radio" name="method" value={m.value} checked={method === m.value} onChange={() => setMethod(m.value)} />
              <span>
                <span className="strong">{m.label}</span>
                <span className="hint" style={{ display: "block" }}>
                  {m.note}
                </span>
              </span>
            </label>
          ))}
        </div>
      )}

      <hr className="divider" />
      <label className="check">
        <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
        <span>
          <Link href="/terms" target="_blank">
            利用規約
          </Link>
          と
          <Link href="/legal" target="_blank">
            特定商取引法に基づく表記
          </Link>
          を確かめました。商品の性質上、{shipped ? "お届け後" : "お渡し後"}の返品はできません。
        </span>
      </label>
      <FormMessage error={error} message={message} />
      <button type="submit" className="btn primary block" disabled={busy || closed || methods.length === 0}>
        {leaving ? "お支払いの画面へ移動しています…" : pending ? "注文を作っています…" : "注文を確定してお支払いへ"}
      </button>
    </form>
  );
}

/** 1つの箱の配送方法。箱が2つ以上なら、どの出品者の箱かを見出しに出す */
function ShipUnitField({
  unit,
  many,
  delivery,
  value,
  onChange,
}: {
  unit: ShipUnitChoice;
  many: boolean;
  delivery: Delivery;
  value: ShipMethod | "";
  onChange: (m: ShipMethod) => void;
}) {
  const name = many ? `配送方法（${unit.sellerName}さん${unit.anonymous ? `・${PROXY_NAME}` : ""}）` : "配送方法";
  const choices = shipMethodsFor(delivery);
  return (
    <div className="stack">
      {many && (
        <p className="strong">
          {unit.sellerName}さんから{unit.anonymous ? `（${PROXY_NAME}）` : ""}・{unit.listingIds.length}点
        </p>
      )}
      <div className="stack" role="radiogroup" aria-label={name}>
        {choices.map((m) => (
          <label className="check" key={m.value}>
            <input type="radio" name={`ship-${unit.key}`} value={m.value} checked={value === m.value} onChange={() => onChange(m.value)} />
            <span>
              <span className="strong">{shipChoiceLabel(m, unit.anonymous)}</span>
              <span className="hint" style={{ display: "block" }}>
                {shipFeeText(m, unit.anonymous, unit.by)}
              </span>
            </span>
          </label>
        ))}
      </div>
      {unit.listingIds.length > 1 && (
        <p className="hint">
          この{unit.listingIds.length}点は1つの箱で届き、{unit.anonymous && unit.by !== "seller" ? `送料と${PROXY_FEE_NAME}` : "送料"}は1回です。
        </p>
      )}
      {unit.anonymous && unit.by === "seller" && (
        <p className="hint">
          出品者が「{PROXY_NAME}で送る」を選んだ商品が入っているので、{sellerBurdenText(value)}
        </p>
      )}
      {unit.anonymous && unit.by !== "seller" && (
        <p className="hint">
          {PROXY_NAME}は、出品者から運営へ1回・運営からお届け先へ1回送るので、レターパックライトは2枚分の送料です。着払いは、運営からお届け先への送料を受け取りのときに払います。
        </p>
      )}
    </div>
  );
}

/** 郵便局留めの受取先（局の郵便番号・住所・郵便局名と、受取人の氏名）。注意書きは欄の下に出す */
function PostOfficeFields({
  po,
  setP,
  proxy,
}: {
  po: PostOfficeValue;
  setP: (k: keyof PostOfficeValue) => (e: { target: { value: string } }) => void;
  /** 箱の代理配送（全部・一部・無し）。氏名・電話の欄の一言を替える */
  proxy: "all" | "some" | "none";
}) {
  const hints = postOfficeFieldHints(proxy);
  return (
    <>
      <h2 className="section-title">受け取る郵便局</h2>
      <div className="field">
        <label htmlFor="po-office">
          受取郵便局名<span className="req">必須</span>
        </label>
        <input id="po-office" type="text" placeholder="例：新宿郵便局" maxLength={32} value={po.postOffice} onChange={setP("postOffice")} required />
        <p className="hint">宛名は「〇〇郵便局留」になります。郵便局の名前と住所は、日本郵便のサイトで確かめてください。</p>
      </div>
      <div className="grid-2">
        <div className="field">
          <label htmlFor="po-postal">
            郵便局の郵便番号<span className="req">必須</span>
          </label>
          <input id="po-postal" type="text" inputMode="numeric" placeholder="123-4567" maxLength={8} value={po.postal} onChange={setP("postal")} required />
        </div>
        <div className="field">
          <label htmlFor="po-pref">
            郵便局の都道府県<span className="req">必須</span>
          </label>
          <select id="po-pref" value={po.prefecture} onChange={setP("prefecture")} required>
            <option value="">選んでください</option>
            {PREFECTURES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor="po-addr1">
          郵便局の住所（市区町村・番地）<span className="req">必須</span>
        </label>
        <input id="po-addr1" type="text" maxLength={100} value={po.address1} onChange={setP("address1")} required />
      </div>
      <div className="field">
        <label htmlFor="po-name">
          受取人氏名（フルネーム）<span className="req">必須</span>
        </label>
        <input id="po-name" type="text" autoComplete="name" maxLength={30} value={po.name} onChange={setP("name")} required />
        <p className="hint" data-testid="po-name-hint">{hints.name}</p>
      </div>
      <div className="field">
        <label htmlFor="po-phone">電話番号（任意）</label>
        <input id="po-phone" type="tel" autoComplete="tel" placeholder="09012345678" maxLength={15} value={po.phone} onChange={setP("phone")} />
        <p className="hint">{hints.phone}</p>
      </div>
      <div className="notice" role="note" aria-label="郵便局留めの注意">
        <p className="strong">郵便局留めの注意</p>
        <ul>
          {POST_OFFICE_NOTES.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </div>
    </>
  );
}

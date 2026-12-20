"use client";
/* お届け先と支払い方法を入れて注文する。サーバーが注文を作り、決済会社の画面の URL を返すので、そこへ移る。
   受け取り方は「自宅など」と「郵便局留め」（先方の依頼 2026-12-20）。郵便局留めは日本郵便の配送方法だけ選べる。
   送料は配送方法で決まり、注文（商品1点）ごとにかかる。ここの合計は見せるためだけ（額は DB の create_checkout が決める） */
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { PREFECTURES } from "@/components/account/options";
import { FormMessage, useAction } from "@/components/useAction";
import { placeOrder } from "@/lib/actions/checkout";
import { yen } from "@/lib/format";
import { POST_OFFICE_NOTES, shipFeeText, shipMethodOf, shipMethodsFor, type Delivery, type ShipMethod } from "@/lib/shipping";

export type AddressValue = { name: string; postal: string; prefecture: string; address1: string; address2: string; phone: string };
export type MethodChoice = { value: "card" | "bank" | "paypay" | "transfer" | "mock"; label: string; note: string };

type PostOfficeValue = { postOffice: string; postal: string; prefecture: string; address1: string; name: string; phone: string };

const EMPTY: AddressValue = { name: "", postal: "", prefecture: "", address1: "", address2: "", phone: "" };
const EMPTY_PO: PostOfficeValue = { postOffice: "", postal: "", prefecture: "", address1: "", name: "", phone: "" };

export default function CheckoutForm({
  listingIds,
  methods,
  initialAddress,
  closed,
  itemsTotal,
  itemCount,
}: {
  listingIds: string[];
  methods: MethodChoice[];
  initialAddress: AddressValue | null;
  /** メンテナンス中など、受け付けないとき */
  closed: boolean;
  /** 商品（オプション・匿名配送を含む）の合計。送料は含まない */
  itemsTotal: number;
  /** 注文の数（送料は1点ごと） */
  itemCount: number;
}) {
  const { pending, error, message, run, setError } = useAction();
  const [delivery, setDelivery] = useState<Delivery>("home");
  const [addr, setAddr] = useState<AddressValue>(initialAddress ?? EMPTY);
  const [po, setPo] = useState<PostOfficeValue>(EMPTY_PO);
  const [ship, setShip] = useState<ShipMethod | "">("");
  const [method, setMethod] = useState<MethodChoice["value"] | "">(methods.length === 1 ? methods[0]!.value : "");
  const [save, setSave] = useState(initialAddress === null);
  const [agree, setAgree] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const set = (k: keyof AddressValue) => (e: { target: { value: string } }) => setAddr((a) => ({ ...a, [k]: e.target.value }));
  const setP = (k: keyof PostOfficeValue) => (e: { target: { value: string } }) => setPo((a) => ({ ...a, [k]: e.target.value }));

  const shipChoices = shipMethodsFor(delivery);
  const chosen = shipMethodOf(ship);
  const shippingTotal = (chosen?.fee ?? 0) * itemCount;

  function chooseDelivery(d: Delivery) {
    setDelivery(d);
    // 郵便局留めに切り替えたら、選べない配送方法（ヤマト）を外す
    if (d === "post_office" && ship && shipMethodOf(ship)?.carrier !== "japanpost") setShip("");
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
          ship,
          address: delivery === "home" ? { delivery, ...addr } : { delivery, ...po },
          saveAddress: delivery === "home" && save,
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
        <PostOfficeFields po={po} setP={setP} />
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
            <p className="hint">配送の連絡にだけ使います。匿名配送のときは、出品者には見えません。</p>
          </div>
          <label className="check">
            <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
            <span>このお届け先を次回のために保存する</span>
          </label>
        </>
      )}

      <hr className="divider" />
      <h2 className="section-title">配送方法</h2>
      <div className="stack" role="radiogroup" aria-label="配送方法">
        {shipChoices.map((m) => (
          <label className="check" key={m.value}>
            <input type="radio" name="ship" value={m.value} checked={ship === m.value} onChange={() => setShip(m.value)} />
            <span>
              <span className="strong">{m.label}</span>
              <span className="hint" style={{ display: "block" }}>
                {shipFeeText(m)}
              </span>
            </span>
          </label>
        ))}
      </div>
      {delivery === "post_office" && <p className="hint">郵便局留めで選べるのは、日本郵便の配送方法だけです。</p>}
      <dl className="kv" aria-label="お支払いの合計">
        <dt>商品の合計</dt>
        <dd>{yen(itemsTotal)}</dd>
        <dt>送料{chosen && itemCount > 1 && !chosen.cod ? `（${yen(chosen.fee)} × ${itemCount}点）` : ""}</dt>
        <dd>{!chosen ? "配送方法を選んでください" : chosen.cod ? "着払い（受け取りのときに払う）" : yen(shippingTotal)}</dd>
        <dt>お支払い合計（税込）</dt>
        <dd className="strong" data-testid="checkout-total">
          {yen(itemsTotal + shippingTotal)}
        </dd>
      </dl>
      {itemCount > 1 && <p className="hint">送料は、商品1点（注文1件）ごとにかかります。出品者ごとに別々に発送されます。</p>}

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
          を確かめました。商品の性質上、お届け後の返品はできません。
        </span>
      </label>
      <FormMessage error={error} message={message} />
      <button type="submit" className="btn primary block" disabled={busy || closed || methods.length === 0}>
        {leaving ? "お支払いの画面へ移動しています…" : pending ? "注文を作っています…" : "注文を確定してお支払いへ"}
      </button>
    </form>
  );
}

/** 郵便局留めの受取先（局の郵便番号・住所・郵便局名と、受取人の氏名）。注意書きは欄の下に出す */
function PostOfficeFields({
  po,
  setP,
}: {
  po: PostOfficeValue;
  setP: (k: keyof PostOfficeValue) => (e: { target: { value: string } }) => void;
}) {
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
        <p className="hint">受け取りのときに見せる本人確認書類と同じ氏名にしてください。出品者の伝票に載ります。</p>
      </div>
      <div className="field">
        <label htmlFor="po-phone">電話番号（任意）</label>
        <input id="po-phone" type="tel" autoComplete="tel" placeholder="09012345678" maxLength={15} value={po.phone} onChange={setP("phone")} />
        <p className="hint">入れると、郵便局からの連絡用に出品者の伝票に載ります。</p>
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

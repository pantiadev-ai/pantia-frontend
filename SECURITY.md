# セキュリティ設計メモ（パンティア）

> 新しいアプリ・サービスを作るときに、**コードを書く前に**埋める。型の正本は
> `C:\Users\OWNER\Dropbox\AI関連\knowledge\core\28_security_baseline.md`（§0 新しく作るときの道順）。
> 当てはまらない欄は消さずに「なし（理由）」と書く。まだ決められない値は「仮（決める人・決める日）」と書く。
> **「仮」は公開の前に全部なくす**（`node scripts/security-design-check.mjs --release` が「仮」の残りで落ちる）。
> 機能を足したら、同じ日にここも直す。

パンティアは、18歳以上・本人確認済みの人だけが使う、リユースインナーの個人間売買（C2C）サイト。
Next.js 16（Vercel）＋ Supabase（DB・Auth・Storage・Realtime）。常駐サーバー（Railway など）は使わない。

## 1. 何を預かるか（28 §P1・§P3）

| データ | 例 | 分類（公開／業務／個人情報／機微） | 置き場 | 消す日・消し方 | 消す日を決めた人・根拠 |
|---|---|---|---|---|---|
| 会員の基本 | メールアドレス・ニックネーム・役割 | 個人情報 | Supabase Auth・profiles | 退会でニックネーム等を消し（withdraw_account）、Auth の利用者は止める（ban。取引の記録が利用者を指すので行は消さない。メールアドレスは Auth に残り、同じアドレスで登録し直せない） | 開発（仕様書 §2・§7 の退会）。 仮（社長・公開前に、残したメールアドレスを伏せ字に替えるか決める） |
| 公開プロフィール | 自己紹介・年代・職業・身長・体型・アイコン | 公開（本人が出す） | profiles・avatars の箱 | 退会で消す。停止中・退会は他人から見えない（profiles_read） | 開発（仕様書 §6） |
| 生年月日・本人確認の書類 | 身分証の写真・生年月日 | 機微 | kyc_applications・kyc-documents の箱（非公開） | 書類は審査の結果が出て7日後に消す（cleanup_retention と cron の cleanup） | 開発（年齢の確認だけに使い、長く持たない）。 仮（社長・公開前に7日でよいか決める） |
| 配送先（郵便局留めの受取先を含む） | 氏名・住所・電話。郵便局留め（0030）は受取人の氏名・郵便局名・局の郵便番号と住所・電話（任意）。受け取り方（自宅など／郵便局留め）も同じ行に持つ（受け取り方だけは個人情報でないので orders.delivery にも写し、自動の取引完了の日数に使う。局名・住所・氏名・電話は orders に写さない） | 個人情報 | order_addresses・saved_addresses（郵便局留めは注文の order_addresses だけ。保存先には入れない） | 取引の完了・取消から90日で消す（返金待ちは残す。郵便局留めも同じ行なので同じ時期） | 開発（問い合わせ対応の期間） |
| 代理配送の到着・再発送の記録（0036） | 運営に着いた時刻・照合のメモ（500字まで）・再発送の配送会社と追跡番号・再発送の時刻・登録した運営 | 個人情報（再発送の追跡番号から購入者の届け先の地域が分かることがある） | proxy_reships（注文ごと。orders には列を足さない＝出品者が行ごと読めるため）。購入者本人は時刻・配送会社・追跡番号だけ読める（列の許可）。**出品者には見せない**（RLS で出品者は読めない・お知らせは購入者だけ・取引のチャットに書かない）。照合のメモと登録した運営は運営だけ。書くのは管理の関数だけ（service_role も直に書けない）。写しが2か所に残る: ①監査ログ audit_logs の detail（到着の照合のメモ・再発送の配送会社と追跡番号。運営だけが読める）②購入者のお知らせ notifications の本文（再発送の配送会社と追跡番号・注文番号。購入者本人だけが読める） | proxy_reships は注文の行と同じく残す（注文が消えると一緒に消える）。写しは、監査ログが2年、お知らせが既読なら90日・最長1年で消える（cleanup_retention）。照合のメモには住所・氏名・電話を書かない（画面の決まりに出す） | 開発（先方の配送仕様書 2026-12-21「05」） |
| 振込先の口座 | 銀行・支店・口座番号・名義 | 機微 | bank_accounts（本人と運営者だけ。管理画面の一覧は下4桁。全桁を出すのは2か所だけ: 振込の処理の画面で申請中の振込を処理する確認の窓（申請の写し payouts の番号）と、キャラのユーザーの詳細の画面で「口座を表示」を押したとき（見るたびに `bank_account.view` を記録。admin_character_bank）） | 退会で消す | 開発 |
| 運営の振込先（銀行振込の受け取り口座） | 銀行・支店・種別・口座番号・名義 | 業務（購入者に見せる口座） | site_settings の transfer_*（書けるのは運営者だけ。読むのは振込の案内の画面・管理画面・購入の流れのページ（/how-to-buy。ログインなしで見られ、検索にも載る。先方の依頼 2026-12-07 で口座を載せる。振込の受付を切っている間は出さない）で、どれもサーバーの中で読む） | 運営者が管理画面で替える・消す | 開発。口座は社長が管理画面で入れる（開発者は入れない） |
| 取引・お金 | 注文・売上の台帳・振込申請・銀行振込の控え（振込名義の記号・請求額・入金額・確かめた運営） | 業務 | orders・ledger_entries・payouts・bank_transfers | 7年残す（帳簿の保存）。退会しても取引の相手のために消さない | 開発（法人税法の保存期間）。 仮（社長・公開前に税理士と確認） |
| やりとり | チャット・つぶやき・コメント・レビュー | 個人情報（本人が書いた物） | messages・posts・post_comments・reviews・chat-images の箱 | 退会でつぶやき・画像を消す。チャットは相手の控えとして残す（名前は「退会したユーザー」） | 開発（相手の取引の証拠） |
| メッセージの同意 | 「運営が通報と保留の物を確かめる。必要なときは理由を記録して会話を確かめる」への同意の版と時刻（今は版2。版1の人は送る前に同意し直す） | 業務 | message_consents（本人だけが読める。書くのは agree_message_terms・withdraw_message_terms だけ） | 取り消すと行を消す。退会では消さない（退会した人は送れない。profiles の行を消すときに一緒に消える） | 開発（2026-11-03） |
| 禁止ワード | 運営が決めた語（200語まで・1語30字まで） | 業務 | site_settings.banned_words（利用者に列の権限を渡さない） | 運営者が管理画面で替える・消す。監査ログには語の数だけ残す | 開発（2026-11-03） |
| 画面を開いた時刻 | 最後にサイトを開いた時刻（3分に1回まで書く） | 公開（出品者のページ・商品ページの「オンライン」「N分前にログイン」）。画面に出すのは運営の設定 site_settings.show_presence が true のときだけ（既定は隠す。改修リスト 行9）。隠すのは画面の表示とオンラインの絞り込みで、列は今までどおり読める | profiles.last_seen_at（書くのは touch_last_seen だけ。active の本人の行だけ） | 時刻は1つだけで、履歴は持たない。退会でも列は消さないが、停止中・退会の人は他人から見えない（profiles_read） | 開発（仕様書の見本の「オンライン」の印。2026-11-03 から書き始めた） |
| 通報・制裁 | 通報の中身・警告・停止の理由 | 業務 | reports・user_sanctions・audit_logs | 操作の記録は2年で消す | 開発 |
| 代理登録の台帳 | 登録した運営・同意を確かめた時刻・リンクを作った回数・本人に渡した時刻・運営のメモ（200字まで） | 業務 | proxy_registrations（運営者だけ。利用者からは読めない） | 利用者の行（profiles）と同じく残す（退会しても、だれが代わりに作ったかの控えにする）。メモには連絡の経路などだけを書き、住所・電話・書類の中身は書かない（画面の決まりに出す） | 開発 |
| 順位の固定・おすすめ（0027・0044） | 運営が週間ランキングで固定した順位・「おすすめ」に選んだ相手・操作した運営 | 業務 | ranking_pins・recommendations（service_role だけが読め、書くのは管理の関数だけ）。公開の weekly_ranking は返す項目を名指しで選び、件数（販売数・今週の注文数・点数）と固定の印を返さない。固定の印つきの並び weekly_ranking_rows は service_role だけ | 外すまで。操作は audit_logs に残る | 開発 |
| 決済の受け取り記録 | 決済会社からの通知の中身 | 業務 | payment_events | 400日で消す | 開発（チャージバックの期限） |
| 送ったお知らせの控え | メールの件名・本文 | 個人情報 | mail_outbox | 180日で消す | 開発 |
| 運営あての知らせ（年齢確認の申請が届いた・メッセージが保留になった、など。0039・0041） | 件名・本文（年齢確認なら申請番号・ニックネーム（「. : / @」は全角にしてリンクにさせない）・申請の日時・管理画面の申請のページだけ。生年月日・書類・メールアドレスは書かない。保留のメッセージなら送った人のニックネーム（同じく全角）・日時・保留の一覧のページだけで、会話の中身は書かない）。宛先は運営のアドレス1件（site_settings.admin_mail_to） | 個人情報（ニックネームが入る。mail_outbox と同じ） | admin_mail_queue（RLS つき・利用者も service_role も直には触れない。積むのは enqueue_admin_mail、拾うのは claim_admin_mail_batch だけ。同じ種類は1時間に1通までにまとめる）。宛先の列は利用者に読ませない。変えるのは管理者だけ（admin_set_admin_mail_to。記録にアドレスは残さない） | 30日で消す（送った控えは mail_outbox に残る） | 開発（2026-12-21 社長「年齢確認が飛んできたときに運営のメールにメール通知」） |
| メールの文面 | お知らせのメールの件名と書き出し（宛先や個人の情報は持たない） | 業務 | mail_templates（書けるのは管理者だけ。差し込みは題とサイト名だけ。変えるたびに `mail_template.update` を記録） | 管理者が管理画面で替える・既定に戻す | 開発 |
| お知らせ | 注文・メッセージの通知 | 業務 | notifications | 既読は90日・未読も1年で消す | 開発 |
| 通知（フォロー・いいね・お気に入り。0045） | だれが・だれの・どのつぶやき／商品に・いつ | 個人情報（購入者の好みが分かる） | reactions（RLS つき・方針なし。利用者も service_role も直に読み書きできない）。読むのは my_reactions（本人と自分の店のキャスト。own_ids。管理者本人の一覧に運営のキャラの分は混ざらない）と admin_reactions（管理者・運営のキャラの分だけ）で、返すのは公開名（購入者は K***さん）と人数だけ。**購入者の id は出品者に渡さない**。メールは送らない | 既読は90日・未読も1年で消す（cleanup_retention）。取り消し・ブロック・退会・商品の削除でも消す | 開発（先方の依頼 2026-12-30） |

機微（マイナンバー・健康・子供の声や写真・口座など）を持つなら、持つ理由と見られる人: 身分証の写真と生年月日は「18歳以上の確認」のためだけに持つ。見られるのは運営者だけ（審査の間、5分の期限つきURL）。本人も上げたあとは見られない。口座は振込のためだけに持ち、本人と運営者だけが見る（画面の一覧では下4桁。全桁を出すのは、振込の処理の画面で申請中の振込を処理する確認の窓（振込の文を作るため。申請の写し payouts の番号）と、キャラのユーザーの詳細の画面の2か所。キャラの売上は運営が受け取るので、「口座を表示」を押したときだけ全桁を出し、見るたびに `bank_account.view` を記録する。一般の売手の口座をこの画面で出そうとすると DB が断る）。マイナンバーは受け取らない（提出の画面で「マイナンバーの面は出さない」と案内する）。

## 2. 役割と権限（だれが何をできるか。28 §A・§B1・ASVS V8）

| 役割（例: 職人・事務・会社の管理者・運営者・ログインなし） | 見られる物 | 書ける・消せる物 | 他の会社・他の人の物に届かない仕組み（RLS の方針・関数の中の確認など） |
|---|---|---|---|
| ログインなし | 公開の出品・出品者・つぶやき・ランキング・規約 | なし | anon は RLS の公開の行だけ。profiles は列ごとの許可で公開の列だけ |
| 購入者（buyer） | 上に加えて、自分の注文・カート・お気に入り・フォロー・チャット・お知らせ | 購入（本人確認済み）・レビュー・コメント・いいね・フォロー・通報・チャット | RLS の `= auth.uid()`。お金と状態の変更は DB の関数の中で本人と状態を確かめる |
| 出品者（seller） | 上に加えて、自分の売上・振込・出品の管理・自分宛ての注文の配送先（支払い後〜発送まで。代理配送（前の匿名配送）は見えない。郵便局留めは自宅ではなく局の住所・郵便局名・受取人の氏名）。代理配送の到着・再発送の記録（再発送の追跡番号・照合のメモ）は見えない（0036） | 出品（公開は本人確認済み）・つぶやき・発送・振込申請 | 出品・つぶやきは seller/author = auth.uid() を方針と関数で二重に。配送先は order_addresses の方針で期間を絞る |
| 店舗（店舗プラン。shops が承認済み） | 出品者の物に加えて、自分の店のキャラ（キャスト）のプロフィール・下書きを含む出品・つぶやき | 自分の店のキャラとしての出品・つぶやき・プロフィールの編集・キャラの登録（上限まで。確認の記録が要る）・特商法の表記の文 | 「本人か、承認済みの自分の店のキャラか」を acting_ids()・acts_for() の1か所で決め、listings・posts・profiles の本人の方針と関数がそれを使う。server action も actAs を DB に確かめる（actingSeller）。よその店のキャラ・承認の前・取り消しのあとは 0件 |
| 運営者（admin_users） | 全部（本人確認の書類は期限つきURL） | 本人確認の審査・停止・警告・退会・出品の非表示・取消と返金・振込・銀行振込の入金の確認（口座で見た入金額を入れ、請求額と違えば確定しない。admin_confirm_transfer）・設定（禁止ワード・メールの文面を含む）・キャラの口座を全桁で見る（記録が残る）・代理配送の到着と再発送の登録（admin_proxy_arrived・admin_proxy_reship。監査ログに残る）と、再発送の宛先を見る（代理配送の注文で出品者が発送済みの間だけ、注文の詳細の「宛先を表示」を押したとき。見るたびに `order.proxy_address_view` を記録。admin_proxy_address。ほかの注文の住所は管理画面に出さない）・代理登録（本人に頼まれたときだけ。下の「代理登録」）・キャラとしてつぶやく／キャラのつぶやきを消す（運営のキャラだけ。本物の売手の名前ではつぶやけない。admin_create_character_post・admin_delete_character_post。監査ログに管理者が残る）・運営のキャラとしての操作（出品・つぶやき・注文・メッセージ・プロフィール。下の「運営のキャラの管理」）・会話を見る（通報か保留・非表示のあるメッセージからだけ。下の「メッセージの守り」） | 管理の関数は service_role だけが呼べ、最初に assert_admin(p_admin) で確かめる。画面は requireAdmin() で、運営者でなければ 404 |

役割・所属・運営者の印を、利用者が自分で書き換えられない仕組み（28 §A2）: profiles の更新の許可は列ごと（ニックネーム・自己紹介など）で、role・kyc_status・status は許可に無い。役割の変更は申請（request_role_change）→運営者の承認だけ。運営者の印は別の表 admin_users にあり、利用者からは読めも書けもしない。

店舗の印（profiles.is_shop。0034）は、運営者だけが替える。店舗の出品者は販売手数料が店舗の率（site_settings.shop_fee_rate・既定 10%）になり、ほかは全体の率（fee_rate・既定 15%）。手数料を下げる印なので、本人には書かせない。

- 書けない仕組み（二重）: is_shop の update・insert の許可を画面の利用者に渡さない（列ごとの許可）。それでも許可をうっかり渡したときのために、trigger profiles_guard_shop が画面の利用者（is_end_user()）による書き換えを止める（pantia:shop_admin_only）。trigger の関数は security definer にしない
- 読める人: 本人は my_profile() で自分の印だけ読める。ほかの人が店舗かは、画面の利用者には読ませない（select の許可も渡さない）
- 決めたこと（#46 の7回目の再点検 P1。直さない）: 公開の見積もり quote_listing の proxy_ok（「代理配送で送る」の商品が、今の率と代理配送料で買えるか）は、出品者の率で決まるので、店舗と個人で答えが分かれる値段の幅がある（例: ¥700・代理配送料 ¥600 で、店舗 10% は true・個人 15% は false）。そのままにする。理由: (1) その幅で「代理配送で送る」の出品は、出品のときの trigger（listings_proxy_price）が店舗でないと止めるので、出品があるだけで同じことが分かる。答えが分かれるのは、出品のあとに店舗の印を外したときか、代理配送料を上げたときだけ。(2) 店舗プランは、店舗の特定商取引法の表記へのリンクを出す決まりなので、店舗であることはどのみち公開される
- 注文の手数料の率・手数料・入金額・出品者の負担（orders.fee_rate・fee・seller_net・seller_charge）も、率から店舗かが分かるので購入者には読ませない（出品者の負担は、500 円の注文に負担を移すと 個人 425・店舗 450 になる）。出品者の負担は 0035 で足した列で、初めから表の select の許可を渡さない。出品者は seller_order_money(uuid[])（security definer・search_path 固定。自分が出品者の注文だけを返す）で読む（0035 の 13・lib/seller-money.ts）。表の列の許可は、新しいアプリを出したあとに supabase/post-deploy/20_hide_seller_money.sql で外す（前のアプリは表から読むため）
- 替える道は admin_set_shop(p_admin, p_user, p_is_shop, p_from, p_to) だけ。p_from・p_to は確認の窓に出した「替わる前の率」と「替わったあとの率」で、どちらかが今の率と違えば pantia:fee_rate_changed で断る（窓を開いたあとでほかの管理者が率を変えたら、確かめていない引き上げ・引き下げをしない。PR #43 の再点検 3・4回目の点検）。service_role だけが呼べ、assert_admin で確かめ直し、監査ログ user.shop_on / user.shop_off に率と一緒に残す。自分自身・退会済みは替えない。店舗にできるのは出品者だけ。管理画面はユーザーの詳細の「販売手数料」の欄（確認の窓つき）。店舗プラン（0037）の店（shops の行がある人）とキャラには使えない（pantia:bad_state。店の印は承認・取り消し・直接の作成だけが替える。印だけ替えると店の状態と食い違う）。管理画面も、その人には印の切り替えを出さず、店舗の画面へのリンクにする。ただし、申込みの前から 0034 の印があり、申込みを却下・取り消した人は、印を外すことだけできる（却下・取り消しは前からの印を戻さないので、外す道が無くなるため。付け直し・審査中・承認済みは断る。#48 の再点検 P1）
- 率を決める関数 seller_fee_rate(p_seller) は service_role だけ（create_checkout などの中から呼ぶ）。注文は買われたときの率（orders.fee_rate）を持ち、印や率を替えても前の注文は書き換えない
- 運営の振込先（site_settings の transfer_bank・transfer_branch・transfer_type・transfer_number・transfer_holder）は一組で保存する（PR #43 の点検 P1）。サイト設定の保存は変えた項目だけを送るので、そのままだと古い画面から口座番号だけ直すと、ほかの管理者が替えた銀行・支店と混ざった振込先を購入者に案内してしまう。admin_update_settings は、振込先の5つを文字だけで受け（JSON の null・数字は断る）、振込先のどれかを受けるとき・受付をオンにするときに、画面を開いたときの振込先と受付の状態 transfer_expected を求め（振込先は5つ全部も。無ければ bad_request）、行を押さえてから今の振込先・受付の状態と比べて違えば pantia:settings_conflict で断る（画面は「読み込み直して」と出す）。受付オフのつもりで直した口座が、ほかの管理者が受付をオンにしたあとでそのまま購入者に出ないようにするため（再点検 P1）、確かめていない振込先で受付を始めないため（再点検 P2）。transfer_expected は監査ログに残さない（口座番号が入っている）
- 本番の確かめ: post-deploy/05_postcheck.sql の 42（列・許可・trigger・関数の search_path と実行の許可・振込先の一組の確かめ）

運営のキャラの管理（0043）。管理者が、自分の管理者のアカウントのまま、運営のキャラ（character_accounts）として出品・つぶやき・注文・メッセージ・プロフィールを扱う（/admin/characters/[id]）。

- だれが・どのキャラを: operated_character_ids() の1か所で決める。admin_users にいて・利用中で・二段階認証（JWT の aal2）まで済んだ人だけに、利用中の売手のキャラを返す（店のキャスト・店舗のアカウントは除く）。acting_ids()＝own_ids()（本人＋店のキャスト。今までの中身）＋operated_character_ids()。なりすまし（キャラとしてログインし直す）はしない
- 管理者自身の用事には混ぜない: お知らせ（notifications の3つの方針）・会話の一覧と未読（my_threads の引数なし・my_unread_messages）・カート・お気に入り・フォローは own_ids()。注文・振込の画面も own_ids。振込の申請（request_payout）は本人だけのまま＝管理者はキャラの売上を申請できない
- メール無しのキャラ: admin_create_managed_character（service_role・assert_admin）だけが作る。「この管理者が今作った、まだ何も持たない売手」（app_metadata.pantia_character と shop_fresh_seller）でなければ断る。パスワードなし・ban で永久にログインできない・届かないメール（.invalid）。印は外せない（外すとだれも操作できない）。お知らせのメールは claim_mail_batch が「知らせの宛先」へ回す（内部用のメールには送らない）
- 会話: キャラの会話は、運営がキャラの本人なので理由の記録なしで読める（ほかの利用者の会話は、今までどおり理由と記録が要る）。だから、本人から頼まれて代理登録した人をキャラにしない（「キャラにする」の窓の注意）
- 監査: キャラとしての操作は character.*（listing・post・profile・message・order）を actor＝その管理者で残す（shop_act_log と audit()）。出品者の取り消しは order.seller_cancel に via_admin
- 本番の確かめ: post-deploy/05_postcheck.sql の 52（45・48 も own_ids に合わせて直した）

店舗プラン（0037）。店舗が1つのアカウントで複数のキャラ（出品者）を持ち、スタッフが代わりに出品・つぶやく。キャラは自分ではログインしない。

- 店とキャラ: 表 shops（店の情報・状態 pending/approved/rejected/revoked・キャラの上限 1〜20・特商法の文）と shop_casts（キャラと店の結び付き・18歳以上と本人の確認の記録: 確かめた日・方法・確かめた店のユーザー）。どちらも RLS を有効にし、画面の利用者には select も渡さない。service_role も書けない（書くのは definer の関数だけ）
- 承認制: 利用者は shop_apply で申し込む（キャラ・管理者・運営のキャラは申し込めない）。承認・お断り・取り消し・上限・情報の修正・直接の作成は admin_* の関数だけ（service_role・assert_admin・監査ログ shop.*）。承認で role=seller・is_shop=true、取り消しで is_shop=false。購入者を承認するときは、ロールの変更と同じく進行中の注文（支払い待ち〜発送済み）があれば断る（pantia:open_orders）。承認は profile を for update で押さえてから注文を数え、注文の作成（create_checkout）は購入者の profile を for key share で読む。承認と注文が並んでも、出品者に替わった人の支払い待ちが残らない（#48 の再点検 P2）。for share にしないのは、入金の確定（listings の update → purchase_count の update）と鍵の順が逆になり、互いを待って止まるため（#48 の再々点検 P2）。ログインのメールの変更（auth.admin.updateUserById・確認なし）は、運営が直接作った店（created_via=admin）だけ。申し込んだだけの利用者のアドレスを替えると、パスワードの再設定で運営がその人として入れてしまうため。替える前に admin_shop_event（email → shop.email_change_try）で確かめて記録を残し、通らなければ替えない。替えられたら email_done（shop.email_change）、替えられなければ email_failed（shop.email_change_failed）を残す（替える前に「替えました」を残さない。#48 の再点検 P2）。替えたら前のアドレスへ応答のあとに知らせる（送れなければ控えとログに残る）
- 本人か店か: acting_ids()（setof uuid。本人と、shop_ok な自分の店のキャラ）と acts_for(uuid)。shop_ok は「承認済み・is_shop・利用中」。RLS では `x in (select public.acting_ids())` で1回だけ評価する。なりすまし（キャラとしてログインし直す・magic link）はしない。書き込みは店のユーザーのセッションのまま
- 監査: trigger shop_act_log が、店のユーザーが自分の店のキャラの出品・つぶやき・プロフィールを書いたときに shop.listing_* ・shop.post_* ・shop.profile_update を actor＝店のユーザーで残す
- キャラのアカウント: サーバーが auth.admin.createUser で作る。パスワードなし・ban で永久にログインできない・届かないダミーのメール（.invalid）・app_metadata.pantia_shop に店の id。shop_create_cast（service_role）は「作って10分以内・未ログイン・印がこの店・ほかの印なし」の物だけを結ぶ。結べなければ消す。キャラのアカウントは消せない（shop_casts.cast_id は on delete restrict。消すと年齢・本人確認の記録も消えるため）
- 年齢と本人: パンティアはキャラの KYC をしない。店が登録の前に確かめ、記録（shop_casts）と監査ログ kyc.shop_confirm を残したときだけ KYC を approved にする。記録の無いキャラは公開・つぶやきができない
- 上限: trigger shop_casts_limit が店の行を for update で鍵にして、退会していないキャラの数が上限に達していれば止める（pantia:cast_limit）。上限は 1〜10（既定5。社長の決め: 店舗は5人まで・運営のテストは10人まで）。鍵を取ったあとに店の状態（承認済み・is_shop・利用中）も見直し、違えば断る（pantia:shop_not_approved。キャラを作っている最中に取り消しが入っても、取り消した店に入れない）。店舗の画面は my_shop の shop_ok で分け、状態と印が食い違っても押せない画面にしない
- 公開: 店のキャラは shop_ok のときだけ seller_is_public（取り消すとキャラと商品は公開されない）。特商法の表記 shop_legal は承認済みの店だけ。電話は店が選んだときだけ出し、出さないときは「請求があれば遅滞なく開示」
- メール: キャラ宛てのお知らせは claim_mail_batch が店のメールへ送る（キャラのメールは届かないダミー）
- キャストのメッセージの受付は既定で ON（0046。0037 では店が会話を読めないので OFF だったが、0040 で店が読んで返事をできるようになった）。運営のキャラ（character_accounts）とは別の仕組みで、互いに印を付けられない（admin_mark_character・shop_create_cast が断る）
- 止め（0037。第2段の 0040 で外した）: 店のキャラは、注文・売上・入金の作り（第2段）が出るまで人前に出さなかった。DB の shop_cast_held() の1か所で決め、trigger（listings_shop_hold・posts_shop_hold・cart_items_shop_hold・favorites_shop_hold）が公開・つぶやき・カート・お気に入りを断り、seller_is_public も false にした。0040 で shop_cast_held を「使えない店（取り消し・退会・is_shop を外した）のキャラだけ true」にし、画面の lib/shop-labels.ts の SHOP_CAST_HOLD は false にした。取り消した店・退会した店のキャラは、プロフィールの行（profiles_read）・公開の出品者（seller_is_public）・出品の公開・つぶやき・カート・お気に入りのどれでも人前に出さない（再点検 #49）。trigger と式は残すので、また全部を止めるときはこの2つを替える
- 本番の確かめ: post-deploy/05_postcheck.sql の 45

店舗プランの第2段（0040）。注文・売上・入金を店舗で扱う。

- 注文を読む: orders_party_read と order_addresses_seller の出品者の印を acting_ids に。店は自分の店のキャラの注文だけを読む。お届け先は今の出品者と同じ範囲（代理配送でない・支払い済み〜発送済み）で、代理配送の注文では店にも見せない。出品者の額（seller_order_money）も acting_ids
- 注文の操作: prepare_order・ship_order・prepare_shipment・ship_shipment・seller_cancel_order_run の出品者の確かめを acts_for に替え、出品者（キャラ）が利用中か（seller_active。画面から呼べない）も見る。中身（0030・0035 の箱の順・鍵・額の照らし合わせ）は替えない。店が操作したときは監査ログに actor＝店のユーザーで残す（shop.order_prepare・shop.order_ship。取り消しは order.seller_cancel の detail に出品者と via_shop）
- 追跡番号なしの発送（0046）: ship_order・ship_shipment が追跡番号の空を許すのは、ship_tracking_optional（画面から呼べない。今の利用者が shop_ok の店で、出品者が自分の店のキャスト）が真のときだけ。店のアカウント自身の注文・ふつうの出品者・運営のキャラ・よその店・取り消した店は bad_tracking で断る。代理配送の到着（admin_proxy_arrived）は、番号が無ければ同じ発送の連絡（同じ shipped_at）の物だけをまとめる
- 手数料: seller_fee_rate は、店そのものか、承認済み（shop_ok）の店のキャラなら shop_fee_rate。取り消した店のキャラは全体の率に戻る
- 売上: shop_sales()（definer・shop_ok の店だけ・authenticated だけ）がキャラ別の残高・今月と通算の売上・取引中の数を返す。画面は /mypage/sales（/shop/sales はそこへ送る）
- 入金: キャラと承認済みの店は request_payout を使えない（not_allowed。店がここで申請すると、キャラのマイナスの残高を飛ばして店の残高だけを引き出せるため。再点検 #49）。一括の申請には、申請の時の店名と振込先の名義を payouts.shop_name・shop_payee_name に残し（申請の鍵を取ったあとに店の行を for share で押さえ、承認済みをもう一度確かめて、その行の値を書く。鍵を待つ間の取り消し・申し込み直しの名義が紛れない）、運営の入金の画面はこの列で「店舗の一括の申請」と名義を出す（今の shops の行は、申し込み直しや取り消しで替わるため。列は画面の利用者に GRANT しない）。店は shop_request_payout(額) で、キャラの残高を店の台帳へまとめ（台帳の種類 shop_sweep。キャラに −、店に ＋。同じ申請の id を付ける）、店の振込先へ1件の申請にする。店とキャラごとに鍵（pantia.payout:<id>）を取り、口座・申請中・最低額・残高を確かめる。差し戻しは今の作りのまま店の残高へ戻る。運営の入金の画面は、店舗の一括の申請に「店舗（店名）・申込みの名義」を出す（振込先の名義を目で照らす）
- 買い物: 店は自分の店のキャラの商品をカート・お気に入りに入れられない（cart_own_insert・favorites_own_insert）。店のアカウントは購入者でないので買えない
- つぶやき: 店は自分の店のキャラのつぶやきに付いたコメントを消せる（post_comments_delete）。代理の投稿は F の PostComposer に店の版の action（lib/actions/shop-posts.ts。actingSeller と KYC の記録を確かめ、回数の上限はキャラごと・動画は店ごと）を渡す
- メッセージ（社長の決め: 第2段で一緒に作る）: 店はキャラとして会話を読み、返事をする。threads・messages・notifications の RLS の出品者の側を acting_ids に、send_message・mark_thread_read・set_thread_muted・toggle_message_heart・set_thread_negotiating・file_report を acts_for にした（購入者の側は auth.uid() のまま）。送った人（sender_id）はキャラで、打った店舗のユーザーは監査ログ shop.message_send（本文は残さない）。本人確認はキャラ（店舗の確認の記録）、同意は打った人で見る。店から会話を開くのは shop_open_thread（注文か会話がある購入者だけ。open_thread の出品者の側と同じ決まり）。my_threads はこの会話での自分の側（as_id）とキャラの呼び名（as_name）を返す。my_threads(p_as) はその出品者（acts_for）の側の会話に DB で絞ってから200件で切る（「キャラで絞る」が店全体の200件で切れない。acts_for でない id は0件）。よその店・ふつうの出品者・審査中の店・取り消した店は読めず送れない。取り消した店のキャラには購入者からも送れない（誰も読めないため）。キャラあてのお知らせは店が読み、メールは使える店（shop_ok）のアドレスへだけ送る（取り消した店・キャラのダミーのアドレスには送らない）。運営の見守り（通報・保留・禁止の言葉・運営が見られる範囲）は今までどおり。店がキャラとしてブロックするのは扱わない（通報とミュートで扱う）。店は自分のキャラをフォローできない（follows_insert）
- 申込みの知らせ: trigger shops_admin_mail が、申込み・申し込み直し（status が pending になったとき）に運営あてのメールを1通積む（0039 の enqueue_admin_mail）。本文は日時と案内だけで、店名・代表者・住所・電話・メール・名義は書かない
- 退会とロール（再点検 #49）: 店は、持っているキャラの取引中の注文・残高があると退会できない（withdraw_internal。運営の強制の退会も取引中の注文は飛ばさない）。承認済みの店は購入者へロールを替えられない（seller_can_leave が shop_role）。利用停止のキャラの注文は、店も取り消せない（seller_cancel_order_run も seller_active を見る）
- 本番の確かめ: post-deploy/05_postcheck.sql の 48

## 3. 入口（外から呼べる所の全部。28 §B・§M・§N）

| 入口（画面・API・cron・webhook・WebSocket・共有URL） | ログインの要否 | 所属・役割の確認 | 回数の上限 | 備考 |
|---|---|---|---|---|
| 公開の画面（/・/items・/items/[id]・/sellers・/sellers/[id]・/ranking・/tweets・/tweets/[id]・/terms・/privacy・/legal・/help・/contact） | 不要 | なし（RLS の公開の行だけ） | なし | proxy.ts の一覧に無いパスはログインが要る側に倒す |
| 店舗の特商法の表記（/shops/[id]/legal） | 不要 | なし（shop_legal が承認済みの店だけ返す） | なし | 店が電話を出さないと選んだときは出さない |
| 店舗の管理（/shop・/shop/legal・/shop/sales・/shop/casts/[id]・その出品の新規と編集。使える店舗では /mypage・/mypage/items・/mypage/tweets・/mypage/sales も全キャストの分） | 要 | getCastProfile（shop_cast_profile）が自分の店のキャラでなければ 404。?cast= は getShopScope（lib/shop-scope.ts）が自分の店のキャスト（shop_casts_list）か確かめ、違えば「すべて」に倒す。売上は shop_sales（shop_ok の店だけ）。操作は server action の actingSeller と RLS の acting_ids。注文と振込申請は /orders・/payout を店でも使う（acting_ids・shop_request_payout） | shopApplyUser・shopCastUser・shopLegalUser・ほかは出品・投稿・振込申請の枠 | キャラの写真の置き場はキャラの id のフォルダ。代理配送の注文のお届け先は店にも見せない |
| 管理のキャラ（/admin/characters・/admin/characters/[id]・その出品の新規と編集） | 要（管理者・二段階認証） | requireAdminPage と getOperatedCharacter（operated_character_profile）。印の無い人は 404。読み書きは管理者の権限（RLS の acting_ids・関数の acts_for）で、service_role は一覧の数と作成だけ | ADMIN_RULES.op・ほかは出品・投稿・メッセージの枠 | 注文・会話は /orders/[id]・/messages/[id] を使う（二段階認証の前は 404） |
| 管理の店舗（/admin/shops・/admin/shops/[id]） | 要（管理者・二段階認証） | requireAdminPage・actionAdminStrict・DB の assert_admin | ADMIN_RULES.op | ログインのメールの変更は店のアカウントだけ（管理者のアカウントは断る） |
| ログイン・登録・再設定（/auth・/auth/reset・/auth/update-password・/auth/callback・/auth/start・/auth/suspended） | 不要 | なし | loginEmail・loginIp・signupIp・resetEmail・resetIp | 戻り先は safeNext で自サイトの中だけ。/auth/start（代理登録の人に送るリンク）は開いただけではトークンを使わず、ボタン（GET のフォーム）で /auth/callback へ送る。noindex・no-referrer |
| 利用者の画面（/mypage・/timeline・/messages・/cart・/checkout・/orders/[id]・/notifications・/reactions・/kyc・/listings/new・/listings/[id]/edit） | 要 | requireViewer（停止・退会は /auth/suspended へ） | 操作ごと（下） | 他人の注文などは RLS で 0 件 → 404 |
| server action（出品・カート・購入・発送・受取・レビュー・つぶやき・コメント・いいね・フォロー・ブロック・通報・チャット・本人確認・振込申請・プロフィール・退会・画像の上げ） | 要 | actionViewer＋役割・本人確認（assertKyc）。DB の関数でも同じ確認 | listingUser・checkoutUser・messageUser・postUser・commentUser・reactUser・reportUser・kycUser・payoutUser・uploadUser・videoUser | 入力は zod で形を確かめる。formData をそのまま DB に書かない（O4） |
| 管理画面（/admin 以下）と管理の server action | 要（運営者は MFA） | requireAdmin／actionAdmin → service_role で管理の関数（中で assert_admin） | なし（運営者だけ） | 管理画面があること自体を見せない（404） |
| webhook（/api/webhooks/stripe・/api/webhooks/paypay・/api/webhooks/kyc） | 不要 | 署名の照合（鍵が未設定なら 503 で拒否） | なし | 同じ通知の二度受けは payment_events の一意で止める。金額も照合する |
| cron（/api/cron/expire-orders・/api/cron/auto-complete・/api/cron/retry-refunds・/api/cron/cleanup） | 不要 | CRON_SECRET の照合（未設定・16文字未満なら 503・違えば 401） | なし | 最後まで走った時刻を cron_runs に残す |
| /api/cron/health | 不要（外形監視が見る） | なし | なし | 遅れている cron の名前だけを返す（時刻・件数は返さない）。遅れがあれば 503 |
| Realtime（チャット・お知らせ） | 要 | RLS がそのまま効く（会話の当事者・本人だけに届く） | なし | 書き込みは server action だけ。購読は読むだけ |

ログインの仕組み（Supabase Auth／自前／なし）と、新規登録を開けるか: Supabase Auth（メールとパスワード）。登録はサーバーの action から行い、回数の上限をかける。運営者が設定で登録を閉じられ、閉じている間は DB の登録の処理（handle_new_user）でも止める。Google・X のログインは、Supabase 側で有効にして環境変数 NEXT_PUBLIC_OAUTH_PROVIDERS に書いたときだけボタンを出す。登録の時に出品者か購入者かを選ぶ（出品者は年齢・職業も入れる。出品の公開には本人確認が要る）。外部アカウントのログインで初めて来た人は購入者で始まり、出品者へは役割の変更の申請（request_role_change）から。 仮（社長・公開前に Google・X を使うか決める）。

セッションの期限と、停止・退会のあとに止まる仕組み（28 §L）: Supabase Auth の既定（アクセス用1時間・更新用は使い切り）。「ログインしたままにする」を外すと、クッキーをブラウザを閉じるまでにする。停止・退会は profiles.status で、ページ・action・DB の関数（is_end_user）の全部が毎回見るので、次の操作から止まる。退会は Auth の利用者も消す。

パスワードの変更（28 §L・ASVS V6）: 今のパスワードを知らない人（ログインしたままの端末を借りた人）に変えさせないため、変更は再設定のメールのリンクを通った時だけ。/auth/callback が再設定のリンクの時だけ、人の id と期限（15分）を HMAC-SHA256 で署名した札を httpOnly の cookie（pt_pw_reset・path /auth）に置き、updatePassword と画面がそれを確かめる（lib/recovery-grant.ts）。札は一度きり（変えたら消す）。変えたあとは、ほかの端末のログインを切る。設定の画面からの変更（changePassword）は、今のパスワードを確かめてから変える。

代理登録（本人に頼まれて、運営が代わりにアカウントを作る。2026-10-26 に追加）: 運営のアカウントや架空の人（サクラ）は作らない。
- 作り方はふつうの登録と同じ（auth.users・profiles。サイトの見た目でも区別しない）。作った直後に admin_proxy_register で台帳に載せる。作って10分を超えた人・一度でもログインした人・運営者・自分自身・本人確認が済んだ人は載せられない（ふつうに登録した人を後から「代理」にしない）。登録の受付を止めている間は代理でも作れない。
- 本人確認の書類と審査は省く（2026-11-07 に社長が決めた。運営が本人に会って頼まれた人なので）。admin_proxy_register が台帳に載せるのと同時に kyc_status を approved にし、省いたことを audit_logs に kyc.proxy_skip で残す。年齢は本人の申告（出品者は年齢18〜99と「18歳以上と申告した」の印。どちらも無いと登録できない）で受ける。それより前に代理登録した人のうち、利用中で未提出の人は 0013 で確認済みにした（記録の actor は null・detail に backfill）。審査中・却下・停止中の人は変えていない。
- パスワードは運営が決めない。管理画面で再設定のリンク（generateLink の recovery）を作り、運営が LINE などで本人だけに送る。リンクの値は記録に残さない（記録は回数だけ）。作り直すと前のリンクは使えない。本人がパスワードを決めると proxy_mark_handed_over で「渡した」の印が付き、そのあとは運営からリンクを作れない（渡したアカウントに運営が入り直せる道を残さない）。リンクは LINE などのプレビューが先に開いても使われないよう、/auth/start を挟む。
- 本人確認の代理提出（admin_proxy_submit_kyc）は 0013 で消した。前に代理で出した申請の kyc_applications.submitted_by と記録の kyc.proxy_submit は残す（本人の画面には出さない。列の権限を渡さない）。その申請を出した運営が審査を開くと「別の運営に審査してもらう」の注意を出す。
- 台帳の表には service_role でも直接書けない（書くのは上の関数だけ。関数は service_role だけが呼べ、中で assert_admin）。登録・本人確認を省いたこと・リンクの作成・引き渡しは、すべて audit_logs に残る。
- 確かめ方: supabase/tests/06_proxy.sql（関数の許可・拒否・記録・本人確認を省くこと）と tests/e2e/43_admin_proxy.spec.ts（画面の流れ・プレビューで使われないこと・引き渡し後にリンクを作れないこと）。

メッセージの守り（2026-11-03 に追加）: 運営が自由に会話を読める作りにしない。
- 初めて送る前に、「通報された物と自動で保留になった物は運営が確かめる。必要なときは理由を記録して会話を確かめる」への同意をチェックボックスでもらう（message_consents の版2。0023）。版2の同意が無ければ send_message が止める。版1だけの人も、同意し直すまで送れない。取り消すと、また同意するまで送れない。
- 同意は、画面が見せた文の版で残す（agree_message_terms(p_version)。今の画面は2）。引数なし（0023 の前の画面）は版1として残し、1・2 以外は bad_request。版は下げず、版が上がったときだけ同意の時刻を今にする。
- 禁止ワードが入っていたら送らせない（行を作らない・相手に届かない）。比べ方は部分一致で、NFKC・小文字・空白なしにそろえて strpos で探す（外の値を正規表現に入れない。O2）。当たった語は送った人の画面にだけ出す。
- 通報・保留の物から会話を開けるのは、通報されたか、保留・非表示になったメッセージからだけ（admin_view_thread。それ以外は 42501。理由を残して開く道は、下の「運営が会話を確かめる」）。返すのはそのメッセージの前30件・後10件で、開いたことを audit_logs（thread.viewed）に残す。
- 確かめ方: supabase/tests/08_message_safety.sql（同意・禁止ワード・会話を開ける条件・記録）。

運営が会話を確かめる（2026-11-27 に追加。改修リスト 行8）: 常に見られる作りにしない。見ようと思ったときに、理由を残して開く。
- 入口は管理画面の利用者の詳細の「利用者同士の会話」だけ。一覧（admin_list_user_threads）は相手・どちら側か・最後の時刻・開けるかだけを返し、中身は返さない（記録もしない）。
- 中身を見るには、会話ごとに理由（200字まで。改行・タブは空白にし、ほかの制御文字は断る）を書いて開く（admin_open_thread。記録は thread.opened）。両方が版2に同意していない会話は開けない（consent_missing）。
- 開くと、その管理者だけに30分の券（thread_view_grants）ができる。券の表は service_role からも直接読み書きできない（関数だけ）。券のあいだに見るたびに thread.read を記録する（admin_view_any_thread）。券が無ければ view_grant_required。
- 見せるのは、送った人が版2に同意した時刻より後のメッセージだけ（新しい200件まで。system のお知らせは出さない）。
- 一覧の「開く」のリンクは先読みしない（先読みで画面が作られると、見ていないのに thread.read が残るため）。
- 画像の期限つき URL は、券の残りの秒より長くしない（lib/view-window.ts。残りが無ければ画像を出さない。券が切れたあとに画像だけ見られる、を作らない）。
- 確かめ方: supabase/tests/17_admin_thread_view.sql（許可・拒否・券の期限・同意の前後・記録）と tests/e2e/45_admin_threads.spec.ts（画面の流れ）、tests/e2e/34_message_safety.spec.ts（版1の人の同意し直し）。

## 4. 秘密（鍵・パスワード。28 §C・§J）

| 秘密 | 置き場（.env.local・Vercel・GitHub secrets など） | 範囲 | 漏れたら何を差し替えるか |
|---|---|---|---|
| SUPABASE_SERVICE_ROLE_KEY | Vercel（本番と Preview は別の Supabase の値）・手元の .env.local | サーバーだけ（パスワードの再設定の札の署名にも、用途別の鍵を作ってから使う） | Supabase の JWT 秘密を作り直す（anon も替わる）。差し替えると、出ている再設定の札は使えなくなる（15分で切れる物なので害はない） |
| CRON_SECRET | Vercel | サーバーだけ | 新しい値にして出し直す |
| STRIPE_SECRET_KEY・STRIPE_WEBHOOK_SECRET | Vercel | サーバーだけ（制限つきキーにする） | Stripe の管理画面で鍵と webhook の署名秘密を回す |
| PAYPAY_API_KEY・PAYPAY_API_SECRET・PAYPAY_MERCHANT_ID | Vercel | サーバーだけ | PayPay の管理画面で鍵を作り直す |
| TRUSTDOCK_API_TOKEN・TRUSTDOCK_WEBHOOK_SECRET | Vercel | サーバーだけ | TRUSTDOCK に作り直しを頼む |
| RESEND_API_KEY | Vercel（送信だけ・pan-tia.com だけの権限）。Supabase の SMTP の合言葉は別の鍵 | サーバーだけ | Resend で鍵を消して作り直す（Vercel 用と SMTP 用を別々に回せる） |
| NEXT_PUBLIC_SUPABASE_ANON_KEY | Vercel（ブラウザに配る。秘密ではない） | 公開 | 守りの本体は RLS なので差し替え不要。JWT 秘密を回したときだけ替わる |

自前で暗号にする物（無ければ「なし」）。あるなら AES-256-GCM・タグ16バイト（28 §J1）: なし（口座番号は Supabase の保存時の暗号化と RLS に任せ、画面の一覧は下4桁。全桁を出す2か所は上の「機微」）。webhook の署名・パスワードの再設定の札は HMAC-SHA256 を timingSafeEqual で比べる。

## 5. ファイル・写真・音声（28 §A8・§A8-2・§O7）

| 種類 | 上げ方（サーバー経由／署名URLで直接） | 中身の先頭で種類を確かめるか | 大きさ・数の上限 | 位置情報（EXIF）・メタデータの除き方 | 置き場のパスの形と、その確認 |
|---|---|---|---|---|---|
| 出品の写真（listing-images・公開） | サーバー経由（server action）。ブラウザで長辺2048pxに縮めてから送る | sharp で開けた物だけ（開けなければ拒否） | 1枚 8MB・4000万画素まで。1出品5枚 | sharp で webp に作り直し、メタデータを付けない。長辺720px・画質35で、わざと粗くする（運営の依頼。2026-11-30 に1080px・55から強めた。lib/images.ts の IMAGE_SPEC） | `<出品者のid>/<uuid>.webp`。DB の paths_ok（check 制約）とアプリの両方で確かめる |
| アイコン・表紙（avatars・公開） | 同上 | 同上 | 各1枚 | sharp で webp に作り直し、メタデータを付けない（粗くはしない） | `<本人のid>/<uuid>.webp`（profiles の check 制約） |
| つぶやきの写真（post-images・公開） | 同上 | 同上 | 1投稿4枚 | 出品の写真と同じ（わざと少し粗くする） | `<投稿者のid>/<uuid>.webp` |
| つぶやきの動画（post-videos-incoming・非公開 → post-videos・公開） | 署名URLで直接（Vercel の関数は 4.5MB までなので）。サーバーが決めた1つのパスにだけ書ける署名つきの URL を、本人確認済みの出品者（管理画面はキャラだけ）に出す。上がった物はサーバーが読み直して、通ったら、確かめた中身そのものを公開の箱へ書く（incoming のパスを移さない。確かめの最中に上げ直されても、確かめていない中身は公開されない。lib/post-video-publish.ts） | する。MP4・MOV（ftyp）だけ（WebM は受けない。2026-12-22 の決め）。拡張子・置いたときの Content-Type と中身が合わなければ拒否 | 1本 50MB・60秒まで（アプリの lib/video-meta.ts と箱の file_size_limit・allowed_mime_types の両方。postcheck 46。スマホの標準の画質では 60秒より前に 50MB になるので、目安を案内と断るときの文に出す）。1投稿1本、写真とは一緒にしない。署名つきの URL は1時間20本（videoUser）、確かめ（50MB まで読み出す）も1時間20回（videoCheckUser）。公開の箱に置き終えたパスは、読み出す前に断る（同じ署名つきの URL で上げ直して、確かめを繰り返させない） | ブラウザで箱を書き直す（moov/udta の ©xyz・loci、moov/meta の com.apple.quicktime.location.ISO6709・機種・日時、uuid の XMP、映像と音以外のトラック（中身も 0 で埋める）を消し、faststart の stco・co64 を直す）。映像の中の絵にならない NAL（SEI・詰め物・決まっていない種類。機械が撮った場所を書くことがある）は、種類を「決まっていない」に替えて中身を 0 で埋め（長さは変えない）、hvcC の SEI の配列と、説明の作った道具の名前（compressorname）も消す。形式は H.264・HEVC と AAC だけ（ほかの形式のトラック、たとえば iPhone の空間オーディオ apac は外して中身も 0 で埋め、控えだった AAC を有効にする。外して映像か音が無くなる動画は断る）、編集リスト（elst）は頭の間・頭の空きだけの形を受ける（切り取りで隠した所が残る動画は「書き出し直して」で断る）。サーバーは、残す箱だけの形でないか、位置の目印・絵にならない NAL の中身が残っていれば消して断る。最初のコマの絵は写真と同じ道で webp に作り直す | `<投稿者のid>/<uuid>.mp4`（`.mov` も）。DB の posts_video_path_ok（check）と posts_video_guard（post-videos にある物だけ・新しく付ける動画・絵・写真は、置き場にあり、置いてから 20 時間以内で、消す予定の印が無い物だけ）。外した・消したつぶやきの物は post_media_retire で印を付けてから、使っていない物だけ消す。使われなくなった物は毎日の cleanup が post_media_orphans で消す（1日より古い物だけ）。やめた・外した動画、投稿欄が消えたとき（キャラの切り替え・画面を離れる）に投稿していない動画はその場で消す（discardVideo）。箱の数・チャンクの数（表の見出しで先に照らす）・NAL の数に上限（細工した動画で読むのが長く回らない） |
| チャットの写真（chat-images・非公開） | 同上。当事者かを確かめてから置く | 同上 | 1通4枚 | sharp で webp に作り直し、メタデータを付けない（粗くはしない） | `<会話のid>/<uuid>.webp`。見せるときは当事者だけに60分の期限つきURL |
| 本人確認の書類（kyc-documents・非公開） | 同上 | 同上 | 1回3枚 | 同上 | `<本人のid>/<uuid>.webp`。運営者だけに5分の期限つきURL。結果から7日で消す。運営が代理で出すときも同じ道（lib/kyc-submit.ts）で、置き場は本人のフォルダ |

写り込み・録り込み（顔・表札・車のナンバー・他人の声など）の扱いと、利用者への案内: 出品とつぶやきの画面に「顔・住所・他人が写らないように」と出す。通報の理由に「画像」を置き、運営者が非表示にできる。顔の自動ぼかし・画像の自動判定は付けない。 仮（社長・公開前に外部の画像判定を入れるか決める）。

## 6. 外へ送る物（AI・外部 API・メール。28 §I・§O6）

| 送り先 | 送る中身 | 個人情報を伏せるか | 費用の上限 |
|---|---|---|---|
| Stripe（カード・銀行振込） | 注文の金額・注文番号 | 品名は送らない（「パンティアのご注文」） | 決済の手数料だけ |
| PayPay | 注文の金額・注文番号 | 品名は送らない | 決済の手数料だけ |
| 銀行振込（運営の口座へ購入者が振り込む） | 外へは送らない（購入者が自分の銀行で、振込名義の記号と金額を入れる） | 名義は記号＋本人の名前だけ。品名は出さない | なし（振込の手数料は購入者） |
| TRUSTDOCK | 本人確認の依頼（書類は TRUSTDOCK の画面で本人が上げる） | 利用者の id だけ | 1件ごとの契約の料金。 仮（社長・契約のとき） |
| Resend | お知らせのメール（宛先・定型文）。同じ文面を運営の控えの宛先（環境変数 MAIL_BCC。空なら付けない。改修リスト 行16）へ BCC で送る。お問い合わせの受付と、Supabase Auth が送る登録の確認・再設定には付けない。Supabase Auth の SMTP として登録の確認・再設定のメールも。運営あての知らせ（年齢確認の申請が届いた、など）を運営のアドレス（site_settings.admin_mail_to）へ。同じ種類は1時間に1通まで（登録と申請を繰り返されても1種類1日24通まで。1日の上限を使い切らない） | 品名・住所は書かない。開封・クリックの追跡は OFF | 無料枠（1日の上限あり）。送れなければ控えだけ残し、理由（Resend 状態 種類）を残す |

AI を使うなら（使わないなら「なし」）:
- 呼び出しはゲートウェイ経由だけか（28 §B11）: なし（AI を使わない）
- AI の答えの見せ方（HTML として出さない・リンクや命令をそのまま実行しない）: なし（AI を使わない）
- 利用者の文・書類の中の「指示を書き換えようとする文」への備え（道具を持たせるなら、取り返しのつかない操作は人の確認。28 §I4・OWASP LLM Top 10）: なし（AI を使わない）

## 7. 消えても戻す・気づく（28 §D・§F）

| 守る物 | 夜間バックアップ（`C:\Users\OWNER\dev\ai-kakumei-backup\targets.json` など） | 載せる日 |
|---|---|---|
| DB | 客先の Supabase（swqrhatsooeqoqfzugaj）。客先の契約の PITR か、当社の夜間バックアップに載せるか。2026-10-18 の時点で、客先の契約は日次バックアップ0件・PITR なし（Management API で確認）。 仮（社長・公開前） | 本番の migration は 2026-10-18 に当てた（10本・事後確認 NG 0）。代理登録の 0010 は 2026-10-27 に当てた（事後確認 NG 0・Advisors の ERROR 0）。銀行振込・有料オプションの 0011 は 2026-11-01 に当てた（事後確認 NG 0・Advisors の ERROR 0・未検証の制約 0）。禁止ワード・メッセージの同意の 0012 は 2026-11-03 に当てた（事後確認 NG 0・Advisors の ERROR 0・未検証の制約 0）。アプリは 2026-10-19 に https://pantia-frontend-app.vercel.app へ出した。守り方が決まった日に載せる |
| ファイル（Storage・VPS のファイル）。無ければ「なし」 | 出品・アイコン・つぶやき・チャットの写真と、つぶやきの動画（本人確認の書類は7日で消すので載せない）。 仮（社長・公開前） | 本番の migration を当てた日 |

- 外形監視に載せる URL（`uptime_targets.json`）: https://pantia-frontend-app.vercel.app/auth（200）・https://pantia-frontend-app.vercel.app/api/cron/health（合言葉なしで 200）・Supabase の入口。 仮（社長・客先の監視に載せるか公開前に決める）
- cron があるなら、最後まで走った時刻の記録と `/api/cron/health`: あり。expire-orders・auto-complete・retry-refunds・cleanup（どれも1日1回。vercel.json）が cron_runs に残し、health が「最後に終わってから26時間を過ぎた物」を 503 で返す。期限切れの支払い待ちは、購入の手続きの中でもその場で取り消す（lib/order-sweep.ts）ので、1日1回でも売り場は詰まらない。2026-10-19 00:30 JST に retry-refunds が本番で初めて最後まで走り、cron_runs に成功が残った（サーバーの鍵と CRON_SECRET が正しい印）。health は4本が一度ずつ走るまで 503

## 8. ASVS 5.0 の章（28 §2-2）

触る章に「該当」、触らない章に「対象外（理由）」。該当の章は、28 の項目を通した印として項目の番号を書く。

| 章 | 該当／対象外 | 通した 28 の項目 |
|---|---|---|
| V1 符号化・無害化 | 該当（検索・チャット・つぶやき） | A12（escapeLike・safeSearch）・O1（シェルなし）・O2（外の値を正規表現にしない）・O3（React の自動エスケープ。dangerouslySetInnerHTML を使わない） |
| V2 検証・業務の流れ | 該当（購入・発送・受取・振込の順序。銀行振込は入金を運営が確かめるまで支払い待ちで、期限は3日。有料オプションの料金は DB の paid_options_ok と値段の計算が決め、画面の値は使わない。送料と代理配送料（前の匿名配送の料金）は発送の箱に1回で、create_checkout が箱の1件にだけ付ける（0030・0032・0035）。配送仕様書（2026-12-21）の料金は DB が決める: 選べる配送方法は ship_method_offered、箱の送料・運営の分・出品者の負担は ship_box_fee・ship_operator_fee・ship_seller_charge の1か所。画面に出した箱の送料（"ship_fee"）が DB の額と違えば pantia:ship_fee_changed で止め、画面の額は使わない。カートの行には、商品ページで見せた区分（cart_items.shown_proxy）を残し、出品者の負担と見せて入れた物が出品者の負担でなくなっていれば、カートで「代理配送にする／直接配送にする」を選び直すまで買えない（購入の手続きの action も、見せた区分と画面の区分を照らす。黙って直接配送にして購入者の住所を出品者に見せない）。画面に出した箱の区分（"proxy"。直接配送・購入者の負担・出品者の負担の代理配送）とお支払い合計（"shown_total"）も受け、DB が決め直した区分・合計と違えば pantia:ship_changed・pantia:total_changed で止める（出品者が「代理配送で送る」を替えたあとに、代理配送が外れて購入者の住所が出品者に見える・箱が分かれて画面より高い額で決済される、を止める）。出品者が「代理配送で送る」を選んだ商品（listings.anonymous_only）の代理配送の費用は入金額から引き（orders.seller_charge）、入金額が 0 を下回る値段は出品の保存（listings_proxy_price）と create_checkout（pantia:proxy_net）で止める。入金額の式は表の check（orders_seller_net_ok）でも守り、出品者の負担は出品者の負担の代理配送の注文だけ（orders_seller_charge_check。負担の印が null の直接配送も断る）。入金額が 0 円の注文（負担を移した残り）は、取引の完了とテスト取引の戻しで台帳に 0 円の行を入れずに進める（finish_order・admin_revert_test_order）。取り消し・遅れた入金の返金で箱の料金（送料・運営の分・代理配送料・出品者の負担）を同じ箱の取引中の注文へ移すのは box_fee_target・box_fee_give の1か所（画面から呼べない。移すたびに監査ログ。購入全体の sum(total) は変わらない。出品者の負担は、入金額の大きい取引中の注文から順に入金額が 0 を下回らない所まで分けて移し、残りは同じ箱の完了した注文へ入金額の大きい順に移し（その注文の入金額を減らす。1件で引くのは入金額と台帳のその注文の合計の小さい方まで）、その注文の行として台帳に差し引きの行を足して次の振込から引き（月の集計・テスト取引の戻しが台帳と合う）、それでも残る分だけ運営がかぶる。監査ログに clawed・waived を残す。完了した注文の行を押さえてから振込の鍵をかける（テスト取引の戻しと同じ順で、互いに待たない）。出品者の取り消しは、確認で見せた額（移す額・引く額・運営の負担・返金と、送料の移す先・負担を受ける注文・売上から引く完了した注文の注文ごとの額）を seller_cancel_order_shown に、運営の取り消しは admin_cancel_order_shown（service_role だけ）に渡し、DB は実際に動いた額と照らして1つでも違えば pantia:cancel_changed で止めて今の額を返す（別のタブで同じ箱の注文を取り消したあとの古い確認のまま、見せていない額を売上から引かない。合計が同じまま移す先が変わっても止める。管理の画面は同じ箱の注文を読めなければ取り消しのボタンを出さない。0035 の 14）。画面の入口 seller_cancel_order_shown は見せた額を必ず求め（null は bad_request）、中身の seller_cancel_order_run は画面から呼べない。照らさない前の呼び方 seller_cancel_order(uuid, text) は前のアプリのために残し、新しいアプリを出したあとに post-deploy の 20 で画面の利用者から閉じる（postcheck 43 が、20 を当てたあとに開いていれば NG）。2つの取り消しは、取り消す注文を押さえる前に同じ箱の注文を押さえ（箱ごとに一列。負担を分けた2件を同時に取り消しても互いに待たない）、遅れた入金の mark_group_paid と、移す先が無いときに完了した注文を押さえる box_fee_give も同じく押さえる。押さえる順は、箱を押さえるほかの関数（0030 の prepare_shipment・ship_shipment、0036 の到着・再発送）と同じ created_at・order_no（id の順だと、発送と取り消しが逆の順に待って片方が落ちた。6回目の再点検 P2）。「代理配送で送る」の出品は、出品のあとに率か代理配送料が替わって入金額が 0 円を下回ると、見積もり（listing_quote の proxy_ok）が false を返し、商品ページ・カートは買えないと出し、購入の確定（create_checkout）はその商品（同じ箱でも、箱の料金を付ける物ではなく出品者の負担の商品）の名前を detail に入れて pantia:proxy_net で止める（出品者の編集の画面は知らせるだけで保存は止めない）。買えるかは、出品の trigger・見積もり・購入の確定・編集の画面・カートのどれも商品の値段だけで見る（有料のオプションを足しても救わない。7回目の再点検 P2）。運営の設定（代理配送料）を読めないときは、画面に前の既定の額を出さず、「代理配送で送る」の出品の保存（値段か印を替えたとき・公開の状態にするとき）を止める（画面と action は同じ部品 proxySaveError）。取り消しで購入者へ出す通知とチャットは、移したあとの返金の額と移った料金を書く（refund_notice の1か所・画面から呼べない。0033）） | A7（手数料などの設定は service_role だけ）・B7・O4（zod）・O5（状態の移り方は DB の関数だけ） |
| V3 ブラウザ側（CSP・CSRF・CORS・クッキー） | 該当 | B9（CSP は report-only で出し、2026-10-19 に本番のログイン前の14画面と E2E 249 件で違反0件を確かめて強制にした。`CSP_ENFORCE=1`）・N1（route の POST は Origin を確かめる）・N2・N3・L4 |
| V4 API・WebSocket | 該当（Realtime） | M1（Realtime は RLS が効いたまま）・M2 |
| V5 ファイル | 該当（写真・本人確認の書類） | A8・A8-2（paths_ok）・O7（sharp で作り直し） |
| V6 認証 | 該当 | B6・B7（回数の上限）・H6（運営者は MFA） |
| V7 セッション | 該当 | B10・L1（停止・退会で次の操作から止まる）・L2・L3・L4 |
| V8 認可（他の会社・他の人のデータに届かない） | 該当 | A1・A2・A3・B1・B2（service_role は確認のあとだけ） |
| V11 暗号 | 該当（webhook の署名） | J1（自前の暗号はしない）・J3（timingSafeEqual） |
| V12 通信 | 該当 | B9（HSTS）・R1 |
| V13 設定・秘密 | 該当 | C1〜C6・R2・R3 |
| V14 データ保護 | 該当（本人確認の書類・住所・口座） | P1〜P4・A8-3（本人確認の書類は非公開の箱と期限つきURL） |
| V15 依存・供給網 | 該当 | C7・K1〜K7（security-gate.mjs と依存の例外）・H2・H3 |
| V16 記録・エラー | 該当 | F（cron_runs と health）・Q1（audit_logs）・Q2（画面に中身を出さない）・Q3 |

## 9. 例外（型どおりにしない所）

理由と期限（最長3か月）と、決めた人: 依存の例外は無い（security-exceptions.json は空。前の1件 braces は、注意報が 2026-10-23 に取り下げられたので 2026-10-26 に消した）。リポは客先（pantiadev-ai）の物なので、組織 Andsllc2016 の門・ブランチ保護は客先の設定に任せる（28 §0 の段2の例外）。 仮（社長・公開前に客先と取り決め）。

動画で、直さずに受け入れた事（決めた人: 開発。2026-12-22、PR #47 の点検・Opus の5回目）:
- 編集リスト（elst）は、始まりと終わりに 0.5 秒ずつの余裕を受けるので、その分だけ、再生されない所が動画に残りうる。損をするのは上げた本人だけで、量も小さい。ふつうの録画（AAC の頭の間・B フレームの遅れ）を断らないために、この値のままにする。
- 運営が非表示にしたつぶやきの動画は、公開の箱の URL のまま残る（写真と同じ今の作り）。URL は推し量れない `<id>/<uuid>.<ext>` で、つぶやきを消すと置き場からも消える。
- HEVC は変換しないので、HEVC を再生できない環境（Linux の Firefox など）では再生できない（iPhone の既定は HEVC）。

DB の関数の例外: `post_video_stored(text)` と `post_media_fresh(text, text)`（0038）は、画面の利用者（authenticated）にも呼べるようにしている（anon には出さない）。つぶやきの trigger `posts_video_guard` は、`is_end_user()` を使うので security definer にできず、呼び手の権限で動く。本人がつぶやくときにこの関数を呼べないと、動画つきのつぶやきを保存できないため。返すのは「post-videos にそのパスの物があるか」「置き場にその物があり、20 時間より古くなく、消す予定の印が無いか」の true / false だけで（post_media_fresh は、消す側と順番を決めるため、そのパスの鍵を取引の終わりまで取る。画面の呼び出しは1回ごとの取引なので、すぐに外れる）、パスは推し量れない `<id>/<uuid>.<ext>`、置き場は公開の箱なので、呼べても新しく分かることは無い。期限 2027-03-22（trigger を作り直して、この関数を service_role だけにできるかを見直す）。決めた人: 開発（2026-12-22、点検の指摘で記録）。

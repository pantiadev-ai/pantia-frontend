/* server action の結果の形。画面（クライアント）からも読むので、ここには何も import しない */
export type ActionResult<T = undefined> = { ok: true; data?: T; message?: string } | { ok: false; error: string };

/** 確認の窓の中身が古かったときの結果（管理の取り消しで動く額が変わった。5回目の再点検 P1）。
    ActionButton は窓の文（body）と送る物（sub）をこれに替えて、もう一度押してもらう */
export type RetryResult = { ok: false; error: string; retry: { sub: string; body: string } };

/* 出品者ごとの販売手数料の率（lib/fee-rate.ts）。DB の public.seller_fee_rate（0034）と同じ決まりか */
import { test } from "node:test";
import assert from "node:assert/strict";
import { feePercent, feePercentLabel, feeRateFor } from "../../lib/fee-rate.ts";

const settings = { feeRate: 0.15, shopFeeRate: 0.1 };

test("店舗の印がある出品者は店舗の率（先方の仕様書 02: 10%）", () => {
  assert.equal(feeRateFor(true, settings), 0.1);
});

test("個人の出品者は全体の率（先方の仕様書 03: 15%）", () => {
  assert.equal(feeRateFor(false, settings), 0.15);
});

test("印を読めなかった（null・undefined）ときは全体の率（DB の seller_fee_rate も知らない id は全体の率）", () => {
  assert.equal(feeRateFor(null, settings), 0.15);
  assert.equal(feeRateFor(undefined, settings), 0.15);
});

test("率は運営の設定に従う（固定の 10%・15% ではない）", () => {
  const changed = { feeRate: 0.12, shopFeeRate: 0.08 };
  assert.equal(feeRateFor(true, changed), 0.08);
  assert.equal(feeRateFor(false, changed), 0.12);
});

test("率を % の数（小数第1位まで）にする。0.1 + 0.2 のような小数の誤差を出さない", () => {
  assert.equal(feePercent(0.1), 10);
  assert.equal(feePercent(0.15), 15);
  assert.equal(feePercent(0.125), 12.5);
  assert.equal(feePercent(0.1 + 0.2), 30);
  assert.equal(feePercent(0), 0);
});

test("画面に出す形は「10%」", () => {
  assert.equal(feePercentLabel(0.1), "10%");
  assert.equal(feePercentLabel(0.15), "15%");
  assert.equal(feePercentLabel(0.125), "12.5%");
});

test("4,000円の商品なら、店舗は手数料 400円・個人は 600円（仕様書の例。式は lib/price-estimate と同じ率の掛け算）", () => {
  assert.equal(Math.round((4000 * Math.round(feeRateFor(true, settings) * 1000)) / 1000), 400);
  assert.equal(Math.round((4000 * Math.round(feeRateFor(false, settings) * 1000)) / 1000), 600);
});

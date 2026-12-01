import { localIsoDate, parseFixed, roundDivideHalfUp } from "./calc.js?v=10.5";

export const CALCULATOR_VAT_RATES = Object.freeze([0, 5, 7, 10, 22]);
export const CALCULATOR_CURRENCIES = Object.freeze(["RUB", "USD", "EUR", "CNY"]);

const PERCENT_SCALE = 10000;
const RATE_SCALE = 10000;
const MAX_RATE_LOOKBACK_DAYS = 14;
const CURRENT_RATES_URL = "https://www.cbr-xml-daily.ru/daily_json.js";

function safeMinor(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : 0;
}

function safeBasisPoints(value, fallback = 0) {
  const number = Number(value);
  return Number.isInteger(number) ? number : fallback;
}

export function grossToNetMinor(grossMinor, vatBasisPoints) {
  return roundDivideHalfUp(
    BigInt(safeMinor(grossMinor)) * BigInt(PERCENT_SCALE),
    PERCENT_SCALE + safeBasisPoints(vatBasisPoints),
  );
}

export function netToGrossMinor(netMinor, vatBasisPoints) {
  return roundDivideHalfUp(
    BigInt(safeMinor(netMinor)) * BigInt(PERCENT_SCALE + safeBasisPoints(vatBasisPoints)),
    PERCENT_SCALE,
  );
}

function discountedMinor(amountMinor, discountBasisPoints) {
  const discount = Math.min(PERCENT_SCALE, Math.max(0, safeBasisPoints(discountBasisPoints)));
  return roundDivideHalfUp(BigInt(safeMinor(amountMinor)) * BigInt(PERCENT_SCALE - discount), PERCENT_SCALE);
}

function marginBasisPoints(revenueNetMinor, costNetMinor) {
  const revenue = safeMinor(revenueNetMinor);
  if (!revenue) return null;
  return roundDivideHalfUp(BigInt(revenue - safeMinor(costNetMinor)) * BigInt(PERCENT_SCALE), revenue);
}

export function bonusRateBasisPoints(revenueNetMinor, costNetMinor) {
  const revenue = safeMinor(revenueNetMinor);
  const profit = revenue - safeMinor(costNetMinor);
  if (!revenue) return 0;
  if (BigInt(profit) * 10000n >= BigInt(revenue) * 4000n) return 150;
  if (BigInt(profit) * 10000n >= BigInt(revenue) * 2600n) return 100;
  if (BigInt(profit) * 10000n >= BigInt(revenue) * 1600n) return 50;
  return 30;
}

function bonusMinor(revenueNetMinor, rateBasisPoints) {
  return roundDivideHalfUp(BigInt(safeMinor(revenueNetMinor)) * BigInt(rateBasisPoints), PERCENT_SCALE);
}

function convertToRubWithFourDecimalRate(amountMinor, exchangeRateTenThousandths) {
  const amount = Number(amountMinor);
  const safeAmount = Number.isSafeInteger(amount) ? amount : 0;
  return roundDivideHalfUp(
    BigInt(safeAmount) * BigInt(Math.max(0, safeBasisPoints(exchangeRateTenThousandths))),
    RATE_SCALE,
  );
}

export function calculateDeal(input = {}) {
  const baseGrossMinor = safeMinor(input.baseGrossMinor);
  const costGrossMinor = safeMinor(input.costGrossMinor);
  const deliveryGrossMinor = safeMinor(input.deliveryGrossMinor);
  const installationGrossMinor = safeMinor(input.installationGrossMinor);
  const foreignTradeBasisPoints = Math.max(0, safeBasisPoints(input.foreignTradeBasisPoints));
  const salesVatBasisPoints = safeBasisPoints(input.salesVatBasisPoints, 2200);
  const costVatBasisPoints = safeBasisPoints(input.costVatBasisPoints, 2200);
  const discountBasisPoints = Math.min(PERCENT_SCALE, Math.max(0, safeBasisPoints(input.discountBasisPoints)));
  const minMarginBasisPoints = Math.min(9999, Math.max(0, safeBasisPoints(input.minMarginBasisPoints, 3000)));
  const legacyRate = input.exchangeRateHundredths === undefined ? 0 : Number(input.exchangeRateHundredths) * 100;
  const exchangeRateTenThousandths = input.currency === "RUB"
    ? RATE_SCALE
    : Math.max(0, safeBasisPoints(input.exchangeRateTenThousandths, safeBasisPoints(legacyRate)));

  const baseNetMinor = grossToNetMinor(baseGrossMinor, salesVatBasisPoints);
  const equipmentNetMinor = grossToNetMinor(costGrossMinor, costVatBasisPoints);
  const deliveryNetMinor = grossToNetMinor(deliveryGrossMinor, costVatBasisPoints);
  const installationNetMinor = grossToNetMinor(installationGrossMinor, costVatBasisPoints);
  const foreignTradeCostMinor = roundDivideHalfUp(BigInt(equipmentNetMinor) * BigInt(foreignTradeBasisPoints), PERCENT_SCALE);
  const costNetMinor = equipmentNetMinor + deliveryNetMinor + installationNetMinor + foreignTradeCostMinor;
  const discountedGrossMinor = discountedMinor(baseGrossMinor, discountBasisPoints);
  const discountedNetMinor = grossToNetMinor(discountedGrossMinor, salesVatBasisPoints);
  const profitBeforeMinor = baseNetMinor - costNetMinor;
  const profitAfterMinor = discountedNetMinor - costNetMinor;
  const marginBeforeBasisPoints = marginBasisPoints(baseNetMinor, costNetMinor);
  const marginAfterBasisPoints = marginBasisPoints(discountedNetMinor, costNetMinor);
  const bonusRateBeforeBasisPoints = bonusRateBasisPoints(baseNetMinor, costNetMinor);
  const bonusRateAfterBasisPoints = bonusRateBasisPoints(discountedNetMinor, costNetMinor);
  const bonusBeforeMinor = bonusMinor(baseNetMinor, bonusRateBeforeBasisPoints);
  const bonusAfterMinor = bonusMinor(discountedNetMinor, bonusRateAfterBasisPoints);
  const lostProfitMinor = Math.max(0, profitBeforeMinor - profitAfterMinor);
  const lostBonusMinor = discountBasisPoints > 0 ? Math.max(0, bonusBeforeMinor - bonusAfterMinor) : 0;
  const minimumNetMinor = roundDivideHalfUp(BigInt(costNetMinor) * 10000n, PERCENT_SCALE - minMarginBasisPoints);
  const minimumGrossMinor = netToGrossMinor(minimumNetMinor, salesVatBasisPoints);
  const maximumDiscountMinor = Math.max(0, baseGrossMinor - minimumGrossMinor);
  const maximumDiscountBasisPoints = baseGrossMinor
    ? roundDivideHalfUp(BigInt(maximumDiscountMinor) * BigInt(PERCENT_SCALE), baseGrossMinor)
    : 0;

  return {
    currency: CALCULATOR_CURRENCIES.includes(input.currency) ? input.currency : "RUB",
    baseGrossMinor,
    baseNetMinor,
    costGrossMinor,
    equipmentNetMinor,
    deliveryGrossMinor,
    deliveryNetMinor,
    installationGrossMinor,
    installationNetMinor,
    foreignTradeBasisPoints,
    foreignTradeCostMinor,
    costNetMinor,
    discountBasisPoints,
    discountedGrossMinor,
    discountedNetMinor,
    profitBeforeMinor,
    profitAfterMinor,
    marginBeforeBasisPoints,
    marginAfterBasisPoints,
    minMarginBasisPoints,
    minimumNetMinor,
    minimumGrossMinor,
    maximumDiscountMinor,
    maximumDiscountBasisPoints,
    priceMeetsMinimum: discountedGrossMinor >= minimumGrossMinor,
    bonusRateBeforeBasisPoints,
    bonusRateAfterBasisPoints,
    bonusBeforeMinor,
    bonusAfterMinor,
    lostProfitMinor,
    lostBonusMinor,
    exchangeRateTenThousandths,
    baseNetRubMinor: convertToRubWithFourDecimalRate(baseNetMinor, exchangeRateTenThousandths),
    discountedNetRubMinor: convertToRubWithFourDecimalRate(discountedNetMinor, exchangeRateTenThousandths),
    profitBeforeRubMinor: convertToRubWithFourDecimalRate(profitBeforeMinor, exchangeRateTenThousandths),
    profitAfterRubMinor: convertToRubWithFourDecimalRate(profitAfterMinor, exchangeRateTenThousandths),
    lostProfitRubMinor: convertToRubWithFourDecimalRate(lostProfitMinor, exchangeRateTenThousandths),
    discountedGrossRubMinor: convertToRubWithFourDecimalRate(discountedGrossMinor, exchangeRateTenThousandths),
    bonusBeforeRubMinor: convertToRubWithFourDecimalRate(bonusBeforeMinor, exchangeRateTenThousandths),
    bonusAfterRubMinor: convertToRubWithFourDecimalRate(bonusAfterMinor, exchangeRateTenThousandths),
    lostBonusRubMinor: convertToRubWithFourDecimalRate(lostBonusMinor, exchangeRateTenThousandths),
  };
}

export function formatAmountInput(value) {
  const cleaned = String(value ?? "").replace(/\s|\u00a0/g, "").replace(".", ",").replace(/[^\d,]/g, "");
  if (!cleaned) return "";
  const [wholeRaw = "", ...fractions] = cleaned.split(",");
  const whole = wholeRaw.replace(/^0+(?=\d)/, "") || "0";
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return fractions.length ? `${grouped},${fractions.join("").slice(0, 2)}` : grouped;
}

export function parseAmountInput(value) {
  return parseFixed(value);
}

function historicalRatesUrl(date) {
  const [year, month, day] = date.split("-");
  return `https://www.cbr-xml-daily.ru/archive/${year}/${month}/${day}/daily_json.js`;
}

function shiftIsoDate(date, days) {
  const [year, month, day] = String(date).split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day));
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return false;
  try {
    return shiftIsoDate(value, 0) === value;
  } catch {
    return false;
  }
}

function ratePayloadDate(payload, fallback) {
  const matched = String(payload?.Date ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return matched ? `${matched[1]}-${matched[2]}-${matched[3]}` : fallback;
}

function sourceUrls(originUrl) {
  return [
    originUrl,
    `https://api.allorigins.win/raw?url=${encodeURIComponent(originUrl)}`,
    `https://corsproxy.io/?url=${encodeURIComponent(originUrl)}`,
  ];
}

function extractRate(payload, currency) {
  const record = payload?.Valute?.[currency];
  const value = Number(record?.Value);
  const nominal = Number(record?.Nominal);
  if (!Number.isFinite(value) || !Number.isFinite(nominal) || nominal <= 0) throw new Error("Курс валюты отсутствует в ответе ЦБ");
  return value / nominal;
}

async function fetchRatePayload(url, fetchImpl) {
  const response = await fetchImpl(url, { cache: "no-store" });
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

export async function fetchCbrRate(currency, date = localIsoDate(), fetchImpl = fetch) {
  if (!isIsoDate(date)) throw new Error("Укажите корректную дату курса");
  const current = localIsoDate();
  if (date > current) throw new Error("Официальный курс на будущую дату ещё не установлен");
  if (currency === "RUB") return { rate: 1, rateTenThousandths: RATE_SCALE, date, requestedDate: date, effectiveDate: date, isFallback: false, source: "RUB" };
  if (!CALCULATOR_CURRENCIES.includes(currency)) throw new Error("Поддерживаются RUB, USD, EUR и CNY");
  let lastError;

  const attempts = date === current ? [CURRENT_RATES_URL] : [];
  for (let offset = 0; offset <= MAX_RATE_LOOKBACK_DAYS; offset += 1) attempts.push(historicalRatesUrl(shiftIsoDate(date, -offset)));

  const originAttempts = [...new Set(attempts)];
  for (const useProxy of [false, true]) {
    for (const originUrl of originAttempts) {
      const candidateDate = originUrl === CURRENT_RATES_URL ? date : originUrl.match(/archive\/(\d{4})\/(\d{2})\/(\d{2})/)?.slice(1).join("-") ?? date;
      const urls = useProxy ? sourceUrls(originUrl).slice(1) : [originUrl];
      for (const url of urls) {
        try {
          const payload = await fetchRatePayload(url, fetchImpl);
          const rate = extractRate(payload, currency);
          const effectiveDate = ratePayloadDate(payload, candidateDate);
          return { rate, rateTenThousandths: Math.round(rate * RATE_SCALE), date, requestedDate: date, effectiveDate, isFallback: effectiveDate !== date, source: url };
        } catch (error) {
          lastError = error;
          if (error?.status === 404) break;
        }
      }
    }
  }
  throw new Error(`Не удалось получить действующий курс ЦБ на выбранную дату${lastError?.message ? `: ${lastError.message}` : ""}`);
}

export function runCalculatorDiagnostics() {
  const originalControl = calculateDeal({
    currency: "RUB",
    exchangeRateTenThousandths: 10000,
    baseGrossMinor: 120000000,
    costGrossMinor: 80000000,
    salesVatBasisPoints: 2200,
    costVatBasisPoints: 2200,
    minMarginBasisPoints: 3000,
    discountBasisPoints: 0,
  });
  const reference = calculateDeal({
    currency: "RUB",
    exchangeRateTenThousandths: 10000,
    baseGrossMinor: 122000000,
    costGrossMinor: 48800000,
    deliveryGrossMinor: 1220000,
    installationGrossMinor: 1220000,
    foreignTradeBasisPoints: 3200,
    salesVatBasisPoints: 2200,
    costVatBasisPoints: 2200,
    minMarginBasisPoints: 2600,
    discountBasisPoints: 1000,
  });
  const foreignReference = calculateDeal({
    currency: "USD",
    exchangeRateTenThousandths: 901234,
    baseGrossMinor: 122000000,
    costGrossMinor: 48800000,
    deliveryGrossMinor: 1220000,
    installationGrossMinor: 1220000,
    foreignTradeBasisPoints: 3200,
    salesVatBasisPoints: 2200,
    costVatBasisPoints: 2200,
    minMarginBasisPoints: 2600,
    discountBasisPoints: 1000,
  });
  const checks = {
    originalControl: originalControl.baseNetMinor === 98360656 && originalControl.costNetMinor === 65573770 && originalControl.marginBeforeBasisPoints === 3333,
    referenceCost: reference.costNetMinor === 54800000,
    referenceMargin: reference.marginBeforeBasisPoints === 4520 && reference.marginAfterBasisPoints === 3911,
    referenceMinimum: reference.minimumGrossMinor === 90345946 && reference.maximumDiscountBasisPoints === 2595,
    referenceBonus: reference.bonusBeforeMinor === 1500000 && reference.bonusAfterMinor === 900000 && reference.lostBonusMinor === 600000,
    fourDecimalRate: foreignReference.bonusBeforeRubMinor === 135185100
      && foreignReference.bonusAfterRubMinor === 81111060
      && foreignReference.lostBonusRubMinor === 54074040
      && foreignReference.baseNetRubMinor === 9012340000
      && foreignReference.discountedNetRubMinor === 8111106000
      && foreignReference.profitBeforeRubMinor === 4073577680
      && foreignReference.profitAfterRubMinor === 3172343680
      && foreignReference.lostProfitMinor === 10000000
      && foreignReference.lostProfitRubMinor === 901234000,
    amountFormat: formatAmountInput("1200000,5") === "1 200 000,5" && parseAmountInput("1 200 000,50") === 120000050,
    vatOptions: JSON.stringify(CALCULATOR_VAT_RATES) === JSON.stringify([0, 5, 7, 10, 22]),
    currencyOptions: JSON.stringify(CALCULATOR_CURRENCIES) === JSON.stringify(["RUB", "USD", "EUR", "CNY"]),
  };
  return { ok: Object.values(checks).every(Boolean), checks, originalControl, reference };
}

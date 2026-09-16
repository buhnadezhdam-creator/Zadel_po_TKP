export const APP_NAME = "Планировщик ТКП";
export const PROJECT_STATUSES = Object.freeze([
  "Новая заявка",
  "Подготовка ТКП",
  "ТКП отправлено",
  "Переговоры",
  "Договор",
  "Реализация",
  "Завершён",
  "Проигран",
  "Заморожен",
  "Отменён",
]);

export const SALES_DIRECTIONS = Object.freeze(["Комплектующие", "ЛКМ и химия", "Инжиниринг", "Прочие"]);
export const PROBABILITIES = Object.freeze([10, 30, 50, 70, 90, 100]);
export const TAX_REGIONS = Object.freeze([
  { value: "RUSSIA", label: "Россия", hint: "НДС 22%" },
  { value: "EAEU", label: "ЕАЭС", hint: "НДС 0%" },
]);
export const CURRENCIES = Object.freeze(["RUB", "USD", "EUR", "CNY"]);
export const PAYMENT_MODES = Object.freeze(["PERCENT", "AMOUNT"]);
export const MAX_PAYMENTS = 12;
export const PERCENT_SCALE = 10000;
export const DECIMAL_SCALE = 100;
export const ACTIVE_PROJECT_STATUSES = Object.freeze(PROJECT_STATUSES.slice(0, 6));
export const PRESET_VIEWS = Object.freeze(["active", "contracts-month", "attention", "payments-month", "drafts", "archive"]);

let localIdCounter = 0;

export function createId() {
  const browserCrypto = globalThis.crypto;
  if (typeof browserCrypto?.randomUUID === "function") {
    try {
      return browserCrypto.randomUUID();
    } catch {
      // Локальный HTTP-адрес может ограничивать Web Crypto даже при наличии метода.
    }
  }

  localIdCounter = (localIdCounter + 1) % Number.MAX_SAFE_INTEGER;
  const timePart = Date.now().toString(36);
  const counterPart = localIdCounter.toString(36).padStart(4, "0");
  let randomPart = "";

  if (typeof browserCrypto?.getRandomValues === "function") {
    try {
      const values = new Uint32Array(2);
      browserCrypto.getRandomValues(values);
      randomPart = [...values].map((value) => value.toString(36).padStart(7, "0")).join("");
    } catch {
      randomPart = "";
    }
  }

  if (!randomPart) randomPart = Math.random().toString(36).slice(2, 14).padEnd(12, "0");
  return `local-${timePart}-${counterPart}-${randomPart}`;
}

export const BASE_REQUIRED_FIELDS = Object.freeze([
  "taxRegion",
  "managerId",
  "customerId",
  "status",
  "description",
  "salesDirection",
  "organizationId",
  "probability",
  "requestReceivedDate",
  "initialProposalSentDate",
  "plannedContractDate",
  "plannedShipmentDate",
  "plannedDocumentsCloseDate",
  "revisionNumber",
]);

export function formatInteger(value) {
  return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(Number(value) || 0);
}

export function formatRubles(value) {
  return new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);
}

export function roundDivideHalfUp(numerator, denominator) {
  const divisor = BigInt(denominator);
  if (divisor === 0n) throw new Error("Деление на ноль");
  const value = BigInt(numerator);
  const sign = value < 0n !== divisor < 0n ? -1n : 1n;
  const absoluteValue = value < 0n ? -value : value;
  const absoluteDivisor = divisor < 0n ? -divisor : divisor;
  const quotient = (absoluteValue + absoluteDivisor / 2n) / absoluteDivisor;
  const result = quotient * sign;
  const number = Number(result);
  if (!Number.isSafeInteger(number)) throw new Error("Результат превышает безопасный диапазон");
  return number;
}

export function parseFixed(value, decimals = 2) {
  if (value === null || value === undefined || value === "") return null;
  const normalized = String(value).trim().replace(/\s|\u00a0/g, "").replace(",", ".");
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) return null;
  const negative = normalized.startsWith("-");
  const [wholeRaw, fractionRaw = ""] = normalized.replace("-", "").split(".");
  const scale = 10 ** decimals;
  const kept = (fractionRaw + "0".repeat(decimals)).slice(0, decimals);
  let result = Number(wholeRaw) * scale + Number(kept || 0);
  if (Number(fractionRaw[decimals] || 0) >= 5) result += 1;
  if (!Number.isSafeInteger(result)) return null;
  return negative ? -result : result;
}

export function formatFixed(value, decimals = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "";
  return (Number(value) / 10 ** decimals).toFixed(decimals);
}

export function formatMoneyMinor(value, currency = "RUB") {
  const amount = Number(value ?? 0) / DECIMAL_SCALE;
  return new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: CURRENCIES.includes(currency) ? currency : "RUB",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function getVatRateBasisPoints(taxRegion) {
  return taxRegion === "RUSSIA" ? 2200 : 0;
}

export function calculateGrossMinor(netMinor, taxRegion) {
  const net = Number(netMinor);
  if (!Number.isSafeInteger(net)) return 0;
  return roundDivideHalfUp(BigInt(net) * BigInt(PERCENT_SCALE + getVatRateBasisPoints(taxRegion)), PERCENT_SCALE);
}

export function calculateProfitMinor(netMinor, marginBasisPoints) {
  const net = Number(netMinor);
  const margin = Number(marginBasisPoints);
  if (!Number.isSafeInteger(net) || !Number.isInteger(margin)) return 0;
  return roundDivideHalfUp(BigInt(net) * BigInt(margin), PERCENT_SCALE);
}

export function convertToRubMinor(amountMinor, exchangeRateHundredths) {
  const amount = Number(amountMinor);
  const rate = Number(exchangeRateHundredths);
  if (!Number.isSafeInteger(amount) || !Number.isInteger(rate)) return 0;
  return roundDivideHalfUp(BigInt(amount) * BigInt(rate), DECIMAL_SCALE);
}

export function paymentAmountMinor(payment, grossMinor) {
  if (payment.inputMode === "PERCENT") {
    const basisPoints = Number(payment.percentBasisPoints);
    if (!Number.isInteger(basisPoints)) return 0;
    return roundDivideHalfUp(BigInt(Number(grossMinor) || 0) * BigInt(basisPoints), PERCENT_SCALE);
  }
  return Number.isSafeInteger(Number(payment.amountMinor)) ? Number(payment.amountMinor) : 0;
}

export function paymentPercentBasisPoints(payment, grossMinor) {
  if (payment.inputMode === "PERCENT") return Number.isInteger(Number(payment.percentBasisPoints)) ? Number(payment.percentBasisPoints) : 0;
  if (!grossMinor) return 0;
  return roundDivideHalfUp(BigInt(Number(payment.amountMinor) || 0) * BigInt(PERCENT_SCALE), Number(grossMinor));
}

export function normalizePayment(payment, grossMinor) {
  const inputMode = PAYMENT_MODES.includes(payment.inputMode) ? payment.inputMode : "PERCENT";
  const normalized = {
    id: payment.id ?? createId(),
    order: Number(payment.order) || 1,
    title: String(payment.title ?? ""),
    comment: String(payment.comment ?? ""),
    plannedDate: payment.plannedDate ?? "",
    inputMode,
    percentBasisPoints: Number.isInteger(Number(payment.percentBasisPoints)) ? Number(payment.percentBasisPoints) : 0,
    amountMinor: Number.isSafeInteger(Number(payment.amountMinor)) ? Number(payment.amountMinor) : 0,
  };
  normalized.amountMinor = paymentAmountMinor(normalized, grossMinor);
  normalized.percentBasisPoints = paymentPercentBasisPoints(normalized, grossMinor);
  return normalized;
}

export function switchPaymentMode(payment, nextMode, grossMinor) {
  const current = normalizePayment(payment, grossMinor);
  if (!PAYMENT_MODES.includes(nextMode) || current.inputMode === nextMode) return current;
  return normalizePayment({ ...current, inputMode: nextMode }, grossMinor);
}

export function paymentScheduleSummary(payments, grossMinor) {
  const normalized = payments.map((payment, index) => normalizePayment({ ...payment, order: index + 1 }, grossMinor));
  const allocatedMinor = normalized.reduce((sum, payment) => sum + payment.amountMinor, 0);
  const allocatedBasisPoints = normalized.reduce((sum, payment) => sum + payment.percentBasisPoints, 0);
  const remainingMinor = Number(grossMinor || 0) - allocatedMinor;
  const remainingBasisPoints = PERCENT_SCALE - allocatedBasisPoints;
  const difference = allocatedMinor - Number(grossMinor || 0);
  const status = Math.abs(difference) <= 1 && Number(grossMinor) > 0 ? "FULL" : difference > 1 ? "OVER" : "INCOMPLETE";
  return { payments: normalized, allocatedMinor, allocatedBasisPoints, remainingMinor, remainingBasisPoints, status, percentRoundingNotice: status === "FULL" && Math.abs(remainingBasisPoints) > 1 };
}

export function distributePaymentRemainder(payments, grossMinor) {
  if (!payments.length) return payments;
  const normalized = paymentScheduleSummary(payments, grossMinor).payments;
  const previousTotal = normalized.slice(0, -1).reduce((sum, payment) => sum + payment.amountMinor, 0);
  const remainder = Number(grossMinor || 0) - previousTotal;
  if (remainder <= 0) return normalized;
  normalized[normalized.length - 1] = normalizePayment({ ...normalized.at(-1), inputMode: "AMOUNT", amountMinor: remainder }, grossMinor);
  return normalized;
}

export function calculateProjectFinancials(project) {
  const currency = CURRENCIES.includes(project.currency) ? project.currency : "RUB";
  const netMinor = Number.isSafeInteger(Number(project.contractAmountNetMinor)) ? Number(project.contractAmountNetMinor) : 0;
  const exchangeRateHundredths = currency === "RUB" ? 100 : Number(project.exchangeRateHundredths) || parseFixed(project.exchangeRate) || 0;
  const marginBasisPoints = Number.isInteger(Number(project.marginBasisPoints)) ? Number(project.marginBasisPoints) : parseFixed(project.marginPercent) || 0;
  const grossMinor = calculateGrossMinor(netMinor, project.taxRegion);
  const profitMinor = calculateProfitMinor(netMinor, marginBasisPoints);
  return {
    currency,
    exchangeRateHundredths,
    exchangeRate: exchangeRateHundredths / DECIMAL_SCALE,
    contractAmountNetMinor: netMinor,
    vatRate: getVatRateBasisPoints(project.taxRegion) / DECIMAL_SCALE,
    contractAmountGrossMinor: grossMinor,
    marginBasisPoints,
    marginPercent: marginBasisPoints / DECIMAL_SCALE,
    plannedProfitMinor: profitMinor,
    contractAmountNetRubMinor: convertToRubMinor(netMinor, exchangeRateHundredths),
    contractAmountGrossRubMinor: convertToRubMinor(grossMinor, exchangeRateHundredths),
    plannedProfitRubMinor: convertToRubMinor(profitMinor, exchangeRateHundredths),
  };
}

export function validateFinancialProject(project) {
  const errors = {};
  const financials = calculateProjectFinancials(project);
  if (!CURRENCIES.includes(project.currency)) errors.currency = "Выберите валюту";
  if (!Number.isSafeInteger(financials.contractAmountNetMinor) || financials.contractAmountNetMinor <= 0) errors.contractAmountNetMinor = "Сумма должна быть больше нуля";
  if (!Number.isInteger(financials.exchangeRateHundredths) || financials.exchangeRateHundredths <= 0) errors.exchangeRate = "Курс должен быть больше нуля";
  const hasMargin = project.marginBasisPoints !== null && project.marginBasisPoints !== undefined && project.marginBasisPoints !== "";
  if (!hasMargin || !Number.isInteger(financials.marginBasisPoints) || financials.marginBasisPoints < 0 || financials.marginBasisPoints > PERCENT_SCALE) errors.marginBasisPoints = "Маржа должна быть от 0 до 100%";
  if (!Array.isArray(project.payments) || project.payments.length < 1) errors.payments = "Добавьте хотя бы один платёж";
  if (project.payments?.length > MAX_PAYMENTS) errors.payments = `Можно добавить не более ${MAX_PAYMENTS} платежей`;
  (project.payments ?? []).forEach((payment, index) => {
    const prefix = `payments.${index}`;
    if (String(payment.title ?? "").trim().length < 2 || String(payment.title).trim().length > 100) errors[`${prefix}.title`] = "Введите от 2 до 100 символов";
    if (String(payment.comment ?? "").length > 300) errors[`${prefix}.comment`] = "Максимум 300 символов";
    if (!payment.plannedDate) errors[`${prefix}.plannedDate`] = "Укажите плановую дату";
    if (!PAYMENT_MODES.includes(payment.inputMode)) errors[`${prefix}.inputMode`] = "Выберите режим ввода";
    if (payment.inputMode === "PERCENT" && (!Number.isInteger(Number(payment.percentBasisPoints)) || Number(payment.percentBasisPoints) <= 0)) errors[`${prefix}.percentBasisPoints`] = "Процент должен быть больше нуля";
    if (payment.inputMode === "AMOUNT" && (!Number.isSafeInteger(Number(payment.amountMinor)) || Number(payment.amountMinor) <= 0)) errors[`${prefix}.amountMinor`] = "Сумма должна быть больше нуля";
  });
  const schedule = paymentScheduleSummary(project.payments ?? [], financials.contractAmountGrossMinor);
  if (schedule.status === "OVER") errors.payments = "Сумма платежей превышает сумму договора с НДС";
  return { errors, warnings: schedule.status === "INCOMPLETE" && project.payments?.length ? ["График платежей заполнен не полностью"] : [], financials, schedule };
}

export function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

export function normalizeName(value) {
  return String(value ?? "")
    .trim()
    .replace(/[«»„“”]/g, '"')
    .replace(/\s+/g, " ")
    .replace(/^"(.+)"$/, "$1")
    .toLocaleLowerCase("ru-RU");
}

export function normalizeTaxId(value) {
  return String(value ?? "").trim().replace(/\s+/g, "").toLocaleUpperCase("ru-RU");
}

export function validateEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value ?? "").trim());
}

export function validateBaseProject(project) {
  const errors = {};

  for (const field of BASE_REQUIRED_FIELDS) {
    const value = project[field];
    if (value === null || value === undefined || value === "") errors[field] = "Обязательное поле";
  }

  if (project.description && String(project.description).trim().length < 3) {
    errors.description = "Введите не менее 3 символов";
  }

  if (project.description && String(project.description).trim().length > 500) {
    errors.description = "Максимум 500 символов";
  }

  if (project.organizationId && String(project.organizationId).length < 3) {
    errors.organizationId = "Выберите организацию";
  }

  if (!PROJECT_STATUSES.includes(project.status)) errors.status = "Выберите статус из списка";
  if (!SALES_DIRECTIONS.includes(project.salesDirection)) errors.salesDirection = "Выберите направление";
  if (!PROBABILITIES.includes(Number(project.probability))) errors.probability = "Выберите вероятность";
  if (!TAX_REGIONS.some((region) => region.value === project.taxRegion)) errors.taxRegion = "Выберите регион НДС";

  const revision = Number(project.revisionNumber);
  if (!Number.isInteger(revision) || revision < 1) errors.revisionNumber = "Номер редакции должен быть целым числом от 1";

  return errors;
}

export function getProjectDateWarnings(project) {
  const warnings = [];
  const pairs = [
    ["initialProposalSentDate", "requestReceivedDate", "Первоначальное ТКП отправлено раньше получения заявки"],
    ["plannedContractDate", "initialProposalSentDate", "Договор запланирован раньше отправки ТКП"],
    ["plannedShipmentDate", "plannedContractDate", "Отгрузка запланирована раньше договора"],
    ["plannedDocumentsCloseDate", "plannedShipmentDate", "Закрытие документов запланировано раньше отгрузки"],
  ];

  for (const [laterField, earlierField, message] of pairs) {
    if (project[laterField] && project[earlierField] && project[laterField] < project[earlierField]) warnings.push(message);
  }

  return warnings;
}

export function getPastPlanWarnings(project, today = null) {
  const current = today ?? (() => {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  })();
  const warnings = [];
  const dates = [
    [project.plannedContractDate, "Плановая дата договора уже прошла"],
    [project.plannedShipmentDate, "Плановая дата отгрузки уже прошла"],
    [project.plannedDocumentsCloseDate, "Плановая дата закрытия документов уже прошла"],
  ];
  for (const [value, message] of dates) if (value && value < current) warnings.push(message);
  (project.payments ?? []).forEach((payment, index) => {
    if (payment.plannedDate && payment.plannedDate < current) warnings.push(`Плановая дата платежа ${index + 1} уже прошла`);
  });
  return warnings;
}

export function localIsoDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function getDateState(value, today = localIsoDate()) {
  if (!value) return "NONE";
  if (value < today) return "OVERDUE";
  if (value === today) return "TODAY";
  const start = new Date(`${today}T00:00:00`);
  const end = new Date(`${value}T00:00:00`);
  const days = Math.round((end - start) / 86400000);
  return days <= 7 ? "SOON" : "NORMAL";
}

export function getRelevantProjectEvents(project, today = localIsoDate()) {
  if (project.isArchived) return [];
  const events = [];
  const statusIndex = PROJECT_STATUSES.indexOf(project.status);
  const add = (date, type, label) => { if (date) events.push({ date, type, label, state: getDateState(date, today) }); };
  if (["Новая заявка", "Подготовка ТКП"].includes(project.status)) add(project.initialProposalSentDate, "proposal", "Отправка ТКП");
  if (statusIndex >= 0 && statusIndex < PROJECT_STATUSES.indexOf("Договор")) add(project.plannedContractDate, "contract", "Заключение договора");
  if (statusIndex >= 0 && statusIndex <= PROJECT_STATUSES.indexOf("Реализация")) add(project.plannedShipmentDate, "shipment", "Отгрузка");
  if (!["Завершён", "Проигран", "Заморожен", "Отменён"].includes(project.status)) {
    add(project.plannedDocumentsCloseDate, "documents", "Закрытие документов");
    (project.payments ?? []).forEach((payment, index) => add(payment.plannedDate, "payment", payment.title || `Платёж ${index + 1}`));
  }
  return events.sort((a, b) => a.date.localeCompare(b.date));
}

export function getProjectWarnings(project, today = localIsoDate()) {
  if (project.isArchived) return [];
  const warnings = getRelevantProjectEvents(project, today)
    .filter((event) => ["OVERDUE", "TODAY", "SOON"].includes(event.state))
    .map((event) => ({ type: "date", level: event.state === "OVERDUE" ? "danger" : "warning", label: event.state === "OVERDUE" ? `${event.label}: плановая дата прошла` : event.state === "TODAY" ? `${event.label}: сегодня` : `${event.label}: в ближайшие 7 дней`, event }));
  if (project.paymentScheduleStatus === "INCOMPLETE") warnings.push({ type: "payments", level: "warning", label: "График платежей заполнен не полностью" });
  if (project.paymentScheduleStatus === "OVER") warnings.push({ type: "payments", level: "danger", label: "Сумма платежей превышает сумму договора" });
  if (project.isDraft) warnings.push({ type: "draft", level: "warning", label: "Черновик не завершён" });
  if (Number(project.probability) >= 50) {
    const validation = validateFinancialProject(project).errors;
    if (["currency", "exchangeRate", "contractAmountNetMinor", "marginBasisPoints"].some((key) => validation[key])) warnings.push({ type: "finance", level: "danger", label: "Не заполнены финансовые параметры" });
  }
  return warnings;
}

export function getNextProjectEvent(project, today = localIsoDate()) {
  const events = getRelevantProjectEvents(project, today);
  return events.find((event) => event.date >= today) ?? events.at(-1) ?? null;
}

export function isActiveProject(project) {
  return !project.isDraft && !project.isArchived && ACTIVE_PROJECT_STATUSES.includes(project.status);
}

function currentMonthBounds(today) {
  const month = today.slice(0, 7);
  return { from: `${month}-01`, to: `${month}-31` };
}

export function filterAndSortProjects(projects, options = {}) {
  const startedAt = performance.now();
  const today = options.today ?? localIsoDate();
  const filters = options.filters ?? {};
  const preset = PRESET_VIEWS.includes(options.preset) ? options.preset : "active";
  const query = String(options.query ?? "").trim().toLocaleLowerCase("ru-RU");
  const month = currentMonthBounds(today);
  const inRange = (value, from, to) => Boolean(value) && (!from || value >= from) && (!to || value <= to);
  const result = projects.filter((project) => {
    const warnings = getProjectWarnings(project, today);
    if (preset === "active" && !isActiveProject(project)) return false;
    if (preset === "contracts-month" && (project.isDraft || project.isArchived || !inRange(project.plannedContractDate, month.from, month.to))) return false;
    if (preset === "attention" && !warnings.length) return false;
    if (preset === "payments-month" && (project.isDraft || project.isArchived || !(project.payments ?? []).some((payment) => inRange(payment.plannedDate, month.from, month.to)))) return false;
    if (preset === "drafts" && !project.isDraft) return false;
    if (preset === "archive" && !project.isArchived) return false;
    if (query && !String(project.searchText ?? "").toLocaleLowerCase("ru-RU").includes(query)) return false;
    if (filters.managerId && project.managerId !== filters.managerId) return false;
    if (filters.customerId && project.customerId !== filters.customerId) return false;
    if (filters.organizationId && project.organizationId !== filters.organizationId) return false;
    if (filters.statuses?.length && !filters.statuses.includes(project.status)) return false;
    if (filters.salesDirection && project.salesDirection !== filters.salesDirection) return false;
    if (filters.probability && Number(project.probability) !== Number(filters.probability)) return false;
    if (filters.currency && project.currency !== filters.currency) return false;
    if ((filters.contractFrom || filters.contractTo) && !inRange(project.plannedContractDate, filters.contractFrom, filters.contractTo)) return false;
    if ((filters.documentsFrom || filters.documentsTo) && !inRange(project.plannedDocumentsCloseDate, filters.documentsFrom, filters.documentsTo)) return false;
    if (filters.hasEvents && !getRelevantProjectEvents(project, today).some((event) => inRange(event.date, filters.eventFrom, filters.eventTo))) return false;
    if (filters.hasWarnings && !warnings.length) return false;
    if (filters.incompletePayments && project.paymentScheduleStatus !== "INCOMPLETE") return false;
    if (filters.includeDrafts === false && project.isDraft && !["drafts", "attention"].includes(preset)) return false;
    if (filters.includeArchived === false && project.isArchived && preset !== "archive") return false;
    return true;
  });
  const field = options.sort?.field ?? "updatedAt";
  const direction = options.sort?.direction === "asc" ? 1 : -1;
  result.sort((a, b) => {
    const left = a[field] ?? ""; const right = b[field] ?? "";
    if (typeof left === "number" && typeof right === "number") return (left - right) * direction;
    return String(left).localeCompare(String(right), "ru", { numeric: true }) * direction;
  });
  return { projects: result, durationMs: performance.now() - startedAt };
}

export const FINANCIAL_EXCLUDED_STATUSES = Object.freeze(["Завершён", "Проигран", "Заморожен", "Отменён"]);
export const CONTRACT_FORECAST_STATUSES = Object.freeze(["Новая заявка", "Подготовка ТКП", "ТКП отправлено", "Переговоры"]);
export const PERIOD_MODES = Object.freeze(["month", "quarter", "year", "next-year", "custom"]);

function isoDate(year, month, day) { return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`; }
function lastDayOfMonth(year, month) { return new Date(Date.UTC(year, month, 0)).getUTCDate(); }

export function getPeriodRange(mode = "year", today = localIsoDate(), customFrom = "", customTo = "") {
  const [year, month] = today.split("-").map(Number);
  if (mode === "month") return { mode, from: isoDate(year, month, 1), to: isoDate(year, month, lastDayOfMonth(year, month)) };
  if (mode === "quarter") { const startMonth = Math.floor((month - 1) / 3) * 3 + 1; return { mode, from: isoDate(year, startMonth, 1), to: isoDate(year, startMonth + 2, lastDayOfMonth(year, startMonth + 2)) }; }
  if (mode === "next-year") return { mode, from: isoDate(year + 1, 1, 1), to: isoDate(year + 1, 12, 31) };
  if (mode === "custom" && customFrom && customTo) return customFrom <= customTo ? { mode, from: customFrom, to: customTo } : { mode, from: customTo, to: customFrom };
  return { mode: "year", from: isoDate(year, 1, 1), to: isoDate(year, 12, 31) };
}

export function getMonthsInRange(range) {
  if (!range?.from || !range?.to) return [];
  const [startYear, startMonth] = range.from.split("-").map(Number); const [endYear, endMonth] = range.to.split("-").map(Number);
  const months = []; let year = startYear; let month = startMonth;
  while (year < endYear || (year === endYear && month <= endMonth)) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    months.push({ key, year, month, label: new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" }).format(new Date(Date.UTC(year, month - 1, 1))) });
    month += 1; if (month === 13) { month = 1; year += 1; }
    if (months.length > 240) break;
  }
  return months;
}

export function getPeriodLabel(range) {
  if (!range?.from || !range?.to) return "Период не выбран";
  const format = (value) => new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(`${value}T00:00:00`));
  return `${format(range.from)} — ${format(range.to)}`;
}

export function isFinancialProject(project) {
  return !project.isDraft && !project.isArchived && Number(project.probability) >= 50 && !FINANCIAL_EXCLUDED_STATUSES.includes(project.status);
}

export function isContractForecastProject(project) { return isFinancialProject(project) && CONTRACT_FORECAST_STATUSES.includes(project.status); }
export function isDateInRange(value, range) { return Boolean(value && range?.from && range?.to && value >= range.from && value <= range.to); }

function projectNetRubMinor(project) {
  if (Number.isSafeInteger(Number(project.contractAmountNetRubMinor))) return Number(project.contractAmountNetRubMinor);
  return convertToRubMinor(Number(project.contractAmountNetMinor) || 0, Number(project.exchangeRateHundredths) || (project.currency === "RUB" ? 100 : 0));
}

export function buildFinancialForecast(projects, range) {
  const monthRecords = getMonthsInRange(range).map((month) => ({ ...month, contractProjectCount: 0, contractRubMinor: 0, revenueRubMinor: 0, cashFlowRubMinor: 0, paymentCount: 0, incompleteProjectCount: 0 }));
  const monthMap = new Map(monthRecords.map((month) => [month.key, month]));
  const details = { contracts: [], revenue: [], cashFlow: [] }; const incompleteByMonth = new Map(monthRecords.map((month) => [month.key, new Set()]));
  for (const project of projects) {
    const netRubMinor = projectNetRubMinor(project);
    if (isContractForecastProject(project) && isDateInRange(project.plannedContractDate, range)) {
      const detail = { type: "contracts", projectId: project.id, date: project.plannedContractDate, amountMinor: Number(project.contractAmountNetMinor) || 0, rubMinor: netRubMinor, currency: project.currency, exchangeRateHundredths: Number(project.exchangeRateHundredths) || 0, project };
      details.contracts.push(detail); const month = monthMap.get(detail.date.slice(0, 7)); if (month) { month.contractProjectCount += 1; month.contractRubMinor += detail.rubMinor; }
    }
    if (isFinancialProject(project) && isDateInRange(project.plannedShipmentDate, range)) {
      const detail = { type: "revenue", projectId: project.id, date: project.plannedShipmentDate, amountMinor: Number(project.contractAmountNetMinor) || 0, rubMinor: netRubMinor, currency: project.currency, exchangeRateHundredths: Number(project.exchangeRateHundredths) || 0, project };
      details.revenue.push(detail); const month = monthMap.get(detail.date.slice(0, 7)); if (month) month.revenueRubMinor += detail.rubMinor;
    }
    if (isFinancialProject(project)) {
      for (const payment of project.payments ?? []) {
        if (!isDateInRange(payment.plannedDate, range) || !Number.isSafeInteger(Number(payment.amountMinor)) || Number(payment.amountMinor) <= 0) continue;
        const rubMinor = convertToRubMinor(Number(payment.amountMinor), Number(project.exchangeRateHundredths) || (project.currency === "RUB" ? 100 : 0));
        const detail = { type: "cashFlow", projectId: project.id, paymentId: payment.id, paymentTitle: payment.title || "Платёж", percentBasisPoints: Number(payment.percentBasisPoints) || 0, date: payment.plannedDate, amountMinor: Number(payment.amountMinor), rubMinor, currency: project.currency, exchangeRateHundredths: Number(project.exchangeRateHundredths) || 0, project, payment };
        details.cashFlow.push(detail); const month = monthMap.get(detail.date.slice(0, 7)); if (month) { month.cashFlowRubMinor += rubMinor; month.paymentCount += 1; if (project.paymentScheduleStatus === "INCOMPLETE") incompleteByMonth.get(month.key)?.add(project.id); }
      }
    }
  }
  monthRecords.forEach((month) => { month.incompleteProjectCount = incompleteByMonth.get(month.key)?.size ?? 0; });
  const sum = (items) => items.reduce((total, item) => total + item.rubMinor, 0);
  const totals = { contractProjectCount: details.contracts.length, contractRubMinor: sum(details.contracts), revenueRubMinor: sum(details.revenue), cashFlowRubMinor: sum(details.cashFlow), paymentCount: details.cashFlow.length, incompleteProjectCount: new Set(details.cashFlow.filter((item) => item.project.paymentScheduleStatus === "INCOMPLETE").map((item) => item.projectId)).size };
  return { range, months: monthRecords, details, totals };
}

export function projectStatusTone(status) {
  if (["Завершён"].includes(status)) return "success";
  if (["Проигран", "Отменён"].includes(status)) return "danger";
  if (["Заморожен"].includes(status)) return "warning";
  return "accent";
}

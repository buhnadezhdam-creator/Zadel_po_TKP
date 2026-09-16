import {
  CURRENCIES, PROJECT_STATUSES, PROBABILITIES, SALES_DIRECTIONS,
  calculateGrossMinor, convertToRubMinor, createId, normalizeName, normalizePayment,
  normalizeTaxId, parseFixed, paymentScheduleSummary,
  validateEmail,
} from "./calc.js?v=10.4";

export const VENDOR_URLS = Object.freeze({
  chart: "https://cdn.jsdelivr.net/npm/chart.js@4.5.1/auto/+esm",
  sheetjs: "https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs",
  zip: "https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js",
});
export const CSV_FIELDS = Object.freeze([
  ["tkpNumber", "Номер ТКП", "project"], ["taxRegion", "Россия / ЕАЭС", "project"], ["managerName", "Руководитель проекта", "project"], ["customerName", "Заказчик", "project"], ["customerTaxId", "ИНН", "project"], ["customerContactPerson", "Контактное лицо", "project"], ["customerPhone", "Телефон", "project"], ["customerEmail", "Email", "project"], ["status", "Статус", "project"], ["description", "Краткое описание", "project"], ["salesDirection", "Направление продаж", "project"], ["organizationName", "Организация", "project"], ["probability", "Вероятность", "project"], ["revisionNumber", "Номер редакции ТКП", "project"], ["requestReceivedDate", "Дата получения заявки", "project"], ["initialProposalSentDate", "Дата отправки первоначального ТКП", "project"], ["lastProposalRevisionDate", "Дата изменения ТКП", "project"], ["plannedContractDate", "Дата договора, план", "project"], ["plannedShipmentDate", "Дата отгрузки, план", "project"], ["plannedDocumentsCloseDate", "Дата закрытия документов, план", "project"], ["currency", "Валюта", "project"], ["exchangeRate", "Курс", "project"], ["exchangeRateDate", "Дата курса, выбрана", "project"], ["exchangeRateEffectiveDate", "Дата действия курса", "project"], ["contractAmountNet", "Сумма договора без НДС", "project"], ["marginPercent", "Маржа", "project"], ["paymentNumber", "Платёж №", "payment"], ["paymentTitle", "Название платежа", "payment"], ["paymentComment", "Комментарий платежа", "payment"], ["paymentDate", "Дата платежа, план", "payment"], ["paymentMode", "Режим ввода платежа", "payment"], ["paymentPercent", "Процент платежа", "payment"], ["paymentAmount", "Сумма платежа", "payment"],
]);
const FIELD_MAP = new Map(CSV_FIELDS.map((field) => [field[0], field]));
const DATE_FIELDS = new Set(["requestReceivedDate", "initialProposalSentDate", "lastProposalRevisionDate", "plannedContractDate", "plannedShipmentDate", "plannedDocumentsCloseDate", "exchangeRateDate", "exchangeRateEffectiveDate", "paymentDate"]);
const NUMBER_FIELDS = new Set(["probability", "revisionNumber", "exchangeRate", "contractAmountNet", "marginPercent", "paymentNumber", "paymentPercent", "paymentAmount"]);
const normalizeHeader = (value) => String(value ?? "").trim().toLocaleLowerCase("ru-RU").replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/gi, " ").trim();
const HEADER_ALIASES = new Map();
for (const [key, label] of CSV_FIELDS) for (const alias of [key, label, label.replace(/ё/g, "е"), label.replace(/, план/i, "")]) HEADER_ALIASES.set(normalizeHeader(alias), key);

let chartPromise = null; let sheetJsPromise = null; let zipPromise = null;
function vendorUrl(name) { return new URLSearchParams(window.location.search).get("fail") === name ? `./__missing-${name}.mjs` : VENDOR_URLS[name]; }
export function loadChartLibrary() { chartPromise ??= import(vendorUrl("chart")); return chartPromise; }
export function loadSheetJsLibrary() { sheetJsPromise ??= import(vendorUrl("sheetjs")); return sheetJsPromise; }
function loadZipLibrary() { zipPromise ??= import(vendorUrl("zip")); return zipPromise; }
export async function probeOptionalVendors() { const [chart, sheetjs] = await Promise.allSettled([loadChartLibrary(), loadSheetJsLibrary()]); return { chart: chart.status === "fulfilled", sheetjs: sheetjs.status === "fulfilled" }; }
export function autoMapCsvHeaders(headers) { return Object.fromEntries(headers.map((header) => [header, HEADER_ALIASES.get(normalizeHeader(header)) ?? ""])); }

export function detectCsvDelimiter(text) {
  const line = String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/).find((item) => item.trim()) ?? ""; const counts = { ";": 0, ",": 0, "\t": 0 }; let quoted = false;
  for (let index = 0; index < line.length; index += 1) { if (line[index] === '"') quoted = !quoted; else if (!quoted && line[index] in counts) counts[line[index]] += 1; }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}
export function parseCsvText(text, forcedDelimiter = "") {
  const source = String(text ?? "").replace(/^\uFEFF/, ""); const delimiter = forcedDelimiter || detectCsvDelimiter(source); const rows = []; let row = []; let cell = ""; let quoted = false;
  for (let index = 0; index <= source.length; index += 1) { const char = source[index] ?? "\n"; if (char === '"') { if (quoted && source[index + 1] === '"') { cell += '"'; index += 1; } else quoted = !quoted; } else if (!quoted && char === delimiter) { row.push(cell); cell = ""; } else if (!quoted && (char === "\n" || char === "\r")) { if (char === "\r" && source[index + 1] === "\n") index += 1; row.push(cell); cell = ""; if (row.some((value) => value.trim())) rows.push(row); row = []; } else cell += char; }
  const headers = (rows.shift() ?? []).map((value, index) => value.trim() || `Колонка ${index + 1}`); return { delimiter, headers, rows: rows.map((values, index) => ({ rowNumber: index + 2, values: Object.fromEntries(headers.map((header, column) => [header, values[column] ?? ""])) })) };
}
export function parseCsvDate(value) { const raw = String(value ?? "").trim(); if (!raw) return ""; const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/); const local = raw.match(/^(\d{2})\.(\d{2})\.(\d{4})$/); const parts = iso ? [iso[1], iso[2], iso[3]] : local ? [local[3], local[2], local[1]] : null; if (!parts) return null; const date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))); return date.getUTCFullYear() === Number(parts[0]) && date.getUTCMonth() + 1 === Number(parts[1]) && date.getUTCDate() === Number(parts[2]) ? parts.join("-") : null; }
export function parseCsvNumber(value, decimals = 2) { let raw = String(value ?? "").trim(); if (!raw) return null; raw = raw.replace(/[₽$€¥￥%]|RUB|USD|EUR|CNY/gi, "").replace(/[\s\u00a0]/g, ""); const comma = raw.lastIndexOf(","); const dot = raw.lastIndexOf("."); const decimalIndex = Math.max(comma, dot); if (decimalIndex >= 0) raw = raw.slice(0, decimalIndex).replace(/[.,]/g, "") + "." + raw.slice(decimalIndex + 1).replace(/[.,]/g, ""); return parseFixed(raw, decimals); }
const normalizeTkp = (value) => String(value ?? "").trim().toLocaleUpperCase("ru-RU").replace(/\s+/g, "");
function mappedRow(record, mapping) { const result = {}; for (const [header, value] of Object.entries(record.values)) { const key = mapping[header]; if (key) result[key] = value; } return { ...record, mapped: result }; }
function comparable(key, value) { if (DATE_FIELDS.has(key)) return parseCsvDate(value); if (NUMBER_FIELDS.has(key)) return parseCsvNumber(value); if (key === "tkpNumber") return normalizeTkp(value); if (["customerName", "managerName", "organizationName"].includes(key)) return normalizeName(value); if (key === "customerTaxId") return normalizeTaxId(value); return String(value ?? "").trim().toLocaleLowerCase("ru-RU"); }
function enumValue(value, allowed) { const normalized = String(value ?? "").trim().toLocaleLowerCase("ru-RU"); return allowed.find((item) => item.toLocaleLowerCase("ru-RU") === normalized) ?? null; }
function taxRegionValue(value) { const normalized = String(value ?? "").trim().toLocaleUpperCase("ru-RU"); if (["РОССИЯ", "RUSSIA", "РФ"].includes(normalized)) return "RUSSIA"; if (["ЕАЭС", "EAEU", "ЕАС", "EAC"].includes(normalized)) return "EAEU"; return null; }
function currencyValue(value) { const normalized = String(value ?? "").trim().toLocaleUpperCase("ru-RU").replace("РУБ.", "RUB").replace("РУБ", "RUB"); return CURRENCIES.includes(normalized) ? normalized : null; }

function parseProject(first, existing, errors) {
  const raw = first.mapped; const project = {}; const text = ["tkpNumber", "managerName", "customerName", "customerTaxId", "customerContactPerson", "customerPhone", "customerEmail", "description", "organizationName"];
  text.forEach((key) => { if (String(raw[key] ?? "").trim()) project[key] = key === "tkpNumber" ? normalizeTkp(raw[key]) : String(raw[key]).trim(); });
  if (project.customerTaxId && project.customerTaxId.length > 20) errors.push({ row: first.rowNumber, field: "ИНН", message: "ИНН должен быть длиной до 20 символов" });
  if (project.customerPhone && (project.customerPhone.length < 5 || project.customerPhone.length > 30 || !/^[+()\-\d\s]+$/.test(project.customerPhone))) errors.push({ row: first.rowNumber, field: "Телефон", message: "Некорректный номер телефона" });
  if (project.customerEmail && !validateEmail(project.customerEmail)) errors.push({ row: first.rowNumber, field: "Email", message: "Некорректная электронная почта" });
  if (String(raw.taxRegion ?? "").trim()) { project.taxRegion = taxRegionValue(raw.taxRegion); if (!project.taxRegion) errors.push({ row: first.rowNumber, field: "Россия / ЕАЭС", message: "Допустимы Россия или ЕАЭС" }); }
  if (String(raw.status ?? "").trim()) { project.status = enumValue(raw.status, PROJECT_STATUSES); if (!project.status) errors.push({ row: first.rowNumber, field: "Статус", message: "Неизвестный статус" }); }
  if (String(raw.salesDirection ?? "").trim()) { project.salesDirection = enumValue(raw.salesDirection, SALES_DIRECTIONS); if (!project.salesDirection) errors.push({ row: first.rowNumber, field: "Направление продаж", message: "Неизвестное направление" }); }
  if (String(raw.currency ?? "").trim()) { project.currency = currencyValue(raw.currency); if (!project.currency) errors.push({ row: first.rowNumber, field: "Валюта", message: "Допустимы RUB, USD, EUR или CNY" }); }
  for (const key of DATE_FIELDS) if (key !== "paymentDate" && String(raw[key] ?? "").trim()) { const value = parseCsvDate(raw[key]); if (!value) errors.push({ row: first.rowNumber, field: FIELD_MAP.get(key)[1], message: "Дата должна быть ДД.ММ.ГГГГ или YYYY-MM-DD" }); else project[key] = value; }
  const probability = parseCsvNumber(raw.probability, 0); if (String(raw.probability ?? "").trim()) { if (!PROBABILITIES.includes(probability)) errors.push({ row: first.rowNumber, field: "Вероятность", message: "Допустимы 10, 30, 50, 70, 90 или 100" }); else project.probability = probability; }
  const revision = parseCsvNumber(raw.revisionNumber, 0); if (String(raw.revisionNumber ?? "").trim()) { if (!revision || revision < 1) errors.push({ row: first.rowNumber, field: "Номер редакции ТКП", message: "Введите целое число от 1" }); else project.revisionNumber = revision; }
  for (const [rawKey, target] of [["exchangeRate", "exchangeRateHundredths"], ["contractAmountNet", "contractAmountNetMinor"], ["marginPercent", "marginBasisPoints"]]) if (String(raw[rawKey] ?? "").trim()) { const value = parseCsvNumber(raw[rawKey]); if (value === null) errors.push({ row: first.rowNumber, field: FIELD_MAP.get(rawKey)[1], message: "Некорректное число" }); else project[target] = value; }
  const effective = { ...(existing ?? {}), ...project }; if (effective.currency === "RUB") project.exchangeRateHundredths = 100; return { project, effective: { ...(existing ?? {}), ...project } };
}
function parsePayments(rows, effective, hasPaymentColumns, errors) {
  if (!hasPaymentColumns) return { payments: null, warning: "" }; const gross = calculateGrossMinor(Number(effective.contractAmountNetMinor) || 0, effective.taxRegion); const payments = []; const numbers = new Set();
  for (const row of rows) { const raw = row.mapped; const hasAny = ["paymentNumber", "paymentTitle", "paymentComment", "paymentDate", "paymentMode", "paymentPercent", "paymentAmount"].some((key) => String(raw[key] ?? "").trim()); if (!hasAny) continue; const number = parseCsvNumber(raw.paymentNumber, 0); if (number !== null) { if (numbers.has(number)) errors.push({ row: row.rowNumber, field: "Платёж №", message: "Номер платежа повторяется внутри ТКП" }); numbers.add(number); }
    const title = String(raw.paymentTitle ?? "").trim(); const date = parseCsvDate(raw.paymentDate); const percent = parseCsvNumber(raw.paymentPercent); const amount = parseCsvNumber(raw.paymentAmount); const explicit = String(raw.paymentMode ?? "").trim().toLocaleUpperCase("ru-RU"); let mode = ["ПРОЦЕНТ", "PERCENT"].includes(explicit) ? "PERCENT" : ["СУММА", "AMOUNT"].includes(explicit) ? "AMOUNT" : "";
    if (explicit && !mode) errors.push({ row: row.rowNumber, field: "Режим ввода платежа", message: "Допустимы Процент/PERCENT или Сумма/AMOUNT" }); if (!mode) mode = percent !== null ? "PERCENT" : amount !== null ? "AMOUNT" : ""; if (!title) errors.push({ row: row.rowNumber, field: "Название платежа", message: "Укажите название платежа" }); if (!date) errors.push({ row: row.rowNumber, field: "Дата платежа, план", message: "Укажите корректную дату" }); if (!mode) errors.push({ row: row.rowNumber, field: "Режим ввода платежа", message: "Укажите процент или сумму" });
    const normalized = normalizePayment({ id: createId(), order: number ?? payments.length + 1, title, comment: String(raw.paymentComment ?? "").trim(), plannedDate: date || "", inputMode: mode || "PERCENT", percentBasisPoints: percent ?? 0, amountMinor: amount ?? 0 }, gross); if (percent !== null && amount !== null && Math.abs(normalized.amountMinor - amount) > 1) errors.push({ row: row.rowNumber, field: "Сумма платежа", message: "Процент и сумма не согласованы" }); payments.push(normalized);
  }
  payments.sort((a, b) => a.order - b.order).forEach((payment, index) => { payment.order = index + 1; }); const summary = paymentScheduleSummary(payments, gross); if (summary.status === "OVER") errors.push({ row: rows[0].rowNumber, field: "Платежи", message: "Сумма платежей превышает сумму договора с НДС" }); return { payments, warning: summary.status === "INCOMPLETE" && payments.length ? "График платежей заполнен не полностью" : "" };
}
export function analyzeCsvImport(parsed, mapping, existingProjects = [], { clearEmpty = false } = {}) {
  const rows = parsed.rows.map((row) => mappedRow(row, mapping)); const existingByTkp = new Map(existingProjects.filter((project) => project.tkpNumber).map((project) => [normalizeTkp(project.tkpNumber), project])); const groupsMap = new Map(); for (const row of rows) { const number = normalizeTkp(row.mapped.tkpNumber); const key = number || `__row_${row.rowNumber}`; if (!groupsMap.has(key)) groupsMap.set(key, []); groupsMap.get(key).push(row); }
  const projectFields = [...new Set(Object.values(mapping).filter((key) => FIELD_MAP.get(key)?.[2] === "project"))]; const hasPaymentColumns = Object.values(mapping).some((key) => FIELD_MAP.get(key)?.[2] === "payment"); const groups = [];
  for (const [key, groupRows] of groupsMap) { const first = groupRows[0]; const tkp = normalizeTkp(first.mapped.tkpNumber); const existing = existingByTkp.get(tkp) ?? null; const conflicts = []; const errors = []; for (const row of groupRows.slice(1)) for (const field of projectFields) { const other = row.mapped[field]; if (!String(other ?? "").trim()) continue; const firstValue = first.mapped[field]; if (comparable(field, other) !== comparable(field, firstValue)) conflicts.push({ row: row.rowNumber, field: FIELD_MAP.get(field)?.[1] ?? field, firstValue: String(firstValue ?? ""), conflictingValue: String(other) }); }
    const { project, effective } = parseProject(first, existing, errors); const paymentResult = parsePayments(groupRows, effective, hasPaymentColumns, errors); if (paymentResult.payments) project.payments = paymentResult.payments;
    const requiredForNew = ["taxRegion", "managerName", "customerName", "customerTaxId", "customerContactPerson", "customerPhone", "customerEmail", "status", "description", "salesDirection", "organizationName", "probability", "requestReceivedDate", "initialProposalSentDate", "plannedContractDate", "plannedShipmentDate", "plannedDocumentsCloseDate", "currency", "contractAmountNetMinor", "marginBasisPoints"]; const missing = existing ? [] : requiredForNew.filter((field) => effective[field] === undefined || effective[field] === null || effective[field] === ""); const isDraft = !tkp && (!effective.requestReceivedDate || missing.length > 0);
    if (!isDraft && missing.length) errors.push({ row: first.rowNumber, field: "Обязательные поля", message: `Не заполнено: ${missing.join(", ")}` });
    if (!isDraft && !existing && !(paymentResult.payments?.length)) errors.push({ row: first.rowNumber, field: "Платежи", message: "Добавьте хотя бы один платёж" });
    if (!isDraft && effective.contractAmountNetMinor <= 0) errors.push({ row: first.rowNumber, field: "Сумма договора без НДС", message: "Сумма должна быть больше нуля" });
    if (!isDraft && effective.currency !== "RUB" && effective.exchangeRateHundredths <= 0) errors.push({ row: first.rowNumber, field: "Курс", message: "Курс должен быть больше нуля" });
    if (!isDraft && (effective.marginBasisPoints < 0 || effective.marginBasisPoints > 10000)) errors.push({ row: first.rowNumber, field: "Маржа", message: "Маржа должна быть от 0 до 100%" });
    const emptyFields = projectFields.filter((field) => !String(first.mapped[field] ?? "").trim()); groups.push({ key, tkpNumber: tkp, rows: groupRows.map((row) => row.rowNumber), action: existing ? "update" : "create", existingId: existing?.id ?? "", project, isDraft, clearEmpty, emptyFields, hasPaymentColumns, conflicts, errors, warnings: paymentResult.warning ? [paymentResult.warning] : [], importable: !conflicts.length && !errors.length }); }
  return { delimiter: parsed.delimiter, rowCount: rows.length, groups, counts: { create: groups.filter((g) => g.importable && g.action === "create").length, update: groups.filter((g) => g.importable && g.action === "update").length, conflicts: groups.filter((g) => g.conflicts.length).length, errors: groups.filter((g) => g.errors.length).length, importable: groups.filter((g) => g.importable).length } };
}

function csvEscape(value, delimiter = ";") { const text = String(value ?? ""); return /["\r\n]/.test(text) || text.includes(delimiter) ? `"${text.replace(/"/g, '""')}"` : text; }
export function rowsToCsv(headers, rows, delimiter = ";") { return `\uFEFF${[headers, ...rows].map((row) => row.map((value) => csvEscape(value, delimiter)).join(delimiter)).join("\r\n")}`; }
const dateValue = (value) => value || ""; const minorValue = (value) => value === null || value === undefined ? "" : (Number(value) / 100).toFixed(2);
export function projectsToCsv(projects) { const rows = []; for (const p of projects) (p.payments?.length ? p.payments : [null]).forEach((pay, index) => rows.push([p.tkpNumber, p.taxRegion === "RUSSIA" ? "Россия" : "ЕАЭС", p.managerName, p.customerName, p.customerTaxId, p.customerContactPerson, p.customerPhone, p.customerEmail, p.status, p.description, p.salesDirection, p.organizationName, p.probability, p.revisionNumber, dateValue(p.requestReceivedDate), dateValue(p.initialProposalSentDate), dateValue(p.lastProposalRevisionDate), dateValue(p.plannedContractDate), dateValue(p.plannedShipmentDate), dateValue(p.plannedDocumentsCloseDate), p.currency, minorValue(p.exchangeRateHundredths), dateValue(p.exchangeRateDate), dateValue(p.exchangeRateEffectiveDate), minorValue(p.contractAmountNetMinor), minorValue(p.marginBasisPoints), pay?.order ?? index + 1, pay?.title, pay?.comment, dateValue(pay?.plannedDate), pay?.inputMode, minorValue(pay?.percentBasisPoints), minorValue(pay?.amountMinor)])); return rowsToCsv(CSV_FIELDS.map((field) => field[1]), rows); }
export function csvTemplate() { return rowsToCsv(CSV_FIELDS.map((field) => field[1]), []); }
export function financialSummaryToCsv(forecast) { return rowsToCsv(["Месяц", "Количество договоров", "Прогноз договоров, RUB", "Плановая выручка, RUB", "Количество платежей", "Денежный поток, RUB", "Неполные графики"], forecast.months.map((m) => [m.label, m.contractProjectCount, minorValue(m.contractRubMinor), minorValue(m.revenueRubMinor), m.paymentCount, minorValue(m.cashFlowRubMinor), m.incompleteProjectCount])); }
export function downloadText(text, filename, type = "text/csv;charset=utf-8") { const url = URL.createObjectURL(new Blob([text], { type })); const link = document.createElement("a"); link.href = url; link.download = filename; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }

function addSheet(XLSX, workbook, name, rows, widths = []) { const sheet = XLSX.utils.aoa_to_sheet(rows, { cellDates: true }); const ref = sheet["!ref"] ?? "A1:A1"; sheet["!autofilter"] = { ref }; sheet["!cols"] = widths.map((wch) => ({ wch })); const range = XLSX.utils.decode_range(ref); for (let column = range.s.c; column <= range.e.c; column += 1) { const cell = sheet[XLSX.utils.encode_cell({ r: 0, c: column })]; if (cell) cell.s = { font: { bold: true, color: { rgb: "FFFFFF" } }, fill: { fgColor: { rgb: "168B96" } }, alignment: { vertical: "center", wrapText: true } }; } XLSX.utils.book_append_sheet(workbook, sheet, name); return sheet; }
function excelDate(value) { return value ? new Date(`${value}T00:00:00`) : ""; }
function formatColumn(XLSX, sheet, column, format) { const range = XLSX.utils.decode_range(sheet["!ref"]); for (let row = 1; row <= range.e.r; row += 1) { const cell = sheet[XLSX.utils.encode_cell({ r: row, c: column })]; if (cell) cell.z = format; } }
async function addFrozenHeaderRows(buffer) {
  const { unzipSync, zipSync, strFromU8, strToU8 } = await loadZipLibrary();
  const files = unzipSync(new Uint8Array(buffer));
  for (const [path, bytes] of Object.entries(files)) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(path)) continue;
    let xml = strFromU8(bytes);
    if (!xml.includes('state="frozen"')) {
      const view = '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>';
      xml = xml.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/, view);
      if (!xml.includes("<sheetViews>")) xml = xml.replace("<sheetFormatPr", `${view}<sheetFormatPr`);
      files[path] = strToU8(xml);
    }
  }
  return zipSync(files, { level: 6 });
}
export async function exportXlsxWorkbook({ projects, customers, managers, organizations, forecast }) {
  const module = await loadSheetJsLibrary(); const XLSX = module.default ?? module; const workbook = XLSX.utils.book_new(); const projectRows = [["Номер ТКП", "Заказчик", "Руководитель", "Статус", "Описание", "Направление", "Организация", "Вероятность, %", "Валюта", "Курс", "Дата курса, выбрана", "Дата действия курса", "Без НДС", "Без НДС, RUB", "С НДС", "С НДС, RUB", "Маржа, %", "Прибыль", "Прибыль, RUB", "Договор, план", "Закрытие документов, план"]]; projects.forEach((p) => projectRows.push([p.tkpNumber, p.customerName, p.managerName, p.status, p.description, p.salesDirection, p.organizationName, p.probability, p.currency, (p.exchangeRateHundredths ?? 0) / 100, excelDate(p.exchangeRateDate), excelDate(p.exchangeRateEffectiveDate), (p.contractAmountNetMinor ?? 0) / 100, (p.contractAmountNetRubMinor ?? convertToRubMinor(p.contractAmountNetMinor, p.exchangeRateHundredths)) / 100, (p.contractAmountGrossMinor ?? 0) / 100, (p.contractAmountGrossRubMinor ?? 0) / 100, (p.marginBasisPoints ?? 0) / 100, (p.plannedProfitMinor ?? 0) / 100, (p.plannedProfitRubMinor ?? 0) / 100, excelDate(p.plannedContractDate), excelDate(p.plannedDocumentsCloseDate)])); const projectsSheet = addSheet(XLSX, workbook, "Проекты", projectRows, [18,24,22,18,38,20,24,14,10,12,18,18,16,18,16,18,12,16,18,16,20]);
  const paymentRows = [["Номер ТКП", "Заказчик", "Платёж №", "Название", "Комментарий", "Дата, план", "Режим", "Процент, %", "Сумма", "Валюта", "Курс", "Сумма, RUB"]]; projects.forEach((p) => (p.payments ?? []).forEach((pay) => paymentRows.push([p.tkpNumber, p.customerName, pay.order, pay.title, pay.comment, excelDate(pay.plannedDate), pay.inputMode, (pay.percentBasisPoints ?? 0) / 100, (pay.amountMinor ?? 0) / 100, p.currency, (p.exchangeRateHundredths ?? 0) / 100, convertToRubMinor(pay.amountMinor, p.exchangeRateHundredths ?? (p.currency === "RUB" ? 100 : 0)) / 100]))); const paymentsSheet = addSheet(XLSX, workbook, "Платежи", paymentRows, [18,24,10,22,32,15,12,14,16,10,12,18]);
  const financeRows = [["Месяц", "Количество договоров", "Прогноз договоров, RUB", "Плановая выручка, RUB", "Количество платежей", "Денежный поток, RUB", "Неполные графики"], ...forecast.months.map((m) => [m.label, m.contractProjectCount, m.contractRubMinor/100, m.revenueRubMinor/100, m.paymentCount, m.cashFlowRubMinor/100, m.incompleteProjectCount])]; const financeSheet = addSheet(XLSX, workbook, "Финансовая сводка", financeRows, [20,20,24,24,20,22,20]);
  addSheet(XLSX, workbook, "Заказчики", [["Наименование", "ИНН", "Контактное лицо", "Телефон", "Email", "Активен"], ...customers.map((c) => [c.name,c.taxId,c.contactPerson,c.phone,c.email,c.isActive ? "Да" : "Нет"])], [30,16,24,18,28,12]); addSheet(XLSX, workbook, "Руководители", [["ФИО", "Активен"], ...managers.map((m) => [m.name,m.isActive ? "Да" : "Нет"])], [32,12]); addSheet(XLSX, workbook, "Организации", [["Наименование", "Активна"], ...organizations.map((o) => [o.name,o.isActive ? "Да" : "Нет"])], [36,12]);
  formatColumn(XLSX, projectsSheet, 7, "0.00"); [9,12,13,14,15,16,17,18].forEach((column) => formatColumn(XLSX, projectsSheet, column, "#,##0.00")); [10,11,19,20].forEach((column) => formatColumn(XLSX, projectsSheet, column, "yyyy-mm-dd"));
  formatColumn(XLSX, paymentsSheet, 2, "0"); formatColumn(XLSX, paymentsSheet, 5, "yyyy-mm-dd"); [7,8,10,11].forEach((column) => formatColumn(XLSX, paymentsSheet, column, "#,##0.00"));
  [1,4,6].forEach((column) => formatColumn(XLSX, financeSheet, column, "0")); [2,3,5].forEach((column) => formatColumn(XLSX, financeSheet, column, "#,##0.00"));
  const raw = XLSX.write(workbook, { type: "array", bookType: "xlsx", compression: true, cellStyles: true }); const output = await addFrozenHeaderRows(raw); const filename = `tkp-planner-${new Date().toISOString().slice(0,10)}.xlsx`; const url = URL.createObjectURL(new Blob([output], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })); const link = document.createElement("a"); link.href = url; link.download = filename; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); return { sheets: workbook.SheetNames, filename };
}
export function buildPrintReport({ forecast, activeCount, includeDetails = false }) {
  const money = (minor) => new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" }).format((Number(minor) || 0) / 100);
  const safe = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
  const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeStyle: "short" }).format(new Date());
  const details = includeDetails ? `<section class="print-details"><h2>Расшифровка</h2>${["contracts", "revenue", "cashFlow"].map((type) => `<h3>${{ contracts: "Прогноз договоров", revenue: "Плановая выручка", cashFlow: "Денежный поток" }[type]}</h3><table><thead><tr><th>ТКП</th><th>Заказчик</th><th>Описание / платёж</th><th>Дата</th><th>RUB</th></tr></thead><tbody>${forecast.details[type].map((item) => `<tr><td>${safe(item.project.tkpNumber)}</td><td>${safe(item.project.customerName)}</td><td>${safe(type === "cashFlow" ? item.paymentTitle : item.project.description)}</td><td>${safe(item.date)}</td><td>${safe(money(item.rubMinor))}</td></tr>`).join("")}</tbody></table>`).join("")}</section>` : "";
  return `<section class="print-report" id="print-report"><header><h1>Финансовая сводка — Планировщик ТКП</h1><p>Период: ${safe(forecast.range.from)} — ${safe(forecast.range.to)} · Сформировано: ${safe(date)}</p></header><div class="print-kpis"><div><span>Активные проекты</span><strong>${Number(activeCount) || 0}</strong></div><div><span>Прогноз договоров</span><strong>${safe(money(forecast.totals.contractRubMinor))}</strong></div><div><span>Плановая выручка</span><strong>${safe(money(forecast.totals.revenueRubMinor))}</strong></div><div><span>Денежный поток</span><strong>${safe(money(forecast.totals.cashFlowRubMinor))}</strong></div></div><table><thead><tr><th>Месяц</th><th>Договоры</th><th>Прогноз, RUB</th><th>Выручка, RUB</th><th>Платежи</th><th>Поток, RUB</th></tr></thead><tbody>${forecast.months.map((m) => `<tr><td>${safe(m.label)}</td><td>${Number(m.contractProjectCount) || 0}</td><td>${safe(money(m.contractRubMinor))}</td><td>${safe(money(m.revenueRubMinor))}</td><td>${Number(m.paymentCount) || 0}</td><td>${safe(money(m.cashFlowRubMinor))}</td></tr>`).join("")}</tbody></table>${details}</section>`;
}

export const BACKUP_FORMAT = "tkp-planner-backup";
export const BACKUP_SECTIONS = Object.freeze(["projects", "customers", "managers", "organizations", "savedViews", "settings", "meta"]);

function backupKey(section, record) { return section === "settings" || section === "meta" ? record?.key : record?.id; }
function validIsoDateTime(value) { return typeof value === "string" && Number.isFinite(Date.parse(value)); }

export function buildBackupPayload(data, { schemaVersion = 1, exportedAt = new Date().toISOString() } = {}) {
  const payload = { format: BACKUP_FORMAT, schemaVersion, exportedAt };
  for (const section of BACKUP_SECTIONS) payload[section] = structuredClone(Array.isArray(data[section]) ? data[section] : []);
  return payload;
}

export function validateBackupPayload(payload, { schemaVersion = 1 } = {}) {
  const errors = [];
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) errors.push("Файл должен содержать JSON-объект");
  if (payload?.format !== BACKUP_FORMAT) errors.push("Неизвестный формат резервной копии");
  if (payload?.schemaVersion !== schemaVersion) errors.push(`Версия схемы должна быть ${schemaVersion}`);
  if (!validIsoDateTime(payload?.exportedAt)) errors.push("Некорректная дата экспорта");
  for (const section of BACKUP_SECTIONS) {
    const records = payload?.[section];
    if (!Array.isArray(records)) { errors.push(`Отсутствует обязательный раздел «${section}»`); continue; }
    const keys = new Set();
    for (const [index, record] of records.entries()) {
      if (!record || typeof record !== "object" || Array.isArray(record)) { errors.push(`${section}: запись ${index + 1} должна быть объектом`); continue; }
      const key = backupKey(section, record);
      if (typeof key !== "string" || !key.trim()) errors.push(`${section}: у записи ${index + 1} отсутствует ключ`);
      else if (keys.has(key)) errors.push(`${section}: повторяется ключ «${key}»`);
      else keys.add(key);
    }
  }
  if (!errors.length) {
    const customerIds = new Set(payload.customers.map((item) => item.id)); const managerIds = new Set(payload.managers.map((item) => item.id)); const organizationIds = new Set(payload.organizations.map((item) => item.id)); const tkpNumbers = new Set();
    for (const project of payload.projects) {
      if (project.tkpNumber) { if (tkpNumbers.has(project.tkpNumber)) errors.push(`projects: повторяется номер «${project.tkpNumber}»`); tkpNumbers.add(project.tkpNumber); }
      if (project.customerId && !customerIds.has(project.customerId)) errors.push(`projects: не найден заказчик для «${project.tkpNumber || project.id}»`);
      if (project.managerId && !managerIds.has(project.managerId)) errors.push(`projects: не найден руководитель для «${project.tkpNumber || project.id}»`);
      if (project.organizationId && !organizationIds.has(project.organizationId)) errors.push(`projects: не найдена организация для «${project.tkpNumber || project.id}»`);
      if (!Array.isArray(project.payments)) errors.push(`projects: платежи «${project.tkpNumber || project.id}» должны быть массивом`);
      else if (project.payments.length > 12) errors.push(`projects: у «${project.tkpNumber || project.id}» больше 12 платежей`);
    }
  }
  return { ok: errors.length === 0, errors, payload: errors.length ? null : structuredClone(payload), counts: Object.fromEntries(BACKUP_SECTIONS.map((section) => [section, Array.isArray(payload?.[section]) ? payload[section].length : 0])) };
}

export function parseBackupJson(text, options = {}) {
  try { return validateBackupPayload(JSON.parse(String(text ?? "")), options); }
  catch { return { ok: false, errors: ["Файл не является корректным JSON"], payload: null, counts: {} }; }
}

export function backupFilename(date = new Date()) {
  const part = (value) => String(value).padStart(2, "0");
  return `tkp-planner-backup-${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}-${part(date.getHours())}${part(date.getMinutes())}.json`;
}

export function downloadJsonBackup(payload, filename = backupFilename()) {
  downloadText(`${JSON.stringify(payload, null, 2)}\n`, filename, "application/json;charset=utf-8");
  return filename;
}

export function dataExchangeEmptyMarkup() { return `<section class="empty-state"><div class="empty-state-content"><strong>Подготовка обмена данными</strong><p>Загрузка интерфейса импорта и экспорта…</p></div></section>`; }

import {
  CURRENCIES,
  MAX_PAYMENTS,
  PRESET_VIEWS,
  PROJECT_STATUSES,
  PROBABILITIES,
  SALES_DIRECTIONS,
  TAX_REGIONS,
  buildFinancialForecast,
  calculateProjectFinancials,
  createId,
  distributePaymentRemainder,
  formatFixed,
  formatInteger,
  formatMoneyMinor,
  formatRubles,
  getPastPlanWarnings,
  getNextProjectEvent,
  getPeriodLabel,
  getPeriodRange,
  getProjectWarnings,
  getProjectDateWarnings,
  filterAndSortProjects,
  isActiveProject,
  localIsoDate,
  normalizePayment,
  parseFixed,
  paymentScheduleSummary,
  projectStatusTone,
  switchPaymentMode,
  validateFinancialProject,
} from "./calc.js?v=10.5";
import { TIMELINE_EVENT_TYPES, buildTimelineData, timelineMarkup } from "./timeline.js?v=10.5";
import {
  CSV_FIELDS, analyzeCsvImport, autoMapCsvHeaders, buildPrintReport, csvTemplate,
  downloadJsonBackup, downloadText, exportXlsxWorkbook, financialSummaryToCsv, loadChartLibrary,
  parseBackupJson, parseCsvText, projectsToCsv,
} from "./import-export.js?v=10.5";
import {
  CALCULATOR_CURRENCIES,
  CALCULATOR_VAT_RATES,
  calculateDeal,
  fetchCbrRate,
  formatAmountInput,
  netToGrossMinor,
  parseAmountInput,
} from "./calculator.js?v=10.5";

const ICONS_URL = "https://unpkg.com/lucide@1.27.0/dist/umd/lucide.min.js";
const THEME_KEY = "tkp-planner:theme";
const SIDEBAR_KEY = "tkp-planner:sidebar-collapsed";
const PROJECT_TABLE_KEY = "tkp-planner:project-table-v1";
const PERIOD_KEY = "tkp-planner:period-v1";
const TIMELINE_FILTER_KEY = "tkp-planner:timeline-filters-v1";
const DIRECTORY_LABELS = Object.freeze({ customers: "Заказчики", managers: "Руководители", organizations: "Организации" });
const ROUTES = Object.freeze({
  overview: { title: "Обзор", kicker: "Текущий год", heading: "Портфель проектов", description: "Ключевые показатели и ближайшие события." },
  projects: { title: "Проекты", kicker: "Рабочий реестр", heading: "Все проекты", description: "Черновики, текущие проекты и архив." },
  timeline: { title: "Временная шкала", kicker: "Плановые события", heading: "Месячная временная шкала", description: "Проекты по ключевым плановым датам." },
  finance: { title: "Финансовая сводка", kicker: "План по месяцам", heading: "Договоры, выручка и денежный поток", description: "Помесячные финансовые показатели.", icon: "chart-no-axes-combined", emptyTitle: "Финансовая сводка появится на следующем этапе", emptyText: "Реестр уже готов; помесячные прогнозы будут добавлены на этапе 5." },
  "deal-calculator": { title: "Калькулятор сделки", kicker: "Скидка и премия", heading: "Модель экономики сделки", description: "Проверьте маржу, минимальную цену и влияние скидки на премию." },
  directories: { title: "Справочники", kicker: "Основные данные", heading: "Заказчики, руководители и организации", description: "Единые значения для всех проектов." },
  "data-exchange": { title: "Импорт и экспорт", kicker: "Обмен данными", heading: "Импорт, экспорт и печать", description: "Перенос данных и формирование файлов." },
  settings: { title: "Настройки", kicker: "Локальная версия", heading: "Настройки и резервная копия", description: "Параметры локального приложения." },
});

let iconsLoadPromise = null;
let activeRoute = "overview";
let activeDirectory = "customers";
let actions = {};
let drawerDirty = false;
let directorySearchTimer = null;
let projectSearchTimer = null;
let timelineSearchTimer = null;
let financeChartInstance = null;
let dataExchangeState = { fileName: "", parsed: null, mapping: {}, analysis: null, clearEmpty: false, includePrintDetails: false, importResult: null };
let backupRestoreState = { fileName: "", validation: null, safetyCopyDone: false };
let shellOptions = { applicationState: null, forceOnboarding: false, forceBackupReminder: false };
const paymentStates = new WeakMap();
const PROJECT_COLUMNS = Object.freeze([
  ["tkpNumber", "Номер ТКП", 210], ["customerName", "Заказчик", 190], ["managerName", "Руководитель", 180], ["status", "Статус", 150],
  ["description", "Описание", 260], ["salesDirection", "Направление", 160], ["organizationName", "Организация", 180], ["probability", "Вероятность", 120],
  ["currency", "Валюта", 90], ["contractAmountNetMinor", "Без НДС", 150], ["contractAmountGrossMinor", "С НДС", 150], ["marginBasisPoints", "Маржа", 100],
  ["plannedProfitMinor", "Прибыль", 150], ["plannedContractDate", "Договор, план", 140], ["plannedDocumentsCloseDate", "Закрытие, план", 145],
  ["nextPaymentDate", "Ближайший платёж", 155], ["updatedAt", "Обновлено", 140],
]);
const DEFAULT_VISIBLE_COLUMNS = Object.freeze(["tkpNumber", "customerName", "managerName", "status", "probability", "contractAmountNetMinor", "plannedContractDate", "nextEventDate", "warnings"]);
const EXTRA_COLUMNS = Object.freeze([["nextEventDate", "Ближайшее событие", 190], ["warnings", "Внимание", 130]]);
const ALL_PROJECT_COLUMNS = Object.freeze([...PROJECT_COLUMNS, ...EXTRA_COLUMNS]);
const PRESET_LABELS = Object.freeze({ active: "Все активные", "contracts-month": "Договоры месяца", attention: "Требуют внимания", "payments-month": "Платежи месяца", drafts: "Черновики", archive: "Архив" });
const defaultFilters = () => ({ managerId: "", customerId: "", statuses: [], salesDirection: "", organizationId: "", probability: "", currency: "", contractFrom: "", contractTo: "", documentsFrom: "", documentsTo: "", hasEvents: false, eventFrom: "", eventTo: "", hasWarnings: false, incompletePayments: false, includeDrafts: false, includeArchived: false });
let projectWorkspace = loadProjectWorkspace();
let periodWorkspace = loadPeriodWorkspace();
let timelineFilters = loadTimelineFilters();

function loadProjectWorkspace() {
  const defaults = { preset: "active", query: "", filters: defaultFilters(), sort: { field: "updatedAt", direction: "desc" }, visibleColumns: [...DEFAULT_VISIBLE_COLUMNS], columnOrder: ALL_PROJECT_COLUMNS.map(([key]) => key), pinnedCount: 1, page: 1, pageSize: 50, filtersOpen: false, columnsOpen: false, activeSavedViewId: "", compactFont: false };
  try { const saved = JSON.parse(localStorage.getItem(PROJECT_TABLE_KEY) || "null"); return saved ? { ...defaults, ...saved, filters: { ...defaults.filters, ...saved.filters } } : defaults; }
  catch { return defaults; }
}
function persistProjectWorkspace() { localStorage.setItem(PROJECT_TABLE_KEY, JSON.stringify(projectWorkspace)); }
function loadPeriodWorkspace() { try { return { mode: "year", customFrom: "", customTo: "", ...JSON.parse(localStorage.getItem(PERIOD_KEY) || "null") }; } catch { return { mode: "year", customFrom: "", customTo: "" }; } }
function persistPeriodWorkspace() { localStorage.setItem(PERIOD_KEY, JSON.stringify(periodWorkspace)); }
function currentPeriod() { return getPeriodRange(periodWorkspace.mode, localIsoDate(), periodWorkspace.customFrom, periodWorkspace.customTo); }
function loadTimelineFilters() { try { return { managerId: "", status: "", salesDirection: "", query: "", ...JSON.parse(localStorage.getItem(TIMELINE_FILTER_KEY) || "null") }; } catch { return { managerId: "", status: "", salesDirection: "", query: "" }; } }
function persistTimelineFilters() { localStorage.setItem(TIMELINE_FILTER_KEY, JSON.stringify(timelineFilters)); }
function collectClientPreferences() { return { theme: currentTheme(), sidebarCollapsed: localStorage.getItem(SIDEBAR_KEY) === "true", projectWorkspace: structuredClone(projectWorkspace), periodWorkspace: structuredClone(periodWorkspace), timelineFilters: structuredClone(timelineFilters) }; }
async function applyClientPreferences(preferences) { if (!preferences || typeof preferences !== "object") return; if (preferences.theme) await applyTheme(preferences.theme); if (typeof preferences.sidebarCollapsed === "boolean") localStorage.setItem(SIDEBAR_KEY, String(preferences.sidebarCollapsed)); if (preferences.projectWorkspace) localStorage.setItem(PROJECT_TABLE_KEY, JSON.stringify(preferences.projectWorkspace)); if (preferences.periodWorkspace) localStorage.setItem(PERIOD_KEY, JSON.stringify(preferences.periodWorkspace)); if (preferences.timelineFilters) localStorage.setItem(TIMELINE_FILTER_KEY, JSON.stringify(preferences.timelineFilters)); }
const formatRubMinor = (value) => formatRubles((Number(value) || 0) / 100);

const escapeHtml = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
const formatDate = (value) => value ? new Intl.DateTimeFormat("ru-RU").format(new Date(`${value}T00:00:00`)) : "—";

function loadIconsScript() {
  if (window.lucide?.createIcons) return Promise.resolve(window.lucide);
  if (iconsLoadPromise) return iconsLoadPromise;
  iconsLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URLSearchParams(window.location.search).get("fail") === "lucide" ? "./__missing-lucide.js" : ICONS_URL;
    script.async = true;
    script.dataset.vendor = "lucide";
    script.addEventListener("load", () => resolve(window.lucide));
    script.addEventListener("error", () => reject(new Error("Не удалось загрузить библиотеку иконок")));
    document.head.append(script);
  });
  return iconsLoadPromise;
}

export async function refreshIcons() {
  try { (await loadIconsScript())?.createIcons?.({ attrs: { "aria-hidden": "true" } }); return true; }
  catch { document.documentElement.classList.add("icons-fallback"); return false; }
}

function icon(name) { return `<i data-lucide="${name}" aria-hidden="true"></i><span class="fallback-icon" aria-hidden="true">·</span>`; }
function inlineEmpty(name, title, text, button = "") {
  return `<div class="empty-inline"><div class="empty-icon">${icon(name)}</div><strong>${title}</strong><p>${text}</p>${button}</div>`;
}

async function loadProjectContext() {
  const [current, archived, customers, managers, organizations, savedViews] = await Promise.all([actions.listProjects({ archived: false }), actions.listProjects({ archived: true }), actions.listDirectory("customers"), actions.listDirectory("managers"), actions.listDirectory("organizations"), actions.listSavedViews()]);
  const customerMap = new Map(customers.map((item) => [item.id, item])); const managerMap = new Map(managers.map((item) => [item.id, item])); const organizationMap = new Map(organizations.map((item) => [item.id, item])); const today = localIsoDate();
  const projects = [...current, ...archived].map((project) => {
    const customer = customerMap.get(project.customerId); const manager = managerMap.get(project.managerId); const organization = organizationMap.get(project.organizationId);
    const warnings = getProjectWarnings(project, today); const nextEvent = getNextProjectEvent(project, today);
    const nextPayment = [...(project.payments ?? [])].filter((payment) => payment.plannedDate).sort((a, b) => a.plannedDate.localeCompare(b.plannedDate))[0] ?? null;
    return { ...project, customerName: customer?.name ?? "", customerTaxId: customer?.taxId ?? "", customerContactPerson: customer?.contactPerson ?? "", customerPhone: customer?.phone ?? "", customerEmail: customer?.email ?? "", managerName: manager?.name ?? "", organizationName: organization?.name ?? "", nextEvent, nextEventDate: nextEvent?.date ?? "", nextPayment, nextPaymentDate: nextPayment?.plannedDate ?? "", warnings, warningCount: warnings.length, searchText: [project.tkpNumber, customer?.name, customer?.taxId, project.description, organization?.name, manager?.name].filter(Boolean).join(" ") };
  });
  const warningCount = projects.reduce((sum, project) => sum + project.warnings.length, 0); updateNotificationBadge(warningCount);
  return { projects, customers, managers, organizations, savedViews, today, warningCount };
}

function updateNotificationBadge(count) {
  const button = document.querySelector(".notification-button"); const badge = button?.querySelector(".notification-badge");
  if (!button || !badge) return; button.disabled = false; button.setAttribute("aria-label", `Уведомления: ${count}`); badge.textContent = count > 99 ? "99+" : String(count); badge.hidden = count === 0;
}

function eventStateLabel(event) {
  if (!event) return "—";
  const labels = { OVERDUE: "Просрочено", TODAY: "Сегодня", SOON: "Скоро", NORMAL: formatDate(event.date) };
  return `${event.label} · ${labels[event.state]}`;
}

function periodMarkup() {
  const range = currentPeriod(); const labels = { month: "Текущий месяц", quarter: "Квартал", year: "Текущий год", "next-year": "Следующий год", custom: "Свой период" };
  return `<section class="period-toolbar"><div><span>Период планирования</span><strong>${escapeHtml(getPeriodLabel(range))}</strong></div><div class="period-presets">${Object.entries(labels).map(([mode, label]) => `<button class="period-chip ${periodWorkspace.mode === mode ? "is-active" : ""}" data-period-mode="${mode}" type="button">${label}</button>`).join("")}</div>${periodWorkspace.mode === "custom" ? `<div class="period-custom"><label>С даты<input data-period-custom="from" type="date" value="${periodWorkspace.customFrom}"></label><label>По дату<input data-period-custom="to" type="date" value="${periodWorkspace.customTo}"></label></div>` : ""}</section>`;
}

function financialCardsMarkup(activeCount, forecast) {
  const cards = [
    ["active", "briefcase-business", "Активные проекты", formatInteger(activeCount), "Все проекты в работе"],
    ["contracts", "file-signature", "Прогноз договоров", formatRubMinor(forecast.totals.contractRubMinor), `${forecast.totals.contractProjectCount} проектов`],
    ["revenue", "landmark", "Плановая выручка", formatRubMinor(forecast.totals.revenueRubMinor), "Без НДС"],
    ["cashFlow", "wallet-cards", "Денежный поток", formatRubMinor(forecast.totals.cashFlowRubMinor), `${forecast.totals.paymentCount} платежей с НДС`],
  ];
  return `<section class="metric-grid" aria-label="Ключевые показатели">${cards.map(([type, name, label, value, note]) => `<button class="metric-card metric-button" data-financial-detail="${type}" type="button"><div class="metric-label"><span>${label}</span><span class="metric-icon">${icon(name)}</span></div><strong class="metric-value">${value}</strong><span class="metric-note">${note}</span></button>`).join("")}</section>`;
}

function miniFinancialSummaryMarkup(forecast) {
  const meaningful = forecast.months.filter((month) => month.contractRubMinor || month.revenueRubMinor || month.cashFlowRubMinor); const months = (meaningful.length ? meaningful : forecast.months).slice(0, 6);
  if (!months.length) return inlineEmpty("chart-no-axes-combined", "Нет месяцев в периоде", "Выберите корректный диапазон дат.");
  return `<div class="mini-finance-table"><div class="mini-finance-head"><span>Месяц</span><span>Договоры</span><span>Выручка</span><span>Поток</span></div>${months.map((month) => `<button data-financial-month="${month.key}" type="button"><strong>${escapeHtml(month.label)}</strong><span>${formatRubMinor(month.contractRubMinor)}</span><span>${formatRubMinor(month.revenueRubMinor)}</span><span>${formatRubMinor(month.cashFlowRubMinor)}</span></button>`).join("")}</div>`;
}

async function overviewMarkup() {
  const context = await loadProjectContext(); const active = context.projects.filter(isActiveProject); const attention = context.projects.filter((project) => project.warnings.length).sort((a, b) => b.warningCount - a.warningCount).slice(0, 6); const forecast = buildFinancialForecast(context.projects, currentPeriod());
  const activeRows = active.slice(0, 8).map((project) => `<button class="overview-project-row" data-edit-project="${project.id}" type="button"><span><strong>${escapeHtml(project.tkpNumber)}</strong><small>${escapeHtml(project.customerName || "Заказчик не указан")}</small></span><span class="overview-description">${escapeHtml(project.description)}<small>${escapeHtml(project.managerName)}</small></span><span class="status-badge" data-tone="${projectStatusTone(project.status)}">${escapeHtml(project.status)}</span><span>${project.probability}%</span><span class="overview-amount">${formatMoneyMinor(project.contractAmountNetMinor, project.currency)}</span><span>${formatDate(project.plannedContractDate)}<small>Договор, план</small></span>${project.warningCount ? `<span class="warning-count">${project.warningCount}</span>` : ""}</button>`).join("");
  const attentionRows = attention.map((project) => `<button class="attention-row" data-edit-project="${project.id}" type="button"><span class="attention-icon" data-level="${project.warnings.some((item) => item.level === "danger") ? "danger" : "warning"}">${icon("triangle-alert")}</span><span><strong>${escapeHtml(project.tkpNumber || "Черновик без номера")}</strong><small>${escapeHtml(project.warnings[0].label)}</small></span><b>${project.warningCount}</b></button>`).join("");
  return `${periodMarkup()}${financialCardsMarkup(active.length, forecast)}
    <section class="dashboard-grid"><article class="panel panel-wide"><header class="panel-header"><h3>Активные проекты</h3><span>${active.length} проектов</span></header><div class="panel-body overview-projects">${activeRows || inlineEmpty("folder-open", "Активных проектов нет", "Создайте и завершите карточку проекта.")}</div></article><article class="panel"><header class="panel-header"><h3>Финансы по месяцам</h3><button class="text-button" data-route-link="finance" type="button">Открыть сводку</button></header><div class="panel-body mini-finance-body">${miniFinancialSummaryMarkup(forecast)}</div></article><article class="panel" id="attention-panel"><header class="panel-header"><h3>Требует внимания</h3><span>${context.warningCount} уведомлений</span></header><div class="panel-body attention-list">${attentionRows || inlineEmpty("circle-check-big", "Всё спокойно", "Нет просроченных сроков и незавершённых данных.")}</div></article></section>`;
}

function financeMonthTable(forecast) {
  if (!forecast.months.length) return inlineEmpty("calendar-x", "Период не выбран", "Укажите корректные даты периода.");
  const rows = forecast.months.map((month) => `<tr><td><strong>${escapeHtml(month.label)}</strong></td><td><button class="table-value" data-financial-detail="contracts" data-financial-month="${month.key}" type="button">${month.contractProjectCount} · ${formatRubMinor(month.contractRubMinor)}</button></td><td><button class="table-value" data-financial-detail="revenue" data-financial-month="${month.key}" type="button">${formatRubMinor(month.revenueRubMinor)}</button></td><td><button class="table-value" data-financial-detail="cashFlow" data-financial-month="${month.key}" type="button">${formatRubMinor(month.cashFlowRubMinor)}<small>${month.paymentCount} платежей</small></button></td><td>${month.incompleteProjectCount ? `<span class="finance-warning">${icon("triangle-alert")} ${month.incompleteProjectCount}</span>` : "—"}</td></tr>`).join("");
  return `<div class="table-scroll"><table class="data-table finance-table"><thead><tr><th>Месяц</th><th>Прогноз договоров</th><th>Плановая выручка</th><th>Денежный поток</th><th>Неполный график</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><th>Итого</th><th>${forecast.totals.contractProjectCount} · ${formatRubMinor(forecast.totals.contractRubMinor)}</th><th>${formatRubMinor(forecast.totals.revenueRubMinor)}</th><th>${formatRubMinor(forecast.totals.cashFlowRubMinor)}</th><th>${forecast.totals.incompleteProjectCount || "—"}</th></tr></tfoot></table></div>`;
}

async function financialSummaryMarkup() {
  const context = await loadProjectContext(); const active = context.projects.filter(isActiveProject); const forecast = buildFinancialForecast(context.projects, currentPeriod());
  return `${periodMarkup()}${financialCardsMarkup(active.length, forecast)}<section class="finance-layout"><article class="panel finance-chart-panel"><header class="panel-header"><div><h3>Динамика по месяцам</h3><span>Все суммы в рублях</span></div></header><div class="finance-chart-wrap"><canvas id="finance-chart" aria-label="Помесячная финансовая сводка"></canvas><div id="finance-chart-fallback" hidden>${financeMonthTable(forecast)}</div></div></article><article class="panel finance-month-panel"><header class="panel-header"><div><h3>Помесячная сводка</h3><span>Нажмите сумму для расшифровки</span></div></header>${financeMonthTable(forecast)}</article></section>`;
}

function calculatorDefaults(project = null) {
  const currency = CALCULATOR_CURRENCIES.includes(project?.currency) ? project.currency : "RUB";
  const salesVatBasisPoints = project?.taxRegion === "EAEU" ? 0 : 2200;
  const financials = project ? calculateProjectFinancials(project) : null;
  const baseGrossMinor = financials?.contractAmountGrossMinor ?? 0;
  const impliedCostNetMinor = project?.marginBasisPoints !== null && project?.marginBasisPoints !== undefined
    ? Math.max(0, (financials?.contractAmountNetMinor ?? 0) - (financials?.plannedProfitMinor ?? 0))
    : 0;
  return {
    currency,
    exchangeRateTenThousandths: currency === "RUB" ? 10000 : (Number(project?.exchangeRateHundredths) || 0) * 100,
    rateDate: localIsoDate(),
    baseGrossMinor,
    costGrossMinor: netToGrossMinor(impliedCostNetMinor, salesVatBasisPoints),
    deliveryGrossMinor: 0,
    installationGrossMinor: 0,
    foreignTradeBasisPoints: 0,
    salesVatBasisPoints,
    costVatBasisPoints: salesVatBasisPoints,
    minMarginBasisPoints: 2600,
    discountBasisPoints: 0,
    projectLabel: project?.tkpNumber || project?.description || "",
    hasImpliedCost: impliedCostNetMinor > 0,
  };
}

function calculatorAmountValue(minor) {
  return minor ? formatAmountInput(formatFixed(minor).replace(".", ",")) : "";
}

function calculatorPercentValue(basisPoints) {
  return formatFixed(basisPoints).replace(".", ",");
}

function vatOptions(selected) {
  return CALCULATOR_VAT_RATES.map((rate) => {
    const value = rate * 100;
    return `<option value="${value}" ${value === Number(selected) ? "selected" : ""}>${rate}%</option>`;
  }).join("");
}

function currencyDisplayName(currency) {
  return { RUB: "Российский рубль", USD: "Доллар США", EUR: "Евро", CNY: "Китайский юань" }[currency] ?? currency;
}

function dealCalculatorMarkup(project = null) {
  const state = calculatorDefaults(project);
  const source = state.projectLabel
    ? `<div class="calculator-source">${icon("briefcase-business")}<div><strong>Данные из ${escapeHtml(state.projectLabel)}</strong><span>Цена, валюта и НДС перенесены из карточки.${state.hasImpliedCost ? " Себестоимость рассчитана из плановой маржи проекта." : " Себестоимость укажите вручную."}</span></div></div>`
    : "";
  return `<section class="deal-calculator"><header class="calculator-module-header"><span>${icon("calculator")}</span><div><h2>Калькулятор сделки: Скидка и Премия</h2><p>Все вводимые суммы должны включать НДС.</p></div></header>${source}<form class="calculator-layout" data-deal-calculator-form novalidate>
    <div class="calculator-input-column"><article class="calculator-card calculator-input-card"><header class="calculator-section-heading"><h3>Ввод данных</h3></header>
      <div class="calculator-field-grid three-columns"><label class="form-field"><span>Валюта</span><select name="currency">${CALCULATOR_CURRENCIES.map((currency) => `<option ${currency === state.currency ? "selected" : ""}>${currency}</option>`).join("")}</select></label><label class="form-field"><span>Дата курса</span><input name="rateDate" type="date" max="${localIsoDate()}" value="${state.rateDate}"></label><label class="form-field"><span>Курс к RUB</span><div class="input-suffix"><input name="exchangeRate" inputmode="decimal" value="${escapeHtml(formatFixed(state.exchangeRateTenThousandths, 4).replace(".", ","))}" ${state.currency === "RUB" ? "readonly" : ""}><span>RUB</span></div></label></div>
      <div class="calculator-rate-row"><span data-calculator-rate-status>${state.currency === "RUB" ? "Для рубля курс равен 1,0000" : state.exchangeRateTenThousandths ? "Используется курс из карточки проекта" : "Введите курс вручную или загрузите курс ЦБ"}</span><button class="text-button" data-load-cbr-rate type="button" ${state.currency === "RUB" ? "disabled" : ""}>${icon("refresh-cw")}Получить курс ЦБ</button></div>
      <div class="calculator-divider"></div><div class="calculator-field-grid two-columns"><label class="form-field"><span>Базовая цена с НДС</span><div class="input-suffix"><input class="amount-input" name="baseGross" inputmode="decimal" value="${calculatorAmountValue(state.baseGrossMinor)}" placeholder="0,00"><span data-calculator-currency>${state.currency}</span></div></label><label class="form-field"><span>НДС выручки</span><select name="salesVat">${vatOptions(state.salesVatBasisPoints)}</select></label><label class="form-field"><span>Себестоимость оборудования с НДС</span><div class="input-suffix"><input class="amount-input" name="costGross" inputmode="decimal" value="${calculatorAmountValue(state.costGrossMinor)}" placeholder="0,00"><span data-calculator-currency>${state.currency}</span></div></label><label class="form-field"><span>НДС затрат</span><select name="costVat">${vatOptions(state.costVatBasisPoints)}</select></label></div>
      <div class="calculator-field-grid cost-extras-grid"><label class="form-field"><span>ВЭД</span><div class="input-suffix"><input name="foreignTradePercent" inputmode="decimal" value="${calculatorPercentValue(state.foreignTradeBasisPoints)}"><span>%</span></div></label><label class="form-field"><span>Доставка</span><div class="input-suffix"><input class="amount-input" name="deliveryGross" inputmode="decimal" value="${calculatorAmountValue(state.deliveryGrossMinor)}" placeholder="0,00"><span data-calculator-currency>${state.currency}</span></div></label><label class="form-field"><span>Монтаж</span><div class="input-suffix"><input class="amount-input" name="installationGross" inputmode="decimal" value="${calculatorAmountValue(state.installationGrossMinor)}" placeholder="0,00"><span data-calculator-currency>${state.currency}</span></div></label></div>
      <p class="calculator-cost-note">ВЭД считается от стоимости оборудования без НДС. Доставка и монтаж очищаются по ставке НДС затрат.</p>
      <div class="calculator-decision-row"><div class="calculator-margin-box"><label class="form-field calculator-margin-field"><span>Минимальная маржа</span><div class="input-suffix"><input name="minMarginPercent" inputmode="decimal" value="${calculatorPercentValue(state.minMarginBasisPoints)}"><span>%</span></div></label></div><div class="calculator-discount-box"><label class="form-field"><span>Предполагаемая скидка клиенту</span><div class="input-suffix"><input name="discountPercent" inputmode="decimal" value="${calculatorPercentValue(state.discountBasisPoints)}"><span>%</span></div></label></div></div>
      <details class="calculator-formula calculator-formula-input"><summary>Как считается минимальная цена? (Формула)${icon("chevron-down")}</summary><div class="calculator-formula-body"><p>Все расчёты маржинальности ведутся <strong>без учёта НДС</strong>. Логика расчёта следующая:</p><div class="calculator-formula-step">1. ЗатратыБезНДС = (Себестоимость × (1 + %ВЭД) + Доставка + Монтаж) ÷ (1 + НДС_Затрат)</div><p>Маржа — это доля прибыли в выручке. Формула маржи:</p><div class="calculator-formula-equation">Маржа = (ВыручкаБезНДС − ЗатратыБезНДС) ÷ ВыручкаБезНДС</div><p>Исходя из этой формулы, чтобы найти необходимую выручку при известной целевой марже, преобразуем уравнение:</p><div class="calculator-formula-step is-accent">2. МинВыручкаБезНДС = ЗатратыБезНДС ÷ (1 − МинМаржа%)</div><p>Чтобы получить цену, которую нужно выставить клиенту, начисляем НДС продаж на минимальную выручку:</p><div class="calculator-formula-step is-success">3. МинДопустимаяЦена_с_НДС = МинВыручкаБезНДС × (1 + НДС_Выручки)</div></div></details>
      <button class="primary-button calculator-submit" data-calculate-deal type="button">${icon("calculator")}Рассчитать показатели</button>
    </article></div>
    <div class="calculator-result-column" aria-live="polite"><h3 class="calculator-results-title">Результаты анализа</h3><article class="calculator-boundary-card"><header>Граничные условия <span data-calculator-min-margin-label></span></header><div><section><span>Минимально допустимая цена</span><strong data-calculator-result="minimum-gross">—</strong><small>с НДС</small></section><section><span>Максимальная скидка</span><strong data-calculator-result="maximum-discount">—</strong><small data-calculator-result="maximum-discount-amount">—</small></section></div></article>
      <div class="calculator-scenario-grid"><article class="calculator-scenario before"><header>${icon("circle-dot")}До скидки</header><div class="calculator-money-metric"><div><span>Выручка без НДС</span><small data-calculator-result="revenue-before-rub" data-currency-finance-rub hidden></small></div><strong data-calculator-result="revenue-before">—</strong></div><div class="calculator-money-metric"><div><span>Прибыль</span><small data-calculator-result="profit-before-rub" data-currency-finance-rub hidden></small></div><strong data-calculator-result="profit-before">—</strong></div><div><span>Маржинальность</span><strong data-calculator-result="margin-before">—</strong></div><div><span>Премия, ставка</span><strong data-calculator-result="bonus-rate-before">—</strong></div><footer><div><span>Сумма премии</span><small data-calculator-result="bonus-before-rub" data-currency-bonus-rub hidden></small></div><strong data-calculator-result="bonus-before">—</strong></footer></article><article class="calculator-scenario after"><header>${icon("star")}<span data-calculator-discount-label>Со скидкой</span></header><div class="calculator-money-metric"><div><span>Выручка без НДС</span><small data-calculator-result="revenue-after-rub" data-currency-finance-rub hidden></small></div><strong data-calculator-result="revenue-after">—</strong></div><div class="calculator-money-metric"><div><span>Прибыль</span><small data-calculator-result="profit-after-rub" data-currency-finance-rub hidden></small></div><strong data-calculator-result="profit-after">—</strong></div><div><span>Маржинальность</span><strong data-calculator-result="margin-after">—</strong></div><div><span>Премия, ставка</span><strong data-calculator-result="bonus-rate-after">—</strong></div><footer><div><span>Сумма премии</span><small data-calculator-result="bonus-after-rub" data-currency-bonus-rub hidden></small></div><strong data-calculator-result="bonus-after">—</strong></footer></article></div>
      <div class="calculator-loss-grid"><div class="calculator-loss-card calculator-lost-profit" data-calculator-lost-profit hidden>${icon("trending-down")}<div><span>Упущенная прибыль из-за скидки</span><strong data-calculator-result="lost-profit">—</strong><b data-calculator-result="lost-profit-rub" data-currency-loss-rub hidden></b></div></div><div class="calculator-loss-card calculator-lost-bonus" data-calculator-lost-bonus hidden>${icon("trending-down")}<div><span>Упущенная премия из-за скидки</span><strong data-calculator-result="lost-bonus">—</strong><b data-calculator-result="lost-bonus-rub" data-currency-loss-rub hidden></b></div></div></div>
      <div class="calculator-floor-status" data-calculator-floor-status></div>
      <details class="calculator-formula calculator-bonus-accordion"><summary>Справка по расчёту премии${icon("chevron-down")}</summary><div class="calculator-bonus-help-body"><span>Премия считается от суммы без НДС:</span><ul><li>1,5% при марже от 40%</li><li>1,0% при марже от 26% до 39,99%</li><li>0,5% при марже от 16% до 25,99%</li><li>0,3% при марже менее 16%</li></ul></div></details>
    </div>
  </form></section>`;
}

function calculatorFormState(form) {
  return {
    currency: form.elements.currency.value,
    exchangeRateTenThousandths: parseFixed(form.elements.exchangeRate.value, 4) ?? 0,
    baseGrossMinor: parseAmountInput(form.elements.baseGross.value) ?? 0,
    costGrossMinor: parseAmountInput(form.elements.costGross.value) ?? 0,
    deliveryGrossMinor: parseAmountInput(form.elements.deliveryGross.value) ?? 0,
    installationGrossMinor: parseAmountInput(form.elements.installationGross.value) ?? 0,
    foreignTradeBasisPoints: Math.max(0, parseFixed(form.elements.foreignTradePercent.value) ?? 0),
    salesVatBasisPoints: Number(form.elements.salesVat.value),
    costVatBasisPoints: Number(form.elements.costVat.value),
    discountBasisPoints: Math.min(10000, Math.max(0, parseFixed(form.elements.discountPercent.value) ?? 0)),
    minMarginBasisPoints: Math.min(9999, Math.max(0, parseFixed(form.elements.minMarginPercent.value) ?? 0)),
  };
}

function formatCalculatorPercent(basisPoints) {
  return basisPoints === null ? "—" : `${formatFixed(basisPoints).replace(".", ",")}%`;
}

function setCalculatorResult(form, key, value) {
  const element = form.querySelector(`[data-calculator-result="${key}"]`);
  if (element) element.textContent = value;
}

function renderDealCalculator(form) {
  const result = calculateDeal(calculatorFormState(form));
  form.querySelectorAll("[data-calculator-currency]").forEach((element) => { element.textContent = result.currency; });
  setCalculatorResult(form, "margin-after", formatCalculatorPercent(result.marginAfterBasisPoints));
  setCalculatorResult(form, "revenue-after", formatMoneyMinor(result.discountedNetMinor, result.currency));
  setCalculatorResult(form, "profit-after", formatMoneyMinor(result.profitAfterMinor, result.currency));
  setCalculatorResult(form, "bonus-after", formatMoneyMinor(result.bonusAfterMinor, result.currency));
  setCalculatorResult(form, "bonus-rate-after", formatCalculatorPercent(result.bonusRateAfterBasisPoints));
  setCalculatorResult(form, "minimum-gross", formatMoneyMinor(result.minimumGrossMinor, result.currency));
  setCalculatorResult(form, "maximum-discount", formatCalculatorPercent(result.maximumDiscountBasisPoints));
  setCalculatorResult(form, "maximum-discount-amount", formatMoneyMinor(result.maximumDiscountMinor, result.currency));
  setCalculatorResult(form, "margin-before", formatCalculatorPercent(result.marginBeforeBasisPoints));
  setCalculatorResult(form, "revenue-before", formatMoneyMinor(result.baseNetMinor, result.currency));
  setCalculatorResult(form, "profit-before", formatMoneyMinor(result.profitBeforeMinor, result.currency));
  setCalculatorResult(form, "bonus-rate-before", formatCalculatorPercent(result.bonusRateBeforeBasisPoints));
  setCalculatorResult(form, "bonus-before", formatMoneyMinor(result.bonusBeforeMinor, result.currency));
  form.querySelector("[data-calculator-min-margin-label]").textContent = `(по мин. марже ${formatCalculatorPercent(result.minMarginBasisPoints)})`;
  form.querySelector("[data-calculator-discount-label]").textContent = `Со скидкой (${formatCalculatorPercent(result.discountBasisPoints)})`;
  const foreignCurrency = result.currency !== "RUB";
  const hasRate = result.currency === "RUB" || result.exchangeRateTenThousandths > 0;
  form.querySelectorAll("[data-currency-bonus-rub]").forEach((element) => { element.hidden = !foreignCurrency; });
  form.querySelectorAll("[data-currency-finance-rub]").forEach((element) => { element.hidden = !foreignCurrency; });
  form.querySelectorAll("[data-currency-loss-rub]").forEach((element) => { element.hidden = !foreignCurrency; });
  setCalculatorResult(form, "revenue-before-rub", hasRate ? formatMoneyMinor(result.baseNetRubMinor, "RUB") : "Укажите курс");
  setCalculatorResult(form, "profit-before-rub", hasRate ? formatMoneyMinor(result.profitBeforeRubMinor, "RUB") : "Укажите курс");
  setCalculatorResult(form, "revenue-after-rub", hasRate ? formatMoneyMinor(result.discountedNetRubMinor, "RUB") : "Укажите курс");
  setCalculatorResult(form, "profit-after-rub", hasRate ? formatMoneyMinor(result.profitAfterRubMinor, "RUB") : "Укажите курс");
  setCalculatorResult(form, "bonus-before-rub", hasRate ? `${formatMoneyMinor(result.bonusBeforeRubMinor, "RUB")} в рублях` : "Укажите курс");
  setCalculatorResult(form, "bonus-after-rub", hasRate ? `${formatMoneyMinor(result.bonusAfterRubMinor, "RUB")} в рублях` : "Укажите курс");
  setCalculatorResult(form, "lost-profit", formatMoneyMinor(result.lostProfitMinor, result.currency));
  setCalculatorResult(form, "lost-profit-rub", hasRate ? formatMoneyMinor(result.lostProfitRubMinor, "RUB") : "Укажите курс");
  setCalculatorResult(form, "lost-bonus-rub", hasRate ? formatMoneyMinor(result.lostBonusRubMinor, "RUB") : "Укажите курс");
  const floor = form.querySelector("[data-calculator-floor-status]");
  const hasInputs = result.baseGrossMinor > 0 && result.costGrossMinor > 0;
  floor.dataset.tone = !hasInputs ? "neutral" : result.priceMeetsMinimum ? "success" : "danger";
  floor.innerHTML = !hasInputs ? `${icon("info")}<div><strong>Введите данные сделки</strong><span>Укажите базовую цену и себестоимость оборудования.</span></div>` : result.priceMeetsMinimum ? `${icon("circle-check-big")}<div><strong>Отличная сделка!</strong><span>Предлагаемая скидка находится в рамках допустимой маржи.</span></div>` : `${icon("triangle-alert")}<div><strong>Требуется согласование</strong><span>Цена после скидки ниже минимально допустимой.</span></div>`;
  form.querySelector("[data-calculator-lost-profit]").hidden = result.lostProfitMinor <= 0;
  form.querySelector("[data-calculator-lost-bonus]").hidden = result.lostBonusMinor <= 0;
  setCalculatorResult(form, "lost-bonus", formatMoneyMinor(result.lostBonusMinor, result.currency));
  refreshIcons();
  return result;
}

function syncCalculatorCurrency(form, { clearForeignRate = false } = {}) {
  const currency = form.elements.currency.value;
  const rate = form.elements.exchangeRate;
  const button = form.querySelector("[data-load-cbr-rate]");
  if (currency === "RUB") { rate.value = "1,0000"; rate.readOnly = true; button.disabled = true; form.querySelector("[data-calculator-rate-status]").textContent = "Для рубля курс равен 1,0000"; }
  else { rate.readOnly = false; button.disabled = false; if (clearForeignRate) rate.value = ""; }
}

async function loadCalculatorRate(form) {
  const currency = form.elements.currency.value;
  if (currency === "RUB") return;
  const button = form.querySelector("[data-load-cbr-rate]"); const status = form.querySelector("[data-calculator-rate-status]");
  button.disabled = true; status.textContent = "Загружаем курс ЦБ…";
  try {
    const result = await fetchCbrRate(currency, form.elements.rateDate.value || localIsoDate());
    form.elements.exchangeRate.value = formatFixed(result.rateTenThousandths, 4).replace(".", ",");
    status.textContent = result.isFallback
      ? `На ${formatDate(result.requestedDate)} новый курс не устанавливался. Используется курс, действующий с ${formatDate(result.effectiveDate)}.`
      : `Курс ЦБ на ${formatDate(result.effectiveDate)} загружен`;
    renderDealCalculator(form);
  } catch (error) {
    status.textContent = `${error.message}. Курс можно ввести вручную.`;
  } finally { button.disabled = false; }
}

function bindDealCalculator(form) {
  if (!form || form.dataset.bound === "true") return;
  form.dataset.bound = "true";
  form.addEventListener("input", (event) => {
    if (event.target.classList.contains("amount-input")) { event.target.value = formatAmountInput(event.target.value); event.target.setSelectionRange(event.target.value.length, event.target.value.length); }
    renderDealCalculator(form);
  });
  form.addEventListener("change", async (event) => {
    if (event.target.name === "currency") { syncCalculatorCurrency(form, { clearForeignRate: true }); renderDealCalculator(form); if (event.target.value !== "RUB") await loadCalculatorRate(form); }
    else if (event.target.name === "rateDate" && form.elements.currency.value !== "RUB") await loadCalculatorRate(form);
  });
  form.addEventListener("click", async (event) => {
    if (event.target.closest("[data-load-cbr-rate]")) await loadCalculatorRate(form);
    if (event.target.closest("[data-calculate-deal]")) { renderDealCalculator(form); form.querySelector(".calculator-result-column")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
  });
  syncCalculatorCurrency(form); renderDealCalculator(form);
}

async function openDealCalculatorModal(project) {
  const root = ensureOverlayRoot(); const modal = document.createElement("div"); modal.className = "modal-backdrop modal-over-drawer calculator-modal-backdrop";
  modal.innerHTML = `<section class="calculator-dialog" role="dialog" aria-modal="true" aria-labelledby="calculator-modal-title" tabindex="-1"><header class="dialog-header"><div><p class="eyebrow">Моделирование сделки</p><h2 id="calculator-modal-title">Калькулятор маржи и скидки</h2></div><button class="icon-button" data-close-calculator type="button" aria-label="Закрыть">${icon("x")}</button></header>${dealCalculatorMarkup(project)}</section>`;
  let close = () => modal.remove(); modal.addEventListener("click", (event) => { if (event.target === modal || event.target.closest("[data-close-calculator]")) close(); });
  root.append(modal); bindDealCalculator(modal.querySelector("[data-deal-calculator-form]")); close = manageModalFocus(modal, { onEscape: () => close(), initialFocus: () => modal.querySelector("[name='baseGross']") }); await refreshIcons();
}

function timelineFiltersMarkup(context) {
  const options = (items) => items.map((item) => `<option value="${item.id}" ${timelineFilters.managerId === item.id ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("");
  return `<section class="timeline-toolbar"><label class="toolbar-search">${icon("search")}<input data-timeline-filter="query" type="search" value="${escapeHtml(timelineFilters.query)}" placeholder="Номер, заказчик, описание"></label><label>Руководитель<select data-timeline-filter="managerId"><option value="">Все</option>${options(context.managers)}</select></label><label>Статус<select data-timeline-filter="status"><option value="">Все</option>${PROJECT_STATUSES.map((value) => `<option ${timelineFilters.status === value ? "selected" : ""}>${value}</option>`).join("")}</select></label><label>Направление<select data-timeline-filter="salesDirection"><option value="">Все</option>${SALES_DIRECTIONS.map((value) => `<option ${timelineFilters.salesDirection === value ? "selected" : ""}>${value}</option>`).join("")}</select></label></section>`;
}

async function timelinePageMarkup() {
  const context = await loadProjectContext(); const data = buildTimelineData(context.projects, currentPeriod(), timelineFilters);
  const legend = Object.values(TIMELINE_EVENT_TYPES).map((item) => `<span data-tone="${item.tone}"><i></i>${escapeHtml(item.label)}</span>`).join("");
  return `${periodMarkup()}${timelineFiltersMarkup(context)}<section class="timeline-panel ${projectWorkspace.compactFont ? "is-compact-font" : ""}"><header><div><h3>${data.rows.length} проектов с событиями</h3><span>${escapeHtml(getPeriodLabel(data.range))}</span></div><div class="timeline-header-actions"><button class="secondary-button font-size-toggle ${projectWorkspace.compactFont ? "is-active" : ""}" data-toggle-registry-font type="button">${icon("a-large-small")}${projectWorkspace.compactFont ? "Обычный шрифт" : "Меньше шрифт"}</button><div class="timeline-navigation"><button class="icon-button" data-timeline-shift="-1" type="button" aria-label="Предыдущий год">${icon("chevron-left")}</button><button class="secondary-button" data-timeline-today type="button">Сегодня</button><button class="icon-button" data-timeline-shift="1" type="button" aria-label="Следующий год">${icon("chevron-right")}</button></div><div class="timeline-legend">${legend}</div></div></header>${timelineMarkup(data)}</section>`;
}

function scrollTimelineToCurrentMonth() {
  const scroll = document.querySelector(".timeline-scroll"); if (!scroll) return;
  const month = localIsoDate().slice(0, 7); const cell = scroll.querySelector(`[data-month="${month}"]`);
  if (cell) scroll.scrollLeft = Math.max(0, cell.offsetLeft - 430);
}

async function renderFinanceChart(forecast) {
  const canvas = document.querySelector("#finance-chart"); if (!canvas) return;
  if (financeChartInstance) { financeChartInstance.destroy(); financeChartInstance = null; }
  try {
    const module = await loadChartLibrary(); const Chart = module.Chart ?? module.default;
    financeChartInstance = new Chart(canvas, { type: "bar", data: { labels: forecast.months.map((month) => month.label), datasets: [
      { label: "Прогноз договоров", data: forecast.months.map((month) => month.contractRubMinor / 100), backgroundColor: "rgba(22, 139, 150, .72)", borderColor: "#168b96", borderWidth: 1 },
      { label: "Плановая выручка", data: forecast.months.map((month) => month.revenueRubMinor / 100), backgroundColor: "rgba(74, 119, 173, .66)", borderColor: "#4a77ad", borderWidth: 1 },
      { label: "Денежный поток", data: forecast.months.map((month) => month.cashFlowRubMinor / 100), type: "line", borderColor: "#bd7b35", backgroundColor: "rgba(189, 123, 53, .15)", pointBackgroundColor: "#bd7b35", tension: .25, borderWidth: 3 },
    ] }, options: { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, plugins: { legend: { position: "bottom" }, tooltip: { callbacks: { label: (item) => `${item.dataset.label}: ${formatRubles(item.raw)}` } } }, scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { callback: (value) => new Intl.NumberFormat("ru-RU", { notation: "compact" }).format(value) } } } } });
  } catch {
    canvas.hidden = true; const fallback = document.querySelector("#finance-chart-fallback"); if (fallback) fallback.hidden = false;
  }
}

function detailRowsMarkup(type, details) {
  if (!details.length) return `<div class="detail-empty">Записей за выбранный период нет.</div>`;
  const cash = type === "cashFlow";
  return `<div class="table-scroll"><table class="data-table detail-table"><thead><tr><th>ТКП</th><th>Заказчик</th><th>Описание</th><th>Статус</th>${cash ? "<th>Платёж</th><th>%</th>" : ""}<th>Дата</th><th>Исходная сумма</th><th>Эквивалент RUB</th></tr></thead><tbody>${details.map((item) => `<tr data-detail-project="${item.projectId}"><td><button class="project-link" data-detail-open-project="${item.projectId}" type="button"><strong>${escapeHtml(item.project.tkpNumber)}</strong></button></td><td>${escapeHtml(item.project.customerName)}</td><td>${escapeHtml(item.project.description)}</td><td><span class="status-badge" data-tone="${projectStatusTone(item.project.status)}">${escapeHtml(item.project.status)}</span></td>${cash ? `<td>${escapeHtml(item.paymentTitle)}</td><td>${formatFixed(item.percentBasisPoints)}%</td>` : ""}<td>${formatDate(item.date)}</td><td>${formatMoneyMinor(item.amountMinor, item.currency)}</td><td><strong>${formatRubMinor(item.rubMinor)}</strong></td></tr>`).join("")}</tbody></table></div>`;
}

async function openFinancialDetail(type, month = "") {
  const context = await loadProjectContext(); const forecast = buildFinancialForecast(context.projects, currentPeriod()); const labels = { active: "Активные проекты", contracts: "Прогноз договоров", revenue: "Плановая выручка", cashFlow: "Денежный поток" };
  let details; if (type === "active") details = context.projects.filter(isActiveProject).map((project) => ({ projectId: project.id, date: project.plannedContractDate, amountMinor: project.contractAmountNetMinor, rubMinor: project.contractAmountNetRubMinor, currency: project.currency, project })); else details = forecast.details[type] ?? [];
  if (month) details = details.filter((item) => item.date?.startsWith(month));
  const total = details.reduce((sum, item) => sum + (Number(item.rubMinor) || 0), 0); const root = ensureOverlayRoot(); const modal = document.createElement("div"); modal.className = "modal-backdrop";
  const titleId = `finance-detail-title-${createId()}`;
  modal.innerHTML = `<section class="form-dialog finance-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1"><header class="dialog-header"><div><p class="eyebrow">Расшифровка ${month ? `· ${month}` : ""}</p><h2 id="${titleId}">${escapeHtml(labels[type] ?? "Финансовый показатель")}</h2><span>${details.length} записей · ${formatRubMinor(total)}</span></div><button class="icon-button" data-close-modal type="button" aria-label="Закрыть">${icon("x")}</button></header><div class="finance-detail-body">${detailRowsMarkup(type, details)}</div></section>`;
  let close = () => modal.remove();
  modal.addEventListener("click", async (event) => { const open = event.target.closest("[data-detail-open-project]"); if (open) { close(); await openProjectDrawer(open.dataset.detailOpenProject); } else if (event.target.closest("[data-close-modal]") || event.target === modal) close(); }); root.append(modal); close = manageModalFocus(modal, { onEscape: () => close(), initialFocus: () => modal.querySelector("[data-close-modal]") }); await refreshIcons();
}

async function openTimelineDateModal(marker) {
  const project = await actions.getProject(marker.dataset.timelineProject); const config = TIMELINE_EVENT_TYPES[marker.dataset.timelineType]; const root = ensureOverlayRoot(); const modal = document.createElement("div"); modal.className = "modal-backdrop";
  const titleId = `timeline-date-title-${createId()}`;
  modal.innerHTML = `<section class="form-dialog compact-dialog" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1"><header class="dialog-header"><div><p class="eyebrow">${escapeHtml(project.tkpNumber)}</p><h2 id="${titleId}">${escapeHtml(config.label)}</h2></div><button class="icon-button" data-close-modal type="button" aria-label="Закрыть">${icon("x")}</button></header><form><label class="form-field"><span>Новая плановая дата</span><input name="plannedDate" type="date" value="${marker.dataset.timelineDate}" required></label><div class="dialog-actions"><button class="secondary-button" data-open-timeline-project type="button">Открыть проект</button><button class="primary-button" type="submit">Сохранить дату</button></div></form></section>`;
  let close = () => modal.remove(); modal.addEventListener("click", async (event) => { if (event.target.closest("[data-close-modal]") || event.target === modal) close(); if (event.target.closest("[data-open-timeline-project]")) { close(); await openProjectDrawer(project.id); } });
  modal.querySelector("form").addEventListener("submit", async (event) => { event.preventDefault(); const date = event.currentTarget.elements.plannedDate.value; if (!date) return; await actions.updateProjectEventDate(project.id, marker.dataset.timelineType, marker.dataset.timelinePayment, date); close(); showToast("Дата перенесена", `${config.label}: ${formatDate(date)}`); await renderRoute("timeline"); }); root.append(modal); close = manageModalFocus(modal, { onEscape: () => close(), initialFocus: () => modal.querySelector("input") }); await refreshIcons();
}

function csvMappingMarkup(parsed, mapping) {
  const fieldOptions = `<option value="">Не импортировать</option>${CSV_FIELDS.map(([key, label, type]) => `<option value="${key}">${type === "project" ? "Проект" : "Платёж"} · ${label}</option>`).join("")}`;
  return `<section class="exchange-section"><header><div><p class="eyebrow">Шаг 2</p><h3>Сопоставление колонок</h3><span>${parsed.rows.length} строк · разделитель ${parsed.delimiter === "\t" ? "табуляция" : `«${parsed.delimiter}»`}</span></div></header><div class="mapping-grid">${parsed.headers.map((header) => `<label><span>${escapeHtml(header)}</span><select data-csv-map="${escapeHtml(header)}">${fieldOptions.replace(`value="${mapping[header]}"`, `value="${mapping[header]}" selected`)}</select></label>`).join("")}</div><div class="csv-preview table-scroll"><table class="data-table"><thead><tr><th>Строка</th>${parsed.headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead><tbody>${parsed.rows.slice(0, 5).map((row) => `<tr><td>${row.rowNumber}</td>${parsed.headers.map((header) => `<td>${escapeHtml(row.values[header])}</td>`).join("")}</tr>`).join("")}</tbody></table></div><footer><label class="switch-label"><input data-import-clear-empty type="checkbox" ${dataExchangeState.clearEmpty ? "checked" : ""}><span>Пустые ячейки очищают существующие значения</span></label><button class="primary-button" data-analyze-csv type="button">Проверить без импорта</button></footer></section>`;
}

function importAnalysisMarkup(analysis) {
  const problemGroups = analysis.groups.filter((group) => !group.importable); const correctGroups = analysis.groups.filter((group) => group.importable);
  const issues = problemGroups.flatMap((group) => [...group.conflicts.map((item) => ({ ...item, tkp: group.tkpNumber || `Строка ${group.rows[0]}`, message: `Конфликт: «${item.firstValue || "пусто"}» / «${item.conflictingValue}»` })), ...group.errors.map((item) => ({ ...item, tkp: group.tkpNumber || `Строка ${group.rows[0]}` }))]);
  return `<section class="exchange-section analysis-section"><header><div><p class="eyebrow">Предварительный результат</p><h3>База ещё не изменена</h3></div><div class="analysis-counters"><span data-tone="success">Создать <b>${analysis.counts.create}</b></span><span data-tone="accent">Обновить <b>${analysis.counts.update}</b></span><span data-tone="danger">Исключить <b>${problemGroups.length}</b></span></div></header>${correctGroups.length ? `<div class="affected-projects"><strong>Корректные группы</strong><p>${correctGroups.map((group) => escapeHtml(group.tkpNumber || `Новый черновик, строка ${group.rows[0]}`)).join(" · ")}</p></div>` : ""}${issues.length ? `<div class="table-scroll issue-table"><table class="data-table"><thead><tr><th>ТКП</th><th>Строка</th><th>Поле</th><th>Причина</th></tr></thead><tbody>${issues.map((item) => `<tr><td>${escapeHtml(item.tkp)}</td><td>${item.row}</td><td>${escapeHtml(item.field)}</td><td>${escapeHtml(item.message)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="exchange-success">${icon("circle-check-big")} Конфликтов и блокирующих ошибок нет.</div>`}<footer><span>Импортируются только корректные группы. Каждая группа сохраняется атомарно.</span><button class="primary-button" data-confirm-csv-import type="button" ${analysis.counts.importable ? "" : "disabled"}>Импортировать ${analysis.counts.importable} групп</button></footer></section>`;
}

async function dataExchangeMarkup() {
  const context = await loadProjectContext(); const result = dataExchangeState.importResult;
  return `<section class="exchange-layout"><article class="exchange-card"><header><div class="exchange-icon">${icon("file-up")}</div><div><p class="eyebrow">Импорт</p><h3>CSV из Google Таблиц</h3><p>Сначала приложение покажет сопоставление, конфликты и список обновляемых ТКП.</p></div></header><label class="file-drop"><input id="csv-import-file" type="file" accept=".csv,text/csv"><span>${icon("upload-cloud")}<strong>${dataExchangeState.fileName || "Выберите CSV-файл"}</strong><small>UTF-8 · запятая, точка с запятой или табуляция</small></span></label>${result ? `<div class="import-result" data-tone="${result.failed ? "warning" : "success"}"><strong>Импорт завершён</strong><span>Создано: ${result.created} · обновлено: ${result.updated} · ошибок записи: ${result.failed}</span></div>` : ""}</article><article class="exchange-card"><header><div class="exchange-icon">${icon("file-down")}</div><div><p class="eyebrow">Экспорт</p><h3>Отчёты и перенос данных</h3><p>${context.projects.length} проектов доступны для выгрузки.</p></div></header><div class="export-actions"><button class="secondary-button" data-export="current-csv" type="button">${icon("list-filter")}Текущий список CSV</button><button class="secondary-button" data-export="all-csv" type="button">${icon("table-2")}Полный реестр CSV</button><button class="secondary-button" data-export="finance-csv" type="button">${icon("chart-no-axes-combined")}Финансовая сводка CSV</button><button class="secondary-button" data-export="template-csv" type="button">${icon("file-spreadsheet")}Шаблон импорта CSV</button><button class="primary-button" data-export="xlsx" type="button">${icon("sheet")}Книга XLSX · 6 листов</button><label class="switch-label"><input data-print-details type="checkbox" ${dataExchangeState.includePrintDetails ? "checked" : ""}><span>Печатать расшифровку</span></label><button class="secondary-button" data-export="print" type="button">${icon("printer")}Печать / PDF</button></div></article>${dataExchangeState.parsed ? csvMappingMarkup(dataExchangeState.parsed, dataExchangeState.mapping) : ""}${dataExchangeState.analysis ? importAnalysisMarkup(dataExchangeState.analysis) : ""}</section>`;
}

async function handleExchangeAction(type) {
  const context = await loadProjectContext(); const today = localIsoDate(); const filenameDate = today; const forecast = buildFinancialForecast(context.projects, currentPeriod());
  if (type === "template-csv") downloadText(csvTemplate(), "tkp-planner-import-template.csv");
  if (type === "all-csv") downloadText(projectsToCsv(context.projects), `tkp-planner-all-${filenameDate}.csv`);
  if (type === "current-csv") { const filtered = filterAndSortProjects(context.projects, { ...projectWorkspace, today }); downloadText(projectsToCsv(filtered.projects), `tkp-planner-current-${filenameDate}.csv`); }
  if (type === "finance-csv") downloadText(financialSummaryToCsv(forecast), `tkp-planner-finance-${filenameDate}.csv`);
  if (type === "xlsx") { try { await exportXlsxWorkbook({ ...context, forecast }); showToast("Книга XLSX сформирована", "Сохранены шесть листов с фильтрами и форматами."); } catch { showToast("XLSX временно недоступен", "CSV-экспорт продолжает работать. Проверьте подключение к интернету.", "error"); } }
  if (type === "print") { document.querySelector("#print-report")?.remove(); document.body.insertAdjacentHTML("beforeend", buildPrintReport({ forecast, activeCount: context.projects.filter(isActiveProject).length, includeDetails: dataExchangeState.includePrintDetails })); window.setTimeout(() => window.print(), 80); }
}

const formatDateTime = (value) => value ? new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "Ещё не создавалась";

async function createAndDownloadBackup() {
  const payload = await actions.createBackupPayload(collectClientPreferences(), undefined, { markAsCurrent: true }); const filename = downloadJsonBackup(payload); await actions.markBackupCreated(payload.exportedAt); showToast("Резервная копия создана", filename); return { payload, filename };
}

async function backupReminderMarkup() {
  const status = await actions.getBackupStatus(); if (!status.reminderDue && !shellOptions.forceBackupReminder) return "";
  return `<section class="backup-reminder" role="status"><div class="backup-reminder-icon">${icon("shield-alert")}</div><div><strong>Пора создать резервную копию</strong><p>Данные изменялись, а с последней копии прошло не менее семи дней. Файл хранится только у вас.</p></div><div><button class="primary-button" data-create-backup type="button">Создать копию</button><button class="secondary-button" data-remind-backup-tomorrow type="button">Напомнить завтра</button></div></section>`;
}

async function settingsMarkup() {
  const [status, demo] = await Promise.all([actions.getBackupStatus(), actions.getDemoStatus()]); const validation = backupRestoreState.validation; const labels = { projects: "Проекты", customers: "Заказчики", managers: "Руководители", organizations: "Организации", savedViews: "Представления", settings: "Настройки", meta: "Счётчики" };
  const restorePreview = validation ? `<section class="restore-preview" data-valid="${validation.ok}"><header><div><strong>${validation.ok ? "Копия проверена" : "Файл не прошёл проверку"}</strong><span>${escapeHtml(backupRestoreState.fileName)}</span></div><span class="readiness-badge">${validation.ok ? formatDateTime(validation.payload.exportedAt) : `${validation.errors.length} ошибок`}</span></header>${validation.ok ? `<div class="backup-counts">${Object.entries(validation.counts).map(([key, count]) => `<span><b>${count}</b>${labels[key]}</span>`).join("")}</div><div class="restore-steps"><button class="secondary-button" data-restore-safety-copy type="button">1. Скачать текущую копию</button><label><input type="radio" checked disabled> Полностью заменить текущие данные</label><button class="danger-solid-button" data-restore-confirm type="button" ${backupRestoreState.safetyCopyDone ? "" : "disabled"}>2. Заменить после подтверждения</button></div><p class="restore-note">${backupRestoreState.safetyCopyDone ? "Текущая копия сохранена. Теперь доступно двойное подтверждение замены." : "Сначала сохраните текущую базу — без этого замена недоступна."}</p>` : `<ul class="restore-errors">${validation.errors.map((error) => `<li>${escapeHtml(error)}</li>`).join("")}</ul>`}</section>` : "";
  const demoButtonLabel = demo.updateAvailable ? `Обновить до версии ${demo.currentVersion}` : demo.loaded ? "Загрузить заново" : "Загрузить демоданные";
  const demoStateLabel = demo.updateAvailable ? `${demo.projectCount} проектов · версия ${demo.version || 1} устарела` : demo.current ? `${demo.projectCount} проектов · версия ${demo.version}` : "Демоданные не загружены";
  return `<section class="settings-grid"><article class="settings-card backup-card"><header><div class="settings-icon">${icon("shield-check")}</div><div><p class="eyebrow">Защита данных</p><h3>Резервная копия JSON</h3><p>Проекты, платежи, справочники, представления, настройки и счётчики.</p></div></header><div class="backup-status-row"><span>Последняя копия</span><strong>${escapeHtml(formatDateTime(status.lastBackupAt))}</strong></div><button class="primary-button" data-create-backup type="button">${icon("download")}Создать резервную копию</button></article><article class="settings-card restore-card"><header><div class="settings-icon">${icon("rotate-ccw")}</div><div><p class="eyebrow">Полная замена</p><h3>Восстановление из JSON</h3><p>Файл проверяется до любых изменений базы.</p></div></header><label class="file-drop compact-file-drop"><input id="backup-restore-file" type="file" accept=".json,application/json"><span>${icon("file-json")}<strong>${backupRestoreState.fileName || "Выберите резервную копию"}</strong><small>Поддерживается только полная замена данных</small></span></label></article>${restorePreview}<article class="settings-card demo-card"><header><div class="settings-icon">${icon("flask-conical")}</div><div><p class="eyebrow">Учебный набор · версия ${demo.currentVersion}</p><h3>Демонстрационные данные</h3><p>12 проектов: все статусы и валюты, НДС, платежи, предупреждения, черновик и архив.</p></div></header><div class="backup-status-row"><span>Состояние набора</span><strong>${escapeHtml(demoStateLabel)}</strong></div><div class="settings-actions"><button class="secondary-button" data-load-demo type="button">${escapeHtml(demoButtonLabel)}</button><button class="danger-outline-button" data-remove-demo type="button" ${demo.loaded ? "" : "disabled"}>Удалить демоданные</button></div></article><article class="settings-card local-warning"><header><div class="settings-icon">${icon("hard-drive")}</div><div><p class="eyebrow">Локальное хранение</p><h3>Данные находятся в этом браузере</h3><p>Очистка данных браузера может удалить базу. Регулярно сохраняйте JSON-копию в надёжном месте.</p></div></header></article></section>`;
}

function projectCell(project, key) {
  if (key === "tkpNumber") return `<button class="project-link" data-edit-project="${project.id}" type="button"><strong>${escapeHtml(project.tkpNumber || "Черновик без номера")}${project.isDemo ? `<em class="demo-badge">Демо</em>` : ""}</strong><span>${escapeHtml(project.description || "Без описания")}</span></button>`;
  if (key === "status") return `<span class="status-badge" data-tone="${projectStatusTone(project.status)}">${escapeHtml(project.status)}</span>${project.isDraft ? `<span class="quiet-badge">Черновик</span>` : ""}${project.isArchived ? `<span class="quiet-badge">Архив</span>` : ""}`;
  if (["contractAmountNetMinor", "contractAmountGrossMinor", "plannedProfitMinor"].includes(key)) return project[key] === null || project[key] === undefined ? "—" : formatMoneyMinor(project[key], project.currency);
  if (key === "marginBasisPoints") return project[key] === null || project[key] === undefined ? "—" : formatPercentDisplay(project[key]);
  if (["plannedContractDate", "plannedDocumentsCloseDate"].includes(key)) return formatDate(project[key]);
  if (key === "nextPaymentDate") return project.nextPayment ? `<span>${formatDate(project.nextPayment.plannedDate)}</span><small>${escapeHtml(project.nextPayment.title)}</small>` : "—";
  if (key === "updatedAt") return project.updatedAt ? new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" }).format(new Date(project.updatedAt)) : "—";
  if (key === "nextEventDate") return project.nextEvent ? `<span class="event-label" data-state="${project.nextEvent.state}">${escapeHtml(eventStateLabel(project.nextEvent))}</span>` : "—";
  if (key === "warnings") return project.warningCount ? `<button class="warning-indicator" data-show-project-warnings="${project.id}" type="button">${icon("triangle-alert")}<span>${project.warningCount}</span></button>` : `<span class="no-warning">Нет</span>`;
  if (key === "probability") return `${project.probability ?? 0}%`;
  return escapeHtml(project[key] || "—");
}

function activeFilterLabels(filters) {
  const labels = [];
  if (filters.managerId) labels.push("Руководитель"); if (filters.customerId) labels.push("Заказчик"); if (filters.organizationId) labels.push("Организация");
  if (filters.statuses?.length) labels.push(`Статусы: ${filters.statuses.length}`); if (filters.salesDirection) labels.push("Направление"); if (filters.probability) labels.push(`Вероятность ${filters.probability}%`); if (filters.currency) labels.push(filters.currency);
  if (filters.contractFrom || filters.contractTo) labels.push("Дата договора"); if (filters.documentsFrom || filters.documentsTo) labels.push("Закрытие документов"); if (filters.hasEvents) labels.push("События в периоде"); if (filters.hasWarnings) labels.push("Есть предупреждения"); if (filters.incompletePayments) labels.push("Неполный график");
  return labels;
}

function optionList(records, selected) { return `<option value="">Все</option>${records.map((item) => `<option value="${item.id}" ${item.id === selected ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}`; }

function filtersMarkup(context) {
  const f = projectWorkspace.filters;
  return `<section class="project-filter-panel ${projectWorkspace.filtersOpen ? "is-open" : ""}" ${projectWorkspace.filtersOpen ? "" : "hidden"}><header class="mobile-panel-header"><div><strong>Фильтры проектов</strong><span>Изменения применяются автоматически</span></div><button class="icon-button" data-toggle-filters type="button" aria-label="Закрыть фильтры">${icon("x")}</button></header><div class="filter-grid"><label class="compact-field"><span>Руководитель</span><select data-project-filter="managerId">${optionList(context.managers, f.managerId)}</select></label><label class="compact-field"><span>Заказчик</span><select data-project-filter="customerId">${optionList(context.customers, f.customerId)}</select></label><label class="compact-field"><span>Организация</span><select data-project-filter="organizationId">${optionList(context.organizations, f.organizationId)}</select></label><label class="compact-field"><span>Направление</span><select data-project-filter="salesDirection"><option value="">Все</option>${SALES_DIRECTIONS.map((value) => `<option ${f.salesDirection === value ? "selected" : ""}>${value}</option>`).join("")}</select></label><label class="compact-field"><span>Вероятность</span><select data-project-filter="probability"><option value="">Все</option>${PROBABILITIES.map((value) => `<option value="${value}" ${Number(f.probability) === value ? "selected" : ""}>${value}%</option>`).join("")}</select></label><label class="compact-field"><span>Валюта</span><select data-project-filter="currency"><option value="">Все</option>${CURRENCIES.map((value) => `<option ${f.currency === value ? "selected" : ""}>${value}</option>`).join("")}</select></label>
  <label class="compact-field status-filter"><span>Статусы — можно выбрать несколько</span><select data-project-filter="statuses" multiple size="4">${PROJECT_STATUSES.map((value) => `<option ${f.statuses.includes(value) ? "selected" : ""}>${value}</option>`).join("")}</select></label><div class="date-filter-group"><span>Договор, план</span><input data-project-filter="contractFrom" type="date" value="${f.contractFrom}" aria-label="Договор с даты"><input data-project-filter="contractTo" type="date" value="${f.contractTo}" aria-label="Договор по дату"></div><div class="date-filter-group"><span>Закрытие документов</span><input data-project-filter="documentsFrom" type="date" value="${f.documentsFrom}" aria-label="Закрытие документов с даты"><input data-project-filter="documentsTo" type="date" value="${f.documentsTo}" aria-label="Закрытие документов по дату"></div></div>
  <div class="filter-switches"><label><input data-project-filter="hasWarnings" type="checkbox" ${f.hasWarnings ? "checked" : ""}> Есть предупреждения</label><label><input data-project-filter="incompletePayments" type="checkbox" ${f.incompletePayments ? "checked" : ""}> Неполный график</label><label><input data-project-filter="hasEvents" type="checkbox" ${f.hasEvents ? "checked" : ""}> События в периоде</label><input data-project-filter="eventFrom" type="date" value="${f.eventFrom}" aria-label="События с даты"><input data-project-filter="eventTo" type="date" value="${f.eventTo}" aria-label="События по дату"></div><footer class="filter-panel-footer"><span>Фильтры применяются автоматически после выбора.</span><div><button class="text-button" data-reset-filters type="button">Сбросить</button><button class="secondary-button" data-toggle-filters type="button">Готово — показать проекты</button></div></footer></section>`;
}

function columnsMarkup() {
  const ordered = projectWorkspace.columnOrder.map((key) => ALL_PROJECT_COLUMNS.find((item) => item[0] === key)).filter(Boolean);
  return `<section class="column-settings ${projectWorkspace.columnsOpen ? "is-open" : ""}" ${projectWorkspace.columnsOpen ? "" : "hidden"}><header><div><strong>Колонки таблицы</strong><span>Выберите видимость и порядок</span></div><label>Закрепить первых <select data-pinned-count>${[0, 1, 2, 3].map((value) => `<option value="${value}" ${projectWorkspace.pinnedCount === value ? "selected" : ""}>${value}</option>`).join("")}</select></label></header><div class="column-list">${ordered.map(([key, label], index) => `<div><label><input data-column-visible="${key}" type="checkbox" ${projectWorkspace.visibleColumns.includes(key) ? "checked" : ""}> ${label}</label><span><button class="icon-button" data-move-column="up" data-column-key="${key}" type="button" aria-label="Поднять колонку" ${index === 0 ? "disabled" : ""}>${icon("arrow-up")}</button><button class="icon-button" data-move-column="down" data-column-key="${key}" type="button" aria-label="Опустить колонку" ${index === ordered.length - 1 ? "disabled" : ""}>${icon("arrow-down")}</button></span></div>`).join("")}</div><footer class="column-panel-footer"><span>Настройки применяются сразу.</span><button class="secondary-button" data-toggle-columns type="button">Готово — показать проекты</button></footer></section>`;
}

function mobileProjectCard(project) {
  const amount = project.contractAmountNetMinor === null || project.contractAmountNetMinor === undefined ? "—" : formatMoneyMinor(project.contractAmountNetMinor, project.currency);
  const nextDate = project.nextEvent?.date || project.plannedContractDate || project.plannedShipmentDate;
  const nextLabel = project.nextEvent?.label || (project.plannedContractDate ? "Договор, план" : project.plannedShipmentDate ? "Отгрузка, план" : "Ближайшая дата");
  return `<article class="mobile-project-card ${project.warningCount ? "has-warning" : ""}">
    <header><button class="mobile-project-title" data-edit-project="${project.id}" type="button"><strong>${escapeHtml(project.tkpNumber || "Черновик без номера")}</strong><span>${escapeHtml(project.customerName || "Заказчик не указан")}</span></button><details class="row-menu mobile-row-menu"><summary aria-label="Действия с проектом">${icon("ellipsis")}</summary><div><button data-edit-project="${project.id}" type="button">Открыть</button><button data-copy-project="${project.id}" type="button">Копировать</button><button data-archive-project="${project.id}" type="button">${project.isArchived ? "Разархивировать" : "Архивировать"}</button><button data-delete-project="${project.id}" type="button">Удалить</button></div></details></header>
    <button class="mobile-project-body" data-edit-project="${project.id}" type="button"><span class="mobile-project-description">${escapeHtml(project.description || "Описание не заполнено")}</span><span class="mobile-project-organization">${escapeHtml(project.organizationName || project.managerName || "Организация не указана")}</span><span class="status-badge" data-tone="${projectStatusTone(project.status)}">${escapeHtml(project.status || "Черновик")}</span><span class="mobile-project-probability">${project.probability ?? 0}%</span></button>
    <footer><div><span>Сумма без НДС</span><strong>${amount}</strong></div><div><span>${escapeHtml(nextLabel)}</span><strong>${formatDate(nextDate)}</strong></div>${project.warningCount ? `<button class="warning-indicator" data-show-project-warnings="${project.id}" type="button">${icon("triangle-alert")}<span>${project.warningCount}</span></button>` : ""}</footer>
  </article>`;
}

async function projectsMarkup() {
  const context = await loadProjectContext(); const filtered = filterAndSortProjects(context.projects, { ...projectWorkspace, today: context.today });
  const pageCount = Math.max(1, Math.ceil(filtered.projects.length / projectWorkspace.pageSize)); projectWorkspace.page = Math.min(projectWorkspace.page, pageCount);
  const pageStart = (projectWorkspace.page - 1) * projectWorkspace.pageSize; const pageProjects = filtered.projects.slice(pageStart, pageStart + projectWorkspace.pageSize);
  const visible = projectWorkspace.columnOrder.filter((key) => projectWorkspace.visibleColumns.includes(key)); const widths = new Map(ALL_PROJECT_COLUMNS.map(([key, , width]) => [key, width]));
  let pinnedLeft = 0; const pinned = new Map(); visible.slice(0, projectWorkspace.pinnedCount).forEach((key) => { pinned.set(key, pinnedLeft); pinnedLeft += widths.get(key) ?? 150; });
  const headers = visible.map((key) => { const column = ALL_PROJECT_COLUMNS.find((item) => item[0] === key); const active = projectWorkspace.sort.field === key; return `<th class="${pinned.has(key) ? "is-pinned" : ""}" style="min-width:${column[2]}px;${pinned.has(key) ? `left:${pinned.get(key)}px` : ""}"><button data-sort-column="${key}" type="button">${column[1]}${active ? icon(projectWorkspace.sort.direction === "asc" ? "arrow-up" : "arrow-down") : ""}</button></th>`; }).join("");
  const rows = pageProjects.map((project) => `<tr data-project-row="${project.id}" class="${project.warningCount ? "has-warning" : ""}">${visible.map((key) => `<td class="${pinned.has(key) ? "is-pinned" : ""}" style="${pinned.has(key) ? `left:${pinned.get(key)}px` : ""}">${projectCell(project, key)}</td>`).join("")}<td class="row-menu-cell"><details class="row-menu"><summary aria-label="Действия с проектом">${icon("ellipsis")}</summary><div><button data-edit-project="${project.id}" type="button">Открыть</button><button data-copy-project="${project.id}" type="button">Копировать</button><button data-archive-project="${project.id}" type="button">${project.isArchived ? "Разархивировать" : "Архивировать"}</button><button data-delete-project="${project.id}" type="button">Удалить</button></div></details></td></tr>`).join("");
  const mobileCards = pageProjects.map(mobileProjectCard).join("");
  const badges = activeFilterLabels(projectWorkspace.filters);
  const presets = PRESET_VIEWS.map((key) => `<button class="view-chip ${projectWorkspace.preset === key && !projectWorkspace.activeSavedViewId ? "is-active" : ""}" data-preset-view="${key}" type="button">${PRESET_LABELS[key]}</button>`).join("");
  return `<section class="project-workspace"><div class="view-strip">${presets}<select data-saved-view-select aria-label="Пользовательские представления"><option value="">Мои представления</option>${context.savedViews.map((view) => `<option value="${view.id}" ${projectWorkspace.activeSavedViewId === view.id ? "selected" : ""}>${escapeHtml(view.name)}</option>`).join("")}</select></div>
  <section class="registry-toolbar"><div><strong>${projectWorkspace.activeSavedViewId ? escapeHtml(context.savedViews.find((view) => view.id === projectWorkspace.activeSavedViewId)?.name ?? "Представление") : PRESET_LABELS[projectWorkspace.preset]}</strong><span>${filtered.projects.length} из ${context.projects.length} · ${filtered.durationMs.toFixed(1)} мс</span></div><div><button class="secondary-button font-size-toggle ${projectWorkspace.compactFont ? "is-active" : ""}" data-toggle-registry-font type="button">${icon("a-large-small")}${projectWorkspace.compactFont ? "Обычный шрифт" : "Меньше шрифт"}</button><button class="secondary-button" data-toggle-filters type="button">${icon("list-filter")}Фильтры${badges.length ? `<b>${badges.length}</b>` : ""}</button><button class="secondary-button" data-toggle-columns type="button">${icon("columns-3")}Колонки</button><button class="secondary-button" data-save-view type="button">Сохранить вид</button>${projectWorkspace.activeSavedViewId ? `<button class="text-button" data-rename-view type="button">Переименовать</button><button class="text-button danger-button" data-delete-view type="button">Удалить вид</button>` : ""}<button class="primary-button" data-new-project type="button">${icon("plus")}Новый проект</button></div></section>
  ${badges.length ? `<div class="filter-badges">${badges.map((label) => `<span>${escapeHtml(label)}</span>`).join("")}<button data-reset-filters type="button">Сбросить всё</button></div>` : ""}${filtersMarkup(context)}${columnsMarkup()}
  <section class="data-panel registry-panel">${pageProjects.length ? `<div class="table-scroll desktop-project-registry"><table class="data-table registry-table ${projectWorkspace.compactFont ? "is-compact-font" : ""}"><thead><tr>${headers}<th class="row-menu-cell"><span class="sr-only">Действия</span></th></tr></thead><tbody>${rows}</tbody></table></div><div class="mobile-project-registry">${mobileCards}</div>` : inlineEmpty("search-x", context.projects.length ? "Ничего не найдено" : "Проектов пока нет", context.projects.length ? "Измените поиск, фильтры или представление." : "Создайте первый проект или сохраните черновик.", context.projects.length ? `<button class="secondary-button" data-reset-filters type="button">Сбросить фильтры</button>` : `<button class="primary-button" data-new-project type="button">Создать проект</button>`)}</section>
  <footer class="registry-pagination"><span>Строки ${filtered.projects.length ? pageStart + 1 : 0}–${Math.min(pageStart + projectWorkspace.pageSize, filtered.projects.length)} из ${filtered.projects.length}</span><div><button class="icon-button" data-page="prev" type="button" ${projectWorkspace.page <= 1 ? "disabled" : ""} aria-label="Предыдущая страница">${icon("chevron-left")}</button><strong>${projectWorkspace.page} / ${pageCount}</strong><button class="icon-button" data-page="next" type="button" ${projectWorkspace.page >= pageCount ? "disabled" : ""} aria-label="Следующая страница">${icon("chevron-right")}</button></div></footer></section>`;
}

function directoryColumns(type, record) {
  if (type === "customers") return `<td><strong>${escapeHtml(record.name)}</strong><span>${escapeHtml(record.taxId)}</span></td><td>${escapeHtml(record.contactPerson)}</td><td><span>${escapeHtml(record.phone)}</span><span>${escapeHtml(record.email)}</span></td>`;
  return `<td><strong>${escapeHtml(record.name)}</strong></td><td class="directory-note">Используется при создании и фильтрации проектов</td>`;
}

async function directoriesMarkup(query = "") {
  const records = await actions.listDirectory(activeDirectory, query);
  const tabs = Object.entries(DIRECTORY_LABELS).map(([key, label]) => `<button class="directory-tab ${key === activeDirectory ? "is-active" : ""}" data-directory-tab="${key}" type="button">${label}</button>`).join("");
  const rows = records.map((record) => `<tr><td class="active-cell"><span class="activity-dot ${record.isActive ? "is-active" : ""}"></span>${record.isActive ? "Активен" : "Неактивен"}</td>${directoryColumns(activeDirectory, record)}<td class="row-actions"><button class="text-button" data-edit-directory="${record.id}" type="button">Изменить</button><button class="text-button" data-toggle-directory="${record.id}" data-next-active="${!record.isActive}" type="button">${record.isActive ? "Отключить" : "Включить"}</button><button class="icon-button danger-button" data-delete-directory="${record.id}" type="button" aria-label="Удалить">${icon("trash-2")}</button></td></tr>`).join("");
  return `<section class="directory-shell"><div class="directory-tabs">${tabs}</div><div class="section-toolbar"><label class="toolbar-search">${icon("search")}<input id="directory-search" type="search" value="${escapeHtml(query)}" placeholder="Поиск в справочнике"></label><button class="primary-button" id="add-directory" type="button">${icon("plus")}Добавить</button></div><div class="data-panel">${records.length ? `<div class="table-scroll"><table class="data-table directory-table"><tbody>${rows}</tbody></table></div>` : inlineEmpty("contact-round", "Записей пока нет", "Добавьте первую запись в этот справочник.")}</div></section>`;
}

function emptyStateMarkup(route) { return `<section class="empty-state">${inlineEmpty(route.icon, route.emptyTitle, route.emptyText)}</section>`; }
function routeFromHash() { const key = window.location.hash.replace(/^#\/?/, ""); return ROUTES[key] ? key : "overview"; }
function updateRouteMetadata(key) {
  const route = ROUTES[key]; document.title = `${route.title} — Планировщик ТКП`;
  document.querySelector("#main-content").dataset.route = key; document.querySelector("#page-title").textContent = route.title; document.querySelector("#page-kicker").textContent = route.kicker;
  document.querySelector("#page-heading").textContent = route.heading; document.querySelector("#page-description").textContent = route.description;
  document.querySelectorAll("[data-route]").forEach((button) => { const selected = button.dataset.route === key; button.classList.toggle("is-active", selected); selected ? button.setAttribute("aria-current", "page") : button.removeAttribute("aria-current"); });
}

export async function renderRoute(routeKey = routeFromHash(), { focus = false, resetScroll = false } = {}) {
  activeRoute = ROUTES[routeKey] ? routeKey : "overview"; updateRouteMetadata(activeRoute);
  const main = document.querySelector("#main-content"); if (resetScroll) main.scrollTop = 0;
  const content = document.querySelector("#page-content"); content.setAttribute("aria-busy", "true");
  if (activeRoute === "overview") content.innerHTML = await overviewMarkup();
  else if (activeRoute === "projects") content.innerHTML = await projectsMarkup();
  else if (activeRoute === "directories") content.innerHTML = await directoriesMarkup();
  else if (activeRoute === "timeline") content.innerHTML = await timelinePageMarkup();
  else if (activeRoute === "finance") content.innerHTML = await financialSummaryMarkup();
  else if (activeRoute === "deal-calculator") content.innerHTML = dealCalculatorMarkup();
  else if (activeRoute === "data-exchange") content.innerHTML = await dataExchangeMarkup();
  else if (activeRoute === "settings") content.innerHTML = await settingsMarkup();
  else content.innerHTML = emptyStateMarkup(ROUTES[activeRoute]);
  const reminder = await backupReminderMarkup(); if (reminder) content.insertAdjacentHTML("afterbegin", reminder);
  const globalSearch = document.querySelector("#global-project-search");
  if (globalSearch) globalSearch.value = projectWorkspace.query;
  content.removeAttribute("aria-busy"); await refreshIcons();
  if (activeRoute === "finance") { const context = await loadProjectContext(); await renderFinanceChart(buildFinancialForecast(context.projects, currentPeriod())); }
  if (activeRoute === "deal-calculator") bindDealCalculator(content.querySelector("[data-deal-calculator-form]"));
  if (activeRoute === "timeline") scrollTimelineToCurrentMonth();
  if (focus) main?.focus({ preventScroll: true });
}

function navigate(key) { if (ROUTES[key]) window.location.hash = key; }
function currentTheme() { return document.documentElement.dataset.theme === "dark" ? "dark" : "light"; }
function updateThemeButton() {
  const dark = currentTheme() === "dark"; const button = document.querySelector("#theme-toggle"); button?.setAttribute("aria-pressed", String(dark)); button?.setAttribute("aria-label", dark ? "Включить светлую тему" : "Включить тёмную тему");
  const label = document.querySelector("#theme-toggle-label"); if (label) label.textContent = dark ? "Светлая тема" : "Тёмная тема";
  document.querySelector("[data-theme-icon]")?.setAttribute("data-lucide", dark ? "sun" : "moon");
}
export async function applyTheme(theme, { persist = true } = {}) { document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light"; if (persist) localStorage.setItem(THEME_KEY, currentTheme()); updateThemeButton(); await refreshIcons(); return currentTheme(); }
export function getTheme() { return currentTheme(); }

function setMobileNavigation(open) {
  const shell = document.querySelector("#app-shell"); const toggle = document.querySelector("#mobile-menu-toggle");
  if (!shell || !toggle) return;
  shell.classList.toggle("is-mobile-nav-open", Boolean(open));
  toggle.setAttribute("aria-expanded", String(Boolean(open)));
  toggle.setAttribute("aria-label", open ? "Закрыть меню" : "Открыть меню");
  document.body.classList.toggle("has-mobile-nav-open", Boolean(open));
}

function initializeSidebar() {
  const shell = document.querySelector("#app-shell"); const toggle = document.querySelector("#sidebar-toggle"); const mobileToggle = document.querySelector("#mobile-menu-toggle"); const backdrop = document.querySelector("#mobile-nav-backdrop");
  const apply = (collapsed) => { shell.classList.toggle("is-sidebar-collapsed", collapsed); toggle.setAttribute("aria-expanded", String(!collapsed)); toggle.setAttribute("aria-label", collapsed ? "Развернуть боковую панель" : "Свернуть боковую панель"); localStorage.setItem(SIDEBAR_KEY, String(collapsed)); };
  apply(localStorage.getItem(SIDEBAR_KEY) === "true"); toggle.addEventListener("click", () => apply(!shell.classList.contains("is-sidebar-collapsed")));
  mobileToggle?.addEventListener("click", () => setMobileNavigation(!shell.classList.contains("is-mobile-nav-open")));
  backdrop?.addEventListener("click", () => setMobileNavigation(false));
  window.addEventListener("keydown", (event) => { if (event.key === "Escape" && shell.classList.contains("is-mobile-nav-open")) setMobileNavigation(false); });
  window.matchMedia("(min-width: 901px)").addEventListener("change", (event) => { if (event.matches) setMobileNavigation(false); });
}

function ensureOverlayRoot() {
  let root = document.querySelector("#overlay-root");
  if (!root) { root = document.createElement("div"); root.id = "overlay-root"; document.body.append(root); }
  return root;
}

const MODAL_FOCUSABLE = "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [href], [tabindex]:not([tabindex='-1'])";

function manageModalFocus(container, { onEscape = null, initialFocus = null } = {}) {
  const previousFocus = document.activeElement;
  let closed = false;
  const focusable = () => [...container.querySelectorAll(MODAL_FOCUSABLE)].filter((element) => !element.hidden && element.getClientRects().length);
  const handleKeydown = async (event) => {
    if (event.key === "Escape" && onEscape) {
      event.preventDefault(); event.stopPropagation(); await onEscape(); return;
    }
    if (event.key !== "Tab") return;
    const elements = focusable();
    if (!elements.length) { event.preventDefault(); container.querySelector("[role='dialog']")?.focus(); return; }
    const first = elements[0]; const last = elements.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  container.addEventListener("keydown", handleKeydown);
  window.setTimeout(() => (initialFocus?.() ?? focusable()[0] ?? container.querySelector("[role='dialog']"))?.focus(), 0);
  return () => {
    if (closed) return;
    closed = true; container.removeEventListener("keydown", handleKeydown); container.remove();
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  };
}

function confirmAction({ title, message, confirmLabel = "Подтвердить", tone = "default" }) {
  return new Promise((resolve) => {
    const root = ensureOverlayRoot(); const dialog = document.createElement("div"); const titleId = `confirm-title-${createId()}`; dialog.className = "modal-backdrop";
    dialog.innerHTML = `<section class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1"><div class="confirm-icon" data-tone="${tone}">${icon(tone === "danger" ? "triangle-alert" : "circle-help")}</div><h2 id="${titleId}">${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p><div class="dialog-actions"><button class="secondary-button" data-confirm="false" type="button">Отмена</button><button class="${tone === "danger" ? "danger-solid-button" : "primary-button"}" data-confirm="true" type="button">${escapeHtml(confirmLabel)}</button></div></section>`;
    let removeDialog = () => dialog.remove(); const finish = (value) => { removeDialog(); resolve(value); };
    dialog.addEventListener("click", (event) => { const button = event.target.closest("[data-confirm]"); if (button) finish(button.dataset.confirm === "true"); else if (event.target === dialog) finish(false); });
    root.append(dialog); removeDialog = manageModalFocus(dialog, { onEscape: () => finish(false), initialFocus: () => dialog.querySelector("[data-confirm='false']") }); refreshIcons();
  });
}

async function showOnboarding() {
  if (document.querySelector("#onboarding-backdrop")) return;
  const root = ensureOverlayRoot(); const backdrop = document.createElement("div"); backdrop.className = "modal-backdrop onboarding-backdrop"; backdrop.id = "onboarding-backdrop";
  backdrop.innerHTML = `<section class="onboarding-dialog" role="dialog" aria-modal="true" aria-labelledby="onboarding-title"><div class="onboarding-brand"><div class="brand-mark" aria-hidden="true"><span></span><span></span><span></span></div><div><p class="eyebrow">Добро пожаловать</p><h2 id="onboarding-title">С чего начать работу?</h2><p>Данные останутся только в этом браузере. Выберите один из четырёх безопасных вариантов.</p></div></div><div class="onboarding-options"><button data-onboarding-choice="demo" type="button"><span>${icon("flask-conical")}</span><strong>Открыть демонстрационный пример</strong><small>12 помеченных проектов для знакомства со всеми разделами</small></button><button data-onboarding-choice="empty" type="button"><span>${icon("file-plus-2")}</span><strong>Начать с пустой базы</strong><small>Создавать заказчиков и проекты самостоятельно</small></button><button data-onboarding-choice="restore" type="button"><span>${icon("rotate-ccw")}</span><strong>Восстановить резервную копию</strong><small>Проверить JSON и полностью заменить локальную базу</small></button><button data-onboarding-choice="csv" type="button"><span>${icon("file-up")}</span><strong>Импортировать CSV</strong><small>Перенести проекты из Google Таблиц с предварительной проверкой</small></button></div><p class="onboarding-warning">Очистка данных браузера может удалить локальную базу. После начала работы регулярно создавайте JSON-копии.</p></section>`;
  let removeBackdrop = () => backdrop.remove();
  backdrop.addEventListener("click", async (event) => {
    const choice = event.target.closest("[data-onboarding-choice]")?.dataset.onboardingChoice; if (!choice) return;
    if (choice === "demo") { await actions.seedDemoData(); await actions.completeOnboarding(); removeBackdrop(); if (activeRoute === "overview") await renderRoute("overview"); else navigate("overview"); showToast("Демонстрационный пример готов", "Загружено 12 помеченных проектов версии 2."); }
    if (choice === "empty") { await actions.completeOnboarding(); removeBackdrop(); navigate("overview"); }
    if (choice === "restore") { removeBackdrop(); navigate("settings"); window.setTimeout(() => document.querySelector("#backup-restore-file")?.focus(), 80); }
    if (choice === "csv") { await actions.completeOnboarding(); removeBackdrop(); navigate("data-exchange"); window.setTimeout(() => document.querySelector("#csv-import-file")?.focus(), 80); }
  });
  root.append(backdrop); removeBackdrop = manageModalFocus(backdrop, { initialFocus: () => backdrop.querySelector("[data-onboarding-choice]") }); await refreshIcons();
}

function viewSnapshot(name, id = undefined) {
  return {
    id,
    name,
    preset: projectWorkspace.preset,
    query: projectWorkspace.query,
    filters: structuredClone(projectWorkspace.filters),
    sort: structuredClone(projectWorkspace.sort),
    visibleColumns: [...projectWorkspace.visibleColumns],
    columnOrder: [...projectWorkspace.columnOrder],
    pinnedCount: projectWorkspace.pinnedCount,
  };
}

function applySavedView(view) {
  projectWorkspace = {
    ...projectWorkspace,
    preset: view.preset ?? "active",
    query: view.query ?? "",
    filters: { ...defaultFilters(), ...(view.filters ?? {}) },
    sort: { field: "updatedAt", direction: "desc", ...(view.sort ?? {}) },
    visibleColumns: view.visibleColumns?.length ? [...view.visibleColumns] : [...DEFAULT_VISIBLE_COLUMNS],
    columnOrder: view.columnOrder?.length ? [...view.columnOrder] : ALL_PROJECT_COLUMNS.map(([key]) => key),
    pinnedCount: Number(view.pinnedCount) || 0,
    activeSavedViewId: view.id,
    page: 1,
  };
  persistProjectWorkspace();
}

async function openSavedViewModal(view = null) {
  const root = ensureOverlayRoot(); const modal = document.createElement("div"); modal.className = "modal-backdrop modal-over-drawer";
  modal.innerHTML = `<section class="form-dialog compact-dialog" role="dialog" aria-modal="true" aria-labelledby="saved-view-title"><header class="dialog-header"><div><p class="eyebrow">Представление реестра</p><h2 id="saved-view-title">${view ? "Переименовать" : "Сохранить текущий вид"}</h2></div><button class="icon-button" data-close-modal type="button" aria-label="Закрыть">${icon("x")}</button></header><form novalidate><label class="form-field"><span>Название <em>*</em></span><input name="name" value="${escapeHtml(view?.name ?? "")}" maxlength="80" autocomplete="off" required><small data-error-for="name"></small></label><p class="dialog-note">Сохранятся фильтры, поиск, сортировка, видимость, порядок и закрепление колонок.</p><div class="dialog-actions"><button class="secondary-button" data-close-modal type="button">Отмена</button><button class="primary-button" type="submit">Сохранить</button></div></form></section>`;
  let close = () => modal.remove();
  modal.addEventListener("click", (event) => { if (event.target.closest("[data-close-modal]") || event.target === modal) close(); });
  modal.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault(); const form = event.currentTarget; clearFormErrors(form);
    const result = await actions.saveSavedView(viewSnapshot(form.elements.name.value, view?.id));
    if (!result.ok) { showFormErrors(form, result.errors); return; }
    projectWorkspace.activeSavedViewId = result.record.id; persistProjectWorkspace(); close(); showToast("Представление сохранено", result.record.name); await renderRoute("projects");
  });
  root.append(modal); close = manageModalFocus(modal, { onEscape: () => close(), initialFocus: () => modal.querySelector("input") }); await refreshIcons(); modal.querySelector("input")?.select();
}

async function showProjectWarnings(projectId) {
  const project = await actions.getProject(projectId); if (!project) return;
  const warnings = getProjectWarnings(project, localIsoDate()); const root = ensureOverlayRoot(); const modal = document.createElement("div"); modal.className = "modal-backdrop modal-over-drawer";
  const titleId = `warning-dialog-title-${createId()}`;
  modal.innerHTML = `<section class="form-dialog compact-dialog warning-dialog" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1"><header class="dialog-header"><div><p class="eyebrow">${escapeHtml(project.tkpNumber || "Черновик без номера")}</p><h2 id="${titleId}">Требует внимания</h2></div><button class="icon-button" data-close-modal type="button" aria-label="Закрыть">${icon("x")}</button></header><div class="warning-detail-list">${warnings.map((warning) => `<div data-level="${warning.level}"><span>${icon(warning.level === "danger" ? "circle-alert" : "clock-3")}</span><p><strong>${escapeHtml(warning.label)}</strong>${warning.event?.date ? `<small>Плановая дата: ${formatDate(warning.event.date)}</small>` : ""}</p></div>`).join("") || `<p>Предупреждений больше нет.</p>`}</div><div class="dialog-actions"><button class="secondary-button" data-close-modal type="button">Закрыть</button><button class="primary-button" data-open-warning-project="${project.id}" type="button">Открыть проект</button></div></section>`;
  let close = () => modal.remove(); modal.addEventListener("click", async (event) => { if (event.target.closest("[data-open-warning-project]")) { close(); await openProjectDrawer(project.id); } else if (event.target.closest("[data-close-modal]") || event.target === modal) close(); });
  root.append(modal); close = manageModalFocus(modal, { onEscape: () => close(), initialFocus: () => modal.querySelector("[data-close-modal]") }); await refreshIcons();
}

function directoryFormFields(type, record = {}) {
  const common = `<label class="form-field"><span>${type === "managers" ? "ФИО" : "Наименование"} <em>*</em></span><input name="name" value="${escapeHtml(record.name)}" maxlength="${type === "managers" ? 150 : 200}" required><small data-error-for="name"></small></label>`;
  if (type !== "customers") return common;
  return `${common}<div class="form-grid two-columns"><label class="form-field"><span>ИНН <em>*</em></span><input name="taxId" value="${escapeHtml(record.taxId)}" maxlength="20" required><small data-error-for="taxId"></small></label><label class="form-field"><span>Контактное лицо <em>*</em></span><input name="contactPerson" value="${escapeHtml(record.contactPerson)}" maxlength="150" required><small data-error-for="contactPerson"></small></label></div><div class="form-grid two-columns"><label class="form-field"><span>Телефон <em>*</em></span><input name="phone" value="${escapeHtml(record.phone)}" maxlength="30" required><small data-error-for="phone"></small></label><label class="form-field"><span>Электронная почта <em>*</em></span><input name="email" type="email" value="${escapeHtml(record.email)}" required><small data-error-for="email"></small></label></div>`;
}

async function openDirectoryModal(type, record = null, onSaved = null) {
  const root = ensureOverlayRoot(); const modal = document.createElement("div"); modal.className = "modal-backdrop modal-over-drawer";
  const single = { customers: "заказчика", managers: "руководителя", organizations: "организацию" }[type];
  const titleId = `directory-dialog-title-${createId()}`;
  modal.innerHTML = `<section class="form-dialog" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1"><header class="dialog-header"><div><p class="eyebrow">Справочник</p><h2 id="${titleId}">${record ? "Изменить" : "Добавить"} ${single}</h2></div><button class="icon-button" data-close-modal type="button" aria-label="Закрыть">${icon("x")}</button></header><form id="directory-form" novalidate>${directoryFormFields(type, record || {})}<label class="switch-label form-switch"><input name="isActive" type="checkbox" ${record?.isActive === false ? "" : "checked"}><span>Активная запись</span></label><div class="dialog-actions"><button class="secondary-button" data-close-modal type="button">Отмена</button><button class="primary-button" type="submit">Сохранить</button></div></form></section>`;
  let close = () => modal.remove();
  modal.addEventListener("click", (event) => { if (event.target.closest("[data-close-modal]") || event.target === modal) close(); });
  modal.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault(); const form = event.currentTarget; clearFormErrors(form); const data = Object.fromEntries(new FormData(form)); data.id = record?.id; data.isActive = form.elements.isActive.checked;
    let result = await actions.saveDirectory(type, data);
    if (!result.ok && result.duplicate) {
      const allow = await confirmAction({ title: "Возможный дубликат", message: `В справочнике уже есть «${result.duplicate.name}». Всё равно создать отдельную запись?`, confirmLabel: "Создать отдельно" });
      if (allow) result = await actions.saveDirectory(type, data, { allowDuplicate: true }); else return;
    }
    if (!result.ok) { showFormErrors(form, result.errors); return; }
    close(); showToast("Справочник обновлён", `${result.record.name} сохранён.`); await onSaved?.(result.record); if (activeRoute === "directories") await renderRoute("directories");
  });
  root.append(modal); close = manageModalFocus(modal, { onEscape: () => close(), initialFocus: () => modal.querySelector("input") }); await refreshIcons();
}

function selectOptions(records, selected) { return `<option value="">Выберите из справочника</option>${records.filter((item) => item.isActive || item.id === selected).map((item) => `<option value="${item.id}" ${item.id === selected ? "selected" : ""}>${escapeHtml(item.name)}${item.isActive ? "" : " · неактивен"}</option>`).join("")}`; }
function searchSelect(label, name, type, records, selected) {
  return `<div class="lookup-field"><div class="field-label"><span>${label} <em>*</em></span><button class="inline-add" data-quick-add="${type}" type="button">+ Добавить</button></div><input class="lookup-search" data-filter-select="${name}" type="search" placeholder="Быстрый поиск"><select name="${name}" required>${selectOptions(records, selected)}</select><small data-error-for="${name}"></small></div>`;
}

function projectRateStatusText({ currency, requestedDate, effectiveDate, hasRate }) {
  if (currency === "RUB") return "Для рубля курс всегда равен 1,00";
  if (requestedDate && effectiveDate && hasRate) return requestedDate === effectiveDate
    ? `Курс ЦБ на ${formatDate(effectiveDate)} загружен`
    : `На ${formatDate(requestedDate)} новый курс не устанавливался. Используется курс, действующий с ${formatDate(effectiveDate)}.`;
  if (hasRate && !requestedDate) return "Сохранённый курс без даты. Выберите дату, чтобы обновить его по данным ЦБ.";
  return "Выберите дату — курс ЦБ загрузится автоматически";
}

function financialSectionMarkup(project = {}) {
  project ??= {};
  const currency = CURRENCIES.includes(project.currency) ? project.currency : "RUB";
  const rate = currency === "RUB" ? 100 : project.exchangeRateHundredths;
  const requestedRateDate = currency === "RUB" ? "" : project.exchangeRateDate ?? "";
  const effectiveRateDate = currency === "RUB" ? "" : project.exchangeRateEffectiveDate ?? "";
  const rateStatus = projectRateStatusText({ currency, requestedDate: requestedRateDate, effectiveDate: effectiveRateDate, hasRate: Number(rate) > 0 });
  return `<div class="finance-intro"><div><strong>Параметры договора</strong><p>Суммы хранятся точно до копейки или цента.</p></div><div class="finance-intro-actions"><span class="calculation-badge">Автоматический расчёт</span><button class="secondary-button" data-open-deal-calculator type="button">${icon("calculator")}Калькулятор маржи/скидки</button></div></div>
    <fieldset class="segment-field"><legend>Валюта проекта <em>*</em></legend><div class="segmented currency-segments">${CURRENCIES.map((value) => `<label><input type="radio" name="currency" value="${value}" ${currency === value ? "checked" : ""}><span>${value}<small>${currencyDisplayName(value)}</small></span></label>`).join("")}</div><small data-error-for="currency"></small></fieldset>
    <div class="form-grid three-columns"><label class="form-field"><span>Дата курса</span><input name="exchangeRateDate" type="date" max="${localIsoDate()}" value="${escapeHtml(requestedRateDate)}" data-effective-date="${escapeHtml(effectiveRateDate)}" ${currency === "RUB" ? "disabled" : ""}></label><label class="form-field"><span>Курс к RUB <em>*</em></span><div class="input-suffix"><input name="exchangeRate" inputmode="decimal" value="${escapeHtml(formatFixed(rate))}" readonly><span>RUB</span></div><small data-error-for="exchangeRate"></small></label><label class="form-field"><span>Сумма договора без НДС <em>*</em></span><div class="input-suffix"><input name="contractAmountNetMinor" inputmode="decimal" value="${escapeHtml(formatFixed(project.contractAmountNetMinor))}"><span data-currency-label>${currency}</span></div><small data-error-for="contractAmountNetMinor"></small></label></div>
    <div class="project-rate-row"><small data-project-rate-status>${escapeHtml(rateStatus)}</small><button class="text-button" data-load-project-rate type="button" ${currency === "RUB" ? "disabled" : ""}>${icon("refresh-cw")}Получить курс ЦБ</button></div>
    <div class="form-grid two-columns"><label class="form-field"><span>Ставка НДС</span><div class="readonly-value"><strong data-finance-value="vat">22,00%</strong><small>Определяется регионом проекта</small></div></label><label class="form-field"><span>Сумма договора с НДС</span><div class="readonly-value"><strong data-finance-value="gross">—</strong><small>База графика платежей</small></div></label></div>
    <div class="form-grid two-columns"><label class="form-field"><span>Планируемая маржа <em>*</em></span><div class="input-suffix"><input name="marginBasisPoints" inputmode="decimal" value="${escapeHtml(formatFixed(project.marginBasisPoints))}"><span>%</span></div><small data-error-for="marginBasisPoints"></small></label><label class="form-field"><span>Планируемая прибыль без НДС</span><div class="readonly-value"><strong data-finance-value="profit">—</strong><small>Сумма без НДС × маржа</small></div></label></div>
    <div class="rub-equivalents"><div><span>Без НДС в RUB</span><strong data-finance-value="net-rub">—</strong></div><div><span>С НДС в RUB</span><strong data-finance-value="gross-rub">—</strong></div><div><span>Прибыль в RUB</span><strong data-finance-value="profit-rub">—</strong></div></div>`;
}

function paymentsSectionMarkup() {
  return `<div class="payments-summary"><div><span>Сумма с НДС</span><strong data-payment-summary="gross">—</strong></div><div><span>Распределено</span><strong data-payment-summary="allocated-percent">0,00%</strong><small data-payment-summary="allocated-money">—</small></div><div><span>Остаток</span><strong data-payment-summary="remaining-percent">100,00%</strong><small data-payment-summary="remaining-money">—</small></div><div class="schedule-state"><span>Состояние графика</span><strong data-payment-summary="status">Не заполнен</strong><small data-payment-summary="rounding"></small></div></div>
    <div class="payments-toolbar"><div><strong>Плановые поступления</strong><p>От суммы договора с НДС, до ${MAX_PAYMENTS} платежей.</p></div><button class="secondary-button" data-add-payment type="button">${icon("plus")}Добавить платёж</button></div>
    <div class="payment-list" id="payment-list"></div>
    <div class="payment-actions"><button class="text-button" data-distribute-remainder type="button">Распределить остаток в последний платёж</button><span data-payment-limit></span></div>
    <div class="warning-box payment-warning" data-error-for="payments" hidden></div>`;
}

function paymentRowMarkup(payment, index, grossMinor, currency, count) {
  const normalized = normalizePayment(payment, grossMinor);
  const percentReadonly = normalized.inputMode !== "PERCENT";
  const amountReadonly = normalized.inputMode !== "AMOUNT";
  return `<article class="payment-card" data-payment-id="${normalized.id}"><header><div><span>Платёж ${index + 1}</span><strong data-payment-title>${escapeHtml(normalized.title || "Без названия")}</strong></div><div class="payment-order-actions"><button class="icon-button" data-move-payment="up" type="button" aria-label="Поднять платёж" ${index === 0 ? "disabled" : ""}>${icon("arrow-up")}</button><button class="icon-button" data-move-payment="down" type="button" aria-label="Опустить платёж" ${index === count - 1 ? "disabled" : ""}>${icon("arrow-down")}</button><button class="icon-button danger-button" data-remove-payment type="button" aria-label="Удалить платёж">${icon("trash-2")}</button></div></header>
    <div class="form-grid two-columns"><label class="form-field"><span>Название <em>*</em></span><input data-payment-field="title" value="${escapeHtml(normalized.title)}" maxlength="100" placeholder="Например, аванс"><small data-error-for="payments.${index}.title"></small></label><label class="form-field"><span>Плановая дата <em>*</em></span><input data-payment-field="plannedDate" type="date" value="${escapeHtml(normalized.plannedDate)}"><small data-error-for="payments.${index}.plannedDate"></small></label></div>
    <label class="form-field"><span>Комментарий</span><input data-payment-field="comment" value="${escapeHtml(normalized.comment)}" maxlength="300" placeholder="Условие или этап оплаты"><small data-error-for="payments.${index}.comment"></small></label>
    <div class="form-grid payment-value-grid"><label class="form-field"><span>Режим ввода <em>*</em></span><select data-payment-field="inputMode"><option value="PERCENT" ${normalized.inputMode === "PERCENT" ? "selected" : ""}>Ввод процентом</option><option value="AMOUNT" ${normalized.inputMode === "AMOUNT" ? "selected" : ""}>Ввод суммой</option></select><small data-error-for="payments.${index}.inputMode"></small></label><label class="form-field"><span>Доля платежа</span><div class="input-suffix"><input data-payment-field="percentBasisPoints" inputmode="decimal" value="${formatFixed(normalized.percentBasisPoints)}" ${percentReadonly ? "readonly" : ""}><span>%</span></div><small data-error-for="payments.${index}.percentBasisPoints"></small></label><label class="form-field"><span>Сумма платежа</span><div class="input-suffix"><input data-payment-field="amountMinor" inputmode="decimal" value="${formatFixed(normalized.amountMinor)}" ${amountReadonly ? "readonly" : ""}><span>${currency}</span></div><small data-error-for="payments.${index}.amountMinor"></small></label></div></article>`;
}

function projectDrawerMarkup(project, directories) {
  const number = project?.tkpNumber || (project?.requestReceivedDate ? "Будет присвоен при сохранении" : "Черновик без номера");
  return `<div class="drawer-backdrop" id="project-drawer-backdrop"><aside class="project-drawer" role="dialog" aria-modal="true" aria-labelledby="project-drawer-title"><header class="drawer-header"><div><p class="eyebrow">${project?.id ? "Карточка проекта" : "Новый проект"}</p><h2 id="project-drawer-title">${escapeHtml(number)}</h2><div class="drawer-badges">${project?.isDraft !== false ? `<span class="quiet-badge">Черновик</span>` : ""}${project?.isArchived ? `<span class="quiet-badge">Архив</span>` : ""}</div></div><button class="icon-button" data-close-drawer type="button" aria-label="Закрыть">${icon("x")}</button></header>
  <form id="project-form" novalidate><input type="hidden" name="id" value="${escapeHtml(project?.id)}"><nav class="form-tabs" aria-label="Разделы карточки">${[["main", "Основное"], ["dates", "Сроки"], ["finance", "Финансы"], ["payments", "Платежи"]].map(([key, label], index) => `<button class="form-tab ${index ? "" : "is-active"}" data-form-tab="${key}" type="button">${label}${key === "payments" ? `<span class="tab-warning" data-payment-tab-warning hidden>!</span>` : ""}</button>`).join("")}</nav>
  <div class="drawer-body"><section class="form-section is-active" data-form-section="main"><div class="number-preview"><span>Номер ТКП</span><strong>${escapeHtml(number)}</strong><small>После присвоения номер не меняется</small></div><fieldset class="segment-field"><legend>Россия / ЕАЭС <em>*</em></legend><div class="segmented">${TAX_REGIONS.map((item) => `<label><input type="radio" name="taxRegion" value="${item.value}" ${(project?.taxRegion ?? "RUSSIA") === item.value ? "checked" : ""}><span>${item.label}<small>${item.hint}</small></span></label>`).join("")}</div><small data-error-for="taxRegion"></small></fieldset>
  ${searchSelect("Руководитель проекта", "managerId", "managers", directories.managers, project?.managerId)}${searchSelect("Заказчик", "customerId", "customers", directories.customers, project?.customerId)}
  <div class="form-grid two-columns"><label class="form-field"><span>Статус <em>*</em></span><select name="status">${PROJECT_STATUSES.map((value) => `<option ${value === (project?.status ?? "Новая заявка") ? "selected" : ""}>${value}</option>`).join("")}</select><small data-error-for="status"></small></label><label class="form-field"><span>Вероятность <em>*</em></span><select name="probability">${PROBABILITIES.map((value) => `<option value="${value}" ${value === Number(project?.probability ?? 50) ? "selected" : ""}>${value}%</option>`).join("")}</select><small data-error-for="probability"></small></label></div>
  <label class="form-field"><span>Краткое описание услуги / товара <em>*</em></span><textarea name="description" maxlength="500" rows="4">${escapeHtml(project?.description)}</textarea><small data-error-for="description"></small></label>
  <div class="form-grid two-columns"><label class="form-field"><span>Направление продаж <em>*</em></span><select name="salesDirection"><option value="">Выберите направление</option>${SALES_DIRECTIONS.map((value) => `<option ${value === project?.salesDirection ? "selected" : ""}>${value}</option>`).join("")}</select><small data-error-for="salesDirection"></small></label>${searchSelect("Организация", "organizationId", "organizations", directories.organizations, project?.organizationId)}</div></section>
  <section class="form-section" data-form-section="dates"><div class="form-grid two-columns">${dateField("Дата получения заявки", "requestReceivedDate", project?.requestReceivedDate)}${numberField("Номер редакции ТКП", "revisionNumber", project?.revisionNumber ?? 1)}</div><div class="form-grid two-columns">${dateField("Отправка первоначального ТКП", "initialProposalSentDate", project?.initialProposalSentDate)}${dateField("Последнее изменение ТКП", "lastProposalRevisionDate", project?.lastProposalRevisionDate, false)}</div><div class="form-grid two-columns">${dateField("Заключение договора, план", "plannedContractDate", project?.plannedContractDate)}${dateField("Отгрузка, план", "plannedShipmentDate", project?.plannedShipmentDate)}</div>${dateField("Закрытие документов, план", "plannedDocumentsCloseDate", project?.plannedDocumentsCloseDate)}<div class="warning-box" id="date-warning" hidden></div></section>
  <section class="form-section" data-form-section="finance">${financialSectionMarkup(project)}</section><section class="form-section" data-form-section="payments">${paymentsSectionMarkup()}</section></div>
  <footer class="drawer-footer"><button class="secondary-button" data-save-draft type="button">Сохранить черновик</button><button class="primary-button" data-save-project type="button">Сохранить проект</button><button class="text-button" data-close-drawer type="button">Отмена</button></footer></form></aside></div>`;
}

function dateField(label, name, value, required = true) { return `<label class="form-field"><span>${label}${required ? " <em>*</em>" : ""}</span><input type="date" name="${name}" value="${escapeHtml(value)}"><small data-error-for="${name}"></small></label>`; }
function numberField(label, name, value) { return `<label class="form-field"><span>${label} <em>*</em></span><input type="number" name="${name}" value="${escapeHtml(value)}" min="1" step="1"><small data-error-for="${name}"></small></label>`; }
function projectDataFromForm(form) {
  const data = Object.fromEntries(new FormData(form));
  data.id ||= undefined; data.probability = Number(data.probability); data.revisionNumber = Number(data.revisionNumber || 1);
  data.exchangeRateHundredths = data.currency === "RUB" ? 100 : parseFixed(data.exchangeRate);
  data.exchangeRate = data.exchangeRateHundredths === null ? null : data.exchangeRateHundredths / 100;
  data.exchangeRateEffectiveDate = form.elements.exchangeRateDate?.dataset.effectiveDate || data.exchangeRateEffectiveDate || "";
  if (data.currency === "RUB") { data.exchangeRateDate = ""; data.exchangeRateEffectiveDate = ""; }
  data.contractAmountNetMinor = parseFixed(data.contractAmountNetMinor);
  data.marginBasisPoints = parseFixed(data.marginBasisPoints);
  data.marginPercent = data.marginBasisPoints === null ? null : data.marginBasisPoints / 100;
  data.payments = structuredClone(paymentStates.get(form) ?? []);
  return data;
}
function clearFormErrors(form) { form.querySelectorAll("[data-error-for]").forEach((element) => { element.textContent = ""; if (element.classList.contains("payment-warning")) element.hidden = true; }); form.querySelectorAll(".has-error").forEach((element) => element.classList.remove("has-error")); }
function showFormErrors(form, errors = {}) {
  clearFormErrors(form); const first = Object.entries(errors)[0];
  Object.entries(errors).forEach(([name, message]) => { const hint = form.querySelector(`[data-error-for="${name}"]`); if (hint) { hint.hidden = false; hint.textContent = message; hint.closest(".form-field, .lookup-field, fieldset, .payment-card")?.classList.add("has-error"); } });
  if (first) { const hint = form.querySelector(`[data-error-for="${first[0]}"]`); const input = form.elements[first[0]] ?? hint?.closest(".form-field, .payment-card")?.querySelector("input, select, textarea, button"); const section = (input ?? hint)?.closest("[data-form-section]"); if (section) activateFormTab(form, section.dataset.formSection); input?.focus(); }
}
function activateFormTab(form, key) { form.querySelectorAll("[data-form-tab]").forEach((button) => button.classList.toggle("is-active", button.dataset.formTab === key)); form.querySelectorAll("[data-form-section]").forEach((section) => section.classList.toggle("is-active", section.dataset.formSection === key)); }

function currentFinancialState(form) {
  const data = projectDataFromForm(form);
  return { data, financials: calculateProjectFinancials(data) };
}

function renderPayments(form) {
  const { data, financials } = currentFinancialState(form);
  const payments = paymentStates.get(form) ?? [];
  const list = form.querySelector("#payment-list");
  list.innerHTML = payments.length
    ? payments.map((payment, index) => paymentRowMarkup(payment, index, financials.contractAmountGrossMinor, financials.currency, payments.length)).join("")
    : inlineEmpty("wallet-cards", "Платежей пока нет", "Добавьте первый плановый платёж по договору.");
  form.querySelector("[data-add-payment]").disabled = payments.length >= MAX_PAYMENTS;
  form.querySelector("[data-payment-limit]").textContent = payments.length >= MAX_PAYMENTS ? `Достигнут предел: ${MAX_PAYMENTS}` : `${payments.length} из ${MAX_PAYMENTS}`;
  refreshFinancialUi(form);
  refreshIcons();
}

function setText(form, selector, value) { const element = form.querySelector(selector); if (element) element.textContent = value; }
const formatPercentDisplay = (basisPoints) => `${formatFixed(basisPoints).replace(".", ",")}%`;

function syncProjectRateControls(form, { currencyChanged = false } = {}) {
  const currency = form.elements.currency?.value ?? "RUB";
  const rate = form.elements.exchangeRate;
  const requestedDate = form.elements.exchangeRateDate;
  const button = form.querySelector("[data-load-project-rate]");
  const status = form.querySelector("[data-project-rate-status]");
  const previousCurrency = form.dataset.lastCurrency ?? currency;
  rate.readOnly = true;
  if (currency === "RUB") {
    rate.value = "1.00"; requestedDate.value = ""; requestedDate.dataset.effectiveDate = "";
    requestedDate.disabled = true; button.disabled = true;
  } else {
    requestedDate.disabled = false; button.disabled = false;
    if (currencyChanged && previousCurrency !== currency) { rate.value = ""; requestedDate.dataset.effectiveDate = ""; }
  }
  const actualDate = requestedDate.dataset.effectiveDate || "";
  status.textContent = projectRateStatusText({ currency, requestedDate: requestedDate.value, effectiveDate: actualDate, hasRate: (parseFixed(rate.value) ?? 0) > 0 });
  form.dataset.lastCurrency = currency;
}

async function loadProjectRate(form, { clearCurrent = false } = {}) {
  const currency = form.elements.currency.value;
  if (currency === "RUB") { syncProjectRateControls(form); return; }
  const requestedDate = form.elements.exchangeRateDate;
  const rate = form.elements.exchangeRate;
  const button = form.querySelector("[data-load-project-rate]");
  const status = form.querySelector("[data-project-rate-status]");
  if (!requestedDate.value) requestedDate.value = localIsoDate();
  if (clearCurrent) { rate.value = ""; requestedDate.dataset.effectiveDate = ""; }
  button.disabled = true; status.textContent = "Загружаем курс ЦБ…";
  let failureMessage = "";
  try {
    const result = await fetchCbrRate(currency, requestedDate.value);
    rate.value = formatFixed(Math.round(result.rateTenThousandths / 100));
    requestedDate.dataset.effectiveDate = result.effectiveDate;
    status.textContent = projectRateStatusText({ currency, requestedDate: result.requestedDate, effectiveDate: result.effectiveDate, hasRate: true });
    drawerDirty = true;
  } catch (error) {
    rate.value = ""; requestedDate.dataset.effectiveDate = "";
    failureMessage = `${error.message}. Проверьте подключение и повторите загрузку.`;
  } finally {
    button.disabled = false;
    refreshFinancialUi(form);
    if (failureMessage) status.textContent = failureMessage;
  }
}

function refreshFinancialUi(form) {
  syncProjectRateControls(form);
  const { data, financials } = currentFinancialState(form);
  form.querySelectorAll("[data-currency-label]").forEach((element) => element.textContent = data.currency);
  setText(form, '[data-finance-value="vat"]', formatPercentDisplay(Math.round(financials.vatRate * 100)));
  setText(form, '[data-finance-value="gross"]', financials.contractAmountNetMinor > 0 ? formatMoneyMinor(financials.contractAmountGrossMinor, data.currency) : "—");
  setText(form, '[data-finance-value="profit"]', data.marginBasisPoints !== null && financials.contractAmountNetMinor > 0 ? formatMoneyMinor(financials.plannedProfitMinor, data.currency) : "—");
  setText(form, '[data-finance-value="net-rub"]', financials.exchangeRateHundredths > 0 && financials.contractAmountNetMinor > 0 ? formatMoneyMinor(financials.contractAmountNetRubMinor, "RUB") : "—");
  setText(form, '[data-finance-value="gross-rub"]', financials.exchangeRateHundredths > 0 && financials.contractAmountNetMinor > 0 ? formatMoneyMinor(financials.contractAmountGrossRubMinor, "RUB") : "—");
  setText(form, '[data-finance-value="profit-rub"]', financials.exchangeRateHundredths > 0 && data.marginBasisPoints !== null ? formatMoneyMinor(financials.plannedProfitRubMinor, "RUB") : "—");

  const summary = paymentScheduleSummary(paymentStates.get(form) ?? [], financials.contractAmountGrossMinor);
  summary.payments.forEach((payment) => {
    const row = form.querySelector(`[data-payment-id="${payment.id}"]`); if (!row) return;
    const percent = row.querySelector('[data-payment-field="percentBasisPoints"]'); const amount = row.querySelector('[data-payment-field="amountMinor"]');
    if (payment.inputMode === "PERCENT") amount.value = formatFixed(payment.amountMinor);
    else percent.value = formatFixed(payment.percentBasisPoints);
    amount.nextElementSibling.textContent = data.currency;
  });
  setText(form, '[data-payment-summary="gross"]', financials.contractAmountNetMinor > 0 ? formatMoneyMinor(financials.contractAmountGrossMinor, data.currency) : "—");
  setText(form, '[data-payment-summary="allocated-percent"]', formatPercentDisplay(summary.allocatedBasisPoints));
  setText(form, '[data-payment-summary="allocated-money"]', formatMoneyMinor(summary.allocatedMinor, data.currency));
  setText(form, '[data-payment-summary="remaining-percent"]', formatPercentDisplay(summary.remainingBasisPoints));
  setText(form, '[data-payment-summary="remaining-money"]', formatMoneyMinor(summary.remainingMinor, data.currency));
  const statusLabels = { FULL: "Полный", INCOMPLETE: (paymentStates.get(form) ?? []).length ? "Неполный" : "Не заполнен", OVER: "Превышение" };
  const status = form.querySelector('[data-payment-summary="status"]'); status.textContent = statusLabels[summary.status]; status.dataset.status = summary.status;
  setText(form, '[data-payment-summary="rounding"]', summary.percentRoundingNotice ? "Сумма сходится точно; проценты округлены" : "");
  const warning = form.querySelector("[data-payment-tab-warning]"); warning.hidden = summary.status === "FULL";
  const distribute = form.querySelector("[data-distribute-remainder]"); distribute.disabled = !(paymentStates.get(form) ?? []).length || summary.remainingMinor <= 0;
}

function updatePaymentFromControl(form, control) {
  const row = control.closest("[data-payment-id]"); if (!row) return;
  const payments = paymentStates.get(form) ?? []; const index = payments.findIndex((item) => item.id === row.dataset.paymentId); if (index < 0) return;
  const field = control.dataset.paymentField; const gross = calculateProjectFinancials(projectDataFromForm(form)).contractAmountGrossMinor;
  if (field === "inputMode") payments[index] = switchPaymentMode(payments[index], control.value, gross);
  else if (field === "percentBasisPoints") payments[index].percentBasisPoints = parseFixed(control.value) ?? 0;
  else if (field === "amountMinor") payments[index].amountMinor = parseFixed(control.value) ?? 0;
  else payments[index][field] = control.value;
  paymentStates.set(form, payments);
  if (field === "title") row.querySelector("[data-payment-title]").textContent = control.value.trim() || "Без названия";
  if (field === "inputMode") renderPayments(form); else refreshFinancialUi(form);
}

async function openProjectDrawer(projectId = null) {
  if (document.querySelector("#project-drawer-backdrop")) return;
  const [project, customers, managers, organizations] = await Promise.all([projectId ? actions.getProject(projectId) : null, actions.listDirectory("customers"), actions.listDirectory("managers"), actions.listDirectory("organizations")]);
  const root = ensureOverlayRoot(); root.insertAdjacentHTML("beforeend", projectDrawerMarkup(project, { customers, managers, organizations }));
  const backdrop = document.querySelector("#project-drawer-backdrop"); const form = backdrop.querySelector("#project-form"); drawerDirty = false;
  paymentStates.set(form, structuredClone(project?.payments ?? []));
  form.dataset.lastCurrency = project?.currency ?? "RUB";
  let removeDrawer = () => backdrop.remove();
  const close = async () => { if (drawerDirty && !(await confirmAction({ title: "Закрыть без сохранения?", message: "Внесённые в карточку изменения будут потеряны.", confirmLabel: "Закрыть" }))) return; removeDrawer(); drawerDirty = false; };
  backdrop.addEventListener("click", async (event) => { if (event.target === backdrop || event.target.closest("[data-close-drawer]")) await close(); });
  form.addEventListener("input", (event) => {
    drawerDirty = true; updateDateWarning(form);
    if (event.target.dataset.paymentField) updatePaymentFromControl(form, event.target);
    else if (["taxRegion", "contractAmountNetMinor", "marginBasisPoints"].includes(event.target.name)) refreshFinancialUi(form);
  });
  form.addEventListener("change", async (event) => {
    if (event.target.name === "currency") {
      syncProjectRateControls(form, { currencyChanged: true });
      refreshFinancialUi(form);
      if (event.target.value !== "RUB") await loadProjectRate(form, { clearCurrent: true });
    } else if (event.target.name === "exchangeRateDate") await loadProjectRate(form, { clearCurrent: true });
  });
  form.addEventListener("click", async (event) => {
    const tab = event.target.closest("[data-form-tab]"); if (tab) activateFormTab(form, tab.dataset.formTab);
    if (event.target.closest("[data-load-project-rate]")) { await loadProjectRate(form); return; }
    if (event.target.closest("[data-open-deal-calculator]")) { await openDealCalculatorModal({ ...projectDataFromForm(form), tkpNumber: project?.tkpNumber, description: form.elements.description.value }); return; }
    const quick = event.target.closest("[data-quick-add]"); if (quick) await openDirectoryModal(quick.dataset.quickAdd, null, (record) => { const name = { customers: "customerId", managers: "managerId", organizations: "organizationId" }[quick.dataset.quickAdd]; const select = form.elements[name]; select.insertAdjacentHTML("beforeend", `<option value="${record.id}">${escapeHtml(record.name)}</option>`); select.value = record.id; drawerDirty = true; });
    if (event.target.closest("[data-add-payment]")) {
      const payments = paymentStates.get(form) ?? [];
      if (payments.length < MAX_PAYMENTS) payments.push({ id: createId(), order: payments.length + 1, title: "", comment: "", plannedDate: "", inputMode: "PERCENT", percentBasisPoints: 0, amountMinor: 0 });
      paymentStates.set(form, payments); drawerDirty = true; renderPayments(form);
    }
    const removePayment = event.target.closest("[data-remove-payment]");
    if (removePayment) { const id = removePayment.closest("[data-payment-id]").dataset.paymentId; paymentStates.set(form, (paymentStates.get(form) ?? []).filter((payment) => payment.id !== id)); drawerDirty = true; renderPayments(form); }
    const movePayment = event.target.closest("[data-move-payment]");
    if (movePayment) { const payments = paymentStates.get(form) ?? []; const id = movePayment.closest("[data-payment-id]").dataset.paymentId; const index = payments.findIndex((payment) => payment.id === id); const target = movePayment.dataset.movePayment === "up" ? index - 1 : index + 1; if (target >= 0 && target < payments.length) [payments[index], payments[target]] = [payments[target], payments[index]]; paymentStates.set(form, payments); drawerDirty = true; renderPayments(form); }
    if (event.target.closest("[data-distribute-remainder]")) { const gross = calculateProjectFinancials(projectDataFromForm(form)).contractAmountGrossMinor; paymentStates.set(form, distributePaymentRemainder(paymentStates.get(form) ?? [], gross)); drawerDirty = true; renderPayments(form); }
    if (event.target.closest("[data-save-draft]")) await saveProjectForm(form, true, () => removeDrawer());
    if (event.target.closest("[data-save-project]")) await saveProjectForm(form, false, () => removeDrawer());
  });
  form.querySelectorAll("[data-filter-select]").forEach((input) => input.addEventListener("input", () => { const select = form.elements[input.dataset.filterSelect]; const query = input.value.toLocaleLowerCase("ru-RU"); [...select.options].forEach((option, index) => { if (index) option.hidden = !option.textContent.toLocaleLowerCase("ru-RU").includes(query); }); }));
  renderPayments(form); updateDateWarning(form); refreshFinancialUi(form); removeDrawer = manageModalFocus(backdrop, { onEscape: () => close(), initialFocus: () => form.querySelector("input:not([type=hidden])") }); await refreshIcons();
}

function updateDateWarning(form) {
  const warnings = getProjectDateWarnings(projectDataFromForm(form)); const box = form.querySelector("#date-warning");
  box.hidden = !warnings.length; box.innerHTML = warnings.length ? `<strong>Проверьте последовательность дат</strong><ul>${warnings.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : "";
}
async function saveProjectForm(form, asDraft, closeDrawer) {
  clearFormErrors(form); const data = projectDataFromForm(form); const warnings = [...getProjectDateWarnings(data), ...getPastPlanWarnings(data), ...validateFinancialProject(data).warnings];
  if (!asDraft && warnings.length && !(await confirmAction({ title: "Сохранить с предупреждениями?", message: warnings.join(". "), confirmLabel: "Сохранить" }))) return;
  const result = await actions.saveProject(data, { asDraft });
  if (!result.ok) { showFormErrors(form, result.errors); showToast("Проверьте карточку", "Заполните обязательные поля, отмеченные в форме.", "error"); return; }
  drawerDirty = false; closeDrawer(); showToast(asDraft ? "Черновик сохранён" : "Проект сохранён", result.record.tkpNumber || "Черновик без номера");
  if (activeRoute !== "projects") navigate("projects"); else await renderRoute("projects");
}

async function handleContentClick(event) {
  if (event.target.closest("[data-create-backup]")) { await createAndDownloadBackup(); shellOptions.forceBackupReminder = false; await renderRoute(activeRoute); return; }
  if (event.target.closest("[data-remind-backup-tomorrow]")) { await actions.remindBackupTomorrow(); shellOptions.forceBackupReminder = false; showToast("Напоминание отложено", "Вернём его завтра, если данные всё ещё требуют копии."); await renderRoute(activeRoute); return; }
  if (event.target.closest("[data-load-demo]")) { const demo = await actions.getDemoStatus(); const isUpdate = demo.updateAvailable; if (await confirmAction({ title: isUpdate ? `Обновить демоданные до версии ${demo.currentVersion}?` : "Загрузить демонстрационные данные?", message: `Будут заменены только записи с отметкой «Демо» и загружены 12 учебных проектов версии ${demo.currentVersion}. Пользовательские проекты не изменятся.`, confirmLabel: isUpdate ? "Обновить" : "Загрузить" })) { await actions.seedDemoData(); showToast(isUpdate ? "Демоданные обновлены" : "Демонстрационные данные готовы", `Загружено 12 помеченных проектов версии ${demo.currentVersion}.`); await renderRoute(activeRoute); } return; }
  if (event.target.closest("[data-remove-demo]")) { if (await confirmAction({ title: "Удалить демонстрационные данные?", message: "Будут удалены только проекты с отметкой «Демо». Пользовательские проекты останутся без изменений.", confirmLabel: "Удалить демоданные", tone: "danger" })) { const result = await actions.removeDemoData(); showToast("Демоданные удалены", `Удалено проектов: ${result.removedProjects}.`); await renderRoute(activeRoute); } return; }
  if (event.target.closest("[data-restore-safety-copy]")) { await createAndDownloadBackup(); backupRestoreState.safetyCopyDone = true; await renderRoute("settings"); return; }
  if (event.target.closest("[data-restore-confirm]")) { const validation = backupRestoreState.validation; if (!validation?.ok || !backupRestoreState.safetyCopyDone) return; const first = await confirmAction({ title: "Полностью заменить текущие данные?", message: "Все проекты, справочники, настройки и счётчики будут заменены содержимым выбранной копии. Слияние не выполняется.", confirmLabel: "Продолжить", tone: "danger" }); if (!first) return; const second = await confirmAction({ title: "Последнее подтверждение", message: `Будет восстановлена копия от ${formatDateTime(validation.payload.exportedAt)}. Операцию нельзя отменить без сохранённого файла.`, confirmLabel: "Заменить данные", tone: "danger" }); if (!second) return; const restored = await actions.restoreBackup(validation.payload); if (!restored.ok) { showToast("Восстановление не выполнено", restored.errors?.[0] || "Текущая база не изменена.", "error"); return; } await applyClientPreferences(restored.clientPreferences); await actions.completeOnboarding(); window.location.reload(); return; }
  const exportButton = event.target.closest("[data-export]"); if (exportButton) { await handleExchangeAction(exportButton.dataset.export); return; }
  if (event.target.closest("[data-analyze-csv]")) { const context = await loadProjectContext(); dataExchangeState.analysis = analyzeCsvImport(dataExchangeState.parsed, dataExchangeState.mapping, context.projects, { clearEmpty: dataExchangeState.clearEmpty }); dataExchangeState.importResult = null; await renderRoute("data-exchange"); return; }
  if (event.target.closest("[data-confirm-csv-import]")) { const analysis = dataExchangeState.analysis; if (!analysis?.counts.importable) return; const updates = analysis.counts.update; const confirmed = await confirmAction({ title: "Подтвердить импорт CSV?", message: `Будет создано ${analysis.counts.create} и обновлено ${updates} проектов. Конфликтные группы: ${analysis.counts.conflicts}.`, confirmLabel: "Импортировать" }); if (confirmed) { dataExchangeState.importResult = await actions.importCsvGroups(analysis.groups, { clearEmpty: dataExchangeState.clearEmpty }); dataExchangeState.analysis = null; showToast("Импорт завершён", `Создано: ${dataExchangeState.importResult.created}, обновлено: ${dataExchangeState.importResult.updated}.`); await renderRoute("data-exchange"); } return; }
  const routeLink = event.target.closest("[data-route-link]"); if (routeLink) { navigate(routeLink.dataset.routeLink); return; }
  const period = event.target.closest("[data-period-mode]");
  if (period) { periodWorkspace.mode = period.dataset.periodMode; if (periodWorkspace.mode === "custom" && (!periodWorkspace.customFrom || !periodWorkspace.customTo)) { const range = getPeriodRange("year", localIsoDate()); periodWorkspace.customFrom = range.from; periodWorkspace.customTo = range.to; } persistPeriodWorkspace(); await renderRoute(activeRoute); return; }
  const detail = event.target.closest("[data-financial-detail]"); if (detail) { await openFinancialDetail(detail.dataset.financialDetail, detail.dataset.financialMonth || ""); return; }
  const month = event.target.closest("[data-financial-month]"); if (month) { navigate("finance"); return; }
  const marker = event.target.closest("[data-timeline-project]"); if (marker) { await openTimelineDateModal(marker); return; }
  if (event.target.closest("[data-toggle-registry-font]")) { projectWorkspace.compactFont = !projectWorkspace.compactFont; persistProjectWorkspace(); await renderRoute(activeRoute); return; }
  const shift = event.target.closest("[data-timeline-shift]");
  if (shift) { const years = Number(shift.dataset.timelineShift); const range = currentPeriod(); const move = (value) => { const [year, month, day] = value.split("-").map(Number); const last = new Date(Date.UTC(year + years, month, 0)).getUTCDate(); return `${year + years}-${String(month).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`; }; periodWorkspace = { mode: "custom", customFrom: move(range.from), customTo: move(range.to) }; persistPeriodWorkspace(); await renderRoute("timeline"); return; }
  if (event.target.closest("[data-timeline-today]")) { periodWorkspace = { mode: "year", customFrom: "", customTo: "" }; persistPeriodWorkspace(); await renderRoute("timeline"); return; }
  const preset = event.target.closest("[data-preset-view]");
  if (preset) { projectWorkspace = { ...projectWorkspace, preset: preset.dataset.presetView, query: "", filters: defaultFilters(), activeSavedViewId: "", page: 1 }; persistProjectWorkspace(); await renderRoute("projects"); return; }
  if (event.target.closest("[data-toggle-filters]")) { projectWorkspace.filtersOpen = !projectWorkspace.filtersOpen; projectWorkspace.columnsOpen = false; persistProjectWorkspace(); await renderRoute("projects"); return; }
  if (event.target.closest("[data-toggle-columns]")) { projectWorkspace.columnsOpen = !projectWorkspace.columnsOpen; projectWorkspace.filtersOpen = false; persistProjectWorkspace(); await renderRoute("projects"); return; }
  if (event.target.closest("[data-reset-filters]")) { projectWorkspace = { ...projectWorkspace, preset: "active", query: "", filters: defaultFilters(), activeSavedViewId: "", page: 1 }; persistProjectWorkspace(); await renderRoute("projects"); return; }
  const sort = event.target.closest("[data-sort-column]");
  if (sort) { const field = sort.dataset.sortColumn; projectWorkspace.sort = { field, direction: projectWorkspace.sort.field === field && projectWorkspace.sort.direction === "asc" ? "desc" : "asc" }; projectWorkspace.page = 1; persistProjectWorkspace(); await renderRoute("projects"); return; }
  const page = event.target.closest("[data-page]");
  if (page) { projectWorkspace.page += page.dataset.page === "next" ? 1 : -1; persistProjectWorkspace(); await renderRoute("projects"); return; }
  const moveColumn = event.target.closest("[data-move-column]");
  if (moveColumn) { const index = projectWorkspace.columnOrder.indexOf(moveColumn.dataset.columnKey); const target = index + (moveColumn.dataset.moveColumn === "up" ? -1 : 1); if (index >= 0 && target >= 0 && target < projectWorkspace.columnOrder.length) [projectWorkspace.columnOrder[index], projectWorkspace.columnOrder[target]] = [projectWorkspace.columnOrder[target], projectWorkspace.columnOrder[index]]; persistProjectWorkspace(); await renderRoute("projects"); return; }
  if (event.target.closest("[data-save-view]")) { await openSavedViewModal(); return; }
  if (event.target.closest("[data-rename-view]")) { const view = (await actions.listSavedViews()).find((item) => item.id === projectWorkspace.activeSavedViewId); if (view) await openSavedViewModal(view); return; }
  if (event.target.closest("[data-delete-view]")) { const view = (await actions.listSavedViews()).find((item) => item.id === projectWorkspace.activeSavedViewId); if (view && await confirmAction({ title: "Удалить представление?", message: `Представление «${view.name}» будет удалено. Проекты и данные не изменятся.`, confirmLabel: "Удалить", tone: "danger" })) { await actions.deleteSavedView(view.id); projectWorkspace.activeSavedViewId = ""; persistProjectWorkspace(); showToast("Представление удалено", view.name); await renderRoute("projects"); } return; }
  const warnings = event.target.closest("[data-show-project-warnings]"); if (warnings) { await showProjectWarnings(warnings.dataset.showProjectWarnings); return; }
  if (event.target.closest("[data-new-project]")) return openProjectDrawer();
  const edit = event.target.closest("[data-edit-project]"); if (edit) return openProjectDrawer(edit.dataset.editProject);
  const copy = event.target.closest("[data-copy-project]"); if (copy) { const result = await actions.copyProject(copy.dataset.copyProject); showToast("Создана копия", "Проверьте данные и сохраните черновик."); await openProjectDrawer(result.record.id); return; }
  const archive = event.target.closest("[data-archive-project]"); if (archive) { const project = await actions.getProject(archive.dataset.archiveProject); const verb = project.isArchived ? "разархивировать" : "архивировать"; if (await confirmAction({ title: `${project.isArchived ? "Вернуть" : "Переместить"} проект?`, message: `Вы действительно хотите ${verb} ${project.tkpNumber || "этот черновик"}?`, confirmLabel: project.isArchived ? "Вернуть" : "В архив" })) { await actions.setProjectArchived(project.id, !project.isArchived); showToast("Готово", project.isArchived ? "Проект возвращён из архива." : "Проект перемещён в архив."); await renderRoute("projects"); } return; }
  const removeProject = event.target.closest("[data-delete-project]"); if (removeProject) { const project = await actions.getProject(removeProject.dataset.deleteProject); if (await confirmAction({ title: "Удалить проект безвозвратно?", message: `Проект ${project.tkpNumber || "без номера"} будет удалён. Его номер не будет использован повторно. Перед удалением рекомендуется создать резервную копию.`, confirmLabel: "Удалить", tone: "danger" })) { await actions.deleteProject(project.id); showToast("Проект удалён", "Восстановить его можно только из будущей резервной копии."); await renderRoute("projects"); } return; }
  const tab = event.target.closest("[data-directory-tab]"); if (tab) { activeDirectory = tab.dataset.directoryTab; await renderRoute("directories"); return; }
  if (event.target.closest("#add-directory")) return openDirectoryModal(activeDirectory);
  const editDirectory = event.target.closest("[data-edit-directory]"); if (editDirectory) { const record = (await actions.listDirectory(activeDirectory)).find((item) => item.id === editDirectory.dataset.editDirectory); return openDirectoryModal(activeDirectory, record); }
  const toggle = event.target.closest("[data-toggle-directory]"); if (toggle) { await actions.setDirectoryActive(activeDirectory, toggle.dataset.toggleDirectory, toggle.dataset.nextActive === "true"); showToast("Статус обновлён", "Изменение сохранено."); await renderRoute("directories"); return; }
  const removeDirectory = event.target.closest("[data-delete-directory]"); if (removeDirectory && await confirmAction({ title: "Удалить запись?", message: "Удаление возможно только для записи, которая не используется в проектах.", confirmLabel: "Удалить", tone: "danger" })) { const result = await actions.deleteDirectory(activeDirectory, removeDirectory.dataset.deleteDirectory); if (!result.ok) showToast("Удаление недоступно", `Запись используется в ${result.usedBy} проектах. Её можно сделать неактивной.`, "error"); else { showToast("Запись удалена", "Справочник обновлён."); await renderRoute("directories"); } }
}

export async function initializeShell(controller = {}, options = {}) {
  actions = controller;
  shellOptions = { ...shellOptions, ...options };
  const startupParams = new URLSearchParams(window.location.search);
  const reviewMode = startupParams.get("review"); const firstStage5Review = reviewMode === "stage5" && sessionStorage.getItem("tkp-planner:stage5-review-ready") !== "1";
  if (startupParams.get("ui-test") === "seed4" || reviewMode === "stage4" || reviewMode === "stage8" || firstStage5Review) {
    localStorage.removeItem(PROJECT_TABLE_KEY);
    if (firstStage5Review || reviewMode === "stage8") { localStorage.removeItem(PERIOD_KEY); localStorage.removeItem(TIMELINE_FILTER_KEY); if (firstStage5Review) sessionStorage.setItem("tkp-planner:stage5-review-ready", "1"); periodWorkspace = loadPeriodWorkspace(); timelineFilters = loadTimelineFilters(); }
    projectWorkspace = loadProjectWorkspace();
  }
  if (reviewMode === "stage6") {
    const headers = CSV_FIELDS.map((field) => field[1]); const valid = ["ТКП-2026-901", "Россия", "Иван Петров", "ООО Новый заказчик", "6600000901", "Анна", "+7 900 000-00-01", "new@example.test", "Переговоры", "Поставка испытательного стенда", "Инжиниринг", "ООО Тестовая организация", "70", "1", "01.08.2026", "02.08.2026", "", "15.09.2026", "15.10.2026", "15.11.2026", "RUB", "1", "", "", "100000", "20", "1", "Аванс", "", "20.09.2026", "PERCENT", "50", "61000"]; const payment = [...valid]; payment[26] = "2"; payment[27] = "Финальный платёж"; payment[29] = "20.11.2026"; payment[31] = "50"; const conflict = [...valid]; conflict[0] = "ТКП-2026-902"; conflict[3] = "ООО Конфликт"; conflict[4] = "6600000902"; const conflictSecond = [...conflict]; conflictSecond[9] = "Другое описание в повторной строке"; conflictSecond[26] = "2"; conflictSecond[27] = "Второй платёж"; const text = `\uFEFF${headers.join(";")}\r\n${valid.join(";")}\r\n${payment.join(";")}\r\n${conflict.join(";")}\r\n${conflictSecond.join(";")}`; const parsed = parseCsvText(text); dataExchangeState = { ...dataExchangeState, fileName: "пример-импорта-этап-6.csv", parsed, mapping: autoMapCsvHeaders(parsed.headers), analysis: null, importResult: null };
  }
  if (reviewMode === "stage7") { const preview = await actions.createBackupPayload(collectClientPreferences(), undefined, { markAsCurrent: true }); const invalid = startupParams.get("backup") === "invalid"; backupRestoreState = { fileName: invalid ? "повреждённая-копия.json" : "пример-резервной-копии.json", validation: invalid ? parseBackupJson("{повреждено") : parseBackupJson(JSON.stringify(preview)), safetyCopyDone: false }; }
  document.querySelector("#primary-navigation").addEventListener("click", (event) => { const button = event.target.closest("[data-route]"); if (button) { setMobileNavigation(false); navigate(button.dataset.route); } });
  document.querySelector("#page-content").addEventListener("click", handleContentClick);
  document.querySelector("#page-content").addEventListener("input", (event) => {
    if (event.target.matches("[data-timeline-filter='query']")) {
      const query = event.target.value; window.clearTimeout(timelineSearchTimer); timelineSearchTimer = window.setTimeout(async () => { timelineFilters.query = query; persistTimelineFilters(); await renderRoute("timeline"); document.querySelector("[data-timeline-filter='query']")?.focus(); }, 220); return;
    }
    if (event.target.id !== "directory-search") return;
    const query = event.target.value;
    window.clearTimeout(directorySearchTimer);
    directorySearchTimer = window.setTimeout(async () => {
      document.querySelector("#page-content").innerHTML = await directoriesMarkup(query);
      await refreshIcons();
      const search = document.querySelector("#directory-search"); search?.focus(); search?.setSelectionRange(query.length, query.length);
    }, 180);
  });
  document.querySelector("#page-content").addEventListener("change", async (event) => {
    if (event.target.id === "backup-restore-file") { const file = event.target.files?.[0]; if (!file) return; try { backupRestoreState = { fileName: file.name, validation: parseBackupJson(await file.text()), safetyCopyDone: false }; await renderRoute("settings"); } catch { backupRestoreState = { fileName: file.name, validation: { ok: false, errors: ["Не удалось прочитать выбранный файл"], counts: {} }, safetyCopyDone: false }; await renderRoute("settings"); } return; }
    if (event.target.id === "csv-import-file") { const file = event.target.files?.[0]; if (!file) return; try { const text = await file.text(); const parsed = parseCsvText(text); dataExchangeState = { ...dataExchangeState, fileName: file.name, parsed, mapping: autoMapCsvHeaders(parsed.headers), analysis: null, importResult: null }; await renderRoute("data-exchange"); } catch { showToast("Не удалось прочитать CSV", "Проверьте файл и его кодировку.", "error"); } return; }
    const csvMap = event.target.closest("[data-csv-map]"); if (csvMap) { dataExchangeState.mapping[csvMap.dataset.csvMap] = csvMap.value; dataExchangeState.analysis = null; return; }
    if (event.target.matches("[data-import-clear-empty]")) { dataExchangeState.clearEmpty = event.target.checked; dataExchangeState.analysis = null; return; }
    if (event.target.matches("[data-print-details]")) { dataExchangeState.includePrintDetails = event.target.checked; return; }
    const customPeriod = event.target.closest("[data-period-custom]");
    if (customPeriod) { periodWorkspace[customPeriod.dataset.periodCustom === "from" ? "customFrom" : "customTo"] = customPeriod.value; persistPeriodWorkspace(); if (periodWorkspace.customFrom && periodWorkspace.customTo) await renderRoute(activeRoute); return; }
    const timelineFilter = event.target.closest("[data-timeline-filter]");
    if (timelineFilter) { timelineFilters[timelineFilter.dataset.timelineFilter] = timelineFilter.value; persistTimelineFilters(); await renderRoute("timeline"); return; }
    const filter = event.target.closest("[data-project-filter]");
    if (filter) {
      const key = filter.dataset.projectFilter;
      if (key === "statuses") projectWorkspace.filters.statuses = [...filter.selectedOptions].map((option) => option.value);
      else if (filter.type === "checkbox") projectWorkspace.filters[key] = filter.checked;
      else projectWorkspace.filters[key] = filter.value;
      projectWorkspace.page = 1; persistProjectWorkspace(); await renderRoute("projects"); return;
    }
    const visible = event.target.closest("[data-column-visible]");
    if (visible) { const key = visible.dataset.columnVisible; if (visible.checked) projectWorkspace.visibleColumns = [...new Set([...projectWorkspace.visibleColumns, key])]; else if (projectWorkspace.visibleColumns.length > 1) projectWorkspace.visibleColumns = projectWorkspace.visibleColumns.filter((item) => item !== key); else { visible.checked = true; showToast("Нужна хотя бы одна колонка", "Оставьте одну колонку видимой.", "error"); return; } persistProjectWorkspace(); await renderRoute("projects"); return; }
    if (event.target.matches("[data-pinned-count]")) { projectWorkspace.pinnedCount = Number(event.target.value); persistProjectWorkspace(); await renderRoute("projects"); return; }
    if (event.target.matches("[data-saved-view-select]")) { const view = (await actions.listSavedViews()).find((item) => item.id === event.target.value); if (view) applySavedView(view); else { projectWorkspace.activeSavedViewId = ""; persistProjectWorkspace(); } await renderRoute("projects"); }
  });
  const globalSearch = document.querySelector("#global-project-search");
  globalSearch?.addEventListener("input", (event) => { const query = event.target.value; window.clearTimeout(projectSearchTimer); projectSearchTimer = window.setTimeout(async () => { projectWorkspace.query = query; projectWorkspace.page = 1; persistProjectWorkspace(); if (activeRoute !== "projects") navigate("projects"); else await renderRoute("projects"); document.querySelector("#global-project-search")?.focus(); }, 250); });
  document.querySelector(".notification-button")?.addEventListener("click", async () => { if (activeRoute !== "overview") navigate("overview"); else await renderRoute("overview"); window.setTimeout(() => document.querySelector("#attention-panel")?.scrollIntoView({ behavior: "smooth", block: "center" }), 80); });
  document.querySelector("#new-project-button").addEventListener("click", () => openProjectDrawer());
  document.querySelector("#theme-toggle").addEventListener("click", () => applyTheme(currentTheme() === "dark" ? "light" : "dark"));
  document.querySelector("#reload-app-button").addEventListener("click", () => window.location.reload());
  window.addEventListener("hashchange", () => renderRoute(routeFromHash(), { focus: true, resetScroll: true }));
  initializeSidebar(); updateThemeButton(); await renderRoute(routeFromHash(), { resetScroll: true }); await refreshIcons();
  if (shellOptions.forceOnboarding || shellOptions.applicationState?.showOnboarding) await showOnboarding();
}

export function setStorageStatus(status, text) { const element = document.querySelector("#storage-status"); element.dataset.status = status; document.querySelector("#storage-status-text").textContent = text; }
export function setAppReady() { document.querySelector("#new-project-button").disabled = false; }
export function hideLoadingScreen() { document.querySelector("#loading-screen").hidden = true; }
export function showBlockingError(message) { document.querySelector("#loading-screen").hidden = true; document.querySelector("#app-shell").setAttribute("aria-hidden", "true"); document.querySelector("#blocking-error-message").textContent = message; document.querySelector("#blocking-error").hidden = false; document.querySelector("#reload-app-button").onclick = () => window.location.reload(); setStorageStatus("error", "Недоступна"); }
export function showToast(title, message, type = "success") { const toast = document.createElement("div"); toast.className = "toast"; toast.dataset.type = type; toast.innerHTML = `<div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(message)}</span></div>`; document.querySelector("#toast-region").append(toast); window.setTimeout(() => toast.remove(), 4200); }
export async function loadCsvTextForDiagnostics(text, fileName = "diagnostics.csv") { const parsed = parseCsvText(text); dataExchangeState = { ...dataExchangeState, fileName, parsed, mapping: autoMapCsvHeaders(parsed.headers), analysis: null, importResult: null }; await renderRoute("data-exchange"); return { rows: parsed.rows.length, headers: parsed.headers.length, delimiter: parsed.delimiter }; }
export async function loadBackupTextForDiagnostics(text = null, fileName = "diagnostics-backup.json") { const payload = text === null ? await actions.createBackupPayload(collectClientPreferences()) : null; backupRestoreState = { fileName, validation: text === null ? parseBackupJson(JSON.stringify(payload)) : parseBackupJson(text), safetyCopyDone: false }; await renderRoute("settings"); return { ok: backupRestoreState.validation.ok, counts: backupRestoreState.validation.counts, errors: backupRestoreState.validation.errors }; }
export const uiVendorInfo = Object.freeze({ lucide: { version: "1.27.0", url: ICONS_URL } });

import {
  PROJECT_STATUSES,
  PROBABILITIES,
  SALES_DIRECTIONS,
  buildFinancialForecast,
  calculateProjectFinancials,
  createId,
  filterAndSortProjects,
  getProjectWarnings,
  getPeriodRange,
  isActiveProject,
  normalizeName,
  normalizeTaxId,
  paymentScheduleSummary,
  validateBaseProject,
  validateEmail,
  validateFinancialProject,
} from "./calc.js?v=10.5";
import { getTimelineEvents } from "./timeline.js?v=10.5";
import {
  BACKUP_SECTIONS, CSV_FIELDS, analyzeCsvImport, autoMapCsvHeaders,
  backupFilename, buildBackupPayload, parseBackupJson, parseCsvDate, parseCsvNumber, parseCsvText,
  projectsToCsv, validateBackupPayload,
} from "./import-export.js?v=10.5";

const DEXIE_URL = "https://unpkg.com/dexie@4.4.4/dist/modern/dexie.min.mjs";
export const DB_NAME = "tkp_planner";
export const DB_VERSION = 1;
export const DEMO_DATA_VERSION = 2;
export const DEMO_PROJECT_COUNT = 12;
export const TABLE_NAMES = Object.freeze(["projects", "customers", "managers", "organizations", "savedViews", "settings", "meta"]);
const STORE_SCHEMA = Object.freeze({
  projects: "&id,&tkpNumber,isDraft,isArchived,status,managerId,customerId,organizationId,updatedAt",
  customers: "&id,&taxId,name,isActive,updatedAt", managers: "&id,name,isActive,updatedAt",
  organizations: "&id,name,isActive,updatedAt", savedViews: "&id,name,updatedAt", settings: "&key", meta: "&key",
});
const DIRECTORY_CONFIG = Object.freeze({
  customers: { relation: "customerId" }, managers: { relation: "managerId" }, organizations: { relation: "organizationId" },
});
let database = null;
let dexieModulePromise = null;

async function loadDexie() {
  if (!dexieModulePromise) {
    const shouldFail = new URLSearchParams(window.location.search).get("fail") === "dexie";
    dexieModulePromise = import(shouldFail ? "./__missing-dexie.mjs" : DEXIE_URL);
  }
  return dexieModulePromise;
}

export async function initDatabase() {
  if (database?.isOpen()) return database;
  const module = await loadDexie();
  const Dexie = module.default ?? module.Dexie;
  if (!Dexie) throw new Error("Dexie.js загрузилась без ожидаемого экспорта.");
  database = new Dexie(DB_NAME);
  database.version(DB_VERSION).stores(STORE_SCHEMA);
  await database.open();
  return database;
}

export function getDatabase() {
  if (!database?.isOpen()) throw new Error("Локальная база ещё не инициализирована.");
  return database;
}

export function createRepository(tableName) {
  if (!TABLE_NAMES.includes(tableName)) throw new Error(`Неизвестная таблица: ${tableName}`);
  const table = () => getDatabase().table(tableName);
  return Object.freeze({ getAll: () => table().toArray(), get: (key) => table().get(key), add: (value) => table().add(value), put: (value) => table().put(value), delete: (key) => table().delete(key), count: () => table().count(), clear: () => table().clear() });
}

export async function getDatabaseSummary() {
  const db = getDatabase();
  const counts = await Promise.all(TABLE_NAMES.map((name) => db.table(name).count()));
  return Object.fromEntries(TABLE_NAMES.map((name, index) => [name, counts[index]]));
}

async function snapshotAllData() {
  const db = getDatabase(); const values = await Promise.all(BACKUP_SECTIONS.map((section) => db.table(section).toArray())); const data = {};
  BACKUP_SECTIONS.forEach((section, index) => { const key = section === "settings" || section === "meta" ? "key" : "id"; data[section] = values[index].sort((a, b) => String(a[key]).localeCompare(String(b[key]), "ru")); });
  return data;
}

export async function createBackupPayload(clientPreferences = null, exportedAt = nowIso(), { markAsCurrent = false } = {}) {
  const data = await snapshotAllData();
  if (clientPreferences && typeof clientPreferences === "object") {
    data.settings = data.settings.filter((item) => item.key !== "clientPreferences");
    data.settings.push({ key: "clientPreferences", value: structuredClone(clientPreferences), updatedAt: exportedAt });
    data.settings.sort((a, b) => a.key.localeCompare(b.key, "ru"));
  }
  if (markAsCurrent) { const dataChangedAt = data.meta.find((item) => item.key === "dataChangedAt")?.value ?? ""; data.settings = data.settings.filter((item) => item.key !== "backupState"); data.settings.push({ key: "backupState", value: { lastBackupAt: exportedAt, lastBackupDataChangedAt: dataChangedAt, remindAfter: "" }, updatedAt: exportedAt }); data.settings.sort((a, b) => a.key.localeCompare(b.key, "ru")); }
  return buildBackupPayload(data, { schemaVersion: DB_VERSION, exportedAt });
}

export async function restoreBackup(payload, { simulateFailureAfterSection = "" } = {}) {
  const validation = validateBackupPayload(payload, { schemaVersion: DB_VERSION });
  if (!validation.ok) return { ok: false, errors: validation.errors, counts: validation.counts };
  const db = getDatabase();
  try {
    await db.transaction("rw", BACKUP_SECTIONS.map((section) => db.table(section)), async () => {
      for (const section of BACKUP_SECTIONS) {
        const table = db.table(section); await table.clear(); if (validation.payload[section].length) await table.bulkPut(structuredClone(validation.payload[section]));
        if (simulateFailureAfterSection === section) throw new Error("planned-stage7-restore-failure");
      }
    });
  } catch (error) {
    if (error.message === "planned-stage7-restore-failure") throw error;
    return { ok: false, errors: [error.message || "Не удалось восстановить резервную копию"], counts: validation.counts };
  }
  return { ok: true, counts: validation.counts, exportedAt: validation.payload.exportedAt, clientPreferences: validation.payload.settings.find((item) => item.key === "clientPreferences")?.value ?? null };
}

function dateOffsetIso(days, reference = new Date()) { const value = new Date(reference); value.setHours(12, 0, 0, 0); value.setDate(value.getDate() + days); return value.toISOString().slice(0, 10); }
function shiftIsoDate(value, days) { const date = new Date(`${value}T12:00:00`); date.setDate(date.getDate() + days); return date.toISOString().slice(0, 10); }
function previousWeekdayIso(weekday, reference = new Date()) { const date = new Date(reference); date.setHours(12, 0, 0, 0); let offset = (date.getDay() - weekday + 7) % 7; if (offset === 0) offset = 7; date.setDate(date.getDate() - offset); return date.toISOString().slice(0, 10); }
function demoPayment(id, order, title, date, mode, percentBasisPoints, amountMinor = 0, comment = "Демонстрационный платёж") { return { id, order, title, comment, plannedDate: date, inputMode: mode, percentBasisPoints, amountMinor }; }
function demoRate(currency, exchangeRateHundredths, exchangeRateDate, exchangeRateEffectiveDate = exchangeRateDate) { return { currency, exchangeRateHundredths, exchangeRate: exchangeRateHundredths / 100, exchangeRateDate, exchangeRateEffectiveDate }; }

async function clearExistingDemoRecords(db) {
  const demoProjects = (await db.projects.toArray()).filter((item) => item.isDemo);
  if (demoProjects.length) await db.projects.bulkDelete(demoProjects.map((item) => item.id));
  const remainingProjects = await db.projects.toArray(); let retainedDirectories = 0;
  for (const [section, relation] of [["customers", "customerId"], ["managers", "managerId"], ["organizations", "organizationId"]]) {
    for (const record of (await db[section].toArray()).filter((item) => item.isDemo)) {
      if (remainingProjects.some((project) => project[relation] === record.id)) { await db[section].put({ ...record, isDemo: false, updatedAt: nowIso() }); retainedDirectories += 1; }
      else await db[section].delete(record.id);
    }
  }
  const demoViews = (await db.savedViews.toArray()).filter((item) => item.isDemo);
  if (demoViews.length) await db.savedViews.bulkDelete(demoViews.map((item) => item.id));
  return { removedProjects: demoProjects.length, retainedDirectories };
}

async function safePutDemoDirectories(table, records) {
  const existing = await table.bulkGet(records.map((record) => record.id));
  const protectedIds = new Set(existing.filter((record) => record && !record.isDemo).map((record) => record.id));
  const writable = records.filter((record) => !protectedIds.has(record.id));
  if (writable.length) await table.bulkPut(writable);
  return protectedIds.size;
}

export async function seedDemoData() {
  const db = getDatabase(); const now = nowIso(); const year = new Date().getFullYear();
  return db.transaction("rw", db.projects, db.customers, db.managers, db.organizations, db.savedViews, db.meta, async () => {
    const cleanup = await clearExistingDemoRecords(db);
    let info = (await db.meta.get("demoSeedInfo"))?.value; const userProjects = (await db.projects.toArray()).filter((item) => !item.isDemo); const existingNumbers = new Set(userProjects.filter((item) => item.tkpNumber).map((item) => item.tkpNumber));
    const infoIsCurrent = info?.version === DEMO_DATA_VERSION && info.year === year && info.numbers?.length === DEMO_PROJECT_COUNT && !info.numbers.some((number) => existingNumbers.has(number));
    if (!infoIsCurrent) {
      const prefix = `ТКП-${year}-`; const projectMaximum = userProjects.reduce((value, item) => { const suffix = item.tkpNumber?.startsWith(prefix) ? Number(item.tkpNumber.slice(prefix.length)) : 0; return Number.isInteger(suffix) ? Math.max(value, suffix) : value; }, 0); const counter = await db.meta.get(`tkpCounter:${year}`); const maximum = Math.max(projectMaximum, Number(counter?.value) || 0); info = { version: DEMO_DATA_VERSION, year, projectCount: DEMO_PROJECT_COUNT, numbers: Array.from({ length: DEMO_PROJECT_COUNT }, (_, index) => `${prefix}${String(maximum + index + 1).padStart(3, "0")}`) }; await db.meta.put({ key: "demoSeedInfo", value: info, updatedAt: now }); await db.meta.put({ key: `tkpCounter:${year}`, value: maximum + DEMO_PROJECT_COUNT, updatedAt: now });
    }
    const customers = [
      { id: "demo-v2-customer-1", name: "ООО «УралМашСервис»", taxId: "6671001001", contactPerson: "Елена Смирнова", phone: "+7 900 100-10-01", email: "uralmash@example.test", isActive: true, isDemo: true, createdAt: now, updatedAt: now },
      { id: "demo-v2-customer-2", name: "АО «Северные покрытия»", taxId: "6671001002", contactPerson: "Ольга Волкова", phone: "+7 900 100-10-02", email: "coatings@example.test", isActive: true, isDemo: true, createdAt: now, updatedAt: now },
      { id: "demo-v2-customer-3", name: "ТОО «КазТехПром»", taxId: "KZ00001003", contactPerson: "Арман Садыков", phone: "+7 700 100-10-03", email: "kaztech@example.test", isActive: true, isDemo: true, createdAt: now, updatedAt: now },
      { id: "demo-v2-customer-4", name: "ООО «ПромИнжиниринг»", taxId: "6671001004", contactPerson: "Павел Морозов", phone: "+7 900 100-10-04", email: "engineering@example.test", isActive: true, isDemo: true, createdAt: now, updatedAt: now },
      { id: "demo-v2-customer-5", name: "ООО «Вектор Лаб»", taxId: "6671001005", contactPerson: "Мария Крылова", phone: "+7 900 100-10-05", email: "vector-lab@example.test", isActive: true, isDemo: true, createdAt: now, updatedAt: now },
      { id: "demo-v2-customer-6", name: "ООО «ТехноСклад»", taxId: "6671001006", contactPerson: "Сергей Орлов", phone: "+7 900 100-10-06", email: "warehouse@example.test", isActive: true, isDemo: true, createdAt: now, updatedAt: now },
    ];
    const managers = [{ id: "demo-v2-manager-1", name: "Анна Демина", isActive: true, isDemo: true, createdAt: now, updatedAt: now }, { id: "demo-v2-manager-2", name: "Максим Орлов", isActive: true, isDemo: true, createdAt: now, updatedAt: now }, { id: "demo-v2-manager-3", name: "Ирина Соколова", isActive: true, isDemo: true, createdAt: now, updatedAt: now }];
    const organizations = [{ id: "demo-v2-organization-1", name: "ООО «Промышленные решения»", isActive: true, isDemo: true, createdAt: now, updatedAt: now }, { id: "demo-v2-organization-2", name: "ООО «Инженерные системы»", isActive: true, isDemo: true, createdAt: now, updatedAt: now }, { id: "demo-v2-organization-3", name: "ООО «Экспорт Трейд»", isActive: true, isDemo: true, createdAt: now, updatedAt: now }];
    const c = (index) => `demo-v2-customer-${index}`; const m = (index) => `demo-v2-manager-${index}`; const o = (index) => `demo-v2-organization-${index}`;
    const base = (index, input) => projectDefaults({ id: `demo-v2-project-${index + 1}`, tkpNumber: info.numbers[index], isDemo: true, isDraft: false, isArchived: false, revisionNumber: 1, ...input, createdAt: now });
    const exactRateDate = dateOffsetIso(-1); const weekendRateDate = previousWeekdayIso(0); const weekendEffectiveDate = shiftIsoDate(weekendRateDate, -2);
    const projects = [
      base(0, { customerId: c(1), managerId: m(1), organizationId: o(1), status: "Новая заявка", description: "[Демо] Срочная поставка насосного агрегата", salesDirection: "Комплектующие", probability: 10, taxRegion: "RUSSIA", currency: "RUB", exchangeRateHundredths: 100, requestReceivedDate: dateOffsetIso(-3), initialProposalSentDate: dateOffsetIso(2), plannedContractDate: dateOffsetIso(20), plannedShipmentDate: dateOffsetIso(45), plannedDocumentsCloseDate: dateOffsetIso(55), contractAmountNetMinor: 85000000, marginBasisPoints: 1800, payments: [demoPayment("demo-v2-payment-1-1", 1, "Оплата 100%", dateOffsetIso(60), "PERCENT", 10000)] }),
      base(1, { customerId: c(2), managerId: m(2), organizationId: o(2), status: "Подготовка ТКП", description: "[Демо] Модернизация линии дозирования", salesDirection: "Инжиниринг", probability: 30, revisionNumber: 2, lastProposalRevisionDate: dateOffsetIso(-1), taxRegion: "RUSSIA", ...demoRate("EUR", 10550, exactRateDate), requestReceivedDate: dateOffsetIso(-15), initialProposalSentDate: dateOffsetIso(-2), plannedContractDate: dateOffsetIso(18), plannedShipmentDate: dateOffsetIso(50), plannedDocumentsCloseDate: dateOffsetIso(65), contractAmountNetMinor: 12500000, marginBasisPoints: 2400, payments: [demoPayment("demo-v2-payment-2-1", 1, "Аванс 50%", dateOffsetIso(25), "PERCENT", 5000)] }),
      base(2, { customerId: c(3), managerId: m(3), organizationId: o(1), status: "ТКП отправлено", description: "[Демо] Экспорт лакокрасочных материалов в Казахстан", salesDirection: "ЛКМ и химия", probability: 50, taxRegion: "EAEU", ...demoRate("USD", 9250, exactRateDate), requestReceivedDate: dateOffsetIso(-20), initialProposalSentDate: dateOffsetIso(-10), plannedContractDate: dateOffsetIso(5), plannedShipmentDate: dateOffsetIso(28), plannedDocumentsCloseDate: dateOffsetIso(35), contractAmountNetMinor: 7500000, marginBasisPoints: 2200, payments: [demoPayment("demo-v2-payment-3-1", 1, "Аванс 30%", dateOffsetIso(10), "PERCENT", 3000), demoPayment("demo-v2-payment-3-2", 2, "После отгрузки 70%", dateOffsetIso(45), "PERCENT", 7000)] }),
      base(3, { customerId: c(4), managerId: m(1), organizationId: o(2), status: "Переговоры", description: "[Демо] Инжиниринг участка подготовки поверхности", salesDirection: "Инжиниринг", probability: 70, revisionNumber: 3, lastProposalRevisionDate: dateOffsetIso(-5), taxRegion: "RUSSIA", ...demoRate("EUR", 10550, weekendRateDate, weekendEffectiveDate), requestReceivedDate: dateOffsetIso(-30), initialProposalSentDate: dateOffsetIso(-22), plannedContractDate: dateOffsetIso(3), plannedShipmentDate: dateOffsetIso(25), plannedDocumentsCloseDate: dateOffsetIso(40), contractAmountNetMinor: 4200000, marginBasisPoints: 2800, payments: [demoPayment("demo-v2-payment-4-1", 1, "Аванс 40%", dateOffsetIso(7), "PERCENT", 4000), demoPayment("demo-v2-payment-4-2", 2, "После поставки 30%", dateOffsetIso(30), "PERCENT", 3000), demoPayment("demo-v2-payment-4-3", 3, "После пусконаладки 30%", dateOffsetIso(55), "PERCENT", 3000)] }),
      base(4, { customerId: c(1), managerId: m(2), organizationId: o(1), status: "Договор", description: "[Демо] Комплект промышленной автоматики", salesDirection: "Комплектующие", probability: 100, taxRegion: "RUSSIA", currency: "RUB", exchangeRateHundredths: 100, requestReceivedDate: dateOffsetIso(-45), initialProposalSentDate: dateOffsetIso(-35), plannedContractDate: dateOffsetIso(-10), plannedShipmentDate: dateOffsetIso(7), plannedDocumentsCloseDate: dateOffsetIso(25), contractAmountNetMinor: 1250000000, marginBasisPoints: 1600, payments: [demoPayment("demo-v2-payment-5-1", 1, "Аванс фиксированной суммой", dateOffsetIso(-3), "AMOUNT", 2500, 381250000), demoPayment("demo-v2-payment-5-2", 2, "Перед отгрузкой 35%", dateOffsetIso(15), "PERCENT", 3500), demoPayment("demo-v2-payment-5-3", 3, "Финальный платёж 40%", dateOffsetIso(45), "PERCENT", 4000)] }),
      base(5, { customerId: c(5), managerId: m(3), organizationId: o(3), status: "Реализация", description: "[Демо] Лабораторное оборудование для предприятия ЕАЭС", salesDirection: "Прочие", probability: 90, taxRegion: "EAEU", ...demoRate("CNY", 1280, exactRateDate), requestReceivedDate: dateOffsetIso(-60), initialProposalSentDate: dateOffsetIso(-50), plannedContractDate: dateOffsetIso(-30), plannedShipmentDate: dateOffsetIso(-1), plannedDocumentsCloseDate: dateOffsetIso(14), contractAmountNetMinor: 68000000, marginBasisPoints: 2000, payments: [demoPayment("demo-v2-payment-6-1", 1, "Аванс 30%", dateOffsetIso(-20), "PERCENT", 3000), demoPayment("demo-v2-payment-6-2", 2, "Платёж сегодня 40%", dateOffsetIso(0), "PERCENT", 4000), demoPayment("demo-v2-payment-6-3", 3, "После закрытия документов 30%", dateOffsetIso(35), "PERCENT", 3000)] }),
      base(6, { customerId: c(1), managerId: m(1), organizationId: o(1), status: "Завершён", description: "[Демо] Поставка промышленных фильтров", salesDirection: "Комплектующие", probability: 100, taxRegion: "RUSSIA", currency: "RUB", exchangeRateHundredths: 100, requestReceivedDate: dateOffsetIso(-120), initialProposalSentDate: dateOffsetIso(-110), plannedContractDate: dateOffsetIso(-90), plannedShipmentDate: dateOffsetIso(-60), plannedDocumentsCloseDate: dateOffsetIso(-45), contractAmountNetMinor: 240000000, marginBasisPoints: 1400, payments: [demoPayment("demo-v2-payment-7-1", 1, "Оплата 100%", dateOffsetIso(-30), "PERCENT", 10000)] }),
      base(7, { customerId: c(2), managerId: m(2), organizationId: o(3), status: "Проигран", description: "[Демо] Тендер на окрасочную камеру", salesDirection: "ЛКМ и химия", probability: 70, taxRegion: "RUSSIA", ...demoRate("EUR", 10550, dateOffsetIso(-10)), requestReceivedDate: dateOffsetIso(-50), initialProposalSentDate: dateOffsetIso(-40), plannedContractDate: dateOffsetIso(-5), plannedShipmentDate: dateOffsetIso(25), plannedDocumentsCloseDate: dateOffsetIso(40), contractAmountNetMinor: 8500000, marginBasisPoints: 2300, payments: [demoPayment("demo-v2-payment-8-1", 1, "Оплата 100%", dateOffsetIso(20), "PERCENT", 10000)] }),
      base(8, { customerId: c(4), managerId: m(3), organizationId: o(2), status: "Заморожен", description: "[Демо] Реконструкция складского комплекса", salesDirection: "Инжиниринг", probability: 50, taxRegion: "RUSSIA", currency: "RUB", exchangeRateHundredths: 100, requestReceivedDate: dateOffsetIso(-40), initialProposalSentDate: dateOffsetIso(-32), plannedContractDate: dateOffsetIso(30), plannedShipmentDate: dateOffsetIso(70), plannedDocumentsCloseDate: dateOffsetIso(85), contractAmountNetMinor: 310000000, marginBasisPoints: 1900, payments: [demoPayment("demo-v2-payment-9-1", 1, "Аванс 50%", dateOffsetIso(35), "PERCENT", 5000), demoPayment("demo-v2-payment-9-2", 2, "Финальный платёж 50%", dateOffsetIso(75), "PERCENT", 5000)] }),
      base(9, { customerId: c(3), managerId: m(1), organizationId: o(3), status: "Отменён", description: "[Демо] Поставка химических реагентов", salesDirection: "ЛКМ и химия", probability: 90, taxRegion: "EAEU", ...demoRate("USD", 9250, dateOffsetIso(-10)), requestReceivedDate: dateOffsetIso(-25), initialProposalSentDate: dateOffsetIso(-18), plannedContractDate: dateOffsetIso(15), plannedShipmentDate: dateOffsetIso(45), plannedDocumentsCloseDate: dateOffsetIso(60), contractAmountNetMinor: 4500000, marginBasisPoints: 2000, payments: [demoPayment("demo-v2-payment-10-1", 1, "Оплата 100%", dateOffsetIso(30), "PERCENT", 10000)] }),
      projectDefaults({ id: "demo-v2-project-11", tkpNumber: null, isDemo: true, isDraft: true, isArchived: false, customerId: c(5), managerId: m(2), organizationId: o(2), status: "Новая заявка", description: "[Демо] Предварительная заявка без бюджета", salesDirection: "Прочие", probability: 50, taxRegion: "RUSSIA", currency: "RUB", payments: [], createdAt: now }),
      base(11, { customerId: c(6), managerId: m(3), organizationId: o(3), status: "Завершён", isArchived: true, description: "[Демо] Архивный проект сервисного обслуживания", salesDirection: "Прочие", probability: 100, taxRegion: "EAEU", ...demoRate("EUR", 10550, dateOffsetIso(-40)), requestReceivedDate: dateOffsetIso(-180), initialProposalSentDate: dateOffsetIso(-170), plannedContractDate: dateOffsetIso(-150), plannedShipmentDate: dateOffsetIso(-120), plannedDocumentsCloseDate: dateOffsetIso(-100), contractAmountNetMinor: 12000000, marginBasisPoints: 1700, payments: [demoPayment("demo-v2-payment-12-1", 1, "Оплата 100%", dateOffsetIso(-90), "PERCENT", 10000)] }),
    ];
    const protectedDirectories = (await safePutDemoDirectories(db.customers, customers)) + (await safePutDemoDirectories(db.managers, managers)) + (await safePutDemoDirectories(db.organizations, organizations)); await db.projects.bulkPut(projects); await touchDataChanged(db); return { ok: true, version: DEMO_DATA_VERSION, projects: projects.length, numbers: info.numbers, replacedProjects: cleanup.removedProjects, retainedDirectories: cleanup.retainedDirectories + protectedDirectories };
  });
}

export async function removeDemoData() {
  const db = getDatabase();
  return db.transaction("rw", db.projects, db.customers, db.managers, db.organizations, db.savedViews, db.meta, async () => {
    const demoProjects = (await db.projects.toArray()).filter((item) => item.isDemo); await db.projects.bulkDelete(demoProjects.map((item) => item.id)); const remaining = await db.projects.toArray(); let retainedDirectories = 0;
    for (const [section, relation] of [["customers", "customerId"], ["managers", "managerId"], ["organizations", "organizationId"]]) for (const record of (await db[section].toArray()).filter((item) => item.isDemo)) { if (remaining.some((project) => project[relation] === record.id)) { await db[section].put({ ...record, isDemo: false, updatedAt: nowIso() }); retainedDirectories += 1; } else await db[section].delete(record.id); }
    const demoViews = (await db.savedViews.toArray()).filter((item) => item.isDemo); if (demoViews.length) await db.savedViews.bulkDelete(demoViews.map((item) => item.id)); await touchDataChanged(db); return { ok: true, removedProjects: demoProjects.length, retainedDirectories };
  });
}

export async function getDemoStatus() { const projects = (await getDatabase().projects.toArray()).filter((item) => item.isDemo); const info = (await getDatabase().meta.get("demoSeedInfo"))?.value; const version = Number(info?.version) || (projects.length ? 1 : 0); const current = projects.length === DEMO_PROJECT_COUNT && version === DEMO_DATA_VERSION; return { projectCount: projects.length, loaded: projects.length > 0, version, currentVersion: DEMO_DATA_VERSION, current, updateAvailable: projects.length > 0 && !current }; }

const nowIso = () => new Date().toISOString();
async function touchDataChanged(db = getDatabase()) { await db.meta.put({ key: "dataChangedAt", value: nowIso(), updatedAt: nowIso() }); }

export function evaluateBackupReminder({ firstUsedAt = "", lastBackupAt = "", dataChangedAt = "", remindAfter = "" } = {}, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const calendarDays = (from) => { const parsed = new Date(from); if (!Number.isFinite(parsed.getTime())) return -1; return Math.floor((today - new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate())) / 86400000); };
  if (!dataChangedAt || (lastBackupAt && Date.parse(dataChangedAt) <= Date.parse(lastBackupAt))) return false;
  if (remindAfter && Date.parse(remindAfter) > now.getTime()) return false;
  return calendarDays(lastBackupAt || firstUsedAt) >= 7;
}

export function shouldShowOnboarding({ onboardingCompleted = false, totalData = 0 } = {}) { return !onboardingCompleted && Number(totalData) === 0; }

export async function initializeApplicationState() {
  const db = await initDatabase(); const now = nowIso(); let firstUse = await db.settings.get("firstUsedAt");
  if (!firstUse) { firstUse = { key: "firstUsedAt", value: now, updatedAt: now }; await db.settings.put(firstUse); }
  let onboarding = await db.settings.get("onboardingCompleted"); const totalData = (await Promise.all([db.projects.count(), db.customers.count(), db.managers.count(), db.organizations.count()])).reduce((sum, count) => sum + count, 0);
  if (!onboarding && totalData > 0) { onboarding = { key: "onboardingCompleted", value: true, updatedAt: now }; await db.settings.put(onboarding); }
  const backup = (await db.settings.get("backupState"))?.value ?? {}; const dataChangedAt = (await db.meta.get("dataChangedAt"))?.value ?? "";
  return { firstUsedAt: firstUse.value, onboardingCompleted: Boolean(onboarding?.value), totalData, backup, dataChangedAt, showOnboarding: shouldShowOnboarding({ onboardingCompleted: Boolean(onboarding?.value), totalData }), showBackupReminder: evaluateBackupReminder({ firstUsedAt: firstUse.value, lastBackupAt: backup.lastBackupAt, remindAfter: backup.remindAfter, dataChangedAt }) };
}

export async function completeOnboarding() { const now = nowIso(); await getDatabase().settings.put({ key: "onboardingCompleted", value: true, updatedAt: now }); return { ok: true }; }
export async function getBackupStatus(now = new Date()) { const db = getDatabase(); const firstUsedAt = (await db.settings.get("firstUsedAt"))?.value ?? nowIso(); const backup = (await db.settings.get("backupState"))?.value ?? {}; const dataChangedAt = (await db.meta.get("dataChangedAt"))?.value ?? ""; return { ...backup, firstUsedAt, dataChangedAt, reminderDue: evaluateBackupReminder({ firstUsedAt, lastBackupAt: backup.lastBackupAt, remindAfter: backup.remindAfter, dataChangedAt }, now) }; }
export async function markBackupCreated(exportedAt = nowIso()) { const db = getDatabase(); const dataChangedAt = (await db.meta.get("dataChangedAt"))?.value ?? ""; await db.settings.put({ key: "backupState", value: { lastBackupAt: exportedAt, lastBackupDataChangedAt: dataChangedAt, remindAfter: "" }, updatedAt: nowIso() }); return getBackupStatus(); }
export async function remindBackupTomorrow(now = new Date()) { const db = getDatabase(); const current = (await db.settings.get("backupState"))?.value ?? {}; const remindAfter = new Date(now.getTime() + 86400000).toISOString(); await db.settings.put({ key: "backupState", value: { ...current, remindAfter }, updatedAt: nowIso() }); return { ok: true, remindAfter }; }
function directoryTable(type) {
  if (!DIRECTORY_CONFIG[type]) throw new Error(`Неизвестный справочник: ${type}`);
  return getDatabase().table(type);
}

function normalizeDirectoryRecord(type, input, existing = null) {
  const name = String(input.name ?? "").trim().replace(/\s+/g, " ");
  const errors = {};
  const maxName = type === "managers" ? 150 : 200;
  if (name.length < 2 || name.length > maxName) errors.name = `Введите от 2 до ${maxName} символов`;
  const record = { id: existing?.id ?? input.id ?? createId(), name, isActive: input.isActive ?? existing?.isActive ?? true, createdAt: existing?.createdAt ?? nowIso(), updatedAt: nowIso() };
  if (type === "customers") {
    Object.assign(record, { taxId: normalizeTaxId(input.taxId), contactPerson: String(input.contactPerson ?? "").trim(), phone: String(input.phone ?? "").trim(), email: String(input.email ?? "").trim() });
    if (!record.taxId || record.taxId.length > 20) errors.taxId = "Введите ИНН длиной до 20 символов";
    if (record.contactPerson.length < 2 || record.contactPerson.length > 150) errors.contactPerson = "Введите от 2 до 150 символов";
    if (record.phone.length < 5 || record.phone.length > 30 || !/^[+()\-\d\s]+$/.test(record.phone)) errors.phone = "Проверьте номер телефона";
    if (!validateEmail(record.email)) errors.email = "Проверьте электронную почту";
  }
  return { record, errors };
}

export async function listDirectory(type, query = "") {
  const needle = String(query).trim().toLocaleLowerCase("ru-RU");
  return (await directoryTable(type).toArray())
    .filter((record) => !needle || [record.name, record.taxId, record.contactPerson, record.phone, record.email].filter(Boolean).some((value) => String(value).toLocaleLowerCase("ru-RU").includes(needle)))
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name, "ru"));
}

export async function findDirectoryDuplicate(type, input, excludedId = null) {
  if (type === "managers") return null;
  const normalizedName = normalizeName(input.name);
  return (await directoryTable(type).toArray()).find((record) => record.id !== excludedId && normalizeName(record.name) === normalizedName) ?? null;
}

export async function saveDirectory(type, input, { allowDuplicate = false } = {}) {
  const table = directoryTable(type);
  const existing = input.id ? await table.get(input.id) : null;
  const { record, errors } = normalizeDirectoryRecord(type, input, existing);
  if (type === "customers" && record.taxId) {
    const sameTaxId = await table.where("taxId").equals(record.taxId).first();
    if (sameTaxId && sameTaxId.id !== record.id) errors.taxId = "Заказчик с таким ИНН уже существует";
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  const duplicate = await findDirectoryDuplicate(type, record, record.id);
  if (duplicate && !allowDuplicate) return { ok: false, duplicate };
  await table.put(record);
  await touchDataChanged();
  return { ok: true, record };
}

export async function setDirectoryActive(type, id, isActive) {
  const table = directoryTable(type);
  const record = await table.get(id);
  if (!record) throw new Error("Запись справочника не найдена");
  Object.assign(record, { isActive: Boolean(isActive), updatedAt: nowIso() });
  await table.put(record);
  await touchDataChanged();
  return record;
}

export async function directoryUsage(type, id) {
  const config = DIRECTORY_CONFIG[type];
  if (!config) throw new Error(`Неизвестный справочник: ${type}`);
  return getDatabase().projects.where(config.relation).equals(id).count();
}

export async function deleteDirectory(type, id) {
  const usedBy = await directoryUsage(type, id);
  if (usedBy) return { ok: false, usedBy, reason: "used" };
  await directoryTable(type).delete(id);
  await touchDataChanged();
  return { ok: true };
}

function projectDefaults(input = {}) {
  const now = nowIso();
  const record = {
    id: input.id ?? createId(), tkpNumber: input.tkpNumber ?? null, isDraft: input.isDraft ?? true, isArchived: input.isArchived ?? false,
    taxRegion: input.taxRegion ?? "RUSSIA", managerId: input.managerId ?? "", customerId: input.customerId ?? "", status: input.status ?? "Новая заявка",
    description: input.description ?? "", salesDirection: input.salesDirection ?? "", organizationId: input.organizationId ?? "", probability: Number(input.probability ?? 50),
    revisionNumber: Number(input.revisionNumber ?? 1), requestReceivedDate: input.requestReceivedDate ?? "", initialProposalSentDate: input.initialProposalSentDate ?? "",
    lastProposalRevisionDate: input.lastProposalRevisionDate ?? "", plannedContractDate: input.plannedContractDate ?? "", plannedShipmentDate: input.plannedShipmentDate ?? "", plannedDocumentsCloseDate: input.plannedDocumentsCloseDate ?? "",
    currency: input.currency ?? "RUB",
    exchangeRateHundredths: input.currency === "RUB" ? 100 : input.exchangeRateHundredths ?? null,
    exchangeRate: input.currency === "RUB" ? 1 : input.exchangeRate ?? null,
    exchangeRateDate: input.currency === "RUB" ? "" : input.exchangeRateDate ?? "",
    exchangeRateEffectiveDate: input.currency === "RUB" ? "" : input.exchangeRateEffectiveDate ?? "",
    contractAmountNetMinor: input.contractAmountNetMinor ?? input.contractAmountMinor ?? null,
    marginBasisPoints: input.marginBasisPoints ?? null,
    payments: Array.isArray(input.payments) ? structuredClone(input.payments) : [], isDemo: Boolean(input.isDemo), ownerId: input.ownerId ?? null, createdBy: input.createdBy ?? null, updatedBy: input.updatedBy ?? null,
    createdAt: input.createdAt ?? now, updatedAt: now,
  };
  const financials = calculateProjectFinancials(record);
  const schedule = paymentScheduleSummary(record.payments, financials.contractAmountGrossMinor);
  Object.assign(record, financials, {
    currency: input.currency ?? "RUB",
    marginBasisPoints: input.marginBasisPoints ?? null,
    marginPercent: input.marginBasisPoints === null || input.marginBasisPoints === undefined ? null : financials.marginPercent,
    payments: schedule.payments,
    paymentScheduleStatus: schedule.status,
  });
  return record;
}

async function reserveTkpNumber(year) {
  const db = getDatabase();
  const key = `tkpCounter:${year}`;
  const meta = await db.meta.get(key);
  const prefix = `ТКП-${year}-`;
  const maximumStored = (await db.projects.toArray()).reduce((maximum, project) => {
    if (!project.tkpNumber?.startsWith(prefix)) return maximum;
    const suffix = Number(project.tkpNumber.slice(prefix.length));
    return Number.isInteger(suffix) ? Math.max(maximum, suffix) : maximum;
  }, 0);
  const next = Math.max(Number(meta?.value) || 0, maximumStored) + 1;
  await db.meta.put({ key, value: next, updatedAt: nowIso() });
  return `${prefix}${String(next).padStart(3, "0")}`;
}

export function validateProjectForSave(input) {
  const record = projectDefaults(input);
  const financial = validateFinancialProject(record);
  return { ...validateBaseProject(record), ...financial.errors };
}

export async function saveProject(input, { asDraft = true } = {}) {
  const db = getDatabase();
  return db.transaction("rw", db.projects, db.meta, async () => {
    const existing = input.id ? await db.projects.get(input.id) : null;
    const record = projectDefaults({ ...existing, ...input, createdAt: existing?.createdAt });
    record.isDraft = Boolean(asDraft);
    if (!record.isDraft) {
      const financialValidation = validateFinancialProject(record);
      const errors = { ...validateBaseProject(record), ...financialValidation.errors };
      if (Object.keys(errors).length) return { ok: false, errors };
      record.paymentScheduleStatus = financialValidation.schedule.status;
    }
    if (!record.tkpNumber && record.requestReceivedDate) {
      const year = Number(record.requestReceivedDate.slice(0, 4));
      if (Number.isInteger(year) && year >= 1900 && year <= 9999) record.tkpNumber = await reserveTkpNumber(year);
    }
    await db.projects.put(record);
    await touchDataChanged(db);
    const warnings = record.isDraft ? [] : validateFinancialProject(record).warnings;
    return { ok: true, record, warnings };
  });
}

export async function listProjects({ archived = false } = {}) {
  return (await getDatabase().projects.toArray())
    .filter((project) => Boolean(project.isArchived) === Boolean(archived))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
export async function getProject(id) { return getDatabase().projects.get(id); }
export async function setProjectArchived(id, isArchived) {
  const table = getDatabase().projects;
  const record = await table.get(id);
  if (!record) throw new Error("Проект не найден");
  Object.assign(record, { isArchived: Boolean(isArchived), updatedAt: nowIso() });
  await table.put(record);
  await touchDataChanged();
  return record;
}
export async function copyProject(id) {
  const source = await getProject(id);
  if (!source) throw new Error("Проект не найден");
  return saveProject(projectDefaults({ ...source, id: createId(), tkpNumber: null, isDraft: true, isArchived: false, createdAt: nowIso(), payments: source.payments.map((payment) => ({ ...payment, id: createId() })) }), { asDraft: true });
}
export async function deleteProject(id) { await getDatabase().projects.delete(id); await touchDataChanged(); return { ok: true }; }

export async function updateProjectEventDate(id, eventType, paymentId, plannedDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(plannedDate ?? ""))) throw new Error("Укажите корректную дату");
  const project = await getProject(id); if (!project) throw new Error("Проект не найден");
  const fields = { proposal: "initialProposalSentDate", contract: "plannedContractDate", shipment: "plannedShipmentDate", documents: "plannedDocumentsCloseDate" };
  if (eventType === "payment") {
    const payment = project.payments.find((item) => item.id === paymentId); if (!payment) throw new Error("Платёж не найден"); payment.plannedDate = plannedDate;
  } else {
    const field = fields[eventType]; if (!field) throw new Error("Неизвестный тип события"); project[field] = plannedDate;
  }
  const result = await saveProject(project, { asDraft: project.isDraft });
  if (!result.ok) throw new Error(Object.values(result.errors ?? {})[0] || "Не удалось сохранить дату");
  return result.record;
}

export async function importCsvGroups(groups, { clearEmpty = false } = {}) {
  const db = await initDatabase(); const results = [];
  const storageField = (field) => ({ exchangeRate: "exchangeRateHundredths", contractAmountNet: "contractAmountNetMinor", marginPercent: "marginBasisPoints" })[field] ?? field;
  for (const group of groups.filter((item) => item.importable)) {
    try {
      const record = await db.transaction("rw", db.projects, db.customers, db.managers, db.organizations, db.meta, async () => {
        const existing = group.existingId ? await db.projects.get(group.existingId) : group.tkpNumber ? await db.projects.where("tkpNumber").equals(group.tkpNumber).first() : null;
        const source = structuredClone(group.project);
        const resolveCustomer = async () => {
          if (!source.customerName && existing?.customerId) return existing.customerId;
          if (!source.customerName) return "";
          const records = await db.customers.toArray(); const taxId = normalizeTaxId(source.customerTaxId); const name = normalizeName(source.customerName); let match = taxId ? records.find((item) => normalizeTaxId(item.taxId) === taxId) : null; match ??= records.find((item) => normalizeName(item.name) === name);
          const imported = { ...(match ?? {}), id: match?.id, name: source.customerName, isActive: match?.isActive ?? true };
          for (const [sourceField, targetField] of [["customerTaxId", "taxId"], ["customerContactPerson", "contactPerson"], ["customerPhone", "phone"], ["customerEmail", "email"]]) {
            if (source[sourceField] !== undefined) imported[targetField] = source[sourceField];
            else if (clearEmpty && group.emptyFields?.includes(sourceField)) imported[targetField] = "";
          }
          const saved = await saveDirectory("customers", imported, { allowDuplicate: true }); if (!saved.ok) throw new Error(Object.values(saved.errors ?? {})[0] || "Не удалось сохранить заказчика"); return saved.record.id;
        };
        const resolveNamed = async (tableName, sourceName, existingId) => {
          if (!sourceName && existingId) return existingId; if (!sourceName) return ""; const table = db[tableName]; const records = await table.toArray(); const match = records.find((item) => normalizeName(item.name) === normalizeName(sourceName)); const saved = await saveDirectory(tableName, { ...(match ?? {}), id: match?.id, name: sourceName, isActive: match?.isActive ?? true }, { allowDuplicate: true }); if (!saved.ok) throw new Error(Object.values(saved.errors ?? {})[0] || "Не удалось сохранить справочник"); return saved.record.id;
        };
        const customerId = await resolveCustomer(); const managerId = await resolveNamed("managers", source.managerName, existing?.managerId); const organizationId = await resolveNamed("organizations", source.organizationName, existing?.organizationId);
        for (const helper of ["managerName", "customerName", "customerTaxId", "customerContactPerson", "customerPhone", "customerEmail", "organizationName"]) delete source[helper];
        const input = { ...(existing ?? {}), ...source, id: existing?.id, tkpNumber: existing?.tkpNumber ?? source.tkpNumber ?? null, customerId, managerId, organizationId };
        if (clearEmpty && existing) for (const field of group.emptyFields ?? []) { const target = storageField(field); const numeric = ["probability", "revisionNumber", "exchangeRate", "contractAmountNet", "marginPercent"].includes(field); if (!["tkpNumber", "managerName", "customerName", "customerTaxId", "customerContactPerson", "customerPhone", "customerEmail", "organizationName"].includes(field)) input[target] = numeric ? null : ""; }
        if (!group.hasPaymentColumns && existing) input.payments = existing.payments;
        const saved = await saveProject(input, { asDraft: Boolean(group.isDraft) }); if (!saved.ok) throw new Error(Object.entries(saved.errors).map(([key, value]) => `${key}: ${value}`).join("; ")); await touchDataChanged(db);
        return saved.record;
      });
      results.push({ key: group.key, tkpNumber: record.tkpNumber, ok: true, action: group.action, id: record.id });
    } catch (error) { results.push({ key: group.key, tkpNumber: group.tkpNumber, ok: false, action: group.action, message: error.message }); }
  }
  return { ok: results.every((item) => item.ok), results, created: results.filter((item) => item.ok && item.action === "create").length, updated: results.filter((item) => item.ok && item.action === "update").length, failed: results.filter((item) => !item.ok).length };
}

export async function listSavedViews() {
  return (await getDatabase().savedViews.toArray()).sort((a, b) => a.name.localeCompare(b.name, "ru"));
}

export async function saveSavedView(input) {
  const name = String(input.name ?? "").trim();
  if (name.length < 2 || name.length > 80) return { ok: false, errors: { name: "Введите от 2 до 80 символов" } };
  const existing = input.id ? await getDatabase().savedViews.get(input.id) : null;
  const duplicate = (await getDatabase().savedViews.toArray()).find((view) => view.id !== input.id && view.name.toLocaleLowerCase("ru-RU") === name.toLocaleLowerCase("ru-RU"));
  if (duplicate) return { ok: false, errors: { name: "Представление с таким названием уже существует" } };
  const now = nowIso();
  const record = { id: existing?.id ?? createId(), name, preset: input.preset ?? "active", query: input.query ?? "", filters: structuredClone(input.filters ?? {}), sort: structuredClone(input.sort ?? {}), visibleColumns: [...(input.visibleColumns ?? [])], columnOrder: [...(input.columnOrder ?? [])], pinnedCount: Number(input.pinnedCount) || 0, createdAt: existing?.createdAt ?? now, updatedAt: now };
  await getDatabase().savedViews.put(record);
  await touchDataChanged();
  return { ok: true, record };
}

export async function deleteSavedView(id) {
  await getDatabase().savedViews.delete(id);
  await touchDataChanged();
  return { ok: true };
}

function diagnosticsFixture(tableName, token) {
  const now = nowIso();
  const fixtures = {
    projects: { id: `${token}:project`, tkpNumber: `DIAG-${token}`, isDraft: true, isArchived: false, updatedAt: now },
    customers: { id: `${token}:customer`, taxId: `DIAG-${token}`, name: "Диагностика", isActive: true, updatedAt: now },
    managers: { id: `${token}:manager`, name: `Диагностика ${token}`, isActive: true, updatedAt: now },
    organizations: { id: `${token}:organization`, name: `Диагностика ${token}`, isActive: true, updatedAt: now },
    savedViews: { id: `${token}:view`, name: `Диагностика ${token}`, updatedAt: now }, settings: { key: `${token}:setting`, value: true, updatedAt: now }, meta: { key: `${token}:meta`, value: 1, updatedAt: now },
  };
  return fixtures[tableName];
}
const primaryKeyOf = (name, record) => name === "settings" || name === "meta" ? record.key : record.id;

export async function runStorageDiagnostics() {
  const db = await initDatabase();
  const token = `diagnostic-${createId()}`;
  const countsBefore = await getDatabaseSummary();
  const checks = [];
  try {
    await db.transaction("rw", TABLE_NAMES.map((name) => db.table(name)), async () => {
      for (const name of TABLE_NAMES) {
        const table = db.table(name); const fixture = diagnosticsFixture(name, token); const key = primaryKeyOf(name, fixture);
        await table.add(fixture); if (!(await table.get(key))) throw new Error(`Запись не прочитана из ${name}`);
        await table.update(key, { diagnosticVersion: 2 }); if ((await table.get(key)).diagnosticVersion !== 2) throw new Error(`Запись не обновлена в ${name}`);
        await table.delete(key); if (await table.get(key)) throw new Error(`Запись не удалена из ${name}`); checks.push(`${name}:crud`);
      }
      throw new Error("planned-diagnostics-rollback");
    });
  } catch (error) { if (error.message !== "planned-diagnostics-rollback") throw error; }
  if (JSON.stringify(countsBefore) !== JSON.stringify(await getDatabaseSummary())) throw new Error("Диагностика изменила локальную базу");
  checks.push("transaction:rollback");
  return { ok: true, checks, tableCount: TABLE_NAMES.length, database: DB_NAME, version: DB_VERSION };
}

export async function runStage2Diagnostics() {
  const db = await initDatabase(); const countsBefore = await getDatabaseSummary(); const checks = []; const token = createId().slice(0, 8);
  try {
    await db.transaction("rw", db.projects, db.customers, db.managers, db.organizations, db.meta, async () => {
      const customer = (await saveDirectory("customers", { name: `ООО Диагностика ${token}`, taxId: token, contactPerson: "Тест", phone: "+7 900 000-00-00", email: `${token}@example.test` })).record;
      const manager = (await saveDirectory("managers", { name: `Менеджер ${token}` })).record;
      const organization = (await saveDirectory("organizations", { name: `ООО «Организация ${token}»` })).record;
      if (!(await findDirectoryDuplicate("organizations", { name: `  ооо “организация ${token}”  ` }))) throw new Error("Не найден дубль организации");
      if ((await listDirectory("customers", token)).length !== 1) throw new Error("Поиск по справочнику не нашёл запись");
      await setDirectoryActive("managers", manager.id, false); if ((await directoryTable("managers").get(manager.id)).isActive) throw new Error("Деактивация не сохранена");
      await setDirectoryActive("managers", manager.id, true);
      const unused = (await saveDirectory("organizations", { name: `Неиспользуемая ${token}` })).record;
      if (!(await deleteDirectory("organizations", unused.id)).ok) throw new Error("Неиспользуемая запись не удалена");
      checks.push("directories:crud-search-duplicates");
      const base = { taxRegion: "RUSSIA", managerId: manager.id, customerId: customer.id, status: "Новая заявка", description: "Диагностический проект", salesDirection: "Инжиниринг", organizationId: organization.id, probability: 50, revisionNumber: 1, requestReceivedDate: "2026-01-02", initialProposalSentDate: "2026-01-03", plannedContractDate: "2026-02-01", plannedShipmentDate: "2026-03-01", plannedDocumentsCloseDate: "2026-03-10", currency: "RUB", exchangeRateHundredths: 100, contractAmountNetMinor: 100000, marginBasisPoints: 1500, payments: [{ id: createId(), order: 1, title: "Оплата", comment: "", plannedDate: "2026-03-15", inputMode: "PERCENT", percentBasisPoints: 10000, amountMinor: 0 }] };
      const draft = (await saveProject({ description: "Частичный черновик" }, { asDraft: true })).record;
      if (draft.tkpNumber !== null) throw new Error("Черновик без даты получил номер");
      if ((await saveProject({ description: "Нельзя завершить" }, { asDraft: false })).ok) throw new Error("Неполный проект прошёл валидацию");
      if (!validateProjectForSave({ ...base, revisionNumber: 0 }).revisionNumber) throw new Error("Редакция меньше 1 не отклонена");
      for (const status of PROJECT_STATUSES) if (Object.keys(validateProjectForSave({ ...base, status })).length) throw new Error(`Не принят статус ${status}`);
      for (const salesDirection of SALES_DIRECTIONS) if (Object.keys(validateProjectForSave({ ...base, salesDirection })).length) throw new Error(`Не принято направление ${salesDirection}`);
      for (const probability of PROBABILITIES) if (Object.keys(validateProjectForSave({ ...base, probability })).length) throw new Error(`Не принята вероятность ${probability}`);
      const first = (await saveProject(base, { asDraft: false })).record;
      const second = (await saveProject({ ...base, id: undefined }, { asDraft: false })).record;
      const otherYear = (await saveProject({ ...base, id: undefined, requestReceivedDate: "2027-01-02" }, { asDraft: false })).record;
      if (!first.tkpNumber.startsWith("ТКП-2026-") || Number(second.tkpNumber.split("-").at(-1)) !== Number(first.tkpNumber.split("-").at(-1)) + 1) throw new Error("Нарушена нумерация");
      if (!otherYear.tkpNumber.startsWith("ТКП-2027-")) throw new Error("Нет отдельного счётчика года");
      if ((await saveProject({ ...first, requestReceivedDate: "2028-01-01" }, { asDraft: false })).record.tkpNumber !== first.tkpNumber) throw new Error("Номер изменился");
      await db.meta.put({ key: "tkpCounter:2030", value: 999 });
      const after999 = (await saveProject({ ...base, id: undefined, requestReceivedDate: "2030-01-02" }, { asDraft: false })).record;
      if (after999.tkpNumber !== "ТКП-2030-1000") throw new Error("Номер не расширился после 999");
      await db.projects.put({ ...projectDefaults(base), id: createId(), tkpNumber: "ТКП-2031-1205", requestReceivedDate: "2031-01-02" });
      const afterImport = (await saveProject({ ...base, id: undefined, requestReceivedDate: "2031-02-02" }, { asDraft: false })).record;
      if (afterImport.tkpNumber !== "ТКП-2031-1206") throw new Error("Не учтён высокий импортированный номер");
      const deletedNumber = (await saveProject({ ...base, id: undefined, requestReceivedDate: "2032-01-02" }, { asDraft: false })).record;
      await deleteProject(deletedNumber.id);
      const afterDelete = (await saveProject({ ...base, id: undefined, requestReceivedDate: "2032-02-02" }, { asDraft: false })).record;
      if (afterDelete.tkpNumber === deletedNumber.tkpNumber) throw new Error("Удалённый номер использован повторно");
      checks.push("projects:draft-validation-numbering");
      const copied = (await copyProject(first.id)).record;
      if (copied.id === first.id || copied.tkpNumber === first.tkpNumber || !copied.isDraft) throw new Error("Некорректная копия");
      await setProjectArchived(first.id, true); if (!(await getProject(first.id)).isArchived) throw new Error("Архив не сохранён");
      await setProjectArchived(first.id, false); if ((await getProject(first.id)).isArchived) throw new Error("Разархивация не сохранена");
      if ((await deleteDirectory("customers", customer.id)).reason !== "used") throw new Error("Использованный заказчик удаляем");
      await deleteProject(copied.id); checks.push("projects:copy-archive-delete-relations");
      throw new Error("planned-stage2-rollback");
    });
  } catch (error) { if (error.message !== "planned-stage2-rollback") throw error; }
  if (JSON.stringify(countsBefore) !== JSON.stringify(await getDatabaseSummary())) throw new Error("Диагностика этапа 2 изменила локальную базу");
  checks.push("stage2:transaction-rollback"); return { ok: true, checks };
}

export async function runStage3Diagnostics() {
  const db = await initDatabase();
  const countsBefore = await getDatabaseSummary();
  const checks = [];
  const token = createId().slice(0, 8);
  try {
    await db.transaction("rw", db.projects, db.customers, db.managers, db.organizations, db.meta, async () => {
      const customer = (await saveDirectory("customers", { name: `Финансы ${token}`, taxId: `F${token}`, contactPerson: "Тест", phone: "+7 900 000-00-00", email: `${token}@finance.test` })).record;
      const manager = (await saveDirectory("managers", { name: `Финансовый тест ${token}` })).record;
      const organization = (await saveDirectory("organizations", { name: `Организация финансы ${token}` })).record;
      const base = {
        taxRegion: "RUSSIA", managerId: manager.id, customerId: customer.id, status: "Переговоры", description: "Проверка финансовой модели",
        salesDirection: "Инжиниринг", organizationId: organization.id, probability: 70, revisionNumber: 1,
        requestReceivedDate: "2035-01-02", initialProposalSentDate: "2035-01-03", plannedContractDate: "2035-02-01", plannedShipmentDate: "2035-03-01", plannedDocumentsCloseDate: "2035-03-10",
        currency: "USD", exchangeRateHundredths: 9050, contractAmountNetMinor: 100000000, marginBasisPoints: 1550,
        payments: [
          { id: createId(), order: 1, title: "Аванс", comment: "", plannedDate: "2035-02-05", inputMode: "PERCENT", percentBasisPoints: 5000, amountMinor: 0 },
          { id: createId(), order: 2, title: "После отгрузки", comment: "", plannedDate: "2035-03-05", inputMode: "AMOUNT", percentBasisPoints: 0, amountMinor: 61000000 },
        ],
      };
      const saved = await saveProject(base, { asDraft: false });
      if (!saved.ok) throw new Error(`Финансовый проект не сохранён: ${JSON.stringify(saved.errors)}`);
      const stored = await getProject(saved.record.id);
      if (stored.contractAmountGrossMinor !== 122000000 || stored.plannedProfitMinor !== 15500000 || stored.contractAmountGrossRubMinor !== 11041000000) throw new Error("Расчётные финансовые поля сохранены неверно");
      if (stored.paymentScheduleStatus !== "FULL" || stored.payments[0].amountMinor !== 61000000 || stored.payments[1].percentBasisPoints !== 5000) throw new Error("Смешанный график сохранён неверно");
      checks.push("finance:persist-derived-mixed");

      const incomplete = await saveProject({ ...base, id: undefined, requestReceivedDate: "2036-01-02", payments: [{ ...base.payments[0], id: createId(), percentBasisPoints: 5000 }] }, { asDraft: false });
      if (!incomplete.ok || !incomplete.warnings.includes("График платежей заполнен не полностью")) throw new Error("Неполный график не сохранён с предупреждением");
      const over = await saveProject({ ...base, id: undefined, requestReceivedDate: "2037-01-02", payments: [{ ...base.payments[1], id: createId(), amountMinor: 122000002 }] }, { asDraft: false });
      if (over.ok || !over.errors.payments) throw new Error("Переполненный график не заблокирован");
      const draft = await saveProject({ currency: "EUR", exchangeRateHundredths: null, contractAmountNetMinor: 0, marginBasisPoints: null, payments: [] }, { asDraft: true });
      if (!draft.ok) throw new Error("Финансово неполный черновик не сохранён");
      checks.push("finance:incomplete-over-draft");

      const twelve = Array.from({ length: 12 }, (_, index) => ({ id: createId(), order: index + 1, title: `Платёж ${index + 1}`, comment: "", plannedDate: "2035-03-05", inputMode: "PERCENT", percentBasisPoints: index === 11 ? 837 : 833, amountMinor: 0 }));
      if (Object.keys(validateFinancialProject({ ...base, payments: twelve }).errors).length) throw new Error("Корректный график из 12 платежей отклонён");
      if (!validateFinancialProject({ ...base, payments: [...twelve, { ...twelve[0], id: createId() }] }).errors.payments) throw new Error("Тринадцатый платёж не заблокирован");
      checks.push("payments:limits-validation");
      throw new Error("planned-stage3-rollback");
    });
  } catch (error) {
    if (error.message !== "planned-stage3-rollback") throw error;
  }
  if (JSON.stringify(countsBefore) !== JSON.stringify(await getDatabaseSummary())) throw new Error("Диагностика этапа 3 изменила локальную базу");
  checks.push("stage3:transaction-rollback");
  return { ok: true, checks };
}

export async function runStage4Diagnostics() {
  const db = await initDatabase(); const countsBefore = await getDatabaseSummary(); const checks = []; const today = "2040-06-10";
  const baseProject = {
    id: "stage4-base", tkpNumber: "ТКП-2040-001", isDraft: false, isArchived: false, status: "Переговоры", description: "Поставка оборудования", salesDirection: "Комплектующие", probability: 70,
    managerId: "manager-1", customerId: "customer-1", organizationId: "organization-1", customerName: "ООО Альфа", customerTaxId: "6677000011", managerName: "Иван Петров", organizationName: "Тестовая организация", searchText: "ТКП-2040-001 ООО Альфа 6677000011 Поставка оборудования Тестовая организация Иван Петров",
    plannedContractDate: "2040-06-20", plannedShipmentDate: "2040-07-20", plannedDocumentsCloseDate: "2040-08-20", initialProposalSentDate: "2040-06-11", updatedAt: "2040-06-01T10:00:00.000Z", currency: "RUB", exchangeRateHundredths: 100, contractAmountNetMinor: 10000000, marginBasisPoints: 1500, paymentScheduleStatus: "FULL",
    payments: [{ id: "payment-1", title: "Аванс", plannedDate: "2040-06-25", inputMode: "PERCENT", percentBasisPoints: 10000, amountMinor: 12200000 }],
  };
  const addDays = (days) => { const value = new Date(`${today}T12:00:00Z`); value.setUTCDate(value.getUTCDate() + days); return value.toISOString().slice(0, 10); };
  for (const [days, expected] of [[8, 0], [7, 1], [1, 1], [0, 1], [-1, 1]]) {
    const project = { ...baseProject, status: "Новая заявка", initialProposalSentDate: addDays(days), plannedContractDate: "2040-08-01", plannedShipmentDate: "2040-09-01", plannedDocumentsCloseDate: "2040-10-01", payments: [{ ...baseProject.payments[0], plannedDate: "2040-11-01" }] };
    const boundaryWarnings = getProjectWarnings(project, today);
    if (boundaryWarnings.length !== expected) throw new Error(`Неверная граница уведомления: ${days} дней (${boundaryWarnings.map((item) => item.label).join("; ")})`);
  }
  if (getProjectWarnings({ ...baseProject, isArchived: true, plannedContractDate: addDays(-1) }, today).length) throw new Error("Архивный проект получил уведомление");
  for (const status of PROJECT_STATUSES) {
    const expected = PROJECT_STATUSES.indexOf(status) < 6;
    if (isActiveProject({ ...baseProject, status }) !== expected) throw new Error(`Неверный активный статус: ${status}`);
  }
  checks.push("warnings:boundaries-status-archive");

  const projects = Array.from({ length: 1000 }, (_, index) => {
    const status = PROJECT_STATUSES[index % PROJECT_STATUSES.length]; const isDraft = index % 29 === 0; const isArchived = index % 31 === 0;
    const project = { ...baseProject, id: `project-${index}`, tkpNumber: `ТКП-2040-${String(index + 1).padStart(4, "0")}`, status, isDraft, isArchived, managerId: `manager-${index % 7}`, customerId: `customer-${index % 19}`, organizationId: `organization-${index % 4}`, probability: PROBABILITIES[index % PROBABILITIES.length], currency: ["RUB", "USD", "EUR", "CNY"][index % 4], salesDirection: SALES_DIRECTIONS[index % SALES_DIRECTIONS.length], plannedContractDate: `2040-${String(index % 12 + 1).padStart(2, "0")}-15`, updatedAt: new Date(Date.UTC(2040, 0, 1, 0, 0, index)).toISOString() };
    project.searchText = `${project.tkpNumber} Заказчик ${index} ИНН${index} ${project.description} ${project.organizationName} ${project.managerName}`; return project;
  });
  const scenarios = [
    { preset: "active" }, { preset: "contracts-month" }, { preset: "attention" }, { preset: "payments-month" }, { preset: "drafts" }, { preset: "archive" },
    { preset: "active", query: "инн557" }, { preset: "active", filters: { managerId: "manager-2", statuses: ["Переговоры", "Договор"], probability: 50, currency: "EUR" }, sort: { field: "tkpNumber", direction: "asc" } },
  ];
  let slowestMs = 0;
  for (const scenario of scenarios) { const result = filterAndSortProjects(projects, { today, filters: {}, ...scenario }); slowestMs = Math.max(slowestMs, result.durationMs); }
  const search = filterAndSortProjects(projects, { today, preset: "archive", query: "инн992", filters: { includeArchived: true } }).projects;
  if (search.length !== 1 || search[0].id !== "project-992") throw new Error("Поиск по фрагменту и регистру работает неверно");
  if (slowestMs > 300) throw new Error(`Фильтрация 1000 проектов заняла ${slowestMs.toFixed(1)} мс`);
  checks.push("registry:1000-search-filters-presets-sort-pagination-ready");

  try {
    await db.transaction("rw", db.savedViews, db.meta, async () => {
      const created = await saveSavedView({ name: "Диагностика этапа 4", preset: "attention", filters: { hasWarnings: true }, sort: { field: "tkpNumber", direction: "asc" }, visibleColumns: ["tkpNumber", "warnings"], columnOrder: ["tkpNumber", "warnings"], pinnedCount: 1 });
      if (!created.ok || !(await listSavedViews()).some((view) => view.id === created.record.id)) throw new Error("Представление не создано");
      const renamed = await saveSavedView({ ...created.record, name: "Диагностика этапа 4 — новое имя" });
      if (!renamed.ok || renamed.record.name === created.record.name) throw new Error("Представление не переименовано");
      await deleteSavedView(created.record.id); if ((await listSavedViews()).some((view) => view.id === created.record.id)) throw new Error("Представление не удалено");
      throw new Error("planned-stage4-rollback");
    });
  } catch (error) { if (error.message !== "planned-stage4-rollback") throw error; }
  if (JSON.stringify(countsBefore) !== JSON.stringify(await getDatabaseSummary())) throw new Error("Диагностика этапа 4 изменила локальную базу");
  checks.push("saved-views:crud-rollback");
  return { ok: true, checks, projectsTested: projects.length, slowestMs };
}

export async function runStage5Diagnostics() {
  const checks = []; const period = { from: "2026-01-01", to: "2026-12-31", mode: "year" };
  const base = {
    id: "stage5-base", tkpNumber: "ТКП-2026-900", isDraft: false, isArchived: false, taxRegion: "RUSSIA", status: "Переговоры", probability: 50,
    managerId: "stage5-manager", customerId: "stage5-customer", organizationId: "stage5-organization", description: "Контроль прогноза", salesDirection: "Инжиниринг", revisionNumber: 1,
    requestReceivedDate: "2026-07-01", initialProposalSentDate: "2026-07-03", plannedContractDate: "2026-08-10", plannedShipmentDate: "2026-09-10", plannedDocumentsCloseDate: "2026-10-10",
    currency: "RUB", exchangeRateHundredths: 100, contractAmountNetMinor: 100000, contractAmountNetRubMinor: 100000, marginBasisPoints: 1000, paymentScheduleStatus: "FULL",
    payments: [{ id: "stage5-payment", order: 1, title: "Аванс", comment: "", plannedDate: "2026-09-15", inputMode: "PERCENT", percentBasisPoints: 10000, amountMinor: 122000 }],
  };
  for (const probability of PROBABILITIES) {
    for (const status of PROJECT_STATUSES) {
      const forecast = buildFinancialForecast([{ ...base, probability, status }], period); const eligible = probability >= 50 && !["Завершён", "Проигран", "Заморожен", "Отменён"].includes(status);
      const contractEligible = eligible && ["Новая заявка", "Подготовка ТКП", "ТКП отправлено", "Переговоры"].includes(status);
      if (forecast.details.contracts.length !== Number(contractEligible) || forecast.details.revenue.length !== Number(eligible) || forecast.details.cashFlow.length !== Number(eligible)) throw new Error(`Матрица прогноза неверна: ${probability}% / ${status}`);
    }
  }
  checks.push("forecast:probability-status-matrix-50-inclusive");
  for (const flag of [{ isDraft: true }, { isArchived: true }]) { const forecast = buildFinancialForecast([{ ...base, ...flag }], period); if (forecast.details.contracts.length || forecast.details.revenue.length || forecast.details.cashFlow.length) throw new Error("Черновик или архив попал в прогноз"); }
  const unweighted = buildFinancialForecast([{ ...base, id: "p50", probability: 50 }, { ...base, id: "p100", probability: 100 }], period);
  if (unweighted.totals.contractRubMinor !== 200000 || unweighted.totals.revenueRubMinor !== 200000 || unweighted.totals.cashFlowRubMinor !== 244000) throw new Error("Суммы ошибочно взвешены по вероятности");
  for (const type of ["contracts", "revenue", "cashFlow"]) { const totalKey = type === "contracts" ? "contractRubMinor" : type === "revenue" ? "revenueRubMinor" : "cashFlowRubMinor"; if (unweighted.details[type].reduce((sum, item) => sum + item.rubMinor, 0) !== unweighted.totals[totalKey]) throw new Error(`Расшифровка ${type} не сходится с итогом`); }
  const shipmentRevenue = buildFinancialForecast([{ ...base, plannedShipmentDate: "2026-09-10", plannedDocumentsCloseDate: "2026-10-10" }], period);
  if (shipmentRevenue.details.revenue[0]?.date !== "2026-09-10" || shipmentRevenue.months.find((month) => month.key === "2026-09")?.revenueRubMinor !== 100000 || shipmentRevenue.months.find((month) => month.key === "2026-10")?.revenueRubMinor !== 0) throw new Error("Плановая выручка отнесена не к месяцу плановой отгрузки");
  checks.push("forecast:exclusions-unweighted-details-totals-shipment-month");
  const periodModes = ["month", "quarter", "year", "next-year", "custom"].map((mode) => getPeriodRange(mode, "2026-08-17", "2026-08-05", "2026-09-07"));
  const expected = [["2026-08-01", "2026-08-31"], ["2026-07-01", "2026-09-30"], ["2026-01-01", "2026-12-31"], ["2027-01-01", "2027-12-31"], ["2026-08-05", "2026-09-07"]];
  periodModes.forEach((range, index) => { if (range.from !== expected[index][0] || range.to !== expected[index][1]) throw new Error("Период рассчитан неверно"); }); checks.push("periods:month-quarter-year-next-custom");

  const db = await initDatabase(); const countsBefore = await getDatabaseSummary();
  try {
    await db.transaction("rw", db.projects, db.meta, async () => {
      await db.projects.put(projectDefaults(base));
      const eventTypes = [["proposal", "", "initialProposalSentDate"], ["contract", "", "plannedContractDate"], ["shipment", "", "plannedShipmentDate"], ["documents", "", "plannedDocumentsCloseDate"], ["payment", "stage5-payment", "payments"]];
      for (let index = 0; index < eventTypes.length; index += 1) { const [type, paymentId, field] = eventTypes[index]; const date = `2026-12-${String(index + 10).padStart(2, "0")}`; const updated = await updateProjectEventDate(base.id, type, paymentId, date); const actual = field === "payments" ? updated.payments.find((item) => item.id === paymentId)?.plannedDate : updated[field]; if (actual !== date) throw new Error(`Маркер ${type} изменил неверное поле`); }
      if (getTimelineEvents(await getProject(base.id)).length !== 5) throw new Error("Временная шкала не вернула пять типов событий");
      throw new Error("planned-stage5-rollback");
    });
  } catch (error) { if (error.message !== "planned-stage5-rollback") throw error; }
  if (JSON.stringify(countsBefore) !== JSON.stringify(await getDatabaseSummary())) throw new Error("Диагностика этапа 5 изменила локальную базу");
  checks.push("timeline:five-event-types-update-reload-rollback");
  return { ok: true, checks, matrixCases: PROBABILITIES.length * PROJECT_STATUSES.length };
}

export async function runStage6Diagnostics() {
  const checks = []; const headers = CSV_FIELDS.map((field) => field[1]);
  const base = ["ТКП-2042-901", "Россия", "Импорт Менеджер", "ООО Импорт", "6600000000", "Анна", "+7 900 000-00-00", "import@example.test", "Переговоры", "Импорт проекта", "Инжиниринг", "ООО Импорт Организация", "50", "1", "01.08.2042", "2042-08-02", "", "15.09.2042", "15.10.2042", "15.11.2042", "RUB", "1", "", "", "100000", "20", "1", "Аванс", "", "20.09.2042", "PERCENT", "50", "61000"];
  const quote = (value, delimiter) => { const text = String(value ?? ""); return text.includes(delimiter) ? `"${text.replace(/"/g, '""')}"` : text; };
  for (const delimiter of [";", ",", "\t"]) { const csv = `\uFEFF${headers.map((value) => quote(value, delimiter)).join(delimiter)}\r\n${base.map((value) => quote(value, delimiter)).join(delimiter)}`; const parsed = parseCsvText(csv); if (parsed.delimiter !== delimiter || parsed.rows.length !== 1) throw new Error(`Не определён разделитель ${JSON.stringify(delimiter)}`); }
  if (parseCsvDate("31.12.2042") !== "2042-12-31" || parseCsvDate("2042-01-05") !== "2042-01-05" || parseCsvNumber("1 234,56 ₽") !== 123456 || parseCsvNumber("1,234.56 USD") !== 123456 || parseCsvNumber("1 234,56 CNY") !== 123456) throw new Error("Неверный разбор дат или чисел"); checks.push("csv:delimiters-utf8-dates-numbers");

  const second = [...base]; second[26] = "2"; second[27] = "Финал"; second[29] = "20.11.2042"; second[31] = "50"; const csv = `\uFEFF${headers.join(";")}\r\n${base.join(";")}\r\n${second.join(";")}`; const parsed = parseCsvText(csv); const mapping = autoMapCsvHeaders(parsed.headers); const analysis = analyzeCsvImport(parsed, mapping, []);
  if (analysis.counts.importable !== 1 || analysis.groups[0].project.payments.length !== 2 || analysis.groups[0].project.payments.reduce((sum, payment) => sum + payment.amountMinor, 0) !== 12200000) throw new Error("Не собран график из двух платежей"); checks.push("csv:group-first-row-multiple-payments");
  const projectIndexes = CSV_FIELDS.map((field, index) => ({ field, index })).filter(({ field }) => field[2] === "project" && field[0] !== "tkpNumber"); let conflictsTested = 0;
  for (const { field, index } of projectIndexes) { const conflictRow = [...second]; conflictRow[index] = `${base[index]}_ИНОЕ`; const conflictCsv = `${headers.join(";")}\r\n${base.join(";")}\r\n${conflictRow.join(";")}`; const result = analyzeCsvImport(parseCsvText(conflictCsv), mapping, []); if (!result.groups[0].conflicts.some((item) => item.field === field[1])) throw new Error(`Не обнаружен конфликт поля ${field[1]}`); conflictsTested += 1; }
  checks.push("csv:all-project-field-conflicts");
  const modeCases = [
    { mode: "PERCENT", percent: "100", amount: "", expected: "PERCENT" },
    { mode: "AMOUNT", percent: "", amount: "122000", expected: "AMOUNT" },
    { mode: "", percent: "100", amount: "", expected: "PERCENT" },
    { mode: "", percent: "", amount: "122000", expected: "AMOUNT" },
    { mode: "", percent: "100", amount: "122000", expected: "PERCENT" },
  ];
  for (const item of modeCases) { const row = [...base]; row[30] = item.mode; row[31] = item.percent; row[32] = item.amount; const result = analyzeCsvImport(parseCsvText(`${headers.join(";")}\r\n${row.join(";")}`), mapping, []); if (!result.groups[0].importable || result.groups[0].project.payments[0].inputMode !== item.expected) throw new Error(`Не определён режим платежа ${JSON.stringify(item)}`); }
  const inconsistent = [...base]; inconsistent[31] = "50"; inconsistent[32] = "60000"; const inconsistentResult = analyzeCsvImport(parseCsvText(`${headers.join(";")}\r\n${inconsistent.join(";")}`), mapping, []); if (!inconsistentResult.groups[0].errors.some((item) => item.message.includes("не согласованы"))) throw new Error("Несогласованные процент и сумма не заблокированы"); checks.push("csv:all-payment-modes-consistency");
  const roundTripSource = { tkpNumber: "ТКП-2042-777", taxRegion: "RUSSIA", managerName: "Мария Импорт", customerName: "ООО Заказчик RoundTrip", customerTaxId: "6600000777", customerContactPerson: "Елена", customerPhone: "+7 900 000-07-77", customerEmail: "roundtrip@example.test", status: "Переговоры", description: "Тест; с разделителем", salesDirection: "Инжиниринг", organizationName: "ООО Организация RoundTrip", probability: 50, revisionNumber: 2, requestReceivedDate: "2042-01-01", initialProposalSentDate: "2042-01-02", lastProposalRevisionDate: "2042-01-03", plannedContractDate: "2042-02-01", plannedShipmentDate: "2042-03-01", plannedDocumentsCloseDate: "2042-04-01", currency: "EUR", exchangeRateHundredths: 9250, exchangeRateDate: "2042-01-05", exchangeRateEffectiveDate: "2042-01-03", contractAmountNetMinor: 10000000, marginBasisPoints: 1250, payments: [{ order: 1, title: "Аванс", comment: "Первая часть", plannedDate: "2042-02-01", inputMode: "PERCENT", percentBasisPoints: 5000, amountMinor: 6100000 }, { order: 2, title: "Финал", comment: "После поставки", plannedDate: "2042-03-01", inputMode: "AMOUNT", percentBasisPoints: 5000, amountMinor: 6100000 }] };
  const roundTrip = parseCsvText(projectsToCsv([roundTripSource])); const roundTripMapping = autoMapCsvHeaders(roundTrip.headers); const roundTripAnalysis = analyzeCsvImport(roundTrip, roundTripMapping, []); const roundTripProject = roundTripAnalysis.groups[0]?.project; if (roundTrip.rows.length !== 2 || roundTrip.rows[0].values["Краткое описание"] !== "Тест; с разделителем" || !roundTripAnalysis.groups[0]?.importable || roundTripProject.customerTaxId !== roundTripSource.customerTaxId || roundTripProject.currency !== "EUR" || roundTripProject.exchangeRateDate !== roundTripSource.exchangeRateDate || roundTripProject.exchangeRateEffectiveDate !== roundTripSource.exchangeRateEffectiveDate || roundTripProject.contractAmountNetMinor !== roundTripSource.contractAmountNetMinor || roundTripProject.payments.length !== 2 || roundTripProject.payments[1].inputMode !== "AMOUNT") throw new Error("CSV-экспорт не проходит полный повторный разбор"); checks.push("csv:export-roundtrip-all-fields-bom-quotes");

  const db = await initDatabase(); const before = await getDatabaseSummary();
  try {
    await db.transaction("rw", db.projects, db.customers, db.managers, db.organizations, db.meta, async () => {
      const now = nowIso(); await db.customers.put({ id: "ui6-customer", name: "ООО Импорт", taxId: "6600000000", contactPerson: "Анна", phone: "+7 900 000-00-00", email: "import@example.test", isActive: true, createdAt: now, updatedAt: now }); await db.managers.put({ id: "ui6-manager", name: "Импорт Менеджер", isActive: true, createdAt: now, updatedAt: now }); await db.organizations.put({ id: "ui6-organization", name: "ООО Импорт Организация", isActive: true, createdAt: now, updatedAt: now });
      const roundTripImported = await importCsvGroups(roundTripAnalysis.groups); const roundTripStored = await db.projects.where("tkpNumber").equals(roundTripSource.tkpNumber).first(); if (!roundTripImported.ok || !roundTripStored || roundTripStored.contractAmountNetMinor !== roundTripSource.contractAmountNetMinor || roundTripStored.payments.length !== 2) throw new Error("CSV-экспорт не импортирован обратно в пустой набор");
      await db.projects.put(projectDefaults({ id: "ui6-project", tkpNumber: "ТКП-2042-901", isDraft: false, customerId: "ui6-customer", managerId: "ui6-manager", organizationId: "ui6-organization", taxRegion: "RUSSIA", status: "Переговоры", description: "До импорта", salesDirection: "Инжиниринг", probability: 50, revisionNumber: 1, requestReceivedDate: "2042-08-01", initialProposalSentDate: "2042-08-02", lastProposalRevisionDate: "2042-08-10", plannedContractDate: "2042-09-15", plannedShipmentDate: "2042-10-15", plannedDocumentsCloseDate: "2042-11-15", currency: "RUB", exchangeRateHundredths: 100, contractAmountNetMinor: 10000000, marginBasisPoints: 2000, payments: [{ id: "old-pay", order: 1, title: "Старый", plannedDate: "2042-09-01", inputMode: "PERCENT", percentBasisPoints: 10000, amountMinor: 0 }] }));
      const existing = { ...(await db.projects.get("ui6-project")), customerName: "ООО Импорт", customerTaxId: "6600000000", customerContactPerson: "Анна", customerPhone: "+7 900 000-00-00", customerEmail: "import@example.test", managerName: "Импорт Менеджер", organizationName: "ООО Импорт Организация" }; const updateAnalysis = analyzeCsvImport(parsed, mapping, [existing]); const blockedConflict = [...second]; blockedConflict[9] = "Конфликтное описание"; const blockedAnalysis = analyzeCsvImport(parseCsvText(`${headers.join(";")}\r\n${base.join(";")}\r\n${blockedConflict.join(";")}`), mapping, [existing]); const imported = await importCsvGroups([...updateAnalysis.groups, ...blockedAnalysis.groups]); if (!imported.ok || imported.updated !== 1 || imported.results.length !== 1) throw new Error("Корректная и конфликтная группы обработаны неверно"); const updated = await db.projects.get("ui6-project"); if (updated.description !== "Импорт проекта" || updated.lastProposalRevisionDate !== "2042-08-10" || updated.payments.length !== 2 || updated.payments.some((payment) => payment.id === "old-pay")) throw new Error("Обновление не заменило график или очистило пустое поле");
      const clearAnalysis = analyzeCsvImport(parsed, mapping, [{ ...existing, ...updated }], { clearEmpty: true }); const cleared = await importCsvGroups(clearAnalysis.groups, { clearEmpty: true }); if (!cleared.ok || (await db.projects.get("ui6-project")).lastProposalRevisionDate !== "") throw new Error("Опция очистки пустой ячейкой не сработала");
      const createRow = [...base]; createRow[0] = "ТКП-2042-902"; createRow[2] = "Новый Менеджер"; createRow[3] = "ООО Новый Заказчик"; createRow[4] = "6600000001"; createRow[5] = "Борис"; createRow[7] = "new@example.test"; createRow[11] = "ООО Новая Организация"; const createParsed = parseCsvText(`${headers.join(";")}\r\n${createRow.join(";")}`); const createAnalysis = analyzeCsvImport(createParsed, mapping, []); const directoryBefore = [await db.customers.count(), await db.managers.count(), await db.organizations.count()]; const created = await importCsvGroups(createAnalysis.groups); if (!created.ok || created.created !== 1) throw new Error("Новый проект не импортирован"); const directoryAfter = [await db.customers.count(), await db.managers.count(), await db.organizations.count()]; if (directoryAfter.some((count, index) => count !== directoryBefore[index] + 1)) throw new Error("Недостающие справочники не созданы"); const createdProject = await db.projects.where("tkpNumber").equals("ТКП-2042-902").first(); const duplicateExisting = { ...createdProject, customerName: createRow[3], customerTaxId: createRow[4], customerContactPerson: createRow[5], customerPhone: createRow[6], customerEmail: createRow[7], managerName: createRow[2], organizationName: createRow[11] }; const duplicateAnalysis = analyzeCsvImport(createParsed, mapping, [duplicateExisting]); const duplicated = await importCsvGroups(duplicateAnalysis.groups); if (!duplicated.ok || duplicated.updated !== 1 || [await db.customers.count(), await db.managers.count(), await db.organizations.count()].some((count, index) => count !== directoryAfter[index])) throw new Error("Повторный импорт создал дубли справочников");
      throw new Error("planned-stage6-rollback");
    });
  } catch (error) { if (error.message !== "planned-stage6-rollback") throw error; }
  if (JSON.stringify(before) !== JSON.stringify(await getDatabaseSummary())) throw new Error("Диагностика этапа 6 изменила базу"); checks.push("csv:atomic-update-empty-policy-directory-dedup-payment-replacement-rollback");
  return { ok: true, checks, conflictsTested, sheetNames: ["Проекты", "Платежи", "Финансовая сводка", "Заказчики", "Руководители", "Организации"] };
}

export async function runStage7Diagnostics() {
  const checks = []; const original = await createBackupPayload(); const originalSections = JSON.stringify(Object.fromEntries(BACKUP_SECTIONS.map((section) => [section, original[section]])));
  try {
    const validation = validateBackupPayload(original, { schemaVersion: DB_VERSION }); const readyToDownload = await createBackupPayload({ theme: "dark" }, "2026-08-17T09:05:00.000Z", { markAsCurrent: true }); const embeddedBackupState = readyToDownload.settings.find((item) => item.key === "backupState")?.value; if (!validation.ok || !original.exportedAt || !backupFilename(new Date(2026, 7, 17, 9, 5)).match(/^tkp-planner-backup-2026-08-17-0905\.json$/) || embeddedBackupState?.lastBackupAt !== readyToDownload.exportedAt || readyToDownload.settings.find((item) => item.key === "clientPreferences")?.value?.theme !== "dark") throw new Error("Полная JSON-копия или имя файла некорректны"); checks.push("backup:full-schema-sections-preferences-state-filename");
    const invalidJson = parseBackupJson("{broken", { schemaVersion: DB_VERSION }); const missing = structuredClone(original); delete missing.organizations; const wrongVersion = { ...structuredClone(original), schemaVersion: DB_VERSION + 1 }; const brokenRelation = structuredClone(original); brokenRelation.projects.push({ id: "stage7-broken", tkpNumber: null, isDraft: true, customerId: "missing-customer", managerId: "", organizationId: "", payments: [] });
    for (const candidate of [invalidJson, validateBackupPayload(missing, { schemaVersion: DB_VERSION }), validateBackupPayload(wrongVersion, { schemaVersion: DB_VERSION }), validateBackupPayload(brokenRelation, { schemaVersion: DB_VERSION })]) if (candidate.ok) throw new Error("Повреждённая копия прошла проверку");
    const beforeInvalid = JSON.stringify(await snapshotAllData()); for (const candidate of [missing, wrongVersion, brokenRelation]) { const result = await restoreBackup(candidate); if (result.ok) throw new Error("Некорректная копия восстановлена"); } if (beforeInvalid !== JSON.stringify(await snapshotAllData())) throw new Error("Некорректная копия изменила базу"); checks.push("restore:invalid-json-sections-version-relations-no-change");
    let plannedFailure = false; try { await restoreBackup(original, { simulateFailureAfterSection: "projects" }); } catch (error) { plannedFailure = error.message === "planned-stage7-restore-failure"; } if (!plannedFailure || originalSections !== JSON.stringify(await snapshotAllData())) throw new Error("Ошибка восстановления не откачена"); checks.push("restore:transaction-rollback");
    const candidate = structuredClone(original); candidate.exportedAt = new Date().toISOString(); candidate.projects.push(projectDefaults({ id: "stage7-restored-project", tkpNumber: null, isDraft: true, description: "Диагностика восстановления", payments: [] })); candidate.settings.push({ key: "stage7-restored-setting", value: { restored: true }, updatedAt: candidate.exportedAt }); candidate.meta.push({ key: "stage7-restored-counter", value: 77, updatedAt: candidate.exportedAt }); const restored = await restoreBackup(candidate); if (!restored.ok || !(await getDatabase().projects.get("stage7-restored-project")) || (await getDatabase().settings.get("stage7-restored-setting"))?.value?.restored !== true || (await getDatabase().meta.get("stage7-restored-counter"))?.value !== 77) throw new Error("Полная копия восстановлена не полностью"); checks.push("restore:all-entities-settings-counters");
    await restoreBackup(original);
    const userIdsBefore = (await getDatabase().projects.toArray()).filter((item) => !item.isDemo).map((item) => item.id).sort();
    const seeded = await seedDemoData(); const demos = (await getDatabase().projects.toArray()).filter((item) => item.isDemo);
    const currencies = new Set(demos.map((item) => item.currency)); const regions = new Set(demos.map((item) => item.taxRegion)); const statuses = new Set(demos.filter((item) => !item.isDraft).map((item) => item.status)); const directions = new Set(demos.map((item) => item.salesDirection)); const probabilities = new Set(demos.map((item) => Number(item.probability)));
    const demoDirectoryCounts = [(await getDatabase().customers.toArray()).filter((item) => item.isDemo).length, (await getDatabase().managers.toArray()).filter((item) => item.isDemo).length, (await getDatabase().organizations.toArray()).filter((item) => item.isDemo).length];
    if (seeded.version !== DEMO_DATA_VERSION || seeded.projects !== DEMO_PROJECT_COUNT || demos.length !== DEMO_PROJECT_COUNT || JSON.stringify(demoDirectoryCounts) !== JSON.stringify([6, 3, 3]) || !["RUB", "USD", "EUR", "CNY"].every((item) => currencies.has(item)) || !["RUSSIA", "EAEU"].every((item) => regions.has(item)) || !PROJECT_STATUSES.every((item) => statuses.has(item)) || !SALES_DIRECTIONS.every((item) => directions.has(item)) || !PROBABILITIES.every((item) => probabilities.has(item)) || !demos.some((item) => item.isDraft && !item.tkpNumber) || !demos.some((item) => item.isArchived) || !demos.some((item) => item.paymentScheduleStatus === "INCOMPLETE") || !demos.some((item) => item.payments.length === 3) || !demos.some((item) => item.payments.some((payment) => payment.inputMode === "AMOUNT")) || !demos.some((item) => item.exchangeRateDate && item.exchangeRateEffectiveDate && item.exchangeRateDate !== item.exchangeRateEffectiveDate) || !demos.some((item) => item.plannedContractDate === dateOffsetIso(3))) throw new Error("Демонстрационный набор v2 неполон");
    const forecast = buildFinancialForecast(demos, getPeriodRange("custom", dateOffsetIso(0), dateOffsetIso(-365), dateOffsetIso(365))); const ids = (items) => [...new Set(items.map((item) => item.projectId))].sort();
    if (JSON.stringify(ids(forecast.details.contracts)) !== JSON.stringify(["demo-v2-project-3", "demo-v2-project-4"]) || JSON.stringify(ids(forecast.details.revenue)) !== JSON.stringify(["demo-v2-project-3", "demo-v2-project-4", "demo-v2-project-5", "demo-v2-project-6"]) || JSON.stringify(ids(forecast.details.cashFlow)) !== JSON.stringify(["demo-v2-project-3", "demo-v2-project-4", "demo-v2-project-5", "demo-v2-project-6"])) throw new Error("Демопроекты неверно включены в финансовые показатели");
    await getDatabase().projects.put(projectDefaults({ id: "stage7-demo-reference", tkpNumber: null, isDemo: false, isDraft: true, customerId: "demo-v2-customer-1", managerId: "demo-v2-manager-1", organizationId: "demo-v2-organization-1", description: "Проверка сохранности связанных справочников", payments: [] }));
    await seedDemoData(); const retainedProject = await getDatabase().projects.get("stage7-demo-reference"); const retainedDirectoryFlags = [await getDatabase().customers.get("demo-v2-customer-1"), await getDatabase().managers.get("demo-v2-manager-1"), await getDatabase().organizations.get("demo-v2-organization-1")].map((item) => item?.isDemo);
    if (!retainedProject || retainedDirectoryFlags.some(Boolean) || (await getDatabase().projects.toArray()).filter((item) => item.isDemo).length !== DEMO_PROJECT_COUNT) throw new Error("Обновление демоданных затронуло пользовательский проект или связанный справочник");
    await getDatabase().projects.delete("stage7-demo-reference"); const removed = await removeDemoData(); const userIdsAfter = (await getDatabase().projects.toArray()).filter((item) => !item.isDemo).map((item) => item.id).sort();
    if (removed.removedProjects !== DEMO_PROJECT_COUNT || JSON.stringify(userIdsBefore) !== JSON.stringify(userIdsAfter)) throw new Error("Удаление демоданных затронуло пользовательские проекты"); checks.push("demo:v2-twelve-variants-forecast-idempotent-relations-safe-remove");
    const now = new Date("2026-08-17T12:00:00Z"); const at = (days) => new Date(now.getTime() - days * 86400000).toISOString(); if (evaluateBackupReminder({ firstUsedAt: at(6), dataChangedAt: at(1) }, now) || !evaluateBackupReminder({ firstUsedAt: at(7), dataChangedAt: at(1) }, now) || !evaluateBackupReminder({ firstUsedAt: at(8), dataChangedAt: at(1) }, now) || evaluateBackupReminder({ firstUsedAt: at(8), dataChangedAt: "" }, now) || evaluateBackupReminder({ firstUsedAt: at(20), lastBackupAt: at(8), dataChangedAt: at(9) }, now) || evaluateBackupReminder({ firstUsedAt: at(20), lastBackupAt: at(8), dataChangedAt: at(1), remindAfter: new Date(now.getTime() + 86400000).toISOString() }, now)) throw new Error("Граничные условия напоминания неверны"); if (!shouldShowOnboarding({ onboardingCompleted: false, totalData: 0 }) || shouldShowOnboarding({ onboardingCompleted: true, totalData: 0 }) || shouldShowOnboarding({ onboardingCompleted: false, totalData: 1 })) throw new Error("Условие первого запуска неверно"); checks.push("reminder:6-7-8-days-changes-tomorrow-onboarding");
  } finally {
    const restored = await restoreBackup(original); if (!restored.ok) throw new Error("Не удалось вернуть базу после диагностики этапа 7");
  }
  if (originalSections !== JSON.stringify(await snapshotAllData())) throw new Error("Диагностика этапа 7 изменила базу"); return { ok: true, checks, backupSections: [...BACKUP_SECTIONS], demoProjects: DEMO_PROJECT_COUNT, demoVersion: DEMO_DATA_VERSION };
}

export async function seedStage4UiDiagnostics() {
  const db = await initDatabase(); const now = nowIso();
  const customer = { id: "ui4-customer", name: "ООО Альфа Тест", taxId: "6677000011", contactPerson: "Анна Тестова", phone: "+7 900 000-00-00", email: "alpha@example.test", isActive: true, createdAt: now, updatedAt: now };
  const manager = { id: "ui4-manager", name: "Иван Петров", isActive: true, createdAt: now, updatedAt: now };
  const organization = { id: "ui4-organization", name: "ООО Тестовая организация", isActive: true, createdAt: now, updatedAt: now };
  const projects = Array.from({ length: 56 }, (_, index) => projectDefaults({
    id: `ui4-project-${index + 1}`, tkpNumber: `ТКП-2026-${String(index + 1).padStart(3, "0")}`, isDraft: false, isArchived: false, taxRegion: "RUSSIA", managerId: manager.id, customerId: customer.id, organizationId: organization.id,
    status: index % 3 === 0 ? "Договор" : index % 2 === 0 ? "Переговоры" : "ТКП отправлено", description: `Тестовый проект ${index + 1}: поставка оборудования`, salesDirection: index % 2 ? "Инжиниринг" : "Комплектующие", probability: index % 3 === 0 ? 90 : 70, revisionNumber: 1,
    requestReceivedDate: "2026-08-01", initialProposalSentDate: "2026-08-03", plannedContractDate: index === 0 ? "2026-08-15" : "2026-09-15", plannedShipmentDate: "2026-10-15", plannedDocumentsCloseDate: "2026-11-15",
    currency: "RUB", exchangeRateHundredths: 100, contractAmountNetMinor: 10000000 + index * 100000, marginBasisPoints: 1500,
    payments: [{ id: `ui4-payment-${index + 1}`, order: 1, title: "Аванс", comment: "", plannedDate: index === 0 ? "2026-08-15" : "2026-09-20", inputMode: "PERCENT", percentBasisPoints: index === 1 ? 5000 : 10000, amountMinor: 0 }], createdAt: now,
  }));
  await db.transaction("rw", db.customers, db.managers, db.organizations, db.projects, async () => { await db.customers.put(customer); await db.managers.put(manager); await db.organizations.put(organization); await db.projects.bulkPut(projects); });
  return { ok: true, projects: projects.length };
}

export async function clearStage4UiDiagnostics() {
  const db = await initDatabase();
  await db.transaction("rw", db.projects, db.customers, db.managers, db.organizations, db.savedViews, async () => {
    await db.projects.bulkDelete((await db.projects.toArray()).filter((item) => item.id.startsWith("ui4-")).map((item) => item.id));
    await db.customers.delete("ui4-customer"); await db.managers.delete("ui4-manager"); await db.organizations.delete("ui4-organization");
    await db.savedViews.bulkDelete((await db.savedViews.toArray()).filter((item) => item.name.startsWith("UI этапа 4")).map((item) => item.id));
  });
  return { ok: true };
}

export async function closeDatabase() { if (database) { database.close(); database = null; } }
export const vendorInfo = Object.freeze({ dexie: { version: "4.4.4", url: DEXIE_URL } });

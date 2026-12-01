import { getMonthsInRange, isDateInRange } from "./calc.js?v=10.5";

export const TIMELINE_EVENT_TYPES = Object.freeze({
  proposal: { label: "Отправка ТКП", short: "ТКП", field: "initialProposalSentDate", tone: "proposal" },
  contract: { label: "Заключение договора", short: "Договор", field: "plannedContractDate", tone: "contract" },
  shipment: { label: "Отгрузка", short: "Отгрузка", field: "plannedShipmentDate", tone: "shipment" },
  documents: { label: "Закрытие документов", short: "Документы", field: "plannedDocumentsCloseDate", tone: "documents" },
  payment: { label: "Плановый платёж", short: "Платёж", field: "payments", tone: "payment" },
});

const escapeHtml = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
const formatDate = (value) => value ? new Intl.DateTimeFormat("ru-RU").format(new Date(`${value}T00:00:00`)) : "—";

export function getTimelineEvents(project) {
  const events = [];
  for (const [type, config] of Object.entries(TIMELINE_EVENT_TYPES)) {
    if (type === "payment") continue;
    const date = project[config.field]; if (date) events.push({ type, date, label: config.label, short: config.short, tone: config.tone, field: config.field, paymentId: "" });
  }
  (project.payments ?? []).forEach((payment, index) => { if (payment.plannedDate) events.push({ type: "payment", date: payment.plannedDate, label: payment.title || `Платёж ${index + 1}`, short: payment.title || "Платёж", tone: "payment", field: "payments", paymentId: payment.id }); });
  return events.sort((a, b) => a.date.localeCompare(b.date));
}

export function buildTimelineData(projects, range, filters = {}) {
  const query = String(filters.query ?? "").trim().toLocaleLowerCase("ru-RU");
  const rows = projects.filter((project) => {
    if (project.isDraft || project.isArchived) return false;
    if (filters.managerId && project.managerId !== filters.managerId) return false;
    if (filters.status && project.status !== filters.status) return false;
    if (filters.salesDirection && project.salesDirection !== filters.salesDirection) return false;
    if (query && !String(project.searchText ?? "").toLocaleLowerCase("ru-RU").includes(query)) return false;
    return true;
  }).map((project) => ({ project, events: getTimelineEvents(project).filter((event) => isDateInRange(event.date, range)) })).filter((row) => row.events.length).sort((a, b) => a.events[0].date.localeCompare(b.events[0].date));
  return { range, months: getMonthsInRange(range), rows };
}

function markerMarkup(project, event) {
  const overdue = event.date < new Date().toLocaleDateString("sv-SE");
  return `<button class="timeline-marker" data-tone="${event.tone}" data-timeline-project="${project.id}" data-timeline-type="${event.type}" data-timeline-payment="${event.paymentId}" data-timeline-date="${event.date}" type="button" title="${escapeHtml(event.label)} · ${formatDate(event.date)}"><span>${escapeHtml(event.short)}</span><small>${formatDate(event.date)}</small>${overdue ? `<b aria-label="Плановая дата прошла">!</b>` : ""}</button>`;
}

export function timelineMarkup(data) {
  if (!data.rows.length) return `<section class="timeline-empty"><strong>В выбранном периоде событий нет</strong><p>Измените период или фильтры временной шкалы.</p></section>`;
  const header = `<div class="timeline-label timeline-header-label">Проект и описание</div>${data.months.map((month) => `<div class="timeline-month-header"><strong>${escapeHtml(new Intl.DateTimeFormat("ru-RU", { month: "short" }).format(new Date(Date.UTC(month.year, month.month - 1, 1))))}</strong><span>${month.year}</span></div>`).join("")}`;
  const rows = data.rows.map(({ project, events }) => `<div class="timeline-label"><button data-edit-project="${project.id}" type="button" title="${escapeHtml(project.description || "Без описания")}"><strong>${escapeHtml(project.tkpNumber || "Без номера")}</strong><span class="timeline-project-description">${escapeHtml(project.description || "Без описания")}</span><small>${escapeHtml(project.customerName || project.organizationName || "Заказчик не указан")}</small></button></div>${data.months.map((month) => `<div class="timeline-month-cell" data-month="${month.key}">${events.filter((event) => event.date.startsWith(month.key)).map((event) => markerMarkup(project, event)).join("")}</div>`).join("")}`).join("");
  return `<div class="timeline-scroll"><div class="timeline-grid" style="--timeline-months:${data.months.length}">${header}${rows}</div></div>`;
}

export function timelineEmptyMarkup() { return `<section class="timeline-empty"><strong>Временная шкала пока пуста</strong><p>Плановые события появятся после создания проектов.</p></section>`; }

import {
  copyProject,
  deleteDirectory,
  deleteProject,
  deleteSavedView,
  findDirectoryDuplicate,
  completeOnboarding,
  createBackupPayload,
  getBackupStatus,
  getDemoStatus,
  getProject,
  getDatabaseSummary,
  importCsvGroups,
  initDatabase,
  initializeApplicationState,
  listDirectory,
  listProjects,
  listSavedViews,
  runStorageDiagnostics,
  runStage2Diagnostics,
  runStage3Diagnostics,
  runStage4Diagnostics,
  runStage5Diagnostics,
  runStage6Diagnostics,
  runStage7Diagnostics,
  markBackupCreated,
  remindBackupTomorrow,
  removeDemoData,
  restoreBackup,
  seedDemoData,
  seedStage4UiDiagnostics,
  clearStage4UiDiagnostics,
  saveDirectory,
  saveProject,
  saveSavedView,
  setDirectoryActive,
  setProjectArchived,
  updateProjectEventDate,
  vendorInfo as databaseVendorInfo,
} from "./db.js?v=10.4";
import { probeOptionalVendors, VENDOR_URLS } from "./import-export.js?v=10.4";
import { runCalculatorDiagnostics } from "./calculator.js?v=10.4";
import {
  getTheme,
  hideLoadingScreen,
  initializeShell,
  loadBackupTextForDiagnostics,
  loadCsvTextForDiagnostics,
  setAppReady,
  setStorageStatus,
  showBlockingError,
  showToast,
  uiVendorInfo,
} from "./ui.js?v=10.4";

async function runStage8Diagnostics() {
  const startedAt = performance.now(); const summaryBefore = await getDatabaseSummary(); const suites = {};
  const checks = [
    ["storage", runStorageDiagnostics], ["stage2", runStage2Diagnostics], ["stage3", runStage3Diagnostics],
    ["stage4", runStage4Diagnostics], ["stage5", runStage5Diagnostics], ["stage6", runStage6Diagnostics], ["stage7", runStage7Diagnostics],
  ];
  for (const [name, run] of checks) {
    try { suites[name] = await run(); }
    catch (error) { throw new Error(`${name}: ${error.message}`); }
  }
  suites.optionalVendors = await probeOptionalVendors();
  const summaryAfter = await getDatabaseSummary();
  if (JSON.stringify(summaryBefore) !== JSON.stringify(summaryAfter)) throw new Error("Полная диагностика изменила локальную базу");
  const failedSuite = Object.entries(suites).find(([name, result]) => name !== "optionalVendors" && !result.ok);
  const ok = !failedSuite && suites.optionalVendors.chart && suites.optionalVendors.sheetjs;
  return {
    ok,
    suites,
    summaryBefore,
    summaryAfter,
    durationMs: Number((performance.now() - startedAt).toFixed(1)),
    acceptanceCriteriaCovered: 38,
  };
}

async function boot() {
  try {
    await initDatabase();
    const startupParams = new URLSearchParams(window.location.search);
    const uiTestMode = startupParams.get("ui-test");
    const reviewMode = startupParams.get("review");
    if (uiTestMode === "seed4" || ["stage4", "stage5", "stage6"].includes(reviewMode)) await seedStage4UiDiagnostics();
    if (reviewMode === "stage8") { await clearStage4UiDiagnostics(); await seedDemoData(); }
    if (uiTestMode === "clear4") await clearStage4UiDiagnostics();
    const applicationState = await initializeApplicationState();
    const controller = Object.freeze({
      completeOnboarding,
      copyProject,
      createBackupPayload,
      deleteDirectory,
      deleteProject,
      deleteSavedView,
      findDirectoryDuplicate,
      getBackupStatus,
      getDemoStatus,
      getProject,
      importCsvGroups,
      listDirectory,
      listProjects,
      listSavedViews,
      markBackupCreated,
      remindBackupTomorrow,
      removeDemoData,
      restoreBackup,
      saveDirectory,
      saveProject,
      saveSavedView,
      seedDemoData,
      setDirectoryActive,
      setProjectArchived,
      updateProjectEventDate,
    });
    await initializeShell(controller, { applicationState, forceOnboarding: reviewMode === "stage7", forceBackupReminder: reviewMode === "stage7" });
    const summary = await getDatabaseSummary();
    setStorageStatus("ready", "Готова к работе");
    setAppReady();
    hideLoadingScreen();

    window.__TKP_DEV__ = Object.freeze({
      getDatabaseSummary,
      runStorageDiagnostics,
      runStage2Diagnostics,
      runStage3Diagnostics,
      runStage4Diagnostics,
      runStage5Diagnostics,
      runStage6Diagnostics,
      runStage7Diagnostics,
      runStage8Diagnostics,
      runCalculatorDiagnostics,
      seedStage4UiDiagnostics,
      clearStage4UiDiagnostics,
      probeOptionalVendors,
      getTheme,
      loadBackupTextForDiagnostics,
      loadCsvTextForDiagnostics,
      versions: Object.freeze({
        dexie: databaseVendorInfo.dexie.version,
        chart: "4.5.1",
        sheetjs: "0.20.3",
        lucide: uiVendorInfo.lucide.version,
      }),
      vendorUrls: Object.freeze({
        dexie: databaseVendorInfo.dexie.url,
        chart: VENDOR_URLS.chart,
        sheetjs: VENDOR_URLS.sheetjs,
        lucide: uiVendorInfo.lucide.url,
      }),
      initialSummary: summary,
    });

    if (new URLSearchParams(window.location.search).get("diagnostics") === "1") {
      try {
        const storage = await runStorageDiagnostics();
        const optionalVendors = await probeOptionalVendors();
        const diagnostics = {
          ok: storage.ok && optionalVendors.chart && optionalVendors.sheetjs,
          storage,
          optionalVendors,
          summaryAfter: await getDatabaseSummary(),
        };
        document.documentElement.dataset.diagnosticsState = diagnostics.ok ? "passed" : "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify(diagnostics);
      } catch (error) {
        document.documentElement.dataset.diagnosticsState = "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify({ ok: false, message: error.message });
      }
    }

    if (new URLSearchParams(window.location.search).get("diagnostics") === "2") {
      try {
        const stage2 = await runStage2Diagnostics();
        document.documentElement.dataset.diagnosticsState = stage2.ok ? "passed" : "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify(stage2);
      } catch (error) {
        document.documentElement.dataset.diagnosticsState = "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify({ ok: false, message: error.message });
      }
    }
    if (new URLSearchParams(window.location.search).get("diagnostics") === "3") {
      try {
        const stage3 = await runStage3Diagnostics();
        document.documentElement.dataset.diagnosticsState = stage3.ok ? "passed" : "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify(stage3);
      } catch (error) {
        document.documentElement.dataset.diagnosticsState = "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify({ ok: false, message: error.message });
      }
    }
    if (new URLSearchParams(window.location.search).get("diagnostics") === "4") {
      try {
        const stage4 = await runStage4Diagnostics();
        document.documentElement.dataset.diagnosticsState = stage4.ok ? "passed" : "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify(stage4);
      } catch (error) {
        document.documentElement.dataset.diagnosticsState = "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify({ ok: false, message: error.message });
      }
    }
    if (new URLSearchParams(window.location.search).get("diagnostics") === "5") {
      try {
        const stage5 = await runStage5Diagnostics();
        document.documentElement.dataset.diagnosticsState = stage5.ok ? "passed" : "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify(stage5);
      } catch (error) {
        document.documentElement.dataset.diagnosticsState = "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify({ ok: false, message: error.message });
      }
    }
    if (new URLSearchParams(window.location.search).get("diagnostics") === "6") {
      try {
        const stage6 = await runStage6Diagnostics();
        document.documentElement.dataset.diagnosticsState = stage6.ok ? "passed" : "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify(stage6);
      } catch (error) {
        document.documentElement.dataset.diagnosticsState = "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify({ ok: false, message: error.message });
      }
    }
    if (new URLSearchParams(window.location.search).get("diagnostics") === "7") {
      try {
        const stage7 = await runStage7Diagnostics();
        document.documentElement.dataset.diagnosticsState = stage7.ok ? "passed" : "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify(stage7);
      } catch (error) {
        document.documentElement.dataset.diagnosticsState = "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify({ ok: false, message: error.message });
      }
    }
    if (new URLSearchParams(window.location.search).get("diagnostics") === "8") {
      try {
        const stage8 = await runStage8Diagnostics();
        document.documentElement.dataset.diagnosticsState = stage8.ok ? "passed" : "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify(stage8);
      } catch (error) {
        document.documentElement.dataset.diagnosticsState = "failed";
        document.documentElement.dataset.diagnostics = JSON.stringify({ ok: false, message: error.message });
      }
    }

    window.dispatchEvent(new CustomEvent("tkp:ready", { detail: { summary } }));
  } catch (error) {
    console.error("Не удалось запустить Планировщик ТКП", error);
    showBlockingError(
      "Не удалось открыть локальную базу. Проверьте подключение к интернету для загрузки Dexie.js и обновите страницу. Данные не были изменены.",
    );
    window.dispatchEvent(new CustomEvent("tkp:error", { detail: { message: error.message } }));
  }
}

window.addEventListener("unhandledrejection", (event) => {
  console.error("Необработанная ошибка", event.reason);
  document.documentElement.dataset.lastError = event.reason?.message ?? String(event.reason);
  showToast("Произошла ошибка", "Действие не выполнено. Введённые данные не изменены.", "error");
});

boot();

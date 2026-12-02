"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = p => fs.readFileSync(path.join(root, p), "utf8");
const patients = JSON.parse(read("data/patients.json"));
const orders = JSON.parse(read("data/simulated_orders_SCHEMA_ONLY.json"));
const catalog = JSON.parse(read("data/medication_catalog_candidates.json"));
const exercises = JSON.parse(read("data/teaching_exercises.json"));
const core = require("../app.js");
const guide = require("../teaching-guide.js");

test("v0.7.0 teaching exercises map strictly to existing 4 patients and 18 orders without clinical scoring", () => {
  assert.equal(exercises.length, 4);
  assert.equal(guide.validateExercises(patients, exercises), true);
  const orderIds = new Set(orders.map(o => o.order_id));
  for (const ex of exercises) {
    assert.equal(ex.scoring_rule_type, "explicit_fact_check_only");
    for (const id of ex.target_order_ids) assert.ok(orderIds.has(id), id);
    for (const task of ex.tasks) {
      if (task.target_order_id) assert.ok(orderIds.has(task.target_order_id), task.target_order_id);
    }
  }
});

test("v0.7.0 order sorting supports newest, name, status while preserving default PRN active-first order", () => {
  const enriched = core.enrichOrders(catalog, orders);
  const defPrn = core.getVisibleOrders(enriched, { patientId: "DEMO-P001", tab: "prn", status: "all", sort: "default" });
  assert.deepEqual(defPrn.map(o => o.order_status), ["active", "active", "on-hold", "stopped"]);

  const byName = core.getVisibleOrders(enriched, { patientId: "DEMO-P001", tab: "all", sort: "name" });
  const names = byName.map(o => o.ingredient_name_ko);
  assert.deepEqual(names, names.slice().sort((a, b) => a.localeCompare(b, "ko")));

  const byNewest = core.getVisibleOrders(enriched, { patientId: "DEMO-P001", tab: "all", sort: "newest" });
  for (let i = 1; i < byNewest.length; i++) {
    assert.ok(Date.parse(byNewest[i - 1].ordered_at) >= Date.parse(byNewest[i].ordered_at));
  }

  const byStatus = core.getVisibleOrders(enriched, { patientId: "DEMO-P001", tab: "all", sort: "status" });
  assert.equal(byStatus[0].order_status, "active");
  assert.equal(byStatus[byStatus.length - 1].order_status, "stopped");
});

test("v0.7.0 roster UI hides unverified seniority guesses and surfaces missing days and month mismatch", () => {
  const rosterUi = read("roster-library-ui.js");
  assert.ok(!rosterUi.includes('+p.group'));
  assert.ok(rosterUi.includes("월 불일치 · 자동 전환 없음"));
  assert.ok(rosterUi.includes("부분 근무표 주의"));
  assert.ok(!rosterUi.includes("localStorage.setItem("));
});

test("v0.7.0 Kardex preserves fold state per patient and supports jump-to-order", () => {
  const sheetUi = read("order-sheet-ui.js");
  assert.ok(sheetUi.includes("syncPatientFoldState"));
  assert.ok(sheetUi.includes("openOrderIds"));
  assert.ok(sheetUi.includes("prn-focus-order"));
});

test("v0.7.0 stylesheet provides reduced-motion guard and semantic tokens without localStorage persistence", () => {
  const css = read("styles.css");
  const guideJs = read("teaching-guide.js");
  assert.ok(css.includes("@media (prefers-reduced-motion: reduce)"));
  assert.ok(css.includes("--accent-primary"));
  assert.ok(!guideJs.includes("localStorage.setItem("));
});

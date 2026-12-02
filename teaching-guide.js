"use strict";
/* Read-only PRN confirmation teaching guide (v0.7.0). Tab-memory checklist only; no clinical scoring or persistence. */
const PRNTeachingGuide = (() => {
  function validateExercises(patients, exercises) {
    if (!Array.isArray(patients) || !Array.isArray(exercises)) {
      throw new Error("교육 과제 자료 형식이 올바르지 않습니다.");
    }
    const patientIds = new Set(patients.map(p => p.patient_id));
    const seen = new Set();
    for (const ex of exercises) {
      if (!ex?.scenario_id || seen.has(ex.scenario_id) || !patientIds.has(ex.patient_id) ||
          ex.scoring_rule_type !== "explicit_fact_check_only" || !Array.isArray(ex.tasks) || !ex.tasks.length) {
        throw new Error("교육 과제 식별자, 환자 연결 또는 규칙 형식이 올바르지 않습니다.");
      }
      seen.add(ex.scenario_id);
    }
    return true;
  }

  function findForPatient(exercises, patientId) {
    return (exercises || []).find(ex => ex.patient_id === patientId) || null;
  }

  return { validateExercises, findForPatient };
})();

if (typeof module !== "undefined" && module.exports) module.exports = PRNTeachingGuide;

if (typeof document !== "undefined") {
  window.PRNTeachingGuide = PRNTeachingGuide;
  (function () {
    const mount = document.getElementById("teachingGuideMount");
    if (!mount) return;
    let exercises = null;
    let loading = null;
    const checkedTasks = new Set();

    const el = (tag, text, className) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    };

    async function ensureExercises() {
      if (exercises) return exercises;
      if (!loading) {
        loading = fetch("./data/teaching_exercises.json", { cache: "no-store" })
          .then(r => {
            if (!r.ok) throw new Error("교육 과제 파일을 불러오지 못했습니다.");
            return r.json();
          })
          .then(rows => {
            const ctx = window.PRNComposerHost?.context();
            if (!ctx?.ready) throw new Error("환자 데이터가 준비되지 않았습니다.");
            PRNTeachingGuide.validateExercises(ctx.patients, rows);
            exercises = rows;
            return rows;
          })
          .finally(() => { loading = null; });
      }
      return loading;
    }

    async function renderGuide() {
      const ctx = window.PRNComposerHost?.context();
      if (!ctx?.ready) return;
      try {
        const list = await ensureExercises();
        const ex = PRNTeachingGuide.findForPatient(list, ctx.patientId);
        const wasOpen = mount.querySelector("details.teaching-guide-fold")?.open || false;
        mount.replaceChildren();
        if (!ex) return;

        const doneCount = ex.tasks.filter(t => checkedTasks.has(t.id)).length;
        const fold = el("details", null, "teaching-guide-fold");
        fold.open = wasOpen;

        const summary = el("summary", null, "teaching-guide-summary");
        const left = el("div", null, "teaching-guide-head-left");
        left.appendChild(el("span", ex.level, "guide-level-chip"));
        left.appendChild(el("strong", "PRN 확인 교육 과제 · " + ex.title));
        summary.appendChild(left);
        summary.appendChild(el("span", doneCount + " / " + ex.tasks.length + " 확인", "guide-progress-pill"));
        fold.appendChild(summary);

        const body = el("div", null, "teaching-guide-body");
        body.appendChild(el("p", ex.learning_objective, "teaching-guide-objective"));

        const ul = el("ul", null, "teaching-task-list");
        for (const task of ex.tasks) {
          const li = el("li", null, "teaching-task-item" + (checkedTasks.has(task.id) ? " is-checked" : ""));
          const row = el("div", null, "teaching-task-row");
          const label = el("label", null, "teaching-task-check");
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.checked = checkedTasks.has(task.id);
          cb.dataset.taskId = task.id;
          cb.addEventListener("change", () => {
            if (cb.checked) checkedTasks.add(task.id);
            else checkedTasks.delete(task.id);
            void renderGuide();
          });
          label.appendChild(cb);
          label.appendChild(el("span", task.prompt));
          row.appendChild(label);

          if (task.target_order_id) {
            const jump = el("button", task.target_order_id + " 보기", "guide-jump-btn");
            jump.type = "button";
            jump.addEventListener("click", () => {
              document.dispatchEvent(new CustomEvent("prn-focus-order", { detail: { orderId: task.target_order_id } }));
            });
            row.appendChild(jump);
          }
          li.appendChild(row);

          const hint = el("details", null, "teaching-task-evidence");
          hint.appendChild(el("summary", "확인 근거 보기"));
          hint.appendChild(el("p", task.evidence));
          li.appendChild(hint);
          ul.appendChild(li);
        }
        body.appendChild(ul);
        body.appendChild(el("p", "체크 상태는 현재 브라우저 탭에서만 유지됩니다. 사실·상태·버전 식별 연습용이며 임상 판단이나 투약 승인을 평가하지 않습니다.", "teaching-guide-note"));
        fold.appendChild(body);
        mount.appendChild(fold);
      } catch (err) {
        mount.replaceChildren(el("p", "교육 과제 안내를 불러오지 못했습니다: " + (err?.message || "확인 필요"), "teaching-guide-note"));
      }
    }

    document.addEventListener("prn-data-ready", () => { void renderGuide(); });
    document.getElementById("patientSelect")?.addEventListener("change", () => { void renderGuide(); });
  })();
}

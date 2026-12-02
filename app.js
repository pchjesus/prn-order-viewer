"use strict";

/* Read-only synthetic medication orders. No dosing or administration decision logic. */
const PRNCore = (() => {
  const STATUS = Object.freeze({
    active: { label: "유효", className: "active" },
    "on-hold": { label: "보류", className: "on-hold" },
    stopped: { label: "중지", className: "stopped" },
    completed: { label: "완료", className: "completed" },
    cancelled: { label: "취소", className: "cancelled" },
    draft: { label: "작성 중", className: "other" },
    "entered-in-error": { label: "오류 입력", className: "other" },
    unknown: { label: "상태 미확인", className: "other" }
  });
  const STATUS_RANK = Object.freeze({ active: 0, "on-hold": 1, stopped: 2, completed: 3, cancelled: 4, draft: 5, "entered-in-error": 6, unknown: 7 });

  function validate(catalog, orders, patients = null, shifts = null, reviews = null) {
    if (!Array.isArray(catalog) || !Array.isArray(orders)) throw new Error("약물 및 처방 자료 형식이 잘못되었습니다.");
    const medIDs = new Set();
    for (const med of catalog) {
      if (!med || typeof med.medication_catalog_id !== "string" || !med.medication_catalog_id || !med.ingredient_name_ko || medIDs.has(med.medication_catalog_id)) {
        throw new Error("약물 후보 데이터에 누락되거나 중복된 식별자가 있습니다.");
      }
      medIDs.add(med.medication_catalog_id);
    }
    const orderIDs = new Set();
    for (const order of orders) {
      if (!order || typeof order.order_id !== "string" || !order.order_id || orderIDs.has(order.order_id) ||
          typeof order.patient_id !== "string" || !order.patient_id || !medIDs.has(order.medication_catalog_id) ||
          !["regular", "prn"].includes(order.order_type) || !order.order_status || !Object.hasOwn(STATUS, order.order_status) ||
          (patients !== null && (!order.prescriber_id || !order.prescriber_name || !Number.isFinite(Date.parse(order.ordered_at))))) {
        throw new Error("가상 처방에 잘못된 구분, 상태, 연결 또는 중복 ID가 있습니다.");
      }
      orderIDs.add(order.order_id);
    }
    if (patients !== null) {
      if (!Array.isArray(patients)) throw new Error("가상 환자 목록 형식 오류");
      const ids = new Set();
      for (const patient of patients) {
        if (!patient?.patient_id || ids.has(patient.patient_id) || !patient.display_name) throw new Error("가상 환자 ID 또는 표시명 오류");
        ids.add(patient.patient_id);
      }
      if (orders.some(order => !ids.has(order.patient_id))) throw new Error("처방에서 존재하지 않는 환자를 참조합니다.");
    }
    if (shifts !== null) {
      if (!Array.isArray(shifts)) throw new Error("가상 근무정보 형식 오류");
      const ids = new Set();
      for (const sh of shifts) {
        if (!sh?.shift_id || ids.has(sh.shift_id) || !sh.nurse_id || !sh.login_id || !sh.simulated_now ||
            !(Date.parse(sh.starts_at) <= Date.parse(sh.simulated_now) && Date.parse(sh.simulated_now) < Date.parse(sh.ends_at))) {
          throw new Error("간호사 로그인/근무시간 데이터 오류");
        }
        ids.add(sh.shift_id);
      }
    }
    if (reviews !== null) {
      if (!Array.isArray(reviews) || !Array.isArray(shifts)) throw new Error("처방 확인 이력 형식 오류");
      const ids = new Set();
      for (const event of reviews) {
        const sh = shifts.find(x => x.shift_id === event.shift_id);
        if (!event?.event_id || ids.has(event.event_id) || !orderIDs.has(event.order_id) ||
            !sh || event.nurse_id !== sh.nurse_id || event.action !== "read_acknowledgement" ||
            !(Date.parse(sh.starts_at) <= Date.parse(event.confirmed_at) && Date.parse(event.confirmed_at) < Date.parse(sh.ends_at))) {
          throw new Error("처방 확인 이력의 간호사/근무시간/처방 연결 오류");
        }
        ids.add(event.event_id);
      }
    }
    return true;
  }

  function canAcknowledge(order, shift) {
    return Boolean(order && shift?.nurse_id && shift?.login_id &&
      Date.parse(shift.starts_at) <= Date.parse(shift.simulated_now) &&
      Date.parse(shift.simulated_now) < Date.parse(shift.ends_at) &&
      (!order.ordered_at || Date.parse(order.ordered_at) <= Date.parse(shift.simulated_now)) &&
      (!order.last_modified_at || Date.parse(order.last_modified_at) <= Date.parse(shift.simulated_now)));
  }

  function appendAcknowledge(events, order, shift) {
    if (!Array.isArray(events) || !canAcknowledge(order, shift)) throw new Error("현재 로그인/근무 시간에는 확인을 기록할 수 없습니다.");
    if (events.some(x => x.order_id === order.order_id && x.shift_id === shift.shift_id && x.nurse_id === shift.nurse_id && x.confirmed_at === shift.simulated_now && (x.order_revision ?? 0) === (order.order_revision ?? 0))) {
      throw new Error("현재 가상 근무 세션에서 이미 확인한 처방입니다.");
    }
    return [...events, {event_id:`SIM-ACK-LIVE-${events.length + 1}`,order_id:order.order_id,nurse_id:shift.nurse_id,
      shift_id:shift.shift_id,confirmed_at:shift.simulated_now,order_revision:order.order_revision??0,action:"read_acknowledgement",session_only:true}];
  }

  function getOrderReviews(reviews, orderId) {
    return (reviews || []).filter(x => x.order_id === orderId).slice().sort((a,b) => Date.parse(b.confirmed_at)-Date.parse(a.confirmed_at));
  }

  function getVisibleOrders(orders, { patientId, tab = "all", query = "", status = "all", sort = "default" } = {}) {
    if (!Array.isArray(orders)) return [];
    const needle = String(query ?? "").trim().toLocaleLowerCase("ko");
    const matched = orders.filter(order => {
      if (!order || order.patient_id !== patientId) return false;
      if (tab === "prn" && order.order_type !== "prn") return false;
      if (status !== "all" && order.order_status !== status) return false;
      if (!needle) return true;
      return [order.order_display_name, order.order_id, order.indication, order.administration_condition, order.ingredient_name_ko, order.ingredient_name_en, order.medication_catalog_id, order.prescriber_name]
        .some(x => String(x ?? "").toLocaleLowerCase("ko").includes(needle));
    });
    if (sort === "newest") {
      return matched.slice().sort((a, b) => (Date.parse(b.ordered_at) || 0) - (Date.parse(a.ordered_at) || 0));
    }
    if (sort === "name") {
      return matched.slice().sort((a, b) => String(a.ingredient_name_ko ?? "").localeCompare(String(b.ingredient_name_ko ?? ""), "ko"));
    }
    if (sort === "status") {
      return matched.slice().sort((a, b) => (STATUS_RANK[a.order_status] ?? 9) - (STATUS_RANK[b.order_status] ?? 9));
    }
    // Stable active-first ordering applies only to the PRN tab's all-status view.
    if (tab === "prn" && status === "all") {
      return matched.slice().sort((a, b) => Number(b.order_status === "active") - Number(a.order_status === "active"));
    }
    return matched;
  }

  function enrichOrders(catalog, orders) {
    const byId = new Map(catalog.map(med => [med.medication_catalog_id, med]));
    return orders.map(order => {
      const med = byId.get(order.medication_catalog_id);
      return { ...order, ingredient_name_ko: med?.ingredient_name_ko ?? "미기재", ingredient_name_en: med?.ingredient_name_en ?? "", category_name_ko: med?.category_name_ko ?? "분류 미확인", review_status: med?.review_status ?? "unverified" };
    });
  }

  function distinctPatientIds(orders) { return [...new Set(orders.map(o => o.patient_id))]; }
  function getStatusKeys(orders, patientId, tab) {
    return [...new Set(orders.filter(o => o.patient_id === patientId && (tab !== "prn" || o.order_type === "prn")).map(o => o.order_status))];
  }
  function getPrnConfirmation(order) {
    if (!order || order.order_type !== "prn") return null;
    // Only the current free-text instructions are displayed. Structured data may be stale after a revision.
    const current = value => value === null || value === undefined || !String(value).trim() ? null : String(value);
    return {
      indication: current(order.indication),
      condition: current(order.administration_condition),
      dose: current(order.dose_instruction),
      route: current(order.route_instruction),
      frequency: current(order.frequency_instruction),
      maximum: current(order.maximum_limit_instruction)
    };
  }
  function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  }
  return { STATUS, validate, canAcknowledge, appendAcknowledge, getOrderReviews,
    getVisibleOrders, enrichOrders, distinctPatientIds, getStatusKeys, getPrnConfirmation, escapeHTML };
})();

if (typeof module !== "undefined" && module.exports) module.exports = PRNCore;

if (typeof document !== "undefined") {
  const { STATUS, validate, canAcknowledge, appendAcknowledge, getOrderReviews,
    getVisibleOrders, enrichOrders, getStatusKeys, getPrnConfirmation, escapeHTML: e } = PRNCore;
  const byId = id => document.getElementById(id);
  const state = { patientId: null, tab: "all", query: "", status: "all", sort: "default", selectedOrderId: null, flashOrderId: null,
    orders: [], patients: [], profiles: [], shifts: [], reviews: [], medCatalog: [], orderEvents: [], sessionShiftId: null, loading: true };
  const currentShift = () => state.shifts.find(s => s.shift_id === state.sessionShiftId);
  const formatTime = time => time ? String(time).replace("T", " ").replace(/\+09:00$/, " KST") : "미기재";
  const getNurseName = nurseId => state.shifts.find(s => s.nurse_id === nurseId)?.nurse_name ?? "가상 간호사 정보 없음";
  const lastReview = orderId => {
    const order=state.orders.find(x=>x.order_id===orderId);
    return getOrderReviews(state.reviews,orderId).find(x=>(x.order_revision??0)===(order?.order_revision??0));
  };
  const miss = val => val === null || val === undefined || String(val).trim() === "";
  const showVal = val => miss(val) ? '<span class="missing">미기재 · 미검증</span>' : e(val);
  const badge = status => { const s = STATUS[status] || STATUS.unknown; return `<span class="status-chip ${s.className}">${e(s.label)}</span>`; };
  const htmlStatus = status => STATUS[status]?.label ?? "상태 미확인";
  const modeText = order => order.order_priority === "stat" ? "응급(STAT)" : order.order_type === "prn" ? "PRN" : "정규";
  const modeClass = order => order.order_priority === "stat" ? "is-stat" : order.order_type === "prn" ? "is-prn" : "is-regular";

  function setTab(tab) {
    state.tab = tab;
    state.status = "all";
    state.selectedOrderId = null;
    byId("tabAll").classList.toggle("active", tab === "all");
    byId("tabPrn").classList.toggle("active", tab === "prn");
    byId("tabAll").setAttribute("aria-selected", String(tab === "all"));
    byId("tabPrn").setAttribute("aria-selected", String(tab === "prn"));
    render();
  }

  function fillStatusChoices() {
    const select = byId("statusFilter");
    const available = getStatusKeys(state.orders, state.patientId, state.tab);
    if (state.status !== "all" && !available.includes(state.status)) state.status = "all";
    select.replaceChildren(new Option("모든 상태", "all"));
    for (const key of Object.keys(STATUS)) {
      if (available.includes(key)) select.add(new Option(htmlStatus(key), key));
    }
    select.value = state.status;
  }

  function renderPatientStrip(patient, profile, total, prnTotal) {
    const strip = byId("patientBannerMeta");
    if (!strip) return;
    if (!patient) { strip.innerHTML = ""; return; }
    const statCount = total.filter(o => o.order_priority === "stat").length;
    const allergyLabel = profile?.allergy?.status === "unknown" ? "알레르기 미확인" : e(profile?.allergy?.status || "미확인");
    const primaryDoc = profile?.primary_physician?.name || "미기재";
    strip.innerHTML = `
      <span class="ctx-pill ctx-id">${e(patient.display_name)} · ${e(patient.age)}세/${e(patient.sex)} · ${e(patient.bed)}</span>
      <span class="ctx-pill ctx-diag">${e(patient.primary_problem)}</span>
      <span class="ctx-pill">주치의 ${e(primaryDoc)}</span>
      <span class="ctx-pill ctx-allergy">${allergyLabel}</span>
      <span class="ctx-pill ctx-counts">전체 ${total.length} · PRN ${prnTotal.length}${statCount ? ` · STAT ${statCount}` : ""}</span>
    `;
    const navBadge = byId("navPrnBadge");
    if (navBadge) navBadge.textContent = String(prnTotal.length);
  }

  function renderDetail() {
    const content = byId("detailContent");
    const order = state.orders.find(o => o.order_id === state.selectedOrderId);
    if (!order) {
      byId("detailPanel").classList.remove("mobile-open");
      content.innerHTML = '<div class="detail-placeholder"><div class="placeholder-icon" aria-hidden="true">▤</div><strong>처방을 선택해 주세요</strong><p>목록에서 처방을 선택하면 현재 지시, PRN 핵심 확인, 열람 이력과 최초 원문을 확인할 수 있습니다.</p></div>';
      return;
    }
    const reviews = getOrderReviews(state.reviews, order.order_id);
    const shift = currentShift();
    const currentRevisionAcknowledged=reviews.some(x=>(x.order_revision??0)===(order.order_revision??0));
    const allowAck = canAcknowledge(order, shift) && !reviews.some(r => r.shift_id === shift.shift_id && r.confirmed_at === shift.simulated_now && (r.order_revision??0)===(order.order_revision??0));
    const reviewHistory = reviews.length
      ? reviews.map(r => `<div class="review-row"><strong>${e(getNurseName(r.nurse_id))}</strong><span>${e(formatTime(r.confirmed_at))}</span><small>열람 확인 · ${e(r.shift_id)} · 처방 버전 ${e(r.order_revision??0)}${(r.order_revision??0)!==(order.order_revision??0)?" · 이전 버전 확인":""}${r.session_only ? " · 현재 탭 유지" : " · 예시 기록"}</small></div>`).join("")
      : '<p class="review-empty">열람 확인 기록 없음</p>';

    const structured=order.instruction_structure;
    const stale=structured?.stale_sections||[];
    const currentField=(name,value)=>stale.includes(name)?"이전 버전 값 · 구조화 재입력 필요":value;
    const productSummary=structured?[structured.product?.name,structured.product?.form,structured.product?.strength].filter(Boolean).join(" / "):null;
    const doseSummary=structured?.dose?structured.dose.value+" "+structured.dose.unit:null;
    const scheduleSummary=structured?.schedule?[
      structured.schedule.frequency?structured.schedule.frequency.period+"당 "+structured.schedule.frequency.count+"회":null,
      structured.schedule.interval?structured.schedule.interval.value+" "+structured.schedule.interval.unit:null,
      structured.schedule.times?.length?"시각 "+structured.schedule.times.join(", "):null
    ].filter(Boolean).join(" / "):null;
    const maxSummary=structured?.maximum?[
      structured.maximum.dose?structured.maximum.dose.value+" "+structured.maximum.dose.unit:null,
      structured.maximum.administrations?structured.maximum.administrations.period+"당 "+structured.maximum.administrations.count+"회":null
    ].filter(Boolean).join(" / "):null;
    const field = (label, val, full = false) => `<div class="detail-field${full ? " full" : ""}"><span class="detail-label">${e(label)}</span><span class="detail-value">${showVal(val)}</span></div>`;
    const prn = getPrnConfirmation(order);
    // No inferred timing, dose, eligibility or safety judgement. Summary uses the current textual version only.
    const prnBrief = prn ? `<section class="prn-confirmation" aria-label="현재 PRN 처방 핵심 확인">
      <h3>현재 PRN 처방 핵심 확인 <span class="prn-confirmation-version">버전 ${e(order.order_revision ?? 0)} · ${e(htmlStatus(order.order_status))}</span></h3>
      <p class="prn-confirmation-note">현재 버전의 명시 지시만 표시합니다. 미기재 항목을 추정하거나 투약 가능 여부를 판단하지 않습니다.</p>
      <div class="prn-confirmation-grid">
        ${field("적응증", prn.indication)}
        ${field("PRN 투여 조건", prn.condition)}
        ${field("1회 용량", prn.dose)}
        ${field("투여 경로", prn.route)}
        ${field("투여 빈도·간격", prn.frequency, true)}
        ${field("최대량·횟수 지시", prn.maximum, true)}
      </div>
    </section>` : "";
    content.innerHTML = `
      <div class="detail-title">${e(order.ingredient_name_ko)}</div>
      <div class="detail-code">${e(order.order_id)} · ${e(order.medication_catalog_id)}</div>
      <div class="detail-badges">${badge(order.order_status)}<span class="type-chip ${modeClass(order)}">${modeText(order)} 처방</span>${order.order_revision ? `<span class="type-chip is-rev">버전 ${e(order.order_revision)}</span>` : ""}</div>
      <div class="detail-quick-actions">
        <button type="button" class="quick-action-btn" id="detailOpenHistory">이 처방 변경·보류 기록 →</button>
        <button type="button" class="quick-action-btn" id="detailOpenPatient">환자 정보 보기</button>
      </div>
      ${order.order_revision ? '<div class="detail-alert is-revision">처방이 변경된 시뮬레이션 기록입니다. 상단 지시는 현재 버전이며, 하단 최초 원문은 변경 전 내용일 수 있습니다.</div>' : ""}
      ${order.order_revision && !currentRevisionAcknowledged ? '<div class="detail-alert is-warn">현재 변경 버전에 대한 간호사 열람 확인 기록이 없습니다. 과거 버전 확인과 구별해 주세요.</div>' : ""}
      ${stale.length?'<div class="detail-alert is-warn">일부 구조화 항목은 이전 버전 자료입니다: '+e(stale.join(", "))+'</div>':""}
      ${prnBrief}
      <div class="details-grid">
        ${field("가상 처방명", order.order_display_name, true)}
        ${field("처방자", `${order.prescriber_name || "미기재"} (${order.prescriber_id || "ID 없음"})`,true)}
        ${field("처방 작성", formatTime(order.ordered_at), true)}
        ${field("모의 처방 우선순위", order.order_priority === "stat" ? "응급(STAT)" : "일반")}
        ${field("모의 예정 시각", order.scheduled_at)}
        ${prn ? "" : field("PRN 투여 조건", order.administration_condition, true)}
        ${field("처방 상태", htmlStatus(order.order_status))}
        ${field("변경 버전", order.order_revision ? "수정 "+order.order_revision+"회" : "최초 처방")}
        ${field("최종 변경자", order.last_modifier_name)}
        ${field("최종 변경 시각", order.last_modified_at)}
        ${field("약물 분류", order.category_name_ko)}
        ${field("구조화 자료 여부",structured?"명시적으로 입력 · 임상 미검증":"기존 자유문장 / 자동변환 없음",true)}
        ${structured?field("제품 / 제형 / 함량(명시 입력)",productSummary,true):""}
        ${structured?field("구조화 용량",currentField("dose",doseSummary)):""}
        ${structured?field("구조화 경로 코드",currentField("route",structured.route?.code)):""}
        ${structured?field("구조화 빈도 / 간격 / 시각",currentField("schedule",scheduleSummary),true):""}
        ${structured?field("구조화 최대 지시",currentField("maximum",maxSummary),true):""}
        ${structured?field("구조화 PRN 조건",currentField("prn",structured.prn?[structured.prn.indication,structured.prn.condition].filter(Boolean).join(" / "):null),true):""}
        ${prn ? "" : field("1회 용량", order.dose_instruction)}
        ${prn ? "" : field("투여 경로", order.route_instruction)}
        ${prn ? "" : field("적응증", order.indication, true)}
        ${prn ? "" : field("투여 빈도·간격", order.frequency_instruction, true)}
        ${prn ? "" : field("최대량·횟수 지시", order.maximum_limit_instruction, true)}
        ${field("특이사항", order.special_instruction, true)}
      </div>
      <div class="detail-section"><h3>처방 열람 확인 · 시뮬레이션</h3>
        <p class="review-description">열람 확인은 처방 승인·투약 수행과 별개이며, 현재 탭에서만 유지됩니다.</p>
        <div class="review-history">${reviewHistory}</div>
        <button type="button" class="ack-button" id="ackButton" ${allowAck ? "" : "disabled"}>${allowAck ? "현재 로그인 간호사로 열람 확인" : "이 계정·시각에는 기록 불가 또는 이미 확인"}</button>
      </div>
      <div class="detail-section"><h3>최초 입력 처방 원문 · 버전 0</h3><p class="review-description">최초 입력 당시 원문입니다. 변경 이후에는 상단 최신 지시와 다를 수 있습니다.</p><div class="order-original">${e(order.original_order_text ?? "원문 미기재")}</div></div>
      <details class="detail-meta-fold">
        <summary>데이터 출처 및 검증 상태</summary>
        <div class="details-grid">${field("환자 ID", order.patient_id)}${field("자료 성격", "교육·시연용 가상 처방")}${field("성분 검증", order.review_status, true)}${field("테스트 시나리오", order.scenario_note, true)}</div>
      </details>
      <p class="detail-footnote">임상 미검증 교육용 예시입니다. '유효' 상태는 투약 가능 판정이 아닙니다.</p>`;
    const button = byId("ackButton");
    if (button && allowAck) button.addEventListener("click", () => {
      try { state.reviews = appendAcknowledge(state.reviews, order, currentShift()); render(); }
      catch (error) { window.alert(error.message); }
    });
    byId("detailOpenHistory")?.addEventListener("click", () => {
      document.dispatchEvent(new CustomEvent("prn-open-history", { detail: { orderId: order.order_id } }));
    });
    byId("detailOpenPatient")?.addEventListener("click", () => {
      document.querySelector('[data-nav="patient"]')?.click();
    });
  }

  function render() {
    if (state.loading) return;
    fillStatusChoices();
    const total = state.orders.filter(o => o.patient_id === state.patientId);
    const prnTotal = total.filter(o => o.order_type === "prn");
    const visible = getVisibleOrders(state.orders, state);
    if (state.selectedOrderId && !visible.some(o => o.order_id === state.selectedOrderId)) state.selectedOrderId = null;
    byId("allCount").textContent = String(total.length);
    byId("prnCount").textContent = String(prnTotal.length);
    byId("visibleCount").textContent = `${visible.length}건`;
    const patient = state.patients.find(p => p.patient_id === state.patientId);
    byId("patientContext").textContent = `${patient ? patient.display_name : state.patientId} · 전체 ${total.length}건 / PRN ${prnTotal.length}건`;
    const profile=window.PRNPatientProfiles?.find(state.profiles,state.patientId);
    renderPatientStrip(patient, profile, total, prnTotal);

    const extra=patient&&profile?window.PRNPatientProfiles.rows(profile,patient).map(([key,value])=>
      `<div class="patient-profile-entry"><strong>${e(key)}</strong><span>${showVal(value)}</span></div>`).join(""):"";
    byId("patientSummary").innerHTML = patient ?
      `<div class="patient-hero-line"><strong>${e(patient.display_name)} (${e(patient.patient_id)})</strong><span>${e(patient.age)}세 / ${e(patient.sex)} · ${e(patient.bed)} · 입원 ${e(patient.admission_date)}</span></div>
       <div class="patient-problem-line"><strong>주요 경과:</strong> ${e(patient.primary_problem)} — ${e(patient.current_condition)}</div>
       <div class="patient-profile-grid">${extra}</div>
       <div class="patient-quick-links"><button type="button" class="quick-action-btn" id="patientToOrders">약물 처방 조회 →</button><button type="button" class="quick-action-btn" id="patientToHandoff">인계 · Kardex →</button></div>
       <p class="simulation-footnote">확인되지 않은 알레르기·검사·장치 항목은 의학적 정상 또는 이상 소견을 의미하지 않습니다.</p>` : "가상 환자 정보가 없습니다.";
    byId("patientToOrders")?.addEventListener("click", () => document.querySelector('[data-nav="orders"]')?.click());
    byId("patientToHandoff")?.addEventListener("click", () => document.querySelector('[data-nav="handoff"]')?.click());

    const shift = currentShift();
    byId("sessionContext").textContent = shift ? `${shift.login_id} · ${shift.nurse_name} · 모의 시각 ${formatTime(shift.simulated_now)}` : "로그인 세션을 선택해 주세요";
    byId("viewNote").textContent = state.tab === "prn" ? "PRN 전체 상태 표시 · 유효 처방 우선 정렬 (상태 표시는 투약 가능 여부가 아닙니다)" : "정규·PRN·STAT 약물 처방을 함께 표시합니다.";
    byId("listFooter").textContent = `표시 ${visible.length}건 / 현재 탭 ${state.tab === "prn" ? prnTotal.length : total.length}건 · 상태 필터: ${state.status === "all" ? "전체" : htmlStatus(state.status)}`;

    const clearBtn = byId("clearSearch");
    if (clearBtn) clearBtn.hidden = !state.query;

    const body = byId("ordersBody");
    if (!visible.length) {
      const msg = total.length === 0 ? "이 환자에 대한 가상 처방이 없습니다." :
        (state.tab === "prn" && prnTotal.length === 0) ? "이 환자에게 등록된 PRN 약물 처방이 없습니다. (정상 조회 결과)" :
        "검색어나 상태 필터에 맞는 처방이 없습니다.";
      body.innerHTML = `<tr><td colspan="7" class="table-message">${e(msg)}</td></tr>`;
    } else {
      body.innerHTML = visible.map(o => {
        const rev = lastReview(o.order_id);
        const rowClass = [o.order_id === state.selectedOrderId ? "is-selected" : "", o.order_id === state.flashOrderId ? "is-flash" : ""].filter(Boolean).join(" ");
        return `<tr tabindex="0" role="button" aria-label="${e(o.ingredient_name_ko)} 가상 처방 상세 보기" data-order-id="${e(o.order_id)}" class="${rowClass}">
        <td>${badge(o.order_status)}</td><td><div class="drug-head-row"><span class="drug-name">${e(o.ingredient_name_ko)}</span><span class="mini-type-tag ${modeClass(o)}">${modeText(o)}</span></div><span class="drug-sub">${e(o.order_id)} · 처방 ${e(o.prescriber_name || "미기재")} · 열람 ${e(rev ? getNurseName(rev.nurse_id) : "없음")}</span>${o.order_type==="prn"&&!miss(o.administration_condition)?`<span class="drug-sub prn-list-condition">PRN 조건: ${e(o.administration_condition)}</span>`:""}${o.order_revision>0?`<span class="drug-sub prn-list-revision">변경 버전 ${e(o.order_revision)} · 현재 지시 확인</span>`:""}</td>
        <td>${showVal(o.dose_instruction)}</td><td>${showVal(o.route_instruction)}</td><td>${showVal(o.indication)}</td><td>${showVal(o.frequency_instruction)}</td>
        <td><button type="button" class="detail-link" data-detail-id="${e(o.order_id)}" aria-label="${e(o.ingredient_name_ko)} 상세 보기">보기</button></td></tr>`;
      }).join("");
    }
    state.flashOrderId = null;
    renderDetail();
  }

  function selectOrder(id) {
    if (!state.orders.some(o => o.order_id === id && o.patient_id === state.patientId)) return;
    state.selectedOrderId = id;
    render();
    if (window.matchMedia("(max-width: 850px)").matches) {
      byId("detailPanel").classList.add("mobile-open");
      byId("detailPanel").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  async function loadData() {
    byId("ordersBody").innerHTML = '<tr><td colspan="7" class="table-message">가상 데이터를 불러오는 중…</td></tr>';
    try {
      const urls = ["./data/medication_catalog_candidates.json", "./data/simulated_orders_SCHEMA_ONLY.json",
        "./data/patients.json", "./data/staff_shifts.json", "./data/verification_events.json", "./data/patient_profiles.json"];
      const response = await Promise.all(urls.map(url => fetch(url, { cache: "no-store" })));
      if (response.some(r => !r.ok)) throw new Error("가상 데이터 파일을 찾을 수 없습니다.");
      const [catalog, orders, patients, shifts, reviews, profiles] = await Promise.all(response.map(r => r.json()));
      validate(catalog, orders, patients, shifts, reviews);
      window.PRNPatientProfiles.validate(patients,profiles);
      state.medCatalog = catalog;
      state.orderEvents = [];
      state.orders = enrichOrders(catalog, orders);
      state.patients = patients; state.profiles = profiles; state.shifts = shifts; state.reviews = reviews;
      state.sessionShiftId = shifts[0]?.shift_id ?? null;
      const patientIds = patients.map(p => p.patient_id);
      state.patientId = patientIds[0] ?? null;
      state.tab = "all"; state.status = "all"; state.query = ""; state.sort = "default"; state.selectedOrderId = null;
      byId("searchInput").value = "";
      if (byId("sortSelect")) { byId("sortSelect").value = "default"; byId("sortSelect").disabled = false; }
      const picker = byId("patientSelect");
      picker.replaceChildren();
      for (const patient of patients) picker.add(new Option(`${patient.display_name} · ${patient.bed} (${patient.patient_id})`, patient.patient_id));
      const sessionPicker = byId("sessionSelect");
      sessionPicker.replaceChildren();
      for (const shift of shifts) sessionPicker.add(new Option(`${shift.shift_label} · ${shift.nurse_name}`, shift.shift_id));
      sessionPicker.value = state.sessionShiftId;
      picker.value = state.patientId;
      picker.disabled = patients.length === 0;
      sessionPicker.disabled = shifts.length === 0;
      byId("searchInput").disabled = false;
      byId("statusFilter").disabled = false;
      byId("tabAll").disabled = false;
      byId("tabPrn").disabled = false;
      state.loading = false;
      setTab("all");
      document.dispatchEvent(new Event("prn-data-ready"));
    } catch (error) {
      state.loading = true;
      byId("ordersBody").innerHTML = `<tr><td colspan="7" class="table-message"><strong>가상 데이터 로드 실패</strong><p style="margin-top:9px">${e(error.message)}</p><p style="margin-top:9px">HTML을 직접 열지 말고 프로젝트 폴더에서 <code>python -m http.server 8000</code>을 실행한 뒤 접속하세요.</p><button type="button" class="detail-link" id="retryLoad" style="margin-top:12px">다시 시도</button></td></tr>`;
      byId("retryLoad").addEventListener("click", loadData);
      byId("patientContext").textContent = "데이터 확인 필요";
      byId("visibleCount").textContent = "오류";
    }
  }

  // Narrow controlled interface for the simulation-only prescriber screen.
  // No backend persistence; no access to or mutation of nurse login/review state.
  window.PRNComposerHost = Object.freeze({
    context: () => ({
      patientId:state.patientId,
      patients:state.patients.slice(),
      profiles:state.profiles.slice(),
      catalog:state.medCatalog.slice(),
      existing:state.orders.slice(),
      doctors:[...new Map(state.orders.filter(o => o.prescriber_id && o.prescriber_name)
        .map(o => [o.prescriber_id,{prescriber_id:o.prescriber_id,prescriber_name:o.prescriber_name}])).values()],
      simulatedNow:currentShift()?.simulated_now ?? null,
      ready:!state.loading
    }),
    addOrder: (order) => {
      if(state.loading) throw new Error("가상 처방 정보를 불러오는 중입니다.");
      if(!order?.simulated_input || order.order_domain!=="medication" || !["regular","prn"].includes(order.order_type)
        || !["routine","stat"].includes(order.order_priority) ||
        order.patient_id!==state.patientId || state.orders.some(o=>o.order_id===order.order_id)) {
        throw new Error("현재 환자와 연관되지 않거나 중복된 가상 처방입니다.");
      }
      validate(state.medCatalog,[order],state.patients);
      const newOrder=enrichOrders(state.medCatalog,[order])[0];
      const nextEvents=window.PRNHistoryModel.createAddEvent([...state.orders,newOrder],state.orderEvents,newOrder);
      state.orders=[...state.orders,newOrder];
      state.orderEvents=nextEvents;
      setTab(order.order_type==="prn" ? "prn" : "all");
      state.selectedOrderId=order.order_id;
      state.flashOrderId=order.order_id;
      render();
      document.dispatchEvent(new Event("prn-orders-changed"));
      return order.order_id;
    },
    getHistory: () => state.orderEvents.filter(x=>x.patient_id===state.patientId).map(x=>JSON.parse(JSON.stringify(x))),
    updateOrder: input => {
      if(state.loading)throw new Error("환자 데이터가 준비되지 않았습니다.");
      if(!window.PRNHistoryModel)throw new Error("처방 변경 모듈을 불러오지 못했습니다.");
      if(input.patient_id!==state.patientId)throw new Error("다른 환자에 대한 변경은 거부됩니다.");
      const doctors=[...new Map(state.orders.filter(o=>o.prescriber_id&&o.prescriber_name)
        .map(o=>[o.prescriber_id,{id:o.prescriber_id,name:o.prescriber_name}])).values()];
      if(!doctors.some(d=>d.id===input.actor_id&&d.name===input.actor_name))throw new Error("유효하지 않은 가상 처방자입니다.");
      const change=window.PRNHistoryModel.transition(state.orders,state.orderEvents,input);
      validate(state.medCatalog,change.orders,state.patients,state.shifts,state.reviews);
      state.orders=change.orders;
      state.orderEvents=change.events;
      state.selectedOrderId=input.order_id;
      state.flashOrderId=input.order_id;
      render();
      document.dispatchEvent(new Event("prn-orders-changed"));
      return change.event.event_id;
    }
  });

  document.addEventListener("prn-focus-order", ev => {
    const targetId = ev.detail?.orderId;
    if (!targetId) return;
    const order = state.orders.find(o => o.order_id === targetId && o.patient_id === state.patientId);
    if (!order) return;
    document.querySelector('[data-nav="orders"]')?.click();
    state.query = "";
    state.status = "all";
    byId("searchInput").value = "";
    if (order.order_type !== "prn" && state.tab === "prn") setTab("all");
    state.selectedOrderId = targetId;
    state.flashOrderId = targetId;
    render();
    if (window.matchMedia("(max-width: 850px)").matches) {
      byId("detailPanel").classList.add("mobile-open");
      byId("detailPanel").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  byId("tabAll").addEventListener("click", () => setTab("all"));
  byId("tabPrn").addEventListener("click", () => setTab("prn"));
  byId("sessionSelect").addEventListener("change", ev => { state.sessionShiftId = ev.target.value; render(); });
  byId("patientSelect").addEventListener("change", ev => {
    state.patientId = ev.target.value;
    state.tab = "all";
    state.status = "all";
    state.query = "";
    state.sort = "default";
    state.selectedOrderId = null;
    byId("searchInput").value = "";
    if (byId("sortSelect")) byId("sortSelect").value = "default";
    setTab("all");
  });
  byId("searchInput").addEventListener("input", ev => { state.query = ev.target.value; render(); });
  byId("clearSearch")?.addEventListener("click", () => { state.query = ""; byId("searchInput").value = ""; byId("searchInput").focus(); render(); });
  byId("statusFilter").addEventListener("change", ev => { state.status = ev.target.value; state.selectedOrderId = null; render(); });
  byId("sortSelect")?.addEventListener("change", ev => { state.sort = ev.target.value; render(); });
  byId("ordersBody").addEventListener("click", ev => { const el = ev.target.closest("[data-detail-id], [data-order-id]"); if (el) selectOrder(el.dataset.detailId || el.dataset.orderId); });
  byId("ordersBody").addEventListener("keydown", ev => { if (ev.target.matches("tr[data-order-id]") && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); selectOrder(ev.target.dataset.orderId); } });
  byId("closeDetail").addEventListener("click", () => { byId("detailPanel").classList.remove("mobile-open"); state.selectedOrderId = null; render(); });
  loadData();
}

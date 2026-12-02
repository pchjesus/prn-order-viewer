"use strict";
/* Physician-order entry simulator. Ephemeral records only, no medical advice, no real signing. */
(function () {
  if (typeof document === "undefined") return;
  const el = id => document.getElementById(id);
  const toggle = el("composerToggle"), panel = el("composerPanel"), form = el("composerForm");
  const info = el("composerMessage"), patient = el("composerPatient"), provider = el("composerProvider"),
    med = el("composerMedication"), mode = el("composerMode"), condition = el("composerConditionRow"),
    when = el("composerWhen"), viewOrder = el("composerViewOrder"), medFilter = el("composerMedFilter");
  if (![toggle,panel,form,info,patient,provider,med,mode,condition,when,viewOrder].every(Boolean)) return;
  const append = (select,label,value) => select.add(new Option(String(label),String(value)));
  function context() {
    if (!window.PRNComposerHost || !window.PRNOrderComposer) throw new Error("의사 처방 시뮬레이터가 아직 준비되지 않았습니다.");
    return window.PRNComposerHost.context();
  }
  function populateMedications(ctx, filterText) {
    const previousMedication=med.value;
    const needle = String(filterText || "").trim().toLocaleLowerCase("ko");
    const items = needle
      ? ctx.catalog.filter(item =>
          [item.ingredient_name_ko, item.ingredient_name_en, item.category_name_ko, item.medication_catalog_id]
            .some(v => String(v || "").toLocaleLowerCase("ko").includes(needle)))
      : ctx.catalog;
    med.replaceChildren();
    append(med, needle ? `검색 결과 ${items.length}종 중 선택` : "약물 성분을 선택하세요", "");
    for (const item of items) append(med, item.ingredient_name_ko + " · " + item.category_name_ko, item.medication_catalog_id);
    if ([...med.options].some(o => o.value === previousMedication)) med.value=previousMedication;
  }
  function refresh() {
    const ctx=context();
    if(!ctx.ready){form.querySelector("button[type=submit]").disabled=true;return;}
    patient.textContent=ctx.patients.find(p=>p.patient_id===ctx.patientId)?.display_name+
      " ("+ctx.patientId+") · 가상 환자";
    // Reopening the form on the same patient must preserve an unfinished draft.
    const previousProvider=provider.value,previousTime=when.value;
    provider.replaceChildren();
    for(const d of ctx.doctors) append(provider,d.prescriber_name+" ("+d.prescriber_id+")",d.prescriber_id);
    const primary=ctx.profiles?.find(p=>p.patient_id===ctx.patientId)?.primary_physician?.id;
    if(!refresh.lastPatient||refresh.lastPatient!==ctx.patientId)provider.value=primary||provider.value;
    else if([...provider.options].some(o=>o.value===previousProvider))provider.value=previousProvider;
    refresh.lastPatient=ctx.patientId;
    populateMedications(ctx, medFilter?.value || "");
    when.value=previousTime||(ctx.simulatedNow||"2026-10-10T10:30:00+09:00").slice(0,16);
    form.querySelector("button[type=submit]").disabled=false;
  }
  function updateMode() {
    const prn=mode.value==="prn";
    condition.hidden=!prn;
    el("composerCondition").required=prn;
    el("composerIndication").required=prn;
    el("composerModeHint").textContent=mode.value==="emergency"?
      "응급은 우선순위 STAT로 보존되며 PRN 자동 분류가 아닙니다.":
      prn?"PRN은 적응증과 구체적인 투여 조건이 모두 필요합니다.":
      "정규 처방은 기본 우선순위 routine으로 기록됩니다.";
  }
  medFilter?.addEventListener("input", () => {
    try { const ctx = context(); if (ctx.ready) populateMedications(ctx, medFilter.value); } catch {}
  });
  toggle.addEventListener("click",()=>{
    panel.hidden=!panel.hidden;
    toggle.setAttribute("aria-expanded",String(!panel.hidden));
    if(!panel.hidden){try{refresh();}catch(e){info.textContent=e.message;}panel.scrollIntoView({block:"nearest"});}
  });
  mode.addEventListener("change",updateMode);
  viewOrder.addEventListener("click",()=>document.querySelector('[data-nav="orders"]')?.click());
  document.addEventListener("prn-data-ready",()=>{if(!panel.hidden)refresh();});
  el("patientSelect").addEventListener("change",()=>{
    // Prevent dose/route/time typed for a different patient from carrying over.
    form.reset();
    if (medFilter) medFilter.value = "";
    mode.value="regular";
    updateMode();
    viewOrder.hidden=true;
    info.textContent="환자가 변경되어 이전 환자의 미등록 처방 입력값을 초기화했습니다.";
    if(!panel.hidden)refresh();
  });
  form.addEventListener("submit",ev=>{
    ev.preventDefault();
    info.textContent="";
    viewOrder.hidden=true;
    try {
      const ctx=context();
      if(!ctx.ready) throw new Error("기본 자료가 준비되지 않았습니다.");
      const local=when.value;
      if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) throw new Error("모의 처방 시각을 입력해 주세요.");
      // Fixed +09:00 only for this synthetic Korean time-zone scenario.
      const get=id=>el(id).value;
      const data={
        patient_id:ctx.patientId,medication_catalog_id:med.value,prescriber_id:provider.value,
        mode:mode.value,dose_instruction:get("composerDose"),route_instruction:get("composerRoute"),
        frequency_instruction:get("composerFrequency"),indication:get("composerIndication"),
        administration_condition:get("composerCondition"),maximum_limit_instruction:get("composerLimit"),
        special_instruction:get("composerSpecial"),ordered_at:local+":00+09:00",
        scheduled_at:get("composerScheduled")?get("composerScheduled")+":00+09:00":null,
        structured_fields:{
          product_name:get("composerProductName"),dosage_form:get("composerDosageForm"),
          strength_text:get("composerStrengthText"),dose_value:get("composerDoseValue"),
          dose_unit:get("composerDoseUnit"),route_code:get("composerRouteCode"),
          frequency_count:get("composerFrequencyCount"),frequency_period:get("composerFrequencyPeriod"),
          interval_value:get("composerIntervalValue"),interval_unit:get("composerIntervalUnit"),
          administration_times:get("composerTimes"),max_dose_value:get("composerMaxDoseValue"),
          max_dose_unit:get("composerMaxDoseUnit"),max_count:get("composerMaxCount"),
          max_count_period:get("composerMaxCountPeriod")
        }
      };
      const record=window.PRNOrderComposer.createOrder(data,ctx);
      const code=window.PRNComposerHost.addOrder(record);
      info.textContent="가상 처방 "+code+"이(가) 현재 환자의 약물 목록에 추가됐습니다. 처방 조회 화면에서 상세를 확인할 수 있습니다. 새로고침하면 사라집니다.";
      viewOrder.hidden=false;
      form.reset();
      if (medFilter) medFilter.value = "";
      mode.value="regular";
      updateMode();
      // Keep the doctor panel on screen; subsequent entries see the new ID.
      refresh();
    } catch(error) {
      info.textContent="등록되지 않음: "+(error?.message||"가상 처방을 확인해 주세요.");
    }
  });
  updateMode();
})();

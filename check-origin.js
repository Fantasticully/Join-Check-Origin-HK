/**
 * HK1980 Check of Origin — Field Verification Engine
 * - Links directly to computed Join Computation standpoint groups
 * - Supports FL Only or FL & FR (Both Faces) reduction for Hz & V
 * - Evaluates angular & distance discrepancies against:
 *     1. COP v5 (Cap. 473, Clause 47)
 *     2. Survey Section — Class A Traverse (0.010 m + 33 ppm)
 *     3. Survey Section — Class B Traverse (0.015 m + 100 ppm)
 *     4. User Self-Defined tolerances
 * - Angular tolerance governed by the shorter ray distance in RO/Included Angle mode
 * - Reduced Level difference displayed for information only (no pass/fail comparison)
 */
(function () {
  "use strict";

  const CO_STORAGE_KEY = "hk1980_check_origin_v1";

  const app = window.HK_JOIN_APP;
  if (!app) return;

  const els = {
    groupSelect: document.getElementById("coGroupSelect"),
    hiInput: document.getElementById("coHiInput"),
    standpointSummary: document.getElementById("coStandpointSummary"),
    customTolBox: document.getElementById("coCustomTolBox"),
    custAngUnder15: document.getElementById("coCustAngUnder15"),
    custAng15to150: document.getElementById("coCustAng15to150"),
    custAngOver150: document.getElementById("coCustAngOver150"),
    custDistFixed: document.getElementById("coCustDistFixed"),
    custDistPpm: document.getElementById("coCustDistPpm"),
    tolFormulaNote: document.getElementById("coTolFormulaNote"),
    inputHead: document.getElementById("coInputHead"),
    inputBody: document.getElementById("coInputBody"),
    verdictBanner: document.getElementById("coVerdictBanner"),
    activeStdSummary: document.getElementById("coActiveStdSummary"),
    reportHeader: document.getElementById("coReportHeader"),
    resultHead: document.getElementById("coResultHead"),
    resultBody: document.getElementById("coResultBody"),
    inclAngleSection: document.getElementById("coInclAngleSection"),
    inclAngleBody: document.getElementById("coInclAngleBody"),
    txtOutputPre: document.getElementById("coTxtOutputPre"),
    txtFilename: document.getElementById("coTxtFilename"),
    paneTable: document.getElementById("coPaneTable"),
    paneTxt: document.getElementById("coPaneTxt"),
    btnBackToJoin: document.getElementById("btnCoBackToJoin"),
    btnLoadDemo: document.getElementById("btnCoLoadDemo"),
    btnClearObs: document.getElementById("btnCoClearObs"),
    btnCopyTxt: document.getElementById("btnCoCopyTxt"),
    btnDownloadTxt: document.getElementById("btnCoDownloadTxt"),
    btnDownloadCsv: document.getElementById("btnCoDownloadCsv"),
    btnPrint: document.getElementById("btnCoPrint"),
    legendTolRule: document.getElementById("coLegendTolRule")
  };

  if (!els.groupSelect || !els.inputBody || !els.resultBody) return;

  const defaultCoState = function () {
    return {
      selectedGroupIdx: 0,
      faceMode: "fl", // "fl" | "flfr"
      standard: "cop_v5", // "cop_v5" | "ss_class_a" | "ss_class_b" | "custom"
      customTol: {
        angUnder15Sec: 120,
        ang15to150Sec: 60,
        angOver150Sec: 30,
        distFixedM: 0.01,
        distPpm: 50
      },
      // Map of groupUid -> { hi: "", roTargetUid: "", obs: { targetUid: { hzFl, hzFr, vFl, vFr, hd, sd, ht } } }
      groups: {}
    };
  };

  function loadCoState() {
    try {
      const raw = localStorage.getItem(CO_STORAGE_KEY);
      if (!raw) return defaultCoState();
      const parsed = JSON.parse(raw);
      const base = defaultCoState();
      return {
        selectedGroupIdx: Number.isInteger(parsed.selectedGroupIdx) ? parsed.selectedGroupIdx : 0,
        faceMode: parsed.faceMode === "flfr" ? "flfr" : "fl",
        standard: ["cop_v5", "ss_class_a", "ss_class_b", "custom"].includes(parsed.standard)
          ? parsed.standard
          : "cop_v5",
        customTol: Object.assign(base.customTol, parsed.customTol || {}),
        groups: parsed.groups && typeof parsed.groups === "object" ? parsed.groups : {}
      };
    } catch (_) {
      return defaultCoState();
    }
  }

  let coState = loadCoState();

  function saveCoState() {
    try {
      localStorage.setItem(CO_STORAGE_KEY, JSON.stringify(coState));
    } catch (_) {}
  }

  // =========================================================================
  // Surveying Angle & Reduction Mathematics
  // =========================================================================

  function norm360(deg) {
    const r = deg % 360;
    return r < 0 ? r + 360 : r;
  }

  function normSigned180(deg) {
    let r = ((deg + 180) % 360 + 360) % 360 - 180;
    if (r === -180) r = 180;
    return r;
  }

  /**
   * Parses HP packed DMS (e.g. "188.0319", "57.09435", "0.0530")
   * or explicit DMS ("188° 03' 19\"", "188 03 19", "188-03-19").
   * Returns decimal degrees or NaN if invalid/blank.
   */
  function parseAngleInput(raw) {
    const s = String(raw == null ? "" : raw).trim();
    if (!s) return NaN;

    // Explicit DMS with symbols, spaces, colons, or dashes
    const dmsMatch = s.match(
      /^([+-]?\d+)\s*[°d:\-\s]\s*(\d{1,2})(?:\s*['′m:\-\s]\s*(\d{1,2}(?:\.\d+)?))?\s*["″s]?$/i
    );
    if (dmsMatch) {
      const deg = parseInt(dmsMatch[1], 10);
      const min = parseInt(dmsMatch[2], 10);
      const sec = dmsMatch[3] !== undefined ? parseFloat(dmsMatch[3]) : 0;
      if (min >= 60 || sec >= 60) return NaN;
      const sign = deg < 0 || s.startsWith("-") ? -1 : 1;
      return sign * (Math.abs(deg) + min / 60 + sec / 3600);
    }

    // HP packed DMS: DDD.MMSS(s...)
    const hpMatch = s.match(/^([+-]?)(\d+)(?:\.(\d+))?$/);
    if (hpMatch) {
      const sign = hpMatch[1] === "-" ? -1 : 1;
      const deg = parseInt(hpMatch[2], 10);
      const frac = (hpMatch[3] || "").padEnd(4, "0");
      const min = parseInt(frac.slice(0, 2), 10);
      const secStr = frac.slice(2, 4) + (frac.length > 4 ? "." + frac.slice(4) : "");
      const sec = parseFloat(secStr);
      if (min >= 60 || sec >= 60) return NaN;
      return sign * (deg + min / 60 + sec / 3600);
    }

    return NaN;
  }

  function formatDegToHp(degFloat) {
    if (!Number.isFinite(degFloat)) return "—";
    let totalSec = Math.round(norm360(degFloat) * 3600);
    if (totalSec >= 360 * 3600) totalSec -= 360 * 3600;
    const d = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return d + "." + String(m).padStart(2, "0") + String(s).padStart(2, "0");
  }

  function formatDegToDms(degFloat) {
    if (!Number.isFinite(degFloat)) return "—";
    let totalSec = Math.round(norm360(degFloat) * 3600);
    if (totalSec >= 360 * 3600) totalSec -= 360 * 3600;
    const d = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return d + "° " + String(m).padStart(2, "0") + "′ " + String(s).padStart(2, "0") + "″";
  }

  function formatSignedArcsec(secFloat) {
    if (!Number.isFinite(secFloat)) return "—";
    const sign = secFloat < 0 ? "−" : "+";
    const abs = Math.abs(secFloat);
    const rounded = Math.round(abs * 10) / 10;
    if (rounded === 0) return "0° 00′ 00″ (0″)";
    const totalInt = Math.floor(rounded);
    const dec = Math.round((rounded - totalInt) * 10);
    const deg = Math.floor(totalInt / 3600);
    const min = Math.floor((totalInt % 3600) / 60);
    const sec = totalInt % 60;
    const secDisp = dec > 0 ? String(sec).padStart(2, "0") + "." + dec : String(sec).padStart(2, "0");
    if (deg > 0) {
      return sign + deg + "° " + String(min).padStart(2, "0") + "′ " + secDisp + "″";
    }
    return sign + String(min).padStart(2, "0") + "′ " + secDisp + "″ (" + sign + rounded.toFixed(dec > 0 ? 1 : 0) + "″)";
  }

  function formatTolArcsec(tolSec) {
    if (!Number.isFinite(tolSec)) return "—";
    const rounded = Math.round(tolSec);
    const min = Math.floor(rounded / 60);
    const sec = rounded % 60;
    return "± " + min + "′ " + String(sec).padStart(2, "0") + "″";
  }

  /**
   * Reduces Hz reading in FL-only or FL & FR mode.
   * Returns { deg, valid, collimationSec, usedFaces }.
   */
  function reduceHz(obs, faceMode) {
    const fl = parseAngleInput(obs.hzFl);
    if (faceMode === "fl") {
      return { deg: fl, valid: Number.isFinite(fl), collimationSec: null, usedFaces: "FL" };
    }
    const fr = parseAngleInput(obs.hzFr);
    if (!Number.isFinite(fl) || !Number.isFinite(fr)) {
      return { deg: NaN, valid: false, collimationSec: null, usedFaces: "FL+FR" };
    }
    const frShifted = norm360(fr + 180);
    const diffDeg = normSigned180(frShifted - fl);
    const meanDeg = norm360(fl + diffDeg / 2);
    return {
      deg: meanDeg,
      valid: true,
      collimationSec: diffDeg * 3600,
      usedFaces: "FL+FR"
    };
  }

  /**
   * Reduces Zenith Vertical reading (V) in FL-only or FL & FR mode.
   * Standard total station convention: V_FL in (0, 180), V_FR in (180, 360), V_FL + V_FR ≈ 360.
   */
  function reduceV(obs, faceMode) {
    const fl = parseAngleInput(obs.vFl);
    if (faceMode === "fl") {
      return { deg: fl, valid: Number.isFinite(fl), indexErrSec: null, usedFaces: "FL" };
    }
    const fr = parseAngleInput(obs.vFr);
    if (!Number.isFinite(fl) || !Number.isFinite(fr)) {
      return { deg: NaN, valid: false, indexErrSec: null, usedFaces: "FL+FR" };
    }
    const indexErrDeg = fl + fr - 360;
    const meanZenith = (fl + (360 - fr)) / 2;
    return {
      deg: meanZenith,
      valid: true,
      indexErrSec: indexErrDeg * 3600,
      usedFaces: "FL+FR"
    };
  }

  // =========================================================================
  // Tolerance Evaluation (COP v5, Survey Section Class A/B, User Custom)
  // =========================================================================

  function getStandardInfo(stdKey) {
    if (stdKey === "ss_class_a") {
      return {
        key: "ss_class_a",
        label: "Survey Section — Class A Traverse",
        note: "Bearing: ±0′05″ (any line joining 2 known stations) · Distance: ±(0.010 m + 33 ppm × measured dist.)",
        legendHtml: "<strong>Bearing Tol. Rule (Class A):</strong> Difference from computed bearing ≤ <code>±0′ 05″</code> for any line joining 2 known stations"
      };
    }
    if (stdKey === "ss_class_b") {
      return {
        key: "ss_class_b",
        label: "Survey Section — Class B Traverse",
        note: "Bearing: <100m: ±1′00″, ≥100m: ±0′30″ (line joining 2 known stations) · Distance: ±(0.015 m + 100 ppm × measured dist.)",
        legendHtml: "<strong>Bearing Tol. Rule (Class B):</strong> Line length <code>&lt;100m: ±1′ 00″</code>, <code>≥100m: ±0′ 30″</code>"
      };
    }
    if (stdKey === "custom") {
      const c = coState.customTol;
      return {
        key: "custom",
        label: "User Self-Defined Requirement",
        note:
          "Angle/Bearing: <15m ±" +
          c.angUnder15Sec +
          "″, 15–150m ±" +
          c.ang15to150Sec +
          "″, >150m ±" +
          c.angOver150Sec +
          "″ · Distance: ±(" +
          Number(c.distFixedM).toFixed(3) +
          " m + " +
          Number(c.distPpm) +
          " ppm × dist.)",
        legendHtml: "<strong>Custom Tol. Rule:</strong> User-defined angular tiers &amp; distance formula"
      };
    }
    return {
      key: "cop_v5",
      label: "COP v5 (Cap. 473, Clause 47)",
      note: "Bearing & Included Angle: <15m: ±2′00″, 15–150m: ±1′00″, >150m: ±0′30″ · Distance: ±(0.015 + 0.0001 × distance in m)",
      legendHtml: "<strong>COP v5 Rule:</strong> Each ray's direct grid bearing (line length) &amp; pairwise included angles (shorter ray) checked against <code>&lt;15m: ±2′00″</code>, <code>15–150m: ±1′00″</code>, <code>&gt;150m: ±0′30″</code>"
    };
  }

  function getAngularToleranceSec(governingDistM) {
    if (!Number.isFinite(governingDistM)) return NaN;
    if (coState.standard === "ss_class_a") {
      return 5; // ±0' 05" for any line joining 2 known stations
    }
    if (coState.standard === "ss_class_b") {
      return governingDistM < 100 ? 60 : 30; // <100m: ±1' 00", >=100m: ±0' 30"
    }
    if (coState.standard === "custom") {
      const c = coState.customTol;
      if (governingDistM < 15) return Math.max(0, Number(c.angUnder15Sec) || 0);
      if (governingDistM <= 150) return Math.max(0, Number(c.ang15to150Sec) || 0);
      return Math.max(0, Number(c.angOver150Sec) || 0);
    }
    // COP v5 (Cap. 473)
    if (governingDistM < 15) return 120; // ±2' 00"
    if (governingDistM <= 150) return 60; // ±1' 00"
    return 30; // ±0' 30"
  }

  function getDistanceToleranceM(measuredDistM, joinDistM) {
    const d = Number.isFinite(measuredDistM) ? measuredDistM : joinDistM;
    if (!Number.isFinite(d)) return NaN;
    if (coState.standard === "ss_class_a") {
      return 0.01 + 0.000033 * d;
    }
    if (coState.standard === "ss_class_b") {
      return 0.015 + 0.0001 * d;
    }
    if (coState.standard === "custom") {
      const a = Math.max(0, Number(coState.customTol.distFixedM) || 0);
      const ppm = Math.max(0, Number(coState.customTol.distPpm) || 0);
      return a + (ppm * 1e-6) * d;
    }
    // COP v5 (Cap. 473): ±(0.015 + 0.0001 × distance in metres)
    return 0.015 + 0.0001 * d;
  }

  // =========================================================================
  // Group Observation State Accessors
  // =========================================================================

  function getGroupStore(group) {
    if (!group || !group.uid) return null;
    if (!coState.groups[group.uid]) {
      coState.groups[group.uid] = {
        hi: "",
        roTargetUid: group.targets[0] ? group.targets[0].uid : "",
        obs: {}
      };
    }
    const store = coState.groups[group.uid];
    if (!store.obs) store.obs = {};
    // Ensure valid RO target UID
    const targetUids = group.targets.map(function (t) {
      return t.uid;
    });
    if (targetUids.length > 0 && targetUids.indexOf(store.roTargetUid) === -1) {
      store.roTargetUid = targetUids[0];
    }
    group.targets.forEach(function (t) {
      if (!store.obs[t.uid]) {
        store.obs[t.uid] = { hzFl: "", hzFr: "", vFl: "", vFr: "", hd: "", sd: "", ht: "" };
      }
    });
    return store;
  }

  // =========================================================================
  // Core Check of Origin Computation Model
  // =========================================================================

  function computeCheckOfOrigin(group) {
    if (!group) return null;
    const store = getGroupStore(group);
    const hiNum = parseFloat(store.hi);
    const hiValid = Number.isFinite(hiNum);
    const isCop = coState.standard === "cop_v5";

    // Pre-reduce Hz and V for all targets
    const targetCalcs = group.targets.map(function (t) {
      const obs = store.obs[t.uid] || {};
      const hz = reduceHz(obs, coState.faceMode);
      const v = reduceV(obs, coState.faceMode);
      const hdEntered = parseFloat(obs.hd);
      const sdEntered = parseFloat(obs.sd);
      const htEntered = parseFloat(obs.ht);

      let effHd = NaN;
      let hdSource = "";
      if (Number.isFinite(hdEntered)) {
        effHd = hdEntered;
        hdSource = "HD";
      } else if (Number.isFinite(sdEntered) && v.valid) {
        effHd = sdEntered * Math.sin((v.deg * Math.PI) / 180);
        hdSource = "SD";
      }

      // Observed height difference ΔH = SD*cos(V) + HI - HT  OR  HD*cot(V) + HI - HT
      let obsDeltaH = null;
      if (v.valid) {
        const vRad = (v.deg * Math.PI) / 180;
        const hiTerm = hiValid ? hiNum : 0;
        const htTerm = Number.isFinite(htEntered) ? htEntered : 0;
        if (Number.isFinite(sdEntered)) {
          obsDeltaH = sdEntered * Math.cos(vRad) + hiTerm - htTerm;
        } else if (Number.isFinite(effHd) && Math.abs(Math.sin(vRad)) > 1e-9) {
          obsDeltaH = effHd * (Math.cos(vRad) / Math.sin(vRad)) + hiTerm - htTerm;
        }
      }

      const derivedRl =
        obsDeltaH !== null && group.from.rlValid ? group.from.rl + obsDeltaH : null;
      const rlDiff =
        obsDeltaH !== null && t.dRL !== null ? obsDeltaH - t.dRL : null;

      return {
        target: t,
        obs: obs,
        hz: hz,
        v: v,
        hdEntered: hdEntered,
        sdEntered: sdEntered,
        htEntered: htEntered,
        effHd: effHd,
        hdSource: hdSource,
        obsDeltaH: obsDeltaH,
        derivedRl: derivedRl,
        rlDiff: rlDiff
      };
    });

    let checkedCount = 0;
    let passCount = 0;
    let failCount = 0;

    // 1. Direct Grid Bearing & Distance check for EVERY target ray
    targetCalcs.forEach(function (item) {
      const join = item.target.join;
      const joinBrgDeg = join ? join.azimuthDeg : NaN;
      const joinDistM = join ? join.dist : NaN;

      item.obsBrgDeg = NaN;
      item.angDiffSec = null;
      item.angTolSec = null;
      item.angGovDistM = null;
      item.angGovLabel = "";
      item.angPass = null;

      if (item.hz.valid && join) {
        item.obsBrgDeg = item.hz.deg;
        const diffDeg = normSigned180(item.obsBrgDeg - joinBrgDeg);
        item.angDiffSec = diffDeg * 3600;
        item.angGovDistM = joinDistM;
        item.angGovLabel = "line " + joinDistM.toFixed(1) + "m";
        item.angTolSec = getAngularToleranceSec(item.angGovDistM);
        item.angPass = Math.abs(item.angDiffSec) <= item.angTolSec + 1e-6;
        checkedCount += 1;
        if (item.angPass) passCount += 1;
        else failCount += 1;
      }

      // Distance Check
      item.distDiffM = null;
      item.distTolM = null;
      item.distPass = null;
      if (Number.isFinite(item.effHd) && join) {
        item.distDiffM = item.effHd - joinDistM;
        item.distTolM = getDistanceToleranceM(item.effHd, joinDistM);
        item.distPass = Math.abs(item.distDiffM) <= item.distTolM + 1e-9;
        checkedCount += 1;
        if (item.distPass) passCount += 1;
        else failCount += 1;
      }
    });

    // 2. Compute pairwise Included Angle differences (counted in Pass/Fail under COP v5; also shown in .txt)
    const inclAngleChecks = [];
    if (targetCalcs.length >= 2) {
      for (let i = 0; i < targetCalcs.length; i++) {
        for (let j = i + 1; j < targetCalcs.length; j++) {
          const a = targetCalcs[i];
          const b = targetCalcs[j];
          const joinA = a.target.join;
          const joinB = b.target.join;
          const compInclDeg =
            joinA && joinB ? norm360(joinB.azimuthDeg - joinA.azimuthDeg) : NaN;
          const obsInclDeg =
            a.hz.valid && b.hz.valid ? norm360(b.hz.deg - a.hz.deg) : NaN;

          let diffSec = null;
          let govDistM = null;
          let tolSec = null;
          let pass = null;

          if (Number.isFinite(compInclDeg) && Number.isFinite(obsInclDeg)) {
            diffSec = normSigned180(obsInclDeg - compInclDeg) * 3600;
            govDistM = Math.min(joinA.dist, joinB.dist);
            if (isCop) {
              tolSec = getAngularToleranceSec(govDistM);
              pass = Math.abs(diffSec) <= tolSec + 1e-6;
              checkedCount += 1;
              if (pass) passCount += 1;
              else failCount += 1;
            }
          }

          inclAngleChecks.push({
            fromStation: a.target.station || "---",
            toStation: b.target.station || "---",
            compInclDeg: compInclDeg,
            obsInclDeg: obsInclDeg,
            diffSec: diffSec,
            govDistM: govDistM,
            tolSec: tolSec,
            pass: pass
          });
        }
      }
    }

    return {
      group: group,
      store: store,
      isCop: isCop,
      hiValid: hiValid,
      hiNum: hiNum,
      rows: targetCalcs,
      inclAngleChecks: inclAngleChecks,
      checkedCount: checkedCount,
      passCount: passCount,
      failCount: failCount,
      stdInfo: getStandardInfo(coState.standard)
    };
  }

  // =========================================================================
  // UI Rendering
  // =========================================================================

  function getActiveGroup() {
    const model = app.getModel();
    if (!model || !model.groups || model.groups.length === 0) return null;
    if (coState.selectedGroupIdx < 0 || coState.selectedGroupIdx >= model.groups.length) {
      coState.selectedGroupIdx = 0;
    }
    return model.groups[coState.selectedGroupIdx];
  }

  function renderGroupDropdown() {
    const model = app.getModel();
    const groups = (model && model.groups) || [];
    if (coState.selectedGroupIdx >= groups.length) {
      coState.selectedGroupIdx = Math.max(0, groups.length - 1);
    }

    els.groupSelect.innerHTML = groups
      .map(function (g, idx) {
        const fromName = g.from.station || "(Unnamed Standpoint)";
        const targetNames = g.targets
          .map(function (t) {
            return t.station || "—";
          })
          .join(", ");
        return (
          '<option value="' +
          idx +
          '"' +
          (idx === coState.selectedGroupIdx ? " selected" : "") +
          ">Group #" +
          (idx + 1) +
          " — @" +
          app.escapeHtml(fromName) +
          " → " +
          app.escapeHtml(targetNames) +
          "</option>"
        );
      })
      .join("");
  }

  function syncSetupControls() {
    const group = getActiveGroup();
    const store = group ? getGroupStore(group) : null;

    els.hiInput.value = store ? store.hi || "" : "";

    document.querySelectorAll("[data-co-face]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-co-face") === coState.faceMode);
    });
    document.querySelectorAll('input[name="coToleranceStd"]').forEach(function (r) {
      r.checked = r.value === coState.standard;
    });
    document.querySelectorAll("[data-co-std-card]").forEach(function (card) {
      card.classList.toggle("active", card.getAttribute("data-co-std-card") === coState.standard);
    });

    els.customTolBox.classList.toggle("hidden", coState.standard !== "custom");
    els.custAngUnder15.value = coState.customTol.angUnder15Sec;
    els.custAng15to150.value = coState.customTol.ang15to150Sec;
    els.custAngOver150.value = coState.customTol.angOver150Sec;
    els.custDistFixed.value = coState.customTol.distFixedM;
    els.custDistPpm.value = coState.customTol.distPpm;

    const stdInfo = getStandardInfo(coState.standard);
    els.tolFormulaNote.textContent = stdInfo.note;
    els.activeStdSummary.textContent = stdInfo.label;
    if (els.legendTolRule && stdInfo.legendHtml) {
      els.legendTolRule.innerHTML = stdInfo.legendHtml;
    }

    if (group) {
      const f = group.from;
      els.standpointSummary.innerHTML =
        "<span><strong>Occupied Standpoint:</strong> <code>@" +
        app.escapeHtml(f.station || "---") +
        "</code></span>" +
        "<span><strong>N:</strong> <code>" +
        app.escapeHtml(f.nFormatted || "—") +
        "</code></span>" +
        "<span><strong>E:</strong> <code>" +
        app.escapeHtml(f.eFormatted || "—") +
        "</code></span>" +
        "<span><strong>RL:</strong> <code>" +
        (f.rlValid ? app.escapeHtml(f.rlFormatted) + " mPD" : "Blank") +
        "</code></span>";
    } else {
      els.standpointSummary.textContent = "No standpoint group available.";
    }
  }

  function renderFieldInputTable() {
    const group = getActiveGroup();
    if (!group) {
      els.inputHead.innerHTML = "";
      els.inputBody.innerHTML = '<tr><td class="empty-table-cell">Enter stations in Join Computation first.</td></tr>';
      return;
    }

    const store = getGroupStore(group);
    const isFlFr = coState.faceMode === "flfr";

    els.inputHead.innerHTML =
      "<tr>" +
      '<th class="col-left">Target Station (Join Ref.)</th>' +
      (isFlFr
        ? "<th>Hz (FL)</th><th>Hz (FR)</th><th>V (FL)</th><th>V (FR)</th>"
        : "<th>Hz (FL)</th><th>V (FL)</th>") +
      "<th>HD (m)</th>" +
      "<th>SD (m)</th>" +
      "<th>HT (m)</th>" +
      "</tr>";

    els.inputBody.innerHTML = "";

    group.targets.forEach(function (t) {
      const obs = store.obs[t.uid];
      const tr = document.createElement("tr");

      const tdStn = document.createElement("td");
      tdStn.className = "col-left co-target-cell";
      const j = t.join;
      tdStn.innerHTML =
        '<div class="co-stn-name">-' +
        app.escapeHtml(t.station || "---") +
        "</div>" +
        '<div class="co-stn-ref">' +
        (j ? "Brg " + app.escapeHtml(j.hpBrg) + " · Dist " + app.escapeHtml(j.distStr) + " m" : "No join computed") +
        (t.rlValid ? " · RL " + app.escapeHtml(t.rlFormatted) : "") +
        "</div>";
      tr.appendChild(tdStn);

      function makeInputCell(fieldKey, placeholder, inputMode) {
        const td = document.createElement("td");
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "co-cell-input mono-input";
        inp.inputMode = inputMode || "decimal";
        inp.placeholder = placeholder;
        inp.autocomplete = "off";
        inp.value = obs[fieldKey] || "";
        inp.addEventListener("input", function () {
          obs[fieldKey] = inp.value.trim();
          saveCoState();
          renderResultsOnly();
        });
        td.appendChild(inp);
        return td;
      }

      tr.appendChild(makeInputCell("hzFl", "DDD.MMSS", "text"));
      if (isFlFr) {
        tr.appendChild(makeInputCell("hzFr", "DDD.MMSS", "text"));
      }
      tr.appendChild(makeInputCell("vFl", "90.0000", "text"));
      if (isFlFr) {
        tr.appendChild(makeInputCell("vFr", "270.0000", "text"));
      }
      tr.appendChild(makeInputCell("hd", "e.g. 161.981", "decimal"));
      tr.appendChild(makeInputCell("sd", "Optional", "decimal"));
      tr.appendChild(makeInputCell("ht", "e.g. 1.500", "decimal"));

      els.inputBody.appendChild(tr);
    });
  }

  function renderResultsOnly() {
    const group = getActiveGroup();
    const result = computeCheckOfOrigin(group);
    if (!result) return;

    // 1. Verdict Banner (standard-specific descriptions)
    if (result.checkedCount === 0) {
      els.verdictBanner.className = "co-verdict-banner verdict-neutral";
      els.verdictBanner.innerHTML =
        "<strong>Awaiting Field Observations</strong> — Enter Hz, V, HD / SD, HI and HT above to compare against the Join Computation results.";
    } else if (result.failCount === 0) {
      let passDetail = "";
      if (coState.standard === "cop_v5") {
        passDetail =
          " (" +
          result.passCount +
          "/" +
          result.checkedCount +
          " checks passed under " +
          app.escapeHtml(result.stdInfo.label) +
          "). Original values may be adopted.";
      } else if (coState.standard === "ss_class_a") {
        passDetail =
          " (" +
          result.passCount +
          "/" +
          result.checkedCount +
          " checks passed under Survey Section — Class A Traverse: bearing ≤ ±5″, distance ≤ ±(0.010 m + 33 ppm)).";
      } else if (coState.standard === "ss_class_b") {
        passDetail =
          " (" +
          result.passCount +
          "/" +
          result.checkedCount +
          " checks passed under Survey Section — Class B Traverse: bearing ≤ ±1′00″ (<100m) / ±0′30″ (≥100m), distance ≤ ±(0.015 m + 100 ppm)).";
      } else {
        passDetail =
          " (" +
          result.passCount +
          "/" +
          result.checkedCount +
          " checks passed under " +
          app.escapeHtml(result.stdInfo.label) +
          ").";
      }
      els.verdictBanner.className = "co-verdict-banner verdict-pass";
      els.verdictBanner.innerHTML =
        "<strong>✓ ORIGIN VERIFIED — ALL WITHIN TOLERANCE</strong>" + passDetail;
    } else {
      let failDetail = "";
      if (coState.standard === "cop_v5") {
        failDetail =
          " (" +
          result.failCount +
          " of " +
          result.checkedCount +
          " checks exceeded " +
          app.escapeHtml(result.stdInfo.label) +
          "). Per COP v5 Clause 47, conclusively verify field measurements and control marks before adopting or superseding original values.";
      } else if (coState.standard === "ss_class_a") {
        failDetail =
          " (" +
          result.failCount +
          " of " +
          result.checkedCount +
          " checks exceeded Survey Section — Class A Traverse limits: bearing ±5″, distance ±(0.010 m + 33 ppm)). Re-check field observations, instrument setup, and control marks.";
      } else if (coState.standard === "ss_class_b") {
        failDetail =
          " (" +
          result.failCount +
          " of " +
          result.checkedCount +
          " checks exceeded Survey Section — Class B Traverse limits: bearing ±1′00″ (<100m) / ±0′30″ (≥100m), distance ±(0.015 m + 100 ppm)). Re-check field observations, instrument setup, and control marks.";
      } else {
        failDetail =
          " (" +
          result.failCount +
          " of " +
          result.checkedCount +
          " checks exceeded " +
          app.escapeHtml(result.stdInfo.label) +
          "). Re-check field observations, instrument setup, and control marks.";
      }
      els.verdictBanner.className = "co-verdict-banner verdict-fail";
      els.verdictBanner.innerHTML =
        "<strong>✕ OUT OF TOLERANCE — CHECK REQUIRED</strong>" + failDetail;
    }

    // 2. Report Header
    const f = result.group.from;
    els.reportHeader.innerHTML =
      '<div class="meta-title-banner">CHECK OF ORIGIN — ' +
      app.escapeHtml(result.stdInfo.label.toUpperCase()) +
      "</div>" +
      '<div class="meta-kv-grid">' +
      "<div><strong>STANDPOINT:</strong> @" +
      app.escapeHtml(f.station || "---") +
      "</div>" +
      "<div><strong>COORDS (N, E):</strong> " +
      app.escapeHtml(f.nFormatted || "—") +
      ", " +
      app.escapeHtml(f.eFormatted || "—") +
      "</div>" +
      "<div><strong>STANDPOINT RL:</strong> " +
      (f.rlValid ? app.escapeHtml(f.rlFormatted) + " mPD" : "—") +
      "</div>" +
      "<div><strong>HI:</strong> " +
      (result.hiValid ? result.hiNum.toFixed(3) + " m" : "—") +
      "</div>" +
      "<div><strong>FACE MODE:</strong> " +
      (coState.faceMode === "flfr" ? "FL & FR (Mean)" : "FL Only") +
      "</div>" +
      "<div><strong>CHECK MODE:</strong> " +
      (result.isCop ? "Direct Grid Bearing &amp; Included Angles" : "Direct Grid Bearing") +
      "</div>" +
      "</div>";

    // 3. Result Table (Direct Grid Bearing & Distance for every target)
    els.resultHead.innerHTML =
      "<tr>" +
      '<th class="col-left">TARGET</th>' +
      "<th>JOIN BRG</th>" +
      "<th>OBS. BRG</th>" +
      "<th>BRG DIFF &amp; TOL.</th>" +
      "<th>JOIN DIST (m)</th>" +
      "<th>OBS. HD (m)</th>" +
      "<th>DIST DIFF &amp; TOL.</th>" +
      "<th>RL DIFF (DISPLAY ONLY)</th>" +
      "</tr>";

    const rowsHtml = result.rows.map(function (item) {
      const t = item.target;
      const j = t.join;

      const targetSub = t.rlValid ? '<span class="sub-detail">RL ' + app.escapeHtml(t.rlFormatted) + " mPD</span>" : "";

      const joinAngHtml = j
        ? app.escapeHtml(j.hpBrg) + '<span class="sub-detail">' + app.escapeHtml(j.dmsBrg) + "</span>"
        : "—";

      let obsBrgHtml = "—";
      if (Number.isFinite(item.obsBrgDeg)) {
        const subParts = [formatDegToDms(item.obsBrgDeg)];
        if (coState.faceMode === "flfr" && item.hz.collimationSec !== null) {
          subParts.push("2c: " + (item.hz.collimationSec >= 0 ? "+" : "") + item.hz.collimationSec.toFixed(1) + "″");
        }
        obsBrgHtml =
          app.escapeHtml(formatDegToHp(item.obsBrgDeg)) +
          '<span class="sub-detail">' +
          app.escapeHtml(subParts.join(" · ")) +
          "</span>";
      }

      let angHtml = "—";
      if (item.angDiffSec !== null && item.angTolSec !== null) {
        const badge = item.angPass
          ? '<span class="co-status-pill pill-pass">PASS</span>'
          : '<span class="co-status-pill pill-fail">FAIL</span>';
        angHtml =
          "<div>" +
          app.escapeHtml(formatSignedArcsec(item.angDiffSec)) +
          " " +
          badge +
          "</div>" +
          '<span class="sub-detail">Tol ' +
          app.escapeHtml(formatTolArcsec(item.angTolSec)) +
          (item.angGovLabel ? " (" + app.escapeHtml(item.angGovLabel) + ")" : "") +
          "</span>";
      }

      // Observed HD Cell
      let obsHdHtml = "—";
      if (Number.isFinite(item.effHd)) {
        obsHdHtml =
          item.effHd.toFixed(3) +
          (item.hdSource === "SD" ? '<span class="sub-detail">from SD × sin(V)</span>' : "");
      }

      // Distance Diff & Tol Cell
      let distHtml = "—";
      if (item.distDiffM !== null && item.distTolM !== null) {
        const badge = item.distPass
          ? '<span class="co-status-pill pill-pass">PASS</span>'
          : '<span class="co-status-pill pill-fail">FAIL</span>';
        const sign = item.distDiffM >= 0 ? "+" : "";
        const mm = (item.distDiffM * 1000).toFixed(1);
        distHtml =
          "<div>" +
          sign +
          item.distDiffM.toFixed(3) +
          " m (" +
          (item.distDiffM >= 0 ? "+" : "") +
          mm +
          " mm) " +
          badge +
          "</div>" +
          '<span class="sub-detail">Tol ±' +
          item.distTolM.toFixed(3) +
          " m (±" +
          (item.distTolM * 1000).toFixed(1) +
          " mm)</span>";
      }

      // Reduced Level Diff Cell (Display Only — NO PASS/FAIL)
      let rlHtml = "—";
      const rlLines = [];
      if (item.rlDiff !== null) {
        const sgn = item.rlDiff >= 0 ? "+" : "";
        rlLines.push(
          "<strong>" + sgn + item.rlDiff.toFixed(3) + " m</strong>"
        );
      }
      if (item.obsDeltaH !== null) {
        const sgnH = item.obsDeltaH >= 0 ? "+" : "";
        rlLines.push('<span class="sub-detail">Obs ΔH: ' + sgnH + item.obsDeltaH.toFixed(3) + " m</span>");
      }
      if (t.dRL !== null) {
        const sgnK = t.dRL >= 0 ? "+" : "";
        rlLines.push('<span class="sub-detail">Known ΔRL: ' + sgnK + t.dRL.toFixed(3) + " m</span>");
      }
      if (item.derivedRl !== null) {
        rlLines.push('<span class="sub-detail">Obs RL: ' + item.derivedRl.toFixed(3) + " mPD</span>");
      }
      if (rlLines.length > 0) {
        rlHtml = rlLines.join("");
      }

      return (
        '<tr class="row-to">' +
        '<td class="col-left">-' +
        app.escapeHtml(t.station || "---") +
        targetSub +
        "</td>" +
        "<td>" +
        joinAngHtml +
        "</td>" +
        "<td>" +
        obsBrgHtml +
        "</td>" +
        "<td>" +
        angHtml +
        "</td>" +
        "<td>" +
        (j ? app.escapeHtml(j.distStr) : "—") +
        "</td>" +
        "<td>" +
        obsHdHtml +
        "</td>" +
        "<td>" +
        distHtml +
        "</td>" +
        '<td class="co-rl-info-cell">' +
        rlHtml +
        "</td>" +
        "</tr>"
      );
    });

    els.resultBody.innerHTML =
      rowsHtml.length > 0
        ? rowsHtml.join("")
        : '<tr><td colspan="8" class="empty-table-cell">No target stations in this standpoint group.</td></tr>';

    // 3b. Included Angle Check Table (COP v5 only, when 2+ targets)
    if (els.inclAngleSection && els.inclAngleBody) {
      if (result.isCop && result.inclAngleChecks.length > 0) {
        els.inclAngleSection.classList.remove("hidden");
        els.inclAngleBody.innerHTML = result.inclAngleChecks
          .map(function (chk) {
            const compHtml = Number.isFinite(chk.compInclDeg)
              ? app.escapeHtml(formatDegToHp(chk.compInclDeg)) +
                '<span class="sub-detail">' +
                app.escapeHtml(formatDegToDms(chk.compInclDeg)) +
                "</span>"
              : "—";
            const obsHtml = Number.isFinite(chk.obsInclDeg)
              ? app.escapeHtml(formatDegToHp(chk.obsInclDeg)) +
                '<span class="sub-detail">' +
                app.escapeHtml(formatDegToDms(chk.obsInclDeg)) +
                "</span>"
              : "—";
            let diffHtml = "—";
            if (chk.diffSec !== null && chk.tolSec !== null) {
              const badge = chk.pass
                ? '<span class="co-status-pill pill-pass">PASS</span>'
                : '<span class="co-status-pill pill-fail">FAIL</span>';
              diffHtml =
                "<div>" +
                app.escapeHtml(formatSignedArcsec(chk.diffSec)) +
                " " +
                badge +
                "</div>" +
                '<span class="sub-detail">Tol ' +
                app.escapeHtml(formatTolArcsec(chk.tolSec)) +
                " (shorter ray " +
                chk.govDistM.toFixed(1) +
                "m)</span>";
            }
            return (
              '<tr class="row-to">' +
              '<td class="col-left">-' +
              app.escapeHtml(chk.fromStation) +
              " ↔ -" +
              app.escapeHtml(chk.toStation) +
              "</td>" +
              "<td>" +
              compHtml +
              "</td>" +
              "<td>" +
              obsHtml +
              "</td>" +
              "<td>" +
              diffHtml +
              "</td>" +
              "</tr>"
            );
          })
          .join("");
      } else {
        els.inclAngleSection.classList.add("hidden");
        els.inclAngleBody.innerHTML = "";
      }
    }

    // 4. Plain-Text Report (.txt)
    els.txtOutputPre.textContent = generateCheckOriginTxt(result);
    els.txtFilename.textContent = app.getSuggestedBaseFilename() + "_CHECK_ORIGIN.txt";
  }

  const MONTHS_FULL = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
  ];

  function formatFieldBookDate(d) {
    return d.getDate() + " " + MONTHS_FULL[d.getMonth()] + ", " + d.getFullYear();
  }

  function getStationSourceLabel(fromPt) {
    if (!fromPt) return "Self-Defined";
    if (fromPt.mode === "custom") return "Self-Defined";
    const info = fromPt.geodeticInfo;
    if (!info) return "Traverse Point";
    if (info.type === "TRAV") return "Traverse Point";
    if (info.type === "TRIG") return "Trigonometrical Station";
    if (info.type === "SATREF") return "SatRef GNSS Station";
    if (info.type === "BM") return "Bench Mark";
    return "Traverse Point";
  }

  function formatHpRawOrParsed(rawStr) {
    const parsed = parseAngleInput(rawStr);
    if (!Number.isFinite(parsed)) return "";
    return formatDegToHp(parsed);
  }

  function generateCheckOriginTxt(result) {
    const lines = [];
    const f = result.group.from;
    const metaInfo = app.getMeta ? app.getMeta() : null;
    const jobVal = metaInfo
      ? (metaInfo.template === "survey_section"
          ? (metaInfo.meta1 && metaInfo.meta1.jobNo) || ""
          : (metaInfo.meta2 && metaInfo.meta2.jobDir) || ""
        ).trim()
      : "";

    const dateStr = formatFieldBookDate(new Date());
    const lineWidth = 79;
    const groupNo = coState.selectedGroupIdx + 1;
    const sourceLabel = getStationSourceLabel(f);

    lines.push("TRAVERSE FIELD BOOK");
    lines.push(("JOB   : " + jobVal).trimEnd());
    lines.push("");
    lines.push("");

    const eqLen = Math.max(10, lineWidth - dateStr.length - 1);
    lines.push("=".repeat(eqLen) + " " + dateStr);

    const atLeft = "At Station : " + groupNo + "@" + (f.station || "---");
    const atLine = atLeft.padEnd(32, " ") + "Source : " + sourceLabel;
    lines.push(atLine.trimEnd());
    lines.push("=".repeat(lineWidth));

    result.rows.forEach(function (item, idx) {
      if (idx > 0) lines.push("");
      const t = item.target;
      const obs = item.obs || {};

      const hzFlStr = formatHpRawOrParsed(obs.hzFl);
      const hzFrStr = formatHpRawOrParsed(obs.hzFr);
      const vFlStr = formatHpRawOrParsed(obs.vFl);
      const vFrStr = formatHpRawOrParsed(obs.vFr);
      const meanHzStr = item.hz.valid ? formatDegToHp(item.hz.deg) : "";
      const meanVStr = item.v.valid ? formatDegToHp(item.v.deg) : "";

      let sdVal = Number.isFinite(item.sdEntered) ? item.sdEntered : NaN;
      if (!Number.isFinite(sdVal) && Number.isFinite(item.effHd) && item.v.valid) {
        const sinV = Math.sin((item.v.deg * Math.PI) / 180);
        if (Math.abs(sinV) > 1e-6) sdVal = item.effHd / sinV;
      }
      const sdStr = Number.isFinite(sdVal) ? sdVal.toFixed(3) : "";
      const ldStr = Number.isFinite(item.effHd) ? item.effHd.toFixed(3) : "";

      const targetPrefix = ("-> " + (t.station || "---")).padEnd(20, " ");
      const flPart = ("FL= " + hzFlStr).padEnd(15, " ");
      const vaFlPart = ("VA= " + vFlStr).padEnd(15, " ");
      const sdPart = sdStr ? "SD= " + sdStr : "SD=";

      lines.push((targetPrefix + "  " + flPart + " " + vaFlPart + " " + sdPart).trimEnd());

      const hasFr = coState.faceMode === "flfr" && (hzFrStr !== "" || vFrStr !== "");
      if (hasFr) {
        const frPart = ("FR= " + hzFrStr).padEnd(15, " ");
        const vaFrPart = ("VA= " + vFrStr).padEnd(15, " ");
        lines.push((" ".repeat(22) + frPart + " " + vaFrPart + " " + sdPart).trimEnd());
      }

      lines.push(" ".repeat(20) + "-".repeat(lineWidth - 20));

      const meanPart = ("Mean= " + meanHzStr).padEnd(17, " ");
      const vaMeanPart = ("VA= " + meanVStr).padEnd(15, " ");
      const sdMeanPart = ("SD= " + sdStr).padEnd(14, " ");
      const ldPart = ldStr ? "LD= " + ldStr : "LD=";

      lines.push((" ".repeat(20) + meanPart + " " + vaMeanPart + " " + sdMeanPart + " " + ldPart).trimEnd());

      // Below Mean= and LD=: Join bearing / Join distance, then Difference
      const j = t.join;
      const joinBrgStr = j ? j.hpBrg : "";
      const joinDistStr = j ? j.distStr : "";

      if (joinBrgStr || joinDistStr) {
        const joinBrgCol = ("Join= " + joinBrgStr).padEnd(47, " ");
        const joinDistCol = joinDistStr ? "Join= " + joinDistStr : "";
        lines.push((" ".repeat(20) + joinBrgCol + joinDistCol).trimEnd());
      }

      let brgDiffTxt = "";
      let brgStatusTxt = "";
      if (item.angDiffSec !== null) {
        const sgnA = item.angDiffSec >= 0 ? "+" : "-";
        const absA = Math.abs(item.angDiffSec);
        const secVal = Math.abs(absA - Math.round(absA)) < 0.05 ? String(Math.round(absA)) : absA.toFixed(1);
        brgDiffTxt = sgnA + secVal + '"';
        brgStatusTxt = item.angPass === null ? "" : item.angPass ? "(PASS)" : "(FAIL)";
      }

      let distDiffTxt = "";
      let distStatusTxt = "";
      if (item.distDiffM !== null) {
        const sgnD = item.distDiffM >= 0 ? "+" : "-";
        distDiffTxt = sgnD + Math.abs(item.distDiffM).toFixed(3);
        distStatusTxt = item.distPass === null ? "" : item.distPass ? "(PASS)" : "(FAIL)";
      }

      if (brgDiffTxt || distDiffTxt) {
        const leftDash = brgDiffTxt ? "-".repeat(Math.max(14, ("Join= " + joinBrgStr).length)) : "";
        const rightDash = distDiffTxt ? "-".repeat(Math.max(12, ("Join= " + joinDistStr).length)) : "";
        lines.push((" ".repeat(20) + leftDash.padEnd(47, " ") + rightDash).trimEnd());
        const diffBrgCol = ("Diff= " + brgDiffTxt).padEnd(47, " ");
        const diffDistCol = distDiffTxt ? "Diff= " + distDiffTxt : "";
        lines.push((" ".repeat(20) + diffBrgCol + diffDistCol).trimEnd());
        if (brgStatusTxt || distStatusTxt) {
          const leftStatCol = (brgStatusTxt ? "      " + brgStatusTxt : "").padEnd(47, " ");
          const rightStatCol = distStatusTxt ? "      " + distStatusTxt : "";
          lines.push((" ".repeat(20) + leftStatCol + rightStatCol).trimEnd());
        }
      }
    });

    // At the bottom: Angular Difference (Included Angle between rays)
    if (result.inclAngleChecks && result.inclAngleChecks.length > 0) {
      lines.push("");
      lines.push("=".repeat(lineWidth));
      lines.push("ANGULAR DIFFERENCE (INCLUDED ANGLE)");
      lines.push("-".repeat(lineWidth));
      result.inclAngleChecks.forEach(function (chk) {
        const rawPair = "-> " + chk.fromStation + " <-> " + chk.toStation;
        const pairLbl = rawPair.length >= 26 ? rawPair + "  " : rawPair.padEnd(26, " ");
        const compStr = Number.isFinite(chk.compInclDeg) ? formatDegToHp(chk.compInclDeg) : "---";
        const obsStr = Number.isFinite(chk.obsInclDeg) ? formatDegToHp(chk.obsInclDeg) : "---";
        let diffStr = "---";
        if (chk.diffSec !== null) {
          const sgn = chk.diffSec >= 0 ? "+" : "-";
          const abs = Math.abs(chk.diffSec);
          const secVal = Math.abs(abs - Math.round(abs)) < 0.05 ? String(Math.round(abs)) : abs.toFixed(1);
          const stat = chk.pass === null ? "" : chk.pass ? " (PASS)" : " (FAIL)";
          diffStr = sgn + secVal + '"' + stat;
        }
        lines.push(
          (
            pairLbl +
            ("Comp= " + compStr).padEnd(16, " ") +
            ("Obs= " + obsStr).padEnd(15, " ") +
            "Diff= " +
            diffStr
          ).trimEnd()
        );
      });
      lines.push("=".repeat(lineWidth));
    }

    return lines.join("\n") + "\n";
  }

  function exportCheckOriginCsv() {
    const group = getActiveGroup();
    const result = computeCheckOfOrigin(group);
    if (!result) return;
    const f = result.group.from;
    const rows = [
      [
        "Standard",
        "Standpoint",
        "HI_m",
        "Face_Mode",
        "Angle_Mode",
        "Target",
        "Is_RO",
        "Join_Brg_HP",
        "Obs_Brg_HP",
        "Angle_Diff_arcsec",
        "Angle_Tol_arcsec",
        "Governing_Dist_m",
        "Angle_Status",
        "Join_Dist_m",
        "Obs_HD_m",
        "Dist_Diff_m",
        "Dist_Tol_m",
        "Dist_Status",
        "Obs_dH_m",
        "Known_dRL_m",
        "RL_Diff_m_DisplayOnly"
      ]
    ];

    result.rows.forEach(function (item) {
      const t = item.target;
      const j = t.join;
      rows.push([
        result.stdInfo.label,
        f.station,
        result.hiValid ? result.hiNum.toFixed(3) : "",
        coState.faceMode,
        "direct_grid_bearing",
        t.station,
        "NO",
        j ? j.hpBrg : "",
        Number.isFinite(item.obsBrgDeg) ? formatDegToHp(item.obsBrgDeg) : "",
        item.angDiffSec !== null ? item.angDiffSec.toFixed(2) : "",
        item.angTolSec !== null ? item.angTolSec.toFixed(1) : "",
        item.angGovDistM !== null ? item.angGovDistM.toFixed(3) : "",
        item.angPass === null ? "" : item.angPass ? "PASS" : "FAIL",
        j ? j.distStr : "",
        Number.isFinite(item.effHd) ? item.effHd.toFixed(3) : "",
        item.distDiffM !== null ? item.distDiffM.toFixed(4) : "",
        item.distTolM !== null ? item.distTolM.toFixed(4) : "",
        item.distPass === null ? "" : item.distPass ? "PASS" : "FAIL",
        item.obsDeltaH !== null ? item.obsDeltaH.toFixed(3) : "",
        t.dRL !== null ? t.dRL.toFixed(3) : "",
        item.rlDiff !== null ? item.rlDiff.toFixed(3) : ""
      ]);
    });

    if (result.isCop && result.inclAngleChecks.length > 0) {
      result.inclAngleChecks.forEach(function (chk) {
        rows.push([
          result.stdInfo.label,
          f.station,
          result.hiValid ? result.hiNum.toFixed(3) : "",
          coState.faceMode,
          "cop_included_angle",
          chk.fromStation + " <-> " + chk.toStation,
          "PAIR",
          Number.isFinite(chk.compInclDeg) ? formatDegToHp(chk.compInclDeg) : "",
          Number.isFinite(chk.obsInclDeg) ? formatDegToHp(chk.obsInclDeg) : "",
          chk.diffSec !== null ? chk.diffSec.toFixed(2) : "",
          chk.tolSec !== null ? chk.tolSec.toFixed(1) : "",
          chk.govDistM !== null ? chk.govDistM.toFixed(3) : "",
          chk.pass === null ? "" : chk.pass ? "PASS" : "FAIL",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          ""
        ]);
      });
    }

    const csv = rows
      .map(function (r) {
        return r
          .map(function (cell) {
            const s = String(cell == null ? "" : cell);
            return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
          })
          .join(",");
      })
      .join("\r\n");

    const fn = app.getSuggestedBaseFilename() + "_CHECK_ORIGIN.csv";
    app.downloadFile(csv, fn, "text/csv;charset=utf-8");
    app.showToast("Downloaded " + fn);
  }

  function loadDemoFieldData() {
    const group = getActiveGroup();
    if (!group || !group.targets.some(function (t) { return Boolean(t.join); })) {
      app.showToast("Enter stations in Join Computation (or click Load Sample Stations 1) first");
      return;
    }
    const store = getGroupStore(group);
    store.hi = "1.520";

    group.targets.forEach(function (t, idx) {
      if (!t.join) return;
      // Realistic direct grid bearing discrepancies (e.g. +5" on 1st RO, -2" on 2nd RO -> 7" included angle diff)
      const angErrDeg = idx === 0 ? 5 / 3600 : (idx === 1 ? -2 : 3) / 3600;
      const distErrM = idx === 0 ? 0.003 : -0.005;
      const baseHz = norm360(t.join.azimuthDeg + angErrDeg);
      const frHz = norm360(baseHz + 180 + 4 / 3600);
      const hd = Math.max(0.001, t.join.dist + distErrM);
      const ht = 1.5;
      const knownDeltaH = t.dRL !== null ? t.dRL + 0.006 : 0.85 * (idx + 1);
      const deltaV = knownDeltaH - 1.52 + ht;
      const sd = Math.hypot(hd, deltaV);
      const zenithDeg = (Math.acos(Math.max(-1, Math.min(1, deltaV / sd))) * 180) / Math.PI;
      const frZenith = 360 - zenithDeg + 6 / 3600;

      store.obs[t.uid] = {
        hzFl: formatDegToHp(baseHz),
        hzFr: formatDegToHp(frHz),
        vFl: formatDegToHp(zenithDeg),
        vFr: formatDegToHp(frZenith),
        hd: hd.toFixed(3),
        sd: sd.toFixed(3),
        ht: ht.toFixed(3)
      };
    });

    saveCoState();
    renderAll();
    app.showToast("Loaded sample field observations for @" + (group.from.station || "standpoint"));
  }

  function renderAll() {
    renderGroupDropdown();
    syncSetupControls();
    renderFieldInputTable();
    renderResultsOnly();
  }

  // =========================================================================
  // Event Binding
  // =========================================================================

  els.groupSelect.addEventListener("change", function () {
    coState.selectedGroupIdx = parseInt(els.groupSelect.value, 10) || 0;
    saveCoState();
    renderAll();
  });

  els.hiInput.addEventListener("input", function () {
    const group = getActiveGroup();
    if (!group) return;
    const store = getGroupStore(group);
    store.hi = els.hiInput.value.trim();
    saveCoState();
    renderResultsOnly();
  });

  document.querySelectorAll("[data-co-face]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      coState.faceMode = btn.getAttribute("data-co-face") === "flfr" ? "flfr" : "fl";
      saveCoState();
      renderAll();
    });
  });

  document.querySelectorAll('input[name="coToleranceStd"]').forEach(function (radio) {
    radio.addEventListener("change", function () {
      if (radio.checked) {
        coState.standard = radio.value;
        saveCoState();
        renderAll();
      }
    });
  });

  [
    { el: els.custAngUnder15, key: "angUnder15Sec" },
    { el: els.custAng15to150, key: "ang15to150Sec" },
    { el: els.custAngOver150, key: "angOver150Sec" },
    { el: els.custDistFixed, key: "distFixedM" },
    { el: els.custDistPpm, key: "distPpm" }
  ].forEach(function (item) {
    item.el.addEventListener("input", function () {
      const val = parseFloat(item.el.value);
      coState.customTol[item.key] = Number.isFinite(val) ? val : 0;
      saveCoState();
      syncSetupControls();
      renderResultsOnly();
    });
  });

  els.btnBackToJoin.addEventListener("click", function () {
    app.navigateTo("join");
  });

  els.btnLoadDemo.addEventListener("click", loadDemoFieldData);

  els.btnClearObs.addEventListener("click", function () {
    const group = getActiveGroup();
    if (!group) return;
    delete coState.groups[group.uid];
    saveCoState();
    renderAll();
    app.showToast("Cleared field observations for this standpoint group");
  });

  document.querySelectorAll(".co-tab-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const tab = btn.getAttribute("data-co-tab");
      document.querySelectorAll(".co-tab-btn").forEach(function (b) {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", active ? "true" : "false");
      });
      els.paneTable.classList.toggle("hidden", tab !== "table");
      els.paneTable.classList.toggle("active", tab === "table");
      els.paneTxt.classList.toggle("hidden", tab !== "txt");
      els.paneTxt.classList.toggle("active", tab === "txt");
    });
  });

  els.btnCopyTxt.addEventListener("click", function () {
    const text = els.txtOutputPre.textContent || "";
    if (typeof app.copyText === "function") {
      app.copyText(text, "Copied Check of Origin .txt report to clipboard");
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        app.showToast("Copied Check of Origin .txt report to clipboard");
      });
    }
  });

  els.btnDownloadTxt.addEventListener("click", function () {
    const fn = app.getSuggestedBaseFilename() + "_CHECK_ORIGIN.txt";
    app.downloadFile(els.txtOutputPre.textContent || "", fn, "text/plain;charset=utf-8");
    app.showToast("Downloaded " + fn);
  });

  els.btnDownloadCsv.addEventListener("click", exportCheckOriginCsv);
  els.btnPrint.addEventListener("click", function () {
    window.print();
  });

  // Stay synced with Join Computation updates & page switches
  app.onModelUpdate(function () {
    renderAll();
  });

  app.onPageChange(function (pageName, groupIndex) {
    if (pageName === "check-origin") {
      if (Number.isInteger(groupIndex) && groupIndex >= 0) {
        coState.selectedGroupIdx = groupIndex;
        saveCoState();
      }
      renderAll();
    }
  });

  renderAll();
})();

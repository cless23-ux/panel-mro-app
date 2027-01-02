import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { supabase } from "./supabaseClient";

const DEVICE = "__device"; // "이 기기에서 등록한 것"
const MY_IDS_KEY = "panel:myOutTxIds"; // App.jsx의 OUT_MY_TX_IDS_KEY와 같아야 함

const pad = (n) => String(n).padStart(2, "0");
const nowStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const uid = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const clean = (v) => String(v || "").trim();
const round = (n) => Math.round(n * 1000) / 1000;
const readIds = () => {
  try { return JSON.parse(localStorage.getItem(MY_IDS_KEY) || "[]").map(String); } catch { return []; }
};
const rememberId = (id) => {
  try { localStorage.setItem(MY_IDS_KEY, JSON.stringify([id, ...readIds()].slice(0, 5000))); } catch {}
};
const trId = (t) => (String(t.reason || "").match(/MRO_TR:([^\s|]+)/) || [])[1];

const box = { background: "#0B1C2C", border: "1px solid #274460", borderRadius: 8, padding: "10px 12px" };
const input = { background: "#0B1C2C", border: "1px solid #26445F", borderRadius: 8, color: "#E7EEF5", padding: "8px 10px", fontSize: 14, width: "100%", boxSizing: "border-box" };
const button = { borderRadius: 7, border: "1px solid #38BDF8", background: "#38BDF81a", color: "#7DD3FC", padding: "7px 12px", fontSize: 12.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" };

// 원복하면 이관해 준 수량까지 되돌아가는 출고인지 확인
export async function isTransferredOut(tx) {
  if (!supabase) return false;
  const { data, error } = await supabase
    .from("transactions").select("type, qty, project, reason, deleted")
    .eq("shipNo", tx.shipNo).eq("itemCode", tx.itemCode).in("type", ["out", "return"]);
  if (error) throw error;
  const list = data.filter((t) => clean(t.project) === clean(tx.project) &&
    (t.type === "out" ? !String(t.reason || "").includes("MRO_REVERSED_OUT:") : t.deleted !== true));
  if (!list.some((t) => t.type === "return" && trId(t))) return false;
  const net = list.reduce((s, t) => s + (t.type === "out" ? 1 : -1) * (Number(t.qty) || 0), 0);
  return round(net - Number(tx.qty)) < 0;
}

export default function MyOutList({ txs, shipOptions = [], projectOptions = [], workerOptions = [], notify, reloadItems, reloadTxs, apply, Combo }) {
  const [rows, setRows] = useState([]);
  const [who, setWho] = useState(() => {
    try { return localStorage.getItem("panel:workerName") || DEVICE; } catch { return DEVICE; }
  });
  const [openShip, setOpenShip] = useState("");
  const [search, setSearch] = useState("");
  const [form, setForm] = useState(null); // 이관 입력창
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  // 7일 지나 휴지통으로 간 출고도 포함해서 직접 조회
  const load = useCallback(async () => {
    if (!supabase) return;
    const all = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .from("transactions").select("*").in("type", ["out", "return"])
        .order("at", { ascending: false }).order("id", { ascending: false })
        .range(from, from + 999);
      if (error) { console.error(error); notify("내 불출 목록을 불러오지 못했습니다.", "err"); return; }
      all.push(...data);
      if (data.length < 1000) break;
    }
    setRows(all.filter((t) =>
      t.type === "out" ? !String(t.reason || "").includes("MRO_REVERSED_OUT:") : t.deleted !== true));
  }, [notify]);

  // 30초마다 전체를 다시 받지 않도록, 내용이 바뀐 때만 다시 조회
  const txsKey = useMemo(() => (txs || []).map((t) => `${t.id}${t.reason || ""}`).join(), [txs]);
  useEffect(() => { load(); }, [load, txsKey]);

  // 호선별 → (프로젝트 + 자재)별 남은 수량
  const ships = useMemo(() => {
    const ids = new Set(readIds());
    const map = {};
    rows.forEach((t) => {
      const ship = clean(t.shipNo);
      if (!ship || ship === "미입력" || ship === "소모자재") return;
      if (!String(t.itemCode).startsWith("2")) return; // 부자재만
      const key = `${ship}|${clean(t.project)}|${t.itemCode}`;
      if (!map[key]) map[key] = { key, ship, project: clean(t.project), code: t.itemCode, name: t.itemName, unit: t.unit || "EA", mine: 0, all: 0, took: false };
      const m = map[key];
      const isOut = t.type === "out";
      const q = (isOut ? 1 : -1) * (Number(t.qty) || 0);
      m.all += q;
      // 기기 기준일 때 반납은 누가 했든 차감 (남은 수량이 부풀지 않게)
      const isMine = who === DEVICE ? (!isOut || ids.has(String(t.id))) : clean(t.worker) === who;
      if (isMine) { m.mine += q; if (isOut) m.took = true; }
    });
    const q = search.trim().toLowerCase();
    const grouped = {};
    Object.values(map).forEach((m) => {
      m.remain = round(Math.max(0, Math.min(m.mine, m.all)));
      if (!m.took || m.remain <= 0) return;
      if (q && !`${m.ship} ${m.project} ${m.code} ${m.name}`.toLowerCase().includes(q)) return;
      (grouped[m.ship] = grouped[m.ship] || []).push(m);
    });
    return Object.entries(grouped).sort((a, b) => b[0].localeCompare(a[0], "ko", { numeric: true }));
  }, [rows, who, search]);

  // 이관 이력 (반납 + 불출이 한 쌍)
  const transfers = useMemo(() => {
    const map = {};
    rows.forEach((t) => {
      const id = trId(t);
      if (id) (map[id] = map[id] || {})[t.type] = t;
    });
    return Object.entries(map)
      .filter(([, p]) => p.out && p.return && (who === DEVICE || [p.out.worker, p.return.worker].map(clean).includes(who)))
      .slice(0, 10);
  }, [rows, who]);

  const run = async (operations, doneText) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await apply(operations);
      notify(doneText, "ok");
      setForm(null);
      try { await reloadItems?.(); await reloadTxs?.(); } catch (e) { console.error(e); }
      await load();
    } catch (e) {
      console.error(e);
      notify(`처리 실패: ${e?.message || e}`, "err");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const transfer = (kind) => {
    const { row, toShip, toProject, qty, worker } = form;
    const q = Number(qty);
    if (!toShip) return notify("받는 호선을 선택해주세요.", "err");
    if (!toProject) return notify("받는 프로젝트를 선택해주세요.", "err");
    if (!worker) return notify("불출자를 선택해주세요.", "err");
    if (!(q > 0) || q > row.remain) return notify(`이관 수량은 ${row.remain}${row.unit} 이하로 입력해주세요.`, "err");
    if (!window.confirm(`${row.name} ${q}${row.unit}\n${row.ship} → ${toShip} 이관할까요?\n\n${row.ship}: 반납 처리\n${toShip}: ${kind} 불출 기록`)) return;

    const pair = uid("TRF");
    const base = { itemCode: row.code, itemName: row.name, unit: row.unit, qty: q, worker, at: nowStr(), deleted: false };
    const label = `호선이관 ${row.ship}→${toShip}`;
    const back = { ...base, id: uid("RET"), type: "return", shipNo: row.ship, project: row.project, reason: `${label} | MRO_TR:${pair}`, worker: who === DEVICE ? worker : who };
    const out = { ...base, id: uid("OUT"), type: "out", shipNo: toShip, project: toProject, reason: `MRO_OUT_KIND:${kind} | MRO_TR:${pair}` };
    rememberId(out.id);
    // 한 번의 호출로 같이 처리 (반납 먼저) → 전체 재고 변화 없음
    run([{ code: row.code, delta: q, tx: back }, { code: row.code, delta: -q, tx: out }], `${toShip} 호선으로 이관했습니다.`);
  };

  const cancel = ({ out, return: back }) => {
    const key = (t) => `${clean(t.shipNo)}|${clean(t.project)}|${t.itemCode}`;
    const net = rows.filter((t) => key(t) === key(out))
      .reduce((s, t) => s + (t.type === "out" ? 1 : -1) * (Number(t.qty) || 0), 0);
    if (round(net) < Number(out.qty)) return notify("받은 호선에서 이미 반납·재이관되어 취소할 수 없습니다.", "err");
    if (!window.confirm(`${out.itemName} ${out.qty}${out.unit} 이관을 취소할까요?`)) return;
    run([
      { code: out.itemCode, delta: Number(out.qty), txDeleteId: out.id },
      { code: back.itemCode, delta: -Number(back.qty), txDeleteId: back.id },
    ], "이관을 취소했습니다.");
  };

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const field = (label, child) => (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, color: "#9FB4C7", fontWeight: 600, marginBottom: 4 }}>{label}</div>
      {child}
    </div>
  );

  return (
    <div style={{ marginTop: 18, borderTop: "1px solid #274460", paddingTop: 14, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontSize: 14, fontWeight: 800, color: "#E7EEF5" }}>내 불출 목록</div>
      <div style={{ display: "flex", gap: 8 }}>
        <select style={input} value={who} onChange={(e) => { setWho(e.target.value); setForm(null); }}>
          <option value={DEVICE}>이 기기에서 등록한 것</option>
          {Array.from(new Set([...(who !== DEVICE ? [who] : []), ...workerOptions])).map((w) => <option key={w}>{w}</option>)}
        </select>
        <input style={input} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="호선, 자재 검색" />
      </div>

      {ships.length === 0 && <div style={{ color: "#7F97AC", fontSize: 12.5, padding: 10 }}>남아 있는 불출 자재가 없습니다.</div>}

      {ships.map(([ship, list]) => (
        <div key={ship} style={box}>
          <button type="button" onClick={() => setOpenShip(openShip === ship ? "" : ship)}
            style={{ width: "100%", background: "none", border: "none", padding: 0, cursor: "pointer", display: "flex", justifyContent: "space-between", color: "#38BDF8", fontSize: 14, fontWeight: 800 }}>
            <span>{ship}</span>
            <span style={{ color: "#7F97AC", fontSize: 12 }}>{list.length}건 {openShip === ship ? "▲" : "▼"}</span>
          </button>

          {(openShip === ship || search.trim()) && list.map((row) => (
            <div key={row.key} style={{ borderTop: "1px solid #1F3B54", marginTop: 8, paddingTop: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ color: "#E7EEF5", fontSize: 13, fontWeight: 700, wordBreak: "break-word" }}>{row.name}</div>
                  <div style={{ color: "#7F97AC", fontSize: 11, wordBreak: "break-all" }}>{row.project || "프로젝트 없음"} / {row.code}</div>
                </div>
                <b style={{ color: "#F5A623", fontSize: 13, whiteSpace: "nowrap" }}>{row.remain} {row.unit}</b>
                <button type="button" style={button} onClick={() => setForm({ row, toShip: "", toProject: row.project, qty: "", worker: localStorage.getItem("panel:workerName") || (who === DEVICE ? "" : who) })}>이관</button>
              </div>

              {form?.row.key === row.key && (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 8 }}>
                  {field("1. 호선 (받는 호선)", <Combo value={form.toShip} onChange={set("toShip")} options={shipOptions.filter((v) => v !== row.ship)} placeholder="호선 선택" />)}
                  {field("2. 프로젝트", <Combo value={form.toProject} onChange={set("toProject")} options={projectOptions} placeholder="프로젝트 선택" />)}
                  {field(`3. 이관수량 (${row.unit})`, <input style={input} type="number" min="0" max={row.remain} value={form.qty} onChange={(e) => set("qty")(e.target.value)} placeholder={`최대 ${row.remain}`} />)}
                  {field("4. 불출자", <Combo value={form.worker} onChange={set("worker")} options={workerOptions} placeholder="불출자 선택" />)}
                  <button type="button" disabled={busy} style={{ ...button, background: "#F5A623", borderColor: "#F5A623", color: "#0A1622" }} onClick={() => transfer("정발주")}>{busy ? "처리 중..." : "정발주 이관"}</button>
                  <button type="button" disabled={busy} style={{ ...button, background: "#38BDF8", color: "#0A1622" }} onClick={() => transfer("추가건")}>{busy ? "처리 중..." : "추가건 이관"}</button>
                  <button type="button" style={{ ...button, gridColumn: "1 / -1" }} onClick={() => setForm(null)}>닫기</button>
                </div>
              )}
            </div>
          ))}
        </div>
      ))}

      {transfers.length > 0 && (
        <details style={box}>
          <summary style={{ cursor: "pointer", color: "#9FB4C7", fontSize: 12.5 }}>최근 이관 이력 {transfers.length}건</summary>
          {transfers.map(([id, p]) => (
            <div key={id} style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, fontSize: 12, color: "#C9DAE8" }}>
              <span style={{ flex: 1 }}>{p.return.shipNo} → {p.out.shipNo} / {p.out.itemName} {p.out.qty}{p.out.unit}</span>
              <button type="button" disabled={busy} style={{ ...button, borderColor: "#EF5350", color: "#EF5350", background: "#3A1C1C" }} onClick={() => cancel(p)}>이관취소</button>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
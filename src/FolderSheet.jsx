import React, { useState, useEffect, useRef, useCallback } from "react";
import { supabase } from "./supabaseClient";

/* 폴더(프로젝트)마다 자기 엑셀 양식을 그대로 쓰는 화면
   psheet:<폴더>:<id> = 양식 1장 / pcell:<id>:<행>_<열> = 고친 칸 하나 */
const T = "ship_issue_admin";
const like = (s) => s.replace(/[\\%_]/g, "\\$&") + "%";

async function fetchPrefix(prefix) {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(T).select("key,value").like("key", like(prefix)).order("key").range(from, from + 999);
    if (error) throw error;
    all.push(...data);
    if (data.length < 1000) return all;
  }
}
async function put(key, obj) {
  const { error } = await supabase.from(T).upsert({ key, value: JSON.stringify(obj), updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) throw error;
}
export async function countFolderSheets(folder) {
  return (await fetchPrefix(`psheet:${folder}:`)).length;
}
export async function moveFolderSheets(oldName, newName) {
  for (const r of await fetchPrefix(`psheet:${oldName}:`)) {
    await put(`psheet:${newName}:${r.key.split(":").pop()}`, JSON.parse(r.value));
    await supabase.from(T).delete().eq("key", r.key);
  }
}

function loadExcelJS() {
  if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";
    s.onload = () => res(window.ExcelJS);
    s.onerror = rej;
    document.body.appendChild(s);
  });
}

/* ---------- 열 이름 ---------- */
const colNo = (s) => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const colName = (n) => (n > 26 ? colName(Math.floor((n - 1) / 26)) : "") + String.fromCharCode(65 + ((n - 1) % 26));
const parseRef = (a) => { const m = a.replace(/\$/g, "").match(/^([A-Z]+)(\d+)$/); return m && [+m[2], colNo(m[1])]; };

/* ---------- 엑셀 읽기 ---------- */
function themeColors(wb) {
  const xml = wb._themes?.theme1 || "";
  const list = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6"].map((n) => {
    const m = xml.match(new RegExp(`<a:${n}>[\\s\\S]*?(?:srgbClr val|lastClr)="([0-9A-Fa-f]{6})"`));
    return m ? m[1] : null;
  });
  const base = ["000000", "FFFFFF", "44546A", "E7E6E6", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47"];
  return [1, 0, 3, 2, 4, 5, 6, 7, 8, 9].map((i) => list[i] || base[i]);
}
function color(c, theme) {
  if (!c) return "";
  let hex = c.argb ? c.argb.slice(-6) : c.theme !== undefined ? theme[c.theme] : c.indexed === 64 ? "000000" : "";
  if (!hex) return "";
  const t = c.tint || 0;
  return "#" + [0, 2, 4].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16);
    return Math.round(t > 0 ? v + (255 - v) * t : v * (1 + t)).toString(16).padStart(2, "0");
  }).join("");
}
function plain(v) {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") return v.richText ? v.richText.map((x) => x.text).join("") : plain(v.text ?? v.result ?? "");
  return v;
}
function parseSheet(wb, ws) {
  const theme = themeColors(wb);
  const R = Math.min(ws.rowCount, 500), C = Math.min(ws.columnCount, 80);
  const cells = {};
  for (let r = 1; r <= R; r++) for (let c = 1; c <= C; c++) {
    const x = ws.getCell(r, c);
    if (x.isMerged && x.master.address !== x.address) continue;
    const o = {};
    const v = plain(x.value);
    if (v !== "") o.v = v;
    if (x.formula) o.f = x.formula;
    const bg = x.fill?.pattern === "solid" ? color(x.fill.fgColor, theme) : "";
    if (bg) o.bg = bg;
    const fc = color(x.font?.color, theme);
    if (fc) o.fc = fc;
    if (x.font?.bold) o.b = 1;
    if (x.font?.size) o.fs = x.font.size;
    if (x.alignment?.horizontal) o.h = x.alignment.horizontal;
    if (x.alignment?.wrapText) o.w = 1;
    if (x.border && Object.keys(x.border).length) o.bd = 1;
    if (x.numFmt) o.nf = x.numFmt;
    const dv = x.dataValidation;
    if (dv?.type === "list") {
      const f = String(dv.formulae?.[0] || "");
      if (f.startsWith('"')) o.dd = f.slice(1, -1).split(",");
      else {
        const [sn, range] = f.includes("!") ? f.split("!") : ["", f];
        const src = sn ? wb.getWorksheet(sn.replace(/'/g, "")) : ws;
        const [a, b] = range.split(":").map(parseRef);
        if (src && a && b) {
          o.dd = [];
          for (let i = a[0]; i <= b[0]; i++) for (let j = a[1]; j <= b[1]; j++) { const t = plain(src.getCell(i, j).value); if (t !== "") o.dd.push(String(t)); }
        }
      }
    }
    if (Object.keys(o).length) cells[`${r}_${c}`] = o;
  }
  // 조건부 서식 (글자에 따라 색이 바뀌는 칸)
  const cf = [];
  (ws.conditionalFormattings || []).forEach((g) => g.rules.forEach((rule) => {
    const text = String(rule.formulae?.[0] || "").match(/"([^"]*)"/)?.[1] ?? rule.text;
    if (!text || !["containsText", "cellIs"].includes(rule.type)) return;
    const fill = rule.style?.fill;
    cf.push({ ref: g.ref, text, exact: rule.type === "cellIs", bg: color(fill?.bgColor || fill?.fgColor, theme), fc: color(rule.style?.font?.color, theme) });
  }));
  return {
    title: ws.name, R, C, cells, cf,
    cols: Array.from({ length: C }, (_, i) => (ws.getColumn(i + 1).hidden ? 0 : Math.round((ws.getColumn(i + 1).width || 9) * 7 + 5))),
    heights: Array.from({ length: R }, (_, i) => (ws.getRow(i + 1).hidden ? 0 : Math.round((ws.getRow(i + 1).height || 16) * 1.33))),
    merges: ws.model.merges || [],
  };
}

/* ---------- 수식 계산 (자주 쓰는 함수만, 나머지는 엑셀의 마지막 값 유지) ---------- */
const flat = (a) => a.flat(Infinity);
const nums = (a) => flat(a).filter((v) => typeof v === "number");
const match = (v, cond) => {
  const [, op = "=", t] = String(cond).match(/^(<>|<=|>=|=|<|>)?(.*)$/);
  const n = t !== "" && !isNaN(t), a = n ? Number(v) : String(v), b = n ? Number(t) : t;
  return { "=": a === b, "<>": a !== b, "<": a < b, ">": a > b, "<=": a <= b, ">=": a >= b }[op];
};
const FN = {
  SUM: (a) => nums(a).reduce((s, v) => s + v, 0),
  AVERAGE: (a) => { const n = nums(a); if (!n.length) throw 0; return FN.SUM(n) / n.length; },
  COUNT: (a) => nums(a).length,
  COUNTA: (a) => flat(a).filter((v) => v !== "").length,
  COUNTIF: ([range, c]) => flat([range]).filter((v) => match(v, c)).length,
  COUNTIFS: (a) => flat([a[0]]).filter((_, i) => a.every((x, j) => j % 2 || match(flat([x])[i], a[j + 1]))).length,
  MIN: (a) => Math.min(...nums(a)),
  MAX: (a) => Math.max(...nums(a)),
  ROUND: ([v, d]) => Math.round(v * 10 ** d) / 10 ** d,
  AND: (a) => flat(a).every(Boolean),
  OR: (a) => flat(a).some(Boolean),
};
function compile(src, get) {
  const tk = src.match(/"[^"]*"|\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?|[A-Z]+(?=\()|\d+(?:\.\d+)?|<>|<=|>=|\S/g) || [];
  let i = 0;
  const levels = [["=", "<>", "<", ">", "<=", ">="], ["&"], ["+", "-"], ["*", "/"], ["^"]];
  const op = {
    "=": (a, b) => a === b, "<>": (a, b) => a !== b, "<": (a, b) => a < b, ">": (a, b) => a > b, "<=": (a, b) => a <= b, ">=": (a, b) => a >= b,
    "&": (a, b) => `${a}${b}`, "+": (a, b) => +a + +b, "-": (a, b) => a - b, "*": (a, b) => a * b, "^": (a, b) => a ** b,
    "/": (a, b) => { if (!+b) throw 0; return a / b; },
  };
  const expr = (l = 0) => {
    if (l === levels.length) return unary();
    let left = expr(l + 1);
    while (levels[l].includes(tk[i])) {
      const f = op[tk[i++]], a = left, b = expr(l + 1);
      left = () => f(a(), b());
    }
    return left;
  };
  const unary = () => {
    if (tk[i] === "-") { i++; const a = unary(); return () => -a(); }
    const a = atom();
    if (tk[i] === "%") { i++; return () => a() / 100; }
    return a;
  };
  const atom = () => {
    const t = tk[i++];
    if (t === "(") { const e = expr(); i++; return e; }
    if (t?.[0] === '"') return () => t.slice(1, -1);
    if (/^\d/.test(t)) return () => +t;
    if (/^\$?[A-Z]+\$?\d/.test(t)) {
      const [a, b] = t.split(":").map(parseRef);
      if (!b) return () => get(a[0], a[1]);
      return () => {
        const out = [];
        for (let r = a[0]; r <= b[0]; r++) for (let c = a[1]; c <= b[1]; c++) out.push(get(r, c));
        return out;
      };
    }
    if (tk[i] !== "(") throw 0;
    i++;
    const args = [];
    while (tk[i] !== ")") { args.push(expr()); if (tk[i] === ",") i++; else if (tk[i] !== ")") throw 0; }
    i++;
    if (t === "IF") return () => (args[0]() ? args[1]() : args[2] ? args[2]() : false);
    if (t === "IFERROR") return () => { try { return args[0](); } catch { return args[1](); } };
    if (!FN[t]) throw 0;
    return () => FN[t](args.map((x) => x()));
  };
  const e = expr();
  if (i < tk.length) throw 0;
  return e;
}
function makeValue(sheet, edits) {
  const memo = {};
  const get = (r, c) => {
    const k = `${r}_${c}`;
    if (k in edits) return edits[k];
    const x = sheet.cells[k];
    if (!x) return "";
    if (!x.f) return x.v ?? "";
    if (!(k in memo)) {
      memo[k] = x.v ?? "";
      try { memo[k] = compile(x.f, get)(); } catch { /* 엑셀 값 유지 */ }
    }
    return memo[k];
  };
  return get;
}
const show = (v, nf) => (typeof v !== "number" ? String(v) : nf?.includes("%") ? `${Math.round(v * 100)}%` : String(Math.round(v * 100) / 100));
const inRef = (ref, r, c) => ref.split(" ").some((part) => {
  const [a, b = a] = part.split(":").map(parseRef);
  return a && r >= a[0] && r <= b[0] && c >= a[1] && c <= b[1];
});

/* ---------- 내보내기 ---------- */
async function exportSheet(sheet, get) {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet.title);
  const argb = (h) => ({ argb: "FF" + h.slice(1) });
  sheet.cols.forEach((w, i) => { ws.getColumn(i + 1).width = w ? (w - 5) / 7 : 9; ws.getColumn(i + 1).hidden = !w; });
  sheet.heights.forEach((h, i) => { if (h) ws.getRow(i + 1).height = h / 1.33; else ws.getRow(i + 1).hidden = true; });
  for (let r = 1; r <= sheet.R; r++) for (let c = 1; c <= sheet.C; c++) {
    const o = sheet.cells[`${r}_${c}`] || {};
    const cell = ws.getCell(r, c);
    const v = get(r, c);
    if (o.f) cell.value = { formula: o.f, result: v };
    else if (v !== "") cell.value = v;
    if (o.bg) cell.fill = { type: "pattern", pattern: "solid", fgColor: argb(o.bg) };
    cell.font = { bold: !!o.b, size: o.fs || 11, ...(o.fc ? { color: argb(o.fc) } : {}) };
    cell.alignment = { horizontal: o.h, vertical: "middle", wrapText: !!o.w };
    if (o.bd) cell.border = Object.fromEntries(["top", "left", "bottom", "right"].map((s) => [s, { style: "thin" }]));
    if (o.nf) cell.numFmt = o.nf;
    if (o.dd) cell.dataValidation = { type: "list", formulae: [`"${o.dd.join(",")}"`] };
  }
  sheet.merges.forEach((m) => ws.mergeCells(m));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()]));
  a.download = `${sheet.title}_${new Date().toISOString().slice(0, 10)}.xlsx`;
  a.click();
}

/* ---------- 화면 ---------- */
const btn = (on) => ({ padding: "7px 13px", borderRadius: 8, cursor: "pointer", fontSize: 13, fontWeight: 700, border: `1px solid ${on ? "#3B82F6" : "var(--border-subtle)"}`, background: on ? "#3B82F6" : "var(--bg-card-flat)", color: on ? "#fff" : "var(--text-secondary)" });

export default function FolderSheetPanel({ folder, readOnly, tab, setTab, onBack, onAdmin }) {
  const [sheets, setSheets] = useState([]);
  const [activeId, setActiveId] = useState("");
  const [openFile, setOpenFile] = useState("");
  const [edits, setEdits] = useState({});
  const [editing, setEditing] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  const fileOf = (s) => s.file || s.title;
  const files = [...new Set(sheets.map(fileOf))];
  const fileSheets = sheets.filter((s) => fileOf(s) === openFile);
  const sheet = fileSheets.find((s) => s.id === activeId) || fileSheets[0];

  const load = useCallback(async () => {
    const rows = await fetchPrefix(`psheet:${folder}:`);
    const list = rows.map((r) => ({ id: r.key.split(":").pop(), ...JSON.parse(r.value) })).sort((a, b) => a.id.localeCompare(b.id));
    setSheets(list);
    return list;
  }, [folder]);
  useEffect(() => { setTab("sheet"); load().catch(console.error); }, [load, setTab]);

  useEffect(() => {
    if (!sheet?.id || tab !== "sheet") return undefined;
    setEdits({});
    const pull = () => fetchPrefix(`pcell:${sheet.id}:`)
      .then((rows) => setEdits(Object.fromEntries(rows.map((r) => [r.key.split(":").pop(), JSON.parse(r.value).v]))))
      .catch(console.error);
    pull();
    const t = setInterval(pull, 15000);
    return () => clearInterval(t);
  }, [sheet?.id, tab]);

  const removeSheet = async (s) => {
    const a = await supabase.from(T).delete().like("key", like(`pcell:${s.id}:`));
    const b = await supabase.from(T).delete().eq("key", `psheet:${folder}:${s.id}`);
    if (a.error || b.error) throw a.error || b.error;
  };

  const upload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      const ExcelJS = await loadExcelJS();
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await file.arrayBuffer());
      const parsed = wb.worksheets.filter((w) => w.state === "visible" && w.rowCount).map((w) => parseSheet(wb, w));
      const same = sheets.filter((s) => fileOf(s) === file.name);
      if (same.length && !window.confirm(`[${file.name}] 파일이 이미 있습니다. 새 파일로 바꿀까요?\n앱에서 고친 값도 새 파일 값으로 바뀝니다.`)) return;
      const stamp = Date.now().toString(36);
      for (let i = 0; i < parsed.length; i++) await put(`psheet:${folder}:${stamp}${String(i).padStart(2, "0")}`, { ...parsed[i], file: file.name });
      for (const s of same) await removeSheet(s);
      await load();
      setOpenFile("");
    } catch (err) {
      console.error(err);
      alert(`불러오기 실패: ${err?.message || err}\n(.xlsx 파일만 지원합니다)`);
    } finally {
      setBusy(false);
    }
  };

  const save = async (k, raw, old) => {
    setEditing("");
    if (raw === String(old)) return;
    const v = raw.trim() !== "" && !isNaN(raw) ? Number(raw) : raw;
    setEdits((p) => ({ ...p, [k]: v }));
    try { await put(`pcell:${sheet.id}:${k}`, { v }); }
    catch (err) { console.error(err); alert("저장에 실패했습니다."); }
  };

  const renderTable = () => {
    const get = makeValue(sheet, edits);
    const span = {}, skip = new Set();
    sheet.merges.forEach((m) => {
      const [a, b] = m.split(":").map(parseRef);
      span[a.join("_")] = { rowSpan: b[0] - a[0] + 1, colSpan: b[1] - a[1] + 1 };
      for (let r = a[0]; r <= b[0]; r++) for (let c = a[1]; c <= b[1]; c++) if (r !== a[0] || c !== a[1]) skip.add(`${r}_${c}`);
    });
    return (
      <div style={{ overflow: "auto", maxHeight: "calc(100dvh - 220px)", background: "#fff", borderRadius: 8, border: "1px solid var(--border-card)" }}>
        <table style={{ tableLayout: "fixed", borderCollapse: "collapse", width: sheet.cols.reduce((s, w) => s + w, 0) }}>
          <colgroup>{sheet.cols.map((w, i) => <col key={colName(i + 1)} style={{ width: w, visibility: w ? undefined : "collapse" }} />)}</colgroup>
          <tbody>
            {sheet.heights.map((h, ri) => h === 0 ? null : (
              <tr key={ri} style={{ height: h, border: "none" }}>
                {sheet.cols.map((w, ci) => {
                  const r = ri + 1, c = ci + 1, k = `${r}_${c}`;
                  if (skip.has(k)) return null;
                  const o = sheet.cells[k] || {};
                  const v = get(r, c);
                  const text = show(v, o.nf);
                  const rule = sheet.cf.find((x) => inRef(x.ref, r, c) && (x.exact ? text === x.text : text.includes(x.text)));
                  const can = !readOnly && !o.f;
                  const field = { width: "100%", font: "inherit", color: "#000", background: "#fff", border: "2px solid #3B82F6" };
                  return (
                    <td key={c} {...span[k]} onClick={() => can && setEditing(k)}
                      style={{
                        padding: "1px 4px", overflow: "hidden", cursor: can ? "cell" : "default",
                        border: o.bd ? "1px solid #555" : "1px solid #E3E3E3",
                        background: rule?.bg || o.bg || "#fff", color: rule?.fc || o.fc || "#000",
                        fontWeight: o.b ? 700 : 400, fontSize: (o.fs || 11) * 1.15,
                        textAlign: o.h === "centerContinuous" ? "center" : o.h || (typeof v === "number" ? "right" : "left"),
                        whiteSpace: o.w ? "pre-wrap" : "nowrap",
                      }}>
                      {editing !== k ? (w ? text : "") : o.dd ? (
                        <select autoFocus defaultValue={String(v)} style={field} onChange={(e) => save(k, e.target.value, v)} onBlur={() => setEditing("")}>
                          {["", ...o.dd].map((d) => <option key={d} value={d}>{d}</option>)}
                        </select>
                      ) : (
                        <input autoFocus defaultValue={String(v)} style={field} onBlur={(e) => save(k, e.target.value, v)} onKeyDown={(e) => e.key === "Enter" && e.target.blur()} />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  const deleteFile = async (name) => {
    if (!window.confirm(`[${name}] 파일을 삭제할까요?\n앱에서 입력한 값도 함께 지워집니다.`)) return;
    try {
      for (const s of sheets.filter((x) => fileOf(x) === name)) await removeSheet(s);
      setOpenFile("");
      await load();
    } catch (err) { console.error(err); alert("삭제에 실패했습니다."); }
  };
  const open = (name) => { setOpenFile(name); setActiveId(""); setEditing(""); };
  const toList = () => { setOpenFile(""); setEditing(""); setTab("sheet"); };
  const label = folder === "__none" ? "미분류" : folder;
  const tile = (key, icon, name, onClick, onDelete) => (
    <div key={key} style={{ position: "relative" }}>
      <button type="button" onClick={onClick} title={name}
        style={{ width: "100%", height: "100%", padding: "16px 8px 12px", borderRadius: 10, cursor: "pointer", border: "1px solid var(--border-card)", background: "var(--bg-card-flat)", color: "var(--text-primary)" }}>
        <div style={{ fontSize: 40, lineHeight: 1.2 }}>{icon}</div>
        <div style={{ fontSize: 12.5, fontWeight: 700, wordBreak: "break-all", marginTop: 6 }}>{name}</div>
      </button>
      {onDelete && (
        <button type="button" onClick={onDelete} aria-label={`${name} 삭제`}
          style={{ position: "absolute", top: 4, right: 4, width: 28, height: 28, border: "none", background: "transparent", color: "#EF5350", cursor: "pointer" }}>✕</button>
      )}
    </div>
  );

  return (
    <div style={{ marginBottom: 10 }}>
      <input ref={fileRef} type="file" accept=".xlsx" style={{ display: "none" }} onChange={upload} />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        {tab === "sheet" && !openFile && <button type="button" style={btn(false)} onClick={onBack}>← 폴더</button>}
        {(tab !== "sheet" || openFile) && <button type="button" style={btn(false)} onClick={toList}>← 파일 목록</button>}
        <b style={{ fontSize: 13.5, color: "var(--text-primary)", wordBreak: "break-all" }}>
          📂 {label}{tab !== "sheet" ? " › 기본 공정표" : openFile ? ` › ${openFile}` : ""}
        </b>
        {tab === "sheet" && readOnly && <button type="button" style={btn(false)} onClick={onAdmin}>읽기전용 · 관리자로 전환</button>}
        {tab === "sheet" && !openFile && !readOnly && (
          <button type="button" style={btn(true)} disabled={busy} onClick={() => fileRef.current.click()}>{busy ? "불러오는 중..." : "+ 엑셀 불러오기"}</button>
        )}
        {tab === "sheet" && sheet && <button type="button" style={btn(false)} onClick={() => exportSheet(sheet, makeValue(sheet, edits))}>이 시트 내보내기</button>}
      </div>

      {tab === "sheet" && !openFile && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: 10 }}>
          {tile("__basic", "📋", "기본 공정표", () => setTab("basic"))}
          {files.map((f) => tile(f, "📗", f, () => open(f), readOnly ? null : () => deleteFile(f)))}
        </div>
      )}

      {tab === "sheet" && sheet && (
        <>
          {renderTable()}
          <div style={{ display: "flex", gap: 4, overflowX: "auto", marginTop: 6 }}>
            {fileSheets.map((s) => (
              <button key={s.id} type="button" style={{ ...btn(s.id === sheet.id), whiteSpace: "nowrap" }} onClick={() => { setActiveId(s.id); setEditing(""); }}>{s.title}</button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
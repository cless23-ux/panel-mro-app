import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Cell,
  AreaChart, Area, PieChart, Pie,
} from "recharts";
import {
  Package, ArrowDownToLine, ArrowUpFromLine, LayoutGrid, Boxes, ScanLine,
  AlertTriangle, CheckCircle2, Search, Plus, X, Zap, Trash2, Download, Upload, QrCode, Camera, Settings as SettingsIcon, Image as ImageIcon, Star, Copy, ShoppingCart, Check, RotateCcw, MessageCircle, Save, Lock, Anchor,
  Ship, Clock, Repeat, ClipboardList
} from "lucide-react";
import { flushSync } from "react-dom";
import { supabase } from './supabaseClient';

/* ---------------- 폰트 및 초기 데이터 ---------------- */
const FONT_LINK =
"Rajdhani:wght@500;600;700|Oswald:wght@500;600;700|IBM+Plex+Mono:wght@400;500;600|Inter:wght@400;500;600;700";

const seedItems = [
  { code: "BB-C1100-T3", name: "부스바 (동바)", spec: "C1100 T3 x 20mm", unit: "m", stock: 62, safety: 50, location: "A-01", manufacturer: "대한전선", category: "부스바", memo: "", image_url: "", in_use: false },
  { code: "RT-2.5SQ", name: "압착단자", spec: "Ring Terminal 2.5 sq", unit: "EA", stock: 840, safety: 1000, location: "B-04", manufacturer: "KEC", category: "압착단자", memo: "", image_url: "", in_use: false },
  { code: "CG-M20-BR", name: "케이블 글랜드", spec: "Brass Gland M20", unit: "EA", stock: 260, safety: 200, location: "B-07", manufacturer: "동아베스텍", category: "케이블 글랜드", memo: "", image_url: "", in_use: false },
];

function uid(p = "T") {
  const rand = (typeof crypto !== "undefined" && crypto.randomUUID)
    ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `${p}-${Date.now().toString(36)}${rand}`;
}
function csvSafe(val) {
  const s = String(val ?? "");
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}
function nowStr() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function timeAgoStr(isoOrDate) {
  if (!isoOrDate) return "";
  const t = new Date(isoOrDate).getTime();
  if (Number.isNaN(t)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (diffSec < 60) return "방금 전";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}분 전`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}시간 전`;
  return `${Math.floor(diffHour / 24)}일 전`;
}

/* ---------------- 이미지 압축 및 Supabase 업로드 유틸 ---------------- */
async function compressAndUploadImage(file, itemCode) {
  if (!supabase) throw new Error("Supabase 클라이언트가 설정되지 않았습니다.");

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target.result;
      img.onload = async () => {
        const canvas = document.createElement("canvas");
        const MAX_WIDTH = 600;
        let scale = 1;
        if (img.width > MAX_WIDTH) {
          scale = MAX_WIDTH / img.width;
        }
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;

        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        canvas.toBlob(
          async (blob) => {
            if (!blob) {
              reject(new Error("이미지 압축 실패"));
              return;
            }

            try {
              const fileExt = "jpg";
              const safeCode = String(itemCode || "item").replace(/[^a-zA-Z0-9_-]/g, "_");
              const fileName = `${safeCode}_${Date.now()}.${fileExt}`;
              const filePath = `items/${fileName}`;

              const { data, error } = await supabase.storage
                .from("items-images")
                .upload(filePath, blob, {
                  contentType: "image/jpeg",
                  upsert: true,
                });

              if (error) {
                console.error("Storage upload error:", error);
                reject(error);
                return;
              }

              const { data: publicUrlData } = supabase.storage
                .from("items-images")
                .getPublicUrl(filePath);

              resolve(publicUrlData.publicUrl);
            } catch (err) {
              reject(err);
            }
          },
          "image/jpeg",
          0.6
        );
      };
      img.onerror = (err) => reject(err);
    };
    reader.onerror = (err) => reject(err);
  });
}

const POLL_MS = 8000;
/* ---------------- 출고이력 자동 휴지통 (7일) ---------------- */
const OUT_TRASH_DAYS = 7;
const OUT_KEEP_MARKER = "MRO_KEEP_OUT"; // 휴지통에서 '복원'한 기록은 다시 자동이동하지 않음
const OUT_KIND_MARKER = "MRO_OUT_KIND:";
function getOutKind(t) {
  const m = String(t?.reason || "").match(/MRO_OUT_KIND:([^\s|]+)/);
  return m ? m[1] : "미구분";
}

function isOutTxExpired(t) {
  if (!t || t.type !== "out") return false;
  if (String(t.reason || "").includes(OUT_KEEP_MARKER)) return false;
  const d = new Date(String(t.at || "").replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return false;
  return Date.now() - d.getTime() >= OUT_TRASH_DAYS * 24 * 60 * 60 * 1000;
}
/* ---------------- Supabase 연동 useStorage Hook ---------------- */
function useStorage(key, initial) {
  const [value, setValue] = useState(initial);
  const [loaded, setLoaded] = useState(false);
  const valueRef = useRef(initial);
  useEffect(() => { valueRef.current = value; }, [value]);
  const tableName = key === "panel:items" ? "items" : "transactions";

  // items만 Supabase 1000건 제한을 피해서 전체 조회
  const fetchAllItems = useCallback(async () => {
    const PAGE_SIZE = 1000;
    const all = [];
    let from = 0;

    while (true) {
      const { data, error } = await supabase
        .from("items")
        .select("*")
        .eq("deleted", false)
        .range(from, from + PAGE_SIZE - 1);

      if (error) throw error;

      const rows = data || [];
      all.push(...rows);

      if (rows.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }

    return all;
  }, []);

  const load = useCallback(async (silent = false) => {
    try {
      if (supabase) {
        let data;
        let error;

        if (tableName === "items") {
          data = await fetchAllItems();
        } else {
          const PAGE_SIZE = 1000;
          const all = [];
          let from = 0;
          while (true) {
            const { data: rows, error: pageError } = await supabase
              .from(tableName)
              .select("*")
              .eq("deleted", false)
              .order("at", { ascending: false })
              .order("id", { ascending: false })
              .range(from, from + PAGE_SIZE - 1);
            if (pageError) { error = pageError; break; }
            all.push(...(rows || []));
            if (!rows || rows.length < PAGE_SIZE) break;
            from += PAGE_SIZE;
          }
          data = all;
        }

        if (!error && data) {
          if (tableName === "transactions") {
            setValue(data);
            try { localStorage.setItem(key, JSON.stringify(data)); } catch {}
          } else {
            // 기존 화면 순서 유지 + 서버의 전체 자재를 사용
            const cached = (() => {
              try {
                const raw = localStorage.getItem(key);
                return raw ? JSON.parse(raw) : [];
              } catch { return []; }
            })();

            const previous = Array.isArray(cached) && cached.length ? cached : [];
            const byCode = new Map((data || []).map(item => [String(item.code), item]));
            const ordered = [];
            const seen = new Set();

            previous.forEach(item => {
              const code = String(item?.code || "");
              if (code && byCode.has(code)) {
                ordered.push(byCode.get(code));
                seen.add(code);
              }
            });

            (data || []).forEach(item => {
              const code = String(item?.code || "");
              if (!seen.has(code)) ordered.push(item);
            });

            setValue(ordered);

            // 1만 건 이상은 localStorage 용량 초과 가능성이 있으므로
            // 실패해도 화면/자재 기능에는 영향을 주지 않게 처리
            try {
              localStorage.setItem(key, JSON.stringify(ordered));
            } catch (storageError) {
              console.warn("자재 로컬 캐시 저장 생략:", storageError);
            }
          }

          if (!silent) setLoaded(true);
          return;
        }
      }

      const res = localStorage.getItem(key);
      if (res !== null) {
        setValue(JSON.parse(res));
      }
    } catch (e) {
      console.error("Storage load error:", e);
    } finally {
      if (!silent) setLoaded(true);
    }
  }, [key, tableName, fetchAllItems]);

  useEffect(() => {
    load();

    // 1만 건 이상의 자재를 8초마다 전체 재조회하면 화면이 지속적으로 버벅이므로
    // items는 최초 로드 + 기존 reloadItems() 호출 시에만 새로 불러옵니다.
    if (tableName === "items") return undefined;

    const t = setInterval(() => load(true), POLL_MS);
    return () => clearInterval(t);
  }, [load, tableName]);

  const save = useCallback(async (next) => {
    const prevValue = valueRef.current;
    valueRef.current = next;
    setValue(next);

    try {
      try { localStorage.setItem(key, JSON.stringify(next)); } catch {}

      if (supabase) {
        if (tableName === "items") {
          // 바뀐 자재의 바뀐 칸만 저장 (다른 사람이 바꾼 재고를 덮어쓰지 않도록)
          const prevMap = new Map((prevValue || []).map((i) => [String(i.code), i]));
          const inserts = [];
          const updates = [];
          next.forEach((item) => {
            const old = prevMap.get(String(item.code));
            if (!old) { inserts.push(item); return; }
            const patch = {};
            Object.keys(item).forEach((k) => {
              if (JSON.stringify(item[k]) !== JSON.stringify(old[k])) patch[k] = item[k];
            });
            if (Object.keys(patch).length > 0) updates.push({ code: item.code, patch });
          });

          const CHUNK_SIZE = 500;
          for (let i = 0; i < inserts.length; i += CHUNK_SIZE) {
            const { error } = await supabase
              .from("items")
              .upsert(inserts.slice(i, i + CHUNK_SIZE), { onConflict: "code" });
            if (error) throw error;
          }
          for (let i = 0; i < updates.length; i += 20) {
            const results = await Promise.all(
              updates.slice(i, i + 20).map((u) => supabase.from("items").update(u.patch).eq("code", u.code))
            );
            const failed = results.find((r) => r.error);
            if (failed) throw failed.error;
          }
        } else if (tableName === "transactions") {
          // 기존 거래 저장 방식 유지
          const { error } = await supabase
            .from("transactions")
            .upsert(next, { onConflict: "id" });

          if (error) throw error;
        }
      }
    } catch (e) {
      console.error("Storage save error:", e);
      throw e;
    }
  }, [key, tableName]);

  return [value, save, loaded, load];
}

/* ---------------- 긴급자재발주요청 Hook ---------------- */
const URGENT_REQUESTS_CACHE_KEY = "panel:urgentRequests";

function useUrgentRequests() {
  const [requests, setRequests] = useState([]);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (silent = false) => {
    try {
      if (supabase) {
        const { data, error } = await supabase
          .from("urgent_requests")
          .select("*")
          .order("created_at", { ascending: false });
        if (!error && data) {
          setRequests(data);
          localStorage.setItem(URGENT_REQUESTS_CACHE_KEY, JSON.stringify(data));
          if (!silent) setLoaded(true);
          return;
        }
      }
      const cached = localStorage.getItem(URGENT_REQUESTS_CACHE_KEY);
      if (cached) setRequests(JSON.parse(cached));
    } catch (e) {
      console.error("Urgent requests load error:", e);
    } finally {
      if (!silent) setLoaded(true);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(() => load(true), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const addRequest = useCallback(async ({ itemCode, itemName, requester, shipNo, project, note }) => {
    const newReq = {
      id: uid("URG"),
      item_code: itemCode,
      item_name: itemName,
      requester: requester || "미입력",
      ship_no: shipNo || "",
      project: project || "",
      note: note || "",
      status: "pending",
      created_at: new Date().toISOString(),
      resolved_at: null,
    };

    try {
      if (supabase) {
        const { error } = await supabase.from("urgent_requests").insert(newReq);
        if (error) {
          console.error("Supabase insert error:", error);
          throw error;
        }
      }

      setRequests((prev) => {
        const next = [newReq, ...prev];
        localStorage.setItem(URGENT_REQUESTS_CACHE_KEY, JSON.stringify(next));
        return next;
      });
    } catch (e) {
      console.error("Urgent request save error:", e);
      alert("긴급 발주 저장 중 오류가 발생했습니다. Supabase 테이블 컬럼(ship_no, project)을 확인해 주세요.");
    }
    return newReq;
  }, []);

  const resolveRequest = useCallback(async (id) => {
    const resolvedAt = new Date().toISOString();
    setRequests((prev) => {
      const next = prev.map((r) => (r.id === id ? { ...r, status: "resolved", resolved_at: resolvedAt } : r));
      localStorage.setItem(URGENT_REQUESTS_CACHE_KEY, JSON.stringify(next));
      return next;
    });
    try {
      if (supabase) {
        await supabase.from("urgent_requests").update({ status: "resolved", resolved_at: resolvedAt }).eq("id", id);
      }
    } catch (e) {
      console.error("Urgent request resolve error:", e);
    }
  }, []);

  return { requests, loaded, addRequest, resolveRequest, reload: load };
}
const OUT_FORM_SETTINGS_ROW_ID = 1;
const DEFAULT_OUT_FORM_SETTINGS = {
  ships: [],
  projects: ["MSBD/LVSB", "GSP", "DIST", "LGSP", "TEST", "BCD", "선박기타"],
  processes: ["배전반 결선", "배전반 조립", "배전반 어렌지", "A/S"],
  workers: ["울산에이원", "부산에이원", "본사에이원", "수림기전", "생산팀"],
};
const OUT_FORM_SETTINGS_CACHE_KEY = "panel:outFormSettings";

/* ---------------- 즐겨찾기 자재 (기기 로컬 전용, 서버 미동기화) ---------------- */
const FAVORITE_ITEMS_KEY = "panel:favoriteItemCodes";
const FAVORITE_ITEMS_LIMIT = 15;

function readFavoriteCodes() {
  try {
    const raw = localStorage.getItem(FAVORITE_ITEMS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function useFavoriteItems(notify) {
  const [favoriteCodes, setFavoriteCodes] = useState(readFavoriteCodes);

  const isFavorite = useCallback((code) => favoriteCodes.includes(String(code).trim()), [favoriteCodes]);

  const toggleFavorite = useCallback((code) => {
    const cleanCode = String(code).trim();
    setFavoriteCodes((prev) => {
      const exists = prev.includes(cleanCode);
      let next;
      if (exists) {
        next = prev.filter((c) => c !== cleanCode);
      } else {
        if (prev.length >= FAVORITE_ITEMS_LIMIT) {
          if (notify) notify(`즐겨찾기는 최대 ${FAVORITE_ITEMS_LIMIT}개까지 등록할 수 있어요.`, "err");
          return prev;
        }
        next = [...prev, cleanCode];
      }
      try { localStorage.setItem(FAVORITE_ITEMS_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  }, [notify]);

  return { favoriteCodes, isFavorite, toggleFavorite };
}

/* ---------------- PC 사이드바 메뉴 숨김 관리 (Supabase 동기화 · 모든 기기 공통) ---------------- */
const NAV_VISIBILITY_ROW_ID = 1;
const NAV_VISIBILITY_CACHE_KEY = "panel:hiddenNavIds";

function useNavVisibility() {
  const [hiddenNavIds, setHiddenNavIds] = useState(() => {
    try {
      const raw = localStorage.getItem(NAV_VISIBILITY_CACHE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  const load = useCallback(async (silent = false) => {
    try {
      if (supabase) {
        const { data, error } = await supabase
          .from("nav_visibility_settings")
          .select("*")
          .eq("id", NAV_VISIBILITY_ROW_ID)
          .maybeSingle();
        if (!error && data) {
          const next = Array.isArray(data.hidden_ids) ? data.hidden_ids : [];
          setHiddenNavIds(next);
          try { localStorage.setItem(NAV_VISIBILITY_CACHE_KEY, JSON.stringify(next)); } catch {}
          return;
        }
      }
      const cached = localStorage.getItem(NAV_VISIBILITY_CACHE_KEY);
      if (cached) setHiddenNavIds(JSON.parse(cached));
    } catch (e) {
      console.error("사이드바 메뉴 설정 로드 오류:", e);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(() => load(true), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const toggleHiddenNav = useCallback((id) => {
    setHiddenNavIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try { localStorage.setItem(NAV_VISIBILITY_CACHE_KEY, JSON.stringify(next)); } catch {}
      (async () => {
        try {
          if (supabase) {
            await supabase
              .from("nav_visibility_settings")
              .upsert({ id: NAV_VISIBILITY_ROW_ID, hidden_ids: next }, { onConflict: "id" });
          }
        } catch (e) {
          console.error("사이드바 메뉴 설정 저장 오류:", e);
        }
      })();
      return next;
    });
  }, []);

  return { hiddenNavIds, toggleHiddenNav };
}

/* ---------------- 불출정보 입력 방식 (공유 목록 / 내 최근기록) ---------------- */
const OUT_INPUT_MODE_KEY = "panel:outInputMode"; // "shared" | "local"
const OUT_LOCAL_HISTORY_KEY = "panel:outLocalHistory";
const OUT_LOCAL_HISTORY_LIMIT = 20;

/* ---------------- 출고이력: 내가 등록한 목록용 로컬 ID ----------------
   실제 출고 데이터는 기존처럼 Supabase에서 공유합니다.
   이 기기에서 직접 등록한 출고 TX의 ID만 로컬에 기억하여
   출고/반납 화면의 "내 목록" 필터에서 빠르게 찾을 수 있게 합니다.
----------------------------------------------------------------------- */
const OUT_MY_TX_IDS_KEY = "panel:myOutTxIds";
const OUT_MY_TX_IDS_LIMIT = 5000;

function readMyOutTxIds() {
  try {
    const raw = localStorage.getItem(OUT_MY_TX_IDS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function rememberMyOutTxId(id) {
  const clean = String(id || "").trim();
  if (!clean) return;
  try {
    const prev = readMyOutTxIds().filter((x) => x !== clean);
    localStorage.setItem(
      OUT_MY_TX_IDS_KEY,
      JSON.stringify([clean, ...prev].slice(0, OUT_MY_TX_IDS_LIMIT))
    );
  } catch {}
}

function readOutLocalHistory() {
  try {
    const raw = localStorage.getItem(OUT_LOCAL_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      ship: Array.isArray(parsed.ship) ? parsed.ship : [],
      project: Array.isArray(parsed.project) ? parsed.project : [],
      process: Array.isArray(parsed.process) ? parsed.process : [],
      worker: Array.isArray(parsed.worker) ? parsed.worker : [],
    };
  } catch {
    return { ship: [], project: [], process: [], worker: [] };
  }
}

function useOutLocalHistory() {
  const [history, setHistory] = useState(readOutLocalHistory);

  const addToHistory = useCallback((field, value) => {
    const clean = String(value || "").trim();
    if (!clean) return;
    setHistory((prev) => {
      const list = prev[field] || [];
      const next = [clean, ...list.filter((v) => v !== clean)].slice(0, OUT_LOCAL_HISTORY_LIMIT);
      const nextAll = { ...prev, [field]: next };
      try { localStorage.setItem(OUT_LOCAL_HISTORY_KEY, JSON.stringify(nextAll)); } catch {}
      return nextAll;
    });
  }, []);

  // 불출자 목록에서 삭제된 이름은 '최근기록'에서도 걸러냄 (삭제한 이름이 다시 나타나지 않게)
  const cachedSettingsRaw = (() => {
    try { return localStorage.getItem(OUT_FORM_SETTINGS_CACHE_KEY) || ""; } catch { return ""; }
  })();
  const filteredHistory = useMemo(() => {
    let registered = [];
    try { registered = JSON.parse(cachedSettingsRaw || "null")?.workers || []; } catch {}
    if (!Array.isArray(registered) || registered.length === 0) return { ...history, workerAll: history.worker || [] };
    const recentWorkers = (history.worker || []).filter((w) => registered.includes(w));
    return {
      ...history,
      worker: recentWorkers, // 자동 채움용: 최근에 쓴 등록된 이름만
      workerAll: [...recentWorkers, ...registered.filter((w) => !recentWorkers.includes(w))], // 선택 목록용: 최근 사용자 먼저 + 나머지 등록 이름
    };
  }, [history, cachedSettingsRaw]);

  return { history: filteredHistory, addToHistory };
}
function useOutFormSettings() {
  const [settings, setSettings] = useState(DEFAULT_OUT_FORM_SETTINGS);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (silent = false) => {
    try {
      if (supabase) {
        const { data, error } = await supabase
          .from("out_form_settings")
          .select("*")
          .eq("id", OUT_FORM_SETTINGS_ROW_ID)
          .maybeSingle();
        if (!error && data) {
          const next = {
            ships: Array.isArray(data.ships) ? data.ships : DEFAULT_OUT_FORM_SETTINGS.ships,
            projects: Array.isArray(data.projects) && data.projects.length ? data.projects : DEFAULT_OUT_FORM_SETTINGS.projects,
            processes: Array.isArray(data.processes) && data.processes.length ? data.processes : DEFAULT_OUT_FORM_SETTINGS.processes,
            workers: Array.isArray(data.workers) && data.workers.length ? data.workers : DEFAULT_OUT_FORM_SETTINGS.workers,
          };
          setSettings(next);
          localStorage.setItem(OUT_FORM_SETTINGS_CACHE_KEY, JSON.stringify(next));
          if (!silent) setLoaded(true);
          return;
        }
      }
      const cached = localStorage.getItem(OUT_FORM_SETTINGS_CACHE_KEY);
      if (cached) setSettings(JSON.parse(cached));
    } catch (e) {
      console.error("Out form settings load error:", e);
    }  finally {
      if (!silent) setLoaded(true);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(() => load(true), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const saveCategory = useCallback(async (category, nextList) => {
    setSettings((prev) => {
      const next = { ...prev, [category]: nextList };
      localStorage.setItem(OUT_FORM_SETTINGS_CACHE_KEY, JSON.stringify(next));
      return next;
    });
    try {
      if (supabase) {
        const { error } = await supabase
          .from("out_form_settings")
          .upsert({ id: OUT_FORM_SETTINGS_ROW_ID, [category]: nextList }, { onConflict: "id" });
        if (error) throw error;
      }
    } catch (e) {
      console.error("Out form settings save error:", e);
      alert("목록 저장에 실패했습니다. 다른 기기에는 반영되지 않았을 수 있어요. (Supabase 권한/연결을 확인해 주세요)");
    }
  }, []);

  return [settings, saveCategory, loaded];
}
const OCR_USAGE_CACHE_KEY = "panel:ocrUsageLogs";

function useOcrUsageStats() {
  const [logs, setLogs] = useState([]);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (silent = false) => {
    try {
      if (supabase) {
        // 최근 90일치만 가져와서 집계 (전체를 다 불러오지 않도록)
        const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
        const { data, error } = await supabase
          .from("ocr_usage_logs")
          .select("id, success, created_at")
          .gte("created_at", since)
          .order("created_at", { ascending: false });
        if (!error && data) {
          setLogs(data);
          try { localStorage.setItem(OCR_USAGE_CACHE_KEY, JSON.stringify(data)); } catch {}
          if (!silent) setLoaded(true);
          return;
        }
      }
      const cached = localStorage.getItem(OCR_USAGE_CACHE_KEY);
      if (cached) setLogs(JSON.parse(cached));
    } catch (e) {
      console.error("OCR 사용량 로드 오류:", e);
    } finally {
      if (!silent) setLoaded(true);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(() => load(true), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const addUsage = useCallback(async (success) => {
    const entry = { id: uid("OCRLOG"), success, created_at: new Date().toISOString() };
    // 낙관적 업데이트: 내 화면엔 바로 반영, 다른 사람 화면은 다음 폴링 때 반영됩니다.
    setLogs((prev) => {
      const next = [entry, ...prev];
      try { localStorage.setItem(OCR_USAGE_CACHE_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
    try {
      if (supabase) {
        const { error } = await supabase.from("ocr_usage_logs").insert(entry);
        if (error) console.error("OCR 사용량 저장 오류:", error);
      }
    } catch (e) {
      console.error("OCR 사용량 저장 오류:", e);
    }
  }, []);

  const stats = useMemo(() => {
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    const monthStr = now.toISOString().slice(0, 7);
    let today = 0, month = 0, total = 0, success = 0, failed = 0;
    logs.forEach((l) => {
      total += 1;
      if (l.success) success += 1; else failed += 1;
      const d = String(l.created_at || "");
      if (d.slice(0, 10) === todayStr) today += 1;
      if (d.slice(0, 7) === monthStr) month += 1;
    });
    return { today, month, total, success, failed };
  }, [logs]);

  return { stats, addUsage, loaded };
}

function statusOf(item) {
  const safety = Number(item.safety) || 0;
  const stock = Number(item.stock) || 0;
  if (stock < safety * 0.2) return "danger";
  if (stock < safety * 0.5) return "warn";
  return "ok";
}

/* ---------------- 원자재 / 부자재 구분 (자재코드 접두사 기준) ---------------- */
/* 원자재: 코드가 "1"로 시작 (예: 1-CG-M20-BR) / 부자재: 코드가 "2"로 시작 (예: 2-CG-M20-BR) */
function getMaterialType(code) {
  const c = String(code || "").trim();
  if (c.startsWith("1")) return "raw";
  if (c.startsWith("2")) return "sub";
  if (c.startsWith("4")) return "consumable";
  return "etc";
}
const MATERIAL_TYPE_META = {
  raw: { label: "원자재", color: "#38BDF8" },
  sub: { label: "부자재", color: "#A78BFA" },
  consumable: { label: "소모자재", color: "#FBBF24" },
  etc: { label: "미분류", color: "#7F97AC" },
};
function isRawMaterial(code) {
  return getMaterialType(code) === "raw";
}

const STATUS_META = {
  ok: { label: "정상", color: "#35D08C" },
  warn: { label: "주의", color: "#F5A623" },
  danger: { label: "부족", color: "#EF5350" },
};

function Led({ status, size = 10 }) {
  const c = STATUS_META[status]?.color || "#35D08C";
  return (
    <span
      style={{
        display: "inline-block", width: size, height: size, borderRadius: "50%",
        background: c, boxShadow: `0 0 6px 1px ${c}99`, flexShrink: 0,
      }}
    />
  );
}

const Card = React.forwardRef(function Card({ children, style, className = "", onClick, neon, ...rest }, ref) {
  const neonStyle = neon
    ? { borderTop: `2px solid ${neon}AA` }
    : null;
  return (
    <div
      ref={ref}
      className={className}
      onClick={onClick}
      {...rest}
      style={{
        background: "var(--bg-card-grad)",
        border: "1px solid var(--border-card)",
        borderRadius: "var(--card-radius, 12px)",
        boxShadow: "var(--card-shadow, none)",
        transition: "var(--card-transition, none)",
        ...neonStyle,
        ...style,
      }}
    >
      {children}
    </div>
  );
});

function SectionLabel({ children }) {
  return (
    <div style={{
      fontSize: 13.5, fontWeight: 700, color: "var(--text-secondary)",
      marginBottom: 12, display: "flex", alignItems: "center", gap: 8,
    }}>
      <span style={{ width: 3, height: 14, borderRadius: 2, background: "#3B82F6", display: "inline-block" }} />
      {children}
    </div>
  );
}

function Btn({ children, onClick, variant = "primary", style, disabled, type = "button" }) {
  const variants = {
    primary: { background: "var(--btn-primary-bg, #F5A623)", color: "var(--btn-primary-text, #0A1622)", border: "1px solid var(--btn-primary-border, #F5A623)" },
    ghost: { background: "transparent", color: "var(--text-secondary)", border: "1px solid var(--border-subtle)" },
    danger: { background: "transparent", color: "#EF5350", border: "1px solid #4A2A2A" },
    subtle: { background: "var(--bg-subtle)", color: "var(--text-secondary)", border: "1px solid var(--border-subtle)" },
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      style={{
        ...variants[variant],
        fontFamily: "'IBM Plex Mono', monospace",
        fontWeight: 600, fontSize: 14, padding: "12px 20px", borderRadius: 8,
        cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.45 : 1,
        display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, transition: "all .15s",
        ...style,
      }}
    >
      {children}
    </button>
  );
}

function Field({ label, children }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6, fontFamily: "Inter, sans-serif" }}>
      <span style={{ fontSize: 13, color: "var(--text-tertiary)", fontWeight: 600 }}>{label}</span>
      {children}
    </label>
  );
}

/* ---------------- 전체 입고/출고 상세 기록 모달 ---------------- */
function TxHistoryModal({
  type,
  txs,
  returnTxs = [],
  onClose,
  showDeleted = false,
  onDeleteTransactions
}) {
  const [selectedIds, setSelectedIds] = useState([]);
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const isOut = type === "out";
  const isReturn = type === "return";

  const list = useMemo(() => {
    const filtered = (txs || []).filter((t) => t.type === type && (showDeleted || t.deleted !== true));
    const q = search.trim().toLowerCase();
    const searched = q
      ? filtered.filter((t) =>
          String(t.itemName || "").toLowerCase().includes(q) ||
          String(t.itemCode || "").toLowerCase().includes(q) ||
          String(t.worker || "").toLowerCase().includes(q) ||
          String(t.shipNo || "").toLowerCase().includes(q)
        )
      : filtered;
    const dated = searched.filter((t) => {
      const day = String(t.at || "").slice(0, 10);
      if (dateFrom && day < dateFrom) return false;
      if (dateTo && day > dateTo) return false;
      return true;
    });
    return [...dated].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }, [txs, type, search, showDeleted, dateFrom, dateTo]);

  const totalQty = useMemo(() => list.reduce((s, t) => s + (Number(t.qty) || 0), 0), [list]);

  const exportCSV = () => {
  // 누적출고 엑셀일 때만 출고 + 반납을 함께 내보냅니다.
  let exportList = list;

  if (isOut) {
    const q = search.trim().toLowerCase();

    const returns = (returnTxs || [])
      .filter((t) => t.type === "return" && t.deleted !== true)
      .filter((t) => {
        if (!q) return true;

        return (
          String(t.itemName || "").toLowerCase().includes(q) ||
          String(t.itemCode || "").toLowerCase().includes(q) ||
          String(t.worker || "").toLowerCase().includes(q) ||
          String(t.shipNo || "").toLowerCase().includes(q)
        );
      })
      .filter((t) => {
        const day = String(t.at || "").slice(0, 10);

        if (dateFrom && day < dateFrom) return false;
        if (dateTo && day > dateTo) return false;

        return true;
      });

    exportList = [...list, ...returns].sort((a, b) =>
      String(b.at || "").localeCompare(String(a.at || ""))
    );
  }

  if (exportList.length === 0) {
    alert("다운로드할 기록이 없습니다.");
    return;
  }

  const headers = isOut
    ? ["날짜,구분,자재명,코드,수량,단위,호선,프로젝트,담당자\n"]
    : ["날짜,자재명,코드,수량,단위,담당자\n"];

  const rows = exportList.map((t) => {
    if (isOut) {
      const isReturnRow = t.type === "return";

      return `"${csvSafe(t.at)}","${isReturnRow ? "반납" : csvSafe(getOutKind(t))}","${csvSafe(t.itemName)}","${csvSafe(t.itemCode)}",${Number(t.qty) || 0},"${csvSafe(t.unit)}","${csvSafe(t.shipNo)}","${csvSafe(t.project)}","${csvSafe(t.worker)}"\n`;
    }

    return `"${csvSafe(t.at)}","${csvSafe(t.itemName)}","${csvSafe(t.itemCode)}",${Number(t.qty) || 0},"${csvSafe(t.unit)}","${csvSafe(t.worker)}"\n`;
  });

  const blob = new Blob(
    ["\uFEFF" + headers + rows.join("")],
    { type: "text/csv;charset=utf-8;" }
  );

  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);

  const range = dateFrom || dateTo
    ? `_${dateFrom || "처음"}~${dateTo || "오늘"}`
    : `_${nowStr().split(" ")[0]}`;

  link.download = `MRO_${isOut ? "출고_반납" : "입고"}기록${range}.csv`;
  link.click();

  setTimeout(() => {
    URL.revokeObjectURL(link.href);
  }, 1000);
};

  const visibleRows = list;
  const allChecked = visibleRows.length > 0 && visibleRows.every((t) => selectedIds.includes(t.id));
  const deleteSelected = async () => {
    if (!selectedIds.length) return;
    if (!window.confirm(`선택한 ${selectedIds.length}건의 ${type === "in" ? "입고" : "출고"} 기록만 삭제할까요?\n자재마스터, QR, 자재코드, 현재고는 변경되지 않습니다.`)) return;
    try {
      await onDeleteTransactions?.(selectedIds);
      setSelectedIds([]);
      window.location.reload();
    } catch (err) {
      alert(`삭제 실패: ${err?.message || err}`);
    }
  };

  return (
    <div
      onClick={onClose}
      className="app-modal-overlay"
      style={{
        position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)",
        display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 12,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "96vw", maxWidth: 1500, maxHeight: "92vh", display: "flex", flexDirection: "column",
          background: "#0F2233", border: "1px solid #274460", borderRadius: 14, padding: 22,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700, color: isOut ? "#F5A623" : "#35D08C" }}>
              {isOut ? "전체 출고 상세기록" : "전체 입고 상세기록"}
            </div>
            <div style={{ fontSize: 11.5, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 2 }}>
              총 {list.length}건 · 합계 {totalQty.toLocaleString()}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button
              type="button"
              onClick={exportCSV}
              style={{
                display: "flex", alignItems: "center", gap: 6, padding: "8px 14px", borderRadius: 8,
                border: "1px solid #35D08C88", background: "#35D08C1f", color: "#35D08C",
                fontSize: 12.5, fontWeight: 700, cursor: "pointer", fontFamily: "'IBM Plex Mono', monospace",
              }}
            >
              <Download size={14} />엑셀 다운로드
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="닫기"
              style={{
                background: "none", border: "none", cursor: "pointer", color: "#7F97AC",
                display: "flex", alignItems: "center", justifyContent: "center", padding: 6,
              }}
            >
              <X size={20} />
            </button>
          </div>
        </div>

        <input
          style={{ ...inputStyle, marginBottom: 12 }}
          placeholder="자재명, 코드, 담당자, 호선으로 검색"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, color: "#7F97AC" }}>기간</span>
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} style={{ ...inputStyle, width: 150, padding: "7px 10px" }} />
          <span style={{ color: "#7F97AC" }}>~</span>
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} style={{ ...inputStyle, width: 150, padding: "7px 10px" }} />
          {(dateFrom || dateTo) && (
            <button type="button" onClick={() => { setDateFrom(""); setDateTo(""); }}
              style={{ padding: "7px 12px", borderRadius: 7, border: "1px solid #274460", background: "#0B1C2C", color: "#9FB4C7", cursor: "pointer", fontSize: 12 }}>
              기간 초기화
            </button>
          )}
        </div>

        <div style={{ flex: 1, overflowY: "auto", border: "1px solid #1F3B54", borderRadius: 8 }}>
          {list.length === 0 ? (
            <EmptyState icon={isOut ? ArrowUpFromLine : ArrowDownToLine} text="해당하는 기록이 없습니다." color="#5E86A3" />
          ) : (
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 10, padding: "0 4px", flexWrap: "wrap" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={(e) => setSelectedIds(e.target.checked ? visibleRows.map((t) => t.id) : [])}
                  />
                  전체선택
                </label>
                <button
                  type="button"
                  onClick={deleteSelected}
                  disabled={!selectedIds.length}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 7,
                    border: `1px solid ${selectedIds.length ? "#EF5350" : "#274460"}`,
                    background: selectedIds.length ? "#3A1C1C" : "#1a2632",
                    color: selectedIds.length ? "#EF5350" : "#5E86A3",
                    cursor: selectedIds.length ? "pointer" : "not-allowed",
                    fontWeight: 700,
                  }}
                >
                  선택삭제 {selectedIds.length ? `(${selectedIds.length})` : ""}
                </button>
              </div>

              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, tableLayout: "auto" }}>
              <thead>
                <tr style={{ position: "sticky", top: 0, background: "#0B1C2C" }}>
                  <th style={{ ...thStyle, width: 36 }}></th>
                  <th style={thStyle}>날짜</th>
                  <th style={thStyle}>자재명</th>
                  <th style={thStyle}>코드</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>수량</th>
                  {isOut ? (
                    <>
                      <th style={thStyle}>호선</th>
                      <th style={thStyle}>프로젝트</th>
                      <th style={thStyle}>불출자</th>
                      <th style={thStyle}>구분</th>
                    </>
                  ) : (
                    <th style={thStyle}>담당자</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {list.map((t) => (
                  <tr key={t.id} style={{ borderTop: "1px solid #14283A" }}>
                    <td style={tdStyle}>
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(t.id)}
                        onChange={() => setSelectedIds((prev) =>
                          prev.includes(t.id)
                            ? prev.filter((id) => id !== t.id)
                            : [...prev, t.id]
                        )}
                      />
                    </td>
                    <td style={{ ...tdStyle, color: "#7F97AC", fontFamily: "IBM Plex Mono", fontSize: 11 }}>{String(t.at || "").replace("T", " ").slice(0, 16)}</td>
                    <td style={{ ...tdStyle, color: "#38BDF8", fontWeight: 600 }}>{t.itemName}</td>
                    <td style={{ ...tdStyle, color: "#7F97AC", fontFamily: "IBM Plex Mono", fontSize: 11 }}>{t.itemCode}</td>
                    <td style={{ ...tdStyle, textAlign: "right", fontFamily: "IBM Plex Mono", fontWeight: 700, color: isOut ? "#F5A623" : "#35D08C" }}>
                      {t.qty} {t.unit}
                    </td>
                    {isOut ? (
                      <>
                        <td style={{ ...tdStyle, color: "#9FB4C7" }}>{t.shipNo || "-"}</td>
                        <td style={{ ...tdStyle, color: "#9FB4C7" }}>{t.project || "-"}</td>
                        <td style={{ ...tdStyle, color: "#9FB4C7" }}>{t.worker || "-"}</td>
                        <td style={{ ...tdStyle, fontWeight: 700, color: getOutKind(t) === "정발주" ? "#F5A623" : getOutKind(t) === "추가건" ? "#38BDF8" : "#5E86A3" }}>{getOutKind(t)}</td>
                      </>
                    ) : (
                      <td style={{ ...tdStyle, color: "#9FB4C7" }}>{t.worker || "-"}</td>
                    )}
                  </tr>
                ))}
              </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
const thStyle = { textAlign: "left", padding: "8px 10px", color: "#5E86A3", fontSize: 10.5, fontWeight: 700, whiteSpace: "nowrap" };
const tdStyle = { padding: "8px 10px", whiteSpace: "nowrap" };

const inputStyle = {
  background: "var(--bg-input)", border: "1px solid var(--border-input)", borderRadius: 8, color: "var(--text-primary)",
  padding: "12px 14px", fontSize: 14, fontFamily: "'IBM Plex Mono', monospace", outline: "none", width: "100%",
};

/* ---------------- 동시사용 재고 원자적 처리 ---------------- */
async function applyStockTransactionsAtomic(operations) {
  if (!supabase) throw new Error("Supabase가 연결되어 있지 않습니다.");
  // 사용금지 품목 확인: 새로 등록하는 입고 · 불출 · 차용만 막고, 취소/원복/반납은 허용
  const BLOCK_TX_TYPES = ["in", "out", "borrow", "inventory_out"];
  const checkCodes = Array.from(new Set(
    (operations || [])
      .filter((op) => op && op.tx && BLOCK_TX_TYPES.includes(op.tx.type))
      .map((op) => String(op.code))
  ));
  if (checkCodes.length) {
    const { data: blockedRows, error: blockErr } = await supabase
      .from("items")
      .select("code, name")
      .in("code", checkCodes)
      .eq("blocked", true);
    if (blockErr) {
      console.warn("사용금지 확인 실패(blocked 열이 없을 수 있습니다):", blockErr);
    } else if (blockedRows && blockedRows.length) {
      throw new Error(
        `사용금지 품목입니다: ${blockedRows.map((r) => `[${r.code}] ${r.name}`).join(", ")}\n` +
        `자재마스터에서 '사용금지'를 해제한 뒤 사용해주세요.`
      );
    }
  }
  const { data, error } = await supabase.rpc("mro_apply_stock_transactions", {
    p_operations: operations,
  });
  if (error) throw error;
  return data;
}

/* ---------------- 긴급 발주 요청 버튼 + 모달 ---------------- */
const LAST_REQUESTER_KEY = "panel:lastRequester";

function UrgentRequestButton({ item, requests, addRequest, notify, size = "normal" }) {
  const [open, setOpen] = useState(false);
  const [requester, setRequester] = useState("");
  const [shipNo, setShipNo] = useState("");
  const [project, setProject] = useState("");
  const [requestQty, setRequestQty] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // 앱이 이미 불러온 설정을 사용 (버튼마다 서버 조회하지 않도록)
  const outFormSettings = useMemo(() => {
    try { return JSON.parse(localStorage.getItem(OUT_FORM_SETTINGS_CACHE_KEY) || "null") || DEFAULT_OUT_FORM_SETTINGS; }
    catch { return DEFAULT_OUT_FORM_SETTINGS; }
  }, [open]);
  const shipOptions = outFormSettings?.ships || [];
  const projectOptions = outFormSettings?.projects || [];
  const workerOptions = outFormSettings?.workers || [];



  const existingPending = useMemo(() => {
    return (requests || []).find(
      (r) => r.status === "pending" && String(r.item_code).trim() === String(item.code).trim()
    );
  }, [requests, item.code]);

  const handleShipNoChange = (val) => {
    let clean = val.trim();
    if (/^\d+$/.test(clean)) {
      clean = `H${clean}`;
    }
    setShipNo(clean);
  };

  const submit = async () => {
    const trimmedRequester = requester.trim();
    if (!trimmedRequester) { notify("요청자를 선택해주세요.", "err"); return; }
    if (workerOptions.length > 0 && !workerOptions.includes(trimmedRequester)) {
      notify("등록되지 않은 요청자입니다. 저장된 목록에서만 선택할 수 있어요.", "err");
      return;
    }

    // [설정된 호선만 작성 가능하도록 검증]
    const trimmedShip = shipNo.trim();
    if (!trimmedShip) {
      notify("호선을 입력해주세요.", "err");
      return;
    }
    if (shipOptions.length > 0 && !shipOptions.includes(trimmedShip)) {
      notify("등록되지 않은 호선입니다. 저장된 호선만 입력할 수 있어요.", "err");
      return;
    }

    const trimmedProject = project.trim();
    if (projectOptions.length > 0 && !projectOptions.includes(trimmedProject)) {
      notify("등록되지 않은 프로젝트입니다. 저장된 프로젝트만 선택할 수 있어요.", "err");
      return;
    }

    setSubmitting(true);
    await addRequest({
      itemCode: item.code,
      itemName: item.name,
      requester: trimmedRequester,
      shipNo: shipNo.trim(),
      project: trimmedProject,
      note: requestQty.trim() ? `요청수량: ${requestQty.trim()}${item.unit || ""}` : ""
    });

    setSubmitting(false);
    setOpen(false);
    setRequestQty("");
    notify(`🚨 ${item.name} 긴급 발주 요청을 보냈습니다.`, "ok");
  };

  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        style={{
          display: "flex", alignItems: "center", gap: 4, flexShrink: 0,
          padding: size === "small" ? "5px 9px" : "7px 12px",
          borderRadius: 7, border: "1px solid #EF535066", background: "#EF535018",
          color: "#FF6B6B", fontSize: size === "small" ? 10.5 : 11.5, fontWeight: 700,
          fontFamily: "'IBM Plex Mono', monospace", cursor: "pointer", whiteSpace: "nowrap",
        }}
      >
        <AlertTriangle size={size === "small" ? 11 : 13} />긴급요청
      </button>

      {open && (
        <div
          onClick={(e) => { e.stopPropagation(); setOpen(false); }}
          className="app-modal-overlay"
          style={{
            position: "fixed", inset: 0, background: "rgba(6,14,22,0.72)",
            display: "flex", alignItems: "center", justifyContent: "center", zIndex: 200, padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%", maxWidth: 380, background: "#0F2233", border: "1px solid #EF535055",
              borderRadius: 14, padding: 20,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
              <AlertTriangle size={18} color="#FF6B6B" />
              <span style={{ fontSize: 15, fontWeight: 700, color: "#FF6B6B" }}>긴급 자재 발주 요청</span>
            </div>
            <div style={{ fontSize: 13, color: "#C9DAE8", marginBottom: 4 }}>{item.name}</div>
            <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginBottom: 14 }}>
              코드: {item.code} · 현재고 {item.stock}{item.unit}
            </div>

            {existingPending && (
              <div style={{
                fontSize: 11.5, color: "#F5A623", background: "#F5A62318", border: "1px solid #F5A62344",
                borderRadius: 8, padding: "8px 10px", marginBottom: 12,
              }}>
                ⚠ {existingPending.requester}님이 {timeAgoStr(existingPending.created_at)} 이미 요청했어요. 그래도 추가로 요청할 수 있어요.
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
              <Field label="요청자 선택/작성 (등록된 불출자만 가능)">
                <AutocompleteInput
                  value={requester}
                  onChange={setRequester}
                  options={workerOptions}
                  placeholder="요청자 검색 후 목록에서 선택"
                />
              </Field>
              <Field label="호선 선택/작성 (등록된 호선만 가능)">
                <AutocompleteInput
                  value={shipNo}
                  onChange={handleShipNoChange}
                  options={shipOptions}
                  placeholder="예: H3527 (저장된 호선 선택)"
                />
              </Field>
              <Field label="프로젝트 선택/작성 (등록된 프로젝트만 가능)">
                <AutocompleteInput
                  value={project}
                  onChange={setProject}
                  options={projectOptions}
                  placeholder="프로젝트 검색 후 목록에서 선택"
                />
              </Field>
              <Field label={`요청 수량 (${item.unit || "EA"}, 선택)`}>
                <input
                  style={inputStyle}
                  type="number"
                  min="0"
                  value={requestQty}
                  onChange={(e) => setRequestQty(e.target.value)}
                  placeholder="예: 50"
                />
              </Field>
            </div>

            <div style={{ display: "flex", gap: 8 }}>
              <Btn variant="ghost" style={{ flex: 1 }} onClick={() => setOpen(false)}>취소</Btn>
              <Btn
                style={{ flex: 2, background: "#EF5350", border: "1px solid #EF5350", color: "#fff" }}
                onClick={submit}
                disabled={submitting}
              >
                <AlertTriangle size={16} />요청 보내기
              </Btn>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Select({ value, onChange, options, style }) {
  return (
    <select value={value} onChange={onChange} style={{ ...inputStyle, ...style }}>
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

function AutocompleteInput({ value, onChange, options, placeholder }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  const filtered = useMemo(() => {
    const list = options || [];
    if (!value) return list.slice(0, 30);
    const q = value.toLowerCase().trim();
    return list.filter((o) => String(o).toLowerCase().includes(q)).slice(0, 30);
  }, [options, value]);

  useEffect(() => {
    const handleOutside = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <input
        style={inputStyle}
        value={value}
        onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        placeholder={placeholder}
        autoComplete="one-time-code"
        name={`field-${Math.random().toString(36).slice(2)}`}
      />
      {open && filtered.length > 0 && (
        <div style={{
          position: "absolute", top: "100%", left: 0, right: 0, zIndex: 100,
          background: "#0F2233", border: "1px solid #274460", borderRadius: 8,
          marginTop: 4, boxShadow: "0 8px 24px rgba(0,0,0,0.5)", maxHeight: 200, overflowY: "auto",
        }}>
          {filtered.map((opt) => (
            <div
              key={opt}
              onMouseDown={(e) => { e.preventDefault(); onChange(opt); setOpen(false); }}
              style={{
                padding: "10px 12px", borderRadius: 6, cursor: "pointer", fontSize: 13,
                borderBottom: "1px solid #16293C", color: "#E7EEF5",
              }}
            >
              {opt}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
/* 검색은 가능하지만 목록에서 직접 선택해야만 값이 확정되는 드롭다운 (호선 등 기록이 지저분해지면 안 되는 항목용) */
function StrictAutocompleteInput({ value, onChange, options, placeholder }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value || "");
  const wrapRef = useRef(null);

  useEffect(() => {
    setDraft(value || "");
  }, [value]);

  const filtered = useMemo(() => {
    const list = options || [];
    if (!draft) return list.slice(0, 30);
    const q = draft.toLowerCase().trim();
    return list.filter((o) => String(o).toLowerCase().includes(q)).slice(0, 30);
  }, [options, draft]);

  useEffect(() => {
    const handleOutside = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
        setDraft(value || ""); // 목록에서 선택하지 않고 벗어나면 이전 확정값으로 되돌림
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [value]);

  const selectOption = (opt) => {
    onChange(opt);
    setDraft(opt);
    setOpen(false);
  };

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <input
        style={inputStyle}
        value={draft}
        onChange={(e) => { setDraft(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && filtered.length === 1) {
            e.preventDefault();
            selectOption(filtered[0]);
          }
        }}
        placeholder={placeholder}
        autoComplete="off"
      />
      {open && (
        <div style={{
          position: "absolute", top: "100%", left: 0, right: 0, zIndex: 100,
          background: "#0F2233", border: "1px solid #274460", borderRadius: 8,
          marginTop: 4, boxShadow: "0 8px 24px rgba(0,0,0,0.5)", maxHeight: 220, overflowY: "auto",
        }}>
          {filtered.length > 0 ? (
            filtered.map((opt) => (
              <div
                key={opt}
                onMouseDown={(e) => { e.preventDefault(); selectOption(opt); }}
                style={{
                  padding: "10px 12px", cursor: "pointer", fontSize: 13,
                  borderBottom: "1px solid #16293C", color: "#E7EEF5",
                  background: opt === value ? "#1E3A5F" : "transparent",
                }}
              >
                {opt}
              </div>
            ))
          ) : (
            <div style={{ padding: "10px 12px", fontSize: 12, color: "#5E86A3" }}>일치하는 항목이 없습니다.</div>
          )}
        </div>
      )}
    </div>
  );
}
function Toast({ toast }) {
  if (!toast) return null;
  const colors = { ok: "#35D08C", err: "#EF5350", info: "#F5A623" };
  return (
    <div className="toast-box" style={{
      position: "fixed", background: "#0F2233", border: `1px solid ${colors[toast.type] || colors.info}`,
      color: "#E7EEF5", padding: "12px 20px", borderRadius: 20, fontFamily: "'IBM Plex Mono', monospace",
      fontSize: 13, zIndex: 999, boxShadow: "0 8px 24px rgba(0,0,0,0.6)", display: "flex",
      alignItems: "center", gap: 8, animation: "riseIn .2s ease-out",
    }}>
      <Led status={toast.type === "ok" ? "ok" : toast.type === "err" ? "danger" : "warn"} size={8} />
      {toast.text}
    </div>
  );
}


/* ---------------- 실시간 대화 / 개발중 공지 + 개인 메모 ----------------
   현재는 실제 실시간 채팅을 열지 않고, 공지와 개인 메모만 제공합니다.
   추후 Supabase Realtime chat_messages로 확장할 수 있도록 화면을 독립 컴포넌트로 분리합니다.
----------------------------------------------------------------------- */
const PERSONAL_MEMO_KEY = "panel:personalMemos";

function ChatMemoView({ onClose }) {
  const [memos, setMemos] = useState(() => {
    try {
      const raw = localStorage.getItem(PERSONAL_MEMO_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [activeId, setActiveId] = useState(null);
  const [search, setSearch] = useState("");

  const persist = (next) => {
    setMemos(next);
    try { localStorage.setItem(PERSONAL_MEMO_KEY, JSON.stringify(next)); } catch {}
  };

  const addMemo = () => {
    const m = { id: uid("MEMO"), title: "", body: "", updatedAt: new Date().toISOString() };
    persist([m, ...memos]);
    setActiveId(m.id);
  };

  const updateMemo = (id, patch) => {
    persist(memos.map((m) => (m.id === id ? { ...m, ...patch, updatedAt: new Date().toISOString() } : m)));
  };

  const deleteMemo = (id) => {
    if (!window.confirm("이 메모를 삭제할까요?")) return;
    persist(memos.filter((m) => m.id !== id));
    setActiveId(null);
  };

  const active = memos.find((m) => m.id === activeId) || null;

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...memos]
      .filter((m) => !q || String(m.title).toLowerCase().includes(q) || String(m.body).toLowerCase().includes(q))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }, [memos, search]);

  return (
    <div style={{ width: "100%", maxWidth: 900, margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
          <MessageCircle size={21} color="#22D3EE" />
          <div>
            <div style={{ fontSize: 17, fontWeight: 800, color: "#E7EEF5" }}>개인 메모</div>
            <div style={{ fontSize: 11, color: "#7F97AC", marginTop: 2 }}>이 기기에만 저장됩니다</div>
          </div>
        </div>
        <Btn variant="ghost" onClick={onClose} style={{ padding: "7px 11px", fontSize: 11.5 }}>닫기</Btn>
      </div>

      {active ? (
        <Card style={{ padding: 14 }}>
          <input
            style={{ ...inputStyle, fontWeight: 700, fontSize: 15, marginBottom: 10 }}
            placeholder="제목"
            value={active.title}
            onChange={(e) => updateMemo(active.id, { title: e.target.value })}
          />
          <textarea
            style={{ ...inputStyle, minHeight: 320, resize: "vertical", lineHeight: 1.6, fontFamily: "Inter, sans-serif", fontSize: 15 }}
            placeholder="메모를 입력하세요 (자동 저장)"
            value={active.body}
            onChange={(e) => updateMemo(active.id, { body: e.target.value })}
            autoFocus
          />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 12 }}>
            <Btn variant="ghost" onClick={() => setActiveId(null)} style={{ padding: "9px 14px", fontSize: 12.5 }}>← 목록</Btn>
            <span style={{ fontSize: 10.5, color: "#5E86A3" }}>{timeAgoStr(active.updatedAt)} 저장됨</span>
            <Btn variant="danger" onClick={() => deleteMemo(active.id)} style={{ padding: "9px 14px", fontSize: 12.5 }}>
              <Trash2 size={14} />삭제
            </Btn>
          </div>
        </Card>
      ) : (
        <>
          <Card style={{ padding: 12, marginBottom: 12 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <div style={{ position: "relative", flex: 1 }}>
                <Search size={14} color="#5E86A3" style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }} />
                <input
                  style={{ ...inputStyle, paddingLeft: 34, height: 42 }}
                  placeholder="메모 검색"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <Btn onClick={addMemo} style={{ padding: "0 16px", whiteSpace: "nowrap" }}>
                <Plus size={16} />새 메모
              </Btn>
            </div>
          </Card>

          {list.length === 0 ? (
            <Card style={{ padding: 20 }}>
              <EmptyState
                icon={MessageCircle}
                text={search.trim() ? "검색 결과가 없습니다." : "메모가 없습니다. '새 메모'를 눌러 작성해보세요."}
                color="#5E86A3"
              />
            </Card>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {list.map((m) => (
                <Card key={m.id} onClick={() => setActiveId(m.id)} style={{ padding: "12px 14px", cursor: "pointer" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ fontWeight: 700, fontSize: 14, color: "#38BDF8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {m.title || "(제목 없음)"}
                    </div>
                    <span style={{ fontSize: 10.5, color: "#5E86A3", flexShrink: 0 }}>{timeAgoStr(m.updatedAt)}</span>
                  </div>
                  <div style={{ fontSize: 12, color: "#9FB4C7", marginTop: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {m.body ? m.body.replace(/\s+/g, " ") : "내용 없음"}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
/* ---------------- 새 버전 알림 (배포 감지 + 업데이트 안내) ---------------- */
const APP_BUILD_ID = typeof __BUILD_ID__ !== "undefined" ? __BUILD_ID__ : "dev";
const UPDATE_CHECK_MS = 5 * 60 * 1000; // 5분마다 확인

function useAppUpdateCheck() {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const latestRef = useRef("");
  const dismissedRef = useRef("");

  const check = useCallback(async () => {
    if (APP_BUILD_ID === "dev") return;
    try {
      const res = await fetch(`/version.json?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      const latest = String(data?.build || "");
      if (latest && latest !== APP_BUILD_ID && latest !== dismissedRef.current) {
        latestRef.current = latest;
        setUpdateAvailable(true);
      }
    } catch {
      /* 오프라인이거나 파일이 없으면 조용히 무시 */
    }
  }, []);

  useEffect(() => {
    check();
    const t = setInterval(check, UPDATE_CHECK_MS);
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVisible); // 앱을 다시 열 때도 확인
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [check]);

  const dismissUpdate = useCallback(() => {
    dismissedRef.current = latestRef.current;
    setUpdateAvailable(false);
  }, []);

  const applyUpdate = useCallback(async () => {
    try {
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update()));
      }
      if (window.caches) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch { /* 실패해도 새로고침은 진행 */ }
    window.location.reload();
  }, []);

  return { updateAvailable, dismissUpdate, applyUpdate };
}

function UpdateBanner({ show, onUpdate, onLater }) {
  if (!show) return null;
  return (
    <div style={{
      position: "fixed", top: 12, left: "50%", transform: "translateX(-50%)",
      width: "min(92vw, 520px)", zIndex: 99998, background: "#0F2233",
      border: "1px solid #38BDF8", borderRadius: 12, padding: "12px 14px",
      boxShadow: "0 10px 30px rgba(0,0,0,0.6)",
      display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
    }}>
      <div style={{ flex: "1 1 200px", minWidth: 0 }}>
        <div style={{ fontSize: 13.5, fontWeight: 800, color: "#7DD3FC" }}>🔄 새 버전이 나왔어요</div>
        <div style={{ fontSize: 11.5, color: "#9FB4C7", marginTop: 2, lineHeight: 1.45 }}>
          지금 업데이트하면 최신 기능과 수정사항이 적용돼요. 입력 중인 내용이 있다면 저장한 뒤 눌러주세요.
        </div>
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <Btn variant="ghost" onClick={onLater} style={{ padding: "8px 12px", fontSize: 12 }}>나중에</Btn>
        <Btn onClick={onUpdate} style={{ padding: "8px 14px", fontSize: 12, background: "#38BDF8", border: "1px solid #38BDF8", color: "#0A1622" }}>
          지금 업데이트
        </Btn>
      </div>
    </div>
  );
}

/* 업데이트 후 처음 열 때 한 번 보여주는 '이번에 바뀐 점' 안내
   → 알리고 싶을 때만 id와 items를 고쳐서 배포하세요 (id가 바뀌면 모두에게 다시 한 번 뜹니다) */
const RELEASE_NOTE = {
  id: "2026-10-24",
  title: "이번 업데이트 안내",
  items: [
    "호선 불출관리 메뉴가 생겼어요 (모바일 하단 '호선불출')",
    "호선별 발주목록 대비 불출 현황과 정발주 지급가능 수량을 볼 수 있어요",
    "QR 라벨에서 품목번호 칸이 빠졌어요",
    "스캔 화면의 인식 박스가 커졌어요",
  ],
};
const RELEASE_NOTE_SEEN_KEY = "panel:releaseNoteSeen";

function ReleaseNoteModal() {
  const [open, setOpen] = useState(() => {
    try { return !!RELEASE_NOTE.id && localStorage.getItem(RELEASE_NOTE_SEEN_KEY) !== RELEASE_NOTE.id; }
    catch { return false; }
  });
  if (!open) return null;

  const close = () => {
    try { localStorage.setItem(RELEASE_NOTE_SEEN_KEY, RELEASE_NOTE.id); } catch {}
    setOpen(false);
  };

  return (
    <div
      onClick={close}
      style={{
        position: "fixed", inset: 0, zIndex: 99997, background: "rgba(6,14,22,0.78)",
        display: "flex", alignItems: "center", justifyContent: "center", padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ width: "100%", maxWidth: 400, background: "#0F2233", border: "1px solid #38BDF866", borderRadius: 14, padding: 22 }}
      >
        <div style={{ fontSize: 16, fontWeight: 800, color: "#7DD3FC", marginBottom: 12 }}>🎉 {RELEASE_NOTE.title}</div>
        <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 7, color: "#E7EEF5", fontSize: 13, lineHeight: 1.5 }}>
          {RELEASE_NOTE.items.map((text, i) => <li key={i}>{text}</li>)}
        </ul>
        <Btn onClick={close} style={{ width: "100%", marginTop: 16 }}>확인</Btn>
      </div>
    </div>
  );
}

/* ---------------- 간단 접근 코드 게이트 ---------------- */
const APP_ACCESS_CODE = "a1234"; // ← 원하는 비밀번호로 바꾸세요
const ACCESS_GATE_KEY = "panel:accessGranted";

function AccessGate({ children }) {
  const [granted, setGranted] = useState(() => {
    try { return localStorage.getItem(ACCESS_GATE_KEY) === "1"; } catch { return false; }
  });
  const [input, setInput] = useState("");
  const [err, setErr] = useState("");

  if (granted) return children;

  const submit = () => {
    if (input.trim() === APP_ACCESS_CODE) {
      try { localStorage.setItem(ACCESS_GATE_KEY, "1"); } catch {}
      setGranted(true);
    } else {
      setErr("코드가 올바르지 않습니다.");
    }
  };

  return (
    <>
      <style>{`        :root, .app-container {
          --bg-page: #0A1622;
          --bg-card-grad: linear-gradient(180deg, #122A3F 0%, #0F2233 100%);
          --bg-card-flat: #0F2233;
          --border-card: #1F3B54;
          --bg-input: #0B1C2C;
          --border-input: #26445F;
          --bg-subtle: #16324A;
          --border-subtle: #274460;
          --text-primary: #E7EEF5;
          --text-secondary: #C9DAE8;
          --text-tertiary: #9FB4C7;
          --text-muted: #7F97AC;
          --text-faint: #5E86A3;
          --border-sidebar: #16293C;
          --table-hover: #0F2030;
        }
        .app-container.light-mode {
          --bg-page: #F3F6FA;
          --bg-card-grad: #FFFFFF;
          --bg-card-flat: #FFFFFF;
          --border-card: #E1E8F0;
          --bg-input: #F7F9FC;
          --border-input: #CBD5E1;
          --bg-subtle: #EDF1F7;
          --border-subtle: #DCE3EC;
          --text-primary: #1E293B;
          --text-secondary: #334155;
          --text-tertiary: #55627A;
          --text-muted: #7C8AA0;
          --text-faint: #94A3B8;
          --border-sidebar: #E2E8F0;
          --table-hover: #EEF2F7;
        }
        .access-gate-box * { box-sizing: border-box; }
      `}</style>
      <div className="access-gate-box" style={{
        position: "fixed", inset: 0, background: "#0A1622", display: "flex",
        alignItems: "center", justifyContent: "center", zIndex: 99999, padding: 20,
        fontFamily: "Inter, -apple-system, sans-serif",
      }}>
        <div style={{ width: "100%", maxWidth: 320, background: "#0F2233", border: "1px solid #274460", borderRadius: 14, padding: 24, textAlign: "center" }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: "#E7EEF5", marginBottom: 4 }}>선박 생산부 부자재 관리</div>
          <div style={{ fontSize: 12, color: "#7F97AC", marginBottom: 16 }}>접속 코드를 입력하세요</div>
          <input
            type="password"
            value={input}
            onChange={(e) => { setInput(e.target.value); setErr(""); }}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            style={{ background: "#0B1C2C", border: "1px solid #26445F", borderRadius: 8, color: "#E7EEF5", padding: "12px 14px", fontSize: 14, outline: "none", width: "100%", textAlign: "center", marginBottom: 10 }}
            placeholder="접속 코드"
            autoFocus
          />
          {err && <div style={{ color: "#EF5350", fontSize: 12, marginBottom: 10 }}>{err}</div>}
          <button
            onClick={submit}
            style={{ width: "100%", background: "#F5A623", color: "#0A1622", border: "1px solid #F5A623", fontWeight: 600, fontSize: 14, padding: "12px 20px", borderRadius: 8, cursor: "pointer" }}
          >
            입장
          </button>
        </div>
      </div>
    </>
  );
}

export default function App() {
  return (
    <AccessGate>
      <AppInner />
    </AccessGate>
  );
}


function PwaInstallModal({ open, onClose, installApp, canInstall }) {
  const qrRef = useRef(null);
  const [qrReady, setQrReady] = useState(false);
  const [iosGuide, setIosGuide] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const buildQr = () => {
      if (cancelled || !qrRef.current || typeof window === "undefined" || !window.QRCode) return;
      qrRef.current.innerHTML = "";
      try {
        new window.QRCode(qrRef.current, {
          text: window.location.href, width: 220, height: 220,
          colorDark: "#07111C", colorLight: "#FFFFFF",
          correctLevel: window.QRCode.CorrectLevel.M,
        });
        setQrReady(true);
      } catch { setQrReady(false); }
    };
    if (window.QRCode) { buildQr(); return () => { cancelled = true; }; }
    const existing = document.querySelector('script[data-pwa-qrcode="1"]');
    const script = existing || document.createElement("script");
    if (!existing) {
      script.src = "https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js";
      script.async = true; script.dataset.pwaQrcode = "1";
      document.head.appendChild(script);
    }
    script.addEventListener("load", buildQr, { once: true });
    return () => { cancelled = true; };
  }, [open]);

  if (!open) return null;
  const isIOS = typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent);
  return (
    <div className="app-modal-overlay" onClick={onClose} style={{ zIndex: 100000 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: "min(92vw, 430px)", background: "#0F2233", border: "1px solid #274460", borderRadius: 16, padding: 22, boxShadow: "0 20px 60px #0009", color: "#E7EEF5" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <div style={{ fontSize: 18, fontWeight: 800 }}>📱 웹앱 설치</div>
          <button onClick={onClose} style={{ background: "none", border: 0, color: "#9FB4C7", cursor: "pointer" }}><X size={20} /></button>
        </div>
        <div style={{ fontSize: 12.5, color: "#7F97AC", lineHeight: 1.6, marginBottom: 14 }}>
          아래 QR을 휴대폰으로 찍으면 현재 웹앱 주소가 열립니다. 휴대폰에서 설치 안내가 나오면 앱으로 설치할 수 있습니다.
        </div>
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
          <div style={{ width: 236, height: 236, background: "#fff", borderRadius: 12, padding: 8, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <div ref={qrRef} />
            {!qrReady && <span style={{ color: "#5E86A3", fontSize: 12 }}>QR 생성 중...</span>}
          </div>
        </div>
        <div style={{ fontSize: 10.5, color: "#5E86A3", wordBreak: "break-all", background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8, padding: "8px 10px", marginBottom: 12 }}>
          {typeof window !== "undefined" ? window.location.href : "현재 웹앱 주소"}
        </div>
        {canInstall && <button onClick={installApp} style={{ width: "100%", padding: "11px 14px", borderRadius: 9, border: "1px solid #38BDF8", background: "#38BDF822", color: "#7DD3FC", fontWeight: 800, cursor: "pointer", marginBottom: 8 }}>📲 이 기기에 앱 설치</button>}
        {isIOS && <div style={{ padding: 11, borderRadius: 8, background: "#0B1C2C", color: "#9FB4C7", fontSize: 12, lineHeight: 1.7 }}>iPhone은 Safari에서 <b style={{ color: "#E7EEF5" }}>공유 → 홈 화면에 추가</b>를 선택하면 앱 아이콘이 만들어집니다.</div>}
      </div>
    </div>
  );
}

const NAV = [
  { id: "dashboard", label: "대시보드", icon: LayoutGrid, pcOnly: true },
  { id: "in", label: "부자재입고", icon: ArrowDownToLine },
  { id: "out", label: "출고/반납(스캔)", icon: ArrowUpFromLine },
  { id: "return", label: "원자재반납", icon: RotateCcw, locked: true },
  { id: "rawInbound", label: "원자재 명세서입고", icon: QrCode, locked: true },
  { id: "stock", label: "재고조회", icon: Boxes },
  { id: "master", label: "자재마스터", icon: Package, pcOnly: true },
  { id: "consumable", label: "소모자재관리", icon: Zap },
  { id: "borrow", label: "자재차용", icon: Repeat },
  { id: "shipMaterial", label: "호선자재", icon: Ship },
  { id: "settings", label: "불출설정", icon: SettingsIcon, pcOnly: true },
  { id: "trash", label: "휴지통", icon: Trash2, pcOnly: true },
  { id: "stale", label: "장기미사용자재", icon: Clock, pcOnly: true },
  { id: "shipIssue", label: "호선 불출관리", icon: Anchor, pcOnly: true },
  { id: "progress", label: "공정률 관리", icon: ClipboardList, pcOnly: true },
  { id: "chat", label: "개인 메모", icon: MessageCircle },
];

/* 탭(메뉴창)별 네온 포인트 컬러 - 테두리/그로우에 사용 */
const TAB_NEON = {
  dashboard: "#38BDF8",
  in: "#35D08C",
  out: "#F5A623",
  return: "#22D3EE",
  rawInbound: "#38BDF8",
  stock: "#A78BFA",
  master: "#F472B6",
  consumable: "#FBBF24",
  borrow: "#FB7185",
  settings: "#2DD4BF",
  trash: "#EF5350",
  stale: "#A78BFA",
  shipIssue: "#60A5FA",
  progress: "#35D08C",
  chat: "#22D3EE",
};

function AppInner() {
  // 화면 테마: 기존 다크 모드는 그대로 유지하고, 사용자 선택 시 밝은 테마로 전환
  const [lightMode, setLightMode] = useState(() => {
    try { return localStorage.getItem("panel:theme") !== "dark"; } catch { return true; }
  });
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = lightMode ? "#2563EB" : "#0A1622";
  }, [lightMode]);
  const toggleTheme = useCallback(() => {
    const apply = () => {
      setLightMode((prev) => {
        const next = !prev;
        try { localStorage.setItem("panel:theme", next ? "light" : "dark"); } catch {}
        return next;
      });
    };

    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

    // 1순위: 화면 전체가 서서히 겹쳐 바뀌는 방식
    if (!reduceMotion && document.startViewTransition) {
      document.startViewTransition(() => { flushSync(apply); });
      return;
    }

    // 2순위: 지원하지 않는 브라우저는 색만 부드럽게 전환
    const root = document.querySelector(".app-container");
    if (root && !reduceMotion) {
      root.classList.add("theme-fading");
      setTimeout(() => root.classList.remove("theme-fading"), 500);
    }
    apply();
  }, []);

  const [items, saveItems, itemsLoaded, reloadItems] = useStorage("panel:items", seedItems);
  const [txs, saveTxs, txsLoaded, reloadTxs] = useStorage("panel:transactions", []);
  const { updateAvailable, dismissUpdate, applyUpdate } = useAppUpdateCheck();



  // 한글이 선명한 Pretendard 폰트 불러오기
  useEffect(() => {
    if (document.querySelector('link[data-app-font="pretendard"]')) return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.css";
    link.dataset.appFont = "pretendard";
    document.head.appendChild(link);
  }, []);

  // 누적출고 전용 조회:
  // 일반 txs는 deleted=false만 보여주므로, 누적출고 창에서만 전체 거래를 가져온다.
    const loadCumulativeOutTxs = useCallback(async () => {
    const localOut = () =>
      txs.filter((t) => t.type === "out" && !String(t.reason || "").includes("MRO_REVERSED_OUT:"));
    if (!supabase) return localOut();
    try {
      const PAGE = 1000;
      const all = [];
      let from = 0;
      while (true) {
        const { data, error } = await supabase
          .from("transactions")
          .select("*")
          .eq("type", "out")
          .order("at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, from + PAGE - 1);
        if (error) throw error;
        const rows = data || [];
        all.push(...rows);
        if (rows.length < PAGE) break;
        from += PAGE;
      }
      // 원복 완료된 출고는 누적 집계에서 제외
      return all.filter((t) => !String(t.reason || "").includes("MRO_REVERSED_OUT:"));
    } catch (e) {
      console.error("누적출고 조회 오류:", e);
      return localOut();
    }
  }, [txs]);

  const deleteTransactionRecords = useCallback(async (ids) => {
    const targetIds = Array.from(new Set((ids || []).filter(Boolean)));
    if (!targetIds.length) return;
    if (supabase) {
      const { error } = await supabase.from("transactions").delete().in("id", targetIds);
      if (error) throw error;
      await reloadTxs();
    } else {
      const idSet = new Set(targetIds);
      await saveTxs((txs || []).filter((t) => !idSet.has(t.id)));
    }
  }, [txs, saveTxs, reloadTxs]);

  const [outFormSettings, saveOutFormSettingCategory, outFormSettingsLoaded] = useOutFormSettings();
  const { requests: urgentRequests, addRequest: addUrgentRequest, resolveRequest: resolveUrgentRequest } = useUrgentRequests();

  const { hiddenNavIds, toggleHiddenNav } = useNavVisibility();
  
  /* 발주 보관함 상태 (자재코드 및 정보 담기) */
  const [cartItems, setCartItems] = useState(() => {
    try {
      const saved = localStorage.getItem("panel:orderCart");
      return saved ? JSON.parse(saved) : [];
    } catch { return []; }
  });

  const addToCart = useCallback((item) => {
    setCartItems(prev => {
      if (prev.some(c => c.code === item.code)) return prev;
      const next = [...prev, item];
      try { localStorage.setItem("panel:orderCart", JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);

  const removeFromCart = useCallback((code) => {
    setCartItems(prev => {
      const next = prev.filter(c => c.code !== code);
      try { localStorage.setItem("panel:orderCart", JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);

  const clearCart = useCallback(() => {
    setCartItems([]);
    try { localStorage.removeItem("panel:orderCart"); } catch {}
  }, []);

  /* 초기 열림 탭: PC는 대시보드, 모바일은 대시보드가 숨겨져 있으므로 출고(스캔)로 시작 */
  const [tab, setTab] = useState(() => (typeof window !== "undefined" && window.innerWidth <= 768 ? "out" : "dashboard"));
  const [chatUnreadCount, setChatUnreadCount] = useState(0);
  const chatLastSeenRef = useRef(null);
  const [presetItem, setPresetItem] = useState(null);
  const [presetTxMode, setPresetTxMode] = useState("out");
  const [masterSearchPreset, setMasterSearchPreset] = useState("");
  const [toast, setToast] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pwaInstallEvent, setPwaInstallEvent] = useState(null);
  const [showPwaInstall, setShowPwaInstall] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      let manifest = document.querySelector('link[rel="manifest"]');
      if (!manifest) { manifest = document.createElement("link"); manifest.rel = "manifest"; manifest.href = "/manifest.webmanifest"; document.head.appendChild(manifest); }
      let theme = document.querySelector('meta[name="theme-color"]');
      if (!theme) { theme = document.createElement("meta"); theme.name = "theme-color"; document.head.appendChild(theme); }
      theme.content = lightMode ? "#E4E7EA" : "#0A1622";
    } catch {}
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
    const onBeforeInstall = (e) => { e.preventDefault(); setPwaInstallEvent(e); };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    return () => window.removeEventListener("beforeinstallprompt", onBeforeInstall);
  }, []);

  const installPwa = useCallback(async () => {
    if (!pwaInstallEvent) { setShowPwaInstall(true); return; }
    try {
      pwaInstallEvent.prompt();
      const result = await pwaInstallEvent.userChoice;
      if (result?.outcome === "accepted") setPwaInstallEvent(null);
    } catch {}
  }, [pwaInstallEvent]);

  /* 화면 크기가 모바일로 바뀌었는데 대시보드에 머물러 있으면 출고(스캔)로 이동 */
  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth <= 768 && tab === "dashboard") {
        setTab("out");
      }
    };
    window.addEventListener("resize", handleResize);
    handleResize();
    return () => window.removeEventListener("resize", handleResize);
  }, [tab]);

  const updateChatAppBadge = useCallback((count) => {
    try {
      if (count > 0 && typeof navigator !== "undefined" && "setAppBadge" in navigator) {
        navigator.setAppBadge(Math.min(count, 99)).catch?.(() => {});
      } else if (count <= 0 && typeof navigator !== "undefined" && "clearAppBadge" in navigator) {
        navigator.clearAppBadge().catch?.(() => {});
      }
    } catch {}
  }, []);

  /* 실시간 대화 새 글 알림: 대화창 밖에서도 수신하고, 채팅 아이콘에 빨간 배지를 표시합니다. */
  useEffect(() => {
    if (!supabase) return;
    
 return; // 메모장으로 변경: 채팅 알림 사용 안 함
    const LAST_SEEN_KEY = "panel:chatLastSeenAt";
    const CHAT_NAME_KEY = "panel:chatDisplayName";
    let mounted = true;
    let channel = null;

    try {
      chatLastSeenRef.current = localStorage.getItem(LAST_SEEN_KEY);
    } catch {
      chatLastSeenRef.current = null;
    }

    const markRead = () => {
      const now = new Date().toISOString();
      chatLastSeenRef.current = now;
      try { localStorage.setItem(LAST_SEEN_KEY, now); } catch {}
      setChatUnreadCount(0);
    };

    if (tab === "chat") {
      markRead();
    } else if (!chatLastSeenRef.current) {
      const now = new Date().toISOString();
      chatLastSeenRef.current = now;
      try { localStorage.setItem(LAST_SEEN_KEY, now); } catch {}
    }

    const loadUnread = async () => {
      const since = chatLastSeenRef.current;
      if (!since || tab === "chat") return;
      const { count, error } = await supabase
        .from("chat_messages")
        .select("id", { count: "exact", head: true })
        .gt("created_at", since);
      if (!mounted || error) return;
      const next = count || 0;
      setChatUnreadCount(next);
      updateChatAppBadge(next);
    };

    loadUnread();

    channel = supabase
      .channel("panel-chat-notification")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "chat_messages" },
        (payload) => {
          if (!mounted) return;
          const sender = payload?.new?.sender_name || "사용자";
          let myName = "사용자";
          try { myName = localStorage.getItem(CHAT_NAME_KEY) || "사용자"; } catch {}
          if (sender === myName) return;
          setChatUnreadCount((prev) => {
            const next = Math.min(prev + 1, 99);
            updateChatAppBadge(next);
            return next;
          });
        }
      )
      .subscribe();

    return () => {
      mounted = false;
      if (channel) supabase.removeChannel(channel);
    };
  }, [tab, updateChatAppBadge]);

  const clearChatUnread = useCallback(() => {
    const now = new Date().toISOString();
    chatLastSeenRef.current = now;
    try { localStorage.setItem("panel:chatLastSeenAt", now); } catch {}
    setChatUnreadCount(0);
    updateChatAppBadge(0);
  }, [updateChatAppBadge]);

  const backPressedRef = useRef(false);
  const backTimerRef = useRef(null);

  const notify = useCallback((msg, type = "ok") => {
    setToast({ text: msg, type });
    setTimeout(() => { setToast(null); }, 2500);
  }, []);

  // 처리되지 않은 오류가 나면 사용자에게 알림
  useEffect(() => {
    const onRejection = (e) => {
      console.error("처리되지 않은 오류:", e.reason);
      notify(`오류가 발생했습니다: ${e.reason?.message || e.reason || "알 수 없는 오류"}`, "err");
    };
    window.addEventListener("unhandledrejection", onRejection);
    return () => window.removeEventListener("unhandledrejection", onRejection);
  }, [notify]);

  useEffect(() => {
    window.history.pushState({ page: "app" }, "", window.location.href);

    const handlePopState = (e) => {
      // 팝업이 열려 있으면 팝업이 먼저 처리하므로 여기서는 아무것도 하지 않음
      if (window.__mroBackLayers > 0) return;
      if (backPressedRef.current) {
        clearTimeout(backTimerRef.current);
        window.history.back();
      } else {
        backPressedRef.current = true;
        window.history.pushState({ page: "app" }, "", window.location.href);
        notify("뒤로가기를 한 번 더 누르면 종료됩니다.", "info");

        backTimerRef.current = setTimeout(() => {
          backPressedRef.current = false;
        }, 2000);
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      if (backTimerRef.current) clearTimeout(backTimerRef.current);
    };
  }, [notify]);

  useEffect(() => {
    if (!window.XLSX) {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
      script.async = true;
      document.body.appendChild(script);
    }
  }, []);
  /* 모바일에서 입력창 포커스 시 키보드에 가리지 않도록 자동 스크롤 */
  useEffect(() => {
  const handleFocusIn = (e) => {
      // PC(마우스 환경)에서는 스크롤 조정 안 함 - 터치 기기에서만 동작
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    if (window.innerWidth > 768) return;

    const target = e.target;
    if (!target) return;
    const tag = target.tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") return;

    // 표 안에서 바로 수정하는 입력창은 제외
    if (target.closest("table")) return;

    // 키보드가 올라오는 애니메이션 시간을 기다린 뒤, 실제로 가려질 때만 스크롤
    setTimeout(() => {
      try {
        const rect = target.getBoundingClientRect();
        const viewportH = window.visualViewport?.height || window.innerHeight;
        const hiddenByKeyboard = rect.bottom > viewportH - 8;
        const aboveScreen = rect.top < 0;
        if (hiddenByKeyboard || aboveScreen) {
          target.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      } catch {}
    }, 300);
  };
  document.addEventListener("focusin", handleFocusIn);
  return () => document.removeEventListener("focusin", handleFocusIn);
}, []);
  const refreshAll = async () => {
    setRefreshing(true);
    await Promise.all([reloadItems(), reloadTxs()]);
    setRefreshing(false);
  };

  const alerts = useMemo(() => items.filter((i) => statusOf(i) === "danger"), [items]);
  const warns = useMemo(() => items.filter((i) => statusOf(i) === "warn"), [items]);
  const pendingUrgentCount = useMemo(
    () => urgentRequests.filter((r) => r.status === "pending").length,
    [urgentRequests]
  );

  /* PC 전용: 탭 제목에 긴급요청 대기 건수 표시 */
  const baseTitleRef = useRef(document.title);
  useEffect(() => {
    if (window.innerWidth <= 768) return;
    if (pendingUrgentCount > 0) {
      document.title = `🚨(${pendingUrgentCount}) ${baseTitleRef.current}`;
    } else {
      document.title = baseTitleRef.current;
    }
    return () => { document.title = baseTitleRef.current; };
  }, [pendingUrgentCount]);

  /* PC 전용: 새 긴급요청 발생 시 알림음 */
  const hasInteractedRef = useRef(false);
  const prevPendingCountRef = useRef(pendingUrgentCount);
  useEffect(() => {
    const markInteracted = () => { hasInteractedRef.current = true; };
    window.addEventListener("pointerdown", markInteracted, { once: true });
    window.addEventListener("keydown", markInteracted, { once: true });
    return () => {
      window.removeEventListener("pointerdown", markInteracted);
      window.removeEventListener("keydown", markInteracted);
    };
  }, []);

  useEffect(() => {
    if (window.innerWidth <= 768) { prevPendingCountRef.current = pendingUrgentCount; return; }
    if (pendingUrgentCount > prevPendingCountRef.current && hasInteractedRef.current) {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "square";
          osc.frequency.value = 880;
          gain.gain.setValueAtTime(0.001, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
          osc.connect(gain).connect(ctx.destination);
          osc.start();
          osc.stop(ctx.currentTime + 0.4);
        }
      } catch (e) { /* 알림음 재생 불가 시 조용히 무시 */ }
    }
    prevPendingCountRef.current = pendingUrgentCount;
  }, [pendingUrgentCount]);

  const NAV_IDS = NAV.map((n) => n.id);

  const [slideDir, setSlideDir] = useState(1);
  const [rawManagePresetShip, setRawManagePresetShip] = useState("");
  const [rawManagePresetReturnItems, setRawManagePresetReturnItems] = useState([]);
  const goToTab = (next) => {
  if (next === "shipMaterial") {
    const confirmed = window.confirm(
      "호선자재 페이지로 이동합니다.\n외부 페이지(구글 시트)가 새 창으로 열립니다.\n계속하시겠습니까?"
    );
    if (!confirmed) return;

    window.open(
      "https://script.google.com/macros/s/AKfycbwE_qtw1v68mY6kteIyrgQ7YIYsn6UjN61uShOfOq8lodE-mCTRl9Xr6xBU2mSVtXjE/exec?view=ship",
      "_blank"
    );
    return;
  }

  if (next === tab) return;

  const targetNav = NAV.find((n) => n.id === next);

  if (targetNav?.locked) {
    notify("현재 준비 중인 기능입니다. 나중에 다시 사용할 수 있습니다.", "info");
    return;
  }

  const curIdx = NAV_IDS.indexOf(tab);
  const nextIdx = NAV_IDS.indexOf(next);

  setSlideDir(nextIdx >= curIdx ? 1 : -1);
  setTab(next);
};
  /* 출고 후 7일이 지난 이력은 자동으로 휴지통(deleted=true)으로 이동 */
  const autoTrashedIdsRef = useRef(new Set());
  useEffect(() => {
    if (!txsLoaded || !supabase) return;
    const ids = (txs || [])
      .filter((t) => t.deleted !== true && isOutTxExpired(t) && !autoTrashedIdsRef.current.has(t.id))
      .map((t) => t.id);
    if (!ids.length) return;
    ids.forEach((id) => autoTrashedIdsRef.current.add(id));
    (async () => {
      try {
        for (let i = 0; i < ids.length; i += 200) {
          const chunk = ids.slice(i, i + 200);
          const { error } = await supabase.from("transactions").update({ deleted: true }).in("id", chunk);
          if (error) throw error;
        }
      } catch (e) {
        console.error("출고이력 자동 휴지통 이동 실패:", e);
        ids.forEach((id) => autoTrashedIdsRef.current.delete(id)); // 다음 기회에 재시도
      }
    })();
  }, [txsLoaded, txs]);
  const ready = itemsLoaded && txsLoaded && outFormSettingsLoaded;
  return (
    <div className={`app-container${lightMode ? " light-mode" : ""}${isXmasEvent() && tab === "out" ? " xmas-on" : ""}`} style={{
      background: "var(--bg-page)", color: "var(--text-primary)", fontFamily: "Inter, sans-serif",
    }}>
      <style>{`
        :root, .app-container {
          --bg-page: #0A1622;
          --bg-card-grad: linear-gradient(180deg, #122A3F 0%, #0F2233 100%);
          --bg-card-flat: #0F2233;
          --border-card: #1F3B54;
          --bg-input: #0B1C2C;
          --border-input: #26445F;
          --bg-subtle: #16324A;
          --border-subtle: #274460;
          --text-primary: #E7EEF5;
          --text-secondary: #C9DAE8;
          --text-tertiary: #9FB4C7;
          --text-muted: #7F97AC;
          --text-faint: #5E86A3;
          --border-sidebar: #16293C;
          --table-hover: #0F2030;
        }
        .app-container.light-mode {
          --bg-page: #F3F6FA;
          --bg-card-grad: #FFFFFF;
          --bg-card-flat: #FFFFFF;
          --border-card: #E1E8F0;
          --bg-input: #F7F9FC;
          --border-input: #CBD5E1;
          --bg-subtle: #EDF1F7;
          --border-subtle: #DCE3EC;
          --text-primary: #1E293B;
          --text-secondary: #334155;
          --text-tertiary: #55627A;
          --text-muted: #7C8AA0;
          --text-faint: #94A3B8;
          --border-sidebar: #E2E8F0;
          --table-hover: #EEF2F7;
        }
        .app-container, .app-container * {
          font-family: 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', -apple-system, sans-serif !important;
          letter-spacing: normal !important;
          font-variant-numeric: tabular-nums;
        }
        * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
        html, body, #root { width: 100%; max-width: none; margin: 0; padding: 0; overflow-x: hidden; }
        html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
        img, video, canvas { max-width: 100%; }
        input, select, textarea, button { max-width: 100%; }
        .mobile-safe-wrap { min-width: 0; max-width: 100%; }
        ::selection { background: #F5A62355; }

        /* 화면 색 전환: 서서히 바뀌게 */
        ::view-transition-old(root),
        ::view-transition-new(root) {
          animation-duration: 0.8s;
          animation-timing-function: ease-in-out;
        }
        .app-container.theme-fading,
        .app-container.theme-fading * {
          transition:
            background-color .4s ease, color .4s ease, border-color .4s ease,
            fill .4s ease, stroke .4s ease, box-shadow .4s ease !important;
        }
        table { border-collapse: collapse; width: 100%; }
        th, td { text-align: left; padding: 10px 12px; font-size: 13.5px; }
        tbody tr { border-top: 1px solid var(--border-sidebar); }
        tbody tr:hover { background: var(--table-hover); }
        ::-webkit-scrollbar { width: 6px; height: 6px; }
        ::-webkit-scrollbar-thumb { background: #21405B; border-radius: 4px; }
        @keyframes riseIn { from { opacity:0; transform: translate(-50%,12px);} to {opacity:1; transform: translate(-50%,0);} }
        @keyframes urgentBlink { 0%, 100% { opacity: 1; } 50% { opacity: 0.25; } }
        @keyframes tabSlideInFromRight { from { opacity: 0; transform: translateX(28px); } to { opacity: 1; transform: translateX(0); } }
        @keyframes tabSlideInFromLeft { from { opacity: 0; transform: translateX(-28px); } to { opacity: 1; transform: translateX(0); } }
        input:focus, select:focus { border-color: #F5A623 !important; }
        button:active { transform: scale(0.98); }
                .stat-clickable { transition: transform .2s ease, box-shadow .2s ease, border-color .2s ease; }
        .stat-clickable:hover {
          transform: translateY(-2px);
          border-color: var(--stat-neon) !important;
          box-shadow: 0 0 0 1px var(--stat-neon), 0 0 22px -4px var(--stat-neon) !important;
        }

        .app-container { display: flex; min-height: 100vh; width: 100%; }


        .theme-toggle { border: 1px solid #274460; background: #0F2233; color: #E7EEF5; border-radius: 8px; cursor: pointer; font-family: "IBM Plex Mono", monospace; font-weight: 700; }
        .pc-sidebar { width: 250px; flex-shrink: 0; box-sizing: border-box; border-right: 1px solid var(--border-sidebar); padding: 24px 18px; display: flex; flex-direction: column; gap: 26px; position: sticky; top: 0; height: 100vh; overflow: hidden; }
        .pc-sidebar .sidebar-nav { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; padding-right: 3px; padding-bottom: 4px; scrollbar-width: thin; }
        .pc-sidebar .sidebar-stock-summary { flex: 0 0 auto; position: relative !important; left: auto !important; right: auto !important; bottom: auto !important; z-index: 1; }
        .mobile-header { display: none; }
        .mobile-bottom-nav { display: none; }
        .main-content { flex: 1; padding: 30px 36px; overflow-y: auto; overflow-x: hidden; min-width: 0; touch-action: pan-y; }
        .toast-box { bottom: 26px; left: 50%; transform: translateX(-50%); }
        .pwa-mobile-install { display: none; }

        .tab-panel {
          border: 1px solid var(--tab-neon-border, #274460);
          border-radius: 16px;
          padding: 18px 20px;
          background: var(--tab-neon-bg, transparent);
          box-shadow: 0 0 0 1px var(--tab-neon-border, transparent), 0 0 26px -8px var(--tab-neon-glow, transparent), inset 0 0 40px -30px var(--tab-neon-glow, transparent);
          animation: tabSlideInFromRight 0.32s cubic-bezier(0.22, 1, 0.36, 1);
          transition: border-color 0.25s ease, box-shadow 0.25s ease;
          overflow-x: hidden;
          max-width: 100%;
        }
        .tab-panel.dir-back { animation-name: tabSlideInFromLeft; }

        .dashboard-recent-table { display: block; width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
        .dashboard-recent-cards { display: none; flex-direction: column; gap: 10px; }

        .inbound-grid-container {
          display: grid;
          grid-template-columns: 1.3fr 1fr;
          gap: 20px;
          align-items: start;
        }
        .inbound-grid-container > * { min-width: 0; }
        .raw-manage-top-grid > * { min-width: 0; }

        /* 호선별 원자재 관리: 모바일 전용 정리 */
        .raw-manage-actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:10px; }
        .raw-manage-actions > * { min-width: 0; }
        .raw-manage-table { display:block; }
        .raw-manage-cards { display:none; }
        .dashboard-consumption-grid {
          align-items: stretch;
        }
        @media (max-width: 1100px) and (min-width: 769px) {
          .dashboard-consumption-grid {
            grid-template-columns: minmax(0, 1fr) !important;
          }
        }
        @media (max-width: 768px) {
          .raw-manage-actions { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
          .raw-manage-actions > * { width:100%; min-height:42px; }
          .raw-manage-actions .raw-manage-tag-input { grid-column:1 / -1; }
          .raw-manage-table { display:none; }
          .raw-manage-cards { display:flex; flex-direction:column; gap:6px; padding:6px; }
          .raw-manage-item-card { border:1px solid #274460; border-radius:10px; padding:8px 9px; background:#10283a; }
          .raw-manage-item-card.is-selected { box-shadow:0 0 0 1px rgba(255,176,40,.75); }
          .raw-manage-card-head { display:flex; gap:8px; align-items:flex-start; }
          .raw-manage-card-check { padding-top:2px; }
          .raw-manage-card-main { flex:1; min-width:0; }
          .raw-manage-card-title { font-weight:800; font-size:14px; overflow-wrap:anywhere; }
          .raw-manage-card-code { margin-top:2px; font-size:10px; color:#8ca8bd; overflow-wrap:anywhere; }
          .raw-manage-card-meta { display:grid; grid-template-columns:1fr 1fr; gap:5px 8px; margin-top:7px; font-size:11px; }
          .raw-manage-card-meta span { color:#8ca8bd; }
          .raw-manage-card-meta b { display:block; color:#dbe8f3; margin-top:1px; font-weight:700; overflow-wrap:anywhere; }
          .raw-manage-card-tag-edit { margin-top:7px; }
          .raw-manage-tag-help { margin-top:3px; font-size:10px; color:#7F97AC; }
        }
        @media (max-width: 768px) {
          .raw-manage-top-grid { grid-template-columns: minmax(0,1fr) !important; }
        }

        .outform-grid {
          display: grid;
          grid-template-columns: 1.15fr 1fr;
          align-items: start;
          gap: 20px;
          width: 100%;
        }
        .outform-grid > * { min-width: 0; }
        .outform-main-col {
          display: flex;
          flex-direction: column;
          gap: 20px;
          min-width: 0;
        }

        /* 출고(스캔) 불출정보 입력: 제품명/코드/규격 전체 표시 */
        .out-found-summary {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          min-width: 0;
        }
        .out-found-product {
          display: flex;
          align-items: flex-start;
          gap: 12px;
          flex: 1;
          min-width: 0;
        }
        .out-found-image {
          width: 48px;
          height: 48px;
          border-radius: 6px;
          object-fit: cover;
          flex: 0 0 48px;
        }
        .out-found-image-empty {
          background: #122A3F;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .out-found-details {
          flex: 1;
          min-width: 0;
        }
        .out-found-name,
        .out-found-code,
        .out-found-spec,
        .out-found-manufacturer {
          overflow: visible;
          text-overflow: clip;
          white-space: normal;
          word-break: break-word;
          overflow-wrap: anywhere;
        }
        .out-found-name {
          font-weight: 700;
          font-size: 15px;
          color: #38BDF8;
          line-height: 1.35;
        }
        .out-found-code {
          font-size: 11.5px;
          color: #7F97AC;
          font-family: "IBM Plex Mono";
          margin-top: 3px;
          line-height: 1.4;
        }
        .out-found-spec {
          font-size: 11.5px;
          color: #9FB4C7;
          margin-top: 3px;
          line-height: 1.45;
        }
                .out-found-manufacturer {
          font-size: 10.5px;
          color: #5E86A3;
          margin-top: 2px;
          line-height: 1.4;
        }
        .out-info-stack {
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .out-info-card {
          display: flex;
          flex-direction: column;
          gap: 10px;
          padding: 14px;
          background: #0B1C2C;
          border: 1px solid #274460;
          border-radius: 8px;
        }
        .out-info-divider {
          border-top: 1px solid #1F3B54;
          padding-top: 10px;
        }

        .out-info-actions-row {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 10px;
        }
        .out-mode-toggle-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
        }
        .out-mode-toggle-title {
          font-size: 12.5px;
          font-weight: 700;
          font-family: 'IBM Plex Mono', monospace;
        }
        .out-mode-toggle-desc {
          font-size: 10.5px;
          color: #5E86A3;
          margin-top: 2px;
        }
        .out-field-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 10px;
        }
        .out-form-card {
          padding: 22px;
        }
        .out-section-divider {
          height: 1px;
          width: 100%;
          margin: -4px 0;
          background: linear-gradient(90deg, transparent, #F5A62399 50%, transparent);
          box-shadow: 0 0 8px 0 #F5A62366;
        }
        .out-history-toggle-btn {
          cursor: default;
        }
        .out-history-toggle-icon {
          display: none;
        }
        .out-found-stock {
          text-align: right;
          font-family: "IBM Plex Mono";
          padding-left: 8px;
          border-left: 1px solid #1F3B54;
          flex-shrink: 0;
        }

        @media (max-width: 768px) {
          .pc-only-block { display: none !important; }
          .pwa-install-share { display: none !important; }
          .pwa-mobile-install { display: flex; }
          .app-container { flex-direction: column; height: 100dvh; min-height: 100vh; width: 100%; overflow: hidden; }
          .pc-sidebar { display: none; }
          .mobile-header {
            height: 52px; padding: 0 16px; border-bottom: 1px solid var(--border-sidebar); background: var(--bg-card-flat);
            display: flex; align-items: center; justify-content: space-between; flex-shrink: 0; z-index: 10;
          }
                    .mobile-bottom-nav {
            height: 68px; border-top: 1px solid #16293C; background: #0F2233; display: grid;
            grid-template-columns: 1fr 1fr 1.28fr 1fr 1fr; z-index: 50;
            align-items: stretch; gap: 0;
            position: fixed; left: 0; right: 0; bottom: 0; width: 100%;
            padding-bottom: env(safe-area-inset-bottom, 0px);
          }
          .main-content { flex: 1; padding: 12px 10px calc(68px + env(safe-area-inset-bottom, 0px) + 12px) 10px; overflow-y: auto; overflow-x: hidden; touch-action: pan-y; }
          .tab-panel {
            padding: 14px 4px;
            border-radius: 0;
            border: none;
            box-shadow: none;
            background: none;
          }
          .toast-box { bottom: 80px; left: 50%; transform: translateX(-50%); width: calc(100% - 32px); max-width: 360px; justify-content: center; }
          .mobile-scroll-table { display: block; width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }

          .dashboard-recent-table { display: none; }
          .dashboard-recent-cards { display: flex; }

          .inbound-grid-container {
            grid-template-columns: 1fr;
            gap: 16px;
          }

          .outform-grid {
            grid-template-columns: 1fr;
            gap: 14px;
          }
          .outform-main-col {
            display: contents;
          }

          .out-found-summary {
            align-items: flex-start;
            flex-direction: column;
            gap: 10px;
          }
          .out-found-product {
            width: 100%;
          }
          .out-found-stock {
            width: 100%;
            box-sizing: border-box;
            padding: 8px 0 0;
            border-left: none;
            border-top: 1px solid #1F3B54;
            text-align: left;
          }
          .out-form-card { padding: 14px; }
          .out-history-toggle-btn {
            cursor: pointer;
          }
          .out-history-toggle-icon {
            display: inline;
          }
          .out-info-stack { gap: 10px; }
          .out-info-card { padding: 11px; gap: 8px; }
          .out-info-divider { padding-top: 8px; }
          .out-mode-toggle-desc { display: none; }

          .out-section-card {
            background: none !important;
            border: none !important;
            box-shadow: none !important;
            border-radius: 0 !important;
            padding-left: 4px !important;
            padding-right: 4px !important;
            padding-top: 14px !important;
            padding-bottom: 14px !important;
            border-bottom: 1px solid #1A3146 !important;
          }
          .out-section-card:last-child {
            border-bottom: none !important;
          }
          .out-favorite-bar {
            background: none !important;
            border: none !important;
            border-bottom: 1px solid #1A3146 !important;
            border-radius: 0 !important;
            padding-left: 4px !important;
            padding-right: 4px !important;
          }

          /* 실시간 대화 모바일: 입력창이 화면 아래로 밀리지 않도록 채팅 영역 자체를 고정 */
          .chat-view {
            height: calc(100dvh - 52px - 64px - 24px - 28px);
            min-height: 0;
            display: flex;
            flex-direction: column;
          }
          .chat-view > div:nth-child(2) {
            flex-shrink: 0;
          }
          .chat-view > div:nth-child(3) {
            flex: 1;
            min-height: 0;
            display: flex;
            flex-direction: column;
          }
          .chat-messages {
            height: auto !important;
            min-height: 0 !important;
            flex: 1 1 auto;
            overflow-y: auto;
            -webkit-overflow-scrolling: touch;
          }
          .chat-composer {
            flex-shrink: 0;
            padding-bottom: max(4px, env(safe-area-inset-bottom));
          }
          .chat-composer textarea {
            min-height: 46px !important;
          }
          .chat-composer button {
            min-height: 46px !important;
          }
        }
                  /* =========================================================
           LUXCO PC ENTERPRISE UI v3
           - PC 전용 시각/레이아웃 개선
           - 업무 로직, 데이터 처리, 이벤트는 변경하지 않음
           ========================================================= */
        @media (min-width: 769px) {
          .app-container {
            --bg-page: #07131F;
            --bg-card-grad: linear-gradient(180deg, #10283A 0%, #0C1F30 100%);
            --bg-card-flat: #0D2233;
            --border-card: #24445D;
            --bg-input: #091A29;
            --border-input: #2B4F69;
            --bg-subtle: #15344B;
            --border-subtle: #2A4B64;
            --text-primary: #F4F8FC;
            --text-secondary: #D4E2EE;
            --text-tertiary: #AFC2D1;
            --text-muted: #8299AA;
            --text-faint: #67839A;
            --border-sidebar: #183247;
            --table-hover: #122C40;
            --card-radius: 16px;
            --card-shadow: 0 10px 30px rgba(0,0,0,.20);
            --card-transition: box-shadow .18s ease, transform .18s ease, border-color .18s ease;
            --btn-primary-bg: #1677FF;
            --btn-primary-text: #FFFFFF;
            --btn-primary-border: #1677FF;
          }

          .app-container {
            background:
              radial-gradient(circle at 82% -10%, rgba(22,119,255,.14), transparent 28%),
              radial-gradient(circle at 15% 100%, rgba(14,165,233,.08), transparent 24%),
              var(--bg-page) !important;
          }

          .pc-sidebar {
            width: 238px;
            padding: 20px 14px 16px;
            gap: 14px;
            background: linear-gradient(180deg, #081827 0%, #07131F 72%, #06111B 100%);
            border-right: 1px solid #1C3A50;
            box-shadow: 10px 0 35px rgba(0,0,0,.18);
          }

          .pc-sidebar > div:first-child {
            padding: 4px 8px 14px !important;
            border-bottom: 1px solid #19364B;
          }

          .pc-sidebar .sidebar-nav {
            padding: 4px 2px 8px;
          }

          .pc-sidebar .sidebar-nav button {
            min-height: 42px;
            padding: 9px 12px !important;
            border-radius: 10px !important;
            border-left: 3px solid transparent !important;
            font-family: 'Pretendard', 'Noto Sans KR', sans-serif !important;
            font-size: 13.5px !important;
            font-weight: 650 !important;
            letter-spacing: -.02em !important;
            transition: background .16s ease, color .16s ease, transform .16s ease, border-color .16s ease;
          }

          .pc-sidebar .sidebar-nav button:hover:not(:disabled) {
            background: rgba(22,119,255,.10) !important;
            color: #EAF4FF !important;
            transform: translateX(2px);
          }

          .pc-sidebar .sidebar-nav button[style*="F5A623"] {
            background: linear-gradient(90deg, rgba(22,119,255,.20), rgba(22,119,255,.06)) !important;
            color: #61A9FF !important;
            border-color: #1677FF !important;
            box-shadow: inset 0 0 18px rgba(22,119,255,.06);
          }

          .pc-sidebar .sidebar-stock-summary > div {
            border-radius: 14px !important;
            background: linear-gradient(180deg, #10283A, #0C1E2E) !important;
            border: 1px solid #24445D !important;
            box-shadow: 0 8px 24px rgba(0,0,0,.16);
          }

          .main-content {
            padding: 22px 26px 28px;
            background: transparent;
          }

          .tab-panel {
            border: 1px solid rgba(65,117,150,.42);
            border-radius: 18px;
            padding: 18px 20px;
            background: linear-gradient(180deg, rgba(12,31,47,.82), rgba(7,21,32,.72));
            box-shadow: 0 18px 50px rgba(0,0,0,.16);
          }

          .tab-panel > .dash-fit {
            padding: 2px;
          }

          .dash-fit > div:first-of-type h1 {
            font-family: 'Pretendard', 'Noto Sans KR', sans-serif !important;
            font-size: 25px !important;
            font-weight: 800 !important;
            letter-spacing: -.045em !important;
          }

          .dash-fit > div:first-of-type span {
            font-family: 'Pretendard', 'Noto Sans KR', sans-serif !important;
            letter-spacing: -.02em !important;
          }

          .dash-stats {
            gap: 14px !important;
            margin-bottom: 14px !important;
          }

          .dash-stats > div {
            min-height: 92px;
            padding: 15px 17px !important;
            border-radius: 15px !important;
          }

          .dash-stats > div:hover {
            transform: translateY(-2px);
            border-color: #315B78 !important;
            box-shadow: 0 14px 28px rgba(0,0,0,.20);
          }

          .dash-grid {
            gap: 14px !important;
          }

          .dash-grid > div {
            border-radius: 16px !important;
            box-shadow: 0 10px 26px rgba(0,0,0,.14);
          }

          /* PC 공통 카드: 개별 기능 화면도 같은 제품군처럼 보이게 */
          .main-content .tab-panel > div > div[style*="borderRadius"] {
            border-radius: 14px;
          }

          table th {
            background: #0A1D2D;
            color: #8FA9BC;
            font-weight: 750;
            border-bottom: 1px solid #24445D;
          }

          table td {
            color: #D6E3ED;
          }

          tbody tr {
            border-top-color: #19364B !important;
          }

          tbody tr:hover {
            background: rgba(22,119,255,.07) !important;
          }

          input, select, textarea {
            border-radius: 9px !important;
          }

          input:focus, select:focus, textarea:focus {
            border-color: #1677FF !important;
            box-shadow: 0 0 0 3px rgba(22,119,255,.10) !important;
          }

          button {
            font-family: 'Pretendard', 'Noto Sans KR', sans-serif !important;
          }

          .toast-box {
            border-radius: 12px !important;
            box-shadow: 0 14px 36px rgba(0,0,0,.28) !important;
          }
        }

        /* ===== PC 전용: 100% 배율에서 모든 메뉴/기능이 한 화면에 보이도록 컴팩트하게 ===== */
        @media (min-width: 769px) {
          /* 사이드바 */
          .pc-sidebar { width: 238px; padding: 20px 14px 16px; gap: 14px; }
          .pc-sidebar > button { padding: 7px 10px !important; font-size: 11px !important; }
          .pc-sidebar .sidebar-nav { gap: 2px !important; }
          .pc-sidebar .sidebar-nav button {
            padding: 7px 10px !important; font-size: 13px !important; gap: 8px !important;
          }
          .pc-sidebar .sidebar-nav button svg { width: 15px; height: 15px; }
          .pc-sidebar .sidebar-stock-summary > div { padding: 10px !important; }

          /* 본문 */
          .main-content { padding: 22px 26px 28px; }
          .tab-panel { padding: 18px 20px; }
          .main-content h1 { font-size: 22px !important; }

          /* 표 */
          th, td { padding: 6px 9px; font-size: 12.5px; }
        }
          
        /* =========================================================
           ENTERPRISE UI v4 : 정돈된 대기업 스타일 (로직 변경 없음)
           ========================================================= */
        :root, .app-container {
          --card-radius: 12px;
          --card-shadow: 0 1px 2px rgba(0,0,0,.30), 0 4px 14px rgba(0,0,0,.12);
          --btn-primary-bg: #2F6FEB;
          --btn-primary-text: #FFFFFF;
          --btn-primary-border: #2F6FEB;
        }
        .app-container { -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }

        /* 화면 전환: 옆으로 슬라이드 대신 부드러운 페이드 */
        @keyframes tabFade { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
        .tab-panel {
          border: none !important;
          box-shadow: none !important;
          background: transparent !important;
          padding: 0 !important;
          animation: tabFade .22s ease !important;
        }

        /* 버튼: 부드러운 반응 + 키보드 포커스 표시 */
        .app-container button {
          transition: background .15s ease, border-color .15s ease, box-shadow .15s ease, filter .15s ease, transform .1s ease;
        }
        .app-container button:hover:not(:disabled) { filter: brightness(1.10); }
        .app-container button:focus-visible { outline: 2px solid #5B9BFF; outline-offset: 2px; }

        /* 입력창: 파란 포커스 링 (기존 주황색 대체) */
        input:focus, select:focus, textarea:focus {
          border-color: #3B82F6 !important;
          box-shadow: 0 0 0 3px rgba(59,130,246,.18) !important;
          outline: none;
        }

        /* 표: 대문자·자간 제거, 헤더를 차분하게 */
        thead tr { text-transform: none !important; }
        table th {
          text-transform: none !important;
          letter-spacing: 0 !important;
          font-size: 12px !important;
          font-weight: 600 !important;
          color: #8FA3BA !important;
          background: #0D1828 !important;
          border-bottom: 1px solid #1F3350 !important;
        }
        tbody tr { transition: background .12s ease; }

        /* 대시보드 통계 카드: 네온 대신 은은한 그림자, 마우스 올리면 살짝 부상 */
        .stat-clickable {
          border: 1px solid var(--border-card) !important;
          box-shadow: var(--card-shadow) !important;
        }
        .stat-clickable:hover {
          border-color: var(--stat-neon) !important;
          box-shadow: 0 8px 22px rgba(0,0,0,.32) !important;
          transform: translateY(-2px);
        }

        /* 팝업(모달): 배경 블러 + 둥근 모서리 + 깊은 그림자 */
        .app-modal-overlay { backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px); }
        .app-modal-overlay > div {
          border-radius: 16px !important;
          box-shadow: 0 24px 60px rgba(0,0,0,.55) !important;
        }

        /* 알림(토스트) */
        .toast-box { border-radius: 10px !important; font-size: 13px !important; }

        /* 스크롤바: 얇고 은은하게 */
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-thumb { background: #2A4260; border-radius: 6px; }
        ::-webkit-scrollbar-thumb:hover { background: #3A5A80; }

        /* 모바일: 상·하단 바를 반투명 유리 느낌으로 */
        @media (max-width: 768px) {
          .mobile-header {
            background: rgba(15,34,51,.92);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            box-shadow: 0 1px 0 rgba(255,255,255,.04), 0 4px 16px rgba(0,0,0,.20);
          }
          .mobile-bottom-nav {
            background: rgba(15,34,51,.94) !important;
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            box-shadow: 0 -4px 20px rgba(0,0,0,.28);
          }
        }
        /* ===== 화이트 + 네이비 + 블루 테마 ===== */
        .app-container.light-mode {
          --bg-page: #F4F7FC;
          --bg-card-grad: #FFFFFF;
          --bg-card-flat: #FFFFFF;
          --border-card: #DCE5F1;
          --bg-input: #F5F8FD;
          --border-input: #C9D6E8;
          --bg-subtle: #EAF1FB;
          --border-subtle: #D3DEEE;
          --text-primary: #0F2A4D;
          --text-secondary: #1E3A5F;
          --text-tertiary: #4B6585;
          --text-muted: #5B7392;
          --text-faint: #6F89A8;
          --border-sidebar: #E2E9F4;
          --table-hover: #F0F5FC;
          --card-radius: 14px;
          --card-shadow: 0 1px 2px rgba(15,42,77,.05), 0 8px 24px rgba(15,42,77,.06);
          --btn-primary-bg: #2563EB;
          --btn-primary-text: #FFFFFF;
          --btn-primary-border: #2563EB;
        }
        .app-container.light-mode { background: #F4F7FC !important; color: #0F2A4D; }

                /* 왼쪽 메뉴: 화이트 + 연한 블루 */
        .app-container.light-mode .pc-sidebar {
          background: linear-gradient(180deg, #FFFFFF 0%, #EEF4FD 100%) !important;
          border-right: 1px solid #DCE5F1 !important;
          box-shadow: 4px 0 24px rgba(15,42,77,.06) !important;
        }
        .app-container.light-mode .pc-sidebar > div:first-child { border-bottom: 1px solid #DCE5F1 !important; }

        /* 메뉴 버튼 */
        .app-container.light-mode .pc-sidebar .sidebar-nav button { color: #3F5877 !important; }
        .app-container.light-mode .pc-sidebar .sidebar-nav button:hover:not(:disabled) {
          background: #EAF1FB !important; color: #1D4ED8 !important;
        }
        .app-container.light-mode .pc-sidebar .sidebar-nav button[style*="color: rgb(245, 166, 35)"] {
          background: linear-gradient(90deg, #DBEAFE, #F3F8FF) !important;
          color: #1D4ED8 !important;
          border-color: #BFDBFE !important;
          border-left: 3px solid #2563EB !important;
          box-shadow: none !important;
        }

        /* 위쪽 새로고침 / 앱설치 버튼 (긴급요청 빨간 버튼은 그대로) */
        .app-container.light-mode .pc-sidebar > button:not([style*="linear-gradient"]) {
          background: #FFFFFF !important;
          border: 1px solid #D6E1F0 !important;
          box-shadow: 0 1px 2px rgba(15,42,77,.05);
        }
        .app-container.light-mode .pc-sidebar > button.pwa-install-share { color: #2563EB !important; }

        /* 재고 요약 카드 */
        .app-container.light-mode .pc-sidebar .sidebar-stock-summary > div {
          background: #FFFFFF !important;
          border: 1px solid #D6E1F0 !important;
          box-shadow: 0 4px 14px rgba(15,42,77,.06) !important;
        }
        .app-container.light-mode .pc-sidebar .sidebar-stock-summary [style*="color: rgb(159, 180, 199)"] { color: #4B6585 !important; }

        /* 모바일 상단/하단 바 */
        .app-container.light-mode .mobile-header {
          background: var(--hero-img) right bottom / auto 100% no-repeat,
                      linear-gradient(120deg, #1E40AF 0%, #2563EB 60%, #3B9BF5 100%) !important;
          border-bottom: none !important;
          box-shadow: 0 4px 16px rgba(37,99,235,.25) !important;
        }
        .app-container.light-mode .mobile-bottom-nav {
          background: #FFFFFF !important;
          border-top: 1px solid #DCE5F1 !important;
          box-shadow: 0 -4px 20px rgba(15,42,77,.08) !important;
        }

        /* 표 */
        .app-container.light-mode table th { background: #EEF3FB !important; color: #4B6585 !important; border-bottom: 1px solid #D6E1F0 !important; }
        .app-container.light-mode table td { color: #1E3A5F; }
        .app-container.light-mode tbody tr { border-top-color: #E6ECF5 !important; }
        .app-container.light-mode tbody tr:hover { background: #F0F5FC !important; }
        .app-container.light-mode *::-webkit-scrollbar-thumb { background: #C3D2E8; }

        /* 본문 배경: 어두운 네이비 → 흰색 */
        .app-container.light-mode .main-content :is(
          [style*="background: rgb(15, 34, 51)"]
        ) { background: #FFFFFF !important; }
        .app-container.light-mode .main-content :is(
          [style*="background: rgb(18, 42, 63)"],
          [style*="background: rgb(22, 50, 74)"],
          [style*="background: rgb(21, 44, 66)"]
        ) { background: #EAF1FB !important; }
        .app-container.light-mode .main-content :is(
          [style*="background: rgb(11, 28, 44)"],
          [style*="background: rgb(9, 24, 39)"],
          [style*="background: rgb(13, 24, 40)"],
          [style*="background: rgb(10, 29, 45)"],
          [style*="background: rgb(7, 19, 31)"],
          [style*="background: rgb(9, 26, 41)"],
          [style*="background: rgb(15, 32, 48)"],
          [style*="rgb(12, 33, 51)"]
        ) { background: #F3F7FC !important; }
        .app-container.light-mode .main-content [style*="background: rgb(30, 58, 95)"] { background: #DBEAFE !important; }

        /* 테두리 */
        .app-container.light-mode .main-content :is(
          [style*="solid rgb(39, 68, 96)"], [style*="solid rgb(31, 59, 84)"],
          [style*="solid rgb(22, 41, 60)"], [style*="solid rgb(38, 68, 95)"],
          [style*="solid rgb(49, 87, 117)"], [style*="solid rgb(26, 49, 70)"],
          [style*="solid rgb(20, 40, 58)"], [style*="solid rgb(24, 53, 77)"],
          [style*="dashed rgb(39, 68, 96)"]
        ) { border-color: #D6E1F0 !important; }

        /* 글자색: 연한 회색/하늘색 → 네이비/블루 */
        .app-container.light-mode .main-content [style*="color: rgb(231, 238, 245)"] { color: #0F2A4D !important; }
        .app-container.light-mode .main-content [style*="color: rgb(201, 218, 232)"] { color: #1E3A5F !important; }
        .app-container.light-mode .main-content :is([style*="color: rgb(159, 180, 199)"], [style*="color: rgb(183, 200, 214)"], [style*="color: rgb(219, 232, 243)"]) { color: #4B6585 !important; }
        .app-container.light-mode .main-content [style*="color: rgb(127, 151, 172)"] { color: #5B7392 !important; }
        .app-container.light-mode .main-content [style*="color: rgb(94, 134, 163)"] { color: #6F89A8 !important; }
        .app-container.light-mode .main-content [style*="color: rgb(56, 189, 248)"] { color: #1D4ED8 !important; }
        .app-container.light-mode .main-content [style*="color: rgb(125, 211, 252)"] { color: #2563EB !important; }

        /* 그래프 글자 */
        .app-container.light-mode .main-content text[fill="#B7C8D6"] { fill: #334E73; }
        .app-container.light-mode .main-content text[fill="#718CA2"] { fill: #5B7392; }

        /* 클래스로 색이 지정된 곳 */
        .app-container.light-mode .out-info-card,
        .app-container.light-mode .stock-pc-note,
        .app-container.light-mode .stock-pc-note-closed,
        .app-container.light-mode .stock-mobile-note,
        .app-container.light-mode .stock-mobile-note-closed,
        .app-container.light-mode .raw-manage-item-card { background: #F3F7FC !important; border-color: #D6E1F0 !important; }
        .app-container.light-mode .stock-pc-note,
        .app-container.light-mode .stock-pc-note-text,
        .app-container.light-mode .stock-mobile-note,
        .app-container.light-mode .stock-mobile-note-text { color: #0F2A4D !important; }
        .app-container.light-mode .out-found-name,
        .app-container.light-mode .stock-mobile-name { color: #1D4ED8 !important; }
        .app-container.light-mode .out-found-code,
        .app-container.light-mode .out-found-spec,
        .app-container.light-mode .stock-mobile-spec,
        .app-container.light-mode .raw-manage-card-code { color: #5B7392 !important; }
        .app-container.light-mode .raw-manage-card-meta b,
        .app-container.light-mode .raw-manage-card-title { color: #0F2A4D !important; }
        .app-container.light-mode .out-info-divider,
        .app-container.light-mode .out-found-stock { border-color: #DCE5F1 !important; }
        .app-container.light-mode .stock-issue-photo { background: #F3F7FC !important; border-color: #D6E1F0 !important; }
        
        /* 파도 + 선박 이미지 (헤더 공용) */
        .app-container.light-mode {
          --hero-img: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 520 100'%3E%3Cg fill='white'%3E%3Cpath fill-opacity='.10' d='M0 72 Q32 60 65 72 T130 72 T195 72 T260 72 T325 72 T390 72 T455 72 T520 72 V100 H0Z'/%3E%3Cpath fill-opacity='.14' d='M0 84 Q32 74 65 84 T130 84 T195 84 T260 84 T325 84 T390 84 T455 84 T520 84 V100 H0Z'/%3E%3Cpath fill-opacity='.22' d='M330 66 H440 L424 82 H348 Z'/%3E%3Crect fill-opacity='.22' x='360' y='50' width='44' height='16'/%3E%3Crect fill-opacity='.22' x='372' y='38' width='20' height='12'/%3E%3Crect fill-opacity='.22' x='396' y='28' width='5' height='22'/%3E%3C/g%3E%3C/svg%3E");
        }

        /* 각 화면 제목 영역: 파란 배경 + 이미지 */
        .app-container.light-mode .page-header {
          background: var(--hero-img) right bottom / auto 100% no-repeat,
                      linear-gradient(120deg, #1E40AF 0%, #2563EB 60%, #3B9BF5 100%) !important;
          border: none !important;
          border-radius: 16px;
          padding: 20px 26px !important;
          box-shadow: 0 8px 24px rgba(37,99,235,.22);
        }
        .app-container.light-mode .page-header h1 { color: #FFFFFF !important; }
        .app-container.light-mode .page-header > div { color: rgba(255,255,255,.82) !important; }

        /* 화면 전환 버튼 (밝은 화면일 때) */
        .app-container.light-mode .pc-sidebar .theme-toggle {
          background: #FFFFFF !important;
          border: 1px solid #D6E1F0 !important;
          color: #1E3A5F !important;
        }
        /* ===== 눈 편한 라이트: 흰색을 눌러서 밝기 낮춤 ===== */
        .app-container.light-mode {
          --bg-page: #E8ECF1;
          --bg-card-grad: #F4F6F9;
          --bg-card-flat: #F4F6F9;
          --border-card: #D2DAE5;
          --bg-input: #ECF0F5;
          --border-input: #C3CDDB;
          --bg-subtle: #E3E9F1;
          --border-subtle: #CDD6E3;
          --text-primary: #1B2B42;
          --border-sidebar: #D5DCE7;
          --table-hover: #E6ECF4;
          --card-shadow: 0 1px 2px rgba(15,42,77,.06), 0 4px 14px rgba(15,42,77,.05);
        }
        .app-container.light-mode { background: #E8ECF1 !important; }

        /* 왼쪽 메뉴 */
        .app-container.light-mode .pc-sidebar {
          background: linear-gradient(180deg, #EEF1F6 0%, #E3E9F1 100%) !important;
          border-right: 1px solid #D2DAE5 !important;
          box-shadow: none !important;
        }
        .app-container.light-mode .pc-sidebar > button:not([style*="linear-gradient"]),
        .app-container.light-mode .pc-sidebar .theme-toggle,
        .app-container.light-mode .pc-sidebar .sidebar-stock-summary > div {
          background: #F4F6F9 !important;
          border-color: #CDD6E3 !important;
        }

        /* 모바일 하단 메뉴 */
        .app-container.light-mode .mobile-bottom-nav {
          background: #EEF1F6 !important;
          border-top: 1px solid #D2DAE5 !important;
        }

        /* 본문 카드/박스 배경 */
        .app-container.light-mode .main-content :is(
          [style*="background: rgb(15, 34, 51)"]
        ) { background: #F4F6F9 !important; }
        .app-container.light-mode .main-content :is(
          [style*="background: rgb(11, 28, 44)"],
          [style*="background: rgb(9, 24, 39)"],
          [style*="background: rgb(13, 24, 40)"],
          [style*="background: rgb(10, 29, 45)"],
          [style*="background: rgb(7, 19, 31)"],
          [style*="background: rgb(9, 26, 41)"],
          [style*="background: rgb(15, 32, 48)"],
          [style*="rgb(12, 33, 51)"]
        ) { background: #EBEFF4 !important; }
        .app-container.light-mode .out-info-card,
        .app-container.light-mode .raw-manage-item-card { background: #EBEFF4 !important; }

        /* 표 머리글 */
        .app-container.light-mode table th { background: #E4E9F1 !important; }

        /* 파란 제목 영역/상단바: 채도·밝기 낮춤 */
        .app-container.light-mode .page-header,
        .app-container.light-mode .mobile-header {
          background: var(--hero-img) right bottom / auto 100% no-repeat,
                      linear-gradient(120deg, #223A78 0%, #2B55B5 60%, #4479C6 100%) !important;
          box-shadow: none !important;
        }

        /* 대시보드 제목이 흐리게 보이던 부분 */
        .app-container.light-mode .dash-fit h1 { color: #1B2B42 !important; }

        /* ===================================================
           PREMIUM UI POLISH (스타일만 변경 · 기능 영향 없음)
           지우면 원래대로 돌아갑니다
           =================================================== */
        .app-container {
          --card-radius: 16px;
          --card-shadow: 0 1px 0 rgba(255,255,255,.03) inset, 0 12px 30px -16px rgba(0,0,0,.55);
          --card-transition: box-shadow .25s ease, border-color .25s ease, transform .25s ease;
        }
        .app-container.light-mode {
          --card-shadow: 0 1px 2px rgba(15,42,77,.05), 0 10px 28px -14px rgba(15,42,77,.16);
        }

        /* 선택 영역, 스크롤바 */
        ::selection { background: rgba(59,130,246,.30); }
        * { scrollbar-width: thin; scrollbar-color: rgba(120,145,175,.35) transparent; }
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: rgba(120,145,175,.35); border-radius: 8px; border: 2px solid transparent; background-clip: padding-box; }
        ::-webkit-scrollbar-thumb:hover { background: rgba(120,145,175,.6); background-clip: padding-box; border: 2px solid transparent; }

        /* 카드: 형광 윗줄 대신 은은한 테두리 */
        .app-container [style*="border-top: 2px solid"] {
          border-top: 1px solid var(--border-card) !important;
        }
        .app-container .main-content .tab-panel > div > div[style*="border-radius"] {
          transition: var(--card-transition);
        }

        /* 화면 제목 영역 (어두운 화면): 테두리 대신 그라데이션 라인 */
        .app-container:not(.light-mode) .page-header {
          position: relative;
          border-bottom: none !important;
          padding-bottom: 16px !important;
        }
        .app-container:not(.light-mode) .page-header::after {
          content: "";
          position: absolute; left: 0; right: 0; bottom: 0; height: 1px;
          background: linear-gradient(90deg, #3B82F6 0%, rgba(59,130,246,.22) 38%, transparent 100%);
        }
        .app-container .page-header h1 { font-size: 24px !important; font-weight: 800 !important; }
        .app-container .page-header > div { font-size: 13px !important; opacity: .9; }

        /* 왼쪽 메뉴: 차분한 선택 표시 */
        .app-container .pc-sidebar .sidebar-nav button {
          border-radius: 10px !important;
          transition: background .18s ease, color .18s ease, transform .18s ease !important;
        }
        .app-container:not(.light-mode) .pc-sidebar .sidebar-nav button[style*="3px solid rgb(245, 166, 35)"] {
          background: linear-gradient(90deg, rgba(59,130,246,.18), rgba(59,130,246,.02)) !important;
          border-color: rgba(59,130,246,.35) !important;
          border-left: 3px solid #3B82F6 !important;
          color: #8FBBFF !important;
        }

        /* 표: 정돈된 머리글, 부드러운 줄 강조 */
        .app-container table th {
          font-size: 12px !important; font-weight: 650 !important;
          letter-spacing: 0 !important; text-transform: none !important;
        }
        .app-container tbody tr { transition: background .15s ease; }

        /* 입력창: 부드러운 전환 */
        .app-container input, .app-container select, .app-container textarea {
          transition: border-color .18s ease, box-shadow .18s ease, background .18s ease;
        }

        /* 팝업: 부드럽게 떠오르는 효과 */
        @keyframes modalPop {
          from { opacity: 0; transform: translateY(10px) scale(.97); }
          to   { opacity: 1; transform: none; }
        }
        .app-modal-overlay { animation: tabFade .18s ease; }
        .app-modal-overlay > div { animation: modalPop .26s cubic-bezier(.22,1,.36,1); }

        /* 버튼: 눌렀을 때 살짝 들어가는 느낌 */
        .app-container button { transition: background .16s ease, border-color .16s ease, box-shadow .16s ease, filter .16s ease, transform .12s ease; }
        .app-container button:active:not(:disabled) { transform: scale(.975); }

        /* 대시보드/카드 위에 올렸을 때 살짝 떠오르는 효과 (PC) */
        @media (min-width: 769px) {
          .dash-grid > div:hover { box-shadow: 0 16px 36px -16px rgba(0,0,0,.45); }
          .app-container.light-mode .dash-grid > div:hover { box-shadow: 0 16px 36px -16px rgba(15,42,77,.22); }
        }

        /* 모바일: 하단 메뉴를 더 가볍게 */
        @media (max-width: 768px) {
          .mobile-bottom-nav { border-top: none !important; box-shadow: 0 -10px 30px -12px rgba(0,0,0,.35) !important; }
          .app-container.light-mode .mobile-bottom-nav { box-shadow: 0 -10px 30px -14px rgba(15,42,77,.22) !important; }
        }

        /* ===== 출고/반납 화면: PC 2단 레이아웃 바로잡기 ===== */
        @media (min-width: 769px) {
          .outform-grid {
            grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
            align-items: start;
          }
          .outform-grid > .outform-main-col { grid-column: 1; grid-row: 1; }
          .outform-grid > .out-section-card {
            grid-column: 2; grid-row: 1;
            position: sticky; top: 16px;
            max-height: calc(100vh - 110px);
            overflow-y: auto;
          }
          .outform-grid > .out-section-divider,
          .outform-main-col .out-section-divider { display: none; }
        }

        /* ===================================================
           모바일 출고/반납 화면 고급화 (스타일만 변경)
           =================================================== */
        @media (max-width: 768px) {
          .outform-grid { gap: 14px !important; }
          .outform-grid .out-section-divider { display: none !important; }

          /* 카드: 둥글고 떠 있는 느낌 + 위쪽 포인트 라인 */
          .app-container .outform-grid .out-section-card {
            --oc: #38BDF8;
            position: relative;
            background: var(--bg-card-grad) !important;
            border: 1px solid var(--border-card) !important;
            border-radius: 18px !important;
            box-shadow: var(--card-shadow) !important;
            padding: 20px 14px 14px !important;
          }
          .app-container .outform-grid .out-section-card[style*="245, 166, 35"],
          .app-container .outform-grid .out-section-card[style*="F5A623" i] { --oc: #F5A623; }
          .app-container .outform-grid .out-section-card[style*="34, 211, 238"],
          .app-container .outform-grid .out-section-card[style*="22D3EE" i] { --oc: #22D3EE; }
          .app-container .outform-grid .out-section-card::before {
            content: "";
            position: absolute; top: 0; left: 22px; right: 22px; height: 3px;
            border-radius: 0 0 6px 6px;
            background: linear-gradient(90deg, var(--oc), transparent);
            pointer-events: none;
          }

          /* 스캔 박스: 은은한 점선 + 위쪽 빛 */
          .app-container .outform-grid .out-section-card > div[style*="dashed"] {
            border: 1px solid var(--border-card) !important;
            border: 1px solid color-mix(in srgb, var(--oc) 30%, var(--border-card)) !important;
            background:
              radial-gradient(120% 90% at 50% 0%, color-mix(in srgb, var(--oc) 13%, transparent), transparent 70%),
              var(--bg-input) !important;
            border-radius: 16px !important;
            padding: 22px 14px 18px !important;
          }
          .app-container .outform-grid .out-section-card > div[style*="dashed"] > button:not([role="switch"]) {
            min-height: 56px;
            font-size: 16px !important;
          }

          /* 버튼: 크고 둥글게 */
          .app-container .outform-grid .out-section-card button[style*="padding: 12px 20px"] {
            min-height: 50px;
            border-radius: 14px !important;
            font-size: 15px !important;
            font-weight: 800 !important;
          }

          /* 입력칸: 터치하기 편한 크기 (iOS 자동 확대 방지) */
          .app-container .outform-grid input:not([type="checkbox"]):not([type="file"]),
          .app-container .outform-grid select {
            height: 46px;
            border-radius: 12px !important;
            font-size: 16px !important;
          }
          .app-container .outform-form-card label > span:first-child,
          .app-container .outform-grid .out-form-card label > span:first-child {
            font-size: 12px !important;
            font-weight: 700 !important;
            letter-spacing: .02em !important;
            color: var(--text-muted) !important;
          }

          /* 선택한 자재 정보 박스 */
          .app-container .outform-grid .out-info-card {
            background: var(--bg-input) !important;
            border: 1px solid var(--border-card) !important;
            border-radius: 14px !important;
            padding: 12px !important;
          }
          .out-found-image { width: 56px; height: 56px; flex: 0 0 56px; border-radius: 12px; }
          .out-found-name { font-size: 16px; }

          /* 즐겨찾기: 옆으로 밀어서 보는 한 줄 */
          .app-container .outform-grid .out-favorite-bar {
            background: var(--bg-card-grad) !important;
            border: 1px solid var(--border-card) !important;
            border-radius: 16px !important;
            box-shadow: var(--card-shadow);
            padding: 10px 12px !important;
            flex-wrap: nowrap !important;
            overflow-x: auto;
            scrollbar-width: none;
            -webkit-overflow-scrolling: touch;
          }
          .out-favorite-bar::-webkit-scrollbar { display: none; }
          .out-favorite-bar > * { flex-shrink: 0; }

          /* 이력 목록: 카드 한 장씩, 정보는 줄바꿈 */
          .app-container .outform-grid .out-section-card div[style*="padding: 9px 14px"] {
            padding: 12px !important;
            border-radius: 12px !important;
            gap: 10px 12px !important;
            background: var(--bg-input) !important;
            border: 1px solid var(--border-card) !important;
          }
          .app-container .outform-grid .out-section-card div[style*="gap: 20px"] {
            flex-wrap: wrap;
            width: 100%;
            gap: 8px 18px !important;
          }
        }

        /* 출고/반납 스캔 박스 점선 제거 (PC) */
        .app-container .outform-grid .out-section-card > div[style*="dashed"] {
          border: 1px solid var(--border-card) !important;
        }

        /* ===================================================
           모바일 재고조회 화면 (스타일만 변경)
           =================================================== */
        @media (max-width: 768px) {
          /* 제목 영역 컴팩트 */
          .tab-panel:has(.stock-card) { overflow: visible; }
          .tab-panel:has(.stock-card) .page-header { padding: 12px 16px !important; margin-bottom: 10px !important; }
          .tab-panel:has(.stock-card) .page-header h1 { font-size: 19px !important; }
          .tab-panel:has(.stock-card) .page-header > div { display: none; }

          /* 검색 / 분류 버튼: 위에 고정 */
          .tab-panel:has(.stock-card) .page-header + div {
            position: sticky; top: 0; z-index: 20;
            padding: 10px !important; margin-bottom: 10px !important;
            border-radius: 14px !important;
            background: var(--bg-card-flat) !important;
            box-shadow: 0 8px 18px -12px rgba(0,0,0,.45) !important;
          }
          .tab-panel:has(.stock-card) .page-header + div > div { gap: 8px !important; }
          .tab-panel:has(.stock-card) .page-header + div input { height: 42px; font-size: 16px !important; border-radius: 12px !important; }

          /* 카드 */
          .app-container .stock-card {
            position: relative; overflow: hidden;
            padding: 12px 12px 12px 18px !important;
            border-radius: 16px !important;
            transition: transform .12s ease;
          }
          .app-container .stock-card:active { transform: scale(.99); }
          .app-container .stock-card::before {
            content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 5px; background: #35D08C;
          }
          .app-container .stock-card.st-warn::before { background: #F5A623; }
          .app-container .stock-card.st-danger::before { background: #EF5350; }

          .app-container .stock-card-mobile-layout { position: relative; gap: 10px; }
          .app-container .stock-mobile-top { gap: 12px; }
          .app-container .stock-mobile-image { width: 64px; height: 64px; flex: 0 0 64px; border-radius: 12px; }
          .app-container .stock-mobile-info { padding-right: 34px; }
          .app-container .stock-mobile-name {
            font-size: 15px; font-weight: 800; line-height: 1.3;
            display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
          }
          .app-container .stock-mobile-code {
            margin-top: 3px; font-size: 10.5px; color: var(--text-muted); word-break: break-all;
          }
          .app-container .stock-mobile-spec {
            margin-top: 3px; font-size: 11.5px; line-height: 1.4; color: var(--text-tertiary);
          }

          /* 즐겨찾기: 오른쪽 위 */
          .app-container .stock-mobile-favorite {
            position: absolute; top: -4px; right: -4px; width: 36px; height: 36px;
          }

          /* 아래 줄: 메모 + 수량 */
          .app-container .stock-mobile-bottom {
            border-top: 1px solid var(--border-card);
            padding-top: 10px; gap: 12px; align-items: center;
          }
          .app-container .stock-mobile-note-closed {
            height: 38px; border: none !important; border-radius: 10px;
            background: var(--bg-input) !important;
          }
          .app-container .stock-mobile-note-text { font-size: 13.5px; }
          .app-container .stock-mobile-note-empty { font-size: 12.5px; }
          .app-container .stock-mobile-note { height: 38px; font-size: 16px; border-radius: 10px; }

          .app-container .stock-mobile-quantity { font-size: 22px; line-height: 1; text-align: right; }
          .app-container .stock-mobile-quantity span { font-size: 11px; }
          .app-container .stock-mobile-safe {
            margin-top: 5px; font-size: 10.5px; font-weight: 500; color: var(--text-faint);
          }
        }

        /* ===================================================
           라이트 모드: 창/카드 구분선 또렷하게 (스타일만 변경)
           =================================================== */
        .app-container.light-mode {
          --border-card: #B6C3D6;
          --border-input: #A9B8CD;
          --border-subtle: #B6C3D6;
          --border-sidebar: #BAC7D9;
          --card-shadow: 0 1px 2px rgba(15,42,77,.10), 0 8px 22px -12px rgba(15,42,77,.26);
        }

        /* 화면 곳곳에 직접 적힌 연한 테두리 → 진하게 */
        .app-container.light-mode .main-content :is(
          [style*="solid rgb(39, 68, 96)"], [style*="solid rgb(31, 59, 84)"],
          [style*="solid rgb(22, 41, 60)"], [style*="solid rgb(38, 68, 95)"],
          [style*="solid rgb(49, 87, 117)"], [style*="solid rgb(26, 49, 70)"],
          [style*="solid rgb(20, 40, 58)"], [style*="solid rgb(24, 53, 77)"],
          [style*="dashed rgb(39, 68, 96)"]
        ) { border-color: #B6C3D6 !important; }

        /* 왼쪽 메뉴와 본문 경계 */
        .app-container.light-mode .pc-sidebar {
          border-right: 1px solid #AAB9CE !important;
          box-shadow: 4px 0 18px -10px rgba(15,42,77,.22) !important;
        }
        .app-container.light-mode .pc-sidebar > div:first-child { border-bottom: 1px solid #B6C3D6 !important; }
        .app-container.light-mode .pc-sidebar > button:not([style*="linear-gradient"]),
        .app-container.light-mode .pc-sidebar .theme-toggle,
        .app-container.light-mode .pc-sidebar .sidebar-stock-summary > div {
          border: 1px solid #B6C3D6 !important;
        }

        /* 표 */
        .app-container.light-mode table th { border-bottom: 1px solid #AAB9CE !important; }
        .app-container.light-mode tbody tr { border-top: 1px solid #CBD5E3 !important; }

        /* 입력칸 / 선택칸 */
        .app-container.light-mode input:not([type="checkbox"]):not([type="radio"]):not([type="file"]),
        .app-container.light-mode select,
        .app-container.light-mode textarea {
          border-color: #A9B8CD !important;
        }

        /* 팝업 */
        .app-container.light-mode .app-modal-overlay > div {
          border: 1px solid #A9B8CD !important;
          box-shadow: 0 24px 60px -12px rgba(15,42,77,.45) !important;
        }

        /* 모바일 위/아래 바 */
        .app-container.light-mode .mobile-bottom-nav {
          border-top: 1px solid #AAB9CE !important;
          box-shadow: 0 -8px 22px -12px rgba(15,42,77,.28) !important;
        }

        /* ===== 라이트 모드: 창 바깥(바탕) 색 진하게 ===== */
        .app-container.light-mode {
          --bg-page: #D6DDE8;
        }
        .app-container.light-mode { background: #D6DDE8 !important; }

        /* 왼쪽 메뉴: 바탕보다 살짝 밝게 해서 구분 */
        .app-container.light-mode .pc-sidebar {
          background: linear-gradient(180deg, #E4E9F1 0%, #D9E0EA 100%) !important;
        }

        /* 모바일 하단 메뉴 */
        .app-container.light-mode .mobile-bottom-nav {
          background: #E4E9F1 !important;
        }

        /* ===================================================
           🎄 크리스마스 이벤트 (모바일 출고/반납 · 기간 한정)
           =================================================== */
        .xmas-banner, .xmas-snow { display: none; }
        @keyframes xmasFall1 { from { transform: translateY(0); } to { transform: translateY(160px); } }
        @keyframes xmasFall2 { from { transform: translateY(0); } to { transform: translateY(110px); } }
        @keyframes xmasTwinkle { from { opacity: .45; } to { opacity: 1; } }

        @media (max-width: 768px) {
          .xmas-theme { --xc: #E53935; --snow: rgba(255,255,255,.95); }
          .app-container.light-mode .xmas-theme { --snow: rgba(110,150,210,.9); }

          /* 눈 내리는 효과 */
          .xmas-snow { display: block; position: fixed; inset: 0; overflow: hidden; pointer-events: none; z-index: 6; }
          .xmas-snow::before, .xmas-snow::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; opacity: .75; }
          .xmas-snow::before {
            top: -160px;
            background-image:
              radial-gradient(3px 3px at 20px 30px, var(--snow), transparent),
              radial-gradient(2px 2px at 60px 90px, var(--snow), transparent),
              radial-gradient(3px 3px at 110px 20px, var(--snow), transparent),
              radial-gradient(2px 2px at 150px 125px, var(--snow), transparent),
              radial-gradient(2.5px 2.5px at 185px 70px, var(--snow), transparent);
            background-size: 200px 160px;
            animation: xmasFall1 11s linear infinite;
          }
          .xmas-snow::after {
            top: -110px;
            background-image:
              radial-gradient(2px 2px at 15px 20px, var(--snow), transparent),
              radial-gradient(2.5px 2.5px at 70px 75px, var(--snow), transparent),
              radial-gradient(2px 2px at 105px 40px, var(--snow), transparent);
            background-size: 130px 110px;
            animation: xmasFall2 7s linear infinite;
          }

          /* 상단 배너 (기존 제목 대신 표시) */
          .xmas-theme > .page-header { display: none !important; }
          .xmas-banner {
            display: flex; align-items: center; gap: 12px; position: relative; overflow: hidden;
            margin-bottom: 14px; padding: 22px 16px 14px; border-radius: 18px; color: #fff;
            background: linear-gradient(120deg, #8E1B1B 0%, #C62828 45%, #1F7A4D 100%);
            box-shadow: 0 10px 26px -12px rgba(142,27,27,.65);
          }
          .xmas-banner b { display: block; font-size: 19px; font-weight: 800; color: #fff; }
          .xmas-banner small { display: block; margin-top: 3px; font-size: 11.5px; color: rgba(255,255,255,.88); }
          .xmas-banner::before {
            content: ""; position: absolute; top: 0; left: 0; right: 0; height: 10px;
            background:
              radial-gradient(circle at 9px 5px, #FFD54F 3px, transparent 4px) 0 0/72px 10px repeat-x,
              radial-gradient(circle at 27px 5px, #7CFFB2 3px, transparent 4px) 0 0/72px 10px repeat-x,
              radial-gradient(circle at 45px 5px, #FF8A80 3px, transparent 4px) 0 0/72px 10px repeat-x,
              radial-gradient(circle at 63px 5px, #82B1FF 3px, transparent 4px) 0 0/72px 10px repeat-x;
            animation: xmasTwinkle 1.5s ease-in-out infinite alternate;
          }

          /* 카드: 모드별 색 (출고=빨강, 반납=초록) + 눈 쌓인 윗부분 */
          .xmas-theme .out-section-card[style*="245, 166, 35"] { --xc: #E53935; }
          .xmas-theme .out-section-card[style*="34, 211, 238"] { --xc: #2E9E5B; }
          .app-container .xmas-theme .out-section-card {
            position: relative;
            background: var(--bg-card-grad) !important;
            border: 1px solid var(--xc) !important;
            border: 1px solid color-mix(in srgb, var(--xc) 50%, var(--border-card)) !important;
            border-radius: 18px !important;
            padding: 22px 14px 14px !important;
            box-shadow: 0 10px 26px -16px var(--xc) !important;
          }
          .app-container .xmas-theme .out-section-card::before {
            content: ""; position: absolute; top: 0; left: 18px; right: 18px; height: 9px;
            border-radius: 0; pointer-events: none;
            background: radial-gradient(circle at 11px 0, #fff 7px, transparent 8px) 0 0/22px 9px repeat-x;
            filter: drop-shadow(0 1px 1px rgba(15,42,77,.28));
          }
          .xmas-theme .out-section-card span[style*="59, 130, 246"] { background: var(--xc) !important; }

          /* 스캔 박스와 스캔 버튼 */
          .app-container .xmas-theme .out-section-card > div[style*="dashed"] {
            border: 1px solid var(--xc) !important;
            border: 1px solid color-mix(in srgb, var(--xc) 40%, var(--border-card)) !important;
            background:
              radial-gradient(120% 90% at 50% 0%, color-mix(in srgb, var(--xc) 14%, transparent), transparent 70%),
              var(--bg-input) !important;
            border-radius: 16px !important;
          }
          .xmas-theme .out-section-card > div[style*="dashed"] > button:not([role="switch"]) {
            background: linear-gradient(135deg, #E53935, #B71C1C) !important;
            border-color: #E53935 !important; color: #fff !important;
            box-shadow: 0 8px 18px -8px rgba(229,57,53,.75);
          }
          .xmas-theme .out-section-card[style*="34, 211, 238"] > div[style*="dashed"] > button:not([role="switch"]) {
            background: linear-gradient(135deg, #2E9E5B, #1B6B3C) !important;
            border-color: #2E9E5B !important;
            box-shadow: 0 8px 18px -8px rgba(46,158,91,.75);
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .xmas-snow::before, .xmas-snow::after, .xmas-banner::before { animation: none !important; }
        }

        /* ===================================================
           🎄 크리스마스 이벤트: 상단 바 + 하단 메뉴 (모바일 · 기간 한정)
           =================================================== */
        @keyframes xmasBulb { from { opacity: .5; } to { opacity: 1; } }

        @media (max-width: 768px) {
          /* ---- 상단 바 ---- */
          .app-container.xmas-on header.mobile-header {
            position: relative;
            overflow: hidden;
            background: linear-gradient(100deg, #6F1414 0%, #A32020 52%, #16603C 100%) !important;
            border-bottom: none !important;
            box-shadow: 0 6px 18px -8px rgba(111,20,20,.65) !important;
            backdrop-filter: none !important;
            -webkit-backdrop-filter: none !important;
          }
          .app-container.xmas-on header.mobile-header > div:first-child > span::before {
            content: "🎅 ";
          }
          /* 아래쪽 전구 줄 */
          .app-container.xmas-on header.mobile-header::after {
            content: "";
            position: absolute; left: 0; right: 0; bottom: 0; height: 9px;
            pointer-events: none;
            background:
              radial-gradient(circle at 9px 4px, #FFD54F 3px, transparent 4px) 0 0/72px 9px repeat-x,
              radial-gradient(circle at 27px 4px, #7CFFB2 3px, transparent 4px) 0 0/72px 9px repeat-x,
              radial-gradient(circle at 45px 4px, #FF8A80 3px, transparent 4px) 0 0/72px 9px repeat-x,
              radial-gradient(circle at 63px 4px, #82B1FF 3px, transparent 4px) 0 0/72px 9px repeat-x;
            animation: xmasBulb 1.5s ease-in-out infinite alternate;
          }

          /* ---- 하단 메뉴 ---- */
          .app-container.xmas-on nav.mobile-bottom-nav {
            background: linear-gradient(180deg, #17402B 0%, #102A24 100%) !important;
            border-top: none !important;
            box-shadow: 0 -10px 28px -12px rgba(0,0,0,.5) !important;
            backdrop-filter: none !important;
            -webkit-backdrop-filter: none !important;
          }
          .app-container.light-mode.xmas-on nav.mobile-bottom-nav {
            background: linear-gradient(180deg, #FFF8F5 0%, #FBEDE8 100%) !important;
            box-shadow: 0 -10px 26px -14px rgba(142,27,27,.38) !important;
          }
          /* 위쪽 사탕 지팡이 띠 */
          .app-container.xmas-on nav.mobile-bottom-nav::before {
            content: "";
            position: absolute; top: 0; left: 0; right: 0; height: 4px;
            pointer-events: none;
            background: repeating-linear-gradient(45deg, #E53935 0 8px, #FFFFFF 8px 16px);
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .app-container.xmas-on header.mobile-header::after { animation: none !important; }
        }

        /* ===================================================
           ❄️ 크리스마스 이벤트: 상단 바 = 눈 쌓인 흰색 (모바일 · 기간 한정)
           =================================================== */
        @media (max-width: 768px) {
          .app-container.xmas-on header.mobile-header {
            position: relative;
            overflow: visible !important;
            background:
              radial-gradient(2px 2px at 14% 32%, #BBD3EE, transparent),
              radial-gradient(2.5px 2.5px at 38% 66%, #C9DCF1, transparent),
              radial-gradient(2px 2px at 61% 26%, #BBD3EE, transparent),
              radial-gradient(2.5px 2.5px at 83% 62%, #C9DCF1, transparent),
              radial-gradient(2px 2px at 95% 30%, #BBD3EE, transparent),
              linear-gradient(180deg, #FFFFFF 0%, #E8F0FA 100%) !important;
            border-bottom: none !important;
            box-shadow: 0 6px 16px -10px rgba(40,70,120,.35) !important;
          }

          /* 아래로 소복이 쌓인 눈 */
          .app-container.xmas-on header.mobile-header::after {
            content: "";
            position: absolute; left: 0; right: 0; bottom: -9px; height: 10px;
            pointer-events: none;
            background: radial-gradient(circle at 11px 0, #FFFFFF 10px, transparent 11px) 0 0/22px 10px repeat-x;
            filter: drop-shadow(0 2px 2px rgba(40,70,120,.25));
            animation: none !important;
          }

          /* 제목 글자 */
          .app-container.xmas-on header.mobile-header > div:first-child > span {
            color: #1B2B42 !important;
          }

          /* 밝기/어둡기 전환 버튼 */
          .app-container.xmas-on header.mobile-header .theme-toggle {
            background: rgba(27,43,66,.06) !important;
            border: 1px solid rgba(27,43,66,.18) !important;
            color: #1B2B42 !important;
          }

          /* 소모 / 메모 버튼 */
          .app-container.xmas-on header.mobile-header > div:last-child > button {
            box-shadow: none !important;
          }
          .app-container.xmas-on header.mobile-header > div:last-child > button:nth-child(1) {
            background: #FFF3D1 !important;
            border: 1px solid #E5B34A !important;
            color: #7A4A00 !important;
          }
          .app-container.xmas-on header.mobile-header > div:last-child > button:nth-child(2) {
            background: #E3F7FB !important;
            border: 1px solid #5BC6DB !important;
            color: #0B6A80 !important;
          }
        }

                /* ===== 🎄 이벤트 상단 바: 글자·버튼 밀림 정리 (모바일) ===== */
        @media (max-width: 768px) {
          .app-container.xmas-on header.mobile-header {
            padding: 0 10px !important;
            gap: 8px;
            align-items: center;
          }

          /* 제목 앞 산타 이모지 제거 (폭 차지하던 원인) */
          .app-container.xmas-on header.mobile-header > div:first-child > span::before {
            content: none !important;
          }

          /* 왼쪽 묶음: 로고 + 제목 + 전환 버튼 */
          .app-container.xmas-on header.mobile-header > div:first-child {
            display: flex; align-items: center; gap: 6px;
            flex: 1 1 auto; min-width: 0;
          }
          .app-container.xmas-on header.mobile-header > div:first-child img {
            height: 28px !important; width: auto; flex-shrink: 0;
          }
          .app-container.xmas-on header.mobile-header > div:first-child > span {
            font-size: 16px !important;
            letter-spacing: 0.02em !important;
            white-space: nowrap;
            overflow: hidden; text-overflow: ellipsis;
            min-width: 0; flex: 0 1 auto;
          }
          .app-container.xmas-on header.mobile-header .theme-toggle {
            flex: 0 0 auto;
            width: 30px; height: 30px;
            padding: 0 !important; margin-left: 0 !important;
            display: flex; align-items: center; justify-content: center;
          }

          /* 오른쪽 묶음: 소모 / 메모 버튼 */
          .app-container.xmas-on header.mobile-header > div:last-child {
            display: flex; align-items: center; gap: 5px;
            flex: 0 0 auto;
          }
          .app-container.xmas-on header.mobile-header > div:last-child > button {
            height: 32px;
            padding: 0 9px !important;
            font-size: 11.5px !important;
            gap: 4px !important;
            white-space: nowrap;
            flex-shrink: 0;
            align-items: center; justify-content: center;
            border-radius: 9px !important;
          }
        }

        /* ===== 공정률: 판넬 세부 공정을 줄 아래로 펼치기 (블라인드) ===== */
        @keyframes blindDown { from { opacity: 0; max-height: 0; } to { opacity: 1; max-height: 1600px; } }
        .blind-open { overflow: hidden; animation: blindDown .35s ease; }
        .blind-open .app-modal-overlay { backdrop-filter: none; -webkit-backdrop-filter: none; animation: none; }
        .blind-open .app-modal-overlay > div,
        .app-container.light-mode .blind-open .app-modal-overlay > div {
          box-shadow: none !important; animation: none !important; border: none !important; border-radius: 0 !important;
        }
        .blind-open .prog-panel-wrap { flex: 0 1 auto !important; min-height: 0 !important; max-height: min(74vh, 820px); overflow: auto; }
        .blind-open .prog-panel-wrap > div { position: static !important; inset: auto !important; overflow: visible !important; }
        @media (prefers-reduced-motion: reduce) { .blind-open { animation: none; } }
        /* ===== PC: 틀은 고정, 목록만 스크롤 (자재마스터와 같은 방식) ===== */
        @media (min-width: 769px) {
          .tab-panel > .fixed-frame {
            display: flex; flex-direction: column;
            height: calc(100vh - 84px); min-height: 520px; overflow: hidden;
          }
          .tab-panel > .fixed-frame > * { flex-shrink: 0; }
          .tab-panel > .fixed-frame > .fixed-scroll {
            flex: 1 1 0; min-height: 0; flex-shrink: 1; overflow-y: auto;
          }
        }
        .app-container.light-mode .mobile-header .theme-toggle {
          background: rgba(255,255,255,.18) !important;
          border: 1px solid rgba(255,255,255,.45) !important;
          color: #FFFFFF !important;
        }
      `}</style>

      {/* PC 사이드바 */}
      <div className="pc-sidebar">
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "0 4px" }}>
          <div style={{ width: 38, height: 38, borderRadius: 10, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <img src="/Luxco.png" alt="Luxco" style={{ width: "250%", height: "300%", objectFit: "contain" }} />
          </div>
          <div>
            <div style={{ fontFamily: "Oswald, sans-serif", fontWeight: 700, fontSize: 18, letterSpacing: "0.02em" }}>선박 생산부</div>
            <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, color: "#5E86A3", letterSpacing: "0.08em" }}>부자재 관리 시스템</div>
          </div>
        </div>

        {/* [수정 2] 클릭 시 자재마스터 화면('master')으로 이동하도록 onClick 변경 */}
        {pendingUrgentCount > 0 && (
          <button
            onClick={() => goToTab("master")}
            style={{
              display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
              padding: "10px 14px", borderRadius: 8, border: "1px solid #EF535066",
              background: "linear-gradient(90deg, #3A1414, #1F0B0B)", cursor: "pointer",
              fontFamily: "'IBM Plex Mono', monospace",
            }}
          >
            <span style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, color: "#FF6B6B", fontWeight: 700 }}>
              🔔 긴급요청 대기중
            </span>
            <span style={{
              minWidth: 20, height: 20, padding: "0 5px", borderRadius: 999, background: "#EF5350",
              color: "#fff", fontSize: 11, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center",
            }}>
              {pendingUrgentCount}
            </span>
          </button>
        )}

        <button
          onClick={refreshAll}
          style={{
            display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
            padding: "10px 14px", borderRadius: 8, border: "1px solid #1F3B54", background: "#0F2233",
            cursor: "pointer", fontFamily: "'IBM Plex Mono', monospace",
          }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, color: "#35D08C" }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#35D08C" }} />
            Supabase 연동됨
          </span>
          <span style={{ fontSize: 11, color: refreshing ? "#F5A623" : "#7F97AC" }}>
            {refreshing ? "동기화..." : "↻ 새로고침"}
          </span>
        </button>

        <button
          className="pwa-install-share"
          onClick={() => setShowPwaInstall(true)}
          style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "10px 14px", borderRadius: 8, border: "1px solid #38BDF855", background: "#0B1C2C", color: "#7DD3FC", cursor: "pointer", fontFamily: "'IBM Plex Mono', monospace", fontSize: 12 }}
        >
          <span>📱 앱 설치 / QR</span><span style={{ color: "#5E86A3", fontSize: 10 }}>공유</span>
        </button>

        {true && (
        <button
          className="theme-toggle"
          onClick={toggleTheme}
          title="화면 테마 전환"
          style={{ padding: "10px 14px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
        >
          <span>{lightMode ? "☀️ 밝은 화면" : "🌙 어두운 화면"}</span>
          <span style={{ fontSize: 10, opacity: 0.7 }}>전환</span>
        </button>
        )}

                <nav className="sidebar-nav" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {NAV.filter((n) => !n.mobileTopOnly && (n.id === "settings" || !hiddenNavIds.includes(n.id))).map((n) => {
            const active = tab === n.id;
            const Icon = n.icon;
            return (
              <button
                key={n.id}
                onClick={() => goToTab(n.id)}
                style={{
                  display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", borderRadius: 8,
                  border: "1px solid " + (active ? "#F5A62355" : "transparent"),
                  background: active ? "linear-gradient(90deg, #F5A62322, transparent)" : "transparent",
                  color: n.locked ? "#4A6076" : (active ? "#F5A623" : "#9FB4C7"),
                  cursor: n.locked ? "not-allowed" : "pointer",
                  fontSize: 15,
                  fontFamily: "'IBM Plex Mono', monospace", fontWeight: 600, textAlign: "left",
                  borderLeft: active ? "3px solid #F5A623" : "3px solid transparent",
                  opacity: n.locked ? 0.55 : 1,
                }}
              >
                <Icon size={18} />
                {n.label}
                {n.locked && <Lock size={13} style={{ marginLeft: "auto", flexShrink: 0 }} />}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-stock-summary" style={{ position: "relative", zIndex: 1 }}>
          <Card style={{ padding: 16 }}>
            <SectionLabel>재고 요약</SectionLabel>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, fontFamily: "'IBM Plex Mono', monospace", fontSize: 13 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 7, color: "#9FB4C7" }}><Led status="danger" />부족</span>
                <b style={{ color: "#EF5350" }}>{alerts.length}</b>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 7, color: "#9FB4C7" }}><Led status="warn" />주의</span>
                <b style={{ color: "#F5A623" }}>{warns.length}</b>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 7, color: "#9FB4C7" }}><Led status="ok" />정상</span>
                <b style={{ color: "#35D08C" }}>{items.length - alerts.length - warns.length}</b>
              </div>
            </div>
          </Card>
        </div>
      </div>

      {/* 모바일 헤더 */}
      <header className="mobile-header">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <img src="/Luxco.png" alt="Luxco" style={{ height: 34, width: "auto", objectFit: "contain", display: "block" }} />
          <span style={{ fontFamily: "Rajdhani, Oswald, sans-serif", fontWeight: 700, fontSize: 18, letterSpacing: "0.06em", color: "#fff" }}>
            선박 생산부
          </span>        
          {true && (
          <button
            className="theme-toggle"
            onClick={toggleTheme}
            title="밝은색 / 어두운색 전환"
            style={{ padding: "5px 7px", fontSize: 14, marginLeft: 2, lineHeight: 1 }}
          >
            {lightMode ? "☀️" : "🌙"}
          </button>
          )}
        </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="theme-toggle"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="더보기 메뉴"
            aria-expanded={mobileMenuOpen}
            title="더보기"
            style={{
              position: "relative", width: 38, height: 38, padding: 0, borderRadius: 10,
              display: "flex", alignItems: "center", justifyContent: "center",
              ...(["progress", "shipIssue", "chat"].includes(tab) ? { boxShadow: "0 0 0 2px #F5A623" } : null),
            }}
          >
            <span style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              {[0, 1, 2].map((i) => (
                <span key={i} style={{ width: 4, height: 4, borderRadius: "50%", background: "currentColor" }} />
              ))}
            </span>
            {chatUnreadCount > 0 && (
              <span style={{ position: "absolute", top: 4, right: 4, width: 9, height: 9, borderRadius: "50%", background: "#EF4444", border: "1.5px solid #fff" }} />
            )}
          </button>
        </div>
      </header>

      {mobileMenuOpen && (
        <>
          <div onClick={() => setMobileMenuOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 9000 }} />
          <div
            style={{
              position: "fixed", top: 56, right: 8, zIndex: 9001, minWidth: 200, overflow: "hidden",
              background: "var(--bg-card-flat)", border: "1px solid var(--border-card)", borderRadius: 12,
              boxShadow: "0 14px 36px rgba(0,0,0,0.35)",
            }}
          >
            {[
              { id: "progress", label: "공정률 관리", Icon: ClipboardList },
              { id: "shipIssue", label: "호선 불출관리", Icon: Anchor },
              { id: "chat", label: "개인 메모", Icon: MessageCircle },
            ].map(({ id, label, Icon }, idx) => {
              const on = tab === id;
              const neon = TAB_NEON[id] || "#38BDF8";
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => { setMobileMenuOpen(false); goToTab(id); }}
                  style={{
                    display: "flex", alignItems: "center", gap: 12, width: "100%", padding: "14px 16px",
                    border: "none", borderTop: idx === 0 ? "none" : "1px solid var(--border-card)",
                    background: on ? `${neon}22` : "transparent", color: on ? neon : "var(--text-primary)",
                    fontSize: 15, fontWeight: 700, cursor: "pointer", textAlign: "left", whiteSpace: "nowrap",
                  }}
                >
                  <Icon size={19} color={neon} />
                  {label}
                  {id === "chat" && chatUnreadCount > 0 && (
                    <span style={{ marginLeft: "auto", minWidth: 18, height: 18, padding: "0 5px", borderRadius: 999, background: "#EF4444", color: "#fff", fontSize: 10.5, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>
                      {chatUnreadCount > 99 ? "99+" : chatUnreadCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}

      {/* 메인 영역 */}
      <main
        className="main-content"
      >
        {!ready ? (
          <div style={{ color: "#5E86A3", fontFamily: "'IBM Plex Mono', monospace", textAlign: "center", padding: 40 }}>Supabase 불러오는 중...</div>
        ) : (
          <div
            key={tab}
            className={`tab-panel${slideDir < 0 ? " dir-back" : ""}`}
            style={{
              "--tab-neon-border": `${TAB_NEON[tab] || "#274460"}55`,
              "--tab-neon-glow": `${TAB_NEON[tab] || "#274460"}45`,
              "--tab-neon-bg": `${TAB_NEON[tab] || "#274460"}0d`,
            }}
          >
                        {tab === "progress" && <Dashboard mode="progress" items={items} txs={txs} loadCumulativeOutTxs={loadCumulativeOutTxs} onDeleteTransactions={deleteTransactionRecords} onSelectAlertItem={() => {}} outFormSettings={outFormSettings} />}
                        {tab === "dashboard" && <Dashboard items={items} txs={txs} loadCumulativeOutTxs={loadCumulativeOutTxs} onDeleteTransactions={deleteTransactionRecords} onSelectAlertItem={(item) => { setMasterSearchPreset(item.code); goToTab("master"); }} />}
            {tab === "in" && <InboundView items={items} saveItems={saveItems} txs={txs} saveTxs={saveTxs} notify={notify} supabase={typeof supabase !== 'undefined' ? supabase : null} reloadItems={reloadItems} reloadTxs={reloadTxs} materialType="sub" />}
            {tab === "rawInbound" && <RawMaterialInboundView items={items} saveItems={saveItems} txs={txs} saveTxs={saveTxs} notify={notify} supabase={typeof supabase !== 'undefined' ? supabase : null} reloadItems={reloadItems} reloadTxs={reloadTxs} initialShip={rawManagePresetShip} onOpenReturn={(payload) => { const list = Array.isArray(payload?.items) ? payload.items : []; setRawManagePresetShip(payload?.ship || list[0]?.shipNo || ""); setRawManagePresetReturnItems(list); goToTab("return"); }} />}
            {tab === "out" && <OutForm items={items} saveItems={saveItems} txs={txs} saveTxs={saveTxs} notify={notify} outFormSettings={outFormSettings} presetItem={presetItem} onConsumePreset={() => setPresetItem(null)} reloadItems={reloadItems} reloadTxs={reloadTxs} urgentRequests={urgentRequests} addUrgentRequest={addUrgentRequest} presetTxMode={presetTxMode} />}
            {tab === "return" && <ReturnView items={items} saveItems={saveItems} txs={txs} saveTxs={saveTxs} notify={notify} outFormSettings={outFormSettings} initialShip={rawManagePresetShip} initialReturnItems={rawManagePresetReturnItems} onOpenRawInbound={() => goToTab("rawInbound")} />}
            {tab === "stock" && <StockView items={items} saveItems={saveItems} notify={notify} urgentRequests={urgentRequests} addUrgentRequest={addUrgentRequest} outFormSettings={outFormSettings} reloadItems={reloadItems} reloadTxs={reloadTxs} onSelectItem={(item) => { setPresetItem(item); goToTab("out"); }} />}
                        {tab === "master" && <MasterView items={items} txs={txs} saveItems={saveItems} notify={notify} urgentRequests={urgentRequests} resolveUrgentRequest={resolveUrgentRequest} cartItems={cartItems} addToCart={addToCart} removeFromCart={removeFromCart} clearCart={clearCart} searchPreset={masterSearchPreset} onConsumeSearchPreset={() => setMasterSearchPreset("")} />}
                        {tab === "borrow" && <BorrowView items={items} saveItems={saveItems} txs={txs} saveTxs={saveTxs} notify={notify} outFormSettings={outFormSettings} reloadItems={reloadItems} reloadTxs={reloadTxs} />}
            {tab === "consumable" && <ConsumableView outFormSettings={outFormSettings} items={items} saveItems={saveItems} txs={txs} saveTxs={saveTxs} notify={notify} urgentRequests={urgentRequests} addUrgentRequest={addUrgentRequest} reloadItems={reloadItems} reloadTxs={reloadTxs} />}
            {tab === "settings" && <OutFormSettingsView settings={outFormSettings} saveCategory={saveOutFormSettingCategory} notify={notify} hiddenNavIds={hiddenNavIds} toggleHiddenNav={toggleHiddenNav} />}
            {tab === "trash" && <TrashView items={items} saveItems={saveItems} notify={notify} reloadTxs={reloadTxs} />}
            {tab === "stale" && <StaleItemsView items={items} txs={txs} notify={notify} />}
            {tab === "shipIssue" && (
  <ShipIssueAdminView
    txs={txs}
    loadCumulativeOutTxs={loadCumulativeOutTxs}
    items={items}
    notify={notify}
    shipOptions={outFormSettings?.ships || []}
    projectList={outFormSettings?.projects || []}
    workerOptions={outFormSettings?.workers || []}
    reloadItems={reloadItems}
    reloadTxs={reloadTxs}
    onOpenOut={(m) => {
      const item = items.find(
        (i) => String(i.code).trim() === String(m.code).trim()
      );

      if (!item) {
        notify(`자재마스터에서 [${m.code}] 품목을 찾을 수 없습니다.`, "err");
        return;
      }
      setPresetTxMode("out");
      setPresetItem(item);
      goToTab("out");
    }}
    onOpenReturn={(m) => {
  const item = items.find(
    (i) => String(i.code).trim() === String(m.code).trim()
  );

  if (!item) {
    notify(`자재마스터에서 [${m.code}] 품목을 찾을 수 없습니다.`, "err");
    return;
  }

  setPresetTxMode("return");
  setPresetItem(item);
  goToTab("out");
}}
  />
)}
            {tab === "chat" && <ChatMemoView onClose={() => goToTab("out")} unreadCount={chatUnreadCount} onClearUnread={clearChatUnread} />}
          </div>
        )}
      </main>

      {/* 모바일 하단 탭 */}
          <nav className="mobile-bottom-nav">
        {["stock", "in", "out", "borrow", "consumable"].map((id) => {
          const n = NAV.find((item) => item.id === id);
          if (!n) return null;
          const active = tab === n.id;
          const Icon = n.icon;
          const neon = TAB_NEON[n.id] || "#7F97AC";
          const isOut = n.id === "out";
          const mobileLabel = n.id === "rawInbound" ? "원자재입고" : n.id === "consumable" ? "소모자재" : n.id === "shipIssue" ? "호선불출" : n.id === "progress" ? "공정률" : n.label;

          return (
            <button
              key={n.id}
              onClick={() => goToTab(n.id)}
              style={{
                background: isOut ? (active ? `${neon}28` : `${neon}14`) : "transparent",
                border: isOut ? `1px solid ${neon}${active ? "AA" : "55"}` : "none",
                borderRadius: isOut ? 12 : 0,
                color: n.locked ? "#4A6076" : (active ? neon : "#7F97AC"),
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: isOut ? 3 : 3,
                cursor: n.locked ? "not-allowed" : "pointer",
                minWidth: 0,
                padding: isOut ? "4px 3px" : "2px 1px",
                margin: isOut ? "4px 2px 7px" : 0,
                transform: isOut ? "translateY(-7px)" : "none",
                boxShadow: isOut ? (active ? `0 0 22px -7px ${neon}` : `0 0 14px -10px ${neon}`) : "none",
                opacity: n.locked ? 0.5 : 1,
              }}
            >
              {n.locked ? (
                <Lock size={isOut ? 22 : 15} color="#4A6076" />
              ) : (
                <Icon size={isOut ? 26 : 17} color={active ? neon : "#7F97AC"} />
              )}
              <span style={{
                fontSize: isOut ? 11.5 : 9.5,
                lineHeight: 1.1,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                maxWidth: "100%",
                fontFamily: "Inter, sans-serif",
                fontWeight: active || isOut ? 800 : 500,
              }}>
                {mobileLabel}
              </span>
            </button>
          );
        })}
      </nav>

      {pwaInstallEvent && (
        <button className="pwa-mobile-install" onClick={installPwa} style={{ position: "fixed", right: 12, bottom: 76, zIndex: 9990, alignItems: "center", gap: 6, padding: "9px 12px", borderRadius: 999, border: "1px solid #38BDF8", background: "#0F2233", color: "#7DD3FC", fontWeight: 800, fontSize: 12, boxShadow: "0 8px 24px #0008", cursor: "pointer" }}>📲 앱 설치</button>
      )}
      <PwaInstallModal open={showPwaInstall} onClose={() => setShowPwaInstall(false)} installApp={installPwa} canInstall={!!pwaInstallEvent} />
      <UpdateBanner show={updateAvailable} onUpdate={applyUpdate} onLater={dismissUpdate} />
      <ReleaseNoteModal />
      <Toast toast={toast} />
    </div>
  );
}
/* ---------------- 안전재고 미달 품목 모아보기 ---------------- */
function ShortageModal({ items, onClose, onSelectItem }) {
  const [level, setLevel] = useState("danger"); // "danger" = 부족만 / "all" = 부족 + 주의
  const [search, setSearch] = useState("");

  const dangerCount = useMemo(() => items.filter((i) => statusOf(i) === "danger").length, [items]);
  const warnCount = useMemo(() => items.filter((i) => statusOf(i) === "warn").length, [items]);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items
      .filter((i) => {
        const st = statusOf(i);
        if (level === "danger" ? st !== "danger" : st === "ok") return false;
        if (!q) return true;
        return [i.code, i.name, i.spec].some((v) => String(v || "").toLowerCase().includes(q));
      })
      .sort((a, b) => (Number(a.stock) / (Number(a.safety) || 1)) - (Number(b.stock) / (Number(b.safety) || 1)));
  }, [items, level, search]);

  const exportExcel = () => {
    if (list.length === 0) { alert("저장할 품목이 없습니다."); return; }
    const rows = list.map((i) => ({
      "자재코드": i.code,
      "품명": i.name,
      "규격/사양": i.spec || "",
      "단위": i.unit || "",
      "현재고": Number(i.stock) || 0,
      "안전재고": Number(i.safety) || 0,
      "부족수량": Math.max(0, (Number(i.safety) || 0) - (Number(i.stock) || 0)),
      "상태": STATUS_META[statusOf(i)].label,
    }));
    const fileBase = `MRO_안전재고미달_${nowStr().split(" ")[0]}`;

    if (window.XLSX) {
      const ws = window.XLSX.utils.json_to_sheet(rows);
      ws["!cols"] = [{ wch: 24 }, { wch: 32 }, { wch: 38 }, { wch: 8 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 8 }];
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, ws, "안전재고미달");
      window.XLSX.writeFile(wb, `${fileBase}.xlsx`);
      return;
    }

    // 엑셀 라이브러리를 아직 못 불러왔으면 CSV로 대신 저장
    const header = Object.keys(rows[0]).join(",") + "\n";
    const body = rows
      .map((r) => Object.values(r).map((v) => `"${csvSafe(v).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob(["\uFEFF" + header + body], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${fileBase}.csv`;
    link.click();
  };

  const chip = (id, label, color) => {
    const on = level === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => setLevel(id)}
        style={{
          height: 32, padding: "0 14px", borderRadius: 8, fontSize: 12.5, fontWeight: 700, cursor: "pointer",
          fontFamily: "'IBM Plex Mono', monospace", whiteSpace: "nowrap",
          border: `1px solid ${on ? color : "#1F3B54"}`,
          background: on ? `${color}1f` : "#0B1C2C",
          color: on ? color : "#7F97AC",
        }}
      >
        {label}
      </button>
    );
  };

  return (
    <div
      onClick={onClose}
      className="app-modal-overlay"
      style={{
        position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)",
        display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%", maxWidth: 960, maxHeight: "85vh", display: "flex", flexDirection: "column",
          background: "#0F2233", border: "1px solid #EF535066", borderRadius: 14, padding: 22,
          boxShadow: "0 0 26px -10px #EF5350",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 16, fontWeight: 700, color: "#FF6B6B" }}>
              <AlertTriangle size={18} /> 안전재고 미달 품목
            </div>
            <div style={{ fontSize: 11.5, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 3 }}>
              총 {list.length}종 · 행을 누르면 자재마스터에서 해당 코드를 검색합니다
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button
              type="button"
              onClick={exportExcel}
              disabled={list.length === 0}
              style={{
                display: "flex", alignItems: "center", gap: 6, padding: "8px 14px", borderRadius: 8,
                border: "1px solid #35D08C88", background: "#35D08C1f", color: "#35D08C",
                fontSize: 12.5, fontWeight: 700, fontFamily: "'IBM Plex Mono', monospace",
                cursor: list.length === 0 ? "not-allowed" : "pointer", opacity: list.length === 0 ? 0.45 : 1,
              }}
            >
              <Download size={14} />엑셀 저장
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="닫기"
              style={{ background: "none", border: "none", cursor: "pointer", color: "#7F97AC", display: "flex", padding: 6 }}
            >
              <X size={20} />
            </button>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
          {chip("danger", `부족 (${dangerCount})`, "#EF5350")}
          {chip("all", `부족 + 주의 (${dangerCount + warnCount})`, "#F5A623")}
          <input
            style={{ ...inputStyle, flex: 1, minWidth: 180, height: 34, padding: "4px 12px", fontSize: 13 }}
            placeholder="코드, 품명, 규격 검색"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div style={{ flex: 1, overflowY: "auto", border: "1px solid #1F3B54", borderRadius: 8 }}>
          {list.length === 0 ? (
            <EmptyState icon={CheckCircle2} text="조건에 해당하는 안전재고 미달 품목이 없습니다." color="#35D08C" />
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead style={{ position: "sticky", top: 0, background: "#0B1C2C", zIndex: 1 }}>
                <tr>
                  <th style={thStyle}>상태</th>
                  <th style={thStyle}>자재코드</th>
                  <th style={thStyle}>품명</th>
                  <th style={thStyle}>규격/사양</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>현재고</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>안전재고</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>부족수량</th>
                </tr>
              </thead>
              <tbody>
                {list.map((i) => {
                  const st = statusOf(i);
                  const shortage = Math.max(0, (Number(i.safety) || 0) - (Number(i.stock) || 0));
                  return (
                    <tr
                      key={i.code}
                      onClick={() => onSelectItem && onSelectItem(i)}
                      style={{ borderTop: "1px solid #14283A", cursor: onSelectItem ? "pointer" : "default" }}
                    >
                      <td style={tdStyle}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <Led status={st} size={9} />
                          <span style={{ color: STATUS_META[st].color, fontWeight: 700, fontSize: 11.5 }}>{STATUS_META[st].label}</span>
                        </span>
                      </td>
                      <td style={{ ...tdStyle, color: "#9FB4C7", fontFamily: "IBM Plex Mono", fontSize: 11.5 }}>{i.code}</td>
                      <td style={{ ...tdStyle, whiteSpace: "normal", wordBreak: "break-word", color: "#38BDF8", fontWeight: 600 }}>{i.name}</td>
                      <td style={{ ...tdStyle, whiteSpace: "normal", wordBreak: "break-word", color: "#9FB4C7" }}>{i.spec || "-"}</td>
                      <td style={{ ...tdStyle, textAlign: "right", fontFamily: "IBM Plex Mono", fontWeight: 700, color: STATUS_META[st].color }}>
                        {i.stock} {i.unit}
                      </td>
                      <td style={{ ...tdStyle, textAlign: "right", fontFamily: "IBM Plex Mono", color: "#7F97AC" }}>
                        {i.safety} {i.unit}
                      </td>
                      <td style={{ ...tdStyle, textAlign: "right", fontFamily: "IBM Plex Mono", fontWeight: 700, color: "#EF5350" }}>
                        {shortage} {i.unit}
                      </td>
                                          </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
/* ---------------- Dashboard ---------------- */
const PERIOD_META = {
  all:   { label: "누적" },
  day:   { label: "일 (오늘)" },
  week:  { label: "주 (이번 주)" },
  month: { label: "월 (이번 달)" },
};
/* ---------------- 대시보드: 직접 입력해서 고르는 호선 선택칸 ---------------- */
function DashShipCombo({ value, onChange, options }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value || "");
  const [typing, setTyping] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    setDraft(value || "");
    setTyping(false);
  }, [value]);

  useEffect(() => {
    const onOutside = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
        setTyping(false);
        setDraft(value || ""); // 고르지 않고 벗어나면 원래 호선으로 되돌림
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, [value]);

  const filtered = useMemo(() => {
    const q = typing ? draft.toLowerCase().trim() : "";
    return (options || []).filter((o) => !q || String(o).toLowerCase().includes(q));
  }, [options, draft, typing]);

  const pick = (o) => {
    onChange(o);
    setDraft(o);
    setTyping(false);
    setOpen(false);
  };

  const onEnter = () => {
    const q = draft.trim().toLowerCase();
    const exact = (options || []).find((o) => String(o).toLowerCase() === q);
    if (exact) pick(exact);
    else if (filtered.length >= 1) pick(filtered[0]);
  };

  return (
    <div ref={wrapRef} style={{ position: "relative", width: 124 }}>
      <input
        value={draft}
        placeholder="호선 입력"
        aria-label="호선 입력 또는 선택"
        autoComplete="off"
        onFocus={(e) => { setOpen(true); e.target.select(); }}
        onChange={(e) => { setDraft(e.target.value); setTyping(true); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); onEnter(); }
          if (e.key === "Escape") { setOpen(false); setTyping(false); setDraft(value || ""); e.currentTarget.blur(); }
        }}
        style={{
          width: "100%", background: "#0B1C2C", border: "1px solid #315775", color: "#38BDF8",
          padding: "6px 22px 6px 10px", borderRadius: 7, fontSize: 12, fontWeight: 700, outline: "none",
        }}
      />
      <span style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", pointerEvents: "none", color: "#7F97AC", fontSize: 9 }}>▼</span>
      {open && (
        <div style={{
          position: "absolute", top: "100%", left: 0, minWidth: "100%", zIndex: 100,
          background: "#0F2233", border: "1px solid #274460", borderRadius: 8,
          marginTop: 4, boxShadow: "0 8px 24px rgba(0,0,0,0.5)", maxHeight: 240, overflowY: "auto",
        }}>
          {filtered.length > 0 ? filtered.map((o) => (
            <div
              key={o}
              onMouseDown={(e) => { e.preventDefault(); pick(o); }}
              style={{
                padding: "8px 12px", cursor: "pointer", fontSize: 12.5, fontWeight: 600, color: "#E7EEF5",
                borderBottom: "1px solid #16293C", background: o === value ? "#1E3A5F" : "transparent",
              }}
            >
              {o}
            </div>
          )) : (
            <div style={{ padding: "8px 12px", fontSize: 12, color: "#5E86A3", whiteSpace: "nowrap" }}>일치하는 호선이 없습니다.</div>
          )}
        </div>
      )}
    </div>
  );
}
/* ---------------- 공정률: 판넬별 세부 공정 (엑셀 'PANEL 생산현황' 방식) ---------------- */
const PANEL_STAGES = [
  { k: "mat", label: "자재" },
  { k: "arr", label: "어렌지" },
  { k: "wire", label: "결선" },
  { k: "tb", label: "파워/TB" },
  { k: "insp", label: "검사" },
  { k: "fin", label: "마무리" },
  { k: "ship", label: "출고준비" },
];
const PANEL_STAGE_OPTIONS = ["미착수", "진행", "완료", "지연", "문제"];
const PANEL_SHIP_OPTIONS = ["미착수", "완료", "출고완료", "지연", "문제"]; // '완료' = 준비완료
// 공정률에 들어가는 단계 = 엑셀 수식(자재·어렌지·결선·파워TB 완료 수 ÷ 4)과 동일
const PANEL_PCT_STAGES = ["mat", "arr", "wire", "tb"];
// true 로 바꾸면 '자재·어렌지만 끝난 판넬'도 현재상태를 '진행'으로 표시 (엑셀 수식은 '미착수'로 나옴)
const PANEL_STARTED_AS_PROGRESS = false;
const PANEL_STATE_COLOR = {
  "미착수": "#5E86A3", "진행": "#38BDF8", "완료": "#35D08C",
  "출고완료": "#2DD4BF", "지연": "#F5A623", "문제": "#EF5350",
};
const PANEL_STATE_KEY = { "미착수": "idle", "진행": "prog", "완료": "done", "출고완료": "shipped", "지연": "delay", "문제": "problem" };

function stageOptionsOf(k) { return k === "ship" ? PANEL_SHIP_OPTIONS : PANEL_STAGE_OPTIONS; }

// 글자가 차지하는 대략적인 가로 길이(px) — 칸 너비를 글에 맞추는 데 사용
function textPx(s, base = 7.2) {
  return Array.from(String(s || "")).reduce((sum, ch) => {
    if (/[\u3131-\uD79D]/.test(ch)) return sum + base * 1.75; // 한글
    if (/[A-Z0-9]/.test(ch)) return sum + base * 1.15;        // 대문자 · 숫자
    return sum + base;
  }, 0);
}
function stateColorOf(s) { return PANEL_STATE_COLOR[s] || "#5E86A3"; }

function makePanel(rowId, name, order) {
  return { id: uid("PNL"), rowId, name, st: {}, rev: "", owner: "", memo: "", check: "", tag: "", order };
}

// 선급 / 선탑 표시
const FLAG_COLOR = { cls: "#F5C542", ride: "#C084FC" };

// 구분 (선급 / 선탑 / BOX) — 선택 안 하면 빈 칸
const PANEL_TAGS = ["선급", "선탑", "BOX"];
const TAG_COLOR = { "선급": "#F5C542", "선탑": "#C084FC", "BOX": "#38BDF8" };
function panelTagOf(p) {
  if (p.tag !== undefined && p.tag !== null) return String(p.tag);
  return p.cls ? "선급" : p.ride ? "선탑" : ""; // 예전에 켜 둔 값 이어받기
}

// 엑셀 '확인' 칸 글자에서 선급/선탑 읽기
function flagsFromCheck(text) {
  const t = String(text || "");
  return { tag: t.includes("선급") ? "선급" : t.includes("선탑") ? "선탑" : t.toUpperCase().includes("BOX") ? "BOX" : "" };
}

// 엑셀 '확인' 칸에 적을 글자 (켜진 선급/선탑 + 기존 글자)
function checkTextForExport(p) {
  const rest = String(p.check || "").replace(/선급|선탑|BOX/gi, "").replace(/[\s,/·]+/g, " ").trim();
  return [panelTagOf(p), rest].filter(Boolean).join(" ");
}

function comparePanels(a, b) {
  const ao = Number(a.order) || 0;
  const bo = Number(b.order) || 0;
  if (ao !== bo) return ao - bo;
  return String(a.name || "").localeCompare(String(b.name || ""), "ko", { numeric: true });
}

function panelPercent(p) {
  const s = p.st || {};
  if (s.ship === "출고완료") return 100;
  const done = PANEL_PCT_STAGES.filter((k) => s[k] === "완료").length;
  return Math.round((done / PANEL_PCT_STAGES.length) * 100);
}

function panelState(p) {
  const s = p.st || {};
  const vals = PANEL_STAGES.map((g) => s[g.k] || "미착수");
  if (s.ship === "출고완료") return "출고완료";
  if (vals.includes("문제")) return "문제";
  if (vals.includes("지연")) return "지연";
  if (panelPercent(p) >= 100) return "완료";
  if (vals.includes("진행")) return "진행";
  if (PANEL_STARTED_AS_PROGRESS && vals.includes("완료")) return "진행";
  return "미착수";
}

// 공정 한 줄의 공정률/상태를 판넬들로부터 계산
function rollupPanels(row, panels) {
  const count = { total: panels.length, idle: 0, prog: 0, done: 0, shipped: 0, delay: 0, problem: 0 };
  let sum = 0;
  panels.forEach((p) => {
    count[PANEL_STATE_KEY[panelState(p)]] += 1;
    sum += panelPercent(p);
  });
  const percent = panels.length ? Math.round(sum / panels.length) : 0;
  let status = "대기";
  if (row.status === "보류") status = "보류";
  else if (panels.length && count.shipped === panels.length) status = "납품완료";
  else if (percent > 0 || count.prog + count.done + count.shipped + count.delay + count.problem > 0) status = "작업중";
  return { percent, status, count };
}

// ship_issue_admin 에서 키 앞부분이 같은 것들을 1000건씩 끊어서 전부 가져오기
async function fetchProgByPrefix(prefix) {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("ship_issue_admin")
      .select("key, value")
      .like("key", `${prefix}%`)
      .order("key", { ascending: true })
      .range(from, from + 999);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return all;
}

// 입력칸: 글자를 다 쓰고 나갈 때(또는 Enter) 한 번만 저장
function PanelTextInput({ value, onCommit, placeholder, style, readOnly }) {
  const [draft, setDraft] = useState(value || "");
  const editingRef = useRef(false);
  useEffect(() => { if (!editingRef.current) setDraft(value || ""); }, [value]);
  const commit = () => {
    editingRef.current = false;
    const v = String(draft).trim();
    if (v !== String(value || "")) onCommit(v);
  };
  return (
    <input
      value={draft}
      readOnly={readOnly}
      placeholder={placeholder}
      onFocus={() => { editingRef.current = true; }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      style={{
        height: 26, padding: "2px 6px", fontSize: 12, borderRadius: 6, outline: "none",
        background: "#0B1C2C", border: "1px solid #1F3B54", color: "#E7EEF5", ...style,
      }}
    />
  );
}

// 문제 내용 메모칸 (엑셀 메모처럼 여러 줄 · 칸을 벗어나면 저장)
function PanelNoteBox({ value, onCommit, placeholder, autoFocus }) {
  const [draft, setDraft] = useState(value || "");
  const editingRef = useRef(false);
  useEffect(() => { if (!editingRef.current) setDraft(value || ""); }, [value]);
  const commit = () => {
    editingRef.current = false;
    const v = String(draft).trim();
    if (v !== String(value || "")) onCommit(v);
  };
  return (
    <textarea
      value={draft}
      rows={3}
      autoFocus={autoFocus}
      placeholder={placeholder || "무엇이 문제인지 적어 주세요 (칸 밖을 누르면 저장)"}
      onFocus={() => { editingRef.current = true; }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Escape") commit(); }}
      style={{
        width: "100%", boxSizing: "border-box", resize: "vertical", padding: "6px 8px", fontSize: 12, lineHeight: 1.45,
        borderRadius: 7, outline: "none", background: "#0B1C2C", border: "1px solid #EF535088", color: "#E7EEF5", fontFamily: "inherit",
      }}
    />
  );
}

/* ---------- 공정 게이지 (칸을 눌러 거기까지 완료) ---------- */
const GAUGE_DONE = ["완료", "출고완료"];

// 앞에서부터 연속으로 끝난 공정 수
function gaugeLevel(st) {
  let n = 0;
  for (const g of PANEL_STAGES) {
    if (GAUGE_DONE.includes((st || {})[g.k])) n += 1;
    else break;
  }
  return n;
}

// 칸 클릭 규칙
//  · 안 끝난 칸 → 그 칸까지 전부 완료
//  · 맨 끝 완료 칸을 다시 클릭 → 한 칸 되돌리기('진행')
//  · 앞쪽 완료 칸 → 게이지를 그 칸까지로 낮춤 (뒤쪽 완료는 미착수)
//  · 출고준비 칸: 완료 → 출고완료 → 진행(되돌리기)
const GAUGE_HOLD = ["문제", "지연"]; // 게이지가 건드리지 않는 상태

// 칸을 눌렀을 때 바뀔 상태를 계산합니다.
//  · 문제/지연 칸 → null (상태를 바꾸지 않고 선택창을 엽니다)
//  · 안 끝난 칸 → 이 칸과 앞쪽의 '미착수·진행' 칸만 완료로 (문제/지연 칸, 뒤쪽 칸은 그대로)
//  · 마지막으로 끝난 칸 → 한 칸만 '진행'으로 되돌리기
//  · 앞쪽 완료 칸 → 그 칸 뒤쪽 완료를 미착수로 낮춤 (확인창은 호출하는 쪽에서)
//  · 출고준비 칸: 완료 → 출고완료 → 진행
function gaugeClick(st, idx) {
  const cur = { ...(st || {}) };
  const last = PANEL_STAGES.length - 1;
  const key = PANEL_STAGES[idx].k;
  const val = cur[key] || "미착수";

  if (GAUGE_HOLD.includes(val)) return null;

  if (idx === last && GAUGE_DONE.includes(val)) {
    cur[key] = val === "출고완료" ? "완료" : "출고완료";
    return cur;
  }

  if (GAUGE_DONE.includes(val)) {
    let lastDone = -1;
    PANEL_STAGES.forEach((g, i) => { if (GAUGE_DONE.includes(cur[g.k])) lastDone = i; });
    if (idx === lastDone) { cur[key] = "진행"; return cur; }
    for (let j = idx + 1; j <= last; j++) {
      if (GAUGE_DONE.includes(cur[PANEL_STAGES[j].k])) cur[PANEL_STAGES[j].k] = "미착수";
    }
    return cur;
  }

  for (let j = 0; j <= idx; j++) {
    const k2 = PANEL_STAGES[j].k;
    const v2 = cur[k2] || "미착수";
    if (v2 === "미착수" || v2 === "진행") cur[k2] = "완료";
  }
  return cur;
}
function gaugeSegStyle(v) {
  const base = {
    flex: "0 0 78px",width: 78, minWidth: 78, height: 24, borderRadius: 5, padding: 0, cursor: "pointer", position: "relative",
    fontSize: 10.5, fontWeight: 800, whiteSpace: "nowrap", overflow: "hidden", lineHeight: 1,
  };
  if (v === "완료") return { ...base, background: "#35D08C", color: "#07151F", border: "1px solid #35D08C" };
  if (v === "출고완료") return { ...base, background: "#2DD4BF", color: "#07151F", border: "1px solid #2DD4BF" };
  if (v === "진행") return {
    ...base, color: "#7DD3FC", border: "1px solid #38BDF8",
    background: "repeating-linear-gradient(45deg, #38BDF840 0 6px, #38BDF81c 6px 12px)",
  };
  if (v === "지연") return { ...base, background: "#F5A623", color: "#241500", border: "1px solid #F5A623" };
  if (v === "문제") return { ...base, background: "#EF5350", color: "#FFFFFF", border: "1px solid #EF5350" };
  return { ...base, background: "#0B1C2C", color: "#4E6B82", border: "1px solid #1F3B54" };
}

function ProgressPanelsModal({ row, panels, onSave, onDelete, onClose, inline = false, readOnly = false }) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState([]);
  const [quickName, setQuickName] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [bulkStage, setBulkStage] = useState("wire");
  const [bulkStatus, setBulkStatus] = useState("완료");
  const [undo, setUndo] = useState(null); // { prev: 변경 전 판넬, label: 판넬명 }
  useEffect(() => {
    if (!undo) return undefined;
    const t = setTimeout(() => setUndo(null), 12000); // 12초 뒤 자동으로 사라짐
    return () => clearTimeout(t);
  }, [undo]);
  const [bulkTag, setBulkTag] = useState("선급");
  const [picker, setPicker] = useState(null); // { panelId, stageKey(null=전체), x, y }
  const [reqMenu, setReqMenu] = useState(null); // { panelId, x, y } 출고요청일 메뉴
  const pickerRef = useRef(null);
  pickerRef.current = picker;

  /* ---- 창 크기 조절 / 이동 / 최대화 ---- */
  const WIN_KEY = "panel:progPanelWinSize";
  const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const [win, setWin] = useState(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(WIN_KEY) || "null"); } catch {}
    const w = clampN(Number(saved && saved.w) || Math.min(1260, Math.round(vw * 0.98)), Math.min(560, vw - 16), vw - 16);
    const h = clampN(Number(saved && saved.h) || Math.round(vh * 0.9), Math.min(340, vh - 16), vh - 16);
    return { w, h, x: Math.round((vw - w) / 2), y: Math.round((vh - h) / 2) };
  });
  const winRef = useRef(win);
  winRef.current = win;
  const preMaxRef = useRef(null);

  const startWin = (e, mode) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const sx = e.clientX;
    const sy = e.clientY;
    const start = { ...winRef.current };
    preMaxRef.current = null;
    const move = (ev) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (mode === "move") {
        setWin({ ...start, x: clampN(start.x + dx, 80 - start.w, vw - 80), y: clampN(start.y + dy, 0, vh - 40) });
        return;
      }
      const minW = Math.min(560, vw - 16);
      const minH = Math.min(340, vh - 16);
      let w = start.w;
      let h = start.h;
      if (mode.includes("r")) w = clampN(start.w + dx, minW, Math.max(minW, vw - start.x - 4));
      if (mode.includes("b")) h = clampN(start.h + dy, minH, Math.max(minH, vh - start.y - 4));
      setWin({ ...start, w, h });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.style.userSelect = "";
      if (mode !== "move") {
        const cur = winRef.current;
        try { localStorage.setItem(WIN_KEY, JSON.stringify({ w: cur.w, h: cur.h })); } catch {}
      }
    };
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const toggleMax = () => {
    if (preMaxRef.current) { setWin(preMaxRef.current); preMaxRef.current = null; return; }
    preMaxRef.current = { ...winRef.current };
    setWin({ x: 8, y: 8, w: window.innerWidth - 16, h: window.innerHeight - 16 });
  };
  const fileRef = useRef(null);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      if (pickerRef.current) setPicker(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const roll = useMemo(() => rollupPanels(row, panels), [row, panels]);
  const cnt = roll.count;
  const issueCount = cnt.delay + cnt.problem;
  // 가장 긴 글에 맞춘 칸 너비 (판넬 이름 · 메모)
  const nameW = useMemo(
    () => Math.min(380, Math.max(110, Math.ceil(panels.reduce((m, p) => Math.max(m, textPx(p.name, 8.4)), 0)) + 26)),
    [panels]
  );
  const memoW = useMemo(
    () => Math.min(480, Math.max(110, Math.ceil(panels.reduce((m, p) => Math.max(m, textPx(p.memo, 7.4)), 0)) + 26)),
    [panels]
  );
  const nextOrder = () => panels.reduce((m, p) => Math.max(m, Number(p.order) || 0), 0) + 1;

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return panels.filter((p) => {
      if (q && !`${p.name} ${p.owner} ${p.memo} ${p.rev} ${p.check}`.toLowerCase().includes(q)) return false;
      if (filter === "all") return true;
      const s = panelState(p);
      if (filter === "issue") return s === "지연" || s === "문제";
      if (String(filter).startsWith("tag:")) return panelTagOf(p) === String(filter).slice(4);

      return s === filter;
    });
  }, [panels, search, filter]);

  const selectedPanels = panels.filter((p) => selected.includes(p.id));
  const allVisibleChecked = visible.length > 0 && visible.every((p) => selected.includes(p.id));
  const pickerPanel = picker ? panels.find((p) => p.id === picker.panelId) : null;
    const reqPanel = reqMenu ? panels.find((p) => p.id === reqMenu.panelId) : null;
  const reqDday = (d) => {
    const t = new Date(`${d}T00:00:00`).getTime();
    if (Number.isNaN(t)) return "";
    const n = new Date();
    const today = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
    const diff = Math.round((t - today) / 86400000);
    return diff === 0 ? "D-Day" : diff > 0 ? `D-${diff}` : `D+${-diff}`;
  };

  const setField = (p, key, v) => onSave([{ ...p, [key]: v }]);
  const todayStr = () => nowStr().slice(0, 10);
  // 출고완료가 되면 출고일을 오늘로 자동 등록 (이미 날짜가 있으면 유지), 출고완료가 아니면 날짜 삭제
  const shipPatch = (p, st) => (st.ship === "출고완료" ? { shipDate: p.shipDate || todayStr() } : { shipDate: "" });
  const setStage = (p, k, v) => {
    const st = { ...(p.st || {}), [k]: v };
    onSave([{ ...p, st, ...shipPatch(p, st) }]);
  };

  // 검사신청: 버튼을 누르면 작성완료 (예전에 글자로 적어 둔 값은 작성완료로 인정)
  const inspDone = (p) => (p.inspReq !== undefined && p.inspReq !== null ? !!p.inspReq : !!String(p.owner || "").trim());
  const toggleInsp = (p) => {
    if (readOnly) return;
    const next = !inspDone(p);
    onSave([{ ...p, inspReq: next, inspReqAt: next ? nowStr() : "", owner: "" }]);
  };
  const setNote = (p, k, v) => onSave([{ ...p, notes: { ...(p.notes || {}), [k]: v } }]);
  const setTag = (p, v) => onSave([{ ...p, tag: v, cls: false, ride: false }]);
  const setTagBulk = (v) => {
    if (!selectedPanels.length) return;
    onSave(selectedPanels.map((p) => ({ ...p, tag: v, cls: false, ride: false })));
  };

  // 게이지 칸 클릭
    const onGaugeClick = (p, idx, e) => {
    if (readOnly) return;
    const st = p.st || {};
    const next = gaugeClick(st, idx);

    // 문제/지연 칸: 상태는 그대로 두고 메모 · 상태 선택창을 연다
    if (next === null) {
      openPicker(e, p, PANEL_STAGES[idx].k);
      return;
    }

    // 앞쪽 완료 칸을 눌러 뒤쪽 완료를 지우게 되는 경우만 확인
    const g = PANEL_STAGES[idx];
    const lost = PANEL_STAGES.filter((x) => GAUGE_DONE.includes(st[x.k]) && !GAUGE_DONE.includes(next[x.k])).length;
    const lowering = lost > 0 && GAUGE_DONE.includes(st[g.k]) && GAUGE_DONE.includes(next[g.k]);
    if (lowering && !window.confirm(
      `[${p.name}] '${g.label}'까지로 게이지를 낮춥니다.\n뒤쪽 완료 ${lost}개 공정이 '미착수'로 바뀝니다. 계속할까요?`
    )) return;

    setUndo({ prev: p, label: p.name }); // 방금 변경을 되돌릴 수 있게 보관
    onSave([{ ...p, st: next, ...shipPatch(p, next) }]);
  };

  const openPicker = (e, p, stageKey) => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    setPicker({ panelId: p.id, stageKey, x: r.left, y: r.bottom + 4 });
  };

  const setAllStages = (p, status) => {
    const st = {};
    PANEL_STAGES.forEach((g) => { st[g.k] = status; });
    onSave([{ ...p, st, ...shipPatch(p, st) }]);
  };

  const addOne = () => {
    const name = quickName.trim();
    if (!name) return;
    if (panels.some((p) => String(p.name).trim().toLowerCase() === name.toLowerCase())) {
      alert("이미 같은 이름의 판넬이 있습니다.");
      return;
    }
    onSave([makePanel(row.id, name, nextOrder())]);
    setQuickName("");
  };

  const addMany = () => {
    const names = pasteText.split(/\r?\n/).map((l) => l.split("\t")[0].trim()).filter(Boolean);
    const exists = new Set(panels.map((p) => String(p.name).trim().toLowerCase()));
    const seen = new Set();
    let order = nextOrder() - 1;
    const created = [];
    names.forEach((n) => {
      const key = n.toLowerCase();
      if (exists.has(key) || seen.has(key)) return;
      seen.add(key);
      order += 1;
      created.push(makePanel(row.id, n, order));
    });
    if (!created.length) { alert("새로 추가할 판넬이 없습니다. (이미 있는 이름은 제외됩니다)"); return; }
    onSave(created);
    setPasteText("");
    setPasteOpen(false);
  };

  const applyBulk = () => {
    if (!selectedPanels.length) return;
    if (!stageOptionsOf(bulkStage).includes(bulkStatus)) {
      alert(`'${PANEL_STAGES.find((g) => g.k === bulkStage).label}' 공정에는 '${bulkStatus}' 상태를 쓸 수 없습니다.`);
      return;
    }
    onSave(selectedPanels.map((p) => {
      const st = { ...(p.st || {}), [bulkStage]: bulkStatus };
      return { ...p, st, ...shipPatch(p, st) };
    }));
  };

  const deleteSelected = () => {
    if (!selectedPanels.length) return;
    if (!window.confirm(`선택한 판넬 ${selectedPanels.length}개를 삭제할까요?`)) return;
    onDelete(selectedPanels);
    setSelected([]);
  };

  /* ---- 엑셀 불러오기 ('PANEL 생산현황' 시트 형식) ---- */
  const importExcel = (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if (!window.XLSX) { alert("엑셀 기능을 불러오지 못했습니다. 새로고침 후 다시 시도해주세요."); return; }
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const wb = window.XLSX.read(new Uint8Array(evt.target.result), { type: "array" });
        const norm = (v) => String(v ?? "").replace(/[\s\u00A0]/g, "").toUpperCase();

        let picked = null;
        for (const sheetName of wb.SheetNames) {
          const data = window.XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: "", raw: false, blankrows: false });
          for (let r = 0; r < Math.min(data.length, 40); r++) {
            const cells = (data[r] || []).map(norm);
            const nameIdx = cells.findIndex((c) => c === "PANEL명" || c === "판넬명" || c === "패널명" || c === "PANEL" || c === "판넬");
            if (nameIdx >= 0 && cells.some((c) => c.includes("어렌지") || c.includes("결선"))) {
              picked = { data, hdr: r, cells, nameIdx };
              break;
            }
          }
          if (picked) break;
        }
        if (!picked) { alert("'PANEL명' 열과 공정(어렌지·결선) 열이 있는 시트를 찾지 못했습니다."); return; }

        const find = (fn) => picked.cells.findIndex(fn);
        const col = {
          ship: find((c) => c === "호선"),
          mat: find((c) => c.includes("자재")),
          arr: find((c) => c.includes("어렌지")),
          wire: find((c) => c.includes("결선")),
          tb: find((c) => c.includes("파워") || c.includes("TB")),
          insp: find((c) => c.includes("검사")),
          fin: find((c) => c.includes("마무리")),
          shipPrep: find((c) => c.includes("출고준비")),
          rev: find((c) => c.includes("REV")),
          owner: find((c) => c.includes("담당자") || c.includes("검사신청")),
          memo: find((c) => c.includes("메모")),
          check: find((c) => c.includes("확인")),
        };

        const body = picked.data.slice(picked.hdr + 1);
        const shipKey = String(row.ship || "").trim();
        const byShip = col.ship >= 0 && shipKey ? body.filter((r) => String(r[col.ship] ?? "").trim() === shipKey) : [];
        const useRows = byShip.length ? byShip : body;

        const cell = (r, idx) => (idx >= 0 ? String(r[idx] ?? "").trim() : "");
        const stat = (v, isShip) => {
          const s = String(v ?? "").trim();
          return (isShip ? PANEL_SHIP_OPTIONS : PANEL_STAGE_OPTIONS).includes(s) ? s : "미착수";
        };

        const parsed = new Map();
        useRows.forEach((r) => {
          const name = cell(r, picked.nameIdx);
          if (!name) return;
          parsed.set(name.toLowerCase(), {
            name,
            st: {
              mat: stat(cell(r, col.mat)), arr: stat(cell(r, col.arr)), wire: stat(cell(r, col.wire)),
              tb: stat(cell(r, col.tb)), insp: stat(cell(r, col.insp)), fin: stat(cell(r, col.fin)),
              ship: stat(cell(r, col.shipPrep), true),
            },
            rev: cell(r, col.rev), owner: cell(r, col.owner), memo: cell(r, col.memo), check: cell(r, col.check),
            ...flagsFromCheck(cell(r, col.check)),
          });
        });
        if (!parsed.size) { alert("가져올 판넬 행이 없습니다."); return; }

        const existing = new Map(panels.map((p) => [String(p.name).trim().toLowerCase(), p]));
        let order = panels.reduce((m, p) => Math.max(m, Number(p.order) || 0), 0);
        let overwrite = 0;
        const list = [];
        parsed.forEach((v, key) => {
          const old = existing.get(key);
          if (old) {
            overwrite += 1;
            const extra = {};
            if (col.rev >= 0) extra.rev = v.rev;
            if (col.owner >= 0) extra.owner = v.owner;
            if (col.memo >= 0) extra.memo = v.memo;
            if (col.check >= 0) extra.check = v.check;
            list.push({ ...old, st: v.st, ...extra, tag: panelTagOf(old) || v.tag || "", cls: false, ride: false });
          } else {
            order += 1;
            list.push({ ...makePanel(row.id, v.name, order), ...v });
          }
        });

        const note = byShip.length ? `\n(엑셀의 '${shipKey}' 호선 행만 가져옵니다)` : "";
        if (!window.confirm(
          `엑셀에서 판넬 ${list.length}개를 불러옵니다.${note}\n\n이미 있는 같은 이름 ${overwrite}개는 엑셀 값으로 덮어씁니다.\n진행할까요?`
        )) return;
        onSave(list);
      } catch (err) {
        console.error("판넬 엑셀 불러오기 오류:", err);
        alert("엑셀 파일을 처리하는 중 오류가 발생했습니다.");
      }
    };
    reader.readAsArrayBuffer(file);
  };

  /* ---- 엑셀 내보내기 (원본 'PANEL 생산현황' 열 순서와 같게) ---- */
  const exportExcel = () => {
    if (!window.XLSX) { alert("엑셀 기능을 불러오지 못했습니다. 새로고침 후 다시 시도해주세요."); return; }
    if (!panels.length) return;
    const data = panels.map((p) => {
      const s = p.st || {};
      return {
        "호선": row.ship || "",
        "PANEL명": p.name,
        "자재": s.mat || "미착수",
        "어렌지": s.arr || "미착수",
        "결선": s.wire || "미착수",
        "파워 및 TB": s.tb || "미착수",
        "검사": s.insp || "미착수",
        "마무리 작업": s.fin || "미착수",
        "출고준비": s.ship || "미착수",
        "진행률": panelPercent(p) / 100,
        "현재상태": panelState(p),
        "출고일": p.shipDate || "",
        "출고요청일": p.shipReqDate || "",
        "최종 REV": p.rev || "",
        "검사신청": inspDone(p) ? "OK" : "",
        "메모": p.memo || "",
        "확인": checkTextForExport(p),
        "문제 내용": PANEL_STAGES
          .filter((g) => String((p.notes || {})[g.k] || "").trim())
          .map((g) => `${g.label}: ${String(p.notes[g.k]).trim()}`)
          .join(" / "),
      };
    });
    const ws = window.XLSX.utils.json_to_sheet(data);
    data.forEach((_, i) => { const c = ws[`J${i + 2}`]; if (c) c.z = "0%"; });
    ws["!cols"] = [8, 26, 8, 8, 8, 10, 8, 10, 10, 8, 10, 10, 10, 24, 10].map((w) => ({ wch: w }));
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, "PANEL 생산현황");
    const safe = (v) => String(v || "").replace(/[\\/:*?"<>|]/g, "_");
    window.XLSX.writeFile(wb, `MRO_판넬공정_${safe(row.ship)}${row.project ? `_${safe(row.project)}` : ""}_${nowStr().split(" ")[0]}.xlsx`);
  };

  const filters = [
    { id: "all", l: `전체 ${cnt.total}` },
    { id: "미착수", l: `미착수 ${cnt.idle}` },
    { id: "진행", l: `진행 ${cnt.prog}` },
    { id: "완료", l: `완료 ${cnt.done}` },
    { id: "출고완료", l: `출고완료 ${cnt.shipped}` },
    { id: "issue", l: `지연·문제 ${issueCount}` },
    ...PANEL_TAGS.map((t) => ({ id: `tag:${t}`, l: `${t} ${panels.filter((p) => panelTagOf(p) === t).length}` })),

  ];
  const btnSm = { padding: "3px 10px", fontSize: 11.5, height: 28 };
  const selStyle = { height: 26, background: "#0B1C2C", border: "1px solid #274460", color: "#C9DAE8", borderRadius: 7, padding: "0 6px", fontSize: 12, outline: "none" };
  const thS = { padding: "4px 6px", fontSize: 11, fontWeight: 600 };
  const flagBtn = (on, color) => ({
    width: 38, height: 24, borderRadius: 6, fontSize: 11, fontWeight: 800, cursor: "pointer", padding: 0,
    color: on ? "#07151F" : "#4E6B82", background: on ? color : "#0B1C2C", border: `1px solid ${on ? color : "#1F3B54"}`,
  });
  const tdS = { padding: "2px 4px" };
  const hintText = "공정률 = (자재·어렌지·결선·파워TB 완료 수 ÷ 4), 출고완료면 100%\n칸 클릭 = 거기까지 완료 · 마지막 완료 칸 다시 클릭 = 한 칸 되돌리기 · 우클릭 또는 ⋯ = 지연/문제 등 선택";

  return (
    <div
      className="app-modal-overlay"
      onMouseDown={(e) => { if (!inline && e.target === e.currentTarget) onClose(); }}
      style={inline ? undefined : { position: "fixed", inset: 0, background: "rgba(6,14,22,0.82)", zIndex: 320 }}
    >
      <div style={inline
        ? { width: "100%", display: "flex", flexDirection: "column", background: "transparent", padding: 0 }
        : { position: "absolute", left: win.x, top: win.y, width: win.w, height: win.h, boxSizing: "border-box", overflow: "hidden", display: "flex", flexDirection: "column", background: "#0F2233", border: "1px solid #38BDF866", borderRadius: 14, padding: 18, boxShadow: "0 20px 50px rgba(0,0,0,0.55)" }}>

        {!inline && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 10, flexShrink: 0 }}>
            <div
              onPointerDown={(e) => startWin(e, "move")}
              onDoubleClick={toggleMax}
              title="끌어서 이동 · 더블클릭: 최대화"
              style={{ fontSize: 16, fontWeight: 800, color: "#7DD3FC", flex: 1, cursor: "move", userSelect: "none", touchAction: "none" }}
            >
              🧩 판넬별 공정 · {row.ship || "-"}{row.project ? ` / ${row.project}` : ""}
              <span style={{ marginLeft: 10, fontSize: 11, fontWeight: 500, color: "#7F97AC" }}>{row.vendor || ""}{row.due ? ` · 납기 ${row.due}` : ""}</span>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={toggleMax}
                title="최대화 / 원래 크기"
                style={{ marginLeft: 10, padding: "1px 9px", height: 22, borderRadius: 6, border: "1px solid #315775", background: "#122B40", color: "#8FCBE8", fontSize: 11, cursor: "pointer", verticalAlign: "middle" }}
              >⛶ 최대화</button>
            </div>
            <button type="button" onClick={onClose} aria-label="닫기"
              style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4, display: "flex" }}>
              <X size={22} />
            </button>
          </div>
        )}

        {/* 한 줄 툴바: 필터 · 평균 · 추가 · 엑셀 · 검색 · 접기 */}
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 6, flexShrink: 0 }}>
          {filters.map((f) => {
            const on = filter === f.id;
            const c = f.id === "all" ? "#9FB4C7" : f.id === "issue" ? "#EF5350" : String(f.id).startsWith("tag:") ? (TAG_COLOR[String(f.id).slice(4)] || "#9FB4C7") : stateColorOf(f.id);
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                style={{
                  padding: "3px 9px", borderRadius: 7, fontSize: 11, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap", height: 26,
                  border: `1px solid ${on ? c : "#1F3B54"}`, background: on ? `${c}22` : "#0B1C2C", color: on ? c : "#7F97AC",
                }}
              >{f.l}</button>
            );
          })}

          <span
            title={hintText}
            style={{
              display: "inline-flex", alignItems: "center", gap: 6, padding: "0 10px", height: 26, borderRadius: 7,
              border: "1px solid #1F3B54", background: "#0B1C2C", fontSize: 11, color: "#7F97AC", cursor: "help",
            }}
          >
            평균
            <span style={{ width: 64, height: 6, borderRadius: 3, background: "#12293D", overflow: "hidden", display: "inline-block" }}>
              <span style={{ display: "block", width: `${roll.percent}%`, height: "100%", background: "#F5A623" }} />
            </span>
            <b style={{ color: "#F5A623", fontFamily: "IBM Plex Mono" }}>{roll.percent}%</b>
            <span style={{ color: "#5E86A3" }}>ⓘ</span>
          </span>


          {!readOnly ? (
            <>
              <input
                value={quickName}
                onChange={(e) => setQuickName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addOne(); } }}
                placeholder="판넬명 입력 후 Enter"
                style={{ background: "#0B1C2C", border: "1px solid #315775", color: "#E7EEF5", padding: "0 10px", borderRadius: 7, fontSize: 12, outline: "none", width: 170, height: 28, marginLeft: "auto" }}
              />
              <Btn onClick={addOne} style={btnSm}><Plus size={13} />추가</Btn>
              <Btn variant="subtle" onClick={() => setPasteOpen((v) => !v)} style={btnSm}>📋 붙여넣기</Btn>
              <input ref={fileRef} type="file" accept=".xlsx,.xls" style={{ display: "none" }} onChange={importExcel} />
              <Btn variant="subtle" onClick={() => fileRef.current && fileRef.current.click()} style={btnSm}><Upload size={13} />불러오기</Btn>
            </>
          ) : (
            <span style={{ marginLeft: "auto", fontSize: 11.5, color: "#7DD3FC", fontWeight: 700 }}>👁 읽기전용</span>
          )}
          <Btn variant="subtle" onClick={exportExcel} disabled={!panels.length} style={btnSm}><Download size={13} />내보내기</Btn>
          <div style={{ position: "relative" }}>
            <Search size={12} color="#5E86A3" style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="판넬 · 담당자 · 메모"
              style={{ background: "#0B1C2C", border: "1px solid #315775", color: "#E7EEF5", padding: "0 10px 0 25px", borderRadius: 7, fontSize: 12, outline: "none", width: 160, height: 28 }}
            />
          </div>
          {inline && (
            <Btn variant="ghost" onClick={onClose} style={btnSm}>▲ 접기</Btn>
          )}
        </div>

        {pasteOpen && (
          <div style={{ marginBottom: 6, padding: 8, background: "#0B1C2C", border: "1px solid #274460", borderRadius: 9, flexShrink: 0 }}>
            <div style={{ fontSize: 11.5, color: "#7F97AC", marginBottom: 5 }}>
              엑셀에서 판넬명 열을 복사해서 붙여넣으세요. 한 줄에 판넬 하나씩 추가됩니다. (이미 있는 이름은 건너뜁니다)
            </div>
            <textarea
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              rows={4}
              placeholder={"LGSP-1\nLGSP-2S\nLGSP-2P"}
              style={{ ...inputStyle, resize: "vertical", fontSize: 13 }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
              <Btn variant="ghost" onClick={() => setPasteOpen(false)} style={btnSm}>닫기</Btn>
              <Btn onClick={addMany} style={btnSm}>판넬 추가</Btn>
            </div>
          </div>
        )}

        {/* 선택한 판넬 한 번에 변경 */}
        {!readOnly && selectedPanels.length > 0 && (
          <div style={{
            display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6, padding: "4px 10px", flexShrink: 0,
            background: "#3B82F61a", border: "1px solid #3B82F666", borderRadius: 9,
          }}>
            <b style={{ color: "#7DB4FF", fontSize: 12 }}>선택 {selectedPanels.length}개</b>
            <select value={bulkStage} onChange={(e) => setBulkStage(e.target.value)} style={selStyle}>
              {PANEL_STAGES.map((g) => <option key={g.k} value={g.k}>{g.label}</option>)}
            </select>
            <span style={{ color: "#7F97AC", fontSize: 12 }}>공정을</span>
            <select value={bulkStatus} onChange={(e) => setBulkStatus(e.target.value)} style={selStyle}>
              {["미착수", "진행", "완료", "출고완료", "지연", "문제"].map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
            <Btn onClick={applyBulk} style={btnSm}>적용</Btn>
            <span style={{ width: 1, height: 18, background: "#3B82F666" }} />
            <select value={bulkTag} onChange={(e) => setBulkTag(e.target.value)} style={selStyle}>
              {PANEL_TAGS.map((t) => <option key={t} value={t}>{t}</option>)}
              <option value="">(비우기)</option>
            </select>
            <Btn variant="subtle" onClick={() => setTagBulk(bulkTag)} style={btnSm}>구분 적용</Btn>
            <Btn variant="danger" onClick={deleteSelected} style={{ ...btnSm, marginLeft: "auto" }}><Trash2 size={12} />선택 삭제</Btn>
            <Btn variant="ghost" onClick={() => setSelected([])} style={btnSm}>선택 해제</Btn>
          </div>
        )}

        {/* 표 */}
        {panels.length === 0 ? (
          <div style={{ flex: 1, minHeight: 160 }}>
            <EmptyState icon={ScanLine} text="등록된 판넬이 없습니다. 위에서 판넬명을 입력하거나, 붙여넣기 · 불러오기로 한 번에 등록하세요." color="#5E86A3" />
          </div>
        ) : (
          <div className="prog-panel-wrap" style={{ position: "relative", flex: 1, minHeight: 260, border: "1px solid #1F3B54", borderRadius: 9, background: "#091827" }}>
            <div style={{ position: "absolute", inset: 0, overflow: "auto" }}>
              <table style={{ width: "100%", minWidth: 1100 }}>
                <thead style={{ position: "sticky", top: 0, zIndex: 2, background: "#0B1C2C" }}>
                  <tr style={{ color: "#5E86A3" }}>
                    <th style={{ ...thS, width: 28, textAlign: "center" }}>
                      <input
                        type="checkbox"
                        checked={allVisibleChecked}
                        disabled={readOnly}
                        onChange={(e) => setSelected(e.target.checked ? Array.from(new Set([...selected, ...visible.map((p) => p.id)])) : selected.filter((id) => !visible.some((p) => p.id === id)))}
                      />
                    </th>
                    <th style={{ ...thS, width: 30, textAlign: "center" }}>No</th>
                    <th style={{ ...thS, width: 64, textAlign: "center" }}>구분</th>

                    <th style={{ ...thS, width: nameW }}>판넬</th>
                    <th style={{ ...thS, minWidth: 480 }} title={hintText}>
                      공정 게이지
                      <span style={{ marginLeft: 8, fontWeight: 400, fontSize: 10.5, color: "#4E6B82" }}>
                        칸 클릭 = 거기까지 완료 · 다시 클릭 = 되돌리기 · 우클릭 = 지연/문제
                      </span>
                    </th>
                    <th style={{ ...thS, width: 52, textAlign: "right" }}>진행률</th>
                    <th style={{ ...thS, width: 70 }}>현재상태</th>
                    <th style={{ ...thS, width: 124 }}>출고일</th>
                    <th style={{ ...thS, width: 58 }}>REV</th>
                    <th style={{ ...thS, width: 96, textAlign: "center" }}>검사신청</th>

                    <th style={{ ...thS, minWidth: memoW }}>메모</th>
                    <th style={{ ...thS, width: 28 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((p, idx) => {
                    const st = p.st || {};
                    const pct = panelPercent(p);
                    const state = panelState(p);
                    const sc = stateColorOf(state);
                    const sel = selected.includes(p.id);
                    return (
                      <tr key={p.id} style={{ background: sel ? "rgba(59,130,246,0.10)" : undefined }}>
                        <td style={{ ...tdS, textAlign: "center" }}>
                          <input type="checkbox" disabled={readOnly} checked={sel} onChange={() => setSelected((prev) => (prev.includes(p.id) ? prev.filter((x) => x !== p.id) : [...prev, p.id]))} />
                        </td>
                        <td style={{ ...tdS, textAlign: "center", color: "#5E86A3", fontFamily: "IBM Plex Mono", fontSize: 11 }}>{idx + 1}</td>
                        <td style={{ ...tdS, textAlign: "center" }}>
                          {(() => {
                            const tg = panelTagOf(p);
                            const tc = TAG_COLOR[tg];
                            return (
                              <select
                                value={tg}
                                onChange={(e) => setTag(p, e.target.value)}
                                title="구분 선택 (선택 안 하면 빈 칸)"
                                disabled={readOnly}
                                style={{
                                  width: 64, height: 26, padding: "0 3px", borderRadius: 6, fontSize: 11.5, fontWeight: 800,
                                  cursor: "pointer", outline: "none", textAlign: "center", textAlignLast: "center",
                                  color: tc || "#E7EEF5", background: tc ? `${tc}22` : "#0B1C2C", border: `1px solid ${tc ? `${tc}88` : "#1F3B54"}`,
                                }}
                              >
                                <option value="" style={{ background: "#0F2233", color: "#E7EEF5" }}></option>
                                {PANEL_TAGS.map((t) => (
                                  <option key={t} value={t} style={{ background: "#0F2233", color: "#E7EEF5" }}>{t}</option>
                                ))}
                              </select>
                            );
                          })()}
                        </td>
                        <td
                          style={tdS}
                          onContextMenu={(e) => {
                            if (readOnly) return;
                            e.preventDefault();
                            setReqMenu({ panelId: p.id, x: e.clientX, y: e.clientY });
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <PanelTextInput readOnly={readOnly} value={p.name} onCommit={(v) => { if (v) setField(p, "name", v); }} style={{ width: nameW - 8, fontWeight: 700, color: "#38BDF8" }} />

                          </div>
                        </td>
                        <td style={tdS}>
                          <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                            {PANEL_STAGES.map((g, gi) => {
                              const v = st[g.k] || "미착수";
                              const noteTxt = String((p.notes || {})[g.k] || "").trim();
                              const text = (
                                <>
                                  {g.k === "ship" && v === "출고완료" ? "출고완료" : g.k === "ship" && v === "완료" ? "준비완료" : g.label}
                                  {noteTxt && (
                                    <span style={{ position: "absolute", top: 0, right: 0, width: 0, height: 0, borderTop: "8px solid #FFE08A", borderLeft: "8px solid transparent" }} />
                                  )}
                                </>
                              );
                              return (
                                <button
                                  key={g.k}
                                  type="button"
                                  onClick={(e) => onGaugeClick(p, gi, e)}
                                  onContextMenu={(e) => openPicker(e, p, g.k)}
                                  title={`${g.label}: ${v}${noteTxt ? `\n📝 ${noteTxt}` : ""}\n클릭 = 여기까지 완료 / 다시 클릭 = 되돌리기 / 우클릭 = 상태 선택`}
                                  style={{ ...gaugeSegStyle(v), marginRight: gi === 3 ? 6 : 0, ...(readOnly ? { cursor: "default" } : null) }}
                                >
                                  {text}
                                </button>
                              );
                            })}
                            <button
                              type="button"
                              onClick={(e) => openPicker(e, p, null)}
                              title="모든 공정 상태 선택 (지연 · 문제 표시, 전체 완료/초기화)"
                              style={{ ...(readOnly ? { display: "none" } : null), width: 24, height: 24, marginLeft: 4, borderRadius: 6, border: "1px solid #274460", background: "#0B1C2C", color: "#9FB4C7", cursor: "pointer", fontSize: 13, lineHeight: 1, padding: 0, flexShrink: 0 }}
                            >⋯</button>
                                                        {p.shipReqDate && (() => {
                              const shipped = st.ship === "출고완료";
                              const dd = reqDday(p.shipReqDate);
                              const late = !shipped && dd.startsWith("D+");
                              const c = shipped ? "#2DD4BF" : late ? "#EF5350" : "#FBBF24";
                              return (
                                <span
                                  title="출고요청일 (판넬명 우클릭으로 변경)"
                                  style={{
                                    marginLeft: 6, flexShrink: 0, whiteSpace: "nowrap", padding: "3px 10px",
                                    borderRadius: "12px 12px 12px 3px", fontSize: 11, fontWeight: 800,
                                    color: c, background: `${c}1f`, border: `1px solid ${c}88`,
                                  }}
                                >
                                  🚚 출고요청일 {String(p.shipReqDate).slice(5)}{shipped ? " · 출고완료" : ` · ${dd}`}
                                </span>
                              );
                            })()}
                            {(() => {
                              const issues = PANEL_STAGES.filter((g) => ["문제", "지연"].includes(st[g.k]) && String((p.notes || {})[g.k] || "").trim());
                              if (!issues.length) return null;
                              const summary = issues.map((g) => `${g.label}: ${String(p.notes[g.k]).trim()}`).join(" / ");
                              return (
                                <span
                                  title={summary}
                                  style={{ marginLeft: 6, maxWidth: 190, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 10.5, color: "#FF8A80", flexShrink: 0 }}
                                >
                                  ⚠ {summary}
                                </span>
                              );
                            })()}
                          </div>
                        </td>
                        <td style={{ ...tdS, textAlign: "right" }}>
                          <b style={{ fontFamily: "IBM Plex Mono", fontSize: 13, color: pct >= 100 ? "#35D08C" : "#E7EEF5" }}>{pct}%</b>
                        </td>
                        <td style={tdS}>
                          <span style={{ fontSize: 11, fontWeight: 700, padding: "1px 8px", borderRadius: 999, color: sc, background: `${sc}1f`, whiteSpace: "nowrap" }}>{state}</span>
                        </td>
                       <td style={tdS}>
                          {st.ship === "출고완료" && (
                            <input
                              type="date"
                              value={p.shipDate || ""}
                              onChange={(e) => setField(p, "shipDate", e.target.value)}
                              title="출고일 (출고완료를 선택하면 오늘 날짜가 자동으로 들어갑니다)"
                              disabled={readOnly}
                              style={{
                                height: 26, width: 118, padding: "0 4px", fontSize: 11.5, borderRadius: 6, outline: "none",
                                background: "#0B1C2C", border: "1px solid #2DD4BF88", color: "#7EE7D8", colorScheme: "dark",
                              }}
                            />
                          )}
                        </td>
                        <td style={tdS}><PanelTextInput readOnly={readOnly} value={p.rev} onCommit={(v) => setField(p, "rev", v)} style={{ width: 52 }} /></td>
                        <td style={{ ...tdS, textAlign: "center" }}>
                          {(() => {
                            const done = inspDone(p);
                            return (
                              <button
                                type="button"
                                onClick={() => toggleInsp(p)}
                                title={done ? `작성완료${p.inspReqAt ? ` · ${p.inspReqAt}` : ""} (다시 누르면 취소)` : "검사신청서를 작성한 뒤 누르세요"}
                                style={{
                                  width: 86, height: 26, borderRadius: 6, fontSize: 11.5, fontWeight: 800, cursor: "pointer", padding: 0,
                                  color: done ? "#07151F" : "#9FB4C7", background: done ? "#35D08C" : "#0B1C2C",
                                  border: `1px solid ${done ? "#35D08C" : "#315775"}`,
                                }}
                              >
                                {done ? "✔ 작성완료" : "확인"}
                              </button>
                            );
                          })()}
                        </td>
                        
                        <td style={tdS}><PanelTextInput readOnly={readOnly} value={p.memo} onCommit={(v) => setField(p, "memo", v)} style={{ width: memoW - 8 }} /></td>
                        <td style={{ ...tdS, textAlign: "center" }}>
                          <button
                            type="button"
                            onClick={() => { if (window.confirm(`[${p.name}] 판넬을 삭제할까요?`)) { onDelete([p]); setSelected((prev) => prev.filter((x) => x !== p.id)); } }}
                            title="삭제"
                            style={{ background: "none", border: "none", color: "#EF5350", cursor: "pointer", padding: 3, display: readOnly ? "none" : "flex" }}
                          ><Trash2 size={13} /></button>
                        </td>
                      </tr>
                    );
                  })}
                  {visible.length === 0 && (
                    <tr><td colSpan={12} style={{ textAlign: "center", padding: 20, color: "#5E86A3" }}>조건에 해당하는 판넬이 없습니다.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

       {!inline && (
          <>
            <div onPointerDown={(e) => startWin(e, "r")} style={{ position: "absolute", top: 44, right: 0, bottom: 20, width: 8, cursor: "ew-resize", touchAction: "none", zIndex: 5 }} />
            <div onPointerDown={(e) => startWin(e, "b")} style={{ position: "absolute", left: 0, right: 20, bottom: 0, height: 8, cursor: "ns-resize", touchAction: "none", zIndex: 5 }} />
            <div
              onPointerDown={(e) => startWin(e, "rb")}
              title="끌어서 크기 조절"
              style={{
                position: "absolute", right: 0, bottom: 0, width: 22, height: 22, cursor: "nwse-resize", touchAction: "none", zIndex: 6,
                display: "flex", alignItems: "flex-end", justifyContent: "flex-end", padding: 3, color: "#5E86A3", fontSize: 12, lineHeight: 1, userSelect: "none",
              }}
            >◢</div>
          </>
        )}

        {undo && (
          <div style={{
            position: "absolute", left: "50%", bottom: 16, transform: "translateX(-50%)", zIndex: 30,
            display: "flex", alignItems: "center", gap: 10, padding: "8px 12px 8px 14px", borderRadius: 10,
            background: "#0F2233", border: "1px solid #38BDF8", boxShadow: "0 10px 28px rgba(0,0,0,0.5)",
            fontSize: 12.5, color: "#E7EEF5", whiteSpace: "nowrap",
          }}>
            <span>[{undo.label}] 공정이 변경되었습니다</span>
            <button
              type="button"
              onClick={() => { onSave([undo.prev]); setUndo(null); }}
              style={{ padding: "3px 11px", borderRadius: 7, border: "1px solid #38BDF8", background: "#38BDF822", color: "#7DD3FC", fontWeight: 800, fontSize: 12, cursor: "pointer" }}
            >↩ 되돌리기</button>
            <button
              type="button"
              onClick={() => setUndo(null)}
              aria-label="닫기"
              style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 2, display: "flex" }}
            ><X size={14} /></button>
          </div>
        )}
        {reqMenu && reqPanel && (
          <>
            <div
              onMouseDown={() => setReqMenu(null)}
              onContextMenu={(e) => { e.preventDefault(); setReqMenu(null); }}
              style={{ position: "fixed", inset: 0, zIndex: 2400 }}
            />
            <div
              style={{
                position: "fixed", zIndex: 2500, width: 240, padding: 12, borderRadius: 10,
                left: Math.max(8, Math.min(reqMenu.x, window.innerWidth - 256)),
                top: Math.max(8, Math.min(reqMenu.y, window.innerHeight - 170)),
                background: "#0F2233", border: "1px solid #FBBF2488", boxShadow: "0 14px 36px rgba(0,0,0,0.55)",
              }}
            >
              <div style={{ fontSize: 12.5, fontWeight: 800, color: "#FBBF24", marginBottom: 2 }}>🚚 출고요청일</div>
              <div style={{ fontSize: 11.5, color: "#9FB4C7", marginBottom: 8, wordBreak: "break-word" }}>{reqPanel.name}</div>
              <input
                type="date"
                autoFocus
                value={reqPanel.shipReqDate || ""}
                onChange={(e) => { setField(reqPanel, "shipReqDate", e.target.value); setReqMenu(null); }}
                style={{ width: "100%", height: 32, padding: "0 8px", fontSize: 13, borderRadius: 7, outline: "none", background: "#0B1C2C", border: "1px solid #FBBF2488", color: "#E7EEF5", colorScheme: "dark" }}
              />
              {reqPanel.shipReqDate && (
                <button
                  type="button"
                  onClick={() => { setField(reqPanel, "shipReqDate", ""); setReqMenu(null); }}
                  style={{ width: "100%", marginTop: 8, padding: "6px 0", borderRadius: 7, border: "1px solid #EF535088", background: "#EF53501a", color: "#FF8A80", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
                >
                  출고요청일 지우기
                </button>
              )}
            </div>
          </>
        )}
        {/* 상태 선택 팝업 (우클릭 또는 ⋯) */}
        {picker && pickerPanel && (
          <>
            <div
              onMouseDown={() => setPicker(null)}
              onContextMenu={(e) => { e.preventDefault(); setPicker(null); }}
              style={{ position: "fixed", inset: 0, zIndex: 2400 }}
            />
            <div
              style={{
                position: "fixed", zIndex: 2500, width: 330,
                left: Math.max(8, Math.min(picker.x, window.innerWidth - 340)),
                top: Math.max(8, Math.min(picker.y, window.innerHeight - (picker.stageKey ? 260 : 460))),
                maxHeight: "80vh", overflowY: "auto",
                background: "#0F2233", border: "1px solid #38BDF888", borderRadius: 10, padding: 10,
                boxShadow: "0 14px 36px rgba(0,0,0,0.55)", fontFamily: "Pretendard, 'Noto Sans KR', 'Malgun Gothic', sans-serif",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                <b style={{ fontSize: 12.5, color: "#7DD3FC" }}>{pickerPanel.name}</b>
                <button type="button" onClick={() => setPicker(null)} style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 2, display: "flex" }}>
                  <X size={15} />
                </button>
              </div>
              {PANEL_STAGES.filter((g) => !picker.stageKey || g.k === picker.stageKey).map((g) => {
                const cur = (pickerPanel.st || {})[g.k] || "미착수";
                return (
                  <div key={g.k} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6 }}>
                    <span style={{ width: 54, flexShrink: 0, fontSize: 11, color: "#9FB4C7" }}>{g.label}</span>
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                      {stageOptionsOf(g.k).map((o) => {
                        const c = stateColorOf(o);
                        const on = cur === o;
                        return (
                          <button
                            key={o}
                            type="button"
                            onClick={() => {
                              setStage(pickerPanel, g.k, o);
                              if (picker.stageKey && !["문제", "지연"].includes(o)) setPicker(null);
                            }}
                            style={{
                              padding: "2px 8px", height: 24, borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: "pointer",
                              color: on ? "#07151F" : c, background: on ? c : "#0B1C2C", border: `1px solid ${on ? c : `${c}66`}`,
                            }}
                          >{g.k === "ship" && o === "완료" ? "준비완료" : o}</button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              {PANEL_STAGES
                .filter((g) => !picker.stageKey || g.k === picker.stageKey)
                .filter((g) => {
                  const sv = (pickerPanel.st || {})[g.k] || "미착수";
                  return sv === "문제" || sv === "지연" || String((pickerPanel.notes || {})[g.k] || "").trim();
                })
                .map((g) => (
                  <div key={`note-${g.k}`} style={{ marginTop: 10 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "#FF8A80", marginBottom: 4 }}>📝 {g.label} 문제 내용 (메모)</div>
                    <PanelNoteBox
                      value={(pickerPanel.notes || {})[g.k] || ""}
                      autoFocus={!!picker.stageKey}
                      onCommit={(v) => setNote(pickerPanel, g.k, v)}
                    />
                  </div>
                ))}
              {!picker.stageKey && (
                <div style={{ display: "flex", gap: 6, marginTop: 10, paddingTop: 8, borderTop: "1px solid #1F3B54" }}>
                  <Btn variant="subtle" onClick={() => { setAllStages(pickerPanel, "완료"); setPicker(null); }} style={{ ...btnSm, flex: 1 }}>전체 완료</Btn>
                  <Btn variant="subtle" onClick={() => { setAllStages(pickerPanel, "미착수"); setPicker(null); }} style={{ ...btnSm, flex: 1 }}>전체 초기화</Btn>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------- 공정률: 모바일용 판넬 화면 (카드형) ---------------- */
const MOBILE_STAGE_SHORT = { mat: "자재", arr: "어렌지", wire: "결선", tb: "TB", insp: "검사", fin: "마감", ship: "출고" };

function mobileCellStyle(v) {
  const base = { height: 42, borderRadius: 7, padding: 0, cursor: "pointer", fontSize: 11, fontWeight: 800, lineHeight: 1.1, position: "relative", minWidth: 0, overflow: "hidden", whiteSpace: "nowrap" };
  if (v === "완료") return { ...base, background: "#35D08C", color: "#07151F", border: "1px solid #35D08C" };
  if (v === "출고완료") return { ...base, background: "#2DD4BF", color: "#07151F", border: "1px solid #2DD4BF" };
  if (v === "진행") return { ...base, color: "#7DD3FC", border: "1px solid #38BDF8", background: "repeating-linear-gradient(45deg, #38BDF840 0 6px, #38BDF81c 6px 12px)" };
  if (v === "지연") return { ...base, background: "#F5A623", color: "#241500", border: "1px solid #F5A623" };
  if (v === "문제") return { ...base, background: "#EF5350", color: "#FFFFFF", border: "1px solid #EF5350" };
  return { ...base, background: "#0B1C2C", color: "#4E6B82", border: "1px solid #1F3B54" };
}

function MobilePanelsSheet({ row, panels, onSave, onDelete, onClose, readOnly }) {
  useModalBackClose(onClose);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [newName, setNewName] = useState("");
  const [pick, setPick] = useState(null); // { panelId, idx }

  const roll = useMemo(() => rollupPanels(row, panels), [row, panels]);
  const cnt = roll.count;
  const todayStr = () => nowStr().slice(0, 10);
  const shipPatch = (p, st) => (st.ship === "출고완료" ? { shipDate: p.shipDate || todayStr() } : { shipDate: "" });
  const applySt = (p, st) => onSave([{ ...p, st, ...shipPatch(p, st) }]);
  const inspDone = (p) => (p.inspReq !== undefined && p.inspReq !== null ? !!p.inspReq : !!String(p.owner || "").trim());

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return panels.filter((p) => {
      if (q && !`${p.name} ${p.memo} ${p.rev}`.toLowerCase().includes(q)) return false;
      if (filter === "all") return true;
      const s = panelState(p);
      if (filter === "issue") return s === "지연" || s === "문제";
      return s === filter;
    });
  }, [panels, search, filter]);

  const pickPanel = pick ? panels.find((p) => p.id === pick.panelId) : null;

  const addPanel = () => {
    const name = newName.trim();
    if (!name) return;
    if (panels.some((p) => String(p.name).trim().toLowerCase() === name.toLowerCase())) {
      alert("이미 같은 이름의 판넬이 있습니다.");
      return;
    }
    const order = panels.reduce((m, p) => Math.max(m, Number(p.order) || 0), 0) + 1;
    onSave([makePanel(row.id, name, order)]);
    setNewName("");
  };

  const filters = [
    { id: "all", l: `전체 ${cnt.total}`, c: "#9FB4C7" },
    { id: "진행", l: `진행 ${cnt.prog}`, c: stateColorOf("진행") },
    { id: "완료", l: `완료 ${cnt.done}`, c: stateColorOf("완료") },
    { id: "출고완료", l: `출고 ${cnt.shipped}`, c: stateColorOf("출고완료") },
    { id: "issue", l: `지연·문제 ${cnt.delay + cnt.problem}`, c: "#EF5350" },
  ];
  const chipStyle = { flexShrink: 0, padding: "6px 12px", borderRadius: 8, fontSize: 12.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" };

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 330, background: "var(--bg-page)", display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", borderBottom: "1px solid #1F3B54", background: "#0F2233", flexShrink: 0 }}>
        <button type="button" onClick={onClose} aria-label="닫기" style={{ width: 38, height: 38, borderRadius: 9, border: "1px solid #315775", background: "#122B40", color: "#8FCBE8", fontSize: 18, cursor: "pointer", flexShrink: 0 }}>←</button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14.5, fontWeight: 800, color: "#7DD3FC", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            🧩 {row.ship || "-"}{row.project ? ` / ${row.project}` : ""}
          </div>
          <div style={{ fontSize: 10.5, color: "#7F97AC" }}>{row.vendor || ""}{row.due ? ` · 납기 ${row.due}` : ""}</div>
        </div>
        <div style={{ textAlign: "right", flexShrink: 0 }}>
          <b style={{ fontSize: 18, color: "#F5A623", fontFamily: "IBM Plex Mono" }}>{roll.percent}%</b>
          <div style={{ fontSize: 10, color: "#7F97AC" }}>{readOnly ? "👁 읽기전용" : "🔑 관리자"}</div>
        </div>
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "10px 10px 24px", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }}>
          {filters.map((f) => {
            const on = filter === f.id;
            return (
              <button key={f.id} type="button" onClick={() => setFilter(f.id)}
                style={{ ...chipStyle, border: `1px solid ${on ? f.c : "#1F3B54"}`, background: on ? `${f.c}22` : "#0B1C2C", color: on ? f.c : "#7F97AC" }}>
                {f.l}
              </button>
            );
          })}
        </div>

        <div style={{ position: "relative" }}>
          <Search size={14} color="#5E86A3" style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="판넬 · 메모 검색"
            style={{ ...inputStyle, height: 42, paddingLeft: 34, fontSize: 16 }} />
        </div>

        {!readOnly && (
          <div style={{ display: "flex", gap: 8 }}>
            <input value={newName} onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addPanel(); } }}
              placeholder="새 판넬명 입력" style={{ ...inputStyle, height: 42, fontSize: 16 }} />
            <Btn onClick={addPanel} style={{ padding: "0 16px", whiteSpace: "nowrap", flexShrink: 0 }}><Plus size={15} />추가</Btn>
          </div>
        )}

        {panels.length === 0 ? (
          <EmptyState icon={ScanLine} text={readOnly ? "등록된 판넬이 없습니다." : "등록된 판넬이 없습니다. 위에서 판넬명을 입력해 추가하세요."} color="#5E86A3" />
        ) : visible.length === 0 ? (
          <EmptyState icon={ScanLine} text="조건에 해당하는 판넬이 없습니다." color="#5E86A3" />
        ) : (
          visible.map((p, idx) => {
            const st = p.st || {};
            const pct = panelPercent(p);
            const state = panelState(p);
            const sc = stateColorOf(state);
            const tg = panelTagOf(p);
            const tc = TAG_COLOR[tg] || "#9FB4C7";
            const issues = PANEL_STAGES.filter((g) => ["문제", "지연"].includes(st[g.k]) && String((p.notes || {})[g.k] || "").trim());
            return (
              <div key={p.id} style={{ background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 12, padding: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 11, color: "#5E86A3", fontFamily: "IBM Plex Mono", flexShrink: 0 }}>{idx + 1}</span>
                  {tg && <span style={{ fontSize: 10.5, fontWeight: 800, padding: "1px 7px", borderRadius: 6, color: tc, background: `${tc}22`, flexShrink: 0 }}>{tg}</span>}
                  <span style={{ flex: 1, minWidth: 0, fontWeight: 800, fontSize: 14.5, color: "#38BDF8", wordBreak: "break-word" }}>{p.name}</span>
                  {p.shipReqDate && <span style={{ fontSize: 10.5, fontWeight: 800, padding: "1px 7px", borderRadius: 10, color: "#FBBF24", background: "#FBBF241f", flexShrink: 0 }}>🚚 출고요청일 {String(p.shipReqDate).slice(5)}</span>}
                  <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, color: sc, background: `${sc}1f`, flexShrink: 0 }}>{state}</span>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "8px 0" }}>
                  <div style={{ flex: 1, height: 8, borderRadius: 4, background: "#12293D", overflow: "hidden" }}>
                    <div style={{ width: `${pct}%`, height: "100%", background: pct >= 100 ? "#35D08C" : "#3B82F6" }} />
                  </div>
                  <b style={{ fontFamily: "IBM Plex Mono", fontSize: 13.5, color: pct >= 100 ? "#35D08C" : "#E7EEF5" }}>{pct}%</b>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 3 }}>
                  {PANEL_STAGES.map((g, gi) => {
                    const v = st[g.k] || "미착수";
                    const hasNote = !!String((p.notes || {})[g.k] || "").trim();
                    const label = g.k === "ship" ? (v === "출고완료" ? "출고✓" : v === "완료" ? "준비" : "출고") : MOBILE_STAGE_SHORT[g.k];
                    return (
                      <button key={g.k} type="button" onClick={() => setPick({ panelId: p.id, idx: gi })} style={mobileCellStyle(v)}>
                        {label}
                        {hasNote && <span style={{ position: "absolute", top: 0, right: 0, width: 0, height: 0, borderTop: "8px solid #FFE08A", borderLeft: "8px solid transparent" }} />}
                      </button>
                    );
                  })}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8, alignItems: "center" }}>
                  {p.rev && <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 6, background: "#12293D", color: "#9FB4C7" }}>REV {p.rev}</span>}
                  {st.ship === "출고완료" && p.shipDate && <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 6, background: "#2DD4BF1f", color: "#7EE7D8" }}>출고 {p.shipDate}</span>}
                  {!readOnly ? (
                    <button
                      type="button"
                      onClick={() => { const next = !inspDone(p); onSave([{ ...p, inspReq: next, inspReqAt: next ? nowStr() : "", owner: "" }]); }}
                      style={{ fontSize: 11.5, fontWeight: 800, padding: "4px 10px", borderRadius: 6, cursor: "pointer", color: inspDone(p) ? "#07151F" : "#9FB4C7", background: inspDone(p) ? "#35D08C" : "#0F2233", border: `1px solid ${inspDone(p) ? "#35D08C" : "#315775"}` }}
                    >{inspDone(p) ? "✔ 검사신청 작성완료" : "검사신청 확인"}</button>
                  ) : (
                    inspDone(p) && <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 6, background: "#35D08C1f", color: "#35D08C" }}>✔ 검사신청 작성완료</span>
                  )}
                </div>

                {p.memo && <div style={{ marginTop: 8, fontSize: 12, color: "#9FB4C7", wordBreak: "break-word" }}>📝 {p.memo}</div>}
                {issues.map((g) => (
                  <div key={g.k} style={{ marginTop: 6, fontSize: 11.5, color: "#FF8A80", wordBreak: "break-word" }}>⚠ {g.label}: {String(p.notes[g.k]).trim()}</div>
                ))}

                {!readOnly && (
                  <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                    <button type="button"
                      onClick={() => { const v = window.prompt(`[${p.name}] 메모`, p.memo || ""); if (v !== null) onSave([{ ...p, memo: v.trim() }]); }}
                      style={{ flex: 1, height: 36, borderRadius: 8, border: "1px solid #315775", background: "#122B40", color: "#8FCBE8", fontSize: 12.5, cursor: "pointer" }}>📝 메모 수정</button>
                    <button type="button"
                      onClick={() => { if (window.confirm(`[${p.name}] 판넬을 삭제할까요?`)) onDelete([p]); }}
                      style={{ height: 36, padding: "0 14px", borderRadius: 8, border: "1px solid #EF535088", background: "#EF53501a", color: "#FF8A80", fontSize: 12.5, cursor: "pointer" }}>삭제</button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {pick && pickPanel && (() => {
        const g = PANEL_STAGES[pick.idx];
        const cur = (pickPanel.st || {})[g.k] || "미착수";
        const noteTxt = String((pickPanel.notes || {})[g.k] || "").trim();
        const showNote = readOnly ? !!noteTxt : (cur === "문제" || cur === "지연" || !!noteTxt);
        return (
          <div onClick={() => setPick(null)} style={{ position: "fixed", inset: 0, zIndex: 340, background: "rgba(6,14,22,0.7)", display: "flex", alignItems: "flex-end" }}>
            <div onClick={(e) => e.stopPropagation()}
              style={{ width: "100%", maxHeight: "85dvh", overflowY: "auto", background: "#0F2233", borderTop: "1px solid #38BDF888", borderRadius: "16px 16px 0 0", padding: "16px 16px calc(16px + env(safe-area-inset-bottom, 0px))" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14.5, fontWeight: 800, color: "#7DD3FC", wordBreak: "break-word" }}>{pickPanel.name}</div>
                  <div style={{ fontSize: 12, color: "#9FB4C7", marginTop: 2 }}>
                    {g.label} · 현재 <b style={{ color: stateColorOf(cur) }}>{g.k === "ship" && cur === "완료" ? "준비완료" : cur}</b>
                  </div>
                </div>
                <button type="button" onClick={() => setPick(null)} style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4, display: "flex", flexShrink: 0 }}><X size={22} /></button>
              </div>

              {!readOnly && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const st = { ...(pickPanel.st || {}) };
                      for (let j = 0; j <= pick.idx; j++) {
                        const k = PANEL_STAGES[j].k;
                        const v = st[k] || "미착수";
                        if (v === "미착수" || v === "진행") st[k] = "완료";
                      }
                      applySt(pickPanel, st);
                      setPick(null);
                    }}
                    style={{ width: "100%", padding: "13px 12px", borderRadius: 10, fontSize: 14.5, fontWeight: 800, cursor: "pointer", border: "1px solid #35D08C", background: "#35D08C", color: "#07151F", marginBottom: 10 }}
                  >✔ {g.label}까지 한 번에 완료</button>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                    {stageOptionsOf(g.k).map((o) => {
                      const c = stateColorOf(o);
                      const on = cur === o;
                      return (
                        <button key={o} type="button"
                          onClick={() => {
                            applySt(pickPanel, { ...(pickPanel.st || {}), [g.k]: o });
                            if (!["문제", "지연"].includes(o)) setPick(null);
                          }}
                          style={{ padding: "11px 4px", borderRadius: 9, fontSize: 13, fontWeight: 800, cursor: "pointer", color: on ? "#07151F" : c, background: on ? c : "#0B1C2C", border: `1px solid ${on ? c : `${c}77`}` }}
                        >{g.k === "ship" && o === "완료" ? "준비완료" : o}</button>
                      );
                    })}
                  </div>
                </>
              )}

              {showNote && (
                <div style={{ marginTop: 14 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "#FF8A80", marginBottom: 6 }}>📝 {g.label} 문제 내용</div>
                  {readOnly ? (
                    <div style={{ fontSize: 13, color: "#E7EEF5", whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.5 }}>{noteTxt}</div>
                  ) : (
                    <PanelNoteBox
                      value={noteTxt}
                      onCommit={(v) => onSave([{ ...pickPanel, notes: { ...(pickPanel.notes || {}), [g.k]: v } }])}
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}

function Dashboard({ items, txs, loadCumulativeOutTxs, onDeleteTransactions, onSelectAlertItem, mode = "dashboard", outFormSettings }) {
  const isProgressPage = mode === "progress"; // true = 공정률 관리 화면 / false = 대시보드(호선별 소모 그래프)
  const [historyModal, setHistoryModal] = useState(null); // null | "in" | "out"
  const [shortageModal, setShortageModal] = useState(false);
  const [cumulativeOutTxs, setCumulativeOutTxs] = useState([]);
  const [cumulativeLoaded, setCumulativeLoaded] = useState(false);
  const [recentPage, setRecentPage] = useState(1);
  const RECENT_PAGE_SIZE = 10;

  /* ---- 대시보드 창 배치 (순서 · 크기 · 숨김 / 이 기기에 저장) ---- */
  const DASH_LAYOUT_KEY = "panel:dashLayout3"; // (예전 배치는 한 번 초기화됩니다)
  const DASH_SHOWN = ["recent", "alert", "chart"]; // 대시보드에 나오는 창
  const DASH_COLS = 12;      // 가로 12칸 격자
  const DASH_ROW_H = 40;     // 세로 1칸 높이(px)
  const DASH_GAP = 10;       // 칸 사이 간격(px)
  const DASH_PANELS = [
    { id: "board", label: "불출 진행 현황" },
    { id: "chart", label: "호선별 소모 그래프" },
    { id: "detail", label: "자재별 소모량 상세" },
    { id: "alert", label: "재고부족 경고" },
    { id: "recent", label: "최근 입출고 이력" },
    { id: "rank", label: "자재 누적 사용량 순위" },
    { id: "progress", label: "공정률 관리" },
  ];
  const DASH_DEFAULT_LAYOUT = {
    order: ["recent", "alert", "chart", "board", "detail", "rank"],
    hidden: [],
    size: {
      board: { w: 12, h: 9 },
      chart: { w: 12, h: 16 },
      detail: { w: 4, h: 14 },
      alert: { w: 5, h: 10 },
      recent: { w: 7, h: 10 },
      rank: { w: 5, h: 14 },
      progress: { w: 12, h: 13 },
    },
  };

  const normalizeLayout = (raw) => {
    const base = DASH_DEFAULT_LAYOUT;
    try {
      const ids = DASH_PANELS.map((p) => p.id);
      const order = Array.isArray(raw?.order) ? raw.order.filter((id) => ids.includes(id)) : [...base.order];
      if (!order.includes("board")) order.unshift("board");
      ids.forEach((id) => { if (!order.includes(id)) order.push(id); });
      const hidden = Array.isArray(raw?.hidden) ? raw.hidden.filter((id) => ids.includes(id)) : [];
      const size = {};
      ids.forEach((id) => {
        const s = raw?.size?.[id] || base.size[id];
        size[id] = {
          w: Math.min(DASH_COLS, Math.max(2, Math.round(Number(s.w)) || base.size[id].w)),
          h: Math.min(30, Math.max(3, Math.round(Number(s.h)) || base.size[id].h)),
        };
      });
      return { order, hidden, size };
    } catch {
      return base;
    }
  };

  const [dashLayout, setDashLayout] = useState(() => {
    try { return normalizeLayout(JSON.parse(localStorage.getItem(DASH_LAYOUT_KEY) || "null")); }
    catch { return DASH_DEFAULT_LAYOUT; }
  });
  const [layoutEdit, setLayoutEdit] = useState(false);
  const [dragPanel, setDragPanel] = useState(null);
  const [overPanel, setOverPanel] = useState(null);
  const gridRef = useRef(null);

  const saveDashLayout = (next) => {
    setDashLayout(next);
    try { localStorage.setItem(DASH_LAYOUT_KEY, JSON.stringify(next)); } catch {}
  };

  const swapPanels = (a, b) => {
    if (!a || !b || a === b) return;
    const order = [...dashLayout.order];
    const i = order.indexOf(a);
    const j = order.indexOf(b);
    [order[i], order[j]] = [order[j], order[i]];
    saveDashLayout({ ...dashLayout, order });
  };

  const toggleHidePanel = (id) => {
    const hidden = dashLayout.hidden.includes(id)
      ? dashLayout.hidden.filter((x) => x !== id)
      : [...dashLayout.hidden, id];
    saveDashLayout({ ...dashLayout, hidden });
  };

  // 오른쪽 아래 모서리를 끌어서 크기 조절 (격자 칸에 맞춰 딱딱 변함)
  const startResize = (e, id) => {
    e.preventDefault();
    e.stopPropagation();
    const grid = gridRef.current;
    if (!grid) return;
    const rect = grid.getBoundingClientRect();
    const colPitch = (rect.width + DASH_GAP) / DASH_COLS;
    const rowPitch = DASH_ROW_H + DASH_GAP;
    const start = dashLayout.size[id];
    const sx = e.clientX;
    const sy = e.clientY;
    let latest = dashLayout;

    const onMove = (ev) => {
      const w = Math.min(DASH_COLS, Math.max(2, Math.round(start.w + (ev.clientX - sx) / colPitch)));
      const h = Math.min(30, Math.max(3, Math.round(start.h + (ev.clientY - sy) / rowPitch)));
      latest = { ...dashLayout, size: { ...dashLayout.size, [id]: { w, h } } };
      setDashLayout(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      saveDashLayout(latest);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // 각 창의 위치(순서)·크기·숨김 스타일
  const panelStyle = (id) => {
    const s = dashLayout.size[id];
    const hidden = mode === "progress" ? id !== "progress" : (!DASH_SHOWN.includes(id) || dashLayout.hidden.includes(id)); // 화면마다 필요한 패널 하나만 표시
    return {
      gridColumn: `span ${mode === "progress" ? DASH_COLS : s.w}`,
      gridRow: `span ${mode === "progress" ? 20 : s.h}`,
      order: mode === "progress" ? 0 : dashLayout.order.indexOf(id),
      position: "relative",
      ...(hidden ? { display: "none" } : null),
      ...(layoutEdit ? {
        outline: overPanel === id && dragPanel && dragPanel !== id ? "2px solid #38BDF8" : "2px dashed #3B82F688",
        outlineOffset: -2,
        opacity: dragPanel === id ? 0.5 : 1,
      } : null),
    };
  };

  // 편집 모드일 때 다른 창 위에 놓으면 자리 교체
  const panelDrag = (id) => (layoutEdit ? {
    onDragOver: (e) => { if (dragPanel) { e.preventDefault(); if (overPanel !== id) setOverPanel(id); } },
    onDrop: (e) => { e.preventDefault(); swapPanels(dragPanel, id); setDragPanel(null); setOverPanel(null); },
  } : {});

  // 편집 모드일 때 각 창에 붙는 제목줄(이동·숨기기)과 크기조절 손잡이
  const renderChrome = (id) => {
    if (!layoutEdit) return null;
    const meta = DASH_PANELS.find((p) => p.id === id);
    const s = dashLayout.size[id];
    return (
      <>
        <div
          draggable
          onDragStart={(e) => {
            setDragPanel(id);
            e.dataTransfer.effectAllowed = "move";
            try {
              e.dataTransfer.setData("text/plain", id);
              e.dataTransfer.setDragImage(e.currentTarget.parentElement, 20, 20);
            } catch {}
          }}
          onDragEnd={() => { setDragPanel(null); setOverPanel(null); }}
          style={{
            display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
            margin: "-4px -4px 8px", padding: "5px 8px", borderRadius: 8,
            background: "#3B82F61f", border: "1px solid #3B82F655",
            cursor: "grab", flexShrink: 0, userSelect: "none",
          }}
        >
          <span style={{ fontSize: 11.5, fontWeight: 700, color: "#7DB4FF" }}>⠿ {meta?.label} · 끌어서 이동</span>
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 10.5, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>{s.w}×{s.h}</span>
            <button
              type="button"
              onClick={() => toggleHidePanel(id)}
              style={{ padding: "2px 9px", borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: "pointer", border: "1px solid #EF535088", background: "#EF53501a", color: "#FF8A80" }}
            >
              숨기기
            </button>
          </span>
        </div>
        <div
          onPointerDown={(e) => startResize(e, id)}
          title="끌어서 크기 조절"
          style={{
            position: "absolute", right: 2, bottom: 2, width: 22, height: 22, zIndex: 10,
            cursor: "nwse-resize", touchAction: "none", color: "#7DB4FF", fontSize: 16, lineHeight: 1,
            display: "flex", alignItems: "flex-end", justifyContent: "flex-end",
          }}
        >
          ◢
        </div>
      </>
    );
  };
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (isProgressPage) return; // 공정률 화면에서는 누적 출고를 불러오지 않음
      const rows = await loadCumulativeOutTxs();
      if (!cancelled) {
        setCumulativeOutTxs(rows);
        setCumulativeLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, [txs.length, historyModal]);
  // 그래프용 출고 기록: 7일 지나 휴지통으로 간 기록까지 포함한 전체 출고 기록 (원복건 제외)
  const chartOutTxs = useMemo(() => {
    const base = cumulativeLoaded && cumulativeOutTxs.length > 0
      ? cumulativeOutTxs
      : txs.filter((t) => t.type === "out");
    return base.filter((t) => !String(t.reason || "").includes("MRO_REVERSED_OUT:"));
  }, [cumulativeLoaded, cumulativeOutTxs, txs]);

  const availableShips = useMemo(() => {
    const outTxs = chartOutTxs.filter((t) => {
      const ship = String(t.shipNo || "").trim();
      return ship && ship !== "미입력" && ship !== "소모자재";
    });
    const uniqueShips = Array.from(new Set(outTxs.map((t) => String(t.shipNo).trim())));
    return uniqueShips.length > 0 ? uniqueShips : ["등록된 호선 없음"];
  }, [chartOutTxs]);

  const [selectedShip, setSelectedShip] = useState(availableShips[0] || "");

  useEffect(() => {
    if (availableShips.length > 0 && !availableShips.includes(selectedShip)) {
      setSelectedShip(availableShips[0]);
    }
  }, [availableShips, selectedShip]);

  const ALL_PROJECTS = "전체";

  const availableProjects = useMemo(() => {
    const outTxs = chartOutTxs.filter(
      (t) => String(t.shipNo || "").trim() === selectedShip && t.project && t.project !== "미입력"
    );
    const uniqueProjects = Array.from(new Set(outTxs.map((t) => String(t.project).trim())));
    return [ALL_PROJECTS, ...uniqueProjects];
  }, [chartOutTxs, selectedShip]);

  const [selectedProject, setSelectedProject] = useState(ALL_PROJECTS);

  useEffect(() => {
    if (!availableProjects.includes(selectedProject)) {
      setSelectedProject(ALL_PROJECTS);
    }
  }, [availableProjects, selectedProject]);
  /* 오늘 하루 불출된 호선 목록 */
  const todayShips = useMemo(() => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const todayStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

    const map = {};
    txs.forEach((t) => {
      if (t.type !== "out" || t.deleted === true) return;
      if (String(t.reason || "").includes("MRO_REVERSED_OUT:")) return; // 원복된 출고 제외
      if (!String(t.at || "").startsWith(todayStr)) return;

      const ship = String(t.shipNo || "").trim();
      if (!ship || ship === "미입력" || ship === "소모자재") return;

      if (!map[ship]) map[ship] = { ship, count: 0, codes: new Set(), lastAt: "" };
      map[ship].count += 1;
      map[ship].codes.add(t.itemCode);
      if (String(t.at) > map[ship].lastAt) map[ship].lastAt = String(t.at);
    });

    return Object.values(map)
      .map((m) => ({ ship: m.ship, count: m.count, itemKinds: m.codes.size, lastAt: m.lastAt }))
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt)); // 가장 최근 불출 호선이 앞으로
  }, [txs]);
    const [period, setPeriod] = useState("all"); // all | day | week | month

  const periodStart = useMemo(() => {
    if (period === "all") return null;
    const now = new Date();
    if (period === "day") return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (period === "week") {
      const diff = now.getDay() === 0 ? 6 : now.getDay() - 1; // 월요일 시작
      return new Date(now.getFullYear(), now.getMonth(), now.getDate() - diff);
    }
    return new Date(now.getFullYear(), now.getMonth(), 1);
  }, [period]);

  const shipMaterialConsumption = useMemo(() => {
    if (!selectedShip || selectedShip === "등록된 호선 없음") return [];

    const inScope = (t) => {
      if (String(t.shipNo || "").trim() !== selectedShip) return false;
      if (selectedProject !== ALL_PROJECTS && String(t.project || "").trim() !== selectedProject) return false;
      if (periodStart) {
        const d = new Date(String(t.at || "").replace(" ", "T"));
        if (Number.isNaN(d.getTime()) || d < periodStart) return false;
      }
      return true;
    };

    const map = {};
    const ensure = (t) => {
      const key = t.itemName || t.itemCode;
      if (!map[key]) map[key] = { name: key, code: t.itemCode, out: 0, qty: 0, plan: 0, extra: 0, returned: 0, unit: t.unit || "EA" };
      return map[key];
    };

    // 출고 (정발주 / 추가건)
    chartOutTxs.filter(inScope).forEach((t) => {
      const m = ensure(t);
      const q = Number(t.qty) || 0;
      m.out += q;
      if (getIssueKind(t) === "정발주") m.plan += q;
      else m.extra += q;
    });

    // 반납: 같은 호선 · 프로젝트의 반납 기록을 차감
    const outIds = new Set(chartOutTxs.map((t) => t.id));
    (txs || [])
      .filter((t) => t.type === "return" && t.deleted !== true && !outIds.has(t.id) && inScope(t))
      .forEach((t) => { ensure(t).returned += Number(t.qty) || 0; });

    // qty = 누적수량(순사용) = 출고 - 반납
    return Object.values(map)
      .map((m) => ({ ...m, qty: Math.max(0, m.out - m.returned) }))
      .sort((a, b) => b.qty - a.qty || b.out - a.out);
  }, [chartOutTxs, txs, selectedShip, selectedProject, periodStart]);
const [materialSearch, setMaterialSearch] = useState("");

/* ---- 누적 상세 이력: 품목을 누르면 그 자재의 출고/반납 이력 보기 ---- */
const [detailItem, setDetailItem] = useState(null);
useEffect(() => {
  if (!detailItem) return undefined;
  const onKey = (e) => { if (e.key === "Escape") setDetailItem(null); };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}, [detailItem]);

const detailTxs = useMemo(() => {
  if (!detailItem) return [];
  const code = String(detailItem.code || "").trim().toUpperCase();
  const sameScope = (t) => {
    if (String(t.itemCode || "").trim().toUpperCase() !== code) return false;
    if (String(t.shipNo || "").trim() !== selectedShip) return false;
    if (selectedProject !== ALL_PROJECTS && String(t.project || "").trim() !== selectedProject) return false;
    if (periodStart) {
      const d = new Date(String(t.at || "").replace(" ", "T"));
      if (Number.isNaN(d.getTime()) || d < periodStart) return false;
    }
    return true;
  };
  const outs = chartOutTxs.filter(sameScope);
  const outIds = new Set(chartOutTxs.map((t) => t.id));
  const rets = (txs || []).filter((t) => t.type === "return" && t.deleted !== true && !outIds.has(t.id) && sameScope(t));
  return [...outs, ...rets].sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
}, [detailItem, chartOutTxs, txs, selectedShip, selectedProject, periodStart]);

const filteredConsumption = useMemo(() => {
  const q = materialSearch.trim().toLowerCase();
  if (!q) return shipMaterialConsumption;
  return shipMaterialConsumption.filter(
    (m) =>
      String(m.name || "").toLowerCase().includes(q) ||
      String(m.code || "").toLowerCase().includes(q)
  );
}, [shipMaterialConsumption, materialSearch]);

const filteredTotalText = useMemo(() => {
  const units = Array.from(new Set(filteredConsumption.map((m) => m.unit)));
  if (units.length !== 1) return null;
  const total = filteredConsumption.reduce((s, m) => s + m.qty, 0);
  return `${total.toLocaleString()} ${units[0]}`;
}, [filteredConsumption]);
  /* ---- 호선별 누적 상세 이력 엑셀 다운로드 ---- */
  const exportShipExcel = (wholeShip) => {
    if (!selectedShip || selectedShip === "등록된 호선 없음") { alert("호선을 먼저 선택해주세요."); return; }
    if (!window.XLSX) { alert("엑셀 기능을 불러오지 못했습니다. 새로고침 후 다시 시도해주세요."); return; }

    const projFilter = !wholeShip && selectedProject !== ALL_PROJECTS ? selectedProject : null;
    const inScope = (t) => {
      if (String(t.shipNo || "").trim() !== selectedShip) return false;
      if (projFilter && String(t.project || "").trim() !== projFilter) return false;
      if (periodStart) {
        const d = new Date(String(t.at || "").replace(" ", "T"));
        if (Number.isNaN(d.getTime()) || d < periodStart) return false;
      }
      return true;
    };

    const outs = chartOutTxs.filter(inScope);
    const outIds = new Set(chartOutTxs.map((t) => t.id));
    const rets = (txs || []).filter((t) => t.type === "return" && t.deleted !== true && !outIds.has(t.id) && inScope(t));
    if (outs.length === 0 && rets.length === 0) { alert("다운로드할 이력이 없습니다."); return; }

    // 요약 (프로젝트 + 자재코드별)
    const map = {};
    const ensure = (t) => {
      const proj = String(t.project || "").trim() || "-";
      const k = `${proj}||${String(t.itemCode || "").trim().toUpperCase()}`;
      if (!map[k]) map[k] = { proj, code: t.itemCode, name: t.itemName, unit: t.unit || "EA", plan: 0, extra: 0, returned: 0 };
      return map[k];
    };
    outs.forEach((t) => {
      const m = ensure(t);
      const q = Number(t.qty) || 0;
      if (getIssueKind(t) === "정발주") m.plan += q; else m.extra += q;
    });
    rets.forEach((t) => { ensure(t).returned += Number(t.qty) || 0; });

    const net = (m) => Math.max(0, m.plan + m.extra - m.returned);
    const summary = Object.values(map)
      .sort((a, b) => a.proj.localeCompare(b.proj, "ko") || net(b) - net(a))
      .map((m) => ({
        "호선": selectedShip,
        "프로젝트": m.proj,
        "자재코드": csvSafe(m.code),
        "자재명": csvSafe(m.name),
        "단위": m.unit,
        "정발주": m.plan,
        "추가건": m.extra,
        "반납": m.returned,
        "누적수량(순사용)": net(m),
      }));

    // 상세 이력 (출고 + 반납, 최신순)
    const detail = [...outs, ...rets]
      .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")))
      .map((t) => {
        const isRet = t.type === "return";
        const q = Number(t.qty) || 0;
        return {
          "일시": String(t.at || "").replace("T", " ").slice(0, 16),
          "구분": isRet ? "반납" : getIssueKind(t),
          "호선": selectedShip,
          "프로젝트": String(t.project || "").trim() || "-",
          "자재코드": csvSafe(t.itemCode),
          "자재명": csvSafe(t.itemName),
          "수량": isRet ? -q : q,
          "단위": t.unit || "EA",
          "불출자": csvSafe(t.worker),
        };
      });

    const wb = window.XLSX.utils.book_new();
    const ws1 = window.XLSX.utils.json_to_sheet(summary);
    ws1["!cols"] = [{ wch: 10 }, { wch: 16 }, { wch: 26 }, { wch: 34 }, { wch: 7 }, { wch: 9 }, { wch: 9 }, { wch: 9 }, { wch: 16 }];
    const ws2 = window.XLSX.utils.json_to_sheet(detail);
    ws2["!cols"] = [{ wch: 17 }, { wch: 8 }, { wch: 10 }, { wch: 16 }, { wch: 26 }, { wch: 34 }, { wch: 9 }, { wch: 7 }, { wch: 14 }];
    window.XLSX.utils.book_append_sheet(wb, ws1, "요약");
    window.XLSX.utils.book_append_sheet(wb, ws2, "상세이력");

    const safe = (v) => String(v || "").replace(/[\\/:*?"<>|]/g, "_");
    const scopeName = projFilter ? `_${safe(projFilter)}` : "_전체프로젝트";
    window.XLSX.writeFile(wb, `MRO_호선누적_${safe(selectedShip)}${scopeName}_${nowStr().split(" ")[0]}.xlsx`);
  };
  /* ---- 그래프: 자재별 막대 하나만 사용 ---- */
  const chartMode = "material";
  const PIE_COLORS = ["#38BDF8", "#F5A623", "#35D08C", "#A78BFA", "#F472B6", "#FBBF24", "#22D3EE", "#EF5350"];
  const changeChartMode = (id) => {
    setChartMode(id);
    try { localStorage.setItem(CHART_MODE_KEY, id); } catch {}
  };

  // 기간 · 프로젝트 조건에 맞는 출고 기록 (모든 호선, 원복건 제외)
  const periodOuts = useMemo(() => {
    return txs.filter((t) => {
      if (t.type !== "out" || t.deleted === true) return false;
      if (String(t.reason || "").includes("MRO_REVERSED_OUT:")) return false;
      const ship = String(t.shipNo || "").trim();
      if (!ship || ship === "미입력" || ship === "소모자재") return false;
      if (selectedProject !== ALL_PROJECTS && t.project !== selectedProject) return false;
      if (periodStart) {
        const d = new Date(String(t.at || "").replace(" ", "T"));
        if (Number.isNaN(d.getTime()) || d < periodStart) return false;
      }
      return true;
    });
  }, [txs, selectedProject, periodStart]);

  // 🚢 호선별 비교
  const shipCompareData = useMemo(() => {
    const map = {};
    periodOuts.forEach((t) => {
      const ship = String(t.shipNo).trim();
      if (!map[ship]) map[ship] = { ship, plan: 0, extra: 0 };
      const q = Number(t.qty) || 0;
      if (getIssueKind(t) === "정발주") map[ship].plan += q;
      else map[ship].extra += q;
    });
    return Object.values(map).sort((a, b) => (b.plan + b.extra) - (a.plan + a.extra));
  }, [periodOuts]);

  // 🧩 호선별 나눠보기 (호선마다 소모 TOP 5)
  const splitData = useMemo(() => {
    const ships = {};
    periodOuts.forEach((t) => {
      const ship = String(t.shipNo).trim();
      if (!ships[ship]) ships[ship] = { ship, total: 0, mats: {} };
      const q = Number(t.qty) || 0;
      ships[ship].total += q;
      const key = t.itemName || t.itemCode;
      ships[ship].mats[key] = (ships[ship].mats[key] || 0) + q;
    });
    return Object.values(ships)
      .map((s) => ({
        ship: s.ship,
        total: s.total,
        top: Object.entries(s.mats).map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty).slice(0, 5),
      }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 12);
  }, [periodOuts]);

  // 📈 소모 추이 (선택한 호선)
  const trendData = useMemo(() => {
    const map = {};
    periodOuts
      .filter((t) => String(t.shipNo).trim() === selectedShip)
      .forEach((t) => {
        const raw = String(t.at || "").replace("T", " ");
        const key = period === "day" ? `${raw.slice(11, 13)}시` : raw.slice(0, 10);
        if (!map[key]) map[key] = { label: key, plan: 0, extra: 0 };
        const q = Number(t.qty) || 0;
        if (getIssueKind(t) === "정발주") map[key].plan += q;
        else map[key].extra += q;
      });
    return Object.values(map).sort((a, b) => a.label.localeCompare(b.label)).slice(-45);
  }, [periodOuts, selectedShip, period]);

  // 🥧 프로젝트 비중 (선택한 호선)
  const projectShareData = useMemo(() => {
    const map = {};
    chartOutTxs.forEach((t) => {
      if (String(t.shipNo || "").trim() !== selectedShip) return;
      if (periodStart) {
        const d = new Date(String(t.at || "").replace(" ", "T"));
        if (Number.isNaN(d.getTime()) || d < periodStart) return;
      }
      const key = String(t.project || "").trim() || "미입력";
      map[key] = (map[key] || 0) + (Number(t.qty) || 0);
    });
    return Object.entries(map).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
  }, [chartOutTxs, selectedShip, periodStart]);

  // 자재별 막대 외의 그래프를 그리는 함수
  const renderExtraChart = () => {
    const box = {
      flex: 1, minHeight: 0, position: "relative",
      background: "linear-gradient(180deg, #0C2133 0%, #0A1A29 100%)",
      border: "1px solid #18354D", borderRadius: 9,
    };
    const empty = (text) => <EmptyState icon={ScanLine} text={text} color="#5E86A3" />;
    const tip = { background: "#0F2233", border: "1px solid #315775", borderRadius: 8, fontSize: 11 };
    const axis = { fill: "#718CA2", fontSize: 10 };
    const legendStyle = { fontSize: 11, color: "#9FB4C7" };

    if (chartMode === "ships") {
      if (shipCompareData.length === 0) return empty(`${PERIOD_META[period].label} 출고 이력이 없습니다.`);
      return (
        <div style={box}>
          <div style={{ position: "absolute", inset: 0, padding: "8px 6px 4px 0" }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={shipCompareData.slice(0, 15)}
                margin={{ top: 8, right: 16, left: 0, bottom: 4 }}
                onClick={(s) => {
                  if (s?.activeLabel) { setSelectedShip(s.activeLabel); setSelectedProject(ALL_PROJECTS); }
                }}
              >
                <CartesianGrid stroke="#17293B" vertical={false} />
                <XAxis dataKey="ship" tick={axis} axisLine={{ stroke: "#1F3B54" }} tickLine={false} interval={0} />
                <YAxis tick={axis} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: "#38BDF80D" }} contentStyle={tip} labelStyle={{ color: "#E7EEF5", fontWeight: 700 }} />
                <Legend verticalAlign="top" height={24} iconSize={9} wrapperStyle={legendStyle} />
                <Bar dataKey="plan" name="정발주" stackId="s" fill="#F5A623" barSize={26} />
                <Bar dataKey="extra" name="추가건" stackId="s" fill="#38BDF8" radius={[5, 5, 0, 0]} barSize={26} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      );
    }

    if (chartMode === "split") {
      if (splitData.length === 0) return empty(`${PERIOD_META[period].label} 출고 이력이 없습니다.`);
      return (
        <div style={box}>
          <div style={{
            position: "absolute", inset: 0, overflowY: "auto", padding: 10, alignContent: "start",
            display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))", gap: 10,
          }}>
            {splitData.map((s) => {
              const max = Math.max(...s.top.map((m) => m.qty), 1);
              return (
                <div
                  key={s.ship}
                  onClick={() => { setSelectedShip(s.ship); setSelectedProject(ALL_PROJECTS); }}
                  title="누르면 이 호선이 선택됩니다"
                  style={{
                    background: "#0B1C2C", borderRadius: 9, padding: "9px 11px", cursor: "pointer",
                    border: `1px solid ${s.ship === selectedShip ? "#38BDF8" : "#1F3B54"}`,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 7 }}>
                    <span style={{ fontWeight: 800, fontSize: 13, color: "#38BDF8" }}>{s.ship}</span>
                    <span style={{ fontSize: 11, color: "#F5A623", fontFamily: "IBM Plex Mono", fontWeight: 700 }}>
                      총 {s.total.toLocaleString()}
                    </span>
                  </div>
                  {s.top.map((m) => (
                    <div key={m.name} style={{ marginBottom: 5 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 6, fontSize: 10.5, color: "#9FB4C7" }}>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.name}</span>
                        <span style={{ fontFamily: "IBM Plex Mono", flexShrink: 0 }}>{m.qty}</span>
                      </div>
                      <div style={{ height: 5, borderRadius: 3, background: "#12293D", marginTop: 2 }}>
                        <div style={{ width: `${(m.qty / max) * 100}%`, height: "100%", borderRadius: 3, background: "#38BDF8" }} />
                      </div>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    if (chartMode === "trend") {
      if (trendData.length === 0) return empty(`[${selectedShip}] ${PERIOD_META[period].label} 출고 이력이 없습니다.`);
      return (
        <div style={box}>
          <div style={{ position: "absolute", inset: 0, padding: "8px 10px 4px 0" }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trendData} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
                <CartesianGrid stroke="#17293B" vertical={false} />
                <XAxis
                  dataKey="label" tick={axis} axisLine={{ stroke: "#1F3B54" }} tickLine={false}
                  tickFormatter={(v) => (period === "day" ? v : String(v).slice(5))}
                />
                <YAxis tick={axis} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={tip} labelStyle={{ color: "#E7EEF5", fontWeight: 700 }} />
                <Legend verticalAlign="top" height={24} iconSize={9} wrapperStyle={legendStyle} />
                <Area type="monotone" dataKey="plan" name="정발주" stackId="u" stroke="#F5A623" fill="#F5A62335" strokeWidth={2} />
                <Area type="monotone" dataKey="extra" name="추가건" stackId="u" stroke="#38BDF8" fill="#38BDF835" strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      );
    }

    if (chartMode === "project") {
      if (projectShareData.length === 0) return empty(`[${selectedShip}] ${PERIOD_META[period].label} 출고 이력이 없습니다.`);
      return (
        <div style={box}>
          <div style={{ position: "absolute", inset: 0 }}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={projectShareData} dataKey="value" nameKey="name"
                  innerRadius="46%" outerRadius="74%" paddingAngle={2} stroke="none"
                  labelLine={false}
                  label={(p) => (
                    <text x={p.x} y={p.y} fill="#E7EEF5" fontSize={11} fontWeight={700}
                      textAnchor={p.x > p.cx ? "start" : "end"} dominantBaseline="central">
                      {`${Math.round(p.percent * 100)}%`}
                    </text>
                  )}
                >
                  {projectShareData.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                </Pie>
                <Tooltip contentStyle={tip} />
                <Legend verticalAlign="bottom" iconSize={9} wrapperStyle={legendStyle} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      );
    }

    return null;
  };
  /* ---- 호선·프로젝트 합친 버튼 목록 ---- */
  const comboList = useMemo(() => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const todayStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

    const ships = {};
    chartOutTxs.forEach((t) => {
      const ship = String(t.shipNo || "").trim();
      if (!ship || ship === "미입력" || ship === "소모자재") return;

      const at = String(t.at || "").replace("T", " ");
      if (periodStart) {
        const dt = new Date(at.replace(" ", "T"));
        if (Number.isNaN(dt.getTime()) || dt < periodStart) return;
      }

      const proj = String(t.project || "").trim();
      const validProj = proj && proj !== "미입력";
      const isToday = at.startsWith(todayStr);

      if (!ships[ship]) ships[ship] = { ship, lastAt: "", count: 0, today: false, projects: {} };
      const s = ships[ship];
      s.count += 1;
      if (at > s.lastAt) s.lastAt = at;
      if (isToday) s.today = true;

      if (validProj) {
        if (!s.projects[proj]) s.projects[proj] = { project: proj, lastAt: "", count: 0, today: false };
        const p = s.projects[proj];
        p.count += 1;
        if (at > p.lastAt) p.lastAt = at;
        if (isToday) p.today = true;
      }
    });

    const out = [];
    Object.values(ships)
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
      .forEach((s) => {
        const projs = Object.values(s.projects).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
        if (projs.length === 0) {
          // 프로젝트 기록이 전혀 없는 호선만 예외로 버튼 하나를 만듭니다 (기록이 안 보이는 일이 없도록)
          out.push({ key: `${s.ship}::${ALL_PROJECTS}`, ship: s.ship, project: ALL_PROJECTS, count: s.count, today: s.today });
          return;
        }
        projs.forEach((p) => {
          out.push({ key: `${s.ship}::${p.project}`, ship: s.ship, project: p.project, count: p.count, today: p.today });
        });
      });
    // 오늘 불출이 있는 버튼을 앞으로 (그 안에서는 기존 순서 유지)
    return [...out.filter((c) => c.today), ...out.filter((c) => !c.today)];
  }, [chartOutTxs, periodStart]);
  // 호선·프로젝트 버튼 검색
  const [comboSearch, setComboSearch] = useState("");
  const visibleCombos = useMemo(() => {
    const q = comboSearch.trim().toLowerCase();
    if (!q) return comboList;
    return comboList.filter((c) => `${c.ship} ${c.project}`.toLowerCase().includes(q));
  }, [comboList, comboSearch]);

  // 기간을 바꿔서 지금 선택한 조합이 목록에 없으면, 같은 호선(없으면 맨 앞 버튼)으로 자동 이동
  useEffect(() => {
    if (comboList.length === 0) return;
    if (comboList.some((c) => c.ship === selectedShip && c.project === selectedProject)) return;
    const pick = comboList.find((c) => c.ship === selectedShip) || comboList[0];
    setSelectedShip(pick.ship);
    setSelectedProject(pick.project);
  }, [comboList, selectedShip, selectedProject]);

  // 대시보드를 처음 열 때 맨 앞 버튼(오늘 불출 호선)을 자동 선택
  const initialPickDoneRef = useRef(false);
  useEffect(() => {
    if (initialPickDoneRef.current || comboList.length === 0) return;
    initialPickDoneRef.current = true;
    setSelectedShip(comboList[0].ship);
    setSelectedProject(comboList[0].project);
  }, [comboList]);
    /* ---- 자재 누적 사용량 순위 ---- */
  const [rankSearch, setRankSearch] = useState("");
  const [rankDetailCode, setRankDetailCode] = useState(null);

  const usageRankAll = useMemo(() => {
    const map = {};
    chartOutTxs.forEach((t) => {
      const code = String(t.itemCode || "").trim();
      if (!code) return;
      if (!map[code]) {
        map[code] = { code, name: t.itemName || code, unit: t.unit || "EA", qty: 0, plan: 0, extra: 0, count: 0, projects: {}, ships: {} };
      }
      const m = map[code];
      const q = Number(t.qty) || 0;
      const isPlan = getIssueKind(t) === "정발주";
      m.qty += q;
      m.count += 1;
      if (isPlan) m.plan += q; else m.extra += q;

      const proj = String(t.project || "").trim() || "프로젝트 없음";
      if (!m.projects[proj]) m.projects[proj] = { name: proj, qty: 0, plan: 0, extra: 0 };
      m.projects[proj].qty += q;
      if (isPlan) m.projects[proj].plan += q; else m.projects[proj].extra += q;

      const ship = String(t.shipNo || "").trim() || "미입력";
      if (!m.ships[ship]) m.ships[ship] = { name: ship, qty: 0, plan: 0, extra: 0 };
      m.ships[ship].qty += q;
      if (isPlan) m.ships[ship].plan += q; else m.ships[ship].extra += q;
    });
    return Object.values(map).sort((a, b) => b.qty - a.qty);
  }, [chartOutTxs]);

  const rankList = useMemo(() => {
    const q = rankSearch.trim().toLowerCase();
    if (!q) return usageRankAll;
    return usageRankAll.filter((r) => String(r.name).toLowerCase().includes(q) || String(r.code).toLowerCase().includes(q));
  }, [usageRankAll, rankSearch]);

  const rankDetail = useMemo(() => usageRankAll.find((r) => r.code === rankDetailCode) || null, [usageRankAll, rankDetailCode]);
  const rankDetailProjects = useMemo(() => (rankDetail ? Object.values(rankDetail.projects).sort((a, b) => b.qty - a.qty) : []), [rankDetail]);
  const rankDetailShips = useMemo(() => (rankDetail ? Object.values(rankDetail.ships).sort((a, b) => b.qty - a.qty) : []), [rankDetail]);

  const recentAll = useMemo(() => {
    const parseAt = (t) => {
      const d = new Date(String(t.at || "").replace(" ", "T"));
      return Number.isNaN(d.getTime()) ? 0 : d.getTime();
    };
    return [...txs].sort((a, b) => parseAt(b) - parseAt(a));
  }, [txs]);

  const recentTotalPages = Math.max(1, Math.ceil(recentAll.length / RECENT_PAGE_SIZE));
  const recent = useMemo(() => {
    const safePage = Math.min(recentPage, recentTotalPages);
    const start = (safePage - 1) * RECENT_PAGE_SIZE;
    return recentAll.slice(start, start + RECENT_PAGE_SIZE);
  }, [recentAll, recentPage, recentTotalPages]);

  useEffect(() => {
    if (recentPage > recentTotalPages) setRecentPage(recentTotalPages);
  }, [recentPage, recentTotalPages]);

   /* ---- 일일 출고 이력 (날짜를 넘겨가며 하루치 출고 보기) ---- */
  const dailyToday = () => nowStr().slice(0, 10);
  const [dailyDate, setDailyDate] = useState(dailyToday);
  const shiftDailyDate = (delta) => {
    const d = new Date(`${dailyDate || dailyToday()}T00:00:00`);
    d.setDate(d.getDate() + delta);
    const pad = (n) => String(n).padStart(2, "0");
    setDailyDate(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  };
  const dailyOuts = useMemo(
    () => chartOutTxs
      .filter((t) => String(t.at || "").replace("T", " ").startsWith(dailyDate))
      .sort((a, b) => String(b.at || "").localeCompare(String(a.at || ""))),
    [chartOutTxs, dailyDate]
  );
  const dailyShipCount = useMemo(
    () => new Set(dailyOuts.map((t) => String(t.shipNo || "").trim()).filter(Boolean)).size,
    [dailyOuts]
  );

  /* ---- 불출 진행 현황 (호선별 카드) ---- */
  const [boardDays, setBoardDays] = useState(() => {
    try {
      const v = Number(localStorage.getItem("panel:dashBoardDays"));
      return [0, 3, 7, 30].includes(v) ? v : 7;
    } catch { return 7; }
  });
  const changeBoardDays = (v) => {
    setBoardDays(v);
    try { localStorage.setItem("panel:dashBoardDays", String(v)); } catch {}
  };

  const shipBoard = useMemo(() => {
    const parseTs = (t) => {
      const d = new Date(String(t.at || "").replace(" ", "T"));
      return Number.isNaN(d.getTime()) ? 0 : d.getTime();
    };
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const since = boardDays === 0 ? startToday : startToday - (boardDays - 1) * 86400000;

    const outIds = new Set(chartOutTxs.map((t) => t.id));
    const returns = (txs || []).filter((t) => t.type === "return" && t.deleted !== true && !outIds.has(t.id));
    const all = [...chartOutTxs, ...returns];

    const map = {};
    all.forEach((t) => {
      const ship = String(t.shipNo || "").trim();
      if (!ship || ship === "미입력" || ship === "소모자재") return;
      const ts = parseTs(t);
      if (!ts || ts < since) return;

      if (!map[ship]) {
        map[ship] = { ship, outCount: 0, todayCount: 0, plan: 0, extra: 0, lastTs: 0, projects: {}, items: {}, recent: [] };
      }
      const m = map[ship];
      const isReturn = t.type === "return";
      if (ts > m.lastTs) m.lastTs = ts;

      let label = "반납";
      let color = "#22D3EE";
      if (!isReturn) {
        m.outCount += 1;
        if (ts >= startToday) m.todayCount += 1;
        if (getIssueKind(t) === "정발주") { m.plan += 1; label = "정발주"; color = "#F5A623"; }
        else { m.extra += 1; label = "추가건"; color = "#38BDF8"; }
        const code = String(t.itemCode || "");
        m.items[code] = true;
      }

      const proj = String(t.project || "").trim();
      if (proj && proj !== "미입력") m.projects[proj] = (m.projects[proj] || 0) + 1;

      m.recent.push({ id: t.id, ts, label, color, name: t.itemName || t.itemCode, qty: Number(t.qty) || 0, unit: t.unit || "EA" });
    });

    return Object.values(map)
      .map((m) => ({
        ...m,
        itemKinds: Object.keys(m.items).length,
        projectList: Object.entries(m.projects).sort((a, b) => b[1] - a[1]).map(([name]) => name),
        recent: m.recent.sort((a, b) => b.ts - a.ts).slice(0, 3),
      }))
      .sort((a, b) => b.lastTs - a.lastTs);
  }, [chartOutTxs, txs, boardDays]);

  /* ---- 공정률 관리 (ship_issue_admin 테이블 · 모든 기기 공유)
         prog:<공정id>         = 공정 한 줄 (호선/프로젝트/납기 ...)
         pnl:<공정id>:<판넬id> = 그 공정에 속한 판넬 하나 (단계별 상태) ---- */
  const PROG_CACHE_KEY = "panel:progressCache";
  const PROG_PANEL_CACHE_KEY = "panel:progressPanelCache";
  const PROG_STATUS = ["대기", "작업중", "납품완료", "보류"];
  const PROG_COLOR = { "대기": "#7F97AC", "작업중": "#38BDF8", "납품완료": "#35D08C", "보류": "#F5A623" };
  const PROG_BLANK = { id: "", ship: "", project: "", panel: "", vendor: "", due: "", status: "대기", percent: 0, memo: "" };

  const readProgCache = (key) => {
    try {
      const v = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(v) ? v : [];
    } catch { return []; }
  };

  const [progRows, setProgRows] = useState(() => readProgCache(PROG_CACHE_KEY));
  const [progPanels, setProgPanels] = useState(() => readProgCache(PROG_PANEL_CACHE_KEY));
  const [progForm, setProgForm] = useState(null);
  const [panelModalId, setPanelModalId] = useState(null);
  const [progFilter, setProgFilter] = useState("active");
  const [progSearch, setProgSearch] = useState("");
  const [progSort, setProgSort] = useState("due");
  const [progDrafts, setProgDrafts] = useState({});
  const progSavingRef = useRef(0);
  const progVerRef = useRef(0);

  useEffect(() => {
    try { localStorage.setItem(PROG_CACHE_KEY, JSON.stringify(progRows)); } catch {}
  }, [progRows]);
  useEffect(() => {
    try { localStorage.setItem(PROG_PANEL_CACHE_KEY, JSON.stringify(progPanels)); } catch {}
  }, [progPanels]);

  const loadProgress = useCallback(async () => {
    if (!supabase) return;
    if (!isProgressPage) return; // 대시보드 화면에서는 공정률 데이터를 불러오지 않음
    const ver = progVerRef.current;
    try {
      const [rowData, panelData] = await Promise.all([fetchProgByPrefix("prog:"), fetchProgByPrefix("pnl:")]);
      // 조회 도중 저장이 있었다면 옛 데이터로 덮어쓰지 않음
      if (progSavingRef.current > 0 || progVerRef.current !== ver) return;
      setProgRows(
        rowData
          .map((r) => {
            try { return { id: String(r.key).slice(5), ...JSON.parse(r.value) }; } catch { return null; }
          })
          .filter(Boolean)
      );
      setProgPanels(
        panelData
          .map((r) => {
            const parts = String(r.key).split(":");
            try { return { id: parts[2], rowId: parts[1], ...JSON.parse(r.value) }; } catch { return null; }
          })
          .filter((p) => p && p.id && p.rowId)
      );
    } catch (e) {
      console.warn("공정률 조회 실패:", e);
    }
  }, []);

  useEffect(() => {
    loadProgress();
    const t = setInterval(loadProgress, 15000);
    return () => clearInterval(t);
  }, [loadProgress]);

  const saveProgRow = async (row) => {
    const { id, hasPanels, panelCount, roll, ...rest } = row;
    const payload = { ...rest, updatedAt: nowStr() };
    setProgRows((prev) =>
      prev.some((r) => r.id === id)
        ? prev.map((r) => (r.id === id ? { id, ...payload } : r))
        : [{ id, ...payload }, ...prev]
    );
    if (!supabase) return;
    progSavingRef.current += 1;
    progVerRef.current += 1;
    try {
      const { error } = await supabase
        .from("ship_issue_admin")
        .upsert({ key: `prog:${id}`, value: JSON.stringify(payload), updated_at: new Date().toISOString() }, { onConflict: "key" });
      if (error) throw error;
    } catch (e) {
      console.error("공정률 저장 오류:", e);
      alert("공정률 저장에 실패했습니다. 다른 기기에는 반영되지 않았을 수 있어요.");
    } finally {
      progSavingRef.current -= 1;
    }
  };

  // 판넬 저장 (한 개든 여러 개든 한 번에)
  const savePanels = async (list) => {
    const stamped = list.map((p) => ({ ...p, updatedAt: nowStr() }));
    setProgPanels((prev) => {
      const map = new Map(prev.map((p) => [p.id, p]));
      stamped.forEach((p) => map.set(p.id, p));
      return Array.from(map.values());
    });
    if (!supabase) return;
    progSavingRef.current += 1;
    progVerRef.current += 1;
    try {
      for (let i = 0; i < stamped.length; i += 200) {
        const chunk = stamped.slice(i, i + 200).map((p) => {
          const { id, rowId, ...rest } = p;
          return { key: `pnl:${rowId}:${id}`, value: JSON.stringify(rest), updated_at: new Date().toISOString() };
        });
        const { error } = await supabase.from("ship_issue_admin").upsert(chunk, { onConflict: "key" });
        if (error) throw error;
      }
    } catch (e) {
      console.error("판넬 저장 오류:", e);
      alert("판넬 저장에 실패했습니다. 다른 기기에는 반영되지 않았을 수 있어요.");
    } finally {
      progSavingRef.current -= 1;
    }
  };

  const deletePanels = async (list) => {
    const ids = new Set(list.map((p) => p.id));
    setProgPanels((prev) => prev.filter((p) => !ids.has(p.id)));
    if (!supabase) return;
    progSavingRef.current += 1;
    progVerRef.current += 1;
    try {
      const keys = list.map((p) => `pnl:${p.rowId}:${p.id}`);
      for (let i = 0; i < keys.length; i += 100) {
        const { error } = await supabase.from("ship_issue_admin").delete().in("key", keys.slice(i, i + 100));
        if (error) throw error;
      }
    } catch (e) {
      console.error("판넬 삭제 오류:", e);
      alert("판넬 삭제에 실패했습니다.");
      loadProgress();
    } finally {
      progSavingRef.current -= 1;
    }
  };

  const deleteProgRow = async (row) => {
    const mine = progPanels.filter((p) => p.rowId === row.id);
    const msg = mine.length
      ? `[${row.ship || row.panel || "공정"}] 공정과 등록된 판넬 ${mine.length}개를 모두 삭제할까요?`
      : `[${row.ship || row.panel || "공정"}] 항목을 삭제할까요?`;
    if (!window.confirm(msg)) return;
    setProgRows((prev) => prev.filter((r) => r.id !== row.id));
    setProgPanels((prev) => prev.filter((p) => p.rowId !== row.id));
    if (panelModalId === row.id) setPanelModalId(null);
    if (!supabase) return;
    progSavingRef.current += 1;
    progVerRef.current += 1;
    try {
      const keys = [`prog:${row.id}`, ...mine.map((p) => `pnl:${row.id}:${p.id}`)];
      for (let i = 0; i < keys.length; i += 100) {
        const { error } = await supabase.from("ship_issue_admin").delete().in("key", keys.slice(i, i + 100));
        if (error) throw error;
      }
    } catch (e) {
      console.error("공정률 삭제 오류:", e);
      alert("삭제에 실패했습니다.");
      loadProgress();
    } finally {
      progSavingRef.current -= 1;
    }
  };

  const progDday = (due) => {
    if (!due) return null;
    const t = new Date(`${due}T00:00:00`).getTime();
    if (Number.isNaN(t)) return null;
    const d = new Date();
    const today = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    return Math.round((t - today) / 86400000);
  };

  const progDdayView = (r) => {
    const d = progDday(r.due);
    if (d === null) return { text: "-", sub: "", color: "#5E86A3" };
    if (r.status === "납품완료") return { text: "완료", sub: r.due, color: "#35D08C" };
    if (d < 0) return { text: `D+${-d}`, sub: r.due, color: "#EF5350" };
    if (d === 0) return { text: "D-Day", sub: r.due, color: "#F5A623" };
    if (d <= 7) return { text: `D-${d}`, sub: r.due, color: "#F5A623" };
    return { text: `D-${d}`, sub: r.due, color: "#9FB4C7" };
  };

  const progBarColor = (r) => {
    const p = Number(r.percent) || 0;
    const d = progDday(r.due);
    if (r.status === "납품완료" || p >= 100) return "#35D08C";
    if (r.status === "보류") return "#F5A623";
    if (d !== null && d < 0) return "#EF5350";
    if (d !== null && d <= 7 && p < 70) return "#F5A623";
    return "#3B82F6";
  };

  // (판넬이 없는 공정만) 공정률 숫자를 바꾸면 상태도 자동 정리
  const commitProgPercent = (row, raw) => {
    const v = Math.min(100, Math.max(0, Math.round(Number(raw))));
    setProgDrafts((p) => { const n = { ...p }; delete n[row.id]; return n; });
    if (Number.isNaN(v) || v === (Number(row.percent) || 0)) return;
    let status = row.status;
    if (v >= 100) status = "납품완료";
    else if (status === "납품완료") status = "작업중";
    else if (v > 0 && status === "대기") status = "작업중";
    saveProgRow({ ...row, percent: v, status });
  };

  const changeProgStatus = (row, status) => {
    saveProgRow({ ...row, status, percent: status === "납품완료" ? 100 : row.percent });
  };

  // (판넬이 있는 공정) 상태는 자동 계산 — '보류'만 수동으로 걸 수 있음
  const setProgHold = (row, hold) => {
    const raw = progRows.find((r) => r.id === row.id) || row;
    saveProgRow({ ...raw, status: hold ? "보류" : "대기" });
  };

  const openProgEdit = (r) => setProgForm({ ...PROG_BLANK, ...(progRows.find((x) => x.id === r.id) || r) });

  const pf = (key) => (e) => setProgForm((p) => ({ ...p, [key]: e.target.value }));

  const submitProgForm = async (openPanels = false) => {
    const f = progForm;
    if (!String(f.ship).trim() && !String(f.panel).trim()) {
      alert("호선/공사명 또는 판넬명을 입력해주세요.");
      return;
    }
    const percent = Math.min(100, Math.max(0, Math.round(Number(f.percent) || 0)));
    let status = f.status;
    if (percent >= 100) status = "납품완료";
    const id = f.id || uid("PRG");
    await saveProgRow({
      id,
      ship: String(f.ship).trim(),
      project: String(f.project).trim(),
      panel: String(f.panel).trim(),
      vendor: String(f.vendor).trim(),
      due: f.due || "",
      status,
      percent,
      memo: String(f.memo || "").trim(),
      createdAt: f.createdAt || nowStr(),
    });
    setProgForm(null);
    if (openPanels) setPanelModalId(id);
    chooseFolder(String(f.project || "").trim() || PROG_NONE);
  };

  // 공정별 판넬 묶음 + 판넬이 있으면 공정률/상태를 판넬에서 자동 계산
  const panelsByRow = useMemo(() => {
    const m = {};
    progPanels.forEach((p) => {
      if (!m[p.rowId]) m[p.rowId] = [];
      m[p.rowId].push(p);
    });
    Object.values(m).forEach((arr) => arr.sort(comparePanels));
    return m;
  }, [progPanels]);

  const progViewAll = useMemo(
    () =>
      progRows.map((r) => {
        const list = panelsByRow[r.id] || [];
        if (!list.length) return { ...r, hasPanels: false, panelCount: 0 };
        const roll = rollupPanels(r, list);
        return { ...r, percent: roll.percent, status: roll.status, hasPanels: true, panelCount: list.length, roll };
      }),
    [progRows, panelsByRow]
  );

  /* ---- 공정률 폴더 (첫 화면 = 폴더 목록 / 폴더를 열면 공정률 표)
         progfolder:<이름> = 직접 만든 폴더 (ship_issue_admin 테이블 · 모든 기기 공유) ---- */
  const PROG_FOLDER_CACHE = "panel:progFolderList";
  const PROG_NONE = "__none";
  const [progFolder, setProgFolder] = useState(""); // "" = 폴더 목록(첫 화면)
  const [progShipFilter, setProgShipFilter] = useState("");
  const [isMobile, setIsMobile] = useState(() => typeof window !== "undefined" && window.innerWidth <= 768);
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 768);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [folderStore, setFolderStore] = useState(() => {
    try {
      const v = JSON.parse(localStorage.getItem(PROG_FOLDER_CACHE) || "[]");
      return Array.isArray(v) ? v : [];
    } catch { return []; }
  });
  /* ---- 공정률 접근 방식 (읽기전용 / 관리자) · 비밀번호는 앱에서 설정 (모든 기기 공유) ---- */
  const PROG_PW_KEY = "cfg:progpw";
  const sha256Hex = async (text) => {
    const raw = `mroprog:${String(text)}`;
    try {
      const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
      return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
    } catch {
      return `plain:${raw}`; // 암호화 기능이 없는 환경 대비
    }
  };
  // 저장된 비밀번호 값 조회: "" = 아직 안 만듦 / null = 서버 확인 실패
  const fetchPwHash = async () => {
    if (!supabase) return null;
    try {
      const { data, error } = await supabase.from("ship_issue_admin").select("value").eq("key", PROG_PW_KEY).maybeSingle();
      if (error) throw error;
      if (!data || !data.value) return "";
      try { return JSON.parse(data.value).hash || ""; } catch { return ""; }
    } catch (e) {
      console.warn("비밀번호 조회 실패:", e);
      return null;
    }
  };

  const [progAccess, setProgAccess] = useState("view"); // "view" = 읽기전용 / "admin" = 관리자
  const progReadOnly = progAccess !== "admin";
  const [progAdminOk, setProgAdminOk] = useState(() => {
    try { return sessionStorage.getItem("panel:progAdminOk") === "1"; } catch { return false; }
  });
  const [progGate, setProgGate] = useState(null); // { folderId, step: "choose" | "pw" | "set", after, change }
  const [progGatePw, setProgGatePw] = useState("");
  const [progGatePw2, setProgGatePw2] = useState("");
  const [progGateErr, setProgGateErr] = useState("");
  const resetGateInputs = () => { setProgGatePw(""); setProgGatePw2(""); setProgGateErr(""); };

  const openFolderGate = (folderId) => { resetGateInputs(); setProgGate({ folderId, step: "choose" }); };

  // 비밀번호 확인창 열기 (아직 비밀번호가 없으면 '만들기' 창으로)
  const askAdminPw = async (after, folderId = null) => {
    resetGateInputs();
    const h = await fetchPwHash();
    if (h === null) { setProgGate(null); alert("서버에서 비밀번호를 확인하지 못했습니다. 잠시 뒤 다시 시도해주세요."); return; }
    setProgGate({ folderId, step: h ? "pw" : "set", after });
  };
  const requireAdmin = (after) => { if (progAdminOk) after(); else askAdminPw(after); };
  const enterFolderAs = (folderId, access) => {
    const go = () => { setProgAccess(access); chooseFolder(folderId); setProgGate(null); };
    if (access === "admin" && !progAdminOk) askAdminPw(go, folderId); else go();
  };
  const changeProgPw = () => { resetGateInputs(); setProgGate({ folderId: null, step: "set", after: null, change: true }); };

  const finishAdminAuth = () => {
    setProgAdminOk(true);
    try { sessionStorage.setItem("panel:progAdminOk", "1"); } catch {}
    const after = progGate && progGate.after;
    setProgGate(null);
    if (after) after();
  };

  const submitGatePw = async () => {
    const h = await fetchPwHash();
    if (h === null) { setProgGateErr("서버에서 비밀번호를 확인하지 못했습니다."); return; }
    if (!h) { setProgGate({ ...progGate, step: "set" }); return; } // 그 사이 비밀번호가 지워진 경우
    if ((await sha256Hex(progGatePw)) !== h) { setProgGateErr("비밀번호가 올바르지 않습니다."); return; }
    finishAdminAuth();
  };

  const saveNewPw = async () => {
    if (progGatePw.length < 4) { setProgGateErr("비밀번호는 4자 이상으로 입력해주세요."); return; }
    if (progGatePw !== progGatePw2) { setProgGateErr("두 번 입력한 비밀번호가 다릅니다."); return; }
    if (!supabase) { setProgGateErr("서버에 연결되어 있지 않습니다."); return; }
    try {
      const hash = await sha256Hex(progGatePw);
      const { error } = await supabase
        .from("ship_issue_admin")
        .upsert({ key: PROG_PW_KEY, value: JSON.stringify({ hash, at: nowStr() }), updated_at: new Date().toISOString() }, { onConflict: "key" });
      if (error) throw error;
      if (progGate && progGate.change) alert("비밀번호가 변경되었습니다.");
      finishAdminAuth();
    } catch (e) {
      console.error("비밀번호 저장 오류:", e);
      setProgGateErr("비밀번호 저장에 실패했습니다.");
    }
  };

  const chooseFolder = (id) => {
    setProgFolder(!id || id === "__all" ? "" : id);
    if (!id || id === "__all") setProgAccess("view");
    setProgShipFilter("");
  };
  const folderOf = (r) => String(r.project || "").trim() || PROG_NONE;
  const folderLabel = (id) => (id === PROG_NONE ? "미분류" : id);

  useEffect(() => {
    try { localStorage.setItem(PROG_FOLDER_CACHE, JSON.stringify(folderStore)); } catch {}
  }, [folderStore]);

  // 직접 만든 폴더 불러오기 (공정률 화면에서만)
  useEffect(() => {
    if (!isProgressPage) return undefined;
    let alive = true;
    const loadFolders = async () => {
      if (!supabase) return;
      try {
        const rows = await fetchProgByPrefix("progfolder:");
        if (!alive || progSavingRef.current > 0) return;
        setFolderStore(
          rows.map((r) => {
            let at = "";
            try { at = JSON.parse(r.value)?.at || ""; } catch {}
            return { name: String(r.key).slice(11), at };
          })
        );
      } catch (e) {
        console.warn("폴더 조회 실패:", e);
      }
    };
    loadFolders();
    const t = setInterval(loadFolders, 15000);
    return () => { alive = false; clearInterval(t); };
  }, [isProgressPage]);

  const progFolderStat = (rows) => {
    const open = rows.filter((r) => r.status !== "납품완료");
    const avg = open.length
      ? Math.round(open.reduce((s, r) => s + (Number(r.percent) || 0), 0) / open.length)
      : (rows.length ? 100 : 0);
    let late = 0;
    open.forEach((r) => {
      if (r.status === "보류") return;
      const d = progDday(r.due);
      if (d !== null && d < 0) late += 1;
    });
    return { count: rows.length, open: open.length, avg, late };
  };

  // 폴더 목록 = 직접 만든 폴더 + 공정이 들어 있는 프로젝트 (+ 프로젝트가 없는 공정은 '미분류')
  const progFolders = useMemo(() => {
    const map = new Map();
    const ensure = (id) => { if (!map.has(id)) map.set(id, []); return map.get(id); };
    [...folderStore]
      .sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")))
      .forEach((f) => ensure(f.name));
    progViewAll.forEach((r) => ensure(folderOf(r)).push(r));
    return Array.from(map.entries())
      .map(([id, rows]) => ({ id, label: folderLabel(id), ...progFolderStat(rows) }))
      .sort((a, b) => (a.id === PROG_NONE) - (b.id === PROG_NONE)); // 미분류는 맨 뒤
  }, [progViewAll, folderStore]);

  const addProgFolder = async () => {
    const name = String(window.prompt("새 폴더(프로젝트) 이름을 입력하세요.\n예: GSP") || "").trim();
    if (!name) return;
    if (name === PROG_NONE || name === "미분류") { alert("사용할 수 없는 이름입니다."); return; }
    if (progFolders.some((f) => f.id.toLowerCase() === name.toLowerCase())) {
      alert("이미 같은 이름의 폴더가 있습니다.");
      return;
    }
    const at = nowStr();
    setFolderStore((p) => [...p, { name, at }]);
    if (!supabase) return;
    progSavingRef.current += 1;
    progVerRef.current += 1;
    try {
      const { error } = await supabase
        .from("ship_issue_admin")
        .upsert({ key: `progfolder:${name}`, value: JSON.stringify({ at }), updated_at: new Date().toISOString() }, { onConflict: "key" });
      if (error) throw error;
    } catch (e) {
      console.error("폴더 저장 오류:", e);
      alert("폴더 저장에 실패했습니다. 다른 기기에는 반영되지 않았을 수 있어요.");
    } finally {
      progSavingRef.current -= 1;
    }
  };

  /* 폴더 오른쪽 클릭 메뉴 */
  const [folderMenu, setFolderMenu] = useState(null); // { id, x, y }
  useEffect(() => {
    if (!folderMenu) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setFolderMenu(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [folderMenu]);

  // 공정이 들어 있는 폴더는 자동 저장 (공정을 모두 지워도 폴더가 남도록)
  useEffect(() => {
    if (!isProgressPage) return;
    const stored = new Set(folderStore.map((f) => f.name));
    const missing = progFolders.filter((f) => f.id !== PROG_NONE && f.count > 0 && !stored.has(f.id));
    if (!missing.length) return;
    const at = nowStr();
    setFolderStore((p) => [...p, ...missing.map((f) => ({ name: f.id, at }))]);
    if (!supabase) return;
    supabase
      .from("ship_issue_admin")
      .upsert(
        missing.map((f) => ({ key: `progfolder:${f.id}`, value: JSON.stringify({ at }), updated_at: new Date().toISOString() })),
        { onConflict: "key", ignoreDuplicates: true }
      )
      .then(({ error }) => { if (error) console.warn("폴더 자동 저장 실패:", error); });
  }, [progFolders, folderStore, isProgressPage]);

  // 폴더 삭제: 비어 있을 때만 가능
  const deleteProgFolder = async (f) => {
    if (f.id === PROG_NONE) return;
    const inside = progRows.filter((r) => folderOf(r) === f.id).length;
    if (inside > 0) {
      alert(`폴더 안에 공정 ${inside}건이 있어서 삭제할 수 없습니다.\n공정을 모두 삭제하거나 다른 폴더로 옮긴 뒤 삭제해주세요.`);
      return;
    }
    if (!window.confirm(`[${f.label}] 폴더를 삭제할까요?`)) return;

    setFolderStore((prev) => prev.filter((x) => x.name !== f.id));
    if (progFolder === f.id) chooseFolder("");
    if (!supabase) return;

    progSavingRef.current += 1;
    progVerRef.current += 1;
    try {
      const { error } = await supabase.from("ship_issue_admin").delete().eq("key", `progfolder:${f.id}`);
      if (error) throw error;
    } catch (e) {
      console.error("폴더 삭제 오류:", e);
      alert("폴더 삭제에 실패했습니다.");
      setFolderStore((prev) => (prev.some((x) => x.name === f.id) ? prev : [...prev, { name: f.id, at: nowStr() }]));
    } finally {
      progSavingRef.current -= 1;
    }
  };

  // 폴더 이름 수정: 폴더 안 공정들의 프로젝트 이름도 함께 바뀜
  const renameProgFolder = async (f) => {
    if (f.id === PROG_NONE) return;
    const input = window.prompt(`[${f.label}] 폴더의 새 이름을 입력하세요.`, f.label);
    const name = String(input || "").trim();
    if (!name || name === f.id) return;
    if (name === PROG_NONE || name === "미분류") { alert("사용할 수 없는 이름입니다."); return; }
    if (progFolders.some((x) => x.id !== f.id && x.id.toLowerCase() === name.toLowerCase())) {
      alert("이미 같은 이름의 폴더가 있습니다.");
      return;
    }

    const rows = progRows.filter((r) => folderOf(r) === f.id);
    const at = (folderStore.find((x) => x.name === f.id) || {}).at || nowStr();

    setProgRows((prev) => prev.map((r) => (folderOf(r) === f.id ? { ...r, project: name } : r)));
    setFolderStore((prev) => [...prev.filter((x) => x.name !== f.id && x.name !== name), { name, at }]);
    if (progFolder === f.id) setProgFolder(name);
    if (!supabase) return;

    progSavingRef.current += 1;
    progVerRef.current += 1;
    try {
      const nowIso = new Date().toISOString();
      const up = await supabase
        .from("ship_issue_admin")
        .upsert({ key: `progfolder:${name}`, value: JSON.stringify({ at }), updated_at: nowIso }, { onConflict: "key" });
      if (up.error) throw up.error;
      const del = await supabase.from("ship_issue_admin").delete().eq("key", `progfolder:${f.id}`);
      if (del.error) throw del.error;

      for (let i = 0; i < rows.length; i += 100) {
        const chunk = rows.slice(i, i + 100).map((r) => {
          const { id, hasPanels, panelCount, roll, ...rest } = r;
          return { key: `prog:${id}`, value: JSON.stringify({ ...rest, project: name, updatedAt: nowStr() }), updated_at: nowIso };
        });
        const { error } = await supabase.from("ship_issue_admin").upsert(chunk, { onConflict: "key" });
        if (error) throw error;
      }
    } catch (e) {
      console.error("폴더 이름 수정 오류:", e);
      alert("폴더 이름 수정에 실패했습니다. 잠시 뒤 화면이 서버 기준으로 다시 맞춰집니다.");
      loadProgress();
    } finally {
      progSavingRef.current -= 1;
    }
  };
  // 선택한 폴더 안의 호선 목록 (하위 폴더 역할)
  const progFolderShips = useMemo(() => {
    const m = new Map();
    progViewAll.forEach((r) => {
      if (!progFolder || folderOf(r) !== progFolder) return;
      const s = String(r.ship || "").trim();
      if (!s) return;
      m.set(s, (m.get(s) || 0) + 1);
    });
    return Array.from(m.entries()).sort((a, b) => b[0].localeCompare(a[0], "ko", { numeric: true }));
  }, [progViewAll, progFolder]);

  // 폴더 안의 요약 · 필터 · 표가 쓰는 목록 = 열어 둔 폴더(와 호선)만
  const progView = useMemo(() => {
    if (!progFolder) return progViewAll;
    if (progSearch.trim()) return progViewAll; // 검색할 때는 모든 폴더에서 찾음
    return progViewAll.filter((r) =>
      folderOf(r) === progFolder &&
      (!progShipFilter || String(r.ship || "").trim() === progShipFilter)
    );
  }, [progViewAll, progFolder, progShipFilter, progSearch]);

  // 열어 둔 폴더가 사라졌으면 폴더 목록으로
  useEffect(() => {
    if (progFolder && progFolders.length > 0 && !progFolders.some((f) => f.id === progFolder)) {
      chooseFolder("");
    }
  }, [progFolders, progFolder]);

  const panelModalRow = useMemo(() => progRows.find((r) => r.id === panelModalId) || null, [progRows, panelModalId]);
  const progFormHasPanels = !!(progForm && progForm.id && (panelsByRow[progForm.id] || []).length);

  const progStats = useMemo(() => {
    const open = progView.filter((r) => r.status !== "납품완료");
    const avg = open.length
      ? Math.round(open.reduce((s, r) => s + (Number(r.percent) || 0), 0) / open.length)
      : 0;
    let soon = 0;
    let late = 0;
    open.forEach((r) => {
      if (r.status === "보류") return;
      const d = progDday(r.due);
      if (d === null) return;
      if (d < 0) late += 1;
      else if (d <= 7) soon += 1;
    });
    return {
      total: progView.length,
      open: open.length,
      working: progView.filter((r) => r.status === "작업중").length,
      done: progView.length - open.length,
      hold: progView.filter((r) => r.status === "보류").length,
      avg, soon, late,
    };
  }, [progView]);

  const progList = useMemo(() => {
    const q = progSearch.trim().toLowerCase();
    const list = progView.filter((r) => {
      if (q && ![r.ship, r.project, r.panel, r.vendor, r.memo].some((v) => String(v || "").toLowerCase().includes(q))) {
        const inPanels = (panelsByRow[r.id] || []).some((p) => String(p.name || "").toLowerCase().includes(q));
        if (!inPanels) return false;
      }
      const open = r.status !== "납품완료";
      const d = progDday(r.due);
      if (progFilter === "active") return open;
      if (progFilter === "late") return open && r.status !== "보류" && d !== null && d < 0;
      if (progFilter === "soon") return open && r.status !== "보류" && d !== null && d >= 0 && d <= 7;
      if (progFilter === "done") return !open;
      if (progFilter === "hold") return r.status === "보류";
      return true;
    });
    const dueKey = (r) => { const d = progDday(r.due); return d === null ? 99999 : d; };
    return list.sort((a, b) => {
      if (progSort === "percent") return (Number(a.percent) || 0) - (Number(b.percent) || 0);
      if (progSort === "updated") return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
      const ad = a.status === "납품완료" ? 1 : 0;
      const bd = b.status === "납품완료" ? 1 : 0;
      if (ad !== bd) return ad - bd;
      return dueKey(a) - dueKey(b);
    });
  }, [progView, panelsByRow, progFilter, progSearch, progSort]);

  const progShipOptions = useMemo(
    () => Array.from(new Set([
      ...(outFormSettings?.ships || []),
      ...(outFormSettings?.ships || []),
      ...availableShips.filter((s) => s !== "등록된 호선 없음"),
      ...progRows.map((r) => r.ship),
    ].filter(Boolean))),
    [availableShips, progRows]
  );
  const progProjectOptions = useMemo(
    () => Array.from(new Set([
      ...(outFormSettings?.projects || []),
      ...chartOutTxs.map((t) => String(t.project || "").trim()),
      ...progRows.map((r) => r.project),
    ].filter((p) => p && p !== "미입력"))),
    [chartOutTxs, progRows]
  );
  const progVendorOptions = useMemo(
    () => Array.from(new Set(progRows.map((r) => r.vendor).filter(Boolean))),
    [progRows]
  );

  const alertItems = items.filter((i) => statusOf(i) !== "ok").sort((a, b) => (a.stock / (a.safety || 1)) - (b.stock / (b.safety || 1)));

  const totalOutSource = cumulativeOutTxs.length
    ? cumulativeOutTxs
    : txs.filter((t) => t.type === "out" && !String(t.reason || "").includes("MRO_REVERSED_OUT:"));
  const totalOutQty = totalOutSource.reduce((s, t) => s + Number(t.qty || 0), 0);
  const totalInQty = txs.filter((t) => t.type === "in").reduce((s, t) => s + Number(t.qty), 0);

    return (
    <div className="dash-fit">
      <style>{`
        .dash-fit { display: flex; flex-direction: column; min-height: 560px; }
        .dash-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 10px; flex-shrink: 0; }
        .dash-stats > div { padding: 8px 14px !important; }
        .dash-stats .stat-clickable > div:nth-child(2) { display: none; }
        .dash-grid {
          display: grid; gap: 10px;
          grid-template-columns: repeat(12, minmax(0, 1fr));
          grid-auto-rows: 40px;
          grid-auto-flow: row dense;
        }
        .dash-grid > * { min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
        @media (max-width: 1100px) {
          .dash-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .dash-grid { grid-template-columns: minmax(0, 1fr); grid-auto-rows: auto; }
          .dash-grid > * { grid-column: auto !important; grid-row: auto !important; order: 0 !important; min-height: 380px; }
        }
      `}</style>

      <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 10, flexShrink: 0 }}>
        <h1 style={{ fontFamily: "Oswald, sans-serif", fontSize: 20, fontWeight: 700, margin: 0 }}>{isProgressPage ? "공정률 관리" : "대시보드"}</h1>
        <span style={{ color: "#7F97AC", fontSize: 12, fontFamily: "IBM Plex Mono" }}>{isProgressPage ? "호선별 판넬 공정 진행 · 모든 기기 공유" : "실시간 재고 · 호선별 소모 현황"}</span>
        <div style={{ marginLeft: "auto", display: isProgressPage ? "none" : "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
          {layoutEdit && (
            <>
              <span style={{ fontSize: 11.5, color: "#7DB4FF" }}>제목줄을 끌면 이동 · 오른쪽 아래 ◢를 끌면 크기 조절</span>
              {DASH_PANELS.filter((p) => DASH_SHOWN.includes(p.id)).map((p) => {
                const hidden = dashLayout.hidden.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => toggleHidePanel(p.id)}
                    title={hidden ? "다시 표시" : "숨기기"}
                    style={{
                      padding: "4px 10px", borderRadius: 999, fontSize: 11.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap",
                      border: `1px solid ${hidden ? "#274460" : "#35D08C88"}`,
                      background: hidden ? "#0B1C2C" : "#35D08C1a",
                      color: hidden ? "#5E86A3" : "#35D08C",
                    }}
                  >
                    {hidden ? "＋ " : "✓ "}{p.label}
                  </button>
                );
              })}
              <Btn variant="subtle" onClick={() => saveDashLayout(normalizeLayout(null))} style={{ padding: "5px 12px", fontSize: 12 }}>
                기본 배치
              </Btn>
            </>
          )}
          <Btn
            variant={layoutEdit ? "primary" : "subtle"}
            onClick={() => setLayoutEdit((v) => !v)}
            style={{ padding: "5px 12px", fontSize: 12 }}
          >
            {layoutEdit ? "✔ 배치 완료" : "🧩 배치 편집"}
          </Btn>
        </div>
      </div>

      <div className="dash-stats" style={isProgressPage ? { display: "none" } : undefined}>
        <StatCard label="관리 품목 수" value={items.length} unit="종" icon={Package} color="#5EC8FF" />
        <StatCard label="누적 입고" value={totalInQty.toLocaleString()} unit="" icon={ArrowDownToLine} color="#35D08C" onClick={() => setHistoryModal("in")} />
        <StatCard label="누적 출고" value={cumulativeLoaded ? totalOutQty.toLocaleString() : "계산 중..."} unit="" icon={ArrowUpFromLine} color="#F5A623" onClick={() => setHistoryModal("out")} />
        <StatCard label="안전재고 미달" value={items.filter((i) => statusOf(i) === "danger").length} unit="종" icon={AlertTriangle} color="#EF5350" onClick={() => setShortageModal(true)} />
      </div>

      {isProgressPage && isMobile && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {progFolder === "" ? (
            <>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 12.5, color: "#7F97AC" }}>폴더를 눌러 공정률을 확인하세요</span>
                <Btn onClick={() => requireAdmin(addProgFolder)} style={{ padding: "8px 12px", fontSize: 12.5, flexShrink: 0 }}>
                  <Plus size={14} />새 폴더
                </Btn>
              </div>

              {progFolders.length === 0 ? (
                <EmptyState icon={ScanLine} text="폴더가 없습니다. '새 폴더'로 만들어 보세요." color="#5E86A3" />
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  {progFolders.map((f) => (
                    <div
                      key={f.id}
                      onClick={() => openFolderGate(f.id)}
                      style={{
                        position: "relative", padding: "12px 12px 10px", borderRadius: 14, cursor: "pointer",
                        background: "#0B1C2C", border: `1px solid ${f.late > 0 ? "#EF535077" : "#1F3B54"}`,
                      }}
                    >
                      {f.id !== PROG_NONE && (
                        <button
                          type="button"
                          aria-label="폴더 메뉴"
                          onClick={(e) => {
                            e.stopPropagation();
                            const r = e.currentTarget.getBoundingClientRect();
                            setFolderMenu({ id: f.id, x: r.left - 140, y: r.bottom + 4 });
                          }}
                          style={{ position: "absolute", top: 4, right: 4, width: 32, height: 32, borderRadius: 8, border: "none", background: "transparent", color: "#9FB4C7", fontSize: 18, cursor: "pointer" }}
                        >⋯</button>
                      )}
                      <div style={{ fontSize: 30, lineHeight: 1 }}>📁</div>
                      <div style={{ marginTop: 6, fontSize: 14.5, fontWeight: 800, color: f.id === PROG_NONE ? "#F5A623" : "#7DD3FC", wordBreak: "break-word" }}>{f.label}</div>
                      <div style={{ marginTop: 2, fontSize: 10.5, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>
                        {f.count === 0 ? "비어 있음" : `공정 ${f.count}건 · 미완료 ${f.open}건`}
                      </div>
                      {f.count > 0 && (
                        <>
                          <div style={{ height: 6, borderRadius: 3, background: "#12293D", marginTop: 8, overflow: "hidden" }}>
                            <div style={{ width: `${f.avg}%`, height: "100%", background: f.avg >= 100 ? "#35D08C" : "#3B82F6" }} />
                          </div>
                          <div style={{ marginTop: 4, fontSize: 11, color: "#9FB4C7", fontFamily: "IBM Plex Mono" }}>
                            평균 {f.avg}%{f.late > 0 && <span style={{ color: "#EF5350" }}> · 지연 {f.late}</span>}
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => chooseFolder("")}
                  style={{ padding: "7px 12px", borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: "pointer", border: "1px solid #315775", background: "#122B40", color: "#8FCBE8" }}
                >← 폴더</button>
                <span style={{ fontSize: 15, fontWeight: 800, color: "#7DD3FC", wordBreak: "break-word" }}>📂 {folderLabel(progFolder)}</span>
                {progReadOnly ? (
                  <button
                    type="button"
                    onClick={() => requireAdmin(() => setProgAccess("admin"))}
                    style={{ padding: "4px 10px", borderRadius: 999, fontSize: 11.5, fontWeight: 700, cursor: "pointer", border: "1px solid #38BDF888", background: "#38BDF814", color: "#7DD3FC" }}
                  >👁 읽기전용 · 관리자로 전환</button>
                ) : (
                  <span
                    onClick={changeProgPw}
                    style={{ cursor: "pointer", padding: "4px 10px", borderRadius: 999, fontSize: 11.5, fontWeight: 700, border: "1px solid #F5A62388", background: "#F5A62314", color: "#F5A623" }}
                  >🔑 관리자</span>
                )}
              </div>

              {progFolderShips.length > 1 && (
                <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }}>
                  {[{ id: "", label: "전체 호선", n: null }, ...progFolderShips.map(([s, n]) => ({ id: s, label: s, n }))].map((s) => {
                    const on = progShipFilter === s.id;
                    return (
                      <button
                        key={s.id || "all"}
                        type="button"
                        onClick={() => setProgShipFilter(s.id)}
                        style={{
                          flexShrink: 0, padding: "6px 12px", borderRadius: 999, fontSize: 12.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap",
                          border: `1px solid ${on ? "#3B82F6" : "#274460"}`, background: on ? "#3B82F633" : "#0B1C2C", color: on ? "#DBEAFE" : "#9FB4C7",
                        }}
                      >{s.label}{s.n !== null && <span style={{ marginLeft: 5, fontSize: 10.5, opacity: 0.7 }}>{s.n}</span>}</button>
                    );
                  })}
                </div>
              )}

              <div style={{ display: "flex", gap: 8 }}>
                <div style={{ position: "relative", flex: 1 }}>
                  <Search size={14} color="#5E86A3" style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }} />
                  <input
                    value={progSearch}
                    onChange={(e) => setProgSearch(e.target.value)}
                    placeholder="호선 · 판넬 · 업체 검색"
                    style={{ ...inputStyle, height: 42, paddingLeft: 34, fontSize: 16 }}
                  />
                </div>
                {!progReadOnly && (
                  <Btn
                    onClick={() => setProgForm({ ...PROG_BLANK, project: progFolder !== PROG_NONE ? progFolder : "", ship: progShipFilter || "" })}
                    style={{ padding: "0 14px", whiteSpace: "nowrap", flexShrink: 0 }}
                  ><Plus size={15} />공정</Btn>
                )}
              </div>

              <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }}>
                {[
                  { id: "active", l: `미완료 ${progStats.open}`, c: "#38BDF8" },
                  { id: "late", l: `지연 ${progStats.late}`, c: "#EF5350" },
                  { id: "soon", l: `임박 ${progStats.soon}`, c: "#F5A623" },
                  { id: "done", l: `완료 ${progStats.done}`, c: "#35D08C" },
                  { id: "hold", l: `보류 ${progStats.hold}`, c: "#F5A623" },
                  { id: "all", l: `전체 ${progStats.total}`, c: "#9FB4C7" },
                ].map((f) => {
                  const on = progFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setProgFilter(f.id)}
                      style={{
                        flexShrink: 0, padding: "6px 12px", borderRadius: 8, fontSize: 12.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap",
                        border: `1px solid ${on ? f.c : "#1F3B54"}`, background: on ? `${f.c}22` : "#0B1C2C", color: on ? f.c : "#7F97AC",
                      }}
                    >{f.l}</button>
                  );
                })}
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 10 }}>
                <span style={{ fontSize: 11.5, color: "#7F97AC", flexShrink: 0 }}>진행 평균</span>
                <div style={{ flex: 1, height: 8, borderRadius: 4, background: "#12293D", overflow: "hidden" }}>
                  <div style={{ width: `${progStats.avg}%`, height: "100%", background: "#35D08C" }} />
                </div>
                <b style={{ fontFamily: "IBM Plex Mono", color: "#35D08C" }}>{progStats.avg}%</b>
              </div>

              {progList.length === 0 ? (
                <EmptyState icon={ScanLine} text={progRows.length === 0 ? "등록된 공정이 없습니다." : "조건에 해당하는 공정이 없습니다."} color="#5E86A3" />
              ) : (
                progList.map((r) => {
                  const pct = Number(r.percent) || 0;
                  const dd = progDdayView(r);
                  const barColor = progBarColor(r);
                  const sc = PROG_COLOR[r.status] || "#7F97AC";
                  const c = r.hasPanels ? r.roll.count : null;
                  const dday = progDday(r.due);
                  const late = r.status !== "납품완료" && r.status !== "보류" && dday !== null && dday < 0;
                  const sub = [r.project, r.panel, r.vendor].filter(Boolean).join(" · ");
                  return (
                    <div
                      key={r.id}
                      style={{
                        background: "#0B1C2C", borderRadius: 12, padding: "11px 12px",
                        border: `1px solid ${late ? "#EF535088" : "#1F3B54"}`, opacity: r.status === "납품완료" ? 0.75 : 1,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 17, fontWeight: 800, color: "#38BDF8", wordBreak: "break-word" }}>{r.ship || "-"}</div>
                          {sub && <div style={{ fontSize: 11.5, color: "#9FB4C7", marginTop: 2, wordBreak: "break-word" }}>{sub}</div>}
                        </div>
                        <div style={{ textAlign: "right", flexShrink: 0 }}>
                          <div style={{ fontWeight: 800, color: dd.color, fontFamily: "IBM Plex Mono", fontSize: 14 }}>{dd.text}</div>
                          {dd.sub && <div style={{ fontSize: 10, color: "#5E86A3", fontFamily: "IBM Plex Mono" }}>{dd.sub}</div>}
                        </div>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
                        <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, color: sc, background: `${sc}1f`, flexShrink: 0 }}>{r.status}</span>
                        <div style={{ flex: 1, height: 10, borderRadius: 5, background: "#12293D", overflow: "hidden" }}>
                          <div style={{ width: `${pct}%`, height: "100%", background: barColor }} />
                        </div>
                        <b style={{ width: 44, textAlign: "right", fontFamily: "IBM Plex Mono", fontSize: 15, color: barColor }}>{pct}%</b>
                      </div>

                      {r.memo && <div style={{ marginTop: 8, fontSize: 11.5, color: "#7F97AC", wordBreak: "break-word" }}>📝 {r.memo}</div>}

                      {r.hasPanels ? (
                        <>
                          <div style={{ marginTop: 8, fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>
                            출고 {c.shipped} · 완료 {c.done} · 진행 {c.prog}
                            {c.delay + c.problem > 0 && <span style={{ color: "#EF5350" }}> · 지연/문제 {c.delay + c.problem}</span>}
                          </div>
                          <button
                            type="button"
                            onClick={() => setPanelModalId(r.id)}
                            style={{ width: "100%", marginTop: 8, padding: "11px 12px", borderRadius: 10, fontSize: 14, fontWeight: 800, cursor: "pointer", border: "1px solid #38BDF866", background: "#38BDF81f", color: "#7DD3FC" }}
                          >🧩 판넬 {r.panelCount}개 보기 ›</button>
                        </>
                      ) : (
                        <div style={{ marginTop: 8, fontSize: 11.5, color: "#5E86A3" }}>등록된 판넬 없음</div>
                      )}

                      {!progReadOnly && (
                        <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                          {!r.hasPanels && (
                            <>
                              <button type="button" onClick={() => commitProgPercent(r, pct - 5)} style={{ width: 40, height: 36, borderRadius: 8, border: "1px solid #274460", background: "#0F2233", color: "#9FB4C7", fontSize: 16, cursor: "pointer" }}>－5</button>
                              <button type="button" onClick={() => commitProgPercent(r, pct + 5)} style={{ width: 40, height: 36, borderRadius: 8, border: "1px solid #274460", background: "#0F2233", color: "#9FB4C7", fontSize: 16, cursor: "pointer" }}>＋5</button>
                              <button type="button" onClick={() => setPanelModalId(r.id)} style={{ height: 36, padding: "0 12px", borderRadius: 8, border: "1px dashed #38BDF888", background: "transparent", color: "#7DD3FC", fontSize: 12.5, fontWeight: 700, cursor: "pointer" }}>+ 판넬 등록</button>
                            </>
                          )}
                          <button type="button" onClick={() => openProgEdit(r)} style={{ marginLeft: "auto", height: 36, padding: "0 14px", borderRadius: 8, border: "1px solid #315775", background: "#122B40", color: "#8FCBE8", fontSize: 12.5, cursor: "pointer" }}>수정</button>
                          <button type="button" onClick={() => deleteProgRow(r)} style={{ height: 36, padding: "0 12px", borderRadius: 8, border: "1px solid #EF535088", background: "#EF53501a", color: "#FF8A80", fontSize: 12.5, cursor: "pointer" }}>삭제</button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </>
          )}
        </div>
      )}

      <div className="dash-grid" ref={gridRef} style={isProgressPage && isMobile ? { display: "none" } : undefined}>
        {/* ⓪ 불출 진행 현황 (호선별 카드) */}
        <Card className="dash-board" style={{ padding: 14, ...panelStyle("board") }} {...panelDrag("board")}>
          {renderChrome("board")}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 10, flexShrink: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#E7EEF5", fontSize: 14, fontWeight: 700, flexWrap: "wrap" }}>
              <span style={{ width: 3, height: 16, borderRadius: 3, background: "#F5A623", display: "inline-block" }} />
              🚢 불출 진행 현황
              <span style={{ color: "#5E86A3", fontSize: 10.5, fontWeight: 500 }}>
                {shipBoard.length}개 호선 · 카드를 누르면 아래 그래프가 그 호선으로 바뀝니다
              </span>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              {[{ v: 0, l: "오늘" }, { v: 3, l: "3일" }, { v: 7, l: "7일" }, { v: 30, l: "30일" }].map((o) => {
                const on = boardDays === o.v;
                return (
                  <button
                    key={o.v}
                    type="button"
                    onClick={() => changeBoardDays(o.v)}
                    style={{
                      padding: "4px 12px", borderRadius: 7, fontSize: 11.5, fontWeight: 700, cursor: "pointer",
                      border: `1px solid ${on ? "#F5A623" : "#1F3B54"}`,
                      background: on ? "#F5A62322" : "#0B1C2C",
                      color: on ? "#F5A623" : "#7F97AC",
                    }}
                  >
                    {o.l}
                  </button>
                );
              })}
            </div>
          </div>

          {shipBoard.length === 0 ? (
            <EmptyState icon={ScanLine} text="선택한 기간에 불출된 호선이 없습니다." color="#5E86A3" />
          ) : (
            <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
              <div style={{
                position: "absolute", inset: 0, overflowY: "auto", paddingRight: 4, alignContent: "start",
                display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(255px, 1fr))", gap: 10,
              }}>
                {shipBoard.map((s) => {
                  const minutesAgo = (Date.now() - s.lastTs) / 60000;
                  const live = minutesAgo < 60;
                  const today = s.todayCount > 0;
                  const selected = s.ship === selectedShip;
                  const planPct = s.outCount ? Math.round((s.plan / s.outCount) * 100) : 0;
                  const accent = live ? "#35D08C" : today ? "#F5A623" : "#5E86A3";
                  return (
                    <div
                      key={s.ship}
                      onClick={() => { setSelectedShip(s.ship); setSelectedProject(ALL_PROJECTS); }}
                      title="누르면 아래 그래프가 이 호선으로 바뀝니다"
                      style={{
                        cursor: "pointer", padding: "10px 12px", borderRadius: 11,
                        background: "#0B1C2C",
                        border: `1px solid ${selected ? "#3B82F6" : live ? "#35D08C88" : "#1F3B54"}`,
                        boxShadow: selected ? "0 0 0 1px #3B82F6" : live ? "0 0 14px -8px #35D08C" : "none",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <span style={{ fontSize: 18, fontWeight: 800, color: "#38BDF8" }}>{s.ship}</span>
                        <span style={{
                          display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10.5, fontWeight: 700,
                          padding: "2px 8px", borderRadius: 999, color: accent, background: `${accent}1f`, whiteSpace: "nowrap",
                        }}>
                          <span style={{
                            width: 6, height: 6, borderRadius: "50%", background: accent,
                            animation: live ? "urgentBlink 1.4s ease-in-out infinite" : "none",
                          }} />
                          {live ? "방금 불출" : today ? `오늘 ${s.todayCount}건` : timeAgoStr(new Date(s.lastTs))}
                        </span>
                      </div>

                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 5, minHeight: 18 }}>
                        {s.projectList.slice(0, 3).map((p) => (
                          <span key={p} style={{ fontSize: 10, padding: "1px 7px", borderRadius: 6, background: "#16324A", color: "#9FB4C7", fontWeight: 600 }}>{p}</span>
                        ))}
                        {s.projectList.length > 3 && (
                          <span style={{ fontSize: 10, color: "#5E86A3" }}>+{s.projectList.length - 3}</span>
                        )}
                      </div>

                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, marginTop: 8 }}>
                        {[
                          { l: "불출", v: s.outCount, u: "건", c: "#E7EEF5" },
                          { l: "품목", v: s.itemKinds, u: "종", c: "#E7EEF5" },
                          { l: "오늘", v: s.todayCount, u: "건", c: s.todayCount > 0 ? "#F5A623" : "#5E86A3" },
                        ].map((x) => (
                          <div key={x.l} style={{ background: "#0F2233", border: "1px solid #1F3B54", borderRadius: 8, padding: "4px 6px", textAlign: "center" }}>
                            <div style={{ fontSize: 9.5, color: "#5E86A3" }}>{x.l}</div>
                            <div style={{ fontSize: 15, fontWeight: 800, color: x.c, fontFamily: "IBM Plex Mono" }}>
                              {x.v}<span style={{ fontSize: 9.5, marginLeft: 1, color: "#7F97AC" }}>{x.u}</span>
                            </div>
                          </div>
                        ))}
                      </div>

                      <div style={{ marginTop: 8 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "#7F97AC", marginBottom: 3 }}>
                          <span><b style={{ color: "#F5A623" }}>정발주 {s.plan}</b></span>
                          <span><b style={{ color: "#38BDF8" }}>추가건 {s.extra}</b></span>
                        </div>
                        <div style={{ height: 6, borderRadius: 3, background: "#38BDF8", overflow: "hidden" }}>
                          <div style={{ width: `${planPct}%`, height: "100%", background: "#F5A623" }} />
                        </div>
                      </div>

                      <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 3 }}>
                        {s.recent.map((r) => (
                          <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, minWidth: 0 }}>
                            <span style={{
                              flexShrink: 0, fontSize: 9.5, fontWeight: 700, padding: "1px 5px", borderRadius: 5,
                              color: r.color, background: `${r.color}1f`,
                            }}>{r.label}</span>
                            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "#C9DAE8" }} title={r.name}>{r.name}</span>
                            <span style={{ flexShrink: 0, fontFamily: "IBM Plex Mono", fontWeight: 700, color: r.color }}>{r.qty}{r.unit}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Card>

        {/* ① 호선별 소모 현황 (그래프) */}
        <Card className="dash-chart" style={{ padding: 14, ...panelStyle("chart") }} {...panelDrag("chart")}>
          {renderChrome("chart")}
          

          {/* 제목 · 기간 · 그래프 방식 */}
          <div
            style={{
              display: "flex", alignItems: "flex-start", justifyContent: "space-between",
              gap: 10, marginBottom: 10, flexWrap: "wrap", flexShrink: 0,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#E7EEF5", fontSize: 14, fontWeight: 700 }}>
                <span style={{ width: 3, height: 16, borderRadius: 3, background: "#3B82F6", display: "inline-block" }} />
                호선별 부자재 누적 상세 이력
                <span style={{ color: "#5E86A3", fontSize: 10.5, fontWeight: 500 }}>{PERIOD_META[period].label} 기준</span>
              </div>
            </div>

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => exportShipExcel(false)}
                title={`${selectedShip} · ${selectedProject === ALL_PROJECTS ? "프로젝트 없음" : selectedProject} 만 다운로드`}
                style={{
                  display: "inline-flex", alignItems: "center", gap: 5, height: 28, padding: "0 11px", borderRadius: 7,
                  fontSize: 11.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap",
                  border: "1px solid #35D08C88", background: "#35D08C1a", color: "#35D08C",
                }}
              >
                <Download size={13} />선택 항목 엑셀
              </button>
              <button
                type="button"
                onClick={() => exportShipExcel(true)}
                title={`${selectedShip} 호선의 모든 프로젝트를 한 파일로 다운로드`}
                style={{
                  display: "inline-flex", alignItems: "center", gap: 5, height: 28, padding: "0 11px", borderRadius: 7,
                  fontSize: 11.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap",
                  border: "1px solid #38BDF888", background: "#38BDF81a", color: "#7DD3FC",
                }}
              >
                <Download size={13} />{selectedShip || "호선"} 전체 프로젝트
              </button>
            </div>


          </div>

          {/* 호선 · 프로젝트 버튼 */}
          <div
            style={{
              flexShrink: 0, marginBottom: 10, padding: "8px 10px",
              background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 9,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 7 }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: "#7F97AC" }}>
                호선 · 프로젝트 ({comboList.length})
                <span style={{ marginLeft: 8, color: "#5E86A3", fontWeight: 500 }}>
                  <span style={{ display: "inline-block", width: 6, height: 6, borderRadius: "50%", background: "#F5A623", marginRight: 4, verticalAlign: "middle" }} />
                  오늘 불출
                </span>
              </span>
              {comboList.length > 0 && (
                <div style={{ position: "relative" }}>
                  <Search
                    size={12} color="#5E86A3"
                    style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }}
                  />
                  <input
                    value={comboSearch}
                    onChange={(e) => setComboSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && visibleCombos.length >= 1) {
                        e.preventDefault();
                        setSelectedShip(visibleCombos[0].ship);
                        setSelectedProject(visibleCombos[0].project);
                      }
                    }}
                    placeholder="호선 · 프로젝트 검색"
                    aria-label="호선 프로젝트 검색"
                    style={{
                      background: "#0F2233", border: "1px solid #315775", color: "#E7EEF5",
                      padding: "4px 24px 4px 25px", borderRadius: 7, fontSize: 11.5, outline: "none", width: 160,
                    }}
                  />
                  {comboSearch && (
                    <button
                      type="button"
                      onClick={() => setComboSearch("")}
                      aria-label="검색 지우기"
                      style={{
                        position: "absolute", right: 4, top: "50%", transform: "translateY(-50%)",
                        background: "none", border: "none", cursor: "pointer", padding: 2, display: "flex", color: "#7F97AC",
                      }}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              )}
              {comboList.length > 0 && (
                <span style={{ fontSize: 11, color: "#7DB4FF", fontWeight: 700 }}>
                  선택: {selectedShip} · {selectedProject === ALL_PROJECTS ? "프로젝트 없음" : selectedProject}
                </span>
              )}
            </div>

            {comboList.length === 0 ? (
              <div style={{ fontSize: 11.5, color: "#5E86A3", padding: "4px 0" }}>
                {PERIOD_META[period].label} 기간에 불출된 호선이 없습니다.
              </div>
            ) : (
              <div style={{ maxHeight: 132, overflowY: "auto", display: "flex", flexWrap: "wrap", gap: 6, paddingRight: 2 }}>
                {visibleCombos.length === 0 && (
                  <span style={{ fontSize: 11.5, color: "#5E86A3", padding: "4px 0" }}>일치하는 호선 · 프로젝트가 없습니다.</span>
                )}
                {visibleCombos.map((c) => {
                  const on = c.ship === selectedShip && c.project === selectedProject;
                  const isAll = c.project === ALL_PROJECTS;
                  return (
                    <button
                      key={c.key}
                      type="button"
                      onClick={() => { setSelectedShip(c.ship); setSelectedProject(c.project); }}
                      title={`${c.ship} · ${isAll ? "프로젝트 없음" : c.project} · ${c.count}건`}
                      style={{
                        display: "inline-flex", alignItems: "center", gap: 6,
                        padding: "5px 10px", borderRadius: 8, fontSize: 11.5, fontWeight: 700,
                        cursor: "pointer", whiteSpace: "nowrap",
                        border: `1px ${isAll && !on ? "dashed" : "solid"} ${on ? "#3B82F6" : "#274460"}`,
                        background: on ? "#3B82F633" : "#0F2233",
                        color: on ? "#DBEAFE" : "#9FB4C7",
                      }}
                    >
                      {c.today && (
                        <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#F5A623", flexShrink: 0 }} />
                      )}
                      <span style={{ color: on ? "#FFFFFF" : "#38BDF8" }}>{c.ship}</span>
                      <span style={{ opacity: 0.5 }}>·</span>
                      <span style={{ color: on ? "#DBEAFE" : isAll ? "#F5A623" : "#C9DAE8" }}>{isAll ? "프로젝트 없음" : c.project}</span>
                      <span style={{ fontSize: 10, fontWeight: 600, color: on ? "#93C5FD" : "#5E86A3" }}>{c.count}건</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {chartMode !== "material" ? (
            renderExtraChart()
          ) : shipMaterialConsumption.length === 0 ? (
            <EmptyState
              icon={ScanLine}
              text={
                selectedProject === ALL_PROJECTS
                  ? `[${selectedShip}] 호선의 ${PERIOD_META[period].label} 출고 자재 이력이 없습니다.`
                  : `[${selectedShip} / ${selectedProject}] 조건의 ${PERIOD_META[period].label} 출고 자재 이력이 없습니다.`
              }
              color="#5E86A3"
            />
          ) : filteredConsumption.length === 0 ? (
            <EmptyState icon={Search} text={`"${materialSearch.trim()}"에 해당하는 사용 자재가 없습니다.`} color="#5E86A3" />
          ) : (
            <>
              {materialSearch.trim() && (
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6, color: "#7F97AC", fontSize: 10.5, flexShrink: 0 }}>
                  <span>검색 결과 <b style={{ color: "#38BDF8" }}>{filteredConsumption.length}</b>종</span>
                  {filteredTotalText && <span>총 사용량 <b style={{ color: "#F5A623" }}>{filteredTotalText}</b></span>}
                </div>
              )}

              <div
                style={{
                  flex: 1, minHeight: 0, position: "relative",
                  background: "linear-gradient(180deg, #0C2133 0%, #0A1A29 100%)",
                  border: "1px solid #18354D", borderRadius: 9,
                }}
              >
                <div style={{ position: "absolute", inset: 0, overflow: "auto" }}>
                  {(() => {
                    const cols = "minmax(180px, 1.4fr) 64px 64px 64px 104px minmax(200px, 2.3fr)";
                    const scale = Math.max(...filteredConsumption.map((m) => m.out), 1);
                    const th = { fontSize: 11, fontWeight: 700, color: "#7F97AC" };
                    const num = { textAlign: "right", fontFamily: "IBM Plex Mono", fontSize: 12.5, fontWeight: 700 };
                    return (
                      <div style={{ minWidth: 780 }}>
                        <div
                          style={{
                            position: "sticky", top: 0, zIndex: 2, display: "grid", gridTemplateColumns: cols,
                            gap: 10, alignItems: "center", padding: "8px 12px",
                            background: "#0B1C2C", borderBottom: "1px solid #1F3B54",
                          }}
                        >
                          <span style={th}>자재 ({filteredConsumption.length}종)</span>
                          <span style={{ ...th, textAlign: "right", color: "#F5A623" }}>정발</span>
                          <span style={{ ...th, textAlign: "right", color: "#38BDF8" }}>추가</span>
                          <span style={{ ...th, textAlign: "right", color: "#22D3EE" }}>반납</span>
                          <span style={{ ...th, textAlign: "right", color: "#E7EEF5" }} title="누적수량 = 정발 + 추가 − 반납">누적수량</span>
                          <span style={{ ...th, display: "flex", gap: 12, flexWrap: "wrap" }}>
                            <span style={{ color: "#F5A623" }}>■ 정발주</span>
                            <span style={{ color: "#38BDF8" }}>■ 추가건</span>
                            <span style={{ color: "#22D3EE" }}>▨ 반납분</span>
                          </span>
                        </div>

                        {filteredConsumption.map((m) => {
                          const gross = m.plan + m.extra;
                          const f = gross > 0 ? m.qty / gross : 0;
                          const wPlan = ((m.plan * f) / scale) * 100;
                          const wExtra = ((m.extra * f) / scale) * 100;
                          const wRet = (Math.max(0, m.out - m.qty) / scale) * 100;
                          return (
                            <div
                              key={m.code || m.name}
                              onClick={() => setDetailItem(m)}
                              title="눌러서 상세 이력 보기"
                              style={{
                                display: "grid", gridTemplateColumns: cols, gap: 10, alignItems: "center",
                                padding: "6px 12px", borderBottom: "1px solid #14283A", cursor: "pointer",
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div title={m.name} style={{ fontSize: 12.5, fontWeight: 600, color: "#E7EEF5", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {m.name}
                                </div>
                                <div style={{ fontSize: 10, color: "#5E86A3", fontFamily: "IBM Plex Mono", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {m.code}
                                </div>
                              </div>
                              <span style={{ ...num, color: m.plan > 0 ? "#F5A623" : "#3E5975" }}>{m.plan > 0 ? m.plan.toLocaleString() : "-"}</span>
                              <span style={{ ...num, color: m.extra > 0 ? "#38BDF8" : "#3E5975" }}>{m.extra > 0 ? m.extra.toLocaleString() : "-"}</span>
                              <span style={{ ...num, color: m.returned > 0 ? "#22D3EE" : "#3E5975" }}>{m.returned > 0 ? `-${m.returned.toLocaleString()}` : "-"}</span>
                              <span style={{ ...num, color: "#E7EEF5" }}>
                                {m.qty.toLocaleString()} <span style={{ fontSize: 10, fontWeight: 500, color: "#7F97AC" }}>{m.unit}</span>
                              </span>
                              <div
                                title={`정발주 ${m.plan} / 추가건 ${m.extra} / 반납 ${m.returned} → 누적 ${m.qty} ${m.unit}`}
                                style={{ height: 14, borderRadius: 4, background: "#12293D", overflow: "hidden", display: "flex" }}
                              >
                                <div style={{ width: `${wPlan}%`, background: "#F5A623" }} />
                                <div style={{ width: `${wExtra}%`, background: "#38BDF8" }} />
                                <div style={{ width: `${wRet}%`, background: "repeating-linear-gradient(45deg, #22D3EE88 0 4px, #22D3EE22 4px 8px)" }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </>
          )}
        </Card>

        {/* ③ 재고부족 경고 */}
        <Card className="dash-alert" style={{ padding: 14, ...panelStyle("alert") }} {...panelDrag("alert")}>
          {renderChrome("alert")}
          <div
            style={{
              fontFamily: "'IBM Plex Mono', monospace", fontSize: 12, letterSpacing: "0.1em",
              color: "#5E86A3", textTransform: "uppercase", display: "flex", alignItems: "center", gap: 8,
              marginBottom: 10, flexShrink: 0,
            }}
          >
            <span style={{ width: 14, height: 2, background: "#F5A623", display: "inline-block" }} />
            재고부족 경고 ({alertItems.length})
          </div>

          {alertItems.length === 0 ? (
            <EmptyState icon={CheckCircle2} text="모든 자재가 충분합니다." color="#35D08C" />
          ) : (
            <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
              <div style={{ position: "absolute", inset: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6, paddingRight: 4 }}>
                {alertItems.map((i) => {
                  const st = statusOf(i);
                  return (
                    <div
                      key={i.code}
                      onClick={() => onSelectAlertItem && onSelectAlertItem(i)}
                      style={{
                        flexShrink: 0, display: "flex", alignItems: "center", gap: 10, padding: "7px 10px",
                        background: "#0B1C2C", border: `1px solid ${STATUS_META[st].color}33`, borderRadius: 8,
                        cursor: onSelectAlertItem ? "pointer" : "default",
                      }}
                    >
                      <Led status={st} size={9} />
                      <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600, color: "#E7EEF5", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={i.name}>{i.name}</div>
                        <div style={{ fontSize: 10.5, color: "#7F97AC", fontFamily: "IBM Plex Mono", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={i.spec}>{i.spec}</div>
                      </div>
                      <div style={{ textAlign: "right", fontFamily: "IBM Plex Mono", fontSize: 12, flexShrink: 0 }}>
                        <div style={{ color: STATUS_META[st].color, fontWeight: 700 }}>{i.stock}{i.unit}</div>
                        <div style={{ color: "#5E86A3", fontSize: 10 }}>기준 {i.safety}{i.unit}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Card>
        {/* ⑤ 자재 누적 사용량 순위 */}
        <Card className="dash-rank" style={{ padding: 14, ...panelStyle("rank") }} {...panelDrag("rank")}>
          {renderChrome("rank")}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexShrink: 0, marginBottom: 8 }}>
            <SectionLabel>자재 누적 사용량 순위 ({usageRankAll.length}종)</SectionLabel>
          </div>
          <div style={{ position: "relative", marginBottom: 8, flexShrink: 0 }}>
            <Search size={13} color="#5E86A3" style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }} />
            <input
              value={rankSearch}
              onChange={(e) => setRankSearch(e.target.value)}
              placeholder="자재명 · 코드 검색"
              style={{ ...inputStyle, height: 34, padding: "4px 12px 4px 30px", fontSize: 12.5 }}
            />
          </div>

          {rankList.length === 0 ? (
            <EmptyState icon={ScanLine} text="표시할 사용 내역이 없습니다." color="#5E86A3" />
          ) : (
            <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
              <div style={{ position: "absolute", inset: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 5, paddingRight: 4 }}>
                {rankList.map((r, idx) => {
                  const max = usageRankAll[0]?.qty || 1;
                  const medal = idx === 0 ? "#F5C542" : idx === 1 ? "#B8C4D2" : idx === 2 ? "#D08A4E" : null;
                  return (
                    <div
                      key={r.code}
                      onClick={() => setRankDetailCode(r.code)}
                      title="눌러서 프로젝트별 사용량 보기"
                      style={{
                        flexShrink: 0, cursor: "pointer", padding: "7px 10px", borderRadius: 8,
                        background: "#0B1C2C", border: "1px solid #1F3B54",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                        <span style={{
                          width: 24, height: 24, borderRadius: "50%", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
                          fontSize: 11, fontWeight: 800, fontFamily: "IBM Plex Mono",
                          background: medal ? `${medal}26` : "#12293D", color: medal || "#7F97AC",
                          border: `1px solid ${medal || "#274460"}`,
                        }}>{rankList === usageRankAll ? idx + 1 : usageRankAll.findIndex((x) => x.code === r.code) + 1}</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 700, color: "#E7EEF5", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.name}>{r.name}</div>
                          <div style={{ fontSize: 10, color: "#5E86A3", fontFamily: "IBM Plex Mono", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.code}</div>
                        </div>
                        <div style={{ textAlign: "right", flexShrink: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 800, color: "#F5A623", fontFamily: "IBM Plex Mono" }}>{r.qty.toLocaleString()} {r.unit}</div>
                          <div style={{ fontSize: 10, color: "#5E86A3" }}>{r.count}건</div>
                        </div>
                      </div>
                      <div style={{ height: 4, borderRadius: 2, background: "#12293D", marginTop: 6, overflow: "hidden" }}>
                        <div style={{ width: `${(r.qty / max) * 100}%`, height: "100%", background: "#3B82F6" }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Card>

        {/* ⓪ 공정률 폴더 목록 (첫 화면) */}
        <Card className="dash-progress-root" style={{ padding: 14, ...panelStyle("progress"), ...(progFolder !== "" ? { display: "none" } : null) }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 14, flexShrink: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#E7EEF5", fontSize: 14, fontWeight: 700, flexWrap: "wrap" }}>
              <span style={{ width: 3, height: 16, borderRadius: 3, background: "#35D08C", display: "inline-block" }} />
              📊 공정률 관리
              <span style={{ color: "#5E86A3", fontSize: 10.5, fontWeight: 500 }}>폴더를 열면 공정률이 보입니다 · 모든 기기 공유</span>
            </div>
            <Btn onClick={() => requireAdmin(addProgFolder)} style={{ padding: "6px 12px", fontSize: 12 }}>
              <Plus size={14} />새 폴더
            </Btn>
          </div>

          {progFolders.length === 0 ? (
            <EmptyState icon={ScanLine} text="폴더가 없습니다. '+ 새 폴더'로 프로젝트 폴더를 만들어 보세요. (예: LGSP)" color="#5E86A3" />
          ) : (
            <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
              <div style={{
                position: "absolute", inset: 0, overflowY: "auto", paddingRight: 4, alignContent: "start",
                display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", gap: 12,
              }}>
                {progFolders.map((f) => (
                  <div
                    key={f.id}
                    onClick={() => openFolderGate(f.id)}
                    title={`${f.label} · 오른쪽 클릭: 이름 수정 / 삭제`}
                    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setFolderMenu({ id: f.id, x: e.clientX, y: e.clientY }); }}
                    style={{
                      position: "relative", cursor: "pointer", padding: "14px 14px 12px", borderRadius: 14,
                      background: "#0B1C2C", border: `1px solid ${f.late > 0 ? "#EF535077" : "#1F3B54"}`,
                    }}
                  >

                    <div style={{ fontSize: 38, lineHeight: 1 }}>📁</div>
                    <div style={{ marginTop: 8, fontSize: 15, fontWeight: 800, color: f.id === PROG_NONE ? "#F5A623" : "#7DD3FC", wordBreak: "break-word" }}>
                      {f.label}
                    </div>
                    <div style={{ marginTop: 3, fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>
                      {f.count === 0 ? "비어 있음" : `공정 ${f.count}건 · 미완료 ${f.open}건`}
                    </div>
                    {f.count > 0 && (
                      <>
                        <div style={{ height: 6, borderRadius: 3, background: "#12293D", marginTop: 8, overflow: "hidden" }}>
                          <div style={{ width: `${f.avg}%`, height: "100%", background: f.avg >= 100 ? "#35D08C" : "#3B82F6" }} />
                        </div>
                        <div style={{ marginTop: 5, fontSize: 11, color: "#9FB4C7", fontFamily: "IBM Plex Mono" }}>
                          평균 {f.avg}%
                          {f.late > 0 && <span style={{ color: "#EF5350" }}> · 지연 {f.late}</span>}
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>

        {/* ⑥ 공정률 관리 */}
        <Card className="dash-progress" style={{ padding: 14, ...panelStyle("progress"), ...(progFolder === "" ? { display: "none" } : null) }} {...panelDrag("progress")}>
          {renderChrome("progress")}

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 10, flexShrink: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#E7EEF5", fontSize: 14, fontWeight: 700, flexWrap: "wrap" }}>
              <span style={{ width: 3, height: 16, borderRadius: 3, background: "#35D08C", display: "inline-block" }} />
              📊 공정률 관리
              <span style={{ color: "#5E86A3", fontSize: 10.5, fontWeight: 500 }}>
                판넬이 여러 개면 '+ 판넬 등록' → 판넬별로 입력 · 모든 기기 공유
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <div style={{ position: "relative" }}>
                <Search size={12} color="#5E86A3" style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }} />
                <input
                  value={progSearch}
                  onChange={(e) => setProgSearch(e.target.value)}
                  placeholder="호선 · 프로젝트 · 판넬 · 업체"
                  style={{ background: "#0F2233", border: "1px solid #315775", color: "#E7EEF5", padding: "5px 10px 5px 25px", borderRadius: 7, fontSize: 12, outline: "none", width: 200 }}
                />
              </div>
              <Btn disabled={progReadOnly} onClick={() => setProgForm({ ...PROG_BLANK, project: progFolder !== "__all" && progFolder !== PROG_NONE ? progFolder : "", ship: progShipFilter || "" })} style={{ padding: "6px 12px", fontSize: 12 }}>
                <Plus size={14} />공정 추가
              </Btn>
            </div>
          </div>

          {/* 폴더 안: 위치 표시 · 뒤로가기 · 호선 */}
          <div style={{ flexShrink: 0, marginBottom: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => chooseFolder("")}
                style={{
                  padding: "5px 12px", borderRadius: 8, cursor: "pointer", fontSize: 12.5, fontWeight: 700,
                  border: "1px solid #315775", background: "#122B40", color: "#8FCBE8",
                }}
              >
                ← 폴더
              </button>
              <span style={{ fontSize: 15, fontWeight: 800, color: "#7DD3FC" }}>📂 {folderLabel(progFolder)}</span>
              {progReadOnly ? (
                <button
                  type="button"
                  onClick={() => requireAdmin(() => setProgAccess("admin"))}
                  title="비밀번호를 입력하면 관리자로 전환됩니다"
                  style={{ padding: "3px 10px", borderRadius: 999, fontSize: 11.5, fontWeight: 700, cursor: "pointer", border: "1px solid #38BDF888", background: "#38BDF814", color: "#7DD3FC" }}
                >
                  👁 읽기전용 · 관리자로 전환
                </button>
              ) : (
                <span onClick={changeProgPw} title="눌러서 관리자 비밀번호 변경" style={{ cursor: "pointer", padding: "3px 10px", borderRadius: 999, fontSize: 11.5, fontWeight: 700, border: "1px solid #F5A62388", background: "#F5A62314", color: "#F5A623" }}>
                  🔑 관리자
                </span>
              )}
            </div>

            {progFolderShips.length > 1 && (
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 8, maxHeight: 64, overflowY: "auto" }}>
                <span style={{ fontSize: 11, color: "#5E86A3", fontFamily: "IBM Plex Mono", flexShrink: 0 }}>호선 ›</span>
                {[{ id: "", label: "전체 호선", n: null }, ...progFolderShips.map(([s, n]) => ({ id: s, label: s, n }))].map((s) => {
                  const on = progShipFilter === s.id;
                  return (
                    <button
                      key={s.id || "all"}
                      type="button"
                      onClick={() => setProgShipFilter(s.id)}
                      style={{
                        padding: "3px 10px", borderRadius: 999, fontSize: 11.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap",
                        border: `1px solid ${on ? "#3B82F6" : "#274460"}`,
                        background: on ? "#3B82F633" : "#0B1C2C",
                        color: on ? "#DBEAFE" : "#9FB4C7",
                      }}
                    >
                      {s.label}{s.n !== null && <span style={{ marginLeft: 5, fontSize: 10, color: on ? "#93C5FD" : "#5E86A3" }}>{s.n}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {/* 요약 */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: 8, marginBottom: 10, flexShrink: 0 }}>
            {[
              { l: "전체", v: progStats.total, u: "건", c: "#E7EEF5", f: "all" },
              { l: "진행 평균 공정률", v: progStats.avg, u: "%", c: "#35D08C", f: "active" },
              { l: "작업중", v: progStats.working, u: "건", c: "#38BDF8", f: "active" },
              { l: "납기 임박 (7일)", v: progStats.soon, u: "건", c: "#F5A623", f: "soon" },
              { l: "납기 지연", v: progStats.late, u: "건", c: progStats.late > 0 ? "#EF5350" : "#5E86A3", f: "late" },
            ].map((s) => (
              <div
                key={s.l}
                onClick={() => setProgFilter(s.f)}
                style={{ cursor: "pointer", background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 9, padding: "6px 10px" }}
              >
                <div style={{ fontSize: 10.5, color: "#5E86A3" }}>{s.l}</div>
                <div style={{ fontSize: 20, fontWeight: 800, color: s.c, fontFamily: "IBM Plex Mono", lineHeight: 1.2 }}>
                  {s.v}<span style={{ fontSize: 11, marginLeft: 2, color: "#7F97AC" }}>{s.u}</span>
                </div>
              </div>
            ))}
          </div>

          {/* 필터 */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 8, flexShrink: 0 }}>
            {[
              { id: "active", l: `미완료 (${progStats.open})`, c: "#38BDF8" },
              { id: "late", l: `지연 (${progStats.late})`, c: "#EF5350" },
              { id: "soon", l: `납기임박 (${progStats.soon})`, c: "#F5A623" },
              { id: "done", l: `납품완료 (${progStats.done})`, c: "#35D08C" },
              { id: "hold", l: `보류 (${progStats.hold})`, c: "#F5A623" },
              { id: "all", l: `전체 (${progStats.total})`, c: "#9FB4C7" },
            ].map((f) => {
              const on = progFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setProgFilter(f.id)}
                  style={{
                    padding: "4px 11px", borderRadius: 7, fontSize: 11.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap",
                    border: `1px solid ${on ? f.c : "#1F3B54"}`,
                    background: on ? `${f.c}22` : "#0B1C2C",
                    color: on ? f.c : "#7F97AC",
                  }}
                >
                  {f.l}
                </button>
              );
            })}
            <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "#7F97AC" }}>
              정렬
              <select
                value={progSort}
                onChange={(e) => setProgSort(e.target.value)}
                style={{ background: "#0B1C2C", border: "1px solid #274460", color: "#C9DAE8", borderRadius: 6, padding: "3px 6px", fontSize: 11.5, outline: "none" }}
              >
                <option value="due">납기 임박순</option>
                <option value="percent">공정률 낮은순</option>
                <option value="updated">최근 수정순</option>
              </select>
            </span>
          </div>

          {/* 표 */}
          {progList.length === 0 ? (
            <EmptyState icon={ScanLine} text={progRows.length === 0 ? "등록된 공정이 없습니다. '+ 공정 추가'로 시작하세요." : "조건에 해당하는 공정이 없습니다."} color="#5E86A3" />
          ) : (
            <div style={{ position: "relative", flex: 1, minHeight: 0, border: "1px solid #1F3B54", borderRadius: 9, background: "#091827" }}>
              <div style={{ position: "absolute", inset: 0, overflow: "auto" }}>
                <table style={{ width: "100%", minWidth: 960 }}>
                  <thead style={{ position: "sticky", top: 0, zIndex: 1, background: "#0B1C2C" }}>
                    <tr style={{ color: "#5E86A3", fontSize: 11.5 }}>
                      <th style={{ width: 40, textAlign: "center" }}>No</th>
                      <th>호선 / 공사명</th>
                      <th>프로젝트</th>
                      <th>프로젝트 코드</th>
                      <th>작업업체</th>
                      <th style={{ width: 92 }}>납기</th>
                      <th style={{ width: 104 }}>상태</th>
                      <th style={{ minWidth: 250 }}>공정률</th>
                      <th style={{ width: 84, textAlign: "center" }}>관리</th>
                    </tr>
                  </thead>
                  <tbody>
                    {progList.map((r) => {
                      if (r.__blind) {
                        const open = progRows.find((x) => x.id === r.rowId);
                        if (!open) return null;
                        return (
                          <tr key={r.id}>
                            <td colSpan={9} style={{ padding: 0, background: "#0B1C2C", borderTop: "none" }}>
                              <div className="blind-open" style={{ padding: "6px 10px 8px", borderLeft: "3px solid #38BDF8", borderBottom: "1px solid #1F3B54" }}>
                                <ProgressPanelsModal
                                  inline
                                  row={open}
                                  panels={panelsByRow[open.id] || []}
                                  onSave={savePanels}
                                  onDelete={deletePanels}
                                  onClose={() => setPanelModalId(null)}
                                />
                              </div>
                            </td>
                          </tr>
                        );
                      }
                      const idx = progList.findIndex((x) => x.id === r.id);
                      const pct = Number(r.percent) || 0;
                      const dd = progDdayView(r);
                      const barColor = progBarColor(r);
                      const draft = Object.prototype.hasOwnProperty.call(progDrafts, r.id) ? progDrafts[r.id] : pct;
                      const sc = PROG_COLOR[r.status] || "#7F97AC";
                      const dday = progDday(r.due);
                      const late = r.status !== "납품완료" && r.status !== "보류" && dday !== null && dday < 0;
                      const c = r.hasPanels ? r.roll.count : null;
                      return (
                        <tr
                          key={r.id}

                          style={{
                            cursor: "default",
                            background: late ? "rgba(239,83,80,0.07)" : undefined,
                            opacity: r.status === "납품완료" ? 0.7 : 1,
                          }}
                        >
                          <td style={{ textAlign: "center", color: "#5E86A3", fontFamily: "IBM Plex Mono", fontSize: 11 }}>{idx + 1}</td>
                          <td style={{ color: "#38BDF8" }}>
                            <div style={{ fontWeight: 700 }}>{r.ship || "-"}</div>
                            {r.hasPanels && (
                              <div style={{ marginTop: 4 }}>
                                <button
                                  type="button"
                                  onClick={() => setPanelModalId(r.id)}
                                  title="눌러서 판넬별 세부 공정 보기"
                                  style={{
                                    display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 700, fontSize: 11.5, whiteSpace: "nowrap", cursor: "pointer",
                                    color: "#7DD3FC", background: "#38BDF81f", border: "1px solid #38BDF855", borderRadius: 7, padding: "1px 8px",
                                  }}
                                >
                                  🧩 판넬 {r.panelCount}개 ›
                                </button>
                                <div style={{ fontSize: 10.5, color: "#7F97AC", marginTop: 3, fontFamily: "IBM Plex Mono", whiteSpace: "nowrap" }}>
                                  출고 {c.shipped} · 완료 {c.done} · 진행 {c.prog}
                                  {c.delay + c.problem > 0 && <span style={{ color: "#EF5350" }}> · 지연/문제 {c.delay + c.problem}</span>}
                                </div>
                              </div>
                            )}
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <select
                              value={String(r.project || "")}
                              onChange={(e) => {
                                const raw = progRows.find((x) => x.id === r.id);
                                if (raw) saveProgRow({ ...raw, project: e.target.value });
                              }}
                              title="폴더(프로젝트) 이동"
                              disabled={progReadOnly}
                              style={{
                                background: "#0B1C2C", color: "#C9DAE8", border: "1px solid #274460", borderRadius: 6,
                                padding: "3px 6px", fontSize: 11.5, outline: "none", cursor: "pointer", maxWidth: 130,
                              }}
                            >
                              <option value="">미분류</option>
                              {progFolders.filter((f) => f.id !== PROG_NONE).map((f) => (
                                <option key={f.id} value={f.id}>{f.label}</option>
                              ))}
                            </select>
                          </td>
                          <td>
                            {r.panel && <div style={{ color: "#E7EEF5", fontWeight: 600 }}>{r.panel}</div>}
                            {r.memo && (
                              <div title={r.memo} style={{ fontSize: 10.5, color: "#7F97AC", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.memo}</div>
                            )}
                            {!r.hasPanels && !progReadOnly && (
                              <button
                                type="button"
                                onClick={() => setPanelModalId(r.id)}
                                title="이 공정에 판넬을 등록하고 판넬별로 진행률을 입력"
                                style={{
                                  marginTop: r.panel || r.memo ? 3 : 0, padding: "2px 9px", borderRadius: 7, fontSize: 11, fontWeight: 700,
                                  cursor: "pointer", background: "transparent", color: "#7DD3FC", border: "1px dashed #38BDF888",
                                }}
                              >
                                + 판넬 등록
                              </button>
                            )}
                          </td>
                          <td style={{ color: "#9FB4C7" }}>{r.vendor || "-"}</td>
                          <td>
                            <div style={{ fontWeight: 800, color: dd.color, fontFamily: "IBM Plex Mono", fontSize: 13 }}>{dd.text}</div>
                            {dd.sub && <div style={{ fontSize: 10, color: "#5E86A3", fontFamily: "IBM Plex Mono" }}>{dd.sub}</div>}
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            {r.hasPanels ? (
                              <select
                                value={r.status === "보류" ? "hold" : "auto"}
                                onChange={(e) => setProgHold(r, e.target.value === "hold")}
                                title="상태는 판넬 진행에 따라 자동 계산됩니다. 일시 중단은 '보류'"
                                disabled={progReadOnly}
                                style={{
                                  background: `${sc}1f`, color: sc, border: `1px solid ${sc}66`, borderRadius: 7,
                                  padding: "3px 6px", fontSize: 11.5, fontWeight: 700, outline: "none", cursor: "pointer",
                                }}
                              >
                                <option value="auto">{r.status === "보류" ? "자동 전환" : `${r.status} (자동)`}</option>
                                <option value="hold">보류</option>
                              </select>
                            ) : (
                              <select
                                value={r.status}
                                onChange={(e) => changeProgStatus(r, e.target.value)}
                                disabled={progReadOnly}
                                style={{
                                  background: `${sc}1f`, color: sc, border: `1px solid ${sc}66`, borderRadius: 7,
                                  padding: "3px 6px", fontSize: 11.5, fontWeight: 700, outline: "none", cursor: "pointer",
                                }}
                              >
                                {PROG_STATUS.map((s) => <option key={s} value={s}>{s}</option>)}
                              </select>
                            )}
                          </td>
                          <td>
                            {r.hasPanels ? (
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <div style={{ flex: 1, minWidth: 110, height: 10, borderRadius: 5, background: "#12293D", overflow: "hidden", display: "flex" }}>
                                  {[["shipped", "#2DD4BF"], ["done", "#35D08C"], ["prog", "#38BDF8"], ["delay", "#F5A623"], ["problem", "#EF5350"]].map(([k, col]) =>
                                    c[k] ? <div key={k} style={{ width: `${(c[k] / c.total) * 100}%`, height: "100%", background: col }} /> : null
                                  )}
                                </div>
                                <b style={{ width: 46, textAlign: "right", fontFamily: "IBM Plex Mono", fontSize: 14, color: barColor }}>{pct}%</b>
                              </div>
                            ) : (
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <button
                                  type="button"
                                  onClick={() => commitProgPercent(r, pct - 5)}
                                  title="5% 줄이기" disabled={progReadOnly}
                                  style={{ width: 22, height: 22, borderRadius: 6, border: "1px solid #274460", background: "#0B1C2C", color: "#9FB4C7", cursor: "pointer", fontSize: 14, lineHeight: 1, padding: 0 }}
                                >－</button>
                                <div style={{ flex: 1, minWidth: 80, height: 10, borderRadius: 5, background: "#12293D", overflow: "hidden" }}>
                                  <div style={{ width: `${pct}%`, height: "100%", background: barColor, transition: "width .25s ease" }} />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => commitProgPercent(r, pct + 5)}
                                  title="5% 올리기" disabled={progReadOnly}
                                  style={{ width: 22, height: 22, borderRadius: 6, border: "1px solid #274460", background: "#0B1C2C", color: "#9FB4C7", cursor: "pointer", fontSize: 14, lineHeight: 1, padding: 0 }}
                                >＋</button>
                                <span style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                                  <input
                                    type="number" min="0" max="100"
                                    value={draft}
                                    onChange={(e) => setProgDrafts((p) => ({ ...p, [r.id]: e.target.value }))}
                                    disabled={progReadOnly}
                                    onBlur={(e) => commitProgPercent(r, e.target.value)}
                                    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                                    style={{
                                      width: 52, height: 26, textAlign: "right", padding: "2px 6px", fontWeight: 800, fontSize: 13,
                                      fontFamily: "IBM Plex Mono", background: "#0B1C2C", border: "1px solid #274460", borderRadius: 6, color: barColor, outline: "none",
                                    }}
                                  />
                                  <span style={{ fontSize: 11, color: "#7F97AC" }}>%</span>
                                </span>
                              </div>
                            )}
                          </td>
                          <td style={{ textAlign: "center", ...(progReadOnly ? { visibility: "hidden" } : null) }} onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => openProgEdit(r)}
                              style={{ padding: "3px 8px", borderRadius: 6, border: "1px solid #315775", background: "#122B40", color: "#8FCBE8", fontSize: 11, cursor: "pointer", marginRight: 4 }}
                            >수정</button>
                            <button
                              type="button"
                              onClick={() => deleteProgRow(r)}
                              title="삭제"
                              style={{ background: "none", border: "none", color: "#EF5350", cursor: "pointer", padding: 3, verticalAlign: "middle" }}
                            ><Trash2 size={14} /></button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </Card>

        {/* ④ 일일 출고 이력 */}
        <Card className="dash-recent" style={{ padding: 14, ...panelStyle("recent") }} {...panelDrag("recent")}>
          {renderChrome("recent")}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 10, flexShrink: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#E7EEF5", fontSize: 14, fontWeight: 700, flexWrap: "wrap" }}>
              <span style={{ width: 3, height: 16, borderRadius: 3, background: "#F5A623", display: "inline-block" }} />
              📦 일일 출고 이력
              <span style={{ color: "#5E86A3", fontSize: 10.5, fontWeight: 500 }}>
                {dailyOuts.length}건 · {dailyShipCount}개 호선
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                onClick={() => shiftDailyDate(-1)}
                title="전날"
                style={{ width: 28, height: 28, borderRadius: 7, border: "1px solid #274460", background: "#0B1C2C", color: "#9FB4C7", cursor: "pointer", padding: 0 }}
              >◀</button>
              <input
                type="date"
                value={dailyDate}
                onChange={(e) => setDailyDate(e.target.value)}
                style={{ height: 28, padding: "0 8px", fontSize: 12, borderRadius: 7, outline: "none", background: "#0B1C2C", border: "1px solid #315775", color: "#E7EEF5", colorScheme: "dark" }}
              />
              <button
                type="button"
                onClick={() => shiftDailyDate(1)}
                title="다음날"
                style={{ width: 28, height: 28, borderRadius: 7, border: "1px solid #274460", background: "#0B1C2C", color: "#9FB4C7", cursor: "pointer", padding: 0 }}
              >▶</button>
              <button
                type="button"
                onClick={() => setDailyDate(dailyToday())}
                style={{
                  height: 28, padding: "0 10px", borderRadius: 7, fontSize: 11.5, fontWeight: 700, cursor: "pointer",
                  border: `1px solid ${dailyDate === dailyToday() ? "#F5A623" : "#274460"}`,
                  background: dailyDate === dailyToday() ? "#F5A62322" : "#0B1C2C",
                  color: dailyDate === dailyToday() ? "#F5A623" : "#9FB4C7",
                }}
              >오늘</button>
            </div>
          </div>

          {dailyOuts.length === 0 ? (
            <EmptyState icon={ScanLine} text={`${dailyDate || "선택한 날짜"}에는 출고 이력이 없습니다.`} color="#5E86A3" />
          ) : (
            <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
              <div style={{ position: "absolute", inset: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6, paddingRight: 4 }}>
                {dailyOuts.map((t) => {
                  const kind = getIssueKind(t);
                  const color = kind === "추가건" ? "#38BDF8" : "#F5A623";
                  const time = String(t.at || "").replace("T", " ").slice(11, 16);
                  const meta = [t.shipNo, t.project, t.worker].filter(Boolean).join(" · ");
                  return (
                    <div key={t.id} style={{ flexShrink: 0, background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8, padding: "7px 10px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                          <span style={{ fontFamily: "IBM Plex Mono", fontSize: 11, color: "#7F97AC", flexShrink: 0 }}>{time}</span>
                          <span style={{ fontFamily: "IBM Plex Mono", fontSize: 10, padding: "1px 6px", borderRadius: 6, fontWeight: 600, color, background: `${color}1a`, flexShrink: 0 }}>
                            {kind}
                          </span>
                          <span style={{ fontWeight: 700, fontSize: 12.5, color: "#E7EEF5", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={t.itemName}>
                            {t.itemName}
                          </span>
                        </div>
                        <span style={{ fontFamily: "IBM Plex Mono", fontWeight: 700, fontSize: 12.5, color, whiteSpace: "nowrap", flexShrink: 0 }}>
                          {t.qty} {t.unit}
                        </span>
                      </div>
                      <div style={{ marginTop: 3, fontSize: 10.5, color: "#5E86A3", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={meta}>
                        {meta || "-"}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Card>
      </div>
      {panelModalRow && isMobile && (
        <MobilePanelsSheet
          row={panelModalRow}
          panels={panelsByRow[panelModalRow.id] || []}
          onSave={savePanels}
          onDelete={deletePanels}
          onClose={() => setPanelModalId(null)}
          readOnly={progReadOnly}
        />
      )}
      {panelModalRow && !isMobile && (
        <ProgressPanelsModal
          row={panelModalRow}
          readOnly={progReadOnly}
          panels={panelsByRow[panelModalRow.id] || []}
          onSave={savePanels}
          onDelete={deletePanels}
          onClose={() => setPanelModalId(null)}
        />
      )}

      {progForm && (
        <div
          onClick={() => setProgForm(null)}
          className="app-modal-overlay"
          style={{ position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 16 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 540, maxHeight: "92vh", overflowY: "auto", background: "#0F2233", border: "1px solid #35D08C66", borderRadius: 14, padding: 22 }}
          >
            <datalist id="prog-ship-list">{progShipOptions.map((v) => <option key={v} value={v} />)}</datalist>
            <datalist id="prog-project-list">{progProjectOptions.map((v) => <option key={v} value={v} />)}</datalist>
            <datalist id="prog-vendor-list">{progVendorOptions.map((v) => <option key={v} value={v} />)}</datalist>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
              <div style={{ fontSize: 16, fontWeight: 800, color: "#35D08C" }}>
                📊 {progForm.id ? "공정 수정" : "공정 추가"}
              </div>
              <button type="button" onClick={() => setProgForm(null)} aria-label="닫기"
                style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4, display: "flex" }}>
                <X size={20} />
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="호선 / 공사명 *">
                <input style={inputStyle} list="prog-ship-list" value={progForm.ship} onChange={pf("ship")} placeholder="예: H3528" />
              </Field>
              <Field label="프로젝트">
                <input style={inputStyle} list="prog-project-list" value={progForm.project} onChange={pf("project")} placeholder="예: LGSP" />
              </Field>
              <Field label="판넬 / 아이템 (판넬이 하나일 때)">
                <input
                  style={inputStyle}
                  value={progForm.panel}
                  onChange={pf("panel")}
                  placeholder={progFormHasPanels ? "판넬 등록됨 (아래 판넬 창에서 관리)" : "예: SPARE PART"}
                />
              </Field>
              <Field label="작업업체">
                <input style={inputStyle} list="prog-vendor-list" value={progForm.vendor} onChange={pf("vendor")} placeholder="예: 울산에이원" />
              </Field>
              <Field label="계약 납기">
                <input style={inputStyle} type="date" value={progForm.due} onChange={pf("due")} />
              </Field>
              {!progFormHasPanels && (
                <Field label="상태">
                  <Select value={progForm.status} onChange={pf("status")} options={PROG_STATUS} />
                </Field>
              )}
            </div>

            {progFormHasPanels ? (
              <div style={{
                marginTop: 14, padding: "10px 12px", borderRadius: 9, fontSize: 12, lineHeight: 1.6,
                background: "#38BDF812", border: "1px solid #38BDF844", color: "#9FD8F5",
              }}>
                🧩 이 공정은 판넬이 등록되어 있어서 <b>공정률과 상태가 판넬 진행에 따라 자동 계산</b>됩니다.
                <div style={{ marginTop: 8 }}>
                  <Btn
                    variant="subtle"
                    onClick={() => { const id = progForm.id; setProgForm(null); setPanelModalId(id); }}
                    style={{ padding: "6px 12px", fontSize: 12 }}
                  >
                    🧩 판넬 창 열기
                  </Btn>
                </div>
              </div>
            ) : (
              <div style={{ marginTop: 14 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                  <span style={{ fontSize: 13, color: "#9FB4C7", fontWeight: 600 }}>공정률 (판넬이 하나일 때 직접 입력)</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <input
                      type="number" min="0" max="100"
                      value={progForm.percent}
                      onChange={pf("percent")}
                      style={{ ...inputStyle, width: 74, padding: "6px 8px", textAlign: "right", fontWeight: 800, color: "#35D08C" }}
                    />
                    <span style={{ color: "#7F97AC" }}>%</span>
                  </span>
                </div>
                <input
                  type="range" min="0" max="100" step="5"
                  value={Math.min(100, Math.max(0, Number(progForm.percent) || 0))}
                  onChange={pf("percent")}
                  style={{ width: "100%" }}
                />
                <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                  {[0, 25, 50, 75, 100].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setProgForm((p) => ({ ...p, percent: n }))}
                      style={{ flex: 1, padding: "4px 0", borderRadius: 6, border: "1px solid #274460", background: "#0B1C2C", color: "#9FB4C7", fontSize: 11.5, cursor: "pointer" }}
                    >{n}%</button>
                  ))}
                </div>
              </div>
            )}

            <div style={{ marginTop: 14 }}>
              <Field label="메모 (선택)">
                <input style={inputStyle} value={progForm.memo || ""} onChange={pf("memo")} placeholder="예: 부품 입고 대기, 결선 완료 후 시험 예정" />
              </Field>
            </div>

            <div style={{ display: "flex", gap: 8, marginTop: 18, flexWrap: "wrap" }}>
              <Btn variant="ghost" style={{ flex: "1 1 80px" }} onClick={() => setProgForm(null)}>취소</Btn>
              {!progFormHasPanels && (
                <Btn variant="subtle" style={{ flex: "2 1 150px" }} onClick={() => submitProgForm(true)}>
                  🧩 저장 후 판넬 등록
                </Btn>
              )}
              <Btn
                style={{ flex: "2 1 120px", background: "#35D08C", border: "1px solid #35D08C", color: "#0A1622" }}
                onClick={() => submitProgForm(false)}
              >
                <CheckCircle2 size={16} />저장
              </Btn>
            </div>
          </div>
        </div>
      )}
      {progGate && (
        <div
          onClick={() => setProgGate(null)}
          className="app-modal-overlay"
          style={{ position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 2800, padding: 16 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 360, background: "#0F2233", border: "1px solid #38BDF866", borderRadius: 14, padding: 20 }}
          >
            {progGate.step === "choose" ? (
              <>
                <div style={{ fontSize: 15, fontWeight: 800, color: "#7DD3FC", marginBottom: 4, wordBreak: "break-word" }}>📂 {folderLabel(progGate.folderId)}</div>
                <div style={{ fontSize: 12, color: "#7F97AC", marginBottom: 14 }}>어떤 방식으로 들어갈까요?</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => enterFolderAs(progGate.folderId, "view")}
                    style={{ textAlign: "left", padding: "12px 14px", borderRadius: 10, cursor: "pointer", border: "1px solid #38BDF888", background: "#38BDF814", color: "#7DD3FC" }}
                  >
                    <div style={{ fontSize: 14, fontWeight: 800 }}>👁 읽기전용</div>
                    <div style={{ fontSize: 11.5, color: "#7F97AC", marginTop: 3 }}>보기만 가능합니다 (수정 · 삭제 불가)</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => enterFolderAs(progGate.folderId, "admin")}
                    style={{ textAlign: "left", padding: "12px 14px", borderRadius: 10, cursor: "pointer", border: "1px solid #F5A62388", background: "#F5A62314", color: "#F5A623" }}
                  >
                    <div style={{ fontSize: 14, fontWeight: 800 }}>🔑 관리자용</div>
                    <div style={{ fontSize: 11.5, color: "#7F97AC", marginTop: 3 }}>비밀번호 입력 후 수정 · 관리</div>
                  </button>
                </div>
              </>
            ) : progGate.step === "set" ? (
              <>
                <div style={{ fontSize: 15, fontWeight: 800, color: "#F5A623", marginBottom: 6 }}>
                  {progGate.change ? "🔑 비밀번호 변경" : "🔑 관리자 비밀번호 만들기"}
                </div>
                {!progGate.change && (
                  <div style={{ fontSize: 11.5, color: "#7F97AC", marginBottom: 12, lineHeight: 1.5 }}>
                    처음 한 번만 정하면 됩니다. 이후 모든 기기에서 이 비밀번호를 사용합니다.
                  </div>
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <input
                    type="password"
                    autoFocus
                    value={progGatePw}
                    onChange={(e) => { setProgGatePw(e.target.value); setProgGateErr(""); }}
                    placeholder="새 비밀번호 (4자 이상)"
                    style={{ ...inputStyle, textAlign: "center" }}
                  />
                  <input
                    type="password"
                    value={progGatePw2}
                    onChange={(e) => { setProgGatePw2(e.target.value); setProgGateErr(""); }}
                    onKeyDown={(e) => { if (e.key === "Enter") saveNewPw(); }}
                    placeholder="한 번 더 입력"
                    style={{ ...inputStyle, textAlign: "center" }}
                  />
                </div>
                {progGateErr && <div style={{ color: "#EF5350", fontSize: 12, marginTop: 8 }}>{progGateErr}</div>}
                <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
                  <Btn variant="ghost" style={{ flex: 1 }} onClick={() => setProgGate(null)}>취소</Btn>
                  <Btn style={{ flex: 2 }} onClick={saveNewPw}>저장</Btn>
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: 15, fontWeight: 800, color: "#F5A623", marginBottom: 12 }}>🔑 관리자 비밀번호</div>
                <input
                  type="password"
                  autoFocus
                  value={progGatePw}
                  onChange={(e) => { setProgGatePw(e.target.value); setProgGateErr(""); }}
                  onKeyDown={(e) => { if (e.key === "Enter") submitGatePw(); }}
                  placeholder="비밀번호 입력"
                  style={{ ...inputStyle, textAlign: "center" }}
                />
                {progGateErr && <div style={{ color: "#EF5350", fontSize: 12, marginTop: 8 }}>{progGateErr}</div>}
                <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
                  <Btn variant="ghost" style={{ flex: 1 }} onClick={() => setProgGate(null)}>취소</Btn>
                  <Btn style={{ flex: 2 }} onClick={submitGatePw}>확인</Btn>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {folderMenu && (() => {
        const f = progFolders.find((x) => x.id === folderMenu.id);
        if (!f) return null;
        const isNone = f.id === PROG_NONE;
        const canDelete = !isNone && f.count === 0;
        const menuBtn = (enabled, color) => ({
          display: "block", width: "100%", textAlign: "left", padding: "9px 14px", background: "none", border: "none",
          cursor: enabled ? "pointer" : "not-allowed", opacity: enabled ? 1 : 0.45, color, fontSize: 13, fontWeight: 600, whiteSpace: "nowrap",
        });
        return (
          <>
            <div
              onMouseDown={() => setFolderMenu(null)}
              onContextMenu={(e) => { e.preventDefault(); setFolderMenu(null); }}
              style={{ position: "fixed", inset: 0, zIndex: 2600 }}
            />
            <div
              style={{
                position: "fixed", zIndex: 2700, minWidth: 210, padding: "4px 0", borderRadius: 10,
                left: Math.max(8, Math.min(folderMenu.x, window.innerWidth - 230)),
                top: Math.max(8, Math.min(folderMenu.y, window.innerHeight - 190)),
                background: "#0F2233", border: "1px solid #38BDF888", boxShadow: "0 14px 36px rgba(0,0,0,0.55)",
                fontFamily: "Pretendard, 'Noto Sans KR', 'Malgun Gothic', sans-serif",
              }}
            >
              <div style={{ padding: "7px 14px 8px", fontSize: 12, fontWeight: 800, color: "#7DD3FC", borderBottom: "1px solid #1F3B54" }}>
                📁 {f.label}
              </div>
              <button type="button" style={menuBtn(true, "#E7EEF5")} onClick={() => { setFolderMenu(null); openFolderGate(f.id); }}>
                📂 열기
              </button>
              <button
                type="button"
                disabled={isNone}
                style={menuBtn(!isNone, "#E7EEF5")}
                onClick={() => { if (isNone) return; setFolderMenu(null); requireAdmin(() => renameProgFolder(f)); }}
              >
                ✏️ 이름 수정
              </button>
              <button
                type="button"
                disabled={!canDelete}
                style={menuBtn(canDelete, "#FF8A80")}
                oonClick={() => { if (!canDelete) return; setFolderMenu(null); requireAdmin(() => deleteProgFolder(f)); }}
              >
                🗑 폴더 삭제
              </button>
              {!canDelete && (
                <div style={{ padding: "2px 14px 8px", fontSize: 10.5, color: "#7F97AC", maxWidth: 220, lineHeight: 1.4 }}>
                  {isNone
                    ? "자동으로 만들어지는 폴더라 수정 · 삭제할 수 없어요"
                    : `비어 있을 때만 삭제할 수 있어요 (공정 ${f.count}건)`}
                </div>
              )}
            </div>
          </>
        );
      })()}
      {detailItem && (() => {
        const retQty = detailTxs.filter((t) => t.type === "return").reduce((s, t) => s + (Number(t.qty) || 0), 0);
        const unit = detailItem.unit || "EA";
        return (
          <div
            onClick={() => setDetailItem(null)}
            className="app-modal-overlay"
            style={{ position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 16 }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{ width: "100%", maxWidth: 700, maxHeight: "88vh", display: "flex", flexDirection: "column", background: "#0F2233", border: "1px solid #274460", borderRadius: 14, padding: 22 }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, marginBottom: 6, flexShrink: 0 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 16, fontWeight: 800, color: "#38BDF8", wordBreak: "break-word" }}>{detailItem.name}</div>
                  <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 2 }}>{detailItem.code}</div>
                </div>
                <button type="button" onClick={() => setDetailItem(null)} aria-label="닫기"
                  style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4, display: "flex" }}>
                  <X size={20} />
                </button>
              </div>

              <div style={{ fontSize: 11.5, color: "#7DB4FF", fontWeight: 700, marginBottom: 12, flexShrink: 0 }}>
                {selectedShip} · {selectedProject === ALL_PROJECTS ? "프로젝트 전체" : selectedProject}
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, marginBottom: 14, flexShrink: 0 }}>
                {[
                  { label: "정발주", value: detailItem.plan, color: "#F5A623" },
                  { label: "추가건", value: detailItem.extra, color: "#38BDF8" },
                  { label: "반납", value: detailItem.returned, color: "#22D3EE" },
                  { label: "누적수량 (순사용)", value: detailItem.qty, color: "#E7EEF5" },
                ].map((s) => (
                  <div key={s.label} style={{ background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 9, padding: "8px 10px", textAlign: "center" }}>
                    <div style={{ fontSize: 10.5, color: "#5E86A3" }}>{s.label}</div>
                    <div style={{ fontSize: 16, fontWeight: 800, color: s.color, fontFamily: "IBM Plex Mono" }}>
                      {Number(s.value || 0).toLocaleString()} <span style={{ fontSize: 10.5 }}>{unit}</span>
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ fontSize: 12, fontWeight: 700, color: "#C9DAE8", marginBottom: 8, flexShrink: 0 }}>
                상세 이력 ({detailTxs.length}건)
              </div>

              <div style={{ flex: 1, minHeight: 0, overflowY: "auto", border: "1px solid #1F3B54", borderRadius: 9 }}>
                {detailTxs.length === 0 ? (
                  <EmptyState icon={ScanLine} text="해당 조건의 이력이 없습니다." color="#5E86A3" />
                ) : (
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead style={{ position: "sticky", top: 0, background: "#0B1C2C", zIndex: 1 }}>
                      <tr>
                        <th style={thStyle}>일시</th>
                        <th style={thStyle}>구분</th>
                        <th style={{ ...thStyle, textAlign: "right" }}>수량</th>
                        <th style={thStyle}>프로젝트</th>
                        <th style={thStyle}>불출자</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detailTxs.map((t) => {
                        const isRet = t.type === "return";
                        const kind = isRet ? "반납" : getIssueKind(t);
                        const color = isRet ? "#22D3EE" : kind === "정발주" ? "#F5A623" : "#38BDF8";
                        return (
                          <tr key={t.id} style={{ borderTop: "1px solid #14283A" }}>
                            <td style={{ ...tdStyle, color: "#7F97AC", fontFamily: "IBM Plex Mono", fontSize: 11.5 }}>
                              {String(t.at || "").replace("T", " ").slice(0, 16)}
                            </td>
                            <td style={{ ...tdStyle, fontWeight: 700, color }}>{kind}</td>
                            <td style={{ ...tdStyle, textAlign: "right", fontFamily: "IBM Plex Mono", fontWeight: 700, color }}>
                              {isRet ? "-" : ""}{t.qty} {t.unit || unit}
                            </td>
                            <td style={{ ...tdStyle, color: "#9FB4C7" }}>{t.project || "-"}</td>
                            <td style={{ ...tdStyle, color: "#9FB4C7" }}>{t.worker || "-"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
        );
      })()}
      {rankDetail && (
        <div
          onClick={() => setRankDetailCode(null)}
          className="app-modal-overlay"
          style={{ position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 16 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 660, maxHeight: "88vh", overflowY: "auto", background: "#0F2233", border: "1px solid #274460", borderRadius: 14, padding: 22 }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, marginBottom: 14 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 16, fontWeight: 800, color: "#38BDF8", wordBreak: "break-word" }}>{rankDetail.name}</div>
                <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 2 }}>{rankDetail.code}</div>
              </div>
              <button type="button" onClick={() => setRankDetailCode(null)} aria-label="닫기"
                style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4, display: "flex" }}>
                <X size={20} />
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginBottom: 16 }}>
              {[
                { label: "누적 사용량", value: rankDetail.qty, color: "#E7EEF5" },
                { label: "정발주", value: rankDetail.plan, color: "#F5A623" },
                { label: "추가건", value: rankDetail.extra, color: "#38BDF8" },
              ].map((s) => (
                <div key={s.label} style={{ background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 9, padding: "9px 12px", textAlign: "center" }}>
                  <div style={{ fontSize: 10.5, color: "#5E86A3" }}>{s.label}</div>
                  <div style={{ fontSize: 17, fontWeight: 800, color: s.color, fontFamily: "IBM Plex Mono" }}>
                    {s.value.toLocaleString()} <span style={{ fontSize: 11 }}>{rankDetail.unit}</span>
                  </div>
                </div>
              ))}
            </div>

            {[
              { title: "프로젝트별 사용량 비교", rows: rankDetailProjects },
              { title: "호선별 사용량 비교", rows: rankDetailShips },
            ].map((sec) => (
              <div key={sec.title} style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: "#C9DAE8", marginBottom: 8 }}>
                  {sec.title} ({sec.rows.length})
                </div>
                <div style={{ border: "1px solid #1F3B54", borderRadius: 9, overflow: "hidden" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr style={{ background: "#0B1C2C" }}>
                        <th style={thStyle}>구분</th>
                        <th style={{ ...thStyle, textAlign: "right" }}>정발주</th>
                        <th style={{ ...thStyle, textAlign: "right" }}>추가건</th>
                        <th style={{ ...thStyle, textAlign: "right" }}>합계</th>
                        <th style={{ ...thStyle, width: "28%" }}>비율</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sec.rows.map((p) => {
                        const pct = rankDetail.qty ? (p.qty / rankDetail.qty) * 100 : 0;
                        return (
                          <tr key={p.name} style={{ borderTop: "1px solid #14283A" }}>
                            <td style={{ ...tdStyle, color: "#E7EEF5", fontWeight: 600 }}>{p.name}</td>
                            <td style={{ ...tdStyle, textAlign: "right", color: "#F5A623", fontFamily: "IBM Plex Mono" }}>{p.plan}</td>
                            <td style={{ ...tdStyle, textAlign: "right", color: "#38BDF8", fontFamily: "IBM Plex Mono" }}>{p.extra}</td>
                            <td style={{ ...tdStyle, textAlign: "right", fontWeight: 800, fontFamily: "IBM Plex Mono" }}>{p.qty} {rankDetail.unit}</td>
                            <td style={tdStyle}>
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <div style={{ flex: 1, height: 6, borderRadius: 3, background: "#12293D", overflow: "hidden" }}>
                                  <div style={{ width: `${pct}%`, height: "100%", background: "#3B82F6" }} />
                                </div>
                                <span style={{ fontSize: 10.5, color: "#7F97AC", fontFamily: "IBM Plex Mono", minWidth: 34, textAlign: "right" }}>{pct.toFixed(0)}%</span>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      
      {historyModal && (
<TxHistoryModal
  type={historyModal}
  txs={historyModal === "out" ? cumulativeOutTxs : txs}
  returnTxs={historyModal === "out" ? txs : []}
  showDeleted={historyModal === "out"}
  onDeleteTransactions={onDeleteTransactions}
  onClose={() => setHistoryModal(null)}
/>
      )}
      {shortageModal && (
        <ShortageModal
          items={items}
          onClose={() => setShortageModal(false)}
          onSelectItem={(item) => {
            setShortageModal(false);
            if (onSelectAlertItem) onSelectAlertItem(item);
          }}
        />
      )}
    </div>
  );
}

function StatCard({ label, value, unit, icon: Icon, color, onClick }) {
  const clickable = !!onClick;
  return (
    <Card
      className={clickable ? "stat-clickable" : ""}
      style={{
        padding: "16px 18px",
        cursor: clickable ? "pointer" : "default",
        ...(clickable ? {
          border: `1px solid ${color}66`,
          boxShadow: `0 0 0 1px ${color}22, 0 0 16px -8px ${color}99, inset 0 0 22px -18px ${color}`,
          "--stat-neon": color,
        } : null),
      }}
      onClick={onClick}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <div style={{ fontSize: 11.5, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginBottom: 6 }}>{label}</div>
          <div style={{ fontFamily: "Oswald, sans-serif", fontSize: 26, fontWeight: 700, color: "#E7EEF5" }}>
            {value}<span style={{ fontSize: 13, color: "#7F97AC", marginLeft: 4 }}>{unit}</span>
          </div>
        </div>
        {Icon && (
          <div style={{
            width: 36, height: 36, borderRadius: 8, background: `${color}1f`, display: "flex",
            alignItems: "center", justifyContent: "center", flexShrink: 0,
          }}>
            <Icon size={18} color={color} />
          </div>
        )}
      </div>
      {onClick && (
        <div style={{ fontSize: 10, color: `${color}cc`, marginTop: 8 }}>클릭해서 상세 기록 보기 →</div>
      )}
    </Card>
  );
}

function EmptyState({ icon: Icon, text, color }) {
  return (
    <div style={{ padding: "28px 10px", textAlign: "center" }}>
      {Icon && <Icon size={26} color={color} style={{ marginBottom: 8, opacity: 0.85 }} />}
      <div style={{ fontSize: 12.5, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>{text}</div>
    </div>
  );
}

function Header({ title, subtitle }) {
  return (
   <div className="page-header" style={{ marginBottom: 20, textAlign: "left", paddingBottom: 14, borderBottom: "1px solid var(--border-card)" }}>
      <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0, letterSpacing: "-0.02em", color: "var(--text-primary)" }}>{title}</h1>
      <div style={{ color: "var(--text-muted)", fontSize: 13, marginTop: 4 }}>{subtitle}</div>
    </div>
  );
}

/* ---------------- 🎄 크리스마스 이벤트 설정 ---------------- */
const XMAS_START = "2026-12-01"; // 시작일 (이 날부터 켜짐)
const XMAS_END = "2026-12-31";   // 종료일 (이 날까지 켜짐)
const XMAS_FORCE = null;         // true: 항상 켜기(미리보기용) / false: 항상 끄기 / null: 기간 자동
function isXmasEvent() {
  if (XMAS_FORCE === true) return true;
  if (XMAS_FORCE === false) return false;
  const today = nowStr().slice(0, 10);
  return today >= XMAS_START && today <= XMAS_END;
}

/* ---------------- 출고/반납 (스캔) ---------------- */
function OutForm({
  items,
  saveItems,
  txs,
  saveTxs,
  notify,
  outFormSettings,
  presetItem,
  presetTxMode = "out",
  onConsumePreset,
  urgentRequests,
  addUrgentRequest,
  reloadItems,
  reloadTxs
}) {
  const [txMode, setTxMode] = useState("out"); // "out" | "return"
  const [isMobileView, setIsMobileView] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= 768 : false
  );

  useEffect(() => {
    const handleResize = () => setIsMobileView(window.innerWidth <= 768);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const [scan, setScan] = useState("");
  const [found, setFound] = useState(null);

  // 출고용 입력값 (기존 그대로)
    const [shipNo, setShipNo] = useState("");
  const [project, setProject] = useState("");
  const [qty, setQty] = useState("");
  const [worker, setWorker] = useState("");
  const [outSubmitting, setOutSubmitting] = useState(false);
  
  // 소모자재 출고 전용 입력값 (불출자 + 수량만)
  const [consQty, setConsQty] = useState("");
  const [consWorker, setConsWorker] = useState("");
  const [consSubmitting, setConsSubmitting] = useState(false);
  useEffect(() => { setConsQty(""); }, [found]);

    const [outInputMode, setOutInputModeState] = useState(() => {
    try { return localStorage.getItem(OUT_INPUT_MODE_KEY) || "shared"; } catch { return "shared"; }
  });
  const setOutInputMode = (mode) => {
    setOutInputModeState(mode);
    try { localStorage.setItem(OUT_INPUT_MODE_KEY, mode); } catch {}
  };
  const { history: outLocalHistory, addToHistory: addOutLocalHistory } = useOutLocalHistory();

    /* 내 최근기록 모드일 때만 가장 최근 값이 즉시 입력창에 채워지고,
     공유 목록 모드로 전환하면 입력창은 초기화됩니다. */
    useEffect(() => {
    if (outInputMode === "local") {
      setShipNo(outLocalHistory.ship[0] || "");
      setProject(outLocalHistory.project[0] || "");
      setWorker(outLocalHistory.worker[0] || "");
      setReturnShipNo(outLocalHistory.ship[0] || "");
      setReturnProject(outLocalHistory.project[0] || "");
      setReturnWorker(outLocalHistory.worker[0] || "");
    } else {
      setShipNo("");
      setProject("");
      setWorker("");
      setReturnShipNo("");
      setReturnProject("");
      setReturnWorker("");
    }
  }, [outInputMode, found, txMode]);

  // 반납용 입력값 (신규)
  const [returnQty, setReturnQty] = useState("");
  const [returnReason, setReturnReason] = useState(RETURN_REASONS[0]);
  const [returnWorker, setReturnWorker] = useState("");
  const [returnNote, setReturnNote] = useState("");
  const [returnShipNo, setReturnShipNo] = useState("");
  const [returnProject, setReturnProject] = useState("");
  const [returnSubmitting, setReturnSubmitting] = useState(false);

  const [isScanning, setIsScanning] = useState(false);
  const [showManualInput, setShowManualInput] = useState(false);
  const [showHistoryPanel, setShowHistoryPanel] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth > 768 : true
  );
  const qrScannerRef = useRef(null);
  const infoCardRef = useRef(null);
    const [uploadingFoundImage, setUploadingFoundImage] = useState(false);
  const foundCameraInputRef = useRef(null);
  const foundGalleryInputRef = useRef(null);

  const handleFoundImageSelected = async (e) => {
    const file = e.target.files[0];
    if (!file || !found) { e.target.value = ""; return; }
    try {
      setUploadingFoundImage(true);
      notify("이미지를 압축 및 업로드 중...", "info");
      const imageUrl = await compressAndUploadImage(file, found.code);
      const nextItems = items.map((i) =>
        String(i.code).trim() === String(found.code).trim() ? { ...i, image_url: imageUrl } : i
      );
      await saveItems(nextItems);
      setFound((prev) => (prev ? { ...prev, image_url: imageUrl } : prev));
      notify("자재 사진이 등록되었습니다.", "ok");
    } catch (err) {
      console.error(err);
      notify(`이미지 업로드 실패: ${err?.message || err}`, "err");
    } finally {
      setUploadingFoundImage(false);
      e.target.value = "";
    }
  };

  const triggerFoundPhotoUpload = () => {
    if (window.confirm("사진 등록 방식을 선택하세요.\n확인: 라이브 촬영 / 취소: 갤러리")) {
      foundCameraInputRef.current?.click();
    } else {
      foundGalleryInputRef.current?.click();
    }
  };

  const scrollToInfoCard = () => {
    setTimeout(() => {
      infoCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 150);
  };

  useEffect(() => {
    if (presetItem) {
      setFound(presetItem);
      setTxMode(presetTxMode);
      notify(`자재 선택됨: ${presetItem.name}`, "ok");
      scrollToInfoCard();
      if (onConsumePreset) onConsumePreset();
    }
  }, [presetItem]);

  const shipOptions = outFormSettings?.ships || [];
  const projectOptions = outFormSettings?.projects || [];
  const workerOptions = outFormSettings?.workers || [];





  // 원복 여부는 원본 거래의 reason에 남긴 감사용 마커로 판단합니다.
  const isReversedOutTx = (tx) =>
    String(tx?.reason || "").includes("MRO_REVERSED_OUT:");

   const allOutTxs = useMemo(() => {
    const parseAt = (t) => {
      const d = new Date(String(t.at || "").replace(" ", "T"));
      return Number.isNaN(d.getTime()) ? 0 : d.getTime();
    };
    return txs
      .filter((t) => t.type === "out" && t.deleted !== true && !isOutTxExpired(t))
      .sort((a, b) => parseAt(b) - parseAt(a));
  }, [txs]);

  const allReturnTxs = useMemo(() => {
    const parseAt = (t) => {
      const d = new Date(String(t.at || "").replace(" ", "T"));
      return Number.isNaN(d.getTime()) ? 0 : d.getTime();
    };
    return txs
      .filter((t) => t.type === "return" && t.deleted !== true)
      .sort((a, b) => parseAt(b) - parseAt(a));
  }, [txs]);

  const HISTORY_PAGE_SIZE = 10; // 한 페이지에 몇 건씩 보여줄지 (원하는 숫자로 조절 가능)
  const [outHistoryPage, setOutHistoryPage] = useState(1);
  const [returnHistoryPage, setReturnHistoryPage] = useState(1);

  // 출고이력 화면 전용: 전체 목록 / 내가 등록한 목록 전환
  const [outMineOnly, setOutMineOnly] = useState(false);
  const [outHistorySearch, setOutHistorySearch] = useState("");
  const filteredOutTxs = useMemo(() => {
  let list = allOutTxs;

  if (outMineOnly) {
    const myIds = new Set(readMyOutTxIds());
    list = list.filter((t) => myIds.has(String(t.id)));
  }

  const q = outHistorySearch.trim().toLowerCase();
  if (q) {
    list = list.filter((t) =>
      [t.itemName, t.itemCode, t.shipNo, t.project, t.worker, t.at]
        .some((v) => String(v || "").toLowerCase().includes(q))
    );
  }
  return list;
}, [allOutTxs, outMineOnly, outHistorySearch]);

  const outHistoryTotalPages = Math.max(1, Math.ceil(filteredOutTxs.length / HISTORY_PAGE_SIZE));
  const returnHistoryTotalPages = Math.max(1, Math.ceil(allReturnTxs.length / HISTORY_PAGE_SIZE));

  useEffect(() => {
    if (outHistoryPage > outHistoryTotalPages) setOutHistoryPage(outHistoryTotalPages);
  }, [outHistoryTotalPages, outHistoryPage]);

  useEffect(() => {
    if (returnHistoryPage > returnHistoryTotalPages) setReturnHistoryPage(returnHistoryTotalPages);
  }, [returnHistoryTotalPages, returnHistoryPage]);

  // 새로 출고가 등록되거나 목록 모드가 바뀌면 1페이지로 이동
  useEffect(() => { setOutHistoryPage(1); }, [allOutTxs.length, outMineOnly, outHistorySearch]);
  useEffect(() => { setReturnHistoryPage(1); }, [allReturnTxs.length]);

  const recentOutTxs = useMemo(
    () => filteredOutTxs.slice((outHistoryPage - 1) * HISTORY_PAGE_SIZE, outHistoryPage * HISTORY_PAGE_SIZE),
    [filteredOutTxs, outHistoryPage]
  );

  const recentReturnTxs = useMemo(
    () => allReturnTxs.slice((returnHistoryPage - 1) * HISTORY_PAGE_SIZE, returnHistoryPage * HISTORY_PAGE_SIZE),
    [allReturnTxs, returnHistoryPage]
  );

  const { favoriteCodes, isFavorite, toggleFavorite } = useFavoriteItems(notify);
  const favoriteItems = useMemo(() => {
    return favoriteCodes
      .map((code) => items.find((i) => String(i.code).trim() === code))
      .filter(Boolean);
  }, [favoriteCodes, items]);

  const selectFavoriteItem = (item) => {
    setFound(item);
    setScan("");
    notify(`자재 선택됨: ${item.name}`, "ok");
    scrollToInfoCard();
  };

  const findItemByCode = (rawCode) => {
  if (!rawCode) return null;
  const cleanScan = String(rawCode).replace(/[\r\n\t]+/g, "").trim().toLowerCase();
  const alphaNumScan = cleanScan.replace(/[^a-z0-9]/g, "");
  if (!cleanScan) return null;

  const getCode = (i) => String(i.code || i.Code || i.자재코드 || i.item_code || "")
    .replace(/[\r\n\t]+/g, "").trim().toLowerCase();
  const getName = (i) => String(i.name || i.Name || i.품명 || "")
    .replace(/[\r\n\t]+/g, "").trim().toLowerCase();

  // 1순위: 코드 완전일치
  let hit = items.find((i) => getCode(i) === cleanScan);
  if (hit) return hit;

  // 2순위: 특수문자 제거 후 완전일치
  hit = items.find((i) => {
    const a = getCode(i).replace(/[^a-z0-9]/g, "");
    return a && a === alphaNumScan;
  });
  if (hit) return hit;

  // 3순위: 품명 완전일치
  hit = items.find((i) => getName(i) === cleanScan);
  if (hit) return hit;
// 품목번호 완전일치
  hit = items.find((i) => String(i.item_no || "").trim().toLowerCase() === cleanScan);
  if (hit) return hit;
  // 4순위(최후 수단): 포함 관계 - 완전일치가 하나도 없을 때만 사용
  hit = items.find((i) => {
    const code = getCode(i);
    return code && (cleanScan.includes(code) || code.includes(cleanScan));
  });
  return hit || null;
};

  const doScan = (val) => {
    const codeVal = val ?? scan;
    const hit = findItemByCode(codeVal);
    if (hit) { setFound(hit); notify(`자재 선택됨: ${hit.name}`, "ok"); scrollToInfoCard(); }
    else { setFound(null); notify(`등록되지 않은 자재입니다. (인식값: ${String(codeVal).trim()})`, "err"); }
  };

  const startCamera = async (mode) => {
    if (!window.Html5Qrcode) {
      notify("카메라 모듈을 로딩 중입니다. 잠시 후 다시 시도해주세요.", "err");
      return;
    }
    setTxMode(mode);
    setIsScanning(true);
  };

  useEffect(() => {
    if (isScanning && window.Html5Qrcode) {
      const html5QrCode = new window.Html5Qrcode("reader");
      qrScannerRef.current = html5QrCode;

      html5QrCode.start(
        { facingMode: "environment" },
        {
          fps: 15,
          qrbox: (viewfinderWidth, viewfinderHeight) => {
            const minEdge = Math.min(viewfinderWidth, viewfinderHeight);
            const qrboxSize = Math.max(220, Math.min(340, Math.floor(minEdge * 0.75)));
            return { width: qrboxSize, height: qrboxSize };
          }
        },
        (decodedText) => {
          const hit = findItemByCode(decodedText);
          if (hit) {
            setFound(hit);
            notify(`스캔 성공: ${hit.name}`, "ok");
            html5QrCode.stop().catch(() => {});
            setIsScanning(false);
            scrollToInfoCard();
          } else {
            notify(`미등록 자재 코드: ${decodedText.replace(/[\r\n]+/g, "").trim()}`, "err");
          }
        },
        () => {}
      ).catch(() => {
        notify("카메라 접근 권한이 없거나 지원되지 않습니다.", "err");
        setIsScanning(false);
      });
    }

    return () => {
      if (qrScannerRef.current && qrScannerRef.current.isScanning) {
        qrScannerRef.current.stop().catch(() => {});
      }
    };
  }, [isScanning, items]);

  const stopCamera = () => {
    if (qrScannerRef.current && qrScannerRef.current.isScanning) {
      qrScannerRef.current.stop().then(() => setIsScanning(false)).catch(() => setIsScanning(false));
    } else {
      setIsScanning(false);
    }
  };

  /* ---------- 출고 확정 (기존 로직 그대로) ---------- */
    const submit = async (outKind = "정발주") => {
    if (outSubmitting) return;
    if (!found || !qty || Number(qty) <= 0) { notify("자재를 스캔하고 수량을 입력해주세요.", "err"); return; }
    if (Number(qty) > found.stock) { notify("현재고보다 많은 수량은 출고할 수 없습니다.", "err"); return; }
    if (!String(shipNo).trim() || !String(project).trim() || !String(worker).trim()) {
    notify("호선, 프로젝트, 불출자를 모두 입력해주세요.", "err");
    return;
  }
        const confirmMsg =
      `다음 내용으로 출고하시겠습니까?\n\n` +
      `구분: ${outKind}\n` +
      `자재: ${found.name}\n` +
      `수량: ${qty}${found.unit}\n` +
      `호선: ${shipNo || "미입력"}\n` +
      `프로젝트: ${project}\n` +
      `불출자: ${worker}`;
    if (!window.confirm(confirmMsg)) return;

    setOutSubmitting(true);
    try {
      const nextItems = items.map((i) => String(i.code).replace(/[\r\n]+/g, "").trim() === String(found.code).replace(/[\r\n]+/g, "").trim() ? { ...i, stock: i.stock - Number(qty) } : i);

            const tx = {
        id: uid("OUT"),
        type: "out",
        itemCode: found.code,
        itemName: found.name,
        unit: found.unit,
        qty: Number(qty),
        shipNo: shipNo || "미입력",
        project: project,
        worker: worker,
        reason: `${OUT_KIND_MARKER}${outKind}`,
        at: nowStr(),
        deleted: false,
      };

      if (supabase) {
        await applyStockTransactionsAtomic([{ code: found.code, delta: -Number(qty), tx }]);
        try {
          await reloadItems();
          await reloadTxs();
        } catch (reloadErr) {
          console.error("출고 후 새로고침 실패(잠시 후 자동으로 갱신됩니다):", reloadErr);
        }
      } else {
        await saveItems(nextItems);
        await saveTxs([...txs, tx]);
      }
            const remain = found.stock - Number(qty);
      notify(`${found.name} ${qty}${found.unit} 출고 완료 · 잔여 ${remain}${found.unit}`, remain < found.safety ? "info" : "ok");

      // 이 기기에서 내가 등록한 출고건의 ID만 로컬에 기록합니다.
      // 실제 데이터와 원복 결과는 기존처럼 Supabase의 공유 transactions를 사용합니다.
      rememberMyOutTxId(tx.id);
      addOutLocalHistory("ship", shipNo);
      addOutLocalHistory("project", project);
      addOutLocalHistory("worker", worker);

      setQty("");
      setShipNo("");
      setProject("");
      setWorker("");
      setFound(null);
      setScan("");
    } finally {
      setOutSubmitting(false);
    }
  };

  /* ---------- 반납 확정 (신규) ---------- */
  const submitReturn = async () => {
    if (returnSubmitting) return;
    if (!found || !returnQty || Number(returnQty) <= 0) { notify("자재를 스캔하고 반납 수량을 입력해주세요.", "err"); return; }
    if (!returnWorker.trim()) { notify("반납자를 입력해주세요.", "err"); return; }

    setReturnSubmitting(true);
    try {
      const qtyNum = Number(returnQty);
      const nextItems = items.map((i) =>
        String(i.code).replace(/[\r\n]+/g, "").trim() === String(found.code).replace(/[\r\n]+/g, "").trim()
          ? { ...i, stock: (Number(i.stock) || 0) + qtyNum }
          : i
      );

      const tx = {
        id: uid("RET"),
        type: "return",
        itemCode: found.code,
        itemName: found.name,
        unit: found.unit,
        qty: qtyNum,
        shipNo: returnShipNo || "",
        project: returnProject || "",
        reason: returnReason,
        worker: returnWorker.trim(),
        note: returnNote.trim(),
        linkedOutTxId: null,
        at: nowStr(),
        deleted: false,
      };

      if (supabase) {
        await applyStockTransactionsAtomic([{ code: found.code, delta: qtyNum, tx }]);
        try {
          await reloadItems();
          await reloadTxs();
        } catch (reloadErr) {
          console.error("반납 후 새로고침 실패(잠시 후 자동으로 갱신됩니다):", reloadErr);
        }
      } else {
        await saveItems(nextItems);
        await saveTxs([...txs, tx]);
      }

      notify(`${found.name} ${qtyNum}${found.unit} 반납 완료 · 재고 반영`, "ok");

      // 최근기록 모드에서 다음에 자동완성으로 쓰이도록 저장
      addOutLocalHistory("ship", returnShipNo);
      addOutLocalHistory("project", returnProject);
      addOutLocalHistory("worker", returnWorker);

      setReturnQty("");
      setReturnReason(RETURN_REASONS[0]);
      setReturnWorker("");
      setReturnNote("");
      setReturnShipNo("");
      setReturnProject("");
      setFound(null);
      setScan("");
    } finally {
      setReturnSubmitting(false);
    }
  };

  const cancelOutTx = async (targetTx) => {
    if (isReversedOutTx(targetTx)) {
      notify("이미 원복 처리된 불출 이력입니다.", "info");
      return;
    }

    if (!window.confirm(
      `[${targetTx.itemName}] ${targetTx.qty}${targetTx.unit} 불출을 원복하시겠습니까?\n\n재고는 복구되고, 기존 불출 기록은 삭제되지 않습니다.`
    )) {
      return;
    }

    try {
      const marker = `MRO_REVERSED_OUT:${String(targetTx.id)}`;
      const nextReason = String(targetTx.reason || "").includes(marker)
        ? targetTx.reason
        : `${String(targetTx.reason || "").trim()}${String(targetTx.reason || "").trim() ? " | " : ""}${marker}`;

      const nextItems = items.map((i) =>
        String(i.code).replace(/[\r\n]+/g, "").trim() === String(targetTx.itemCode).replace(/[\r\n]+/g, "").trim()
          ? { ...i, stock: Number(i.stock) + Number(targetTx.qty) }
          : i
      );

      const nextTxs = txs.map((t) => (t.id === targetTx.id ? { ...t, reason: nextReason } : t));

      if (supabase) {
        const reverseTx = { ...targetTx, reason: nextReason };
        await applyStockTransactionsAtomic([{ code: targetTx.itemCode, delta: Number(targetTx.qty), txUpdate: reverseTx }]);
        try {
          await reloadItems();
          await reloadTxs();
        } catch (reloadErr) {
          console.error("원복 후 새로고침 실패(잠시 후 자동으로 갱신됩니다):", reloadErr);
        }
      } else {
        await saveItems(nextItems);
        await saveTxs(nextTxs);
      }

      notify(
        `출고가 원복되었습니다. 재고 ${targetTx.qty}${targetTx.unit}가 복원되었으며 원복완료로 처리되었습니다.`,
        "info"
      );
    } catch (e) {
      console.error("원복 처리 오류:", e);
      notify("이력 원복 중 오류가 발생했습니다.", "err");
    }
  };

  const deleteHistory = async (targetTx) => {
    if (!window.confirm(
      `[${targetTx.itemName}] 출고 이력을 목록에서 삭제하시겠습니까?\n\nDB 기록은 보존되며 재고에는 영향이 없습니다.`
    )) {
      return;
    }

    try {
      if (supabase) {
        const { error } = await supabase
          .from("transactions")
          .update({ deleted: true })
          .eq("id", targetTx.id);

        if (error) {
          console.error("출고 이력 삭제 오류:", error);
          notify("삭제 처리에 실패했습니다.", "err");
          return;
        }
      }

      const nextTxs = txs.filter((t) => t.id !== targetTx.id);
      await saveTxs(nextTxs);
      notify("출고 이력이 목록에서 삭제되었습니다. DB 기록과 재고는 유지됩니다.", "info");
    } catch (e) {
      console.error("Soft Delete 오류:", e);
      notify("삭제 처리 중 오류가 발생했습니다.", "err");
    }
  };

  /* ---------- 반납 취소 (신규) ---------- */
  const cancelReturnTx = async (targetTx) => {
    if (!window.confirm(
      `[${targetTx.itemName}] ${targetTx.qty}${targetTx.unit} 반납 내역을 취소하시겠습니까? (재고에서 다시 차감됩니다)`
    )) return;

    try {
      const nextItems = items.map((i) =>
        String(i.code).replace(/[\r\n]+/g, "").trim() === String(targetTx.itemCode).replace(/[\r\n]+/g, "").trim()
          ? { ...i, stock: Math.max(0, Number(i.stock) - Number(targetTx.qty)) }
          : i
      );
      const nextTxs = txs.filter((t) => t.id !== targetTx.id);

      if (supabase) {
        await applyStockTransactionsAtomic([{ code: targetTx.itemCode, delta: -Number(targetTx.qty), txDeleteId: targetTx.id }]);
        try {
          await reloadItems();
          await reloadTxs();
        } catch (reloadErr) {
          console.error("반납취소 후 새로고침 실패:", reloadErr);
        }
      } else {
        await saveItems(nextItems);
        await saveTxs(nextTxs);
      }
      notify(`반납이 취소되어 재고 ${targetTx.qty}${targetTx.unit}가 다시 차감되었습니다.`, "info");
    } catch (e) {
      console.error("반납 취소 오류:", e);
      notify("반납 취소 중 오류가 발생했습니다.", "err");
    }
  };
    /* ---------- 소모자재 출고 (불출자 + 수량만) ---------- */
  const isConsumableFound = !!found && getMaterialType(found.code) === "consumable";
  const canSubmitCons =
    !consSubmitting &&
    Number(consQty) > 0 &&
    Number(consQty) <= Number(found?.stock ?? 0) &&
    !!consWorker.trim();

  const submitConsumable = async () => {
    if (consSubmitting || !found) return;
    const qtyNum = Number(consQty);
    if (!qtyNum || qtyNum <= 0) { notify("출고 수량을 입력해주세요.", "err"); return; }
    if (qtyNum > Number(found.stock)) { notify("현재고보다 많은 수량은 출고할 수 없습니다.", "err"); return; }
    if (!consWorker.trim()) { notify("불출자를 입력해주세요.", "err"); return; }

    const msg =
      `다음 내용으로 소모자재를 출고하시겠습니까?\n\n` +
      `자재: ${found.name}\n수량: ${qtyNum}${found.unit}\n불출자: ${consWorker.trim()}`;
    if (!window.confirm(msg)) return;

    setConsSubmitting(true);
    try {
      const tx = {
        id: uid("OUT"),
        type: "out",
        itemCode: found.code,
        itemName: found.name,
        unit: found.unit,
        qty: qtyNum,
        shipNo: "소모자재",
        project: "",
        process: "소모자재 출고",
        worker: consWorker.trim(),
        at: nowStr(),
        deleted: false,
      };

      if (supabase) {
        await applyStockTransactionsAtomic([{ code: found.code, delta: -qtyNum, tx }]);
        try {
          await reloadItems?.();
          await reloadTxs?.();
        } catch (reloadErr) {
          console.error("소모자재 출고 후 새로고침 실패:", reloadErr);
        }
      } else {
        const nextItems = items.map((i) =>
          String(i.code).trim() === String(found.code).trim() ? { ...i, stock: Number(i.stock) - qtyNum } : i
        );
        await saveItems(nextItems);
        await saveTxs([...txs, tx]);
      }

      rememberMyOutTxId(tx.id);
      const remain = Number(found.stock) - qtyNum;
      notify(`${found.name} ${qtyNum}${found.unit} 출고 완료 · 잔여 ${remain}${found.unit}`, remain < Number(found.safety) ? "info" : "ok");

      setConsQty("");
      setFound(null);
      setScan("");
    } catch (e) {
      console.error(e);
      notify(`소모자재 출고 실패: ${e?.message || e}`, "err");
    } finally {
      setConsSubmitting(false);
    }
  };
// 불출정보 1~4번(호선·프로젝트·불출수량·불출자) 모두 입력되었는지
const isOutFormComplete =
  !!String(shipNo).trim() &&
  !!String(project).trim() &&
  Number(qty) > 0 &&
  Number(qty) <= Number(found?.stock ?? 0) &&
  !!String(worker).trim();

const canSubmitOut = !outSubmitting && isOutFormComplete && !found?.blocked;
  const modeChipStyle = (active, color) => ({
    flex: 1,
    padding: "9px 12px",
    borderRadius: 8,
    cursor: "pointer",
    border: `1px solid ${active ? color : "#274460"}`,
    background: active ? `${color}1f` : "#0B1C2C",
    color: active ? color : "#7F97AC",
    fontFamily: "'IBM Plex Mono', monospace",
    fontWeight: 700,
    fontSize: 13,
  });

  return (
    <div className={isXmasEvent() ? "xmas-theme" : ""}>
      {isXmasEvent() && (
        <>
          <div className="xmas-snow" aria-hidden="true" />
          <div className="xmas-banner">
            <span style={{ fontSize: 32, lineHeight: 1 }}>🎄</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>출고 / 반납</b>
              <small>Merry Christmas 🎅 올 한 해도 수고 많으셨어요</small>
            </div>
            <span style={{ fontSize: 26, lineHeight: 1 }}>🎁</span>
          </div>
        </>
      )}
      <Header title="출고 / 반납 (QR·바코드 스캔)" subtitle="스캔으로 빠르게 불출 또는 반납 처리" />
            {txMode === "out" && found && getMaterialType(found.code) === "consumable" && (
        <StockIssueModal
          item={items.find((i) => String(i.code).trim() === String(found.code).trim()) || found}
          outFormSettings={outFormSettings}
          notify={notify}
          reloadItems={reloadItems}
          reloadTxs={reloadTxs}
          urgentRequests={urgentRequests}
          addUrgentRequest={addUrgentRequest}
          onClose={() => { setFound(null); setScan(""); }}
        />
      )}
      <div className="outform-grid">
         <input type="file" accept="image/*" capture="environment" ref={foundCameraInputRef} style={{ display: "none" }} onChange={handleFoundImageSelected} />
        <input type="file" accept="image/*" ref={foundGalleryInputRef} style={{ display: "none" }} onChange={handleFoundImageSelected} />
        <div className="outform-main-col">
        <Card neon={txMode === "out" ? "#F5A623" : "#22D3EE"} className="out-section-card" style={{ padding: 22 }}>
          <SectionLabel>1. 자재 QR / 바코드 스캔</SectionLabel>

          {!isScanning ? (
            isMobileView ? (
              <div style={{
                position: "relative",
                border: "2px dashed #274460", borderRadius: 10, padding: "22px 16px",
                textAlign: "center", marginBottom: 16, background: "#0B1C2C",
              }}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={txMode === "return"}
                  onClick={() => setTxMode(txMode === "out" ? "return" : "out")}
                  style={{
                    position: "absolute", top: 12, right: 12, display: "flex", alignItems: "center", gap: 6,
                    background: "none", border: "none", padding: 0, cursor: "pointer",
                  }}
                >
                  <span style={{
                    fontSize: 10.5, fontFamily: "'IBM Plex Mono', monospace", fontWeight: 700,
                    color: txMode === "out" ? "#F5A623" : "#22D3EE",
                  }}>
                    {txMode === "out" ? "출고" : "반납"}
                  </span>
                  <span style={{
                    position: "relative", width: 40, height: 22, borderRadius: 999, flexShrink: 0,
                    border: "1px solid " + (txMode === "return" ? "#22D3EE" : "#F5A623"),
                    background: txMode === "return" ? "#22D3EE33" : "#F5A62333",
                    transition: "background .15s, border-color .15s",
                  }}>
                    <span style={{
                      position: "absolute", top: 1.5, left: txMode === "return" ? 19 : 1.5,
                      width: 17, height: 17, borderRadius: "50%",
                      background: txMode === "return" ? "#22D3EE" : "#F5A623",
                      transition: "left .15s",
                    }} />
                  </span>
                </button>

                <Camera size={36} color="#5E86A3" style={{ marginBottom: 8, marginTop: 18 }} />
                <div style={{ fontSize: 13, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginBottom: 14 }}>
                  버튼을 누르면 스마트폰 카메라가 실행됩니다
                </div>

                <Btn
                  onClick={() => startCamera(txMode)}
                  style={{
                    width: "100%", marginBottom: 16,
                    background: txMode === "out" ? "#F5A623" : "#22D3EE",
                    border: `1px solid ${txMode === "out" ? "#F5A623" : "#22D3EE"}`,
                    color: "#0A1622",
                  }}
                >
                  <Camera size={18} />{txMode === "out" ? "출고 스캔" : "반납 스캔"}
                </Btn>

                <div style={{ borderTop: "1px solid #1F3B54", paddingTop: 14, marginTop: 10 }}>
                  <button
                    type="button"
                    onClick={() => setShowManualInput((s) => !s)}
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%",
                      background: "none", border: "none", padding: 0, cursor: "pointer",
                      fontSize: 11.5, color: "#5E86A3", fontFamily: "'IBM Plex Mono', monospace",
                    }}
                  >
                    <span>코드 수동 입력 (선택)</span>
                    <span style={{ fontSize: 10 }}>{showManualInput ? "▲ 접기" : "▼ 펼치기"}</span>
                  </button>

                  {showManualInput && (
                    <div style={{ marginTop: 10 }}>
                      <div style={{ fontSize: 11.5, color: "#5E86A3", marginBottom: 8 }}>
                        코드 수동 입력 ({txMode === "out" ? "출고" : "반납"} 대상)
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input
                          style={{ ...inputStyle, flex: 1 }}
                          value={scan}
                          onChange={(e) => setScan(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && doScan()}
                          placeholder="예: 2-BOLT-HEX10-206"
                        />
                        <Btn onClick={() => doScan()} variant="subtle"><ScanLine size={16} />검색</Btn>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div style={{
                border: "2px dashed #274460", borderRadius: 10, padding: "22px 16px",
                textAlign: "center", marginBottom: 16, background: "#0B1C2C",
              }}>
                <Camera size={36} color="#5E86A3" style={{ marginBottom: 8 }} />
                <div style={{ fontSize: 13, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginBottom: 14 }}>
                  버튼을 누르면 스마트폰 카메라가 실행됩니다
                </div>

                <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                  <Btn onClick={() => startCamera("out")} style={{ flex: 1 }}>
                    <Camera size={18} />출고 스캔
                  </Btn>
                  <Btn
                    onClick={() => startCamera("return")}
                    style={{ flex: 1, background: "#22D3EE", border: "1px solid #22D3EE", color: "#0A1622" }}
                  >
                    <RotateCcw size={18} />반납 스캔
                  </Btn>
                </div>

                <div style={{ borderTop: "1px solid #1F3B54", paddingTop: 14, marginTop: 10 }}>
                  <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                    <button type="button" onClick={() => setTxMode("out")} style={modeChipStyle(txMode === "out", "#F5A623")}>출고</button>
                    <button type="button" onClick={() => setTxMode("return")} style={modeChipStyle(txMode === "return", "#22D3EE")}>반납</button>
                  </div>
                  <div style={{ fontSize: 11.5, color: "#5E86A3", marginBottom: 8 }}>
                    또는 코드 수동 입력 ({txMode === "out" ? "출고" : "반납"} 대상)
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      style={{ ...inputStyle, flex: 1 }}
                      value={scan}
                      onChange={(e) => setScan(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && doScan()}
                      placeholder="예: 2-BOLT-HEX10-206"
                    />
                    <Btn onClick={() => doScan()} variant="subtle"><ScanLine size={16} />검색</Btn>
                  </div>
                </div>
              </div>
            )
          ) : (
            <div style={{ padding: 10, background: "#0B1C2C", borderRadius: 10, textAlign: "center" }}>
              <div style={{
                fontSize: 12.5, fontWeight: 700, marginBottom: 8,
                color: txMode === "out" ? "#F5A623" : "#22D3EE",
              }}>
                {txMode === "out" ? "🔶 출고 스캔 중" : "🔷 반납 스캔 중"}
              </div>
              <div id="reader" style={{ width: "100%", height: 350, background: "#000", borderRadius: 8, overflow: "hidden" }} />
              <div style={{ fontSize: 11.5, color: "#5E86A3", marginTop: 10 }}>
                주변에 QR코드가 여러 개 있다면, 인식하려는 코드 하나만 사각 박스 안에 딱 맞춰주세요.
              </div>
              <Btn onClick={stopCamera} variant="ghost" style={{ marginTop: 12, width: "100%" }}>
                카메라 끄기
              </Btn>
            </div>
          )}
        </Card>

        <div className="out-section-divider" />

        {favoriteItems.length > 0 && (
          <div className="out-favorite-bar" style={{
            display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
            padding: "10px 14px", background: "#0F2233", border: "1px solid #1F3B54",
            borderRadius: 10,
          }}>
            <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "#5E86A3", flexShrink: 0 }}>
              <Star size={13} color="#F5A623" fill="#F5A623" />즐겨찾기
            </span>
            {favoriteItems.map((item) => {
              const isActive = found && String(found.code).trim() === String(item.code).trim();
              return (
                <button
                  key={item.code}
                  type="button"
                  onClick={() => selectFavoriteItem(item)}
                  style={{
                    display: "flex", alignItems: "center", gap: 6,
                    padding: "5px 11px 5px 5px",
                    borderRadius: 999,
                    border: isActive ? "1px solid #38BDF8" : "1px solid #274460",
                    background: isActive ? "rgba(56,189,248,0.15)" : "transparent",
                    color: isActive ? "#38BDF8" : "#A9BBCC",
                    fontSize: 11.5,
                    fontFamily: "IBM Plex Mono",
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {item.image_url ? (
                    <img
                      src={item.image_url}
                      alt=""
                      style={{ width: 22, height: 22, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }}
                    />
                  ) : (
                    <span style={{
                      width: 22, height: 22, borderRadius: "50%", flexShrink: 0,
                      background: "#152C42", display: "flex", alignItems: "center", justifyContent: "center",
                    }}>
                      <ImageIcon size={12} color="#3E5975" />
                    </span>
                  )}
                  {item.name}
                </button>
              );
            })}
          </div>
        )}

        {favoriteItems.length > 0 && <div className="out-section-divider" />}

                <Card ref={infoCardRef} neon={txMode === "out" ? "#F5A623" : "#22D3EE"} className="out-form-card out-section-card">
          <SectionLabel>{txMode === "out" ? "2. 불출 정보 입력" : "2. 반납 정보 입력"}</SectionLabel>
          {!found || (txMode === "out" && getMaterialType(found.code) === "consumable") ? (
            <EmptyState icon={ScanLine} text="먼저 자재를 스캔하거나 선택해주세요." color="#5E86A3" />
          ) : (
            <div className="out-info-stack">
              <div className="out-info-card">
                <div className="out-found-summary">
                  <div className="out-found-product">
                    <button
                      type="button"
                      onClick={triggerFoundPhotoUpload}
                      disabled={uploadingFoundImage}
                      title="클릭하여 사진 등록/변경"
                      style={{
                        padding: 0, border: "none", background: "none", cursor: uploadingFoundImage ? "wait" : "pointer",
                        position: "relative", flexShrink: 0,
                      }}
                    >
                      {found.image_url ? (
                        <img src={found.image_url} alt={found.name} className="out-found-image" />
                      ) : (
                        <div className="out-found-image out-found-image-empty"><Led status={statusOf(found)} size={12} /></div>
                      )}
                      <span style={{
                        position: "absolute", bottom: -4, right: -4, width: 20, height: 20, borderRadius: "50%",
                        background: "#F5A623", border: "2px solid #0B1C2C", display: "flex", alignItems: "center", justifyContent: "center",
                      }}>
                        <Camera size={11} color="#0A1622" />
                      </span>
                    </button>
                    <div className="out-found-details">
                      <div className="out-found-name">{found.name}</div>
                      <div className="out-found-code">코드: {found.code}</div>
                      <div className="out-found-spec">규격/사양: {found.spec || "-"}</div>
                      {found.manufacturer && (
                        <div className="out-found-manufacturer">제조사: {found.manufacturer}</div>
                      )}
                    </div>
                  </div>
                  <div className="out-found-stock">
                    <div style={{ fontSize: 16, fontWeight: 700, color: found.stock > 0 ? "#35D08C" : "#EF5350" }}>
                      {found.stock} <span style={{ fontSize: 12 }}>{found.unit}</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: "#5E86A3" }}>현재고</div>
                  </div>
                </div>

                <div className="out-info-divider out-info-actions-row">
                  {txMode === "out" && (
                    <UrgentRequestButton item={found} requests={urgentRequests} addRequest={addUrgentRequest} notify={notify} size="small" />
                  )}
                  <button
                    type="button"
                    onClick={() => toggleFavorite(found.code)}
                    aria-label="즐겨찾기 토글"
                    style={{
                      flexShrink: 0, background: "none", border: "none", cursor: "pointer",
                      padding: 4, display: "flex", alignItems: "center", justifyContent: "center",
                    }}
                  >
                    <Star
                      size={20}
                      color={isFavorite(found.code) ? "#F5A623" : "#3E5975"}
                      fill={isFavorite(found.code) ? "#F5A623" : "none"}
                    />
                  </button>
                </div>

                {(txMode === "return" || !isConsumableFound) && (
                  <div className="out-info-divider out-mode-toggle-row">
                    <div>
                      <div className="out-mode-toggle-title" style={{ color: outInputMode === "local" ? "#38BDF8" : "#F5A623" }}>
                        {outInputMode === "local" ? "최근기록 (이 기기 전용)" : "저장목록 선택 모드"}
                      </div>
                      <div className="out-mode-toggle-desc">
                        {outInputMode === "local" ? "직접 입력했던 값이 자동완성으로 남습니다" : "등록된 목록에서만 선택 가능합니다"}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={outInputMode === "local"}
                      onClick={() => setOutInputMode(outInputMode === "shared" ? "local" : "shared")}
                      style={{
                        position: "relative", width: 46, height: 26, borderRadius: 999, flexShrink: 0,
                        border: "1px solid " + (outInputMode === "local" ? "#38BDF8" : "#F5A623"),
                        background: outInputMode === "local" ? "#38BDF833" : "#F5A62333",
                        cursor: "pointer", transition: "background .15s, border-color .15s",
                      }}
                    >
                      <span style={{
                        position: "absolute", top: 2, left: outInputMode === "local" ? 22 : 2,
                        width: 20, height: 20, borderRadius: "50%",
                        background: outInputMode === "local" ? "#38BDF8" : "#F5A623",
                        transition: "left .15s",
                      }} />
                    </button>
                  </div>
                )}
              </div>

              {txMode === "out" && found?.blocked && (
                <div style={{ padding: "10px 12px", borderRadius: 8, background: "#EF535018", border: "1px solid #EF535088", color: "#FF8A80", fontSize: 13, fontWeight: 700, lineHeight: 1.5 }}>
                  🚫 사용금지 품목입니다. 자재마스터에서 사용금지를 해제하기 전에는 불출할 수 없습니다.
                </div>
              )}
              {txMode === "out" && isConsumableFound ? (
                <>
                  <div style={{ padding: "8px 10px", borderRadius: 8, background: "#FBBF2412", border: "1px solid #FBBF2455", color: "#FDE68A", fontSize: 12, lineHeight: 1.5 }}>
                    ⚡ 소모자재입니다. 불출자와 수량만 입력하면 됩니다.
                  </div>

                  <div className="out-field-grid">
                    <Field label="불출자">
                      <StrictAutocompleteInput
                        value={consWorker}
                        onChange={setConsWorker}
                        options={workerOptions}
                        placeholder="불출자 검색 후 선택"
                      />
                    </Field>
                    <Field label={`출고 수량 (${found.unit})`}>
                      <input
                        style={{ ...inputStyle, fontWeight: "bold", color: "#FBBF24" }}
                        type="number" min="1" max={found.stock} value={consQty}
                        onChange={(e) => setConsQty(e.target.value)} placeholder="수량 입력"
                      />
                    </Field>
                  </div>

                  <Btn
                    onClick={submitConsumable}
                    disabled={!canSubmitCons}
                    style={{
                      marginTop: 4, width: "100%",
                      background: canSubmitCons ? "#FBBF24" : "#1F3B54",
                      border: `1px solid ${canSubmitCons ? "#FBBF24" : "#1F3B54"}`,
                      color: canSubmitCons ? "#0A1622" : "#5E86A3",
                      fontWeight: "bold", fontSize: 14,
                    }}
                  >
                    <ArrowUpFromLine size={17} />{consSubmitting ? "처리 중..." : "소모자재 출고"}
                  </Btn>
                </>
              ) : txMode === "out" ? (
                <>
                  <div className="out-field-grid">
                    <Field label="1. 호선">
                      {outInputMode === "shared" ? (
                        <StrictAutocompleteInput
                          value={shipNo}
                          onChange={setShipNo}
                          options={shipOptions}
                          placeholder="호선 검색 후 목록에서 선택"
                        />
                      ) : (
                        <AutocompleteInput
                          value={shipNo}
                          onChange={setShipNo}
                          options={outLocalHistory.ship}
                          placeholder="호선 입력 (최근 기록에서 선택 가능)"
                        />
                      )}
                    </Field>
                    <Field label="2. 프로젝트">
                      {outInputMode === "shared" ? (
                        <StrictAutocompleteInput
                          value={project}
                          onChange={setProject}
                          options={projectOptions}
                          placeholder="프로젝트 검색 후 선택"
                        />
                      ) : (
                        <AutocompleteInput
                          value={project}
                          onChange={setProject}
                          options={outLocalHistory.project}
                          placeholder="프로젝트 입력 (최근 기록에서 선택 가능)"
                        />
                      )}
                    </Field>
                  </div>

                  <div className="out-field-grid">
                    <Field label={`3. 불출수량 (${found.unit})`}>
                      <input
                        style={{ ...inputStyle, fontWeight: "bold", color: "#F5A623" }}
                        type="number" min="1" max={found.stock} value={qty}
                        onChange={(e) => setQty(e.target.value)} placeholder="수량 입력"
                      />
                    </Field>
                    <Field label="4. 불출자">
                      {outInputMode === "shared" ? (
                        <StrictAutocompleteInput
                          value={worker}
                          onChange={setWorker}
                          options={workerOptions}
                          placeholder="불출자 검색 후 선택"
                        />
                      ) : (
                        <AutocompleteInput
                          value={worker}
                          onChange={setWorker}
                          options={outLocalHistory.worker}
                          placeholder="불출자 입력 (최근 기록에서 선택 가능)"
                        />
                      )}
                    </Field>
                  </div>

                  <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                    <Btn
                      onClick={() => submit("정발주")}
                      disabled={!canSubmitOut}
                      style={{
                        flex: 1,
                        background: canSubmitOut ? "#F5A623" : "#1F3B54",
                        color: canSubmitOut ? "#0A1622" : "#5E86A3",
                        fontWeight: "bold", fontSize: 14,
                      }}
                    >
                      <ArrowUpFromLine size={17} />{outSubmitting ? "처리 중..." : "정발주 출고"}
                    </Btn>
                    <Btn
                      onClick={() => submit("추가건")}
                      disabled={!canSubmitOut}
                      style={{
                        flex: 1,
                        background: canSubmitOut ? "#38BDF8" : "#1F3B54",
                        border: `1px solid ${canSubmitOut ? "#38BDF8" : "#1F3B54"}`,
                        color: canSubmitOut ? "#0A1622" : "#5E86A3",
                        fontWeight: "bold", fontSize: 14,
                      }}
                    >
                      <ArrowUpFromLine size={17} />{outSubmitting ? "처리 중..." : "추가건 출고"}
                    </Btn>
                  </div>
                </>
              ) : (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <Field label="호선 (선택)">
                      {outInputMode === "shared" ? (
                        <StrictAutocompleteInput
                          value={returnShipNo}
                          onChange={setReturnShipNo}
                          options={shipOptions}
                          placeholder="호선 검색 후 목록에서 선택"
                        />
                      ) : (
                        <AutocompleteInput
                          value={returnShipNo}
                          onChange={setReturnShipNo}
                          options={outLocalHistory.ship}
                          placeholder="호선 입력 (최근 기록에서 선택 가능)"
                        />
                      )}
                    </Field>
                    <Field label="프로젝트 (선택)">
                      {outInputMode === "shared" ? (
                        <StrictAutocompleteInput
                          value={returnProject}
                          onChange={setReturnProject}
                          options={projectOptions}
                          placeholder="프로젝트 검색 후 선택"
                        />
                      ) : (
                        <AutocompleteInput
                          value={returnProject}
                          onChange={setReturnProject}
                          options={outLocalHistory.project}
                          placeholder="프로젝트 입력 (최근 기록에서 선택 가능)"
                        />
                      )}
                    </Field>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <Field label="반납 사유">
                      <Select value={returnReason} onChange={(e) => setReturnReason(e.target.value)} options={RETURN_REASONS} />
                    </Field>
                    <Field label={`반납 수량 (${found.unit})`}>
                      <input
                        style={{ ...inputStyle, fontWeight: "bold", color: "#22D3EE" }}
                        type="number" min="1"
                        value={returnQty}
                        onChange={(e) => setReturnQty(e.target.value)}
                        placeholder="수량 입력"
                      />
                    </Field>
                  </div>

                  <Field label="반납자">
                    {outInputMode === "shared" ? (
                      <StrictAutocompleteInput
                        value={returnWorker}
                        onChange={setReturnWorker}
                        options={workerOptions}
                        placeholder="반납자 검색 후 선택"
                      />
                    ) : (
                      <AutocompleteInput
                        value={returnWorker}
                        onChange={setReturnWorker}
                        options={outLocalHistory.worker}
                        placeholder="반납자 입력 (최근 기록에서 선택 가능)"
                      />
                    )}
                  </Field>

                  <Field label="비고 (선택)">
                    <input style={inputStyle} value={returnNote} onChange={(e) => setReturnNote(e.target.value)} placeholder="예: 규격 상이로 미사용" />
                  </Field>

                  <Btn
                    onClick={submitReturn}
                    disabled={returnSubmitting || !returnQty || Number(returnQty) <= 0 || !returnWorker.trim()}
                    style={{
                      marginTop: 8, width: "100%",
                      background: (returnSubmitting || !returnQty || Number(returnQty) <= 0 || !returnWorker.trim()) ? "#1F3B54" : "#22D3EE",
                      color: (returnSubmitting || !returnQty || Number(returnQty) <= 0 || !returnWorker.trim()) ? "#5E86A3" : "#0A1622",
                      fontWeight: "bold", fontSize: 15
                    }}
                  >
                    <RotateCcw size={18} />{returnSubmitting ? "처리 중..." : "반납 확정"}
                  </Btn>
                </>
              )}
            </div>
          )}
        </Card>
        </div>

        <div className="out-section-divider" />

        <Card neon={txMode === "out" ? "#F5A623" : "#22D3EE"} className="out-section-card" style={{ padding: 16 }}>
          <button
            type="button"
            onClick={() => {
              if (window.innerWidth <= 768) setShowHistoryPanel((s) => !s);
            }}
            className="out-history-toggle-btn"
            style={{
              display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%",
              background: "none", border: "none", padding: 0, marginBottom: showHistoryPanel ? 12 : 0,
            }}
          >
            <SectionLabel>
              {txMode === "out"
                ? `전체 출고 이력 (총 ${allOutTxs.length}건)`
                : `전체 반납 이력 (총 ${allReturnTxs.length}건, 잘못 등록 시 취소)`}
            </SectionLabel>
            <span className="out-history-toggle-icon" style={{ fontSize: 11, color: "#5E86A3", fontFamily: "'IBM Plex Mono', monospace", flexShrink: 0, marginLeft: 8 }}>
              {showHistoryPanel ? "▲ 접기" : "▼ 펼치기"}
            </span>
          </button>

          {showHistoryPanel && (txMode === "out" ? (
            allOutTxs.length === 0 ? (
              <EmptyState icon={ScanLine} text="최근 등록된 출고 내역이 없습니다." color="#5E86A3" />
            ) : (
              <>
                <div
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
                    margin: "0 0 12px", padding: "10px 12px",
                    background: "#0B1C2C", border: "1px solid #274460", borderRadius: 8,
                  }}
                >
                  <div>
                    <div style={{ color: "#E7EEF5", fontSize: 12.5, fontWeight: 700, marginBottom: 3 }}>
                      출고이력 목록
                    </div>
                    <div style={{ color: "#5E86A3", fontSize: 10.5, fontFamily: "'IBM Plex Mono', monospace" }}>
                      {outMineOnly ? `내가 등록한 목록 · ${filteredOutTxs.length}건` : `전체 출고 목록 · ${allOutTxs.length}건`}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setOutMineOnly((prev) => !prev);
                      setOutHistoryPage(1);
                    }}
                    aria-pressed={outMineOnly}
                    title={outMineOnly ? "전체 출고 목록 보기" : "내가 등록한 출고 목록 보기"}
                    style={{
                      position: "relative", width: 104, height: 34, flexShrink: 0, borderRadius: 18,
                      border: `1px solid ${outMineOnly ? "#22C55E" : "#31506A"}`,
                      background: outMineOnly ? "#123626" : "#102638",
                      cursor: "pointer", padding: 0, transition: "all .15s",
                    }}
                  >
                    <span style={{
                      position: "absolute", top: 3, left: outMineOnly ? 72 : 3,
                      width: 26, height: 26, borderRadius: "50%",
                      background: outMineOnly ? "#22C55E" : "#5E86A3",
                      transition: "left .15s", boxShadow: outMineOnly ? "0 0 10px #22C55E55" : "none",
                    }} />
                    <span style={{
                      position: "absolute", inset: 0, display: "flex", alignItems: "center",
                      justifyContent: outMineOnly ? "flex-start" : "flex-end", padding: "0 9px",
                      color: outMineOnly ? "#86EFAC" : "#9FB4C7", fontSize: 10.5, fontWeight: 700,
                      fontFamily: "'IBM Plex Mono', monospace", pointerEvents: "none",
                    }}>
                      {outMineOnly ? "내 목록" : "전체"}
                    </span>
                  </button>
                </div>
<div style={{ position: "relative", margin: "0 0 12px" }}>
  <Search
    size={14}
    color="#5E86A3"
    style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }}
  />
  <input
    style={{ ...inputStyle, paddingLeft: 34, paddingRight: outHistorySearch ? 34 : 14, height: 38, fontSize: 13 }}
    placeholder="자재명, 코드, 호선, 프로젝트, 불출자 검색"
    value={outHistorySearch}
    onChange={(e) => setOutHistorySearch(e.target.value)}
  />
  {outHistorySearch && (
    <button
      type="button"
      onClick={() => setOutHistorySearch("")}
      aria-label="검색 지우기"
      style={{
        position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)",
        background: "none", border: "none", cursor: "pointer", padding: 4, display: "flex", color: "#7F97AC",
      }}
    >
      <X size={15} />
    </button>
  )}
</div>
<div style={{ minHeight: isMobileView ? 0 : 620, overflowAnchor: "none" }}>
  {filteredOutTxs.length === 0 ? (
    <EmptyState
      icon={ScanLine}
      text={outHistorySearch.trim()
        ? `"${outHistorySearch.trim()}"에 해당하는 출고 내역이 없습니다.`
        : "내가 등록한 출고 내역이 없습니다."}
      color="#5E86A3"
    />
  ) : (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
      {recentOutTxs.map((t) => (
                    <div
                      key={t.id}
                      style={{
                        background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8,
                        padding: "9px 14px", display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap",
                      }}
                    >
                      <div style={{ flex: "1 1 160px", minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 13.5, color: "#38BDF8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {t.itemName}
                        </div>
                        <div style={{ fontSize: 10.5, color: "#5E86A3", fontFamily: "IBM Plex Mono", marginTop: 1 }}>{t.at}</div>
                      </div>

                      <div style={{ display: "flex", gap: 20, fontSize: 12, flexShrink: 0 }}>
                        <div>
                          <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>수량</span>
                          <span style={{ fontFamily: "IBM Plex Mono", fontWeight: 700, color: "#F5A623" }}>{t.qty} {t.unit}</span>
                        </div>
                        <div>
                          <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>호선</span>
                          <span style={{ color: "#9FB4C7" }}>{t.shipNo || "-"}</span>
                        </div>
                        <div>
                          <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>프로젝트</span>
                          <span style={{ color: "#9FB4C7" }}>{t.project || "-"}</span>
                        </div>
                        <div>
                          <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>불출자</span>
                          <span style={{ color: "#9FB4C7" }}>{t.worker || "-"}</span>
                        </div>
                      </div>

                      <div style={{ display: "flex", gap: 6, flexShrink: 0, marginLeft: "auto" }}>
                        <button
                          onClick={() => cancelOutTx(t)}
                          disabled={isReversedOutTx(t)}
                          style={{
                            background: isReversedOutTx(t) ? "#26352D" : "#123626",
                            border: `1px solid ${isReversedOutTx(t) ? "#607D6B" : "#2ECC71"}`,
                            color: isReversedOutTx(t) ? "#8FA69A" : "#2ECC71",
                            padding: "5px 11px",
                            borderRadius: 6,
                            cursor: isReversedOutTx(t) ? "not-allowed" : "pointer",
                            fontSize: 11.5,
                            fontWeight: 600,
                            opacity: isReversedOutTx(t) ? 0.8 : 1,
                          }}
                        >
                          {isReversedOutTx(t) ? "원복완료" : "원복"}
                        </button>                        
                      </div>
                    </div>
                  ))}
                </div>
                )}
</div>
                {outHistoryTotalPages > 1 && (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10, marginTop: 14 }}>
                    <button
                      type="button"
                      onClick={() => setOutHistoryPage((p) => Math.max(1, p - 1))}
                      disabled={outHistoryPage <= 1}
                      style={{ padding: "7px 12px", borderRadius: 7, border: "1px solid #274460", background: "#0B1C2C", color: outHistoryPage <= 1 ? "#395268" : "#9FB4C7", cursor: outHistoryPage <= 1 ? "default" : "pointer" }}
                    >이전</button>
                    <span style={{ fontSize: 11.5, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>
                      {outHistoryPage} / {outHistoryTotalPages} 페이지
                    </span>
                    <button
                      type="button"
                      onClick={() => setOutHistoryPage((p) => Math.min(outHistoryTotalPages, p + 1))}
                      disabled={outHistoryPage >= outHistoryTotalPages}
                      style={{ padding: "7px 12px", borderRadius: 7, border: "1px solid #274460", background: "#0B1C2C", color: outHistoryPage >= outHistoryTotalPages ? "#395268" : "#9FB4C7", cursor: outHistoryPage >= outHistoryTotalPages ? "default" : "pointer" }}
                    >다음</button>
                  </div>
                )}
              </>
            )
          ) : (
            allReturnTxs.length === 0 ? (
              <EmptyState icon={RotateCcw} text="최근 등록된 반납 내역이 없습니다." color="#5E86A3" />
            ) : (
              <>
                <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
                  {recentReturnTxs.map((t) => (
                    <div
                      key={t.id}
                      style={{
                        background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8,
                        padding: "9px 14px", display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap",
                      }}
                    >
                      <div style={{ flex: "1 1 160px", minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 13.5, color: "#38BDF8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {t.itemName}
                        </div>
                        <div style={{ fontSize: 10.5, color: "#5E86A3", fontFamily: "IBM Plex Mono", marginTop: 1 }}>{t.reason} · {t.at}</div>
                      </div>

                      <div style={{ display: "flex", gap: 20, fontSize: 12, flexShrink: 0 }}>
                        <div>
                          <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>수량</span>
                          <span style={{ fontFamily: "IBM Plex Mono", fontWeight: 700, color: "#22D3EE" }}>{t.qty} {t.unit}</span>
                        </div>
                        <div>
                          <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>호선</span>
                          <span style={{ color: "#9FB4C7" }}>{t.shipNo || "-"}</span>
                        </div>
                        <div>
                          <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>반납자</span>
                          <span style={{ color: "#9FB4C7" }}>{t.worker || "-"}</span>
                        </div>
                      </div>

                      <button
                        onClick={() => cancelReturnTx(t)}
                        style={{ background: "#3A1C1C", border: "1px solid #EF5350", color: "#EF5350", padding: "5px 11px", borderRadius: 6, cursor: "pointer", fontSize: 11.5, fontWeight: 600, marginLeft: "auto", flexShrink: 0 }}
                      >
                        취소
                      </button>
                    </div>
                  ))}
                </div>

                {returnHistoryTotalPages > 1 && (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10, marginTop: 14 }}>
                    <button
                      type="button"
                      onClick={() => setReturnHistoryPage((p) => Math.max(1, p - 1))}
                      disabled={returnHistoryPage <= 1}
                      style={{ padding: "7px 12px", borderRadius: 7, border: "1px solid #274460", background: "#0B1C2C", color: returnHistoryPage <= 1 ? "#395268" : "#9FB4C7", cursor: returnHistoryPage <= 1 ? "default" : "pointer" }}
                    >이전</button>
                    <span style={{ fontSize: 11.5, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>
                      {returnHistoryPage} / {returnHistoryTotalPages} 페이지
                    </span>
                    <button
                      type="button"
                      onClick={() => setReturnHistoryPage((p) => Math.min(returnHistoryTotalPages, p + 1))}
                      disabled={returnHistoryPage >= returnHistoryTotalPages}
                      style={{ padding: "7px 12px", borderRadius: 7, border: "1px solid #274460", background: "#0B1C2C", color: returnHistoryPage >= returnHistoryTotalPages ? "#395268" : "#9FB4C7", cursor: returnHistoryPage >= returnHistoryTotalPages ? "default" : "pointer" }}
                    >다음</button>
                  </div>
                )}
              </>
            )
          ))}
        </Card>
      </div>
    </div>
  );
}

/* ---------------- 자재 반납 ---------------- */
const RETURN_REASONS = ["미사용 잔량", "수량 착오", "자재 상이", "프로젝트 취소/변경", "기타"];


/* ---------------- 호선별 원자재 관리 ---------------- */
function RawMaterialShipManageView({ items, saveItems, txs, saveTxs, notify, supabase, reloadItems, reloadTxs, initialShip = "", onOpenReturn }) {
  const [ship, setShip] = useState(initialShip || "");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState([]);
  const [tagDrafts, setTagDrafts] = useState({});
  const [tagEditorOpen, setTagEditorOpen] = useState({});
  const [activeTag, setActiveTag] = useState("");
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const [inventoryType, setInventoryType] = useState("차용");
  const [inventoryNote, setInventoryNote] = useState("");
  const [inventoryQty, setInventoryQty] = useState({});
  const [inventoryBusy, setInventoryBusy] = useState(false);
  const [inventoryHistoryOpen, setInventoryHistoryOpen] = useState(false);
  const [inventoryReturnOpen, setInventoryReturnOpen] = useState(false);
  const [inventoryReturnTarget, setInventoryReturnTarget] = useState(null);
  const [inventoryReturnQty, setInventoryReturnQty] = useState("");
  const [inventoryReturnNote, setInventoryReturnNote] = useState("");
  const [inventoryReturnBusy, setInventoryReturnBusy] = useState(false);
  const [tagMap, setTagMap] = useState({});
  const [hiddenIds, setHiddenIds] = useState([]);

  const readRowTags = (t) => {
    const raw = String(t?.reason || "");
    const m = raw.match(/MRO_RAW_TAG_META:([^\s|]+)/);
    if (!m) return [];
    try { const v = JSON.parse(decodeURIComponent(m[1])); return Array.isArray(v) ? v : []; } catch { return []; }
  };
  useEffect(() => {
    try {
      const local = JSON.parse(localStorage.getItem("raw_ship_tags_v1") || "{}");
      const dbTags = {};
      (txs || []).forEach(t => { const tags = readRowTags(t); if (tags.length) dbTags[t.id] = tags; });
      setTagMap({ ...local, ...dbTags });
    } catch {}
    try { setHiddenIds(JSON.parse(localStorage.getItem("raw_ship_hidden_v1") || "[]")); } catch {}
  }, [txs]);
  useEffect(() => { if (initialShip) setShip(initialShip); }, [initialShip]);

  const rawInbound = useMemo(() => (txs || []).filter(t =>
    t.type === "in" && isRawMaterial(t.itemCode) && String(t.shipNo || "").trim() && !hiddenIds.includes(t.id)
  ), [txs, hiddenIds]);
  const ships = useMemo(() => Array.from(new Set(rawInbound.map(t => String(t.shipNo).trim()))).sort(), [rawInbound]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rawInbound.filter(t => !ship || String(t.shipNo).trim() === ship)
      .filter(t => {
        const tags = tagMap[t.id] || [];
        const hay = [t.itemName, t.itemCode, t.worker, ...tags].join(" ").toLowerCase();
        return (!q || hay.includes(q)) && (!activeTag || tags.includes(activeTag));
      }).sort((a,b) => String(b.at||"").localeCompare(String(a.at||"")));
  }, [rawInbound, ship, query, tagMap, activeTag]);
  const selectedRows = useMemo(() => rows.filter(t => selected.includes(t.id)), [rows, selected]);
  const actionShip = ship || (selectedRows.length ? String(selectedRows[0].shipNo || "").trim() : "");
  const allTags = useMemo(() => Array.from(new Set(rows.flatMap(t => tagMap[t.id] || []))).sort(), [rows, tagMap]);

  // Supabase transactions 테이블의 기존 reason 컬럼에 인벤토리 전용 부가정보를 보존한다.
  // reload 후에도 유형/메모/원본 인벤토리 ID가 사라지지 않도록 사용.
  const readInventoryMeta = (t) => {
    const raw = String(t?.reason || "");
    const m = raw.match(/MRO_INVENTORY_META:([^\s|]+)/);
    if (!m) return {};
    try { return JSON.parse(decodeURIComponent(m[1])); } catch { return {}; }
  };
  const inventoryReturns = useMemo(() => (txs || [])
    .filter(t => t.type === "inventory_return")
    .map(t => ({ ...t, ...readInventoryMeta(t) })), [txs]);
  const inventoryHistory = useMemo(() => (txs || [])
    .filter(t => t.type === "inventory_out" && isRawMaterial(t.itemCode) && (!actionShip || String(t.shipNo||"").trim() === actionShip))
    .map(base => {
      const t = { ...base, ...readInventoryMeta(base) };
      const returnedQty = inventoryReturns
        .filter(r => String(r.sourceInventoryTxId || "") === String(t.id || ""))
        .reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
      return {...t, returnedQty, remainingQty: Math.max(0, (Number(t.qty) || 0) - returnedQty)};
    })
    .sort((a,b)=>String(b.at||"").localeCompare(String(a.at||""))), [txs, actionShip, inventoryReturns]);
  const toggleAll = () => setSelected(selected.length === rows.length ? [] : rows.map(t => t.id));
  const saveTags = async (next, id, tags) => {
    setTagMap(next);
    localStorage.setItem("raw_ship_tags_v1", JSON.stringify(next));
    if (!id || !supabase) return;
    const source = (txs || []).find(t => String(t.id) === String(id));
    if (!source) return;
    const cleanReason = String(source.reason || "").replace(/\s*\|?\s*MRO_RAW_TAG_META:[^\s|]+/g, "").trim();
    const tagMeta = tags.length ? `MRO_RAW_TAG_META:${encodeURIComponent(JSON.stringify(tags))}` : "";
    const reason = [cleanReason, tagMeta].filter(Boolean).join(" | ");
    const { error } = await supabase.from("transactions").update({ reason }).eq("id", id);
    if (error) throw error;
    if (reloadTxs) await reloadTxs();
  };
  const updateRowTags = async (id, value) => {
    const tags = Array.from(new Set(String(value || "").split(/[\s,]+/).map(x => x.trim().replace(/^#/, "")).filter(Boolean).map(x => "#" + x)));
    const next = { ...tagMap };
    if (tags.length) next[id] = tags; else delete next[id];
    try {
      await saveTags(next, id, tags);
      setTagDrafts(p => { const n = { ...p }; delete n[id]; return n; });
      setTagEditorOpen(p => ({ ...p, [id]: false }));
      notify?.("태그 저장 완료", "ok");
    } catch (e) {
      notify?.(`태그 저장 실패: ${e?.message || e}`, "err");
    }
  };
  const removeSelectedFromManage = () => { if(!selected.length)return; if(!window.confirm("선택 항목을 호선별 관리 화면에서만 삭제할까요?\n실제 재고와 입고 거래기록은 변경되지 않습니다."))return; const next=Array.from(new Set([...hiddenIds,...selected])); setHiddenIds(next); localStorage.setItem("raw_ship_hidden_v1",JSON.stringify(next)); setSelected([]); };
  const downloadExcel = () => { const header=["호선","자재코드","품명","수량","단위","입고일","수령자","태그"]; const csv=[header,...rows.map(t=>[t.shipNo,t.itemCode,t.itemName,t.qty,t.unit,t.at,t.worker,(tagMap[t.id]||[]).join(" ")])].map(r=>r.map(v=>`"${String(v??"").replace(/"/g,'""')}"`).join(",")).join("\n"); const blob=new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8;"}); const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=`원자재_${ship||"전체"}_관리.csv`; a.click(); URL.revokeObjectURL(a.href); };
  const openInventory = () => { if(!selectedRows.length)return notify?.("인벤토리로 이동할 자재를 선택해 주세요.","info"); const q={}; selectedRows.forEach(t=>q[t.id]=Number(t.qty)||0); setInventoryQty(q); setInventoryType("차용"); setInventoryNote(""); setInventoryOpen(true); };
  const moveToInventory = async () => {
    if(!selectedRows.length)return; const ops=[]; const localOps=[];
    const requestedByCode = {};
    for(const t of selectedRows){ const q=Number(inventoryQty[t.id]); if(!q||q<=0)return notify?.(`${t.itemName} 수량을 확인해 주세요.`,"err"); requestedByCode[t.itemCode]=(requestedByCode[t.itemCode]||0)+q; const item=(items||[]).find(i=>String(i.code).trim()===String(t.itemCode).trim()); if(!item)return notify?.(`${t.itemName} 마스터 정보를 찾을 수 없습니다.`,"err"); const invMeta={inventoryType,inventoryNote:inventoryNote.trim(),sourceInboundTxId:t.id}; const tx={id:uid("INV"),type:"inventory_out",itemCode:t.itemCode,itemName:t.itemName,unit:t.unit||item.unit||"EA",qty:q,shipNo:String(t.shipNo||actionShip||"").trim(),project:t.project||"",worker:t.worker||"",inventoryType,inventoryNote:inventoryNote.trim(),sourceInboundTxId:t.id,reason:`MRO_INVENTORY_META:${encodeURIComponent(JSON.stringify(invMeta))}`,at:nowStr(),deleted:false}; ops.push({code:t.itemCode,delta:-q,tx}); localOps.push(tx); }
    for(const [code,total] of Object.entries(requestedByCode)){ const item=(items||[]).find(i=>String(i.code).trim()===String(code).trim()); if((Number(item?.stock)||0)<total)return notify?.(`${item?.name||code} 현재고(${item?.stock||0}${item?.unit||""})보다 많이 인벤토리로 이동할 수 없습니다.`,"err"); }
    if(!window.confirm(`선택 자재 ${selectedRows.length}건을 인벤토리로 이동합니다.\n실제 재고가 즉시 차감됩니다.`))return;
    setInventoryBusy(true); try { if(supabase){ await applyStockTransactionsAtomic(ops); if (reloadItems) await reloadItems(); if (reloadTxs) await reloadTxs(); } else { const delta={}; localOps.forEach(x=>delta[x.itemCode]=(delta[x.itemCode]||0)+Number(x.qty)); await saveItems((items||[]).map(i=>delta[i.code]?{...i,stock:Math.max(0,(Number(i.stock)||0)-delta[i.code])}:i)); await saveTxs([...(txs||[]),...localOps]); } setInventoryOpen(false); setSelected([]); notify?.(`인벤토리 이동 완료 · 실제 재고가 ${localOps.reduce((n,x)=>n+Number(x.qty),0)}개 차감되었습니다.`,"ok"); } catch(e){ notify?.(`인벤토리 이동 실패: ${e?.message||e}`,"err"); } finally { setInventoryBusy(false); }
  };

  const openInventoryReturn = (t) => {
    if ((Number(t.remainingQty) || 0) <= 0) return notify?.("이미 전량 원복된 인벤토리 기록입니다.", "info");
    setInventoryReturnTarget(t);
    setInventoryReturnQty(String(t.remainingQty));
    setInventoryReturnNote("");
    setInventoryReturnOpen(true);
  };
  const returnFromInventory = async () => {
    const t = inventoryReturnTarget;
    if (!t) return;
    const q = Number(inventoryReturnQty);
    const remain = Number(t.remainingQty) || 0;
    if (!q || q <= 0 || q > remain) return notify?.(`원복 수량은 1 이상 ${remain}${t.unit || ""} 이하로 입력해 주세요.`, "err");
    if (!window.confirm(`${t.itemName} ${q}${t.unit || ""}를 인벤토리에서 실제 재고로 원복할까요?\n실제 재고가 즉시 증가합니다.`)) return;
    const tx = {
      id: uid("INVRET"), type: "inventory_return",
      itemCode: t.itemCode, itemName: t.itemName, unit: t.unit || "EA", qty: q,
      shipNo: String(t.shipNo || "").trim(), project: t.project || "",
      worker: t.worker || "", inventoryType: t.inventoryType || "",
      inventoryNote: inventoryReturnNote.trim(),
      sourceInventoryTxId: t.id,
      reason: `MRO_INVENTORY_META:${encodeURIComponent(JSON.stringify({ sourceInventoryTxId: t.id, inventoryType: t.inventoryType || "", inventoryNote: inventoryReturnNote.trim() }))}`,
      at: nowStr(), deleted: false
    };
    const op = { code: t.itemCode, delta: q, tx };
    setInventoryReturnBusy(true);
    try {
      if (supabase) {
        await applyStockTransactionsAtomic([op]);
        if (reloadItems) await reloadItems();
        if (reloadTxs) await reloadTxs();
      } else {
        await saveItems((items || []).map(i => String(i.code).trim() === String(t.itemCode).trim()
          ? {...i, stock: (Number(i.stock) || 0) + q} : i));
        await saveTxs([...(txs || []), tx]);
      }
      setInventoryReturnOpen(false);
      setInventoryReturnTarget(null);
      notify?.(`${t.itemName} ${q}${t.unit || ""} 재고 원복 완료`, "ok");
    } catch (e) {
      notify?.(`인벤토리 원복 실패: ${e?.message || e}`, "err");
    } finally { setInventoryReturnBusy(false); }
  };

  return <div style={{display:"flex",flexDirection:"column",gap:16,minWidth:0}}>
    <Header title="호선별 원자재 관리" subtitle="선택 자재를 반납하거나 실제 재고에서 인벤토리로 이동해 차용·파손·교체요청 이력을 관리합니다." />
    <Card style={{padding:16}}><div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:10}} className="raw-manage-top-grid"><select value={ship} onChange={e=>{setShip(e.target.value);setSelected([])}} style={inputStyle}><option value="">호선 선택 (전체)</option>{ships.map(x=><option key={x} value={x}>{x}</option>)}</select><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="품명 · 코드 · 태그 검색" style={inputStyle}/></div>
      <div className="raw-manage-actions"><Btn onClick={toggleAll}>{selected.length===rows.length&&rows.length?"전체 해제":"전체 선택"}</Btn><Btn onClick={()=>{if(!selectedRows.length)return notify?.("반납할 원자재를 선택해 주세요.","info"); const shipsIn=new Set(selectedRows.map(t=>String(t.shipNo||"").trim()).filter(Boolean)); if(shipsIn.size>1)return notify?.("반납창으로 이동할 때는 같은 호선의 자재만 선택해 주세요.","info"); onOpenReturn?.({ship:actionShip,items:selectedRows.map(t=>({id:t.id,itemCode:t.itemCode,itemName:t.itemName,unit:t.unit,qty:Number(t.qty)||0,shipNo:t.shipNo||actionShip,project:t.project||""}))});}}>반납창 이동</Btn><Btn onClick={openInventory} disabled={!selectedRows.length}>인벤토리 이동</Btn><Btn onClick={()=>setInventoryHistoryOpen(true)} disabled={!actionShip}>인벤토리 이력</Btn><Btn onClick={downloadExcel}>엑셀 다운로드</Btn><Btn onClick={removeSelectedFromManage} style={{color:"#ff8a8a"}} disabled={!selected.length}>관리목록 삭제</Btn></div>
      {allTags.length>0&&<div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:10}}><button onClick={()=>setActiveTag("")} style={{fontSize:12}}>전체 태그</button>{allTags.map(tag=><button key={tag} onClick={()=>setActiveTag(activeTag===tag?"":tag)} style={{fontSize:12}}>{tag}</button>)}</div>}</Card>
    <Card style={{padding:0,overflow:"hidden"}}><div className="raw-manage-table" style={{overflowX:"auto",WebkitOverflowScrolling:"touch"}}><table style={{width:"100%",minWidth:760,borderCollapse:"collapse",fontSize:13}}><thead><tr>{["","호선","자재코드","품명","수량","입고일","수령자","태그"].map(x=><th key={x} style={{padding:10,textAlign:"left",borderBottom:"1px solid #274460"}}>{x}</th>)}</tr></thead><tbody>{rows.map(t=>{const tagText=(tagMap[t.id]||[]).join(" "); const draft=tagDrafts[t.id] ?? tagText; return <tr key={t.id}><td style={{padding:10}}><input type="checkbox" checked={selected.includes(t.id)} onChange={()=>setSelected(p=>p.includes(t.id)?p.filter(x=>x!==t.id):[...p,t.id])}/></td><td style={{padding:10}}>{t.shipNo}</td><td style={{padding:10}}>{t.itemCode}</td><td style={{padding:10}}>{t.itemName}</td><td style={{padding:10}}>{t.qty} {t.unit}</td><td style={{padding:10}}>{t.at}</td><td style={{padding:10}}>{t.worker||"-"}</td><td style={{padding:8,minWidth:180}}>{tagEditorOpen[t.id] ? <div style={{display:"flex",gap:6}}><input autoFocus value={draft} onChange={e=>setTagDrafts(p=>({...p,[t.id]:e.target.value}))} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();updateRowTags(t.id,e.currentTarget.value);}}} placeholder="#태그 입력" style={{...inputStyle,flex:1,padding:"7px 9px",fontSize:12}}/><button onClick={()=>updateRowTags(t.id,draft)} style={{fontSize:11}}>저장</button></div> : <button onClick={()=>setTagEditorOpen(p=>({...p,[t.id]:true}))} style={{fontSize:11,width:"100%",textAlign:"left",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{tagText || "+ 태그 작성"}</button>}</td></tr>})}</tbody></table></div><div className="raw-manage-cards">{rows.map(t=>{const checked=selected.includes(t.id); const tagText=(tagMap[t.id]||[]).join(" "); const draft=tagDrafts[t.id] ?? tagText; return <div key={t.id} className={`raw-manage-item-card${checked?" is-selected":""}`}><div className="raw-manage-card-head"><div className="raw-manage-card-check"><input aria-label={`${t.itemName} 선택`} type="checkbox" checked={checked} onChange={()=>setSelected(p=>p.includes(t.id)?p.filter(x=>x!==t.id):[...p,t.id])}/></div><div className="raw-manage-card-main"><div className="raw-manage-card-title">{t.itemName}</div><div className="raw-manage-card-code">{t.itemCode}</div><div className="raw-manage-card-meta"><div><span>호선</span><b>{t.shipNo||"-"}</b></div><div><span>수량</span><b>{t.qty} {t.unit}</b></div><div><span>입고일</span><b>{String(t.at||"-").replace("T"," ").replace("+00:00","")}</b></div><div><span>수령자</span><b>{t.worker||"-"}</b></div></div><div className="raw-manage-card-tag-edit">{tagEditorOpen[t.id] ? <div style={{display:"flex",gap:6}}><input autoFocus value={draft} onChange={e=>setTagDrafts(p=>({...p,[t.id]:e.target.value}))} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();updateRowTags(t.id,e.currentTarget.value);}}} placeholder="#태그 작성 / 수정" style={{...inputStyle,flex:1,padding:"7px 9px",fontSize:12}}/><button onClick={()=>updateRowTags(t.id,draft)} style={{fontSize:11}}>저장</button></div> : <button onClick={()=>setTagEditorOpen(p=>({...p,[t.id]:true}))} style={{width:"100%",textAlign:"left",fontSize:12,padding:"7px 9px",borderRadius:7,cursor:"pointer"}}>{tagText || "+ 태그 작성"}</button>}</div></div></div></div>})}</div>{!rows.length&&<div style={{padding:30,textAlign:"center",color:"#7F97AC"}}>선택한 호선의 원자재 입고 자료가 없습니다.</div>}</Card>
    {inventoryOpen&&<div className="app-modal-overlay" style={{position:"fixed",inset:0,background:"rgba(0,0,0,.72)",display:"flex",alignItems:"center",justifyContent:"center",padding:16,zIndex:2000}}><Card style={{width:"min(760px,100%)",padding:18,maxHeight:"90dvh",overflowY:"auto"}}><h3 style={{marginTop:0}}>선택 자재 인벤토리 이동</h3><p style={{color:"#7F97AC",fontSize:12}}>저장하면 입력 수량만큼 실제 재고가 차감되고 인벤토리 이력에 기록됩니다.</p><div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:10}}>{["차용","파손","교체요청","기타"].map(x=><Btn key={x} onClick={()=>setInventoryType(x)} variant={inventoryType===x?"primary":"ghost"}>{x}</Btn>)}</div>{selectedRows.map(t=><div key={t.id} style={{display:"grid",gridTemplateColumns:"1fr minmax(90px,140px)",gap:10,alignItems:"center",marginBottom:8}}><div><b>{t.itemName}</b><div style={{fontSize:11,color:"#7F97AC"}}>{t.itemCode} · {t.shipNo} · 현재고 {(items||[]).find(i=>String(i.code).trim()===String(t.itemCode).trim())?.stock ?? 0} {t.unit}</div></div><input type="number" min="0" step="any" value={inventoryQty[t.id]??""} onChange={e=>setInventoryQty(q=>({...q,[t.id]:e.target.value}))} style={inputStyle}/></div>)}<textarea value={inventoryNote} onChange={e=>setInventoryNote(e.target.value)} rows={4} style={{...inputStyle,width:"100%",resize:"vertical"}} placeholder="메모 입력 (차용 대상, 파손 사유, 교체요청 내용 등)"/><div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:12}}><Btn onClick={()=>setInventoryOpen(false)} disabled={inventoryBusy}>취소</Btn><Btn onClick={moveToInventory} disabled={inventoryBusy}>{inventoryBusy?"처리중...":"실제 재고 차감 후 이동"}</Btn></div></Card></div>}
    {inventoryHistoryOpen&&<div className="app-modal-overlay" style={{position:"fixed",inset:0,background:"rgba(0,0,0,.72)",display:"flex",alignItems:"center",justifyContent:"center",padding:16,zIndex:2000}}><Card style={{width:"min(980px,100%)",padding:18,maxHeight:"90dvh",overflowY:"auto"}}><div style={{display:"flex",justifyContent:"space-between",gap:10,alignItems:"center"}}><div><h3 style={{margin:0}}>{actionShip||"전체"} 인벤토리 이력</h3><div style={{fontSize:12,color:"#7F97AC",marginTop:4}}>남은 수량만큼 부분 원복 또는 전량 원복할 수 있습니다.</div></div><Btn onClick={()=>setInventoryHistoryOpen(false)}>닫기</Btn></div>{inventoryHistory.length?<div style={{overflowX:"auto",marginTop:12}}><table style={{width:"100%",minWidth:820,borderCollapse:"collapse",fontSize:12}}><thead><tr>{["일시","자재","이동수량","원복수량","잔여수량","유형","메모","처리"].map(x=><th key={x} style={{padding:8,textAlign:"left",borderBottom:"1px solid #274460"}}>{x}</th>)}</tr></thead><tbody>{inventoryHistory.map(t=><tr key={t.id}><td style={{padding:8}}>{t.at}</td><td style={{padding:8}}>{t.itemCode}<br/>{t.itemName}</td><td style={{padding:8}}>{t.qty} {t.unit}</td><td style={{padding:8}}>{t.returnedQty||0} {t.unit}</td><td style={{padding:8,fontWeight:700}}>{t.remainingQty} {t.unit}</td><td style={{padding:8}}>{t.inventoryType||"-"}</td><td style={{padding:8,whiteSpace:"pre-wrap"}}>{t.inventoryNote||"-"}</td><td style={{padding:8}}><Btn onClick={()=>openInventoryReturn(t)} disabled={(Number(t.remainingQty)||0)<=0}>{(Number(t.remainingQty)||0)>0?"재고로 원복":"원복완료"}</Btn></td></tr>)}</tbody></table></div>:<div style={{padding:30,textAlign:"center",color:"#7F97AC"}}>인벤토리 이력이 없습니다.</div>}</Card></div>}
    {inventoryReturnOpen&&inventoryReturnTarget&&<div className="app-modal-overlay" style={{position:"fixed",inset:0,background:"rgba(0,0,0,.72)",display:"flex",alignItems:"center",justifyContent:"center",padding:16,zIndex:2100}}><Card style={{width:"min(560px,100%)",padding:18}}><h3 style={{marginTop:0}}>인벤토리 → 실제 재고 원복</h3><div style={{marginBottom:10}}><b>{inventoryReturnTarget.itemName}</b><div style={{fontSize:12,color:"#7F97AC",marginTop:4}}>{inventoryReturnTarget.itemCode} · {inventoryReturnTarget.shipNo || "-"} · 현재 인벤토리 잔여 {inventoryReturnTarget.remainingQty} {inventoryReturnTarget.unit}</div></div><label style={{display:"block",fontSize:12,marginBottom:6}}>원복 수량</label><input type="number" min="0" max={inventoryReturnTarget.remainingQty} step="any" value={inventoryReturnQty} onChange={e=>setInventoryReturnQty(e.target.value)} style={inputStyle}/><textarea value={inventoryReturnNote} onChange={e=>setInventoryReturnNote(e.target.value)} rows={4} style={{...inputStyle,width:"100%",resize:"vertical",marginTop:10}} placeholder="회수/원복 메모 입력 (예: 3528호선 차용분 회수)"/><div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:12}}><Btn onClick={()=>setInventoryReturnOpen(false)} disabled={inventoryReturnBusy}>취소</Btn><Btn onClick={returnFromInventory} disabled={inventoryReturnBusy}>{inventoryReturnBusy?"처리중...":"실제 재고로 원복"}</Btn></div></Card></div>}
  </div>;
}
function ReturnView({ items, saveItems, txs, saveTxs, notify, outFormSettings, onOpenRawInbound, initialShip = "", initialReturnItems = [] }) {
  const [mode, setMode] = useState("history"); // "history" | "manual"

  // 공통 입력값
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState(RETURN_REASONS[0]);
  const [worker, setWorker] = useState("");
  const [note, setNote] = useState("");

  // 이력 기반 모드
  const [historySearch, setHistorySearch] = useState("");
  const [selectedOutTx, setSelectedOutTx] = useState(null);

  // 자재 직접 입력 모드
  const [manualCode, setManualCode] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualUnit, setManualUnit] = useState("EA");
  const [manualShip, setManualShip] = useState("");
  const [manualProject, setManualProject] = useState("");
  const [returnComplete, setReturnComplete] = useState(null);
  const [returnShipFilter, setReturnShipFilter] = useState("전체");
  const [presetReturnQueue, setPresetReturnQueue] = useState([]);

  const shipOptions = outFormSettings?.ships || [];
  const projectOptions = outFormSettings?.projects || [];
  useEffect(() => {
    if (!Array.isArray(initialReturnItems) || !initialReturnItems.length) return;
    const normalized = initialReturnItems.map(x => ({ ...x, qty: Number(x.qty) || 0 }));
    setPresetReturnQueue(normalized);
    const first = normalized[0];
    setMode("manual");
    setManualCode(first.itemCode || "");
    setManualName(first.itemName || "");
    setManualUnit(first.unit || "EA");
    setManualShip(first.shipNo || initialShip || "");
    setManualProject(first.project || "");
    setQty(first.qty || "");
  }, [initialReturnItems]);

  useEffect(() => {
    if (initialShip) {
      setReturnShipFilter(initialShip);
      // 호선별 원자재 관리에서 이동한 경우 직접입력 반납으로 전환하고 호선을 자동 입력합니다.
      setMode("manual");
      setManualShip(initialShip);
    }
  }, [initialShip]);

  /* 직접 입력한 코드가 기존 자재인지 자동 확인.
     기존 자재면 기존 재고에 반납하고, 없으면 반납 확정 시 자재마스터에도 신규 등록합니다. */
  const matchedManualItem = useMemo(() => {
    const code = manualCode.trim();
    if (!code) return null;
    return (items || []).find((i) => String(i.code || "").trim() === code) || null;
  }, [items, manualCode]);

  const manualTargetName = matchedManualItem?.name || manualName.trim();
  const manualTargetUnit = matchedManualItem?.unit || manualUnit || "EA";
  const isNewManualItem = !!manualCode.trim() && !matchedManualItem;

  /* 출고건별 이미 반납된 누적 수량 계산 */
  const returnedQtyByOutTxId = useMemo(() => {
    const map = {};
    (txs || []).forEach((t) => {
      if (t.type === "return" && t.linkedOutTxId) {
        map[t.linkedOutTxId] = (map[t.linkedOutTxId] || 0) + (Number(t.qty) || 0);
      }
    });
    return map;
  }, [txs]);

  const outTxList = useMemo(() => {
    const parseAt = (t) => {
      const d = new Date(String(t.at || "").replace(" ", "T"));
      return Number.isNaN(d.getTime()) ? 0 : d.getTime();
    };
    const q = historySearch.trim().toLowerCase();
    return (txs || [])
      .filter((t) => t.type === "out")
      .filter((t) => isRawMaterial(t.itemCode)) // 원자재만 반납 대상
      .filter((t) => {
        if (!q) return true;
        return (
          String(t.itemName || "").toLowerCase().includes(q) ||
          String(t.itemCode || "").toLowerCase().includes(q) ||
          String(t.shipNo || "").toLowerCase().includes(q)
        );
      })
      .map((t) => ({ ...t, returned: returnedQtyByOutTxId[t.id] || 0 }))
      .filter((t) => t.returned < Number(t.qty))
      .sort((a, b) => parseAt(b) - parseAt(a))
      .slice(0, 40);
  }, [txs, historySearch, returnedQtyByOutTxId]);

  const availableReturnShips = useMemo(() => {
    const ships = (txs || [])
      .filter((t) => t.type === "return" && t.shipNo && t.shipNo.trim())
      .map((t) => t.shipNo);
    return ["전체", ...Array.from(new Set(ships))];
  }, [txs]);

  const recentReturnTxs = useMemo(() => {
    const parseAt = (t) => {
      const d = new Date(String(t.at || "").replace(" ", "T"));
      return Number.isNaN(d.getTime()) ? 0 : d.getTime();
    };
    return (txs || [])
      .filter((t) => t.type === "return")
      .filter((t) => returnShipFilter === "전체" || t.shipNo === returnShipFilter)
      .sort((a, b) => parseAt(b) - parseAt(a))
      .slice(0, 30);
  }, [txs, returnShipFilter]);

  const exportReturnCSV = () => {
    const allReturnTxs = (txs || [])
      .filter((t) => t.type === "return")
      .filter((t) => returnShipFilter === "전체" || t.shipNo === returnShipFilter)
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));

    if (allReturnTxs.length === 0) {
      notify("다운로드할 반납 이력이 없습니다.", "err");
      return;
    }

    const headers = ["날짜,자재명,코드,수량,단위,호선,프로젝트,반납사유,반납자,비고\n"];
    const rows = allReturnTxs.map((t) =>
      `"${t.at}","${csvSafe(t.itemName)}","${csvSafe(t.itemCode)}",${t.qty},"${t.unit}","${csvSafe(t.shipNo)}","${csvSafe(t.project)}","${csvSafe(t.reason)}","${csvSafe(t.worker)}","${csvSafe(t.note)}"\n`
    );
    const blob = new Blob(["\uFEFF" + headers + rows.join("")], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    const shipLabel = returnShipFilter === "전체" ? "전체" : returnShipFilter;
    link.download = `MRO_원자재반납기록_${shipLabel}_${nowStr().split(" ")[0]}.csv`;
    link.click();
    notify("반납 이력이 엑셀(CSV)로 다운로드 되었습니다.", "ok");
  };

  const selectOutTx = (t) => {
    setSelectedOutTx(t);
    setQty("");
  };

  const maxReturnQty = selectedOutTx ? Number(selectedOutTx.qty) - (returnedQtyByOutTxId[selectedOutTx.id] || 0) : null;

  const resetForm = () => {
    setQty(""); setReason(RETURN_REASONS[0]); setNote("");
    setSelectedOutTx(null); setHistorySearch("");
    setManualCode(""); setManualName(""); setManualUnit("EA"); setManualShip(""); setManualProject("");
  };

  const submit = async () => {
    let targetItem = mode === "history"
      ? (selectedOutTx && items.find((i) => String(i.code).trim() === String(selectedOutTx.itemCode).trim()))
      : matchedManualItem;

    if (mode === "history" && !selectedOutTx) { notify("반납할 출고 이력을 선택해주세요.", "err"); return; }

    let finalManualCode = manualCode.trim();
    if (mode === "manual") {
      if (!manualName.trim() && !matchedManualItem) { notify("자재명을 입력해주세요.", "err"); return; }
      if (matchedManualItem && !isRawMaterial(matchedManualItem.code)) {
        notify("부자재 코드는 원자재 반납 대상이 아닙니다.", "err");
        return;
      }
      if (!matchedManualItem) {
        if (!finalManualCode) {
          finalManualCode = `1-${uid("ITEM")}`;
        } else if (!finalManualCode.startsWith("1-")) {
          finalManualCode = `1-${finalManualCode}`;
        }
      }
    }

    const qtyNum = Number(qty);
    if (!qtyNum || qtyNum <= 0) { notify("반납 수량을 입력해주세요.", "err"); return; }
    if (mode === "history" && qtyNum > maxReturnQty) {
      notify(`반납 가능 수량(${maxReturnQty}${selectedOutTx.unit})을 초과했습니다.`, "err");
      return;
    }
    if (!worker.trim()) { notify("반납자를 입력해주세요.", "err"); return; }

    // 미등록 자재라면 반납 확정과 동시에 자재마스터에 신규 등록
    if (mode === "manual" && !matchedManualItem) {
      targetItem = {
        code: finalManualCode,
        name: manualName.trim(),
        spec: "",
        unit: manualUnit || "EA",
        stock: 0,
        safety: 0,
        location: "",
        manufacturer: "",
        category: "원자재",
        image_url: "",
        deleted: false,
      };
    }

    if (!targetItem) { notify("입력한 자재 정보를 확인해주세요.", "err"); return; }

    const nextItems = matchedManualItem
      ? items.map((i) =>
          String(i.code).trim() === String(targetItem.code).trim()
            ? { ...i, stock: (Number(i.stock) || 0) + qtyNum }
            : i
        )
      : mode === "manual"
        ? [{ ...targetItem, stock: qtyNum }, ...items]
        : items.map((i) =>
            String(i.code).trim() === String(targetItem.code).trim()
              ? { ...i, stock: (Number(i.stock) || 0) + qtyNum }
              : i
          );

    const tx = {
      id: uid("RET"),
      type: "return",
      itemCode: targetItem.code,
      itemName: targetItem.name,
      unit: targetItem.unit,
      qty: qtyNum,
      shipNo: mode === "history" ? (selectedOutTx.shipNo || "") : (manualShip || ""),
      project: mode === "history" ? (selectedOutTx.project || "") : (manualProject || ""),
      reason,
      worker: worker.trim(),
      note: note.trim(),
      linkedOutTxId: mode === "history" ? selectedOutTx.id : null,
      at: nowStr(),
      deleted: false,
    };

    if (supabase) {
      await applyStockTransactionsAtomic([{
        code: targetItem.code,
        delta: qtyNum,
        tx,
        newItem: mode === "manual" && !matchedManualItem ? { ...targetItem, stock: 0 } : null,
      }]);
      await reloadItems();
      await reloadTxs();
    } else {
      await saveItems(nextItems);
      await saveTxs([...(txs || []), tx]);
    }

    const completion = {
      itemName: targetItem.name,
      itemCode: targetItem.code,
      qty: qtyNum,
      unit: targetItem.unit,
      shipNo: tx.shipNo || "-",
      project: tx.project || "-",
      worker: tx.worker || "-",
      reason: tx.reason || "-",
      isNew: mode === "manual" && !matchedManualItem,
    };

    notify(
      `${targetItem.name} ${qtyNum}${targetItem.unit} 반납 완료 · ${matchedManualItem ? "기존 자재 재고 반영" : mode === "manual" ? "신규 자재도 마스터에 등록" : "재고 반영"}`,
      "ok"
    );
    const remainingPreset = presetReturnQueue.length ? presetReturnQueue.slice(1) : [];
    if (remainingPreset.length) {
      const next = remainingPreset[0];
      setPresetReturnQueue(remainingPreset);
      setMode("manual"); setManualCode(next.itemCode || ""); setManualName(next.itemName || "");
      setManualUnit(next.unit || "EA"); setManualShip(next.shipNo || initialShip || "");
      setManualProject(next.project || ""); setQty(next.qty || "");
    } else {
      setPresetReturnQueue([]); resetForm();
    }
    setReturnComplete(completion);
  };

  const cancelReturnTx = async (targetTx) => {
    if (!window.confirm(`[${targetTx.itemName}] ${targetTx.qty}${targetTx.unit} 반납 내역을 취소하시겠습니까? (재고에서 다시 차감됩니다)`)) {
      return;
    }
    const nextItems = items.map((i) =>
      String(i.code).trim() === String(targetTx.itemCode).trim()
        ? { ...i, stock: Math.max(0, Number(i.stock) - Number(targetTx.qty)) }
        : i
    );
    const nextTxs = (txs || []).filter((t) => t.id !== targetTx.id);

    if (supabase) {
      await applyStockTransactionsAtomic([{ code: targetTx.itemCode, delta: -Number(targetTx.qty), txDeleteId: targetTx.id }]);
      await reloadItems();
      await reloadTxs();
    } else {
      await saveItems(nextItems);
      await saveTxs(nextTxs);
    }
    notify(`반납이 취소되어 재고 ${targetTx.qty}${targetTx.unit}가 다시 차감되었습니다.`, "info");
  };

  const modeBtnStyle = (active) => ({
    flex: 1, padding: "10px 14px", borderRadius: 8, cursor: "pointer",
    border: active ? "1px solid #22D3EE" : "1px solid #274460",
    background: active ? "#22D3EE1f" : "#0B1C2C",
    color: active ? "#22D3EE" : "#7F97AC",
    fontFamily: "'IBM Plex Mono', monospace", fontWeight: 700, fontSize: 13,
  });

  return (
    <div>
      <Header title="원자재 반납" subtitle="출고된 원자재(코드 1-)의 미사용분·오출고분을 반납합니다 · 미등록 자재도 직접 입력하여 등록할 수 있습니다" />
      {onOpenRawInbound && (
        <Card neon="#38BDF8" style={{ padding: 14, marginBottom: 16 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div>
              <div style={{ fontWeight: 800, color: "#7DD3FC", fontSize: 14 }}>원자재 관리</div>
              <div style={{ color: "#7F97AC", fontSize: 11.5, marginTop: 3 }}>코드 1- 원자재 전용 거래명세서 입고를 별도로 처리합니다.</div>
            </div>
            <Btn onClick={onOpenRawInbound} style={{ whiteSpace: "nowrap" }}>📄 원자재 거래명세서 입고</Btn>
          </div>
        </Card>
      )}
      <div className="outform-grid">
        <Card neon="#22D3EE" style={{ padding: 22 }}>
          <SectionLabel>1. 반납 대상 선택</SectionLabel>
          <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
            <button type="button" style={modeBtnStyle(mode === "manual")} onClick={() => { setMode("manual"); resetForm(); }}>
              자재 직접 입력
            </button>
            <button type="button" style={modeBtnStyle(mode === "history")} onClick={() => { setMode("history"); resetForm(); }}>
              출고 이력에서 선택
            </button>
          </div>

          {mode === "history" ? (
            <div>
              <input
                style={{ ...inputStyle, marginBottom: 10 }}
                placeholder="자재명, 코드, 호선으로 검색"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
              />
              <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 360, overflowY: "auto" }}>
                {outTxList.length === 0 ? (
                  <EmptyState icon={ArrowUpFromLine} text="반납 가능한 출고 이력이 없습니다." color="#5E86A3" />
                ) : (
                  outTxList.map((t) => {
                    const active = selectedOutTx && selectedOutTx.id === t.id;
                    const remain = Number(t.qty) - t.returned;
                    return (
                      <div
                        key={t.id}
                        onClick={() => selectOutTx(t)}
                        style={{
                          padding: "10px 12px", borderRadius: 8, cursor: "pointer",
                          border: active ? "1px solid #22D3EE" : "1px solid #1F3B54",
                          background: active ? "#22D3EE14" : "#0B1C2C",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, fontSize: 13.5, color: "#38BDF8", lineHeight: 1.35 }}>
                              {t.itemName}
                            </div>
                            <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 2 }}>
                              {t.shipNo || "-"} · {t.project || "-"} · {t.at}
                            </div>
                          </div>
                          <div style={{ textAlign: "right", flexShrink: 0, fontFamily: "IBM Plex Mono" }}>
                            <div style={{ fontSize: 13, fontWeight: 700, color: "#22D3EE" }}>{remain}{t.unit}</div>
                            <div style={{ fontSize: 10, color: "#5E86A3" }}>반납가능(출고 {t.qty}{t.unit})</div>
                          </div>
                        </div>
                        {t.returned > 0 && (
                          <div style={{ fontSize: 10.5, color: "#F5A623", marginTop: 6 }}>
                            ※ 이미 {t.returned}{t.unit} 반납됨
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ padding: "10px 12px", background: "#22D3EE0d", border: "1px solid #22D3EE33", borderRadius: 8, color: "#9FB4C7", fontSize: 11.5, lineHeight: 1.5 }}>
                등록된 자재를 검색하지 않고 <strong style={{ color: "#22D3EE" }}>자재명만 입력</strong>해도 반납 등록이 가능합니다.<br />
                자재코드는 비워두면 자동 생성되며(항상 <strong style={{ color: "#22D3EE" }}>1-</strong>로 시작), 기존 코드를 입력하면 기존 자재 재고에 반영됩니다.
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1.4fr", gap: 10 }}>
                <Field label="자재코드 (선택, 비워두면 자동 생성)">
                  <input
                    style={inputStyle}
                    value={manualCode}
                    onChange={(e) => setManualCode(e.target.value)}
                    placeholder="비워두면 자동 생성 · 입력 시 앞에 1- 자동 부착"
                    autoComplete="off"
                  />
                </Field>
                <Field label="자재명">
                  <input
                    style={inputStyle}
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="예: 케이블 글랜드"
                    disabled={!!matchedManualItem}
                  />
                </Field>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <Field label="단위">
                  <input
                    style={inputStyle}
                    value={matchedManualItem?.unit || manualUnit}
                    onChange={(e) => setManualUnit(e.target.value.toUpperCase())}
                    placeholder="EA"
                    disabled={!!matchedManualItem}
                  />
                </Field>
                <Field label={`반납 수량 (${manualTargetUnit})`}>
                  <input
                    style={{ ...inputStyle, fontWeight: "bold", color: "#22D3EE" }}
                    type="number"
                    min="1"
                    value={qty}
                    onChange={(e) => setQty(e.target.value)}
                    placeholder="수량 입력"
                  />
                </Field>
              </div>

              {matchedManualItem ? (
                <div style={{ padding: "10px 12px", borderRadius: 8, background: "#35D08C12", border: "1px solid #35D08C55", color: "#35D08C", fontSize: 12, lineHeight: 1.5 }}>
                  ✓ 등록된 자재입니다. <strong>{matchedManualItem.name}</strong> / 현재고 {matchedManualItem.stock}{matchedManualItem.unit}<br />
                  반납 확정 시 기존 자재의 재고에 반납 수량이 더해집니다.
                </div>
              ) : (manualCode.trim() || manualName.trim()) ? (
                <div style={{ padding: "10px 12px", borderRadius: 8, background: "#F5A62312", border: "1px solid #F5A62355", color: "#F5A623", fontSize: 12, lineHeight: 1.5 }}>
                  + 미등록 자재입니다. 반납 확정하면 <strong>{manualName.trim() || "입력한 자재"}</strong>가 자재마스터에 신규 등록됩니다.
                </div>
              ) : null}

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <Field label="호선 (선택)">
                  <AutocompleteInput value={manualShip} onChange={setManualShip} options={shipOptions} placeholder="예: H-2024" />
                </Field>
                <Field label="프로젝트 (선택)">
                  <Select value={manualProject || projectOptions[0] || ""} onChange={(e) => setManualProject(e.target.value)} options={projectOptions.length ? projectOptions : ["-"]} />
                </Field>
              </div>

              {/* 직접입력 모드에서 누락되었던 반납 정보 입력 항목을 원래 위치로 복원 */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <Field label="반납 사유">
                  <Select value={reason} onChange={(e) => setReason(e.target.value)} options={RETURN_REASONS} />
                </Field>
                <Field label="반납자">
                  <input style={inputStyle} value={worker} onChange={(e) => setWorker(e.target.value)} placeholder="이름 입력" />
                </Field>
              </div>

              <Field label="비고 (선택)">
                <input style={inputStyle} value={note} onChange={(e) => setNote(e.target.value)} placeholder="예: 규격 상이로 미사용" />
              </Field>

              <Btn
                onClick={submit}
                disabled={(!manualName.trim() && !matchedManualItem) || !qty}
                style={{ marginTop: 4, width: "100%", background: "#22D3EE", border: "1px solid #22D3EE", color: "#0A1622", fontWeight: "bold", fontSize: 15 }}
              >
                <RotateCcw size={18} />반납 확정
              </Btn>
            </div>
          )}
        </Card>

        <Card neon="#22D3EE" style={{ padding: 22 }}>
          <SectionLabel>2. 반납 정보 입력</SectionLabel>
          {(mode === "history" && !selectedOutTx) || (mode === "manual" && !manualName.trim() && !matchedManualItem) ? (
            <EmptyState icon={RotateCcw} text="먼저 반납할 자재 정보를 입력해주세요." color="#5E86A3" />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{ padding: 14, background: "#0B1C2C", borderRadius: 8, border: "1px solid #274460" }}>
                <div style={{ fontWeight: 700, fontSize: 15, color: "#38BDF8", lineHeight: 1.35 }}>
                  {mode === "history" ? selectedOutTx.itemName : manualTargetName}
                </div>
                <div style={{ fontSize: 11.5, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 4 }}>
                  {mode === "history"
                    ? `호선 ${selectedOutTx.shipNo || "-"} · 프로젝트 ${selectedOutTx.project || "-"} · 반납가능 ${maxReturnQty}${selectedOutTx.unit}`
                    : matchedManualItem
                      ? `코드: ${matchedManualItem.code} · 현재고 ${matchedManualItem.stock}${matchedManualItem.unit}`
                      : `코드: ${manualCode.trim() ? (manualCode.trim().startsWith("1-") ? manualCode.trim() : `1-${manualCode.trim()}`) : "자동 생성(1-...)"} · 신규 자재 · 단위 ${manualUnit || "EA"}`}
                </div>
              </div>

              {mode === "history" && (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <Field label={`반납 수량 (${selectedOutTx.unit})`}>
                      <input
                        style={{ ...inputStyle, fontWeight: "bold", color: "#22D3EE" }}
                        type="number" min="1" max={maxReturnQty}
                        value={qty} onChange={(e) => setQty(e.target.value)} placeholder="수량 입력"
                      />
                    </Field>
                    <Field label="반납 사유">
                      <Select value={reason} onChange={(e) => setReason(e.target.value)} options={RETURN_REASONS} />
                    </Field>
                  </div>

                  <Field label="반납자">
                    <input style={inputStyle} value={worker} onChange={(e) => setWorker(e.target.value)} placeholder="이름 입력" />
                  </Field>

                  <Field label="비고 (선택)">
                    <input style={inputStyle} value={note} onChange={(e) => setNote(e.target.value)} placeholder="예: 규격 상이로 미사용" />
                  </Field>

                  <Btn
                    onClick={submit}
                    style={{ marginTop: 8, width: "100%", background: "#22D3EE", border: "1px solid #22D3EE", color: "#0A1622", fontWeight: "bold", fontSize: 15 }}
                  >
                    <RotateCcw size={18} />반납 확정
                  </Btn>
                </>
              )}
            </div>
          )}
        </Card>

        <Card neon="#22D3EE" style={{ padding: 16 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            <div style={{
              fontFamily: "'IBM Plex Mono', monospace", fontSize: 12, letterSpacing: "0.14em",
              color: "#5E86A3", textTransform: "uppercase", display: "flex", alignItems: "center", gap: 8,
            }}>
              <span style={{ width: 14, height: 2, background: "#F5A623", display: "inline-block" }} />
              최근 반납 이력 (잘못 등록 시 취소)
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <select
                value={returnShipFilter}
                onChange={(e) => setReturnShipFilter(e.target.value)}
                style={{
                  background: "#0B1C2C", border: "1px solid #274460", color: "#22D3EE",
                  padding: "6px 10px", borderRadius: 6, fontSize: 12, fontWeight: "bold",
                  outline: "none", cursor: "pointer",
                }}
              >
                {availableReturnShips.map((ship) => (
                  <option key={ship} value={ship}>{ship}</option>
                ))}
              </select>
              <button
                type="button"
                onClick={exportReturnCSV}
                style={{
                  display: "flex", alignItems: "center", gap: 6, padding: "6px 12px", borderRadius: 8,
                  border: "1px solid #35D08C88", background: "#35D08C1f", color: "#35D08C",
                  fontSize: 11.5, fontWeight: 700, cursor: "pointer", fontFamily: "'IBM Plex Mono', monospace",
                  whiteSpace: "nowrap", flexShrink: 0,
                }}
              >
                <Download size={13} />엑셀 다운로드
              </button>
            </div>
          </div>
          {recentReturnTxs.length === 0 ? (
            <EmptyState icon={RotateCcw} text="최근 등록된 반납 내역이 없습니다." color="#5E86A3" />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10, maxHeight: 560, overflowY: "auto" }}>
              {recentReturnTxs.map((t) => (
                <div
                  key={t.id}
                  style={{
                    background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8,
                    padding: "9px 14px", display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap",
                  }}
                >
                  <div style={{ flex: "1 1 160px", minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5, color: "#38BDF8", lineHeight: 1.35 }}>
                      {t.itemName}
                    </div>
                    <div style={{ fontSize: 10.5, color: "#5E86A3", fontFamily: "IBM Plex Mono", marginTop: 1 }}>
                      {t.reason} · {t.at}
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: 20, fontSize: 12, flexShrink: 0 }}>
                    <div>
                      <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>수량</span>
                      <span style={{ fontFamily: "IBM Plex Mono", fontWeight: 700, color: "#22D3EE" }}>{t.qty} {t.unit}</span>
                    </div>
                    <div>
                      <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>호선</span>
                      <span style={{ color: "#9FB4C7" }}>{t.shipNo || "-"}</span>
                    </div>
                    <div>
                      <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>반납자</span>
                      <span style={{ color: "#9FB4C7" }}>{t.worker || "-"}</span>
                    </div>
                  </div>

                  <button
                    onClick={() => cancelReturnTx(t)}
                    style={{ background: "#3A1C1C", border: "1px solid #EF5350", color: "#EF5350", padding: "5px 11px", borderRadius: 6, cursor: "pointer", fontSize: 11.5, fontWeight: 600, marginLeft: "auto", flexShrink: 0 }}
                  >
                    취소
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {returnComplete && (
        <div
          className="app-modal-overlay"
          onClick={() => setReturnComplete(null)}
          style={{
            position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)",
            display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%", maxWidth: 430, background: "#0F2233",
              border: "1px solid #35D08C66", borderRadius: 16, padding: 24,
              boxShadow: "0 20px 60px rgba(0,0,0,0.45)",
            }}
          >
            <div style={{ textAlign: "center", marginBottom: 20 }}>
              <div style={{
                width: 58, height: 58, margin: "0 auto 12px", borderRadius: "50%",
                display: "flex", alignItems: "center", justifyContent: "center",
                background: "#35D08C18", border: "1px solid #35D08C66",
              }}>
                <CheckCircle2 size={32} color="#35D08C" />
              </div>
              <div style={{ fontSize: 20, fontWeight: 800, color: "#35D08C" }}>반납 등록 완료</div>
              <div style={{ marginTop: 5, fontSize: 12, color: "#7F97AC" }}>반납 내역과 재고가 정상적으로 반영되었습니다.</div>
            </div>

            <div style={{
              background: "#0B1C2C", border: "1px solid #274460", borderRadius: 10,
              padding: 14, display: "flex", flexDirection: "column", gap: 10, marginBottom: 18,
            }}>
              <div style={{ fontSize: 16, fontWeight: 800, color: "#38BDF8" }}>{returnComplete.itemName}</div>
              <div style={{ fontSize: 11, color: "#5E86A3", fontFamily: "IBM Plex Mono" }}>코드: {returnComplete.itemCode}</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div>
                  <div style={{ fontSize: 10.5, color: "#5E86A3" }}>반납 수량</div>
                  <div style={{ fontSize: 18, fontWeight: 800, color: "#22D3EE", fontFamily: "IBM Plex Mono" }}>{returnComplete.qty} {returnComplete.unit}</div>
                </div>
                <div>
                  <div style={{ fontSize: 10.5, color: "#5E86A3" }}>반납자</div>
                  <div style={{ fontSize: 13, color: "#E7EEF5", marginTop: 3 }}>{returnComplete.worker}</div>
                </div>
              </div>
              <div style={{ fontSize: 12, color: "#9FB4C7", lineHeight: 1.6 }}>
                호선: {returnComplete.shipNo} · 프로젝트: {returnComplete.project}<br />
                사유: {returnComplete.reason}
              </div>
              {returnComplete.isNew && (
                <div style={{
                  padding: "8px 10px", borderRadius: 7, background: "#F5A62312",
                  border: "1px solid #F5A62355", color: "#F5A623", fontSize: 11.5,
                }}>
                  신규 자재가 자재마스터에 등록되었습니다.
                </div>
              )}
            </div>

            <Btn
              onClick={() => setReturnComplete(null)}
              style={{ width: "100%", background: "#35D08C", border: "1px solid #35D08C", color: "#07151F", fontWeight: 800, fontSize: 14 }}
            >
              <CheckCircle2 size={17} /> 확인
            </Btn>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------- 재고조회: 불출정보 입력 팝업 (부자재 · 소모자재 공용) ---------------- */
function StockIssueModal({ item: itemProp, outFormSettings, notify, reloadItems, reloadTxs, urgentRequests, addUrgentRequest, onClose }) {
  const shipOptions = outFormSettings?.ships || [];
  const projectOptions = outFormSettings?.projects || [];
  const workerOptions = outFormSettings?.workers || [];

  // 소모자재(코드 4-)는 불출자 + 수량만 입력
  const isConsumable = getMaterialType(itemProp.code) === "consumable";
  const accent = isConsumable ? "#FBBF24" : "#F5A623";

  // 출고 화면에서 쓰던 입력 방식(저장목록 / 최근기록)을 그대로 따라갑니다
  const isLocalMode = (() => {
    try { return localStorage.getItem(OUT_INPUT_MODE_KEY) === "local"; } catch { return false; }
  })();
  const { history, addToHistory } = useOutLocalHistory();

  const [ship, setShip] = useState(isLocalMode ? (history.ship[0] || "") : "");
  const [project, setProject] = useState(isLocalMode ? (history.project[0] || "") : "");
  const [qty, setQty] = useState("");
  const [worker, setWorker] = useState((isLocalMode || isConsumable) ? (history.worker[0] || "") : "");
  const [submitting, setSubmitting] = useState(false);
  const [photoZoom, setPhotoZoom] = useState(false);
    // 발주 진행중 알림 (소모자재 · 작업자 확인용)
  const [pendingOrder, setPendingOrder] = useState(null);
  useEffect(() => {
    if (!isConsumable || !supabase) return undefined;
    let alive = true;
    (async () => {
      try {
        const { data } = await supabase
          .from("ship_issue_admin")
          .select("value")
          .eq("key", `order:${itemProp.code}`)
          .maybeSingle();
        if (!alive || !data) return;
        const v = JSON.parse(data.value);
        if (v && v.status === "pending") setPendingOrder(v);
      } catch (e) { console.warn("발주 상태 조회 실패:", e); }
    })();
    return () => { alive = false; };
  }, [itemProp.code, isConsumable]);


  // 소모자재 불출자 후보: 최근 입력한 이름 + 등록된 불출자
  const consWorkerOptions = Array.from(new Set([...history.worker, ...workerOptions]));

  // 사진 바로 등록 (촬영 → 압축 → 업로드 → 자재 사진으로 저장)
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [localImageUrl, setLocalImageUrl] = useState("");
  const photoCameraRef = useRef(null);
  // 방금 등록한 사진이 있으면 그 사진을 바로 보여줌
  const item = localImageUrl ? { ...itemProp, image_url: localImageUrl } : itemProp;

  const handlePhotoSelected = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      setUploadingPhoto(true);
      notify("사진을 올리는 중...", "info");
      const url = await compressAndUploadImage(file, itemProp.code);
      if (supabase) {
        const { error } = await supabase
          .from("items")
          .update({ image_url: url })
          .eq("code", itemProp.code);
        if (error) throw error;
      }
      setLocalImageUrl(url);
      try { await reloadItems?.(); } catch (reloadErr) { console.error(reloadErr); }
      notify("제품 사진이 등록되었습니다.", "ok");
    } catch (err) {
      console.error(err);
      notify(`사진 등록 실패: ${err?.message || err}`, "err");
    } finally {
      setUploadingPhoto(false);
    }
  };

  // 최신 값을 기억해두는 용도 (이벤트 안에서 항상 최신 상태를 쓰기 위함)
  const photoZoomRef = useRef(false);
  photoZoomRef.current = photoZoom;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // 모바일 뒤로가기 / PC ESC 키로 팝업 닫기
  useEffect(() => {
    window.history.pushState({ modal: "stockIssue" }, "", window.location.href);
    window.__mroBackLayers = (window.__mroBackLayers || 0) + 1;

    const handlePop = () => { onCloseRef.current(); };
    const handleKey = (e) => {
      if (e.key !== "Escape") return;
      if (photoZoomRef.current) setPhotoZoom(false); // 사진 확대 중이면 확대만 먼저 닫기
      else onCloseRef.current();
    };

    window.addEventListener("popstate", handlePop);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("popstate", handlePop);
      window.removeEventListener("keydown", handleKey);
      setTimeout(() => {
        window.__mroBackLayers = Math.max(0, (window.__mroBackLayers || 0) - 1);
      }, 0);
    };
  }, []);

  const st = statusOf(item);
  const qtyNum = Number(qty);
  const ready = isConsumable
    ? (!submitting && qtyNum > 0 && qtyNum <= Number(item.stock) && !!String(worker).trim())
    : (!submitting &&
        qtyNum > 0 &&
        qtyNum <= Number(item.stock) &&
        !!String(ship).trim() &&
        !!String(project).trim() &&
        !!String(worker).trim());

  const submit = async (outKind) => {
    if (submitting) return;
    if (!qtyNum || qtyNum <= 0) { notify("불출 수량을 입력해주세요.", "err"); return; }
    if (qtyNum > Number(item.stock)) { notify("현재고보다 많은 수량은 출고할 수 없습니다.", "err"); return; }
    if (isConsumable) {
      if (!String(worker).trim()) { notify("불출자를 입력해주세요.", "err"); return; }
    } else if (!String(ship).trim() || !String(project).trim() || !String(worker).trim()) {
      notify("호선, 프로젝트, 불출자를 모두 입력해주세요.", "err");
      return;
    }

    const msg = isConsumable
      ? `다음 내용으로 소모자재를 출고하시겠습니까?\n\n자재: ${item.name}\n수량: ${qtyNum}${item.unit}\n불출자: ${String(worker).trim()}`
      : `다음 내용으로 출고하시겠습니까?\n\n` +
        `구분: ${outKind}\n자재: ${item.name}\n수량: ${qtyNum}${item.unit}\n` +
        `호선: ${ship}\n프로젝트: ${project}\n불출자: ${worker}`;
    if (!window.confirm(msg)) return;

    setSubmitting(true);
    try {
      const tx = isConsumable
        ? {
            id: uid("OUT"),
            type: "out",
            itemCode: item.code,
            itemName: item.name,
            unit: item.unit,
            qty: qtyNum,
            shipNo: "소모자재",
            project: "",
            process: "소모자재 출고",
            worker: String(worker).trim(),
            at: nowStr(),
            deleted: false,
          }
        : {
            id: uid("OUT"),
            type: "out",
            itemCode: item.code,
            itemName: item.name,
            unit: item.unit,
            qty: qtyNum,
            shipNo: ship,
            project: project,
            worker: worker,
            reason: `${OUT_KIND_MARKER}${outKind}`,
            at: nowStr(),
            deleted: false,
          };
      await applyStockTransactionsAtomic([{ code: item.code, delta: -qtyNum, tx }]);
      try {
        await reloadItems?.();
        await reloadTxs?.();
      } catch (e) {
        console.error("출고 후 새로고침 실패:", e);
      }
      rememberMyOutTxId(tx.id);
      if (isConsumable) {
        addToHistory("worker", String(worker).trim());
      } else {
        addToHistory("ship", ship);
        addToHistory("project", project);
        addToHistory("worker", worker);
      }
      const remain = Number(item.stock) - qtyNum;
      notify(
        `${item.name} ${qtyNum}${item.unit} ${isConsumable ? "출고" : outKind + " 출고"} 완료 · 잔여 ${remain}${item.unit}`,
        isConsumable && remain < Number(item.safety) ? "info" : "ok"
      );
      onClose();
    } catch (e) {
      console.error(e);
      notify(`출고 실패: ${e?.message || e}`, "err");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <style>{`
        .stock-issue-photo {
          width: 100%; height: 190px; background: #07131F; border-radius: 10px;
          border: 1px solid #1F3B54; overflow: hidden;
          display: flex; align-items: center; justify-content: center; flex-shrink: 0;
        }
        .stock-issue-photo img { width: 100%; height: 100%; object-fit: contain; display: block; }
        .stock-issue-hint { font-size: 10.5px; color: #5E86A3; text-align: center; margin: -6px 0 10px; }

        @media (max-width: 768px) {
          /* 팝업 전체를 화면 높이에 딱 맞춰서 스크롤 없이 보이게 */
          .stock-issue-box {
            display: flex !important;
            flex-direction: column;
            height: min(calc(100dvh - 24px), 740px);
            max-height: none !important;
            padding: 10px !important;
          }
          .stock-issue-head { margin-bottom: 8px !important; flex-shrink: 0; }

          /* 사진: 남는 공간을 자동으로 채움 */
          .stock-issue-photo {
            flex: 1 1 0;
            height: auto;
            min-height: 90px;
            margin-bottom: 8px !important;
          }
          .stock-issue-hint { display: none; }

          /* 자재 정보: 품명 2줄, 규격 1줄까지만 */
          .stock-issue-info { padding: 7px 10px !important; margin-bottom: 8px !important; flex-shrink: 0; }
          .stock-issue-name {
            font-size: 14px !important; line-height: 1.3 !important;
            display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
            overflow: hidden; word-break: break-word;
          }
          .stock-issue-code, .stock-issue-spec {
            margin-top: 2px !important; font-size: 10.5px !important;
            white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
          }

          /* 입력창: 작고 촘촘하게 */
          .stock-issue-fields { gap: 6px !important; margin-bottom: 8px !important; flex-shrink: 0; }
          .stock-issue-fields .out-field-grid { gap: 6px; }
          .stock-issue-fields label { gap: 3px !important; }
          .stock-issue-fields label > span { font-size: 11.5px !important; }
          .stock-issue-fields input {
            padding: 7px 10px !important; height: 38px; font-size: 16px !important;
          }

          /* 버튼 */
          .stock-issue-actions { flex-shrink: 0; }
          .stock-issue-actions button { padding: 10px 6px !important; font-size: 13.5px !important; }
        }
      `}</style>

      <div
        onClick={onClose}
        style={{
          position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)",
          display: "flex", alignItems: "center", justifyContent: "center", zIndex: 150, padding: 12,
        }}
      >
        <div
          className="stock-issue-box"
          onClick={(e) => e.stopPropagation()}
          style={{
            width: "100%", maxWidth: 460, maxHeight: "94dvh", overflowY: "auto",
            background: "#0F2233", border: `1px solid ${accent}55`, borderRadius: 14, padding: 16,
          }}
        >
          {/* 제목 줄: 왼쪽 제목 / 오른쪽 사진촬영 + 긴급요청 + 닫기 */}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            ref={photoCameraRef}
            style={{ display: "none" }}
            onChange={handlePhotoSelected}
          />
          <div className="stock-issue-head" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, color: accent, fontWeight: 700, fontSize: 15 }}>
              {isConsumable ? <Zap size={18} /> : <ArrowUpFromLine size={18} />}
              {isConsumable ? "소모자재 출고" : "불출 정보 입력"}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                onClick={() => photoCameraRef.current?.click()}
                disabled={uploadingPhoto}
                title="제품 사진 촬영해서 등록"
                style={{
                  display: "flex", alignItems: "center", gap: 4, flexShrink: 0,
                  padding: "5px 9px", borderRadius: 7,
                  border: "1px solid #38BDF866", background: "#38BDF818",
                  color: "#7DD3FC", fontSize: 10.5, fontWeight: 700, whiteSpace: "nowrap",
                  cursor: uploadingPhoto ? "wait" : "pointer", opacity: uploadingPhoto ? 0.6 : 1,
                }}
              >
                <Camera size={12} />{uploadingPhoto ? "등록 중..." : "사진"}
              </button>
              <UrgentRequestButton item={item} requests={urgentRequests} addRequest={addUrgentRequest} notify={notify} size="small" />
              <button type="button" onClick={onClose} aria-label="닫기"
                style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4, display: "flex" }}>
                <X size={20} />
              </button>
            </div>
          </div>

          {/* 사진 (누르면 전체화면 확대) */}
          <div
            className="stock-issue-photo"
            onClick={() => item.image_url && setPhotoZoom(true)}
            style={{ marginBottom: 12, cursor: item.image_url ? "zoom-in" : "default" }}
          >
            {item.image_url ? (
              <img src={item.image_url} alt={item.name} />
            ) : (
              <div style={{ textAlign: "center", color: "#5E86A3" }}>
                <ImageIcon size={30} style={{ marginBottom: 4, opacity: 0.8 }} />
                <div style={{ fontSize: 12 }}>등록된 사진이 없습니다</div>
              </div>
            )}
          </div>
          {item.image_url && <div className="stock-issue-hint">사진을 누르면 크게 볼 수 있어요</div>}
          {pendingOrder && (
            <div style={{
              flexShrink: 0, marginBottom: 10, padding: "9px 12px", borderRadius: 8,
              background: "#A78BFA1a", border: "1px solid #A78BFA77", color: "#C4B5FD",
              fontSize: 12.5, fontWeight: 700, lineHeight: 1.5,
            }}>
              📦 발주 진행중입니다
              <div style={{ fontSize: 11.5, fontWeight: 500, color: "#B9A8F5", marginTop: 2 }}>
                요청일 {pendingOrder.date} · {pendingOrder.qty}{pendingOrder.unit} (입고 대기)
              </div>
            </div>
          )}
          {/* 자재 정보 + 현재고 */}
          <div className="stock-issue-info" style={{ background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8, padding: "10px 12px", marginBottom: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="stock-issue-name" style={{ fontWeight: 700, fontSize: 15, color: "#38BDF8", lineHeight: 1.35, wordBreak: "break-word" }}>{item.name}</div>
                <div className="stock-issue-code" style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 3, wordBreak: "break-all" }}>코드: {item.code}</div>
                <div className="stock-issue-spec" style={{ fontSize: 11.5, color: "#9FB4C7", marginTop: 3, wordBreak: "break-word" }}>규격/사양: {item.spec || "-"}</div>
              </div>
              <div style={{ textAlign: "right", flexShrink: 0, fontFamily: "IBM Plex Mono" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, justifyContent: "flex-end" }}>
                  <Led status={st} size={9} />
                  <span style={{ fontSize: 17, fontWeight: 700, color: Number(item.stock) > 0 ? "#35D08C" : "#EF5350" }}>
                    {item.stock} <span style={{ fontSize: 11 }}>{item.unit}</span>
                  </span>
                </div>
                <div style={{ fontSize: 10.5, color: "#5E86A3", marginTop: 2 }}>현재고</div>
              </div>
            </div>
          </div>

          {/* 입력 */}
          {isConsumable ? (
            <div className="stock-issue-fields" style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
              <div className="out-field-grid">
                <Field label="1. 불출자">
                  <StrictAutocompleteInput value={worker} onChange={setWorker} options={workerOptions.length ? workerOptions : consWorkerOptions} placeholder="불출자 선택" />
                </Field>
                <Field label={`2. 출고 수량 (${item.unit})`}>
                  <input
                    style={{ ...inputStyle, fontWeight: "bold", color: "#FBBF24" }}
                    type="number" min="1" max={item.stock} value={qty}
                    autoFocus={typeof window !== "undefined" && window.innerWidth > 768}
                    onChange={(e) => setQty(e.target.value)} placeholder="수량 입력"
                  />
                </Field>
              </div>
            </div>
          ) : (
            <div className="stock-issue-fields" style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
              <div className="out-field-grid">
                <Field label="1. 호선">
                  {isLocalMode ? (
                    <AutocompleteInput value={ship} onChange={setShip} options={history.ship} placeholder="호선 입력" />
                  ) : (
                    <StrictAutocompleteInput value={ship} onChange={setShip} options={shipOptions} placeholder="호선 선택" />
                  )}
                </Field>
                <Field label="2. 프로젝트">
                  {isLocalMode ? (
                    <AutocompleteInput value={project} onChange={setProject} options={history.project} placeholder="프로젝트 입력" />
                  ) : (
                    <StrictAutocompleteInput value={project} onChange={setProject} options={projectOptions} placeholder="프로젝트 선택" />
                  )}
                </Field>
              </div>
              <div className="out-field-grid">
                <Field label={`3. 불출수량 (${item.unit})`}>
                  <input
                    style={{ ...inputStyle, fontWeight: "bold", color: "#F5A623" }}
                    type="number" min="1" max={item.stock} value={qty}
                    autoFocus={typeof window !== "undefined" && window.innerWidth > 768}
                    onChange={(e) => setQty(e.target.value)} placeholder="수량 입력"
                  />
                </Field>
                <Field label="4. 불출자">
                  {isLocalMode ? (
                    <AutocompleteInput value={worker} onChange={setWorker} options={history.workerAll || history.worker} placeholder="불출자 입력" />
                  ) : (
                    <StrictAutocompleteInput value={worker} onChange={setWorker} options={workerOptions} placeholder="불출자 선택" />
                  )}
                </Field>
              </div>
            </div>
          )}

          {isConsumable ? (
            <div className="stock-issue-actions" style={{ display: "flex", gap: 8 }}>
              <Btn
                onClick={() => submit("출고")}
                disabled={!ready}
                style={{
                  flex: 1,
                  background: ready ? "#FBBF24" : "#1F3B54",
                  border: `1px solid ${ready ? "#FBBF24" : "#1F3B54"}`,
                  color: ready ? "#0A1622" : "#5E86A3",
                  fontWeight: "bold",
                }}
              >
                <ArrowUpFromLine size={16} />{submitting ? "처리 중..." : "소모자재 출고"}
              </Btn>
            </div>
          ) : (
            <div className="stock-issue-actions" style={{ display: "flex", gap: 8 }}>
              <Btn
                onClick={() => submit("정발주")}
                disabled={!ready}
                style={{ flex: 1, background: ready ? "#F5A623" : "#1F3B54", color: ready ? "#0A1622" : "#5E86A3", fontWeight: "bold" }}
              >
                <ArrowUpFromLine size={16} />{submitting ? "처리 중..." : "정발주 출고"}
              </Btn>
              <Btn
                onClick={() => submit("추가건")}
                disabled={!ready}
                style={{ flex: 1, background: ready ? "#38BDF8" : "#1F3B54", border: `1px solid ${ready ? "#38BDF8" : "#1F3B54"}`, color: ready ? "#0A1622" : "#5E86A3", fontWeight: "bold" }}
              >
                <ArrowUpFromLine size={16} />{submitting ? "처리 중..." : "추가건 출고"}
              </Btn>
            </div>
          )}
        </div>
      </div>

      {/* 사진 전체화면 확대 */}
      {photoZoom && (
        <div
          onClick={() => setPhotoZoom(false)}
          style={{
            position: "fixed", inset: 0, zIndex: 2000, background: "rgba(0,0,0,0.9)",
            display: "flex", alignItems: "center", justifyContent: "center", padding: 12, cursor: "zoom-out",
          }}
        >
          <img src={item.image_url} alt={item.name}
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: "96vw", maxHeight: "92vh", objectFit: "contain", borderRadius: 10 }} />
          <button type="button" onClick={() => setPhotoZoom(false)} aria-label="확대 사진 닫기"
            style={{ position: "fixed", top: 16, right: 16, width: 42, height: 42, borderRadius: 999, border: "1px solid #5E86A3", background: "#0F2233", color: "#E7EEF5", fontSize: 24, cursor: "pointer" }}>
            ×
          </button>
        </div>
      )}
    </>
  );
}
/* ---------------- 재고 조회 ---------------- */
/* ---------------- 재고조회: 작업 선택 메뉴 + 반납 / 차용 / 입고 팝업 ---------------- */
// 모바일 뒤로가기 / PC ESC 키로 팝업 닫기 (기존 불출 팝업과 같은 방식)
function useModalBackClose(onClose) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    window.history.pushState({ modal: "stockAction" }, "", window.location.href);
    window.__mroBackLayers = (window.__mroBackLayers || 0) + 1;
    const handlePop = () => { closeRef.current(); };
    const handleKey = (e) => { if (e.key === "Escape") closeRef.current(); };
    window.addEventListener("popstate", handlePop);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("popstate", handlePop);
      window.removeEventListener("keydown", handleKey);
      setTimeout(() => {
        window.__mroBackLayers = Math.max(0, (window.__mroBackLayers || 0) - 1);
      }, 0);
    };
  }, []);
}

// 팝업 공통 틀: 제목 + 자재 정보 + 현재고
function StockActionShell({ item, title, icon: Icon, color, onClose, children }) {
  useModalBackClose(onClose);
  const st = statusOf(item);
  return (
    <div
      onClick={onClose}
      className="app-modal-overlay"
      style={{
        position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)",
        display: "flex", alignItems: "center", justifyContent: "center", zIndex: 160, padding: 12,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%", maxWidth: 440, maxHeight: "94dvh", overflowY: "auto",
          background: "#0F2233", border: `1px solid ${color}55`, borderRadius: 14, padding: 16,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, color, fontWeight: 700, fontSize: 15 }}>
            <Icon size={18} />{title}
          </div>
          <button
            type="button" onClick={onClose} aria-label="닫기"
            style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4, display: "flex" }}
          >
            <X size={20} />
          </button>
        </div>

        <div style={{ background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8, padding: "10px 12px", marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
            {item.image_url && (
              <img src={item.image_url} alt="" style={{ width: 44, height: 44, borderRadius: 6, objectFit: "cover", flexShrink: 0 }} />
            )}
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 14.5, color: "#38BDF8", lineHeight: 1.35, wordBreak: "break-word" }}>{item.name}</div>
              <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 3, wordBreak: "break-all" }}>코드: {item.code}</div>
              <div style={{ fontSize: 11.5, color: "#9FB4C7", marginTop: 3, wordBreak: "break-word" }}>규격/사양: {item.spec || "-"}</div>
            </div>
            <div style={{ textAlign: "right", flexShrink: 0, fontFamily: "IBM Plex Mono" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, justifyContent: "flex-end" }}>
                <Led status={st} size={9} />
                <span style={{ fontSize: 17, fontWeight: 700, color: Number(item.stock) > 0 ? "#35D08C" : "#EF5350" }}>
                  {item.stock} <span style={{ fontSize: 11 }}>{item.unit}</span>
                </span>
              </div>
              <div style={{ fontSize: 10.5, color: "#5E86A3", marginTop: 2 }}>현재고</div>
            </div>
          </div>
        </div>

        {children}
      </div>
    </div>
  );
}

/* ---- 작업 선택 메뉴 ---- */
function StockActionMenu({ item, onPick, onClose }) {
  const stock = Number(item.stock) || 0;
  const blocked = !!item.blocked; // 사용금지 품목
  const actions = [
    { id: "out", label: "불출 입력", desc: "호선·프로젝트로 출고", icon: ArrowUpFromLine, color: "#F5A623", disabled: stock <= 0 || blocked },
    { id: "return", label: "반납 입력", desc: "자재를 재고로 반납", icon: RotateCcw, color: "#22D3EE", disabled: false },
    { id: "borrow", label: "차용 입력", desc: "잠시 빌려가기", icon: Repeat, color: "#FB7185", disabled: stock <= 0 || blocked },
    { id: "in", label: "입고 입력", desc: "재고 수량 늘리기", icon: ArrowDownToLine, color: "#35D08C", disabled: blocked },
  ];
  return (
    <StockActionShell item={item} title={blocked ? "🚫 사용금지 품목 (입고 · 불출 · 차용 불가)" : "어떤 작업을 할까요?"} icon={Package} color={blocked ? "#EF5350" : "#38BDF8"} onClose={onClose}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        {actions.map((a) => {
          const Icon = a.icon;
          return (
            <button
              key={a.id}
              type="button"
              disabled={a.disabled}
              onClick={() => onPick(a.id)}
              style={{
                display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6,
                padding: "18px 8px", borderRadius: 12, cursor: a.disabled ? "not-allowed" : "pointer",
                border: `1px solid ${a.color}66`, background: `${a.color}14`,
                opacity: a.disabled ? 0.4 : 1, minWidth: 0,
              }}
            >
              <Icon size={26} color={a.color} />
              <span style={{ fontSize: 14.5, fontWeight: 800, color: a.color }}>{a.label}</span>
              <span style={{ fontSize: 10.5, color: "#7F97AC", textAlign: "center", lineHeight: 1.3 }}>
                {a.disabled ? (blocked ? "사용금지" : "재고 없음") : a.desc}
              </span>
            </button>
          );
        })}
      </div>
    </StockActionShell>
  );
}

/* ---- 반납 입력 팝업 ---- */
function StockReturnModal({ item, outFormSettings, notify, reloadItems, reloadTxs, onClose }) {
  const shipOptions = outFormSettings?.ships || [];
  const projectOptions = outFormSettings?.projects || [];
  const workerOptions = outFormSettings?.workers || [];
  const isLocalMode = (() => {
    try { return localStorage.getItem(OUT_INPUT_MODE_KEY) === "local"; } catch { return false; }
  })();
  const { history, addToHistory } = useOutLocalHistory();

  const [ship, setShip] = useState(isLocalMode ? (history.ship[0] || "") : "");
  const [project, setProject] = useState(isLocalMode ? (history.project[0] || "") : "");
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState(RETURN_REASONS[0]);
  const [worker, setWorker] = useState(isLocalMode ? (history.worker[0] || "") : "");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const qtyNum = Number(qty);
  const ready = !submitting && qtyNum > 0 && !!String(worker).trim();

  const submit = async () => {
    if (submitting) return;
    if (!qtyNum || qtyNum <= 0) { notify("반납 수량을 입력해주세요.", "err"); return; }
    if (!String(worker).trim()) { notify("반납자를 입력해주세요.", "err"); return; }
    if (!supabase) { notify("Supabase가 연결되어 있지 않습니다.", "err"); return; }

    const msg =
      `다음 내용으로 반납하시겠습니까?\n\n` +
      `자재: ${item.name}\n수량: ${qtyNum}${item.unit}\n` +
      `호선: ${String(ship).trim() || "-"}\n프로젝트: ${String(project).trim() || "-"}\n` +
      `사유: ${reason}\n반납자: ${String(worker).trim()}`;
    if (!window.confirm(msg)) return;

    setSubmitting(true);
    try {
      const tx = {
        id: uid("RET"),
        type: "return",
        itemCode: item.code,
        itemName: item.name,
        unit: item.unit,
        qty: qtyNum,
        shipNo: String(ship).trim(),
        project: String(project).trim(),
        reason,
        worker: String(worker).trim(),
        note: note.trim(),
        linkedOutTxId: null,
        at: nowStr(),
        deleted: false,
      };
      await applyStockTransactionsAtomic([{ code: item.code, delta: qtyNum, tx }]);
      try {
        await reloadItems?.();
        await reloadTxs?.();
      } catch (e) {
        console.error("반납 후 새로고침 실패:", e);
      }
      addToHistory("ship", ship);
      addToHistory("project", project);
      addToHistory("worker", worker);
      notify(`${item.name} ${qtyNum}${item.unit} 반납 완료 · 재고 반영`, "ok");
      onClose();
    } catch (e) {
      console.error(e);
      notify(`반납 실패: ${e?.message || e}`, "err");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <StockActionShell item={item} title="반납 입력" icon={RotateCcw} color="#22D3EE" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
        <div className="out-field-grid">
          <Field label="호선 (선택)">
            {isLocalMode ? (
              <AutocompleteInput value={ship} onChange={setShip} options={history.ship} placeholder="호선 입력" />
            ) : (
              <StrictAutocompleteInput value={ship} onChange={setShip} options={shipOptions} placeholder="호선 선택" />
            )}
          </Field>
          <Field label="프로젝트 (선택)">
            {isLocalMode ? (
              <AutocompleteInput value={project} onChange={setProject} options={history.project} placeholder="프로젝트 입력" />
            ) : (
              <StrictAutocompleteInput value={project} onChange={setProject} options={projectOptions} placeholder="프로젝트 선택" />
            )}
          </Field>
        </div>
        <div style={{ fontSize: 10.5, color: "#5E86A3", marginTop: -4 }}>
          호선불출관리에 반영하려면 호선과 프로젝트를 함께 입력하세요.
        </div>

        <div className="out-field-grid">
          <Field label={`반납 수량 (${item.unit})`}>
            <input
              style={{ ...inputStyle, fontWeight: "bold", color: "#22D3EE" }}
              type="number" min="1" value={qty}
              autoFocus={typeof window !== "undefined" && window.innerWidth > 768}
              onChange={(e) => setQty(e.target.value)} placeholder="수량 입력"
            />
          </Field>
          <Field label="반납 사유">
            <Select value={reason} onChange={(e) => setReason(e.target.value)} options={RETURN_REASONS} />
          </Field>
        </div>

        <Field label="반납자">
          {isLocalMode ? (
            <AutocompleteInput value={worker} onChange={setWorker} options={history.worker} placeholder="반납자 입력" />
          ) : (
            <StrictAutocompleteInput value={worker} onChange={setWorker} options={workerOptions} placeholder="반납자 선택" />
          )}
        </Field>

        <Field label="비고 (선택)">
          <input style={inputStyle} value={note} onChange={(e) => setNote(e.target.value)} placeholder="예: 규격 상이로 미사용" />
        </Field>
      </div>

      <Btn
        onClick={submit}
        disabled={!ready}
        style={{
          width: "100%", fontWeight: "bold",
          background: ready ? "#22D3EE" : "#1F3B54",
          border: `1px solid ${ready ? "#22D3EE" : "#1F3B54"}`,
          color: ready ? "#0A1622" : "#5E86A3",
        }}
      >
        <RotateCcw size={16} />{submitting ? "처리 중..." : "반납 확정"}
      </Btn>
    </StockActionShell>
  );
}

/* ---- 차용 입력 팝업 ---- */
function StockBorrowModal({ item, outFormSettings, notify, reloadItems, reloadTxs, onClose }) {
  const workerOptions = outFormSettings?.workers || [];
  const { history, addToHistory } = useOutLocalHistory();
  const borrowerOptions = Array.from(new Set([...history.worker, ...workerOptions]));

  const [qty, setQty] = useState("");
  const [borrower, setBorrower] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const qtyNum = Number(qty);
  const ready = !submitting && qtyNum > 0 && !!String(borrower).trim();

  const submit = async () => {
    if (submitting) return;
    if (!qtyNum || qtyNum <= 0) { notify("차용 수량을 입력해주세요.", "err"); return; }
    if (qtyNum > Number(item.stock)) { notify("현재고보다 많은 수량은 차용할 수 없습니다.", "err"); return; }
    if (!String(borrower).trim()) { notify("차용자를 입력해주세요.", "err"); return; }
    if (!supabase) { notify("Supabase가 연결되어 있지 않습니다.", "err"); return; }

    const msg =
      `다음 내용으로 차용 등록하시겠습니까?\n\n` +
      `자재: ${item.name}\n수량: ${qtyNum}${item.unit}\n차용자: ${String(borrower).trim()}\n` +
      `반납예정일: ${dueDate || "-"}\n\n재고에서 ${qtyNum}${item.unit}가 차감됩니다.`;
    if (!window.confirm(msg)) return;

    setSubmitting(true);
    try {
      const meta = { note: note.trim(), dueDate: dueDate || "" };
      const tx = {
        id: uid("BOR"),
        type: "borrow",
        itemCode: item.code,
        itemName: item.name,
        unit: item.unit,
        qty: qtyNum,
        shipNo: "",
        project: "",
        worker: String(borrower).trim(),
        reason: `MRO_BORROW_META:${encodeURIComponent(JSON.stringify(meta))}`,
        at: nowStr(),
        deleted: false,
      };
      await applyStockTransactionsAtomic([{ code: item.code, delta: -qtyNum, tx }]);
      try {
        await reloadItems?.();
        await reloadTxs?.();
      } catch (e) {
        console.error("차용 후 새로고침 실패:", e);
      }
      addToHistory("worker", borrower);
      notify(`${item.name} ${qtyNum}${item.unit} 차용 등록 완료`, "ok");
      onClose();
    } catch (e) {
      console.error(e);
      notify(`차용 등록 실패: ${e?.message || e}`, "err");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <StockActionShell item={item} title="차용 입력" icon={Repeat} color="#FB7185" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
        <div className="out-field-grid">
          <Field label={`차용 수량 (${item.unit})`}>
            <input
              style={{ ...inputStyle, fontWeight: "bold", color: "#FB7185" }}
              type="number" min="1" max={item.stock} value={qty}
              autoFocus={typeof window !== "undefined" && window.innerWidth > 768}
              onChange={(e) => setQty(e.target.value)} placeholder="수량 입력"
            />
          </Field>
          <Field label="차용자">
            <AutocompleteInput value={borrower} onChange={setBorrower} options={borrowerOptions} placeholder="이름 입력 또는 선택" />
          </Field>
        </div>
        <Field label="반납 예정일 (선택)">
          <input style={inputStyle} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </Field>
        <Field label="메모 (선택)">
          <input style={inputStyle} value={note} onChange={(e) => setNote(e.target.value)} placeholder="예: 시험용으로 임시 사용" />
        </Field>
      </div>

      <Btn
        onClick={submit}
        disabled={!ready}
        style={{
          width: "100%", fontWeight: "bold",
          background: ready ? "#FB7185" : "#1F3B54",
          border: `1px solid ${ready ? "#FB7185" : "#1F3B54"}`,
          color: ready ? "#0A1622" : "#5E86A3",
        }}
      >
        <Repeat size={16} />{submitting ? "처리 중..." : "차용 확정"}
      </Btn>
    </StockActionShell>
  );
}

/* ---- 입고 입력 팝업 ---- */
function StockInboundModal({ item, outFormSettings, notify, reloadItems, reloadTxs, onClose }) {
  const shipOptions = outFormSettings?.ships || [];
  const workerOptions = outFormSettings?.workers || [];
  const { history, addToHistory } = useOutLocalHistory();
  const receiverOptions = Array.from(new Set([...history.worker, ...workerOptions]));
  const shipChoices = Array.from(new Set([...history.ship, ...shipOptions]));
  const isRaw = getMaterialType(item.code) === "raw"; // 원자재는 호선 필수

  const [qty, setQty] = useState("");
  const [worker, setWorker] = useState(history.worker[0] || "");
  const [ship, setShip] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const qtyNum = Number(qty);
  const ready = !submitting && qtyNum > 0 && !!String(worker).trim() && (!isRaw || !!String(ship).trim());
  const afterStock = (Number(item.stock) || 0) + (qtyNum > 0 ? qtyNum : 0);

  const submit = async () => {
    if (submitting) return;
    if (!qtyNum || qtyNum <= 0) { notify("입고 수량을 입력해주세요.", "err"); return; }
    if (!String(worker).trim()) { notify("수령자를 입력해주세요.", "err"); return; }
    if (isRaw && !String(ship).trim()) { notify("원자재 입고 호선을 입력해주세요.", "err"); return; }
    if (!supabase) { notify("Supabase가 연결되어 있지 않습니다.", "err"); return; }

    const msg =
      `다음 내용으로 입고하시겠습니까?\n\n` +
      `자재: ${item.name}\n코드: ${item.code}\n수량: ${qtyNum}${item.unit}\n` +
      (isRaw ? `호선: ${String(ship).trim()}\n` : "") +
      `수령자: ${String(worker).trim()}\n\n` +
      `현재고 ${item.stock}${item.unit} → 입고 후 ${afterStock}${item.unit}`;
    if (!window.confirm(msg)) return;

    setSubmitting(true);
    try {
      const tx = {
        id: uid("IN"),
        type: "in",
        itemCode: item.code,
        itemName: item.name,
        spec: item.spec || "",
        unit: item.unit,
        qty: qtyNum,
        worker: String(worker).trim(),
        shipNo: isRaw ? String(ship).trim() : undefined,
        at: nowStr(),
        deleted: false,
      };
      await applyStockTransactionsAtomic([{ code: item.code, delta: qtyNum, tx }]);
      try {
        await reloadItems?.();
        await reloadTxs?.();
      } catch (e) {
        console.error("입고 후 새로고침 실패:", e);
      }
      addToHistory("worker", worker);
      if (isRaw) addToHistory("ship", ship);
      notify(`${item.name} ${qtyNum}${item.unit} 입고 완료`, "ok");
      onClose();
    } catch (e) {
      console.error(e);
      notify(`입고 실패: ${e?.message || e}`, "err");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <StockActionShell item={item} title="입고 입력" icon={ArrowDownToLine} color="#35D08C" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
        {isRaw && (
          <Field label="호선 *">
            <AutocompleteInput value={ship} onChange={setShip} options={shipChoices} placeholder="예: 3527" />
          </Field>
        )}
        <div className="out-field-grid">
          <Field label={`입고 수량 (${item.unit})`}>
            <input
              style={{ ...inputStyle, fontWeight: "bold", color: "#35D08C" }}
              type="number" min="1" value={qty}
              autoFocus={typeof window !== "undefined" && window.innerWidth > 768}
              onChange={(e) => setQty(e.target.value)} placeholder="수량 입력"
            />
          </Field>
          <Field label="수령자">
            <AutocompleteInput value={worker} onChange={setWorker} options={receiverOptions} placeholder="이름 입력 또는 선택" />
          </Field>
        </div>
        <div style={{
          display: "flex", justifyContent: "space-between", padding: "9px 12px", borderRadius: 8,
          background: "#0B1C2C", border: "1px solid #1F3B54", fontSize: 12.5, fontFamily: "IBM Plex Mono",
        }}>
          <span style={{ color: "#7F97AC" }}>현재고 → 입고 후</span>
          <b style={{ color: "#35D08C" }}>{item.stock}{item.unit} → {afterStock}{item.unit}</b>
        </div>
      </div>

      <Btn
        onClick={submit}
        disabled={!ready}
        style={{
          width: "100%", fontWeight: "bold",
          background: ready ? "#35D08C" : "#1F3B54",
          border: `1px solid ${ready ? "#35D08C" : "#1F3B54"}`,
          color: ready ? "#0A1622" : "#5E86A3",
        }}
      >
        <ArrowDownToLine size={16} />{submitting ? "처리 중..." : "입고 확정"}
      </Btn>
    </StockActionShell>
  );
}

function StockView({ items, saveItems, onSelectItem, notify, urgentRequests, addUrgentRequest, outFormSettings, reloadItems, reloadTxs }) {
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [memoDrafts, setMemoDrafts] = useState({});
  const [editingMemos, setEditingMemos] = useState({});
  const [zoomedImage, setZoomedImage] = useState(null);
  const [stockRenderLimit, setStockRenderLimit] = useState(200);
  const [issueItem, setIssueItem] = useState(null);
  const [actionItem, setActionItem] = useState(null);   // 작업 선택 메뉴
  const [activeAction, setActiveAction] = useState(null); // { type: "return" | "borrow" | "in", item }
  const liveOf = (it) => items.find((i) => String(i.code).trim() === String(it.code).trim()) || it;
  const { isFavorite, toggleFavorite } = useFavoriteItems(notify);

  // 자재마스터에 실제 지정된 카테고리만 자동으로 필터 버튼으로 표시합니다.
  const categoryOptions = useMemo(() => {
    const set = new Set();
    items.forEach((item) => {
      const value = String(item.category || "").trim();
      if (value) set.add(value);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, "ko"));
  }, [items]);

  useEffect(() => {
    if (categoryFilter !== "all" && !categoryOptions.includes(categoryFilter)) {
      setCategoryFilter("all");
    }
  }, [categoryFilter, categoryOptions]);

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      const matchSearch =
  !search ||
  item.name.toLowerCase().includes(search.toLowerCase()) ||
  item.code.toLowerCase().includes(search.toLowerCase()) ||
  (item.item_no && String(item.item_no).toLowerCase().includes(search.toLowerCase())) ||
  (item.manufacturer && item.manufacturer.toLowerCase().includes(search.toLowerCase())) ||
  (item.memo && item.memo.toLowerCase().includes(search.toLowerCase()));

      const itemCategory = String(item.category || "").trim();
      const matchCategory =
        categoryFilter === "all" || itemCategory === categoryFilter;

      return matchSearch && matchCategory;
    });
  }, [items, search, categoryFilter]);

  // 전체 1만 건을 한 번에 DOM에 그리지 않고 200개씩 표시
  const visibleStockItems = useMemo(
    () => filteredItems.slice(0, stockRenderLimit),
    [filteredItems, stockRenderLimit]
  );

  useEffect(() => {
    setStockRenderLimit(200);
  }, [search, categoryFilter]);

  const handleCardClick = (item) => {
    setActionItem(item);
  };

  const handleMemoEdit = (code) => {
    setEditingMemos((prev) => ({ ...prev, [code]: true }));
    setMemoDrafts((prev) => ({ ...prev, [code]: String(items.find((i) => i.code === code)?.memo || "") }));
  };

  const handleMemoChange = (code, value) => {
    setMemoDrafts((prev) => ({ ...prev, [code]: value }));
  };

  const handleMemoSave = async (item, value) => {
    const nextMemo = String(value ?? "").trim();
    const currentMemo = String(item.memo ?? "").trim();
    if (nextMemo === currentMemo) {
      setMemoDrafts((prev) => { const next = { ...prev }; delete next[item.code]; return next; });
      setEditingMemos((prev) => { const next = { ...prev }; delete next[item.code]; return next; });
      return;
    }

    try {
      if (supabase) {
        const { error } = await supabase
          .from("items")
          .update({ memo: nextMemo })
          .eq("code", item.code);
        if (error) throw error;
      }

      const nextItems = items.map((i) =>
        i.code === item.code ? { ...i, memo: nextMemo } : i
      );
      await saveItems(nextItems);
      setMemoDrafts((prev) => { const next = { ...prev }; delete next[item.code]; return next; });
      setEditingMemos((prev) => { const next = { ...prev }; delete next[item.code]; return next; });
      notify("명칭/메모가 저장되었습니다.", "ok");
    } catch (e) {
      console.error("Stock memo save error:", e);
      notify("명칭/메모 저장에 실패했습니다.", "err");
    }
  };

  return (
    <div className="fixed-frame">
      <Header title="재고 현황 조회" subtitle="전체 자재 실시간 재고 및 안전재고 파악 (자재 클릭 시 불출·반납·차용·입고 선택)" />

      <Card style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              style={{ ...inputStyle, flex: 1 }}
              placeholder="자재명, 코드, 제조사 검색..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <Btn variant="subtle" onClick={() => setSearch("")}>초기화</Btn>
            )}
          </div>

          <div style={{ display: "flex", gap: 6, overflowX: "auto" }}>
            {[
              { id: "all", label: "전체" },
              ...categoryOptions.map((category) => ({ id: category, label: category })),
            ].map((f) => (
              <button
                key={f.id}
                onClick={() => setCategoryFilter(f.id)}
                style={{
                  padding: "6px 12px", borderRadius: 6, fontSize: 12, fontWeight: "bold",
                  border: categoryFilter === f.id ? "1px solid #38BDF8" : "1px solid #1F3B54",
                  background: categoryFilter === f.id ? "#1E3A5F" : "#0B1C2C",
                  color: categoryFilter === f.id ? "#38BDF8" : "#7F97AC",
                  cursor: "pointer", whiteSpace: "nowrap",
                }}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {filteredItems.length === 0 ? (
        <Card style={{ padding: 20 }}>
          <EmptyState icon={Package} text="검색 결과가 없습니다." color="#5E86A3" />
        </Card>
      ) : (
        <div className="fixed-scroll" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {visibleStockItems.map((item) => {
            const st = statusOf(item);
            return (
              <Card
                key={item.code}
                className={`stock-card st-${st}`}
                style={{ padding: "8px 14px", cursor: "pointer" }}
                onClick={() => handleCardClick(item)}
              >
                                {/* PC: 컴팩트 한 줄 레이아웃 */}
                <div className="stock-card-pc-layout" style={{ display: "flex", alignItems: "center", gap: 12, textAlign: "left" }}>
                  {item.image_url ? (
                    <img
                      src={item.image_url}
                      alt={item.name}
                      onClick={(e) => { e.stopPropagation(); setZoomedImage(item.image_url); }}
                      title="사진 확대 보기"
                      style={{ width: 40, height: 40, borderRadius: 6, objectFit: "cover", flexShrink: 0, cursor: "zoom-in" }}
                    />
                  ) : (
                    <div style={{ width: 40, height: 40, borderRadius: 6, background: "#0B1C2C", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                      <ImageIcon size={16} color="#5E86A3" />
                    </div>
                  )}

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <Led status={st} size={9} />
                      <span
                        title={item.name}
                        style={{ fontWeight: 700, fontSize: 13.5, color: "#38BDF8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                      >
                        {item.name}
                      </span>
                    </div>
                    <div
                      title={`코드: ${item.code} · 규격/사양: ${item.spec || "-"}`}
                      style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                    >
                      {item.code} · {item.spec || "-"}{item.manufacturer ? ` · ${item.manufacturer}` : ""}
                    </div>
                  </div>

                  <div className="stock-pc-note-wrap" onClick={(e) => e.stopPropagation()} style={{ flex: "0 0 240px", maxWidth: 240 }}>
                    {editingMemos[item.code] ? (
                      <input
                        type="text"
                        className="stock-pc-note"
                        placeholder="명칭 / 메모 입력"
                        aria-label={`${item.name} 명칭 또는 메모 입력`}
                        autoFocus
                        value={Object.prototype.hasOwnProperty.call(memoDrafts, item.code) ? memoDrafts[item.code] : (item.memo || "")}
                        onChange={(e) => handleMemoChange(item.code, e.target.value)}
                        onBlur={(e) => handleMemoSave(item, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            e.currentTarget.blur();
                          }
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : (
                      <div className="stock-pc-note-closed">
                        <span className={item.memo ? "stock-pc-note-text" : "stock-pc-note-empty"} title={item.memo || "명칭 / 메모 없음"}>
                          {item.memo || "명칭 / 메모 없음"}
                        </span>
                        <button
                          type="button"
                          className="stock-pc-note-edit"
                          onClick={(e) => { e.stopPropagation(); handleMemoEdit(item.code); }}
                        >
                          수정
                        </button>
                      </div>
                    )}
                  </div>

                  <div style={{ textAlign: "right", fontFamily: "IBM Plex Mono", flex: "0 0 110px" }}>
                    <div style={{ fontSize: 15, fontWeight: 700, color: st === "danger" ? "#EF5350" : st === "warn" ? "#F5A623" : "#35D08C" }}>
                      {item.stock} <span style={{ fontSize: 10.5 }}>{item.unit}</span>
                    </div>
                    <div style={{ fontSize: 10, color: "#5E86A3", marginTop: 1 }}>안전 {item.safety} {item.unit}</div>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); toggleFavorite(item.code); }}
                    aria-label="즐겨찾기 토글"
                    style={{ flexShrink: 0, background: "none", border: "none", cursor: "pointer", padding: 4, display: "flex", alignItems: "center", justifyContent: "center" }}
                  >
                    <Star
                      size={18}
                      color={isFavorite(item.code) ? "#F5A623" : "#3E5975"}
                      fill={isFavorite(item.code) ? "#F5A623" : "none"}
                    />
                  </button>
                </div>

                {/* 모바일 전용: 사진 → 품명 / 사양·규격 → 메모·수량·즐겨찾기 */}
                <div className="stock-card-mobile-layout">
                  <div className="stock-mobile-top">
                    {item.image_url ? (
                      <img
                        src={item.image_url}
                        alt={item.name}
                        className="stock-mobile-image"
                        onClick={(e) => { e.stopPropagation(); setZoomedImage(item.image_url); }}
                        title="사진 확대 보기"
                        style={{ cursor: "zoom-in" }}
                      />
                    ) : (
                      <div className="stock-mobile-image stock-mobile-image-empty">
                        <ImageIcon size={22} color="#5E86A3" />
                      </div>
                    )}
                    <div className="stock-mobile-info">
                      <div className="stock-mobile-name-row">
                        <Led status={st} size={9} />
                        <span className="stock-mobile-name" title={item.name}>{item.name}</span>
                      </div>
                      <div className="stock-mobile-code">{item.code}</div>
                      <div className="stock-mobile-spec">
                        {item.spec ? item.spec : "규격 정보 없음"}{item.manufacturer ? ` · ${item.manufacturer}` : ""}
                      </div>
                    </div>
                  </div>

                  <div className="stock-mobile-bottom" onClick={(e) => e.stopPropagation()}>
                    {editingMemos[item.code] ? (
                      <input
                        type="text"
                        className="stock-mobile-note"
                        placeholder="명칭 / 메모 입력"
                        aria-label={`${item.name} 명칭 또는 메모 입력`}
                        autoFocus
                        value={Object.prototype.hasOwnProperty.call(memoDrafts, item.code) ? memoDrafts[item.code] : (item.memo || "")}
                        onChange={(e) => handleMemoChange(item.code, e.target.value)}
                        onBlur={(e) => handleMemoSave(item, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            e.currentTarget.blur();
                          }
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : (
                      <div className="stock-mobile-note-closed">
                        <span className={item.memo ? "stock-mobile-note-text" : "stock-mobile-note-empty"} title={item.memo || "명칭 / 메모 없음"}>
                          {item.memo || "명칭 / 메모 없음"}
                        </span>
                        <button
                          type="button"
                          className="stock-mobile-note-edit"
                          onClick={(e) => { e.stopPropagation(); handleMemoEdit(item.code); }}
                        >
                          수정
                        </button>
                      </div>
                    )}
                    <div className="stock-mobile-actions">
                      <div className="stock-mobile-quantity" style={{
                        color: st === "danger" ? "#EF5350" : st === "warn" ? "#F5A623" : "#35D08C",
                      }}>
                        {item.stock} <span>{item.unit}</span>
                        <div className="stock-mobile-safe">안전 {item.safety} {item.unit}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleFavorite(item.code)}
                        aria-label="즐겨찾기 토글"
                        className="stock-mobile-favorite"
                      >
                        <Star
                          size={20}
                          color={isFavorite(item.code) ? "#F5A623" : "#3E5975"}
                          fill={isFavorite(item.code) ? "#F5A623" : "none"}
                        />
                      </button>
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <style>{`
        .stock-card-mobile-layout { display: none; }
        .stock-pc-note-wrap { flex: 1; min-width: 0; max-width: 70%; }
        .stock-pc-note {
          width: 100%; box-sizing: border-box; height: 34px; padding: 7px 10px;
          border-radius: 7px; border: 1px solid #274460; background: #0B1C2C;
          color: #E7EEF5; outline: none; font-size: 15px;
        }
        .stock-pc-note::placeholder { color: #5E86A3; }
        .stock-pc-note:focus { border-color: #38BDF8; }
        .stock-pc-note-closed {
          width: 100%; box-sizing: border-box; height: 34px; display: flex; align-items: center;
          gap: 8px; padding: 0 5px 0 10px; border-radius: 7px; border: 1px solid #274460; background: #0B1C2C;
        }
        .stock-pc-note-text, .stock-pc-note-empty {
          flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
          font-size: 15px; line-height: 1.2;
        }
        .stock-pc-note-text { color: #E7EEF5; }
        .stock-pc-note-empty { color: #5E86A3; }
        .stock-pc-note-edit {
          flex-shrink: 0; border: 1px solid #315775; background: #122B40; color: #8FCBE8;
          border-radius: 5px; padding: 4px 8px; font-size: 12px; cursor: pointer;
        }
        .stock-pc-note-edit:hover { border-color: #38BDF8; color: #38BDF8; }

        @media (max-width: 768px) {
          .stock-card-pc-layout { display: none !important; }
          .stock-card-mobile-layout {
            display: flex;
            flex-direction: column;
            gap: 10px;
          }
          .stock-mobile-top {
            display: flex;
            align-items: flex-start;
            gap: 10px;
            min-width: 0;
          }
          .stock-mobile-image {
            width: 58px;
            height: 58px;
            border-radius: 8px;
            object-fit: cover;
            flex: 0 0 58px;
          }
          .stock-mobile-image-empty {
            background: #0B1C2C;
            display: flex;
            align-items: center;
            justify-content: center;
          }
          .stock-mobile-info {
            min-width: 0;
            flex: 1;
            padding-top: 1px;
          }
          .stock-mobile-name-row {
            display: flex;
            align-items: flex-start;
            gap: 6px;
            min-width: 0;
          }
          .stock-mobile-name {
            font-weight: 700;
            font-size: 14px;
            line-height: 1.35;
            color: #38BDF8;
            word-break: break-word;
            white-space: normal;
          }
          .stock-mobile-spec {
            margin-top: 7px;
            font-size: 11.5px;
            line-height: 1.4;
            color: #7F97AC;
            word-break: break-word;
            white-space: normal;
          }
          .stock-mobile-bottom {
            display: flex;
            align-items: center;
            gap: 10px;
            min-width: 0;
            padding-top: 2px;
          }
          .stock-mobile-note {
            flex: 1;
            min-width: 0;
            height: 34px;
            padding: 7px 9px;
            border-radius: 7px;
            border: 1px solid #274460;
            background: #0B1C2C;
            color: #E7EEF5;
            outline: none;
            font-size: 15px;
          }
          .stock-mobile-note::placeholder { color: #5E86A3; }
          .stock-mobile-note:focus { border-color: #38BDF8; }
          .stock-mobile-note-closed {
            flex: 1;
            min-width: 0;
            height: 34px;
            display: flex;
            align-items: center;
            gap: 7px;
            padding: 0 5px 0 10px;
            border-radius: 7px;
            border: 1px solid #274460;
            background: #0B1C2C;
          }
          .stock-mobile-note-text,
          .stock-mobile-note-empty {
            flex: 1;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            font-size: 15px;
          }
          .stock-mobile-note-text { color: #E7EEF5; }
          .stock-mobile-note-empty { color: #5E86A3; }
          .stock-mobile-note-edit {
            flex: 0 0 auto;
            border: 0;
            border-radius: 5px;
            padding: 4px 8px;
            background: #16344D;
            color: #38BDF8;
            font-size: 12px;
            cursor: pointer;
          }
          .stock-mobile-actions {
            display: flex;
            align-items: center;
            justify-content: flex-end;
            gap: 7px;
            flex-shrink: 0;
          }
          .stock-mobile-quantity {
            font-family: "IBM Plex Mono", monospace;
            font-size: 16px;
            font-weight: 700;
            white-space: nowrap;
          }
          .stock-mobile-quantity span {
            font-size: 10.5px;
            font-weight: 500;
          }
          .stock-mobile-favorite {
            width: 32px;
            height: 32px;
            padding: 0;
            border: none;
            background: none;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
          }
        }
      `}</style>
      {actionItem && (
        <StockActionMenu
          item={liveOf(actionItem)}
          onClose={() => setActionItem(null)}
          onPick={(type) => {
            const target = actionItem;
            setActionItem(null);
            if (type === "out") setIssueItem(target);
            else setActiveAction({ type, item: target });
          }}
        />
      )}
      {activeAction?.type === "return" && (
        <StockReturnModal
          item={liveOf(activeAction.item)}
          outFormSettings={outFormSettings}
          notify={notify}
          reloadItems={reloadItems}
          reloadTxs={reloadTxs}
          onClose={() => setActiveAction(null)}
        />
      )}
      {activeAction?.type === "borrow" && (
        <StockBorrowModal
          item={liveOf(activeAction.item)}
          outFormSettings={outFormSettings}
          notify={notify}
          reloadItems={reloadItems}
          reloadTxs={reloadTxs}
          onClose={() => setActiveAction(null)}
        />
      )}
      {activeAction?.type === "in" && (
        <StockInboundModal
          item={liveOf(activeAction.item)}
          outFormSettings={outFormSettings}
          notify={notify}
          reloadItems={reloadItems}
          reloadTxs={reloadTxs}
          onClose={() => setActiveAction(null)}
        />
      )}
      {issueItem && (
        <StockIssueModal
          item={items.find((i) => String(i.code).trim() === String(issueItem.code).trim()) || issueItem}
          outFormSettings={outFormSettings}
          notify={notify}
          reloadItems={reloadItems}
          reloadTxs={reloadTxs}
          urgentRequests={urgentRequests}
          addUrgentRequest={addUrgentRequest}
          onClose={() => setIssueItem(null)}
        />
      )}
      {filteredItems.length > visibleStockItems.length && (
        <div style={{ display: "flex", justifyContent: "center", padding: 10 }}>
          <Btn variant="subtle" onClick={() => setStockRenderLimit((prev) => prev + 200)}>
            더 보기 ({visibleStockItems.length} / {filteredItems.length})
          </Btn>
        </div>
      )}

      {zoomedImage && (
        <div
          onClick={() => setZoomedImage(null)}
          style={{
            position: "fixed", inset: 0, zIndex: 2000, background: "rgba(0,0,0,0.86)",
            display: "flex", alignItems: "center", justifyContent: "center", padding: 20, cursor: "zoom-out"
          }}
          role="button"
          tabIndex={0}
          aria-label="확대 사진 닫기"
          onKeyDown={(e) => { if (e.key === "Escape" || e.key === "Enter") setZoomedImage(null); }}
        >
          <img
            src={zoomedImage}
            alt="확대 사진"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: "94vw", maxHeight: "90vh", objectFit: "contain", borderRadius: 10, boxShadow: "0 10px 40px rgba(0,0,0,0.65)", cursor: "default" }}
          />
          <button
            type="button"
            onClick={() => setZoomedImage(null)}
            aria-label="확대 사진 닫기"
            style={{ position: "fixed", top: 18, right: 18, width: 42, height: 42, borderRadius: 999, border: "1px solid #5E86A3", background: "#0F2233", color: "#E7EEF5", fontSize: 24, cursor: "pointer" }}
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}

/* ---------------- 소모자재 관리 ---------------- */
function ConsumableView({ items, saveItems, txs, saveTxs, notify, urgentRequests, addUrgentRequest, reloadItems, reloadTxs, outFormSettings }) {
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [zoomedImage, setZoomedImage] = useState(null);
  const [renderLimit, setRenderLimit] = useState(200);
    /* ---------- 발주 상태 (테스트: 소모자재만) ---------- */
  const [orders, setOrders] = useState([]);
  const [orderTarget, setOrderTarget] = useState(null);
  const [orderDate, setOrderDate] = useState("");
  const [orderQty, setOrderQty] = useState("");
  const [orderSaving, setOrderSaving] = useState(false);

  const loadOrders = useCallback(async () => {
    if (!supabase) return;
    try {
      const rows = await fetchProgByPrefix("order:");
      setOrders(
        rows.map((r) => { try { return { key: r.key, ...JSON.parse(r.value) }; } catch { return null; } }).filter(Boolean)
      );
    } catch (e) { console.warn("발주 상태 조회 실패:", e); }
  }, []);

  useEffect(() => {
    loadOrders();
    const t = setInterval(loadOrders, 15000);
    return () => clearInterval(t);
  }, [loadOrders]);

  const pendingOrderOf = (code) =>
    orders.find((o) => o.status === "pending" && String(o.code).trim() === String(code).trim()) || null;

  const writeOrder = async (payload) => {
    const key = `order:${payload.code}`;
    setOrders((prev) => [...prev.filter((o) => o.key !== key), { key, ...payload }]);
    if (!supabase) return;
    const { error } = await supabase
      .from("ship_issue_admin")
      .upsert({ key, value: JSON.stringify(payload), updated_at: new Date().toISOString() }, { onConflict: "key" });
    if (error) throw error;
  };

  const openOrder = (item) => {
    setOrderTarget(item);
    setOrderDate(nowStr().slice(0, 10));
    setOrderQty("");
  };

  const saveOrder = async () => {
    const q = Number(orderQty);
    if (!orderDate) { notify("발주요청일을 선택해주세요.", "err"); return; }
    if (!q || q <= 0) { notify("발주 수량을 입력해주세요.", "err"); return; }
    setOrderSaving(true);
    try {
      await writeOrder({
        code: orderTarget.code, name: orderTarget.name, unit: orderTarget.unit,
        qty: q, date: orderDate, status: "pending", at: nowStr(),
      });
      notify(`${orderTarget.name} 발주요청이 등록되었습니다.`, "ok");
      setOrderTarget(null);
    } catch (e) {
      console.error(e);
      notify("발주요청 저장에 실패했습니다.", "err");
    } finally {
      setOrderSaving(false);
    }
  };

  const completeOrder = async (od) => {
    try { await writeOrder({ ...od, status: "done", doneAt: nowStr() }); }
    catch (e) { console.error(e); notify("발주 상태 처리에 실패했습니다.", "err"); }
  };

  const cancelOrder = async (od) => {
    if (!window.confirm(`[${od.name}] 발주요청을 취소할까요?`)) return;
    setOrders((prev) => prev.filter((o) => o.key !== od.key));
    if (!supabase) return;
    const { error } = await supabase.from("ship_issue_admin").delete().eq("key", od.key);
    if (error) { console.error(error); notify("발주요청 취소에 실패했습니다.", "err"); loadOrders(); }
  };

  const consumableItems = useMemo(() => items.filter((i) => getMaterialType(i.code) === "consumable"), [items]);

  const categoryOptions = useMemo(() => {
    const set = new Set();
    consumableItems.forEach((item) => {
      const value = String(item.category || "").trim();
      if (value) set.add(value);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, "ko"));
  }, [consumableItems]);

  useEffect(() => {
    if (categoryFilter !== "all" && !categoryOptions.includes(categoryFilter)) {
      setCategoryFilter("all");
    }
  }, [categoryFilter, categoryOptions]);

  const filteredItems = useMemo(() => {
    return consumableItems.filter((item) => {
      const matchSearch =
        !search ||
        item.name.toLowerCase().includes(search.toLowerCase()) ||
        item.code.toLowerCase().includes(search.toLowerCase()) ||
        (item.manufacturer && item.manufacturer.toLowerCase().includes(search.toLowerCase()));
      const itemCategory = String(item.category || "").trim();
      const matchCategory = categoryFilter === "all" || itemCategory === categoryFilter;
      return matchSearch && matchCategory;
    });
  }, [consumableItems, search, categoryFilter]);

  const visibleItems = useMemo(() => filteredItems.slice(0, renderLimit), [filteredItems, renderLimit]);

  useEffect(() => { setRenderLimit(200); }, [search, categoryFilter]);

  /* 입고 (관리자/PC 전용) */
  const [inboundTarget, setInboundTarget] = useState(null);
  const [inboundQty, setInboundQty] = useState("");
  const [inboundPerson, setInboundPerson] = useState("");
  const [inboundSubmitting, setInboundSubmitting] = useState(false);

  const openInbound = (item) => {
    setInboundTarget(item);
    setInboundQty("");
    setInboundPerson("");
  };

  const submitInbound = async () => {
    if (inboundSubmitting || !inboundTarget) return;
    const qtyNum = Number(inboundQty);
    if (!qtyNum || qtyNum <= 0) { notify("입고 수량을 입력해주세요.", "err"); return; }
    if (!inboundPerson.trim()) { notify("입고 담당자를 입력해주세요.", "err"); return; }

    setInboundSubmitting(true);
    try {
      const tx = {
        id: uid("IN"),
        type: "in",
        itemCode: inboundTarget.code,
        itemName: inboundTarget.name,
        unit: inboundTarget.unit,
        qty: qtyNum,
        worker: inboundPerson.trim(),
        at: nowStr(),
        deleted: false,
      };
      if (supabase) {
        await applyStockTransactionsAtomic([{ code: inboundTarget.code, delta: qtyNum, tx }]);
        try { await reloadItems?.(); await reloadTxs?.(); } catch (e) { console.error(e); }
      } else {
        const nextItems = items.map((i) => i.code === inboundTarget.code ? { ...i, stock: (Number(i.stock) || 0) + qtyNum } : i);
        await saveItems(nextItems);
        await saveTxs([...(txs || []), tx]);
      }
      notify(`${inboundTarget.name} ${qtyNum}${inboundTarget.unit} 입고 완료`, "ok");

      // 발주한 코드·수량과 일치하는지 확인
      const od = pendingOrderOf(inboundTarget.code);
      if (od) {
        if (Number(od.qty) === qtyNum) {
          if (window.confirm(
            `발주한 내용과 입고 내용이 일치합니다.\n\n` +
            `자재: ${od.name}\n코드: ${od.code}\n발주요청일: ${od.date}\n발주수량: ${od.qty}${od.unit}\n\n` +
            `[확인]을 누르면 발주 상태가 '입고완료'로 처리됩니다.`
          )) {
            await completeOrder(od);
            notify(`${od.name} 발주 상태가 처리되었습니다.`, "ok");
          }
        } else {
          notify(`입고수량(${qtyNum})이 발주수량(${od.qty})과 달라 발주 상태는 그대로 유지됩니다.`, "info");
        }
      }
      setInboundTarget(null);
    } finally {
      setInboundSubmitting(false);
    }
  };

  /* 출고 (사용자용, 불출자+수량만) */
  const [outboundTarget, setOutboundTarget] = useState(null);
  const [outboundQty, setOutboundQty] = useState("");
  const [outboundWorker, setOutboundWorker] = useState("");
  const [outboundSubmitting, setOutboundSubmitting] = useState(false);

  const openOutbound = (item) => {
    setOutboundTarget(item);
    setOutboundQty("");
    setOutboundWorker("");
  };
  
  /* ---------- QR 카메라로 소모자재 찾기 → 출고창 열기 ---------- */


  const submitOutbound = async () => {
    if (outboundSubmitting || !outboundTarget) return;
    const qtyNum = Number(outboundQty);
    if (!qtyNum || qtyNum <= 0) { notify("출고 수량을 입력해주세요.", "err"); return; }
    if (qtyNum > outboundTarget.stock) { notify("현재고보다 많은 수량은 출고할 수 없습니다.", "err"); return; }
    if (!outboundWorker.trim()) { notify("불출자를 입력해주세요.", "err"); return; }

    setOutboundSubmitting(true);
    try {
      const tx = {
        id: uid("OUT"),
        type: "out",
        itemCode: outboundTarget.code,
        itemName: outboundTarget.name,
        unit: outboundTarget.unit,
        qty: qtyNum,
        shipNo: "소모자재",
        project: "",
        process: "소모자재 출고",
        worker: outboundWorker.trim(),
        at: nowStr(),
        deleted: false,
      };
      if (supabase) {
        await applyStockTransactionsAtomic([{ code: outboundTarget.code, delta: -qtyNum, tx }]);
        try { await reloadItems?.(); await reloadTxs?.(); } catch (e) { console.error(e); }
      } else {
        const nextItems = items.map((i) => i.code === outboundTarget.code ? { ...i, stock: i.stock - qtyNum } : i);
        await saveItems(nextItems);
        await saveTxs([...(txs || []), tx]);
      }
      const remain = outboundTarget.stock - qtyNum;
      notify(`${outboundTarget.name} ${qtyNum}${outboundTarget.unit} 출고 완료 · 잔여 ${remain}${outboundTarget.unit}`, remain < outboundTarget.safety ? "info" : "ok");
      setOutboundTarget(null);
    } finally {
      setOutboundSubmitting(false);
    }
  };

  /* ---------- 소모자재 출고 이력 ---------- */
  const parseAtDate = (t) => {
    const d = new Date(String(t?.at || "").replace(" ", "T"));
    return Number.isNaN(d.getTime()) ? null : d;
  };

  const consumableOutTxs = useMemo(() => {
    return (txs || [])
      .filter((t) => t.type === "out" && t.deleted !== true && getMaterialType(t.itemCode) === "consumable")
      .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
  }, [txs]);

  const recentOutTxs = useMemo(() => consumableOutTxs.slice(0, 20), [consumableOutTxs]);

  const cancelOutboundHistory = async (targetTx) => {
    if (!window.confirm(`[${targetTx.itemName}] ${targetTx.qty}${targetTx.unit} 출고 이력을 취소하시겠습니까?\n재고가 다시 증가합니다.`)) return;
    try {
      if (supabase) {
        await applyStockTransactionsAtomic([{ code: targetTx.itemCode, delta: Number(targetTx.qty), txDeleteId: targetTx.id }]);
        try { await reloadItems?.(); await reloadTxs?.(); } catch (e) { console.error(e); }
      } else {
        const nextItems = items.map((i) =>
          i.code === targetTx.itemCode ? { ...i, stock: (Number(i.stock) || 0) + Number(targetTx.qty) } : i
        );
        const nextTxs = (txs || []).filter((t) => t.id !== targetTx.id);
        await saveItems(nextItems);
        await saveTxs(nextTxs);
      }
      notify(`출고가 취소되어 재고 ${targetTx.qty}${targetTx.unit}가 복원되었습니다.`, "info");
    } catch (e) {
      console.error(e);
      notify("출고 취소 중 오류가 발생했습니다.", "err");
    }
  };

  /* ---------- 주간/월간 소모량 집계 ---------- */
  const [periodType, setPeriodType] = useState("week"); // "week" | "month"

  const periodStart = useMemo(() => {
    const now = new Date();
    if (periodType === "week") {
      const day = now.getDay(); // 0(일)~6(토)
      const diffToMonday = day === 0 ? 6 : day - 1;
      const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMonday);
      monday.setHours(0, 0, 0, 0);
      return monday;
    }
    const first = new Date(now.getFullYear(), now.getMonth(), 1);
    first.setHours(0, 0, 0, 0);
    return first;
  }, [periodType]);

  const periodTxs = useMemo(() => {
    return consumableOutTxs.filter((t) => {
      const d = parseAtDate(t);
      return d && d >= periodStart;
    });
  }, [consumableOutTxs, periodStart]);

  const consumptionSummary = useMemo(() => {
    const map = {};
    periodTxs.forEach((t) => {
      const key = t.itemCode;
      if (!map[key]) {
        map[key] = { code: t.itemCode, name: t.itemName, unit: t.unit || "EA", qty: 0 };
      }
      map[key].qty += Number(t.qty) || 0;
    });
    return Object.values(map).sort((a, b) => b.qty - a.qty);
  }, [periodTxs]);

  const totalPeriodQty = useMemo(() => consumptionSummary.reduce((s, i) => s + i.qty, 0), [consumptionSummary]);

  return (
    <div className="fixed-frame">
      <Header title="소모자재 관리" subtitle="소모자재 재고 현황 · 입고 · 출고 · 부족 시 발주요청" />
            <style>{`
        .cons-summary { display: flex; gap: 16px; flex-wrap: wrap; padding: 0 4px; font-size: 12.5px; color: var(--text-muted); }
        .cons-summary b { color: var(--text-primary); margin-left: 3px; font-size: 14px; }
        .cons-summary .danger b { color: #EF5350; }
        .cons-summary .warn b { color: #F5A623; }
        .cons-summary .ok b { color: #35D08C; }

        .cons-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr)); gap: 14px; }

        .cons-card {
          position: relative; overflow: hidden; text-align: left;
          display: flex; flex-direction: column; gap: 14px;
          padding: 16px 16px 14px 22px;
          background: var(--bg-card-grad); border: 1px solid var(--border-card); border-radius: 16px;
          box-shadow: var(--card-shadow, none);
          transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease;
        }
        .cons-card:hover { transform: translateY(-2px); box-shadow: 0 12px 28px rgba(0,0,0,.18); }
        .cons-card::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 5px; background: #35D08C; }
        .cons-card.st-warn::before { background: #F5A623; }
        .cons-card.st-danger::before { background: #EF5350; }

        .cons-top { display: flex; gap: 14px; align-items: flex-start; }
        .cons-img { width: 78px; height: 78px; border-radius: 12px; object-fit: cover; flex-shrink: 0; cursor: zoom-in; border: 1px solid var(--border-card); }
        .cons-img-empty { display: flex; align-items: center; justify-content: center; background: var(--bg-input); color: var(--text-faint); cursor: default; }
        .cons-info { min-width: 0; flex: 1; }
        .cons-name-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
        .cons-name {
          font-size: 15px; font-weight: 800; color: var(--text-primary); line-height: 1.35; word-break: break-word;
          display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
        }
        .cons-badge { flex-shrink: 0; font-size: 10.5px; font-weight: 800; padding: 3px 10px; border-radius: 999px; white-space: nowrap; }
        .cons-badge.st-ok { color: #35D08C; background: #35D08C22; }
        .cons-badge.st-warn { color: #F5A623; background: #F5A62322; }
        .cons-badge.st-danger { color: #EF5350; background: #EF535022; }
        .cons-code { margin-top: 5px; font-size: 11px; color: var(--text-muted); font-family: 'IBM Plex Mono', monospace; word-break: break-all; }
        .cons-spec { margin-top: 3px; font-size: 12.5px; color: var(--text-tertiary); line-height: 1.45; word-break: break-word; }
        .cons-maker { margin-top: 3px; font-size: 11px; color: var(--text-faint); }

        .cons-stock { padding: 12px 14px 14px; border-radius: 12px; background: var(--bg-input); border: 1px solid var(--border-card); }
        .cons-stock-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
        .cons-qty { font-size: 28px; font-weight: 800; line-height: 1; color: #35D08C; }
        .cons-qty span { font-size: 12.5px; font-weight: 600; margin-left: 5px; color: var(--text-muted); }
        .cons-card.st-warn .cons-qty { color: #F5A623; }
        .cons-card.st-danger .cons-qty { color: #EF5350; }
        .cons-safe { font-size: 11.5px; color: var(--text-muted); }
        .cons-bar { position: relative; height: 8px; border-radius: 4px; background: var(--bg-subtle); }
        .cons-bar-fill { height: 100%; border-radius: 4px; background: #35D08C; }
        .cons-card.st-warn .cons-bar-fill { background: #F5A623; }
        .cons-card.st-danger .cons-bar-fill { background: #EF5350; }
        .cons-bar-mark { position: absolute; left: 50%; top: -4px; bottom: -4px; width: 2px; border-radius: 1px; background: var(--text-muted); opacity: .6; }

        .cons-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
        .cons-btn {
          flex: 1 1 90px; height: 42px; border-radius: 10px; font-size: 13.5px; font-weight: 800; cursor: pointer;
          display: inline-flex; align-items: center; justify-content: center; gap: 6px;
          border: 1px solid; transition: background .15s ease, color .15s ease;
        }
        .cons-btn.in { color: #35D08C; background: #35D08C1a; border-color: #35D08C66; }
        .cons-btn.in:hover { background: #35D08C; color: #0A1622; }
        .cons-btn.out { color: #F5A623; background: #F5A6231a; border-color: #F5A62366; }
        .cons-btn.out:hover { background: #F5A623; color: #0A1622; }
                .cons-btn.order { color: #A78BFA; background: #A78BFA1a; border-color: #A78BFA66; }
        .cons-btn.order:hover { background: #A78BFA; color: #0A1622; }
                @media (max-width: 768px) {
          .cons-btn.order { display: none !important; }
        }
        .cons-order {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding: 8px 12px; border-radius: 10px; font-size: 12px; font-weight: 700;
          color: #C4B5FD; background: #A78BFA1a; border: 1px solid #A78BFA55;
        }
        .cons-order button { background: none; border: none; color: #C4B5FD; cursor: pointer; font-size: 13px; padding: 0 2px; }
        .app-container.light-mode .cons-order,
        .app-container.light-mode .cons-order button,
        .app-container.light-mode .cons-btn.order { color: #6D28D9; }
        .app-container.light-mode .cons-btn.order:hover { color: #FFFFFF; }

        /* 밝은 화면에서 글자가 잘 보이도록 */
        .app-container.light-mode .cons-btn.in,
        .app-container.light-mode .cons-badge.st-ok,
        .app-container.light-mode .cons-card:not(.st-warn):not(.st-danger) .cons-qty { color: #0E8F5A; }
        .app-container.light-mode .cons-btn.out,
        .app-container.light-mode .cons-badge.st-warn,
        .app-container.light-mode .cons-card.st-warn .cons-qty { color: #B7700A; }
        .app-container.light-mode .cons-badge.st-danger,
        .app-container.light-mode .cons-card.st-danger .cons-qty { color: #C62828; }
        .app-container.light-mode .cons-btn.in:hover,
        .app-container.light-mode .cons-btn.out:hover { color: #FFFFFF; }
      `}</style>
      
      {/* QR 카메라 */}
      

      <Card style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              style={{ ...inputStyle, flex: 1 }}
              placeholder="자재명, 코드, 제조사 검색..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && <Btn variant="subtle" onClick={() => setSearch("")}>초기화</Btn>}
          </div>
          <div style={{ display: "flex", gap: 6, overflowX: "auto" }}>
            {[{ id: "all", label: "전체" }, ...categoryOptions.map((c) => ({ id: c, label: c }))].map((f) => (
              <button
                key={f.id}
                onClick={() => setCategoryFilter(f.id)}
                style={{
                  padding: "6px 12px", borderRadius: 6, fontSize: 12, fontWeight: "bold",
                  border: categoryFilter === f.id ? "1px solid #FBBF24" : "1px solid #1F3B54",
                  background: categoryFilter === f.id ? "#FBBF241f" : "#0B1C2C",
                  color: categoryFilter === f.id ? "#FBBF24" : "#7F97AC",
                  cursor: "pointer", whiteSpace: "nowrap",
                }}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </Card>
          <div className="fixed-scroll">
      {filteredItems.length === 0 ? (
        <Card style={{ padding: 20, marginBottom: 20 }}>
          <EmptyState icon={Zap} text="등록된 소모자재가 없습니다." color="#5E86A3" />
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 20 }}>
          <>
            <div className="cons-summary">
              <span>전체 <b>{filteredItems.length}</b>종</span>
              <span className="danger">부족 <b>{filteredItems.filter((i) => statusOf(i) === "danger").length}</b></span>
              <span className="warn">주의 <b>{filteredItems.filter((i) => statusOf(i) === "warn").length}</b></span>
              <span className="ok">정상 <b>{filteredItems.filter((i) => statusOf(i) === "ok").length}</b></span>
            </div>

            <div className="cons-grid">
              {visibleItems.map((item) => {
                const st = statusOf(item);
                const stock = Number(item.stock) || 0;
                const safety = Number(item.safety) || 0;
                const pct = safety > 0 ? Math.min(100, (stock / (safety * 2)) * 100) : 100;
                return (
                  <div key={item.code} className={`cons-card st-${st}`}>
                    <div className="cons-top">
                      {item.image_url ? (
                        <img
                          className="cons-img"
                          src={item.image_url}
                          alt={item.name}
                          title="사진 확대"
                          onClick={() => setZoomedImage(item.image_url)}
                        />
                      ) : (
                        <div className="cons-img cons-img-empty"><ImageIcon size={22} /></div>
                      )}
                      <div className="cons-info">
                        <div className="cons-name-row">
                          <span className="cons-name" title={item.name}>{item.name}</span>
                          <span className={`cons-badge st-${st}`}>{STATUS_META[st].label}</span>
                        </div>
                        <div className="cons-code">{item.code}</div>
                        <div className="cons-spec">{item.spec || "규격 정보 없음"}</div>
                        {item.manufacturer && <div className="cons-maker">거래처 · {item.manufacturer}</div>}
                      </div>
                    </div>

                    <div className="cons-stock">
                      <div className="cons-stock-head">
                        <div className="cons-qty">{stock.toLocaleString()}<span>{item.unit}</span></div>
                        <div className="cons-safe">안전재고 {safety.toLocaleString()} {item.unit}</div>
                      </div>
                      <div className="cons-bar">
                        <div className="cons-bar-fill" style={{ width: `${pct}%` }} />
                        <span className="cons-bar-mark" title="안전재고 기준선" />
                      </div>
                    </div>
                    {(() => {
                      const od = pendingOrderOf(item.code);
                      if (!od) return null;
                      return (
                        <div className="cons-order">
                          <span>📦 발주중 · 요청일 {od.date} · {od.qty}{od.unit} <b>(입고 대기)</b></span>
                          <button type="button" onClick={() => cancelOrder(od)} title="발주요청 취소">✕</button>
                        </div>
                      );
                    })()}
                    <div className="cons-actions">
                      <button type="button" className="cons-btn in" onClick={() => openInbound(item)}>
                        <ArrowDownToLine size={15} /> 입고
                      </button>
                      <button type="button" className="cons-btn out" onClick={() => openOutbound(item)}>
                        <ArrowUpFromLine size={15} /> 출고
                      </button>
                                            <button type="button" className="cons-btn order" onClick={() => openOrder(item)}>
                        🛒 발주확인
                      </button>
                      {st !== "ok" && (
                        <UrgentRequestButton item={item} requests={urgentRequests} addRequest={addUrgentRequest} notify={notify} size="small" />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>

          {filteredItems.length > visibleItems.length && (
            <div style={{ display: "flex", justifyContent: "center", padding: 10 }}>
              <Btn variant="subtle" onClick={() => setRenderLimit((prev) => prev + 200)}>
                더 보기 ({visibleItems.length} / {filteredItems.length})
              </Btn>
            </div>
          )}
        </div>
      )}

      {/* 주간/월간 소모량 현황 */}
      <Card style={{ padding: 20, marginBottom: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14, flexWrap: "wrap", gap: 10 }}>
          <SectionLabel>소모량 현황</SectionLabel>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={() => setPeriodType("week")}
              style={{
                padding: "6px 14px", borderRadius: 8, fontSize: 12.5, fontWeight: 700,
                border: periodType === "week" ? "1px solid #38BDF8" : "1px solid #1F3B54",
                background: periodType === "week" ? "#38BDF81f" : "#0B1C2C",
                color: periodType === "week" ? "#38BDF8" : "#7F97AC",
                cursor: "pointer", fontFamily: "'IBM Plex Mono', monospace",
              }}
            >
              이번 주
            </button>
            <button
              type="button"
              onClick={() => setPeriodType("month")}
              style={{
                padding: "6px 14px", borderRadius: 8, fontSize: 12.5, fontWeight: 700,
                border: periodType === "month" ? "1px solid #F5A623" : "1px solid #1F3B54",
                background: periodType === "month" ? "#F5A6231f" : "#0B1C2C",
                color: periodType === "month" ? "#F5A623" : "#7F97AC",
                cursor: "pointer", fontFamily: "'IBM Plex Mono', monospace",
              }}
            >
              이번 달
            </button>
          </div>
        </div>

        <div style={{ fontSize: 11.5, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginBottom: 12 }}>
          {periodType === "week" ? "이번 주 (월요일부터)" : "이번 달 (1일부터)"} 총 소모량: <b style={{ color: "#FBBF24" }}>{totalPeriodQty.toLocaleString()}</b>
        </div>

        {consumptionSummary.length === 0 ? (
          <EmptyState icon={ScanLine} text="해당 기간에 소모된 자재 이력이 없습니다." color="#5E86A3" />
        ) : (
          <>
            <div style={{ height: 220, marginBottom: 16 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={consumptionSummary} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid stroke="#17293B" vertical={false} />
                  <XAxis dataKey="name" tick={{ fill: "#7F97AC", fontSize: 11 }} axisLine={{ stroke: "#1F3B54" }} tickLine={false} />
                  <YAxis tick={{ fill: "#7F97AC", fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip
                    cursor={{ fill: "#FBBF2411" }}
                    contentStyle={{ background: "#0F2233", border: "1px solid #274460", borderRadius: 8, fontSize: 12 }}
                    formatter={(val, name, props) => [`${val} ${props.payload.unit}`, "소모량"]}
                  />
                  <Bar dataKey="qty" radius={[6, 6, 0, 0]}>
                    {consumptionSummary.map((_, idx) => (
                      <Cell key={idx} fill={["#FBBF24", "#38BDF8", "#35D08C", "#EF5350", "#A855F7"][idx % 5]} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div style={{ background: "#0B1C2C", borderRadius: 8, padding: 10, maxHeight: 160, overflowY: "auto", border: "1px solid #1F3B54" }}>
              <div style={{ fontSize: 11, color: "#5E86A3", marginBottom: 6, fontWeight: 600 }}>자재별 소모 상세</div>
              {consumptionSummary.map((row) => (
                <div key={row.code} style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, padding: "4px 0", borderBottom: "1px solid #16293C" }}>
                  <span style={{ color: "#E7EEF5", fontWeight: 500 }}>{row.name} <span style={{ fontSize: 10, color: "#7F97AC" }}>({row.code})</span></span>
                  <span style={{ color: "#FBBF24", fontWeight: 700, fontFamily: "IBM Plex Mono" }}>{row.qty} {row.unit}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </Card>

      {/* 출고 이력 */}
      <Card style={{ padding: 16 }}>
        <SectionLabel>최근 출고 이력 (최근 20건, 잘못 등록 시 취소)</SectionLabel>
        {recentOutTxs.length === 0 ? (
          <EmptyState icon={ArrowUpFromLine} text="최근 등록된 출고 내역이 없습니다." color="#5E86A3" />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10, maxHeight: 420, overflowY: "auto" }}>
            {recentOutTxs.map((t) => (
              <div
                key={t.id}
                style={{
                  background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8,
                  padding: "9px 14px", display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap",
                }}
              >
                <div style={{ flex: "1 1 160px", minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 13.5, color: "#38BDF8" }}>{t.itemName}</div>
                  <div style={{ fontSize: 10.5, color: "#5E86A3", fontFamily: "IBM Plex Mono", marginTop: 1 }}>{t.at}</div>
                </div>
                <div style={{ display: "flex", gap: 20, fontSize: 12, flexShrink: 0 }}>
                  <div>
                    <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>수량</span>
                    <span style={{ fontFamily: "IBM Plex Mono", fontWeight: 700, color: "#F5A623" }}>{t.qty} {t.unit}</span>
                  </div>
                  <div>
                    <span style={{ color: "#5E86A3", fontSize: 10.5, display: "block" }}>불출자</span>
                    <span style={{ color: "#9FB4C7" }}>{t.worker || "-"}</span>
                  </div>
                </div>
                <button
                  onClick={() => cancelOutboundHistory(t)}
                  style={{ background: "#3A1C1C", border: "1px solid #EF5350", color: "#EF5350", padding: "5px 11px", borderRadius: 6, cursor: "pointer", fontSize: 11.5, fontWeight: 600, marginLeft: "auto", flexShrink: 0 }}
                >
                  취소
                </button>
              </div>
            ))}
          </div>
        )}
      </Card>
            </div>
      {orderTarget && (
        <div className="app-modal-overlay" onClick={() => setOrderTarget(null)} style={{ position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 20 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 380, background: "#0F2233", border: "1px solid #A78BFA55", borderRadius: 14, padding: 20 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4, color: "#A78BFA", fontWeight: 700, fontSize: 15 }}>
              🛒 발주확인 등록
            </div>
            <div style={{ fontSize: 13, color: "#C9DAE8", marginBottom: 4 }}>{orderTarget.name}</div>
            <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginBottom: 14 }}>
              코드: {orderTarget.code} · 현재고 {orderTarget.stock}{orderTarget.unit}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
              <Field label="발주요청일">
                <input style={inputStyle} type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
              </Field>
              <Field label={`발주 수량 (${orderTarget.unit})`}>
                <input style={{ ...inputStyle, fontWeight: "bold", color: "#A78BFA" }} type="number" min="1" value={orderQty} onChange={(e) => setOrderQty(e.target.value)} placeholder="수량 입력" autoFocus />
              </Field>
              {pendingOrderOf(orderTarget.code) && (
                <div style={{ fontSize: 11.5, color: "#F5A623" }}>※ 이미 진행 중인 발주요청이 있습니다. 저장하면 새 내용으로 바뀝니다.</div>
              )}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Btn variant="ghost" style={{ flex: 1 }} onClick={() => setOrderTarget(null)}>취소</Btn>
              <Btn style={{ flex: 2, background: "#A78BFA", border: "1px solid #A78BFA", color: "#0A1622" }} onClick={saveOrder} disabled={orderSaving}>
                {orderSaving ? "저장 중..." : "발주확인 등록"}
              </Btn>
            </div>
          </div>
        </div>
      )}
  
      {/* 입고 모달 (관리자/PC 전용 버튼에서만 열림) */}
      {inboundTarget && (
        <div className="app-modal-overlay" onClick={() => setInboundTarget(null)} style={{ position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 20 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 380, background: "#0F2233", border: "1px solid #35D08C55", borderRadius: 14, padding: 20 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
              <ArrowDownToLine size={18} color="#35D08C" />
              <span style={{ fontSize: 15, fontWeight: 700, color: "#35D08C" }}>소모자재 입고</span>
            </div>
            <div style={{ fontSize: 13, color: "#C9DAE8", marginBottom: 4 }}>{inboundTarget.name}</div>
            <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginBottom: 14 }}>
              코드: {inboundTarget.code} · 현재고 {inboundTarget.stock}{inboundTarget.unit}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
              <Field label={`입고 수량 (${inboundTarget.unit})`}>
                <input style={inputStyle} type="number" min="1" value={inboundQty} onChange={(e) => setInboundQty(e.target.value)} placeholder="수량 입력" />
              </Field>
              <Field label="입고 담당자">
                <input style={inputStyle} value={inboundPerson} onChange={(e) => setInboundPerson(e.target.value)} placeholder="이름 입력" />
              </Field>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Btn variant="ghost" style={{ flex: 1 }} onClick={() => setInboundTarget(null)}>취소</Btn>
              <Btn style={{ flex: 2, background: "#35D08C", border: "1px solid #35D08C", color: "#0A1622" }} onClick={submitInbound} disabled={inboundSubmitting}>
                <ArrowDownToLine size={16} />{inboundSubmitting ? "처리 중..." : "입고 확정"}
              </Btn>
            </div>
          </div>
        </div>
      )}

      {/* 출고 모달 (불출자, 수량만 입력) */}
      {outboundTarget && (
        <StockIssueModal
          item={items.find((i) => String(i.code).trim() === String(outboundTarget.code).trim()) || outboundTarget}
          outFormSettings={outFormSettings}
          notify={notify}
          reloadItems={reloadItems}
          reloadTxs={reloadTxs}
          urgentRequests={urgentRequests}
          addUrgentRequest={addUrgentRequest}
          onClose={() => setOutboundTarget(null)}
        />
      )}

      {/* (예전 출고 모달: 더 이상 사용하지 않음) */}
      {false && outboundTarget && (
        <div className="app-modal-overlay" onClick={() => setOutboundTarget(null)} style={{ position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 20 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 380, background: "#0F2233", border: "1px solid #F5A62355", borderRadius: 14, padding: 20 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
              <ArrowUpFromLine size={18} color="#F5A623" />
              <span style={{ fontSize: 15, fontWeight: 700, color: "#F5A623" }}>소모자재 출고</span>
            </div>
            <div style={{ fontSize: 13, color: "#C9DAE8", marginBottom: 4 }}>{outboundTarget.name}</div>
            <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginBottom: 14 }}>
              코드: {outboundTarget.code} · 현재고 {outboundTarget.stock}{outboundTarget.unit}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
              <Field label="불출자">
                <input style={inputStyle} value={outboundWorker} onChange={(e) => setOutboundWorker(e.target.value)} placeholder="이름 입력" />
              </Field>
              <Field label={`출고 수량 (${outboundTarget.unit})`}>
                <input style={{ ...inputStyle, fontWeight: "bold", color: "#F5A623" }} type="number" min="1" max={outboundTarget.stock} value={outboundQty} onChange={(e) => setOutboundQty(e.target.value)} placeholder="수량 입력" />
              </Field>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Btn variant="ghost" style={{ flex: 1 }} onClick={() => setOutboundTarget(null)}>취소</Btn>
              <Btn style={{ flex: 2, background: "#F5A623", border: "1px solid #F5A623", color: "#0A1622" }} onClick={submitOutbound} disabled={outboundSubmitting}>
                <ArrowUpFromLine size={16} />{outboundSubmitting ? "처리 중..." : "출고 확정"}
              </Btn>
            </div>
          </div>
        </div>
      )}

      {zoomedImage && (
        <div onClick={() => setZoomedImage(null)} style={{ position: "fixed", inset: 0, zIndex: 2000, background: "rgba(0,0,0,0.86)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20, cursor: "zoom-out" }}>
          <img src={zoomedImage} alt="확대 사진" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "94vw", maxHeight: "90vh", objectFit: "contain", borderRadius: 10 }} />
        </div>
      )}
    </div>
  );
}
/* ---------------- QR 라벨 엑셀 내보내기 ---------------- */
function loadExcelJS() {
  return new Promise((resolve, reject) => {
    if (window.ExcelJS) { resolve(window.ExcelJS); return; }
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";
    script.async = true;
    script.onload = () => resolve(window.ExcelJS);
    script.onerror = () => reject(new Error("ExcelJS 로드 실패"));
    document.body.appendChild(script);
  });
}

function fetchQrBase64(code) {
  const url = `https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(code)}`;
  return fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error("QR 이미지 요청 실패");
      return res.blob();
    })
    .then((blob) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    }));
}

/* ---------------- QR 라벨 크기 설정 ---------------- */
const QR_LABEL_SETTINGS_KEY = "panel:qrLabelSettings";
const QR_LABEL_PRESETS = {
  small: { label: "작게", qrMm: 20, fontPt: 9 },
  medium: { label: "보통", qrMm: 30, fontPt: 11 },
  large: { label: "크게", qrMm: 40, fontPt: 13 },
};

// 설정값(mm, pt)을 엑셀 칸 크기로 환산
function calcQrLabelLayout(opts) {
  const MM_TO_PX = 96 / 25.4;
  const qrMm = Math.min(80, Math.max(10, Number(opts?.qrMm) || 30));
  const fontPt = Math.min(20, Math.max(7, Number(opts?.fontPt) || 11));
  const qrPx = Math.round(qrMm * MM_TO_PX);
  const cellPx = qrPx + 6;
  const scale = fontPt / 11;
  const colA = (cellPx - 5) / 7;
  const colB = Math.round(12 * scale * 10) / 10;
  const colC = Math.round(38 * scale * 10) / 10;
  const rowPt = Math.max((cellPx * 0.75) / 3, fontPt * 1.9);
  const widthPx = cellPx + (colB * 7 + 5) + (colC * 7 + 5);
  const heightPx = (rowPt * 3) / 0.75;
  return {
    qrMm, fontPt, qrPx, cellPx, colA, colB, colC, rowPt,
    widthMm: widthPx / MM_TO_PX,
    heightMm: heightPx / MM_TO_PX,
  };
}

function QrLabelSizeModal({ count, busy, onClose, onConfirm }) {
  const [settings, setSettings] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(QR_LABEL_SETTINGS_KEY) || "null");
      if (saved && saved.qrMm && saved.fontPt) return { qrMm: Number(saved.qrMm), fontPt: Number(saved.fontPt) };
    } catch {}
    return { qrMm: QR_LABEL_PRESETS.medium.qrMm, fontPt: QR_LABEL_PRESETS.medium.fontPt };
  });

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const L = calcQrLabelLayout(settings);
  const activePreset =
    Object.entries(QR_LABEL_PRESETS).find(
      ([, p]) => p.qrMm === Number(settings.qrMm) && p.fontPt === Number(settings.fontPt)
    )?.[0] || "custom";

  const confirm = () => {
    try { localStorage.setItem(QR_LABEL_SETTINGS_KEY, JSON.stringify({ qrMm: L.qrMm, fontPt: L.fontPt })); } catch {}
    onConfirm({ qrMm: L.qrMm, fontPt: L.fontPt });
  };

  const numInput = {
    width: 78, padding: "7px 8px", fontSize: 14, textAlign: "center",
    background: "#0B1C2C", border: "1px solid #274460", borderRadius: 8, color: "#E7EEF5",
    fontFamily: "'IBM Plex Mono', monospace",
  };
  const sampleRows = [["자재코드 :", "2-SAMPLE-001"], ["품명 :", "샘플 자재"], ["규격/사양:", "M10 x 25"]];

  return (
    <div
      className="app-modal-overlay"
      onClick={onClose}
      style={{
        position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)",
        display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: 16,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%", maxWidth: 460, maxHeight: "92dvh", overflowY: "auto",
          background: "#0F2233", border: "1px solid #38BDF866", borderRadius: 14, padding: 20,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#7DD3FC", fontWeight: 700, fontSize: 15 }}>
            <QrCode size={18} /> QR 라벨 크기 설정
          </div>
          <button type="button" onClick={onClose} aria-label="닫기"
            style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4, display: "flex" }}>
            <X size={20} />
          </button>
        </div>

        <div style={{ fontSize: 12, color: "#7F97AC", marginBottom: 12 }}>
          선택한 자재 <b style={{ color: "#38BDF8" }}>{count}개</b>의 라벨을 만듭니다.
        </div>

        {/* 프리셋 */}
        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          {Object.entries(QR_LABEL_PRESETS).map(([id, p]) => {
            const on = activePreset === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSettings({ qrMm: p.qrMm, fontPt: p.fontPt })}
                style={{
                  flex: 1, padding: "9px 6px", borderRadius: 9, cursor: "pointer", fontWeight: 700, fontSize: 12.5,
                  border: `1px solid ${on ? "#38BDF8" : "#274460"}`,
                  background: on ? "#38BDF822" : "#0B1C2C",
                  color: on ? "#7DD3FC" : "#9FB4C7",
                }}
              >
                {p.label}
                <div style={{ fontSize: 10, fontWeight: 500, marginTop: 2, opacity: 0.8 }}>QR {p.qrMm}mm</div>
              </button>
            );
          })}
        </div>

        {/* QR 크기 */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: "#C9DAE8" }}>QR 크기 (mm)</span>
            <input
              type="number" min="10" max="80" value={settings.qrMm} style={numInput}
              onChange={(e) => setSettings((s) => ({ ...s, qrMm: e.target.value }))}
            />
          </div>
          <input
            type="range" min="10" max="60" step="1"
            value={Math.min(60, Math.max(10, Number(settings.qrMm) || 30))}
            onChange={(e) => setSettings((s) => ({ ...s, qrMm: Number(e.target.value) }))}
            style={{ width: "100%" }}
          />
        </div>

        {/* 글자 크기 */}
        <div style={{ marginBottom: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: "#C9DAE8" }}>글자 크기 (pt)</span>
            <input
              type="number" min="7" max="20" value={settings.fontPt} style={numInput}
              onChange={(e) => setSettings((s) => ({ ...s, fontPt: e.target.value }))}
            />
          </div>
          <input
            type="range" min="7" max="20" step="1"
            value={Math.min(20, Math.max(7, Number(settings.fontPt) || 11))}
            onChange={(e) => setSettings((s) => ({ ...s, fontPt: Number(e.target.value) }))}
            style={{ width: "100%" }}
          />
        </div>

        {/* 미리보기 */}
        <div style={{ fontSize: 11.5, color: "#5E86A3", marginBottom: 6 }}>
          미리보기 · 라벨 1개 약 <b style={{ color: "#7DD3FC" }}>{L.widthMm.toFixed(0)} × {L.heightMm.toFixed(0)} mm</b>
        </div>
        <div style={{ overflow: "auto", background: "#07131F", border: "1px solid #1F3B54", borderRadius: 10, padding: 12, marginBottom: 16 }}>
          <div style={{ display: "inline-flex", border: "1px solid #5E86A3", background: "#FFFFFF", color: "#111" }}>
            <div style={{
              width: L.cellPx, minHeight: (L.rowPt * 3) / 0.75, display: "flex", alignItems: "flex-start",
              justifyContent: "flex-start", borderRight: "1px solid #5E86A3", boxSizing: "border-box",
            }}>
              <div style={{
                width: L.qrPx, height: L.qrPx, background: "repeating-conic-gradient(#222 0% 25%, #fff 0% 50%) 0 0 / 14px 14px",
                opacity: 0.85,
              }} />
            </div>
            <div style={{ display: "flex", flexDirection: "column" }}>
              {sampleRows.map(([label, value], idx) => (
                <div
                  key={idx}
                  style={{
                    display: "flex", alignItems: "center", height: L.rowPt / 0.75,
                    borderBottom: idx < 2 ? "1px solid #BBB" : "none", fontSize: L.fontPt * 1.333, whiteSpace: "nowrap",
                  }}
                >
                  <span style={{ width: L.colB * 7 + 5, padding: "0 6px", boxSizing: "border-box" }}>{label}</span>
                  <b style={{ width: L.colC * 7 + 5, padding: "0 6px", boxSizing: "border-box" }}>{value}</b>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <Btn variant="ghost" onClick={onClose} style={{ flex: 1 }}>취소</Btn>
          <Btn onClick={confirm} disabled={busy} style={{ flex: 2 }}>
            <Download size={15} />{busy ? "생성 중..." : "이 크기로 다운로드"}
          </Btn>
        </div>
      </div>
    </div>
  );
}

async function buildQrLabelWorkbook(items, opts) {
  const ExcelJS = await loadExcelJS();
  const L = calcQrLabelLayout(opts);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("QR라벨");
  sheet.columns = [{ width: L.colA }, { width: L.colB }, { width: L.colC }];

  let row = 1;
  for (const item of items) {
    const startRow = row;
    const rows = [
      ["자재코드 :", item.code],
      ["품명 :", item.name],
      ["규격/사양:", item.spec || ""],
    ];
    rows.forEach(([label, value]) => {
      sheet.getRow(row).height = L.rowPt;
      const b = sheet.getCell(`B${row}`);
      b.value = label;
      b.font = { size: L.fontPt };
      b.alignment = { vertical: "middle" };
      const c = sheet.getCell(`C${row}`);
      c.value = value;
      c.font = { size: L.fontPt, bold: true };
      c.alignment = { vertical: "middle", wrapText: true };
      ["A", "B", "C"].forEach((col) => {
        sheet.getCell(`${col}${row}`).border = {
          top: { style: "thin" }, left: { style: "thin" },
          bottom: { style: "thin" }, right: { style: "thin" },
        };
      });
      row++;
    });
    const endRow = row - 1;
    sheet.mergeCells(`A${startRow}:A${endRow}`);
    sheet.getCell(`A${startRow}`).alignment = { vertical: "top", horizontal: "left" };

    try {
      const base64 = await fetchQrBase64(item.code);
      const imageId = workbook.addImage({ base64, extension: "png" });
      sheet.addImage(imageId, {
        tl: { col: 0, row: startRow - 1 },
        ext: { width: L.qrPx, height: L.qrPx },
      });
    } catch (e) {
      console.error("QR 이미지 생성 실패:", item.code, e);
    }

    row = endRow + 2;
    sheet.getRow(row - 1).height = L.rowPt * 0.6; // 라벨 사이 빈 줄
  }

  return workbook;
}

async function buildQrLabelWorkbookOld(items) {
  const ExcelJS = await loadExcelJS();
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("QR라벨");
  sheet.columns = [{ width: 15 }, { width: 10 }, { width: 41 }];

  let row = 1;
  for (const item of items) {
    const startRow = row;
    const rows = [
  ["자재코드 :", item.code],
  ["품명   :", item.name],
  ["규격/사양:", item.spec || ""],
];
    rows.forEach(([label, value]) => {
      sheet.getRow(row).height = 35;
      sheet.getCell(`B${row}`).value = label;
      sheet.getCell(`C${row}`).value = value;
      sheet.getCell(`C${row}`).font = { bold: true };
      ["A", "B", "C"].forEach((col) => {
        sheet.getCell(`${col}${row}`).border = {
          top: { style: "thin" }, left: { style: "thin" },
          bottom: { style: "thin" }, right: { style: "thin" },
        };
      });
      row++;
    });
    const endRow = row - 1;
    sheet.mergeCells(`A${startRow}:A${endRow}`);
    sheet.getCell(`A${startRow}`).alignment = { vertical: "middle", horizontal: "center" };

    try {
      const base64 = await fetchQrBase64(item.code);
      const imageId = workbook.addImage({ base64, extension: "png" });
      sheet.addImage(imageId, { tl: { col: 0, row: startRow - 1 }, br: { col: 1, row: endRow } });
    } catch (e) {
      console.error("QR 이미지 생성 실패:", item.code, e);
    }

    row = endRow + 2;
    sheet.getRow(row).height = 35;
  }

  return workbook;
}

/* ---------------- 자재 마스터 관리 ---------------- */
/* 마지막 입출고 이후 미사용 일수 → 이모티콘 */
function getIdleInfo(lastActivityMap, code) {
  const rec = lastActivityMap[String(code || "").trim()];
  if (!rec) return { emoji: "⚪", days: null, title: "입출고 이력 없음" };
  const days = Math.max(0, Math.floor((Date.now() - rec.time) / 86400000));
  const emoji = days >= 180 ? "🔴" : days >= 90 ? "🟠" : days >= 30 ? "🟡" : "🟢";
  const typeLabel = rec.type === "in" ? "입고" : rec.type === "out" ? "출고" : "반납";
  return { emoji, days, title: `마지막 ${typeLabel}: ${rec.at} (${days}일 전)` };
}

function IdleBadge({ info }) {
  return (
    <span
      title={info.title}
      style={{
        display: "inline-flex", alignItems: "center", gap: 2, marginLeft: 6,
        fontSize: 10, fontWeight: 400, color: "#7F97AC", whiteSpace: "nowrap",
        fontFamily: "'IBM Plex Mono', monospace", verticalAlign: "middle", cursor: "help",
      }}
    >
      <span style={{ fontSize: 11, lineHeight: 1 }}>{info.emoji}</span>
      {info.days !== null ? `${info.days}일` : "-"}
    </span>
  );
}
/* ---------------- 현재고 '최근 수정' 표시 (7일간) ---------------- */
function StockEditBadge({ rec, onClick }) {
  if (!rec) return null;
  const t = new Date(String(rec.at || "").replace(" ", "T")).getTime();
  if (Number.isNaN(t)) return null;
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days >= 7) return null; // 7일이 지나면 자동으로 사라짐
  const when = days <= 0 ? "오늘" : `${days}일전`;
  return (
    <span
      onClick={(e) => { e.stopPropagation(); onClick && onClick(); }}
      title={`${rec.at} 수정 · ${rec.from} → ${rec.to} (눌러서 기록 보기)`}
      style={{
        marginLeft: 6, padding: "1px 6px", borderRadius: 8, fontSize: 10, fontWeight: 800,
        color: "#FBBF24", background: "#FBBF241f", border: "1px solid #FBBF2477",
        whiteSpace: "nowrap", cursor: "pointer", verticalAlign: "middle",
      }}
    >
      ✎ 수정 {when}
    </span>
  );
}
/* ---------------- 현재고 수정기록 창 ---------------- */
function StockEditLogModal({ initialSearch = "", onClose }) {
  useModalBackClose(onClose);
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState(initialSearch);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const rows = await fetchProgByPrefix("stockedit:");
        if (!alive) return;
        setLogs(
          rows
            .map((r) => { try { return { key: r.key, ...JSON.parse(r.value) }; } catch { return null; } })
            .filter(Boolean)
            .sort((a, b) => String(b.at).localeCompare(String(a.at)))
        );
      } catch (e) {
        console.warn("현재고 수정기록 조회 실패:", e);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((l) => String(l.code || "").toLowerCase().includes(q) || String(l.name || "").toLowerCase().includes(q));
  }, [logs, search]);

  return (
    <div
      onClick={onClose}
      className="app-modal-overlay"
      style={{ position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: 16 }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ width: "100%", maxWidth: 760, maxHeight: "88vh", display: "flex", flexDirection: "column", background: "#0F2233", border: "1px solid #38BDF866", borderRadius: 14, padding: 20 }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 800, color: "#7DD3FC" }}>📝 현재고 수정기록</div>
            <div style={{ fontSize: 11.5, color: "#7F97AC", marginTop: 2 }}>자재마스터에서 현재고를 직접 수정한 내역 · 총 {list.length}건</div>
          </div>
          <button type="button" onClick={onClose} aria-label="닫기" style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4, display: "flex" }}>
            <X size={20} />
          </button>
        </div>

        <input
          style={{ ...inputStyle, marginBottom: 12 }}
          placeholder="자재명 또는 코드 검색"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", border: "1px solid #1F3B54", borderRadius: 8 }}>
          {loading ? (
            <div style={{ padding: 30, textAlign: "center", color: "#5E86A3" }}>불러오는 중...</div>
          ) : list.length === 0 ? (
            <EmptyState icon={ScanLine} text="수정기록이 없습니다." color="#5E86A3" />
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead style={{ position: "sticky", top: 0, background: "#0B1C2C", zIndex: 1 }}>
                <tr>
                  <th style={thStyle}>수정일시</th>
                  <th style={thStyle}>자재</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>변경 내용</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>증감</th>
                </tr>
              </thead>
              <tbody>
                {list.map((l) => {
                  const diff = (Number(l.to) || 0) - (Number(l.from) || 0);
                  const c = diff > 0 ? "#35D08C" : "#EF5350";
                  return (
                    <tr key={l.key} style={{ borderTop: "1px solid #14283A" }}>
                      <td style={{ ...tdStyle, color: "#7F97AC", fontFamily: "IBM Plex Mono", fontSize: 11.5 }}>{l.at}</td>
                      <td style={{ ...tdStyle, whiteSpace: "normal" }}>
                        <div style={{ color: "#38BDF8", fontWeight: 600 }}>{l.name}</div>
                        <div style={{ color: "#7F97AC", fontFamily: "IBM Plex Mono", fontSize: 10.5 }}>{l.code}</div>
                      </td>
                      <td style={{ ...tdStyle, textAlign: "right", fontFamily: "IBM Plex Mono", fontWeight: 700 }}>
                        <span style={{ color: "#9FB4C7" }}>{l.from}</span>
                        <span style={{ color: "#5E86A3", margin: "0 6px" }}>→</span>
                        <span style={{ color: "#E7EEF5" }}>{l.to}</span>
                        <span style={{ fontSize: 10.5, color: "#7F97AC", marginLeft: 4 }}>{l.unit}</span>
                      </td>
                      <td style={{ ...tdStyle, textAlign: "right", fontFamily: "IBM Plex Mono", fontWeight: 800, color: c }}>
                        {diff > 0 ? "+" : ""}{diff}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
function MasterView({ txs, items, saveItems, notify, urgentRequests, resolveUrgentRequest, cartItems, addToCart, removeFromCart, clearCart, searchPreset, onConsumeSearchPreset }) {
  const blank = { code: "", name: "", spec: "", unit: "EA", stock: 0, safety: 0, location: "", manufacturer: "", category: "", memo: "", image_url: "", in_use: false, item_no: "" };
  const MATERIAL_PREFIX_BY_TYPE = { raw: "1", sub: "2", consumable: "4" };
  const MATERIAL_LABEL_BY_TYPE = { raw: "원자재", sub: "부자재", consumable: "소모자재" };
  const [form, setForm] = useState(blank);
  const lastActivityMap = useMemo(() => computeLastActivityMap(txs), [txs]);
   const nextItemNo = useMemo(() => {
    const nums = items.map((i) => Number(i.item_no)).filter((n) => Number.isFinite(n) && n > 0);
    return (nums.length ? Math.max(...nums) : 0) + 1;
  }, [items]);
  const [formMaterialType, setFormMaterialType] = useState("raw"); // "raw"(원자재) | "sub"(부자재)
  const [showForm, setShowForm] = useState(false);
  const [qrModalItem, setQrModalItem] = useState(null);
  const [selectedQrCodes, setSelectedQrCodes] = useState([]);
  const [masterPage, setMasterPage] = useState(1);
const [masterPageSize, setMasterPageSize] = useState(100);

  const toggleQrSelection = (code) => {
    setSelectedQrCodes((prev) => prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]);
  };

  const toggleAllQrSelection = () => {
    const codes = displayedItems.map((i) => i.code);
    setSelectedQrCodes((prev) => {
      const allSelected = codes.length > 0 && codes.every((code) => prev.includes(code));
      return allSelected ? prev.filter((code) => !codes.includes(code)) : Array.from(new Set([...prev, ...codes]));
    });
  };

  /* 원자재 / 부자재 구분 탭 (자재코드 접두사 1-/2- 기준으로 필터링) */
  const [materialFilter, setMaterialFilter] = useState("all"); // "all" | "raw" | "sub"
  const [columnFilters, setColumnFilters] = useState({ code: "", name: "", itemNo: "", memo: "", category: "all", unit: "all", stock: "all", inUse: "all" });
const updateColumnFilter = (key, value) => setColumnFilters((prev) => ({ ...prev, [key]: value }));

// ↓↓↓ 여기 추가 ↓↓↓
const [sortConfig, setSortConfig] = useState({ key: null, direction: "asc" }); // key: code|name|category|unit|stock|safety
const handleSort = (key) => {
  setSortConfig((prev) => {
    if (prev.key !== key) return { key, direction: "asc" };
    if (prev.direction === "asc") return { key, direction: "desc" };
    return { key: null, direction: "asc" }; // 다시 클릭하면 정렬 해제
  });
};
const sortArrow = (key) => (sortConfig.key === key ? (sortConfig.direction === "asc" ? " ▲" : " ▼") : "");
     useEffect(() => {
    if (searchPreset) {
      setMaterialFilter("all");
      setColumnFilters((prev) => ({ ...prev, code: searchPreset, name: "" }));
      if (onConsumeSearchPreset) onConsumeSearchPreset();
    }
  }, [searchPreset]);
  const masterFilterOptions = useMemo(() => ({
    category: Array.from(new Set(items.map((i) => String(i.category || "").trim()).filter(Boolean))).sort((a,b) => a.localeCompare(b, "ko")),
    unit: Array.from(new Set(items.map((i) => String(i.unit || "").trim()).filter(Boolean))).sort(),
  }), [items]);
 const displayedItems = useMemo(() => {
    const f = columnFilters;
    const text = (value, q) => !q || String(value || "").toLowerCase().includes(q.toLowerCase());
    const filtered = items.filter((i) => {
  if (materialFilter !== "all" && getMaterialType(i.code) !== materialFilter) return false;
  if (!text(i.code, f.code) || !text(i.name, f.name) || !text(i.memo, f.memo) || !text(i.item_no, f.itemNo)) return false;
      if (f.category !== "all" && String(i.category || "").trim() !== f.category) return false;
      if (f.unit !== "all" && String(i.unit || "").trim() !== f.unit) return false;
      if (f.stock === "low" && !(Number(i.stock) <= Number(i.safety))) return false;
      if (f.stock === "normal" && !(Number(i.stock) > Number(i.safety))) return false;
      if (f.inUse === "yes" && !i.in_use) return false;
      if (f.inUse === "no" && i.in_use) return false;
      return true;
    });

    if (!sortConfig.key) return filtered;
    const numericKeys = ["stock", "safety"];
    const dir = sortConfig.direction === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (numericKeys.includes(sortConfig.key)) {
        return ((Number(a[sortConfig.key]) || 0) - (Number(b[sortConfig.key]) || 0)) * dir;
      }
      const av = String(a[sortConfig.key] || "").toLowerCase();
      const bv = String(b[sortConfig.key] || "").toLowerCase();
      return av.localeCompare(bv, "ko") * dir;
    });
  }, [items, materialFilter, columnFilters, sortConfig]);

  // 페이지 단위로 나눠서 표시 (전체 자재를 페이지로 모두 조회 가능)
const masterTotalPages = Math.max(1, Math.ceil(displayedItems.length / masterPageSize));
const safeMasterPage = Math.min(masterPage, masterTotalPages);
const masterPageStart = (safeMasterPage - 1) * masterPageSize;

const visibleMasterItems = useMemo(
  () => displayedItems.slice(masterPageStart, masterPageStart + masterPageSize),
  [displayedItems, masterPageStart, masterPageSize]
);

// 필터/정렬/페이지크기가 바뀌면 1페이지로
useEffect(() => {
  setMasterPage(1);
}, [materialFilter, columnFilters, sortConfig, masterPageSize]);

// 자재 삭제 등으로 총 페이지가 줄어들었을 때 보정
useEffect(() => {
  if (masterPage > masterTotalPages) setMasterPage(masterTotalPages);
}, [masterPage, masterTotalPages]);

const goMasterPage = (p) => {
  const next = Math.min(Math.max(1, p), masterTotalPages);
  setMasterPage(next);
  document.querySelector(".main-content")?.scrollTo({ top: 0, behavior: "smooth" });
};

// 1 ... 4 5 [6] 7 8 ... 20 형태의 페이지 번호 목록
const masterPageNumbers = useMemo(() => {
  const set = new Set([1, masterTotalPages, safeMasterPage - 2, safeMasterPage - 1, safeMasterPage, safeMasterPage + 1, safeMasterPage + 2]);
  const nums = [...set].filter((n) => n >= 1 && n <= masterTotalPages).sort((a, b) => a - b);
  const out = [];
  nums.forEach((n, i) => {
    if (i > 0 && n - nums[i - 1] > 1) out.push(`gap-${n}`);
    out.push(n);
  });
  return out;
}, [masterTotalPages, safeMasterPage]);

  /* 경고 및 정보창(모달), 보관함 모달 상태 */
  const [selectedUrgent, setSelectedUrgent] = useState(null);
  const [showCartModal, setShowCartModal] = useState(false);
  const [copied, setCopied] = useState(false);
  const [cartSelectedCodes, setCartSelectedCodes] = useState([]);
  const [cartDetailItem, setCartDetailItem] = useState(null);

  useEffect(() => {
    setCartSelectedCodes((prev) => prev.filter((code) => cartItems.some((c) => c.code === code)));
  }, [cartItems]);
  const pendingUrgentList = useMemo(() => {
    return (urgentRequests || []).filter((r) => r.status === "pending");
  }, [urgentRequests]);

  const [uploadingImage, setUploadingImage] = useState(false);
  const [zoomedImage, setZoomedImage] = useState(null);
  const liveCameraInputRef = useRef(null);
  const galleryInputRef = useRef(null);

  const [targetItemForPhoto, setTargetItemForPhoto] = useState(null);
  const editCameraInputRef = useRef(null);
  const editGalleryInputRef = useRef(null);

  const handleImageFileSelected = async (e, targetCode = null) => {
    const file = e.target.files[0];
    if (!file) return;

    const codeToUse = targetCode || form.code.trim();
    if (!codeToUse) {
      notify("자재 코드를 먼저 입력해야 사진을 첨부할 수 있습니다.", "err");
      e.target.value = "";
      return;
    }

    try {
      setUploadingImage(true);
      notify("이미지를 압축 및 업로드 중...", "info");
      const imageUrl = await compressAndUploadImage(file, codeToUse);

      if (targetCode) {
        const nextItems = items.map((i) => (i.code === targetCode ? { ...i, image_url: imageUrl } : i));
        await saveItems(nextItems);
        notify("자재 사진이 성공적으로 업데이트되었습니다.", "ok");
      } else {
        setForm((prev) => ({ ...prev, image_url: imageUrl }));
        notify("사진 등록이 완료되었습니다.", "ok");
      }
    } catch (err) {
      console.error(err);
      const detail = err?.message || err?.error_description || String(err);
      notify(`이미지 업로드 실패: ${detail}`, "err");
    } finally {
      setUploadingImage(false);
      e.target.value = "";
    }
  };

  const [editingSafetyCode, setEditingSafetyCode] = useState(null);
  const [editingSafetyValue, setEditingSafetyValue] = useState("");

  const startEditSafety = (item) => {
    setEditingSafetyCode(item.code);
    setEditingSafetyValue(String(item.safety ?? 0));
  };
  /* 오른쪽 클릭 메뉴 (사용금지 설정/해제) */
  const [rowMenu, setRowMenu] = useState(null); // { code, x, y }
  useEffect(() => {
    if (!rowMenu) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setRowMenu(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rowMenu]);

  const toggleBlocked = async (item) => {
    const next = !item.blocked;
    if (next && !window.confirm(
      `[${item.name}] 을(를) 사용금지로 설정할까요?\n\n해제하기 전까지 입고 · 불출 · 차용을 할 수 없습니다.`
    )) return;
    const nextItems = items.map((i) => (i.code === item.code ? { ...i, blocked: next } : i));
    try {
      if (supabase) {
        const { error } = await supabase.from("items").update({ blocked: next }).eq("code", item.code);
        if (error) throw error;
      }
      await saveItems(nextItems);
      notify(next ? `[${item.name}] 사용금지로 설정했습니다.` : `[${item.name}] 사용금지를 해제했습니다.`, next ? "info" : "ok");
    } catch (e) {
      console.error("사용금지 저장 오류:", e);
      notify("사용금지 저장에 실패했습니다. Supabase items 테이블에 blocked 열이 있는지 확인해주세요.", "err");
    }
  };
    const toggleInUse = async (item) => {
    const next = !item.in_use;
    const nextItems = items.map((i) => (i.code === item.code ? { ...i, in_use: next } : i));
    try {
      if (supabase) {
        const { error } = await supabase
          .from("items")
          .update({ in_use: next })
          .eq("code", item.code);
        if (error) throw error;
      }
      await saveItems(nextItems);
      notify(next ? `[${item.name}] 실사용으로 표시되었습니다.` : `[${item.name}] 실사용 표시가 해제되었습니다.`, "ok");
    } catch (e) {
      console.error("실사용 표시 저장 오류:", e);
      notify("실사용 표시 저장에 실패했습니다.", "err");
    }
  };

  const commitEditSafety = async (code) => {
    const num = Number(editingSafetyValue);
    if (editingSafetyValue.trim() === "" || Number.isNaN(num) || num < 0) {
      notify("안전재고는 0 이상의 숫자여야 합니다.", "err");
      return;
    }
    const nextItems = items.map((i) => (i.code === code ? { ...i, safety: num } : i));
    await saveItems(nextItems);
    notify("안전재고가 수정되었습니다.", "ok");
    setEditingSafetyCode(null);
    setEditingSafetyValue("");
  };
  const [editingStockCode, setEditingStockCode] = useState(null);
  const [editingStockValue, setEditingStockValue] = useState("");
    const [stockLogOpen, setStockLogOpen] = useState(null); // { search } 현재고 수정기록 창
      // 최근 7일 안에 현재고를 수정한 자재 (코드 → 가장 최근 수정기록)
  const [recentStockEdits, setRecentStockEdits] = useState({});
  const loadRecentStockEdits = useCallback(async () => {
    if (!supabase) return;
    try {
      const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const { data, error } = await supabase
        .from("ship_issue_admin")
        .select("key, value")
        .like("key", "stockedit:%")
        .gte("updated_at", since)
        .limit(1000);
      if (error) throw error;
      const map = {};
      (data || []).forEach((r) => {
        try {
          const v = JSON.parse(r.value);
          const prev = map[v.code];
          if (!prev || String(v.at) > String(prev.at)) map[v.code] = v;
        } catch { /* 깨진 기록은 건너뜀 */ }
      });
      setRecentStockEdits(map);
    } catch (e) {
      console.warn("최근 수정 표시 조회 실패:", e);
    }
  }, []);
  useEffect(() => {
    loadRecentStockEdits();
    const t = setInterval(loadRecentStockEdits, 60000);
    return () => clearInterval(t);
  }, [loadRecentStockEdits]);

  const startEditStock = (item) => {
    setEditingStockCode(item.code);
    setEditingStockValue(String(item.stock ?? 0));
  };

  const commitEditStock = async (code) => {
    const num = Number(editingStockValue);
    if (editingStockValue.trim() === "" || Number.isNaN(num) || num < 0) {
      notify("현재고는 0 이상의 숫자여야 합니다.", "err");
      return;
    }
    const target = items.find((i) => i.code === code);
    const before = Number(target?.stock) || 0;

    // 값이 그대로면 저장·기록 없이 닫기
    if (target && before === num) {
      setEditingStockCode(null);
      setEditingStockValue("");
      return;
    }

    const nextItems = items.map((i) => (i.code === code ? { ...i, stock: num } : i));
    await saveItems(nextItems);

    // 수정기록 저장 (언제 / 몇 → 몇)
    if (target && supabase) {
      try {
        const payload = { code: target.code, name: target.name, unit: target.unit || "", from: before, to: num, at: nowStr() };
        const { error } = await supabase
          .from("ship_issue_admin")
          .upsert({ key: `stockedit:${uid("STK")}`, value: JSON.stringify(payload), updated_at: new Date().toISOString() }, { onConflict: "key" });
        if (error) throw error;
      } catch (e) {
        console.error("현재고 수정기록 저장 실패:", e);
        notify("현재고는 수정됐지만 수정기록 저장에는 실패했습니다.", "err");
      }
    }

    loadRecentStockEdits();
    notify(`현재고가 ${before} → ${num} 으로 수정되었습니다.`, "ok");
    setEditingStockCode(null);
    setEditingStockValue("");
  };
  const [editingLocationCode, setEditingLocationCode] = useState(null);
  const [editingLocationValue, setEditingLocationValue] = useState("");

  const startEditLocation = (item) => {
    setEditingLocationCode(item.code);
    setEditingLocationValue(item.location || "");
  };

  const commitEditLocation = async (code) => {
    const nextItems = items.map((i) => (i.code === code ? { ...i, location: editingLocationValue.trim() } : i));
    await saveItems(nextItems);
    notify("위치가 수정되었습니다.", "ok");
    setEditingLocationCode(null);
    setEditingLocationValue("");
  };

  const [editingMemoCode, setEditingMemoCode] = useState(null);
  const [editingMemoValue, setEditingMemoValue] = useState("");

  const startEditMemo = (item) => {
    setEditingMemoCode(item.code);
    setEditingMemoValue(item.memo || "");
  };

  const commitEditMemo = async (code) => {
    const nextItems = items.map((i) => (i.code === code ? { ...i, memo: editingMemoValue.trim() } : i));
    await saveItems(nextItems);
    notify("비고가 수정되었습니다.", "ok");
    setEditingMemoCode(null);
    setEditingMemoValue("");
  };

  const [editingCategoryCode, setEditingCategoryCode] = useState(null);
  const [editingCategoryValue, setEditingCategoryValue] = useState("");
  const [editingItemNoCode, setEditingItemNoCode] = useState(null);
  const [editingItemNoValue, setEditingItemNoValue] = useState("");

  const startEditItemNo = (item) => {
    setEditingItemNoCode(item.code);
    setEditingItemNoValue(String(item.item_no ?? ""));
  };

  const commitEditItemNo = async (code) => {
    const value = editingItemNoValue.trim();
    if (value && !/^\d+$/.test(value)) {
      notify("품목번호는 숫자로 입력해주세요.", "err");
      return;
    }
    const duplicate = value && items.some((i) => i.code !== code && String(i.item_no ?? "").trim() === value);
    if (duplicate) {
      notify("이미 사용 중인 품목번호입니다.", "err");
      return;
    }
    const nextItems = items.map((i) => (i.code === code ? { ...i, item_no: value } : i));
    await saveItems(nextItems);
    notify("품목번호가 수정되었습니다.", "ok");
    setEditingItemNoCode(null);
    setEditingItemNoValue("");
  };

  const [editingUnitCode, setEditingUnitCode] = useState(null);
  const [editingUnitValue, setEditingUnitValue] = useState("");

  const startEditUnit = (item) => {
    setEditingUnitCode(item.code);
    setEditingUnitValue(item.unit || "EA");
  };

  const commitEditUnit = async (code) => {
    const value = editingUnitValue.trim();
    if (!value) {
      notify("단위를 입력해주세요.", "err");
      return;
    }
    const target = items.find((i) => i.code === code);
    if (target && String(target.unit || "") === value) {
      setEditingUnitCode(null);
      setEditingUnitValue("");
      return;
    }
    const nextItems = items.map((i) => (i.code === code ? { ...i, unit: value } : i));
    await saveItems(nextItems);
    notify("단위가 수정되었습니다.", "ok");
    setEditingUnitCode(null);
    setEditingUnitValue("");
  };
  const startEditCategory = (item) => {
    setEditingCategoryCode(item.code);
    setEditingCategoryValue(item.category || "");
  };

  const commitEditCategory = async (code) => {
    const nextItems = items.map((i) => (i.code === code ? { ...i, category: editingCategoryValue.trim() } : i));
    await saveItems(nextItems);
    notify("카테고리가 수정되었습니다.", "ok");
    setEditingCategoryCode(null);
    setEditingCategoryValue("");
  };

  const addItem = async () => {
    if (!form.code.trim() || !form.name.trim()) {
      notify("자재코드와 품명은 필수 입력 항목입니다.", "err");
      return;
    }

        const expectedPrefix = MATERIAL_PREFIX_BY_TYPE[formMaterialType] || "2";
    if (!form.code.trim().startsWith(expectedPrefix)) {
      notify(
        `${MATERIAL_LABEL_BY_TYPE[formMaterialType]} 코드는 "${expectedPrefix}"로 시작해야 합니다. 예: ${expectedPrefix}-CG-M20-BR`,
        "err"
      );
      return;
    }

    const exists = items.some((i) => i.code.trim() === form.code.trim());
    if (exists) {
      notify("이미 존재하는 자재 코드입니다.", "err");
      return;
    }

        const newItem = {
  ...form,
  item_no: form.item_no.trim() || String(nextItemNo),
  stock: Number(form.stock) || 0,
  safety: Number(form.safety) || 0,
  in_use: !!form.in_use,
  deleted: false,
};

    const nextItems = [...items, newItem];
    await saveItems(nextItems);
    notify(`[${newItem.name}] 자재가 성공적으로 등록되었습니다.`, "ok");
    setForm(blank);
    setFormMaterialType("raw");
    setShowForm(false);
  };

  const removeItem = async (code) => {
    if (!window.confirm("정말 삭제하시겠습니까?")) return;

    if (supabase) {
      const { error } = await supabase
        .from("items")
        .update({ deleted: true, deleted_at: new Date().toISOString() })
        .eq("code", code);

      if (error) {
        notify("삭제 실패", "err");
        return;
      }
    }

    const updated = items.filter((i) => i.code !== code);
    await saveItems(updated);
    notify("삭제되었습니다.", "ok");
  };
  const bulkDeleteSelected = async () => {
    if (selectedQrCodes.length === 0) {
      notify("삭제할 자재를 먼저 선택해주세요.", "err");
      return;
    }
    if (!window.confirm(`선택한 ${selectedQrCodes.length}개 자재를 삭제하시겠습니까?`)) return;

    if (supabase) {
      const { error } = await supabase
        .from("items")
        .update({ deleted: true, deleted_at: new Date().toISOString() })
        .in("code", selectedQrCodes);

      if (error) {
        notify("선택 삭제 실패", "err");
        return;
      }
    }

    const updated = items.filter((i) => !selectedQrCodes.includes(i.code));
    await saveItems(updated);
    notify(`${selectedQrCodes.length}개 자재가 삭제되었습니다.`, "ok");
    setSelectedQrCodes([]);
  };
    const exportCSV = () => {
    const headers = ["코드,품명,규격,카테고리,단위,현재고,안전재고,거래처,비고,이미지주소,실사용,품목번호\n"];
    const rows = items.map(i => {
      const values = [
        i.code,
        i.name,
        i.spec,
        i.category,
        i.unit,
        i.stock,
        i.safety,
        i.manufacturer,
        i.memo,
        i.image_url,
        i.in_use ? "Y" : "",
        i.item_no
      ];
      return values.map((v) => {
        const value = String(v ?? "").replace(/"/g, '""');
        return `"${value}"`;
      }).join(",") + "\n";
    });
    const blob = new Blob(["\uFEFF" + headers + rows.join("")], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `MRO_자재마스터_${nowStr().split(" ")[0]}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    notify("자재 데이터가 엑셀(CSV)로 다운로드 되었습니다.", "ok");
  };
    const [saveModalOpen, setSaveModalOpen] = useState(false);

  // ESC 키로 저장 팝업 닫기
  useEffect(() => {
    if (!saveModalOpen) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setSaveModalOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saveModalOpen]);
  /* ---------- 선택한 품목만 엑셀로 저장 ---------- */
  const exportSelectedExcel = () => {
    if (selectedQrCodes.length === 0) {
      notify("엑셀로 저장할 품목을 먼저 선택해주세요.", "err");
      return;
    }
    const selectedItems = items.filter((i) => selectedQrCodes.includes(i.code));
    if (selectedItems.length === 0) {
      notify("선택한 품목을 찾을 수 없습니다.", "err");
      return;
    }

    const rows = selectedItems.map((i) => ({
      "품목번호": csvSafe(i.item_no),
      "코드": csvSafe(i.code),
      "품명": csvSafe(i.name),
      "규격": csvSafe(i.spec),
      "카테고리": csvSafe(i.category),
      "단위": csvSafe(i.unit),
      "현재고": Number(i.stock) || 0,
      "안전재고": Number(i.safety) || 0,
      "거래처": csvSafe(i.manufacturer),
      "비고": csvSafe(i.memo),
      "이미지주소": csvSafe(i.image_url),
      "실사용": i.in_use ? "Y" : "",
    }));
    const fileBase = `MRO_자재마스터_선택${selectedItems.length}개_${nowStr().split(" ")[0]}`;

    if (window.XLSX) {
      const ws = window.XLSX.utils.json_to_sheet(rows);
      ws["!cols"] = [
        { wch: 10 }, { wch: 26 }, { wch: 34 }, { wch: 36 }, { wch: 14 }, { wch: 8 },
        { wch: 10 }, { wch: 10 }, { wch: 16 }, { wch: 26 }, { wch: 40 }, { wch: 8 },
      ];
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, ws, "선택품목");
      window.XLSX.writeFile(wb, `${fileBase}.xlsx`);
      notify(`선택한 ${selectedItems.length}개 품목이 엑셀로 저장되었습니다.`, "ok");
      return;
    }

    // 엑셀 기능을 아직 못 불러왔으면 CSV로 대신 저장
    const header = Object.keys(rows[0]).join(",") + "\n";
    const body = rows
      .map((r) => Object.values(r).map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob(["\uFEFF" + header + body], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${fileBase}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    notify(`선택한 ${selectedItems.length}개 품목이 CSV로 저장되었습니다.`, "ok");
  };
  const [qrExporting, setQrExporting] = useState(false);
  const [qrLabelModalOpen, setQrLabelModalOpen] = useState(false);
   const openQrLabelModal = () => {
    if (items.length === 0) { notify("등록된 자재가 없습니다.", "err"); return; }
    if (selectedQrCodes.length === 0) { notify("QR 라벨로 다운로드할 자재를 먼저 선택해주세요.", "err"); return; }
    setQrLabelModalOpen(true);
  };
  const exportQRLabelsExcel = async (labelOpts) => {
    if (items.length === 0) { notify("등록된 자재가 없습니다.", "err"); return; }
    if (selectedQrCodes.length === 0) { notify("QR 라벨로 다운로드할 자재를 먼저 선택해주세요.", "err"); return; }
    const selectedItems = items.filter((item) => selectedQrCodes.includes(item.code));
    setQrExporting(true);
    notify(`선택한 ${selectedItems.length}개 자재의 QR 라벨을 생성 중입니다...`, "info");
    try {
      const workbook = await buildQrLabelWorkbook(selectedItems, labelOpts);
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `QR라벨_${nowStr().split(" ")[0]}.xlsx`;
      link.click();
      notify("QR 라벨 엑셀이 다운로드되었습니다.", "ok");
      setQrLabelModalOpen(false);
    } catch (e) {
      console.error(e);
      notify("QR 라벨 엑셀 생성 중 오류가 발생했습니다.", "err");
    } finally {
      setQrExporting(false);
    }
  };

 const importExcelFile = (e, mode = "merge") => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;

  const reader = new FileReader();

  if (window.XLSX) {
    reader.onload = (evt) => {
      try {
        const data = new Uint8Array(evt.target.result);
        const workbook = window.XLSX.read(data, { type: 'array' });
        const sheetName = workbook.SheetNames && workbook.SheetNames[0];
        if (!sheetName) {
          notify("엑셀 파일에 시트가 없습니다.", "err");
          return;
        }
        const worksheet = workbook.Sheets[sheetName];

        // 헤더명만으로 컬럼을 찾습니다. Excel에서 열 순서가 바뀌어도 위치로 읽지 않습니다.
        const rows = window.XLSX.utils.sheet_to_json(worksheet, {
          header: 1,
          defval: "",
          raw: false,
          blankrows: false
        });

        if (!rows || rows.length < 2) {
          notify("엑셀 파일에서 자재 데이터를 찾을 수 없습니다.", "err");
          return;
        }

        const normalizeHeader = (value) => String(value ?? "")
          .replace(/^\uFEFF/, "")
          .replace(/[\s\u00A0]/g, "")
          .replace(/[\/\\_\-]/g, "")
          .toLowerCase()
          .trim();

        const aliases = {
          code: ["코드", "자재코드", "code", "materialcode"],
          name: ["품명", "품명/규격", "품명 / 규격", "자재명", "name", "itemname"],
          spec: ["규격", "spec", "specification"],
          category: ["카테고리", "구분", "category", "type"],
          unit: ["단위", "unit"],
          stock: ["현재고", "재고", "수량", "입고수량", "재고수량", "stock", "qty"],
          safety: ["안전재고", "안전재고기준", "safety", "safetystock"],
          manufacturer: ["거래처", "생산업체", "제조사", "manufacturer", "vendor"],
          memo: ["비고", "메모", "명칭/메모", "명칭 / 메모", "memo", "remark", "remarks"],
          imageUrl: ["이미지주소", "이미지", "imageurl", "image_url", "사진", "photo"],
          inUse: ["실사용", "사용여부", "실사용여부", "inuse", "active", "use"],
          itemNo: ["품목번호", "품목번호", "itemno", "item_no", "번호"]
        };

        const headerRow = rows[0] || [];
        const headerMap = new Map();
        headerRow.forEach((h, idx) => {
          const key = normalizeHeader(h);
          if (key && !headerMap.has(key)) headerMap.set(key, idx);
        });

        const findIndex = (keys) => {
          for (const key of keys) {
            const idx = headerMap.get(normalizeHeader(key));
            if (idx !== undefined) return idx;
          }
          return -1;
        };

        const col = {};
        Object.keys(aliases).forEach((field) => {
          col[field] = findIndex(aliases[field]);
        });

        // 최소한 코드 또는 품명이 있어야 정상적인 자재 파일로 인정합니다.
        if (col.code < 0 && col.name < 0) {
          notify("엑셀 헤더를 인식하지 못했습니다. '코드' 또는 '품명' 열을 확인해주세요.", "err");
          return;
        }

        const cell = (row, field) => {
          const idx = col[field];
          if (idx < 0 || idx >= row.length) return "";
          return String(row[idx] ?? "").trim();
        };

        const toNumber = (value) => {
          const cleaned = String(value ?? "").replace(/,/g, "").trim();
          if (cleaned === "") return 0;
          const n = Number(cleaned);
          return Number.isFinite(n) ? n : 0;
        };

        const toInUse = (value) => {
          const v = String(value ?? "").trim().toLowerCase();
          return ["y", "yes", "true", "1", "사용", "실사용", "사용함", "o", "○"].includes(v);
        };

        const parsed = rows.slice(1).map((row) => {
          const code = cell(row, "code");
          const name = cell(row, "name");
          if (!code && !name) return null;

          return {
            code: code || uid("ITEM"),
            name: name || "미지정 품명",
            spec: cell(row, "spec"),
            category: cell(row, "category"),
            unit: cell(row, "unit") || "EA",
            stock: toNumber(cell(row, "stock")),
            safety: toNumber(cell(row, "safety")),
            manufacturer: cell(row, "manufacturer"),
            memo: cell(row, "memo"),
            image_url: cell(row, "imageUrl"),
            in_use: toInUse(cell(row, "inUse")),
            item_no: cell(row, "itemNo"),
            deleted: false,
          };
        }).filter(Boolean);

        if (parsed.length === 0) {
          notify("엑셀 파일에서 유효한 자재 데이터를 찾을 수 없습니다.", "err");
          return;
        }

        if (mode === "replace") {
          saveItems(parsed);
          notify(`전체교체 완료: 기존 목록을 지우고 ${parsed.length}개 자재로 교체했습니다.`, "ok");
        } else {
          // 병합: 기존 자재는 유지하고, 코드가 같으면 엑셀 값으로 갱신합니다.
          // 이미지 주소가 빈 경우에는 기존에 등록된 이미지만 유지합니다.
          const byCode = new Map(items.map((i) => [String(i.code).trim(), i]));

          parsed.forEach((p) => {
            const key = String(p.code).trim();
            const prev = byCode.get(key);
            if (prev) {
              // 엑셀에 실제로 있는 열만 덮어쓰기 (없는 열은 기존 값 유지)
              const fieldMap = {
                name: "name", spec: "spec", category: "category", unit: "unit",
                stock: "stock", safety: "safety", manufacturer: "manufacturer",
                memo: "memo", imageUrl: "image_url", inUse: "in_use", itemNo: "item_no",
              };
              const next = { ...prev };
              Object.entries(fieldMap).forEach(([f, k]) => {
                if (col[f] >= 0) next[k] = p[k];
              });
              if (!p.image_url) next.image_url = prev.image_url || "";
              byCode.set(key, next);
            } else {
              byCode.set(key, p);
            }
          });

          const merged = Array.from(byCode.values());
          saveItems(merged);
          notify(`병합 완료: 엑셀 ${parsed.length}개 항목 반영 (전체 ${merged.length}개)`, "ok");
        }
      } catch (err) {
        console.error("[자재마스터 엑셀 불러오기 오류]", err);
        notify("엑셀 파일을 처리하는 중 오류가 발생했습니다.", "err");
      } finally {
        e.target.value = "";
      }
    };

    reader.readAsArrayBuffer(file);
  } else {
    notify("엑셀 처리 기능을 불러오지 못했습니다. 페이지를 새로고침 후 다시 시도해주세요.", "err");
    e.target.value = "";
  }
};

  const triggerPhotoUpload = (code) => {
    setTargetItemForPhoto(code);
    if (window.confirm("사진 등록 방식을 선택하세요.\n확인: 라이브 촬영 / 취소: 갤러리")) {
      editCameraInputRef.current.click();
    } else {
      editGalleryInputRef.current.click();
    }
  };

  const copyCodeToClipboard = (code) => {
    navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      notify("자재코드가 클립보드에 복사되었습니다.", "ok");
      setTimeout(() => setCopied(false), 2000);
    });
  };
  const toggleCartSelect = (code) => {
    setCartSelectedCodes((prev) => prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]);
  };

  const toggleCartSelectAll = () => {
    setCartSelectedCodes((prev) => prev.length === cartItems.length ? [] : cartItems.map((c) => c.code));
  };

  const completeSelectedCartItems = async () => {
    if (cartSelectedCodes.length === 0) { notify("완료 처리할 자재를 선택해주세요.", "err"); return; }
    if (!window.confirm(`선택한 ${cartSelectedCodes.length}개 자재의 발주를 완료 처리하시겠습니까?\n장바구니에서 제거됩니다.`)) return;

    for (const code of cartSelectedCodes) {
      const cItem = cartItems.find((c) => c.code === code);
      if (cItem?.requestId) {
        try { await resolveUrgentRequest(cItem.requestId); } catch (e) { /* 이미 처리된 경우 무시 */ }
      }
    }
    cartSelectedCodes.forEach((code) => removeFromCart(code));
    notify(`${cartSelectedCodes.length}개 자재의 발주 처리가 완료되었습니다.`, "ok");
    setCartSelectedCodes([]);
  };
  const deleteSelectedCartItems = () => {
    if (cartSelectedCodes.length === 0) { notify("삭제할 자재를 먼저 선택해주세요.", "err"); return; }
    if (!window.confirm(`선택한 ${cartSelectedCodes.length}개 자재를 장바구니에서 삭제하시겠습니까?`)) return;
    cartSelectedCodes.forEach((code) => removeFromCart(code));
    notify(`선택한 ${cartSelectedCodes.length}개 자재가 장바구니에서 삭제되었습니다.`, "info");
    setCartSelectedCodes([]);
  };
    const exportCartCSV = () => {
    if (cartSelectedCodes.length === 0) { notify("다운로드할 자재를 먼저 선택해주세요.", "err"); return; }
    const targetItems = cartItems.filter((c) => cartSelectedCodes.includes(c.code));
    const headers = ["코드,품명,요청자,호선,프로젝트,요청메모/수량,현재고,단위\n"];
    const rows = targetItems.map((c) =>
      `"${csvSafe(c.code)}","${csvSafe(c.name)}","${csvSafe(c.requester || "")}","${csvSafe(c.shipNo || "")}","${csvSafe(c.project || "")}","${csvSafe(c.note || "")}",${c.stock ?? ""},"${csvSafe(c.unit || "")}"\n`
    );
    const blob = new Blob(["\uFEFF" + headers + rows.join("")], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `MRO_발주장바구니_${nowStr().split(" ")[0]}.csv`;
    link.click();
    notify(`선택한 ${targetItems.length}개 항목이 엑셀(CSV)로 다운로드 되었습니다.`, "ok");
  };
  const currentUrgentMasterItem = useMemo(() => {
    if (!selectedUrgent) return null;
    return items.find((i) => String(i.code).trim() === String(selectedUrgent.item_code).trim()) || null;
  }, [selectedUrgent, items]);

  return (
    <div>
      <style>{`
        .master-table-view { display: block; width: 100%; overflow-x: auto; }
        .master-cards-view { display: none; flex-direction: column; gap: 12px; }

        @media (max-width: 768px) {
          .master-table-view { display: none; }
          .master-cards-view { display: flex; }
        }

        .urgent-stack-container {
          display: flex;
          align-items: center;
          gap: 10px; /* 카드 사이 간격 확보 */
          padding: 8px 4px;
          overflow-x: auto;
          width: 100%;
          white-space: nowrap;
          -webkit-overflow-scrolling: touch;
        }
        .urgent-stack-item {
          transition: transform 0.25s ease, box-shadow 0.25s ease;
          cursor: pointer;
          flex-shrink: 0;
          margin-left: 0 !important; /* 겹침 현상 제거 */
        }
        .urgent-stack-item:hover {
          transform: translateY(-2px);
        }
                  /* ---- 표 정렬 ---- */
        .master-table-view :is(th, td):is(:nth-child(1), :nth-child(2), :nth-child(3), :nth-child(4), :nth-child(5), :nth-child(6), :nth-child(10), :nth-child(11), :nth-child(12), :nth-child(14), :nth-child(15)) {
  text-align: center;
}
        .master-table-view td:nth-child(14) button { margin: 0 auto; }
        .master-table-view td:nth-child(7) { overflow-wrap: anywhere; }
        .master-table-view td:nth-child(8) { overflow-wrap: anywhere; line-height: 1.4; }
        .master-table-view th select,
        .master-table-view th input:not([type="checkbox"]) {
          width: 100% !important;
          height: 30px;
          font-size: 11.5px !important;
        }
        .master-table-view td input[type="text"],
        .master-table-view td input[type="number"] {
          width: 100% !important;
          box-sizing: border-box;
        }

        /* ---- 상단 버튼 높이 통일 ---- */
        .master-toolbar button,
        .master-toolbar label > span {
          height: 40px !important;
          padding: 0 16px !important;
          box-sizing: border-box !important;
          display: inline-flex !important;
          align-items: center;
          font-size: 13.5px !important;
          white-space: nowrap;
        }

        /* ---- 필터 칩 크기 통일 ---- */
        .master-chips button {
          height: 32px;
          padding: 0 14px !important;
          font-size: 12.5px !important;
          display: inline-flex !important;
          align-items: center;
          white-space: nowrap;
        }
      `}</style>

            <style>{`
        @media (min-width: 769px) {
          .tab-panel > div:has(> .master-head) {
            display: flex; flex-direction: column;
            height: calc(100vh - 84px); min-height: 520px; overflow-y: auto;
          }
          .tab-panel > div:has(> .master-head) > * { flex-shrink: 0; }
          .tab-panel > div:has(> .master-head) > .master-table-view {
            display: flex !important; flex-direction: column;
            flex: 1 1 0; min-height: 340px; overflow: hidden;
          }
          .tab-panel > div:has(> .master-head) > .master-table-view > div {
            flex: 1; min-height: 0; max-height: none !important;
          }
        }
        .master-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
        .master-head.master-toolbar button,
        .master-head.master-toolbar label > span { height: 32px !important; padding: 0 11px !important; font-size: 12px !important; }
        .master-filters { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
        .master-filters.master-chips button { height: 28px; padding: 0 10px !important; font-size: 11.5px !important; }

        .master-table-view tbody td { padding: 3px 8px; white-space: nowrap; }
        .master-table-view tbody td:not(:nth-child(3)) { overflow: hidden; text-overflow: ellipsis; }
        .master-table-view tbody td:nth-child(8) > div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1.3; }
        .master-table-view tbody td:nth-child(9) span,
        .master-table-view tbody td:nth-child(13) span {
          max-width: 100% !important; white-space: nowrap !important; overflow: hidden;
          text-overflow: ellipsis; vertical-align: middle; box-sizing: border-box;
        }
        .master-table-view tbody td:nth-child(3) div,
        .master-table-view tbody td:nth-child(3) img { width: 30px !important; height: 30px !important; }
        .master-table-view tbody td:nth-child(3) button {
          width: 16px !important; height: 16px !important; font-size: 9px !important;
          right: -5px !important; bottom: -5px !important;
        }
        .master-table-view thead th { padding: 4px 8px; }
        .master-table-view thead th select,
        .master-table-view thead th input:not([type="checkbox"]) { height: 26px; }
        .master-table-view col:nth-child(7) { width: 178px !important; }
        .master-table-view col:nth-child(9) { width: 125px !important; }
        .master-table-view col:nth-child(11) { width: 160px !important; }
      `}</style>

      {/* 제목 + 버튼 (한 줄) */}
      <div className="master-head master-toolbar">
        <div style={{ display: "flex", alignItems: "baseline", gap: 12, minWidth: 0 }}>
          <h1 style={{ fontFamily: "Oswald, sans-serif", fontSize: 20, fontWeight: 700, margin: 0 }}>자재 마스터</h1>
          <span style={{ color: "#7F97AC", fontSize: 12, fontFamily: "IBM Plex Mono" }}>신규 자재 등록 · QR 생성 · 사진 관리 및 백업</span>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <Btn onClick={() => setShowForm((s) => !s)} variant={showForm ? "ghost" : "primary"}>
            {showForm ? <X size={14} /> : <Plus size={14} />}
            {showForm ? "취소" : "신규 자재 등록"}
          </Btn>

          <button
            onClick={() => setShowCartModal(true)}
            style={{
              display: "flex", alignItems: "center", gap: 6, borderRadius: 8,
              background: "#38BDF822", border: "1px solid #38BDF8", color: "#38BDF8",
              fontWeight: 600, cursor: "pointer", fontFamily: "'IBM Plex Mono', monospace"
            }}
          >
            <ShoppingCart size={14} />
            발주 보관함
            {cartItems.length > 0 && (
              <span style={{ background: "#38BDF8", color: "#0A1622", borderRadius: 999, padding: "1px 6px", fontSize: 10.5, fontWeight: 800 }}>
                {cartItems.length}
              </span>
            )}
          </button>

          <Btn onClick={() => setSaveModalOpen(true)} variant="subtle"><Download size={14} />엑셀 저장</Btn>
                    <Btn onClick={() => setStockLogOpen({ search: "" })} variant="subtle">📝 현재고 수정기록</Btn>
          <Btn onClick={openQrLabelModal} variant="subtle" disabled={qrExporting}>
            <QrCode size={14} />{qrExporting ? "생성 중..." : `QR 라벨${selectedQrCodes.length ? ` (${selectedQrCodes.length})` : ""}`}
          </Btn>
          <Btn onClick={bulkDeleteSelected} variant="danger" disabled={selectedQrCodes.length === 0}>
            <Trash2 size={14} />선택삭제{selectedQrCodes.length ? ` (${selectedQrCodes.length})` : ""}
          </Btn>
          <label style={{ display: "inline-block" }}>
            <input type="file" accept=".xlsx, .xls, .csv" onChange={(e) => importExcelFile(e, "merge")} style={{ display: "none" }} />
            <span style={{
              background: "#16324A", color: "#C9DAE8", border: "1px solid #274460",
              fontFamily: "'IBM Plex Mono', monospace", fontWeight: 600,
              borderRadius: 8, cursor: "pointer", display: "inline-flex", gap: 6, alignItems: "center"
            }}>
              <Upload size={14} />병합 불러오기
            </span>
          </label>
        </div>
      </div>

      <input type="file" accept="image/*" capture="environment" ref={editCameraInputRef} style={{ display: "none" }} onChange={(e) => handleImageFileSelected(e, targetItemForPhoto)} />
      <input type="file" accept="image/*" ref={editGalleryInputRef} style={{ display: "none" }} onChange={(e) => handleImageFileSelected(e, targetItemForPhoto)} />

      {/* 필터 칩 + 범례 (한 줄) */}
      <div className="master-filters master-chips">
        {[
          { id: "all", label: `전체 (${items.length})` },
          { id: "sub", label: `부자재 (${items.filter((i) => getMaterialType(i.code) === "sub").length})` },
          { id: "consumable", label: `소모자재 (${items.filter((i) => getMaterialType(i.code) === "consumable").length})` },
        ].map((f) => (
          <button
            key={f.id}
            onClick={() => setMaterialFilter(f.id)}
            style={{
              borderRadius: 8, fontWeight: 700,
              border: materialFilter === f.id ? `1px solid ${MATERIAL_TYPE_META[f.id]?.color || "#38BDF8"}` : "1px solid #1F3B54",
              background: materialFilter === f.id ? `${MATERIAL_TYPE_META[f.id]?.color || "#38BDF8"}1f` : "#0B1C2C",
              color: materialFilter === f.id ? (MATERIAL_TYPE_META[f.id]?.color || "#38BDF8") : "#7F97AC",
              cursor: "pointer", fontFamily: "'IBM Plex Mono', monospace", whiteSpace: "nowrap",
            }}
          >
            {f.label}
          </button>
        ))}

        <span style={{ width: 1, height: 18, background: "#1F3B54", margin: "0 4px" }} />
        <span style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>실사용:</span>
        {[
          { id: "all", label: "전체" },
          { id: "yes", label: `실사용 (${items.filter((i) => i.in_use).length})` },
          { id: "no", label: `미사용/미확인 (${items.length - items.filter((i) => i.in_use).length})` },
        ].map((f) => (
          <button
            key={f.id}
            onClick={() => updateColumnFilter("inUse", f.id)}
            style={{
              borderRadius: 8, fontWeight: 700,
              border: columnFilters.inUse === f.id ? "1px solid #35D08C" : "1px solid #1F3B54",
              background: columnFilters.inUse === f.id ? "#35D08C1f" : "#0B1C2C",
              color: columnFilters.inUse === f.id ? "#35D08C" : "#7F97AC",
              cursor: "pointer", whiteSpace: "nowrap",
            }}
          >
            {f.label}
          </button>
        ))}

        <span style={{ marginLeft: "auto", fontSize: 10.5, color: "#5E86A3", fontFamily: "'IBM Plex Mono', monospace" }}>
          마지막 입출고: 🟢 30일 미만 · 🟡 30~89일 · 🟠 90~179일 · 🔴 180일 이상 · ⚪ 이력 없음
        </span>
      </div>

      {/* 긴급요청 바 (얇게) */}
      <div style={{
        background: pendingUrgentList.length > 0 ? "linear-gradient(90deg, #2A1010 0%, #150B0B 100%)" : "#0B1C2C",
        border: `1px solid ${pendingUrgentList.length > 0 ? "#EF535066" : "#1E3A5F"}`,
        borderRadius: 10, padding: "5px 12px", marginBottom: 8,
        display: "flex", alignItems: "center", gap: 12, minHeight: 38,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <AlertTriangle size={15} color={pendingUrgentList.length > 0 ? "#FF6B6B" : "#5E86A3"} />
          <span style={{
            fontSize: 12, fontWeight: 700,
            color: pendingUrgentList.length > 0 ? "#FF6B6B" : "#5E86A3",
            fontFamily: "'IBM Plex Mono', monospace"
          }}>
            긴급발주 요청 ({pendingUrgentList.length})
          </span>
        </div>

        {pendingUrgentList.length === 0 ? (
          <span style={{ fontSize: 11.5, color: "#5E86A3", fontFamily: "'IBM Plex Mono', monospace" }}>
            현재 접수된 긴급 발주 요청이 없습니다.
          </span>
        ) : (
          <div className="urgent-stack-container">
            {pendingUrgentList.map((req) => (
              <div
                key={req.id}
                onClick={() => setSelectedUrgent(req)}
                className="urgent-stack-item"
                style={{
                  background: "#1E0F0F", border: "1px solid #EF5350AA", borderRadius: 8,
                  padding: "4px 12px", display: "flex", alignItems: "center", gap: 8, minWidth: 180,
                }}
              >
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#FF5252", boxShadow: "0 0 6px #FF5252", flexShrink: 0 }} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "#FFD1D1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {req.item_name}
                  </div>
                  <div style={{ fontSize: 10, color: "#FFA8A8", fontFamily: "IBM Plex Mono" }}>
                    {req.requester} · {timeAgoStr(req.created_at)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {showForm && (
        <Card style={{ padding: 22, marginBottom: 20 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14 }}>
             <Field label="구분 *">
              <Select
                value={MATERIAL_LABEL_BY_TYPE[formMaterialType] || "원자재"}
                onChange={(e) => {
                  const found = Object.entries(MATERIAL_LABEL_BY_TYPE).find(([, label]) => label === e.target.value);
                  setFormMaterialType(found ? found[0] : "raw");
                }}
                options={["원자재", "부자재", "소모자재"]}
              />
            </Field>
                        <Field label="자재코드 *">
              <input
                style={inputStyle}
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
                placeholder={`예: ${MATERIAL_PREFIX_BY_TYPE[formMaterialType]}-CG-M32-BR`}
              />
            </Field>
            <Field label="품명 *"><input style={inputStyle} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="예: 케이블 글랜드" /></Field>
            <Field label="규격"><input style={inputStyle} value={form.spec} onChange={(e) => setForm({ ...form, spec: e.target.value })} placeholder="예: Brass Gland M32" /></Field>
            <Field label="거래처"><input style={inputStyle} value={form.manufacturer} onChange={(e) => setForm({ ...form, manufacturer: e.target.value })} placeholder="예: 동아베스텍" /></Field>
            <Field label="카테고리"><input style={inputStyle} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="예: 글랜드" /></Field>
            <Field label="단위">
              <Select value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} options={["EA", "m", "kg", "roll", "set"]} />
            </Field>
            <Field label="초기 재고"><input style={inputStyle} type="number" value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} /></Field>
            <Field label="안전재고 기준"><input style={inputStyle} type="number" value={form.safety} onChange={(e) => setForm({ ...form, safety: e.target.value })} /></Field>
            <Field label="저장 위치"><input style={inputStyle} value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="예: A-03" /></Field>
            <Field label="품목번호 (검색·QR태그용, 비워두면 자동채번)">
  <div style={{ display: "flex", gap: 6 }}>
    <input
      style={inputStyle}
      value={form.item_no}
      onChange={(e) => setForm({ ...form, item_no: e.target.value })}
      placeholder={`예: ${nextItemNo}`}
    />
    <Btn variant="subtle" onClick={() => setForm({ ...form, item_no: String(nextItemNo) })}>자동채번</Btn>
  </div>
</Field>
            <div style={{ gridColumn: "1 / -1", background: "#0B1C2C", padding: 14, borderRadius: 8, border: "1px dashed #274460" }}>
              <span style={{ fontSize: 13, color: "#9FB4C7", fontWeight: 600, display: "block", marginBottom: 8 }}>
                자재 사진 첨부 (자동 압축)
              </span>

              <input
                type="file"
                accept="image/*"
                capture="environment"
                ref={liveCameraInputRef}
                style={{ display: "none" }}
                onChange={(e) => handleImageFileSelected(e, null)}
              />
              <input
                type="file"
                accept="image/*"
                ref={galleryInputRef}
                style={{ display: "none" }}
                onChange={(e) => handleImageFileSelected(e, null)}
              />

              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <Btn
                  variant="subtle"
                  disabled={uploadingImage || !form.code.trim()}
                  onClick={() => liveCameraInputRef.current && liveCameraInputRef.current.click()}
                  style={{ fontSize: 13, padding: "8px 14px" }}
                >
                  <Camera size={16} /> 촬영
                </Btn>
                <Btn
                  variant="subtle"
                  disabled={uploadingImage || !form.code.trim()}
                  onClick={() => galleryInputRef.current && galleryInputRef.current.click()}
                  style={{ fontSize: 13, padding: "8px 14px" }}
                >
                  <ImageIcon size={16} /> 갤러리
                </Btn>

                {form.image_url && (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto" }}>
                    <img src={form.image_url} alt="미리보기" style={{ width: 40, height: 40, borderRadius: 6, objectFit: "cover", border: "1px solid #38BDF8" }} />
                    <span style={{ fontSize: 12, color: "#35D08C" }}>✓ 등록됨</span>
                  </div>
                )}
              </div>
            </div>
          </div>
          <div style={{ marginTop: 16 }}>
            <Btn onClick={addItem} disabled={uploadingImage}><Plus size={16} />등록 완료</Btn>
          </div>
        </Card>
      )}

      {/* 1) PC/태블릿용 테이블 뷰 */}
      <Card style={{ padding: 8 }} className="master-table-view">
        <div style={{ maxHeight: "calc(100vh - 240px)", overflow: "auto", width: "100%" }}>
          <table style={{ width: "100%", minWidth: 1440, tableLayout: "fixed" }}>
  <colgroup>
    <col style={{ width: 44 }} />
    <col style={{ width: 52 }} />
    <col style={{ width: 62 }} />
    <col style={{ width: 88 }} />
    <col style={{ width: 88 }} />
    <col style={{ width: 90 }} />    {/* 품목번호 - 새로 추가 */}
    <col style={{ width: 150 }} />   {/* 코드 - 폭 살짝 줄임 */}
    <col />
    <col style={{ width: 110 }} />
    <col style={{ width: 70 }} />
    <col style={{ width: 100 }} />
    <col style={{ width: 100 }} />
    <col style={{ width: 150 }} />
    <col style={{ width: 72 }} />
    <col style={{ width: 56 }} />
  </colgroup>
            <thead style={{ position: "sticky", top: 0, background: "#0F2233", zIndex: 1 }}>
                            <tr style={{ color: "#5E86A3", fontFamily: "IBM Plex Mono", fontSize: 11.5, textTransform: "uppercase" }}>
                <th style={{ width: 42, textAlign: "center" }}>
                  <input type="checkbox" checked={displayedItems.length > 0 && displayedItems.every((i) => selectedQrCodes.includes(i.code))} onChange={toggleAllQrSelection} title="현재 목록 전체 선택" />
                </th><th>No.</th><th>사진</th><th>구분</th><th>실사용</th><th onClick={() => handleSort("item_no")} style={{ cursor: "pointer", userSelect: "none" }}>품목번호{sortArrow("item_no")}</th><th onClick={() => handleSort("code")} style={{ cursor: "pointer", userSelect: "none" }}>코드{sortArrow("code")}</th>
<th onClick={() => handleSort("name")} style={{ cursor: "pointer", userSelect: "none" }}>품명 / 규격{sortArrow("name")}</th>
<th onClick={() => handleSort("category")} style={{ cursor: "pointer", userSelect: "none" }}>카테고리{sortArrow("category")}</th>
<th onClick={() => handleSort("unit")} style={{ cursor: "pointer", userSelect: "none" }}>단위{sortArrow("unit")}</th>
<th onClick={() => handleSort("stock")} style={{ cursor: "pointer", userSelect: "none" }}>현재고{sortArrow("stock")}</th>
<th onClick={() => handleSort("safety")} style={{ cursor: "pointer", userSelect: "none" }}>안전재고{sortArrow("safety")}</th>
                <th style={{ width: 190, whiteSpace: "nowrap" }}>비고</th>
                <th style={{ width: 62, textAlign: "center", whiteSpace: "nowrap" }}>QR</th>
                <th style={{ width: 48, textAlign: "center", whiteSpace: "nowrap", paddingLeft: 4, paddingRight: 4 }}>삭제</th>
              </tr>
                            <tr style={{ background: "#0B1C2C" }}>
                <th></th><th></th><th></th>
                <th>              
                  <select value={materialFilter} onChange={(e) => setMaterialFilter(e.target.value)} style={{ ...inputStyle, width: 84, padding: "4px 6px", fontSize: 10.5 }}>
                    <option value="all">전체</option><option value="raw">원자재</option><option value="sub">부자재</option><option value="consumable">소모자재</option>
                  </select>
                </th>
                <th>
                  <select value={columnFilters.inUse} onChange={(e) => updateColumnFilter("inUse", e.target.value)} style={{ ...inputStyle, width: 84, padding: "4px 6px", fontSize: 10.5 }}>
                    <option value="all">전체</option><option value="yes">실사용</option><option value="no">미사용</option>
                  </select>
                </th>
                <th><input value={columnFilters.itemNo} onChange={(e) => updateColumnFilter("itemNo", e.target.value)} placeholder="번호" style={{ ...inputStyle, width: 78, padding: "4px 6px", fontSize: 10.5 }} /></th>
                <th><input value={columnFilters.code} onChange={(e) => updateColumnFilter("code", e.target.value)} placeholder="코드" style={{ ...inputStyle, width: 105, padding: "4px 6px", fontSize: 10.5 }} /></th>
                <th><input value={columnFilters.name} onChange={(e) => updateColumnFilter("name", e.target.value)} placeholder="품명" style={{ ...inputStyle, width: 130, padding: "4px 6px", fontSize: 10.5 }} /></th>
                <th><select value={columnFilters.category} onChange={(e) => updateColumnFilter("category", e.target.value)} style={{ ...inputStyle, width: 95, padding: "4px 6px", fontSize: 10.5 }}><option value="all">전체</option>{masterFilterOptions.category.map(v => <option key={v} value={v}>{v}</option>)}</select></th>
                <th></th>{/* 단위 */}
<th></th>{/* 현재고 */}
<th></th>{/* 안전재고 */}
<th>
  <input
    value={columnFilters.memo}
    onChange={(e) => updateColumnFilter("memo", e.target.value)}
    placeholder="비고"
    style={{ ...inputStyle, width: "100%", padding: "4px 6px", fontSize: 10.5 }}
  />
</th>
<th></th>{/* QR */}
<th></th>{/* 삭제 */}
              </tr>
            </thead>
            <tbody>
              {visibleMasterItems.map((i, index) => {
                const st = statusOf(i);
                const mType = getMaterialType(i.code);
                return (
                <tr
                  key={i.code}
                  style={i.blocked ? { background: "rgba(239,83,80,0.10)" } : undefined}
                  onContextMenu={(e) => {
                    if (e.target.closest("input, textarea")) return; // 입력칸에서는 원래 메뉴
                    e.preventDefault();
                    setRowMenu({ code: i.code, x: e.clientX, y: e.clientY });
                  }}
                >
                  <td style={{ textAlign: "center" }}>
                    <input type="checkbox" checked={selectedQrCodes.includes(i.code)} onChange={() => toggleQrSelection(i.code)} />
                  </td>
                  <td>{masterPageStart + index + 1}</td>
                  <td>
  <div style={{ position: "relative", width: 38, height: 38, margin: "0 auto" }}>
    {i.image_url ? (
      <img
        src={i.image_url}
        alt={i.name}
        onClick={() => setZoomedImage(i.image_url)}
        title="클릭하여 사진 확대"
        style={{
          width: 38, height: 38, borderRadius: 6, objectFit: "cover", display: "block",
          border: "1px solid #274460", cursor: "zoom-in",
        }}
      />
    ) : (
      <div
        onClick={() => triggerPhotoUpload(i.code)}
        title="사진 없음 · 클릭하여 등록"
        style={{
          width: 38, height: 38, borderRadius: 6, boxSizing: "border-box",
          border: "1px dashed #274460", background: "#0B1C2C", color: "#3E5975",
          display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer",
        }}
      >
        <ImageIcon size={16} />
      </div>
    )}
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); triggerPhotoUpload(i.code); }}
      title={i.image_url ? "사진 수정" : "사진 등록"}
      style={{
        position: "absolute", right: -7, bottom: -7, width: 20, height: 20, padding: 0,
        borderRadius: "50%", border: "1px solid #F5A623", background: "#0F2233",
        fontSize: 11, lineHeight: 1, cursor: "pointer",
        display: "flex", alignItems: "center", justifyContent: "center",
      }}
    >
      📷
    </button>
  </div>
</td>
                                    <td>
                    <span style={{
                      display: "inline-block", padding: "2px 8px", borderRadius: 10, fontSize: 10.5, fontWeight: 700,
                      color: MATERIAL_TYPE_META[mType].color, background: `${MATERIAL_TYPE_META[mType].color}1f`,
                      fontFamily: "'IBM Plex Mono', monospace", whiteSpace: "nowrap",
                    }}>
                      {MATERIAL_TYPE_META[mType].label}
                    </span>
                  </td>
                  <td style={{ textAlign: "center" }}>
                    <button
                      onClick={() => toggleInUse(i)}
                      title={i.in_use ? "실사용 해제" : "실사용으로 표시 (모든 기기에 공유됨)"}
                      style={{
                        display: "inline-flex", alignItems: "center", justifyContent: "center",
                        background: i.in_use ? "#35D08C1f" : "transparent",
                        border: `1px solid ${i.in_use ? "#35D08C" : "#274460"}`,
                        borderRadius: 6, padding: "5px 7px", cursor: "pointer",
                        color: i.in_use ? "#35D08C" : "#5E86A3",
                      }}
                    >
                      <CheckCircle2 size={14} />
                    </button>
                  </td>
                  <td style={{ fontFamily: "IBM Plex Mono", color: "#F5A623", fontWeight: 700, textAlign: "center" }}>
                    {editingItemNoCode === i.code ? (
                      <input
                        type="text"
                        inputMode="numeric"
                        autoFocus
                        value={editingItemNoValue}
                        onChange={(e) => setEditingItemNoValue(e.target.value.replace(/\D/g, ""))}
                        onBlur={() => commitEditItemNo(i.code)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitEditItemNo(i.code);
                          if (e.key === "Escape") setEditingItemNoCode(null);
                        }}
                        style={{ ...inputStyle, width: 72, padding: "4px 6px", fontSize: 12, textAlign: "center" }}
                      />
                    ) : (
                      <span
                        onClick={() => startEditItemNo(i)}
                        title="클릭하여 품목번호 수정"
                        style={{ cursor: "pointer", display: "inline-block", minWidth: 40, padding: "3px 7px", border: "1px solid #F5A62366", borderRadius: 5, background: "#0B1C2C" }}
                      >
                        {i.item_no || "-"}
                      </span>
                    )}
                  </td>
                  <td style={{ fontFamily: "IBM Plex Mono", color: "#9FB4C7", fontWeight: 600 }}>{i.code}</td>
                  <td>
               <div style={{ fontWeight: 600, fontSize: 14 }}>
                 {i.name}
                 <IdleBadge info={getIdleInfo(lastActivityMap, i.code)} />
                 </div>
                  {i.spec && <div style={{ fontSize: 11.5, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>{i.spec}</div>}
                  {i.blocked && (
                    <div style={{ marginTop: 3, fontSize: 11.5, fontWeight: 700, color: "#FF6B6B" }}>🚫 사용금지</div>
                  )}
                 </td>                  
                  <td style={{ color: "#9FB4C7", fontSize: 12.5 }}>
                    {editingCategoryCode === i.code ? (
                      <input
                        type="text"
                        autoFocus
                        value={editingCategoryValue}
                        onChange={(e) => setEditingCategoryValue(e.target.value)}
                        onBlur={() => commitEditCategory(i.code)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitEditCategory(i.code);
                          if (e.key === "Escape") setEditingCategoryCode(null);
                        }}
                        style={{ ...inputStyle, width: 110, padding: "4px 8px", fontSize: 13 }}
                      />
                    ) : (
                      <span
                        onClick={() => startEditCategory(i)}
                        title="클릭하여 카테고리 수정"
                        style={{ cursor: "pointer", display: "inline-block", padding: "3px 8px", border: "1px solid #38BDF866", borderRadius: 5, background: "#0B1C2C" }}
                      >
                        {i.category || "-"}
                      </span>
                    )}
                  </td>
                                    <td style={{ fontFamily: "IBM Plex Mono", color: "#9FB4C7" }}>
                    {editingUnitCode === i.code ? (
                      <input
                        type="text"
                        autoFocus
                        value={editingUnitValue}
                        onChange={(e) => setEditingUnitValue(e.target.value)}
                        onBlur={() => commitEditUnit(i.code)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitEditUnit(i.code);
                          if (e.key === "Escape") setEditingUnitCode(null);
                        }}
                        style={{ ...inputStyle, width: 56, padding: "4px 6px", fontSize: 12.5, textAlign: "center" }}
                      />
                    ) : (
                      <span
                        onClick={() => startEditUnit(i)}
                        title="클릭하여 단위 수정"
                        style={{ cursor: "pointer", display: "inline-block", minWidth: 34, padding: "3px 8px", border: "1px solid #38BDF866", borderRadius: 5, background: "#0B1C2C" }}
                      >
                        {i.unit || "-"}
                      </span>
                    )}
                  </td>
                                    <td style={{ fontFamily: "IBM Plex Mono", fontWeight: 600, fontSize: 13.5, color: st === "danger" ? "#EF5350" : st === "warn" ? "#F5A623" : "#E7EEF5" }}>
                    {editingStockCode === i.code ? (
                      <input
                        type="number"
                        min="0"
                        autoFocus
                        value={editingStockValue}
                        onChange={(e) => setEditingStockValue(e.target.value)}
                        onBlur={() => commitEditStock(i.code)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitEditStock(i.code);
                          if (e.key === "Escape") setEditingStockCode(null);
                        }}
                        style={{ ...inputStyle, width: 84, padding: "4px 8px", fontSize: 13 }}
                      />
                    ) : (
                      <>
                        <span
                          onClick={() => startEditStock(i)}
                          title="클릭하여 현재고 수정"
                          style={{ cursor: "pointer", display: "inline-block", padding: "3px 8px", border: "1px solid #F5A62366", borderRadius: 5, background: "#0B1C2C" }}
                        >
                          {i.stock}
                        </span>
                        <StockEditBadge rec={recentStockEdits[i.code]} onClick={() => setStockLogOpen({ search: i.code })} />
                      </>
                    )}
                  </td>
                  <td style={{ fontFamily: "IBM Plex Mono", color: "#7F97AC", fontSize: 13 }}>
                    {editingSafetyCode === i.code ? (
                      <input
                        type="number"
                        min="0"
                        autoFocus
                        value={editingSafetyValue}
                        onChange={(e) => setEditingSafetyValue(e.target.value)}
                        onBlur={() => commitEditSafety(i.code)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitEditSafety(i.code);
                          if (e.key === "Escape") setEditingSafetyCode(null);
                        }}
                        style={{ ...inputStyle, width: 84, padding: "4px 8px", fontSize: 13 }}
                      />
                    ) : (
                      <span
                        onClick={() => startEditSafety(i)}
                        title="클릭하여 안전재고 수정"
                        style={{ cursor: "pointer", display: "inline-block", padding: "3px 8px", border: "1px solid #7F97AC66", borderRadius: 5, background: "#0B1C2C" }}
                      >
                        {i.safety}
                      </span>
                    )}
                  </td>
                  <td style={{ color: "#9FB4C7", fontSize: 12.5, maxWidth: 220 }}>
                    {editingMemoCode === i.code ? (
                      <input
                        type="text"
                        autoFocus
                        value={editingMemoValue}
                        onChange={(e) => setEditingMemoValue(e.target.value)}
                        onBlur={() => commitEditMemo(i.code)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitEditMemo(i.code);
                          if (e.key === "Escape") setEditingMemoCode(null);
                        }}
                        style={{ ...inputStyle, width: 180, padding: "4px 8px", fontSize: 13 }}
                      />
                    ) : (
                      <span
                        onClick={() => startEditMemo(i)}
                        title="클릭하여 비고 수정"
                        style={{ cursor: "pointer", display: "inline-block", padding: "3px 8px", border: "1px solid #38BDF866", borderRadius: 5, background: "#0B1C2C", maxWidth: 220, whiteSpace: "normal", wordBreak: "break-word" }}
                      >
                        {i.memo || "비고 입력"}
                      </span>
                    )}
                  </td>
                  <td style={{ width: 62, textAlign: "center", paddingLeft: 4, paddingRight: 4 }}>
                    <button
                      onClick={() => setQrModalItem(i)}
                      style={{ background: "#16324A", border: "1px solid #274460", color: "#F5A623", padding: "5px 8px", borderRadius: 6, cursor: "pointer", display: "flex", alignItems: "center", gap: 4, fontSize: 11.5, fontFamily: "IBM Plex Mono" }}
                    >
                      <QrCode size={13} /> QR
                    </button>
                  </td>
                  <td style={{ width: 48, textAlign: "center", paddingLeft: 2, paddingRight: 2 }}>
                    <button onClick={() => removeItem(i.code)} style={{ background: "none", border: "none", color: "#EF5350", cursor: "pointer", padding: 4 }}>
                      <Trash2 size={15} />
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {/* 2) 모바일 전용 카드 뷰 */}
      <div className="master-cards-view">
        {displayedItems.length === 0 ? (
          <Card style={{ padding: 20 }}>
            <EmptyState icon={Package} text="등록된 자재가 없습니다." color="#5E86A3" />
          </Card>
        ) : (
          visibleMasterItems.map((i) => {
            const st = statusOf(i);
            const mType = getMaterialType(i.code);
            return (
              <Card key={i.code} style={{ padding: 14 }}>
                <div style={{ display: "flex", gap: 10, alignItems: "flex-start", marginBottom: 10 }}>
                  <input type="checkbox" checked={selectedQrCodes.includes(i.code)} onChange={() => toggleQrSelection(i.code)} title="QR 라벨 선택" style={{ marginTop: 8, flexShrink: 0 }} />
                  {i.image_url ? (
                    <img
                      src={i.image_url}
                      alt={i.name}
                      onClick={() => triggerPhotoUpload(i.code)}
                      style={{ width: 48, height: 48, borderRadius: 8, objectFit: "cover", flexShrink: 0 }}
                    />
                  ) : (
                    <div
                      onClick={() => triggerPhotoUpload(i.code)}
                      style={{ width: 48, height: 48, borderRadius: 8, background: "#0B1C2C", border: "1px solid #274460", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, cursor: "pointer" }}
                    >
                      <Camera size={18} color="#5E86A3" />
                    </div>
                  )}

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 2 }}>
                      <span style={{
                        display: "inline-block", padding: "1px 7px", borderRadius: 10, fontSize: 10, fontWeight: 700,
                        color: MATERIAL_TYPE_META[mType].color, background: `${MATERIAL_TYPE_META[mType].color}1f`,
                        fontFamily: "'IBM Plex Mono', monospace", flexShrink: 0,
                      }}>
                        {MATERIAL_TYPE_META[mType].label}
                      </span>
                      <div style={{ fontWeight: 700, fontSize: 15, color: "#38BDF8", wordBreak: "break-all" }}>
  {i.name}
  <IdleBadge info={getIdleInfo(lastActivityMap, i.code)} />
</div>
                    </div>
                    <div style={{ fontSize: 11.5, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 2 }}>
                      {i.code} {i.spec ? `| ${i.spec}` : ""}
                    </div>
                  </div>

                                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                    <button
                      onClick={() => toggleInUse(i)}
                      title={i.in_use ? "실사용 해제" : "실사용으로 표시"}
                      style={{
                        background: i.in_use ? "#35D08C1f" : "#0B1C2C",
                        border: `1px solid ${i.in_use ? "#35D08C" : "#274460"}`,
                        color: i.in_use ? "#35D08C" : "#5E86A3",
                        padding: "6px 8px", borderRadius: 6, cursor: "pointer",
                      }}
                    >
                      <CheckCircle2 size={14} />
                    </button>
                    <button
                      onClick={() => {
                        if (window.innerWidth > 768) {
                          setQrModalItem(i);
                        }
                      }}
                      style={{ background: "#16324A", border: "1px solid #274460", color: "#F5A623", padding: "6px 8px", borderRadius: 6, cursor: "pointer" }}
                    >
                      <QrCode size={14} />
                    </button>
                    <button
                      onClick={() => removeItem(i.code)}
                      style={{ background: "#2A1818", border: "1px solid #4A2A2A", color: "#EF5350", padding: "6px 8px", borderRadius: 6, cursor: "pointer" }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, background: "#0B1C2C", padding: "8px 10px", borderRadius: 6, fontSize: 12, marginBottom: 10 }}>
                  

                  <div>
                    <span style={{ color: "#5E86A3", display: "block", fontSize: 10.5 }}>카테고리</span>
                    {editingCategoryCode === i.code ? (
                      <input
                        type="text"
                        autoFocus
                        value={editingCategoryValue}
                        onChange={(e) => setEditingCategoryValue(e.target.value)}
                        onBlur={() => commitEditCategory(i.code)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitEditCategory(i.code);
                          if (e.key === "Escape") setEditingCategoryCode(null);
                        }}
                        style={{ ...inputStyle, width: "100%", padding: "2px 4px", fontSize: 12 }}
                      />
                    ) : (
                      <span onClick={() => startEditCategory(i)} style={{ display: "inline-block", color: "#E7EEF5", border: "1px solid #38BDF866", borderRadius: 5, padding: "2px 7px", background: "#0B1C2C", cursor: "pointer" }}>
                        {i.category || "미지정"}
                      </span>
                    )}
                  </div>
                  <div>
                    <span style={{ color: "#5E86A3", display: "block", fontSize: 10.5 }}>비고</span>
                    {editingMemoCode === i.code ? (
                      <input
                        type="text"
                        autoFocus
                        value={editingMemoValue}
                        onChange={(e) => setEditingMemoValue(e.target.value)}
                        onBlur={() => commitEditMemo(i.code)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitEditMemo(i.code);
                          if (e.key === "Escape") setEditingMemoCode(null);
                        }}
                        style={{ ...inputStyle, width: "100%", padding: "2px 4px", fontSize: 12 }}
                      />
                    ) : (
                      <span
                        onClick={() => startEditMemo(i)}
                        style={{ display: "inline-block", color: "#E7EEF5", border: "1px solid #38BDF866", borderRadius: 5, padding: "3px 7px", background: "#0B1C2C", whiteSpace: "pre-wrap", wordBreak: "break-word" }}
                        title={i.memo || ""}
                      >
                        {i.memo || "비고 입력"}
                      </span>
                    )}
                  </div>
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderTop: "1px solid #1A3146", paddingTop: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <Led status={st} size={8} />
                    <span style={{ fontSize: 12, color: "#9FB4C7" }}>
                      안전재고:{" "}
                      {editingSafetyCode === i.code ? (
                        <input
                          type="number"
                          min="0"
                          autoFocus
                          value={editingSafetyValue}
                          onChange={(e) => setEditingSafetyValue(e.target.value)}
                          onBlur={() => commitEditSafety(i.code)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitEditSafety(i.code);
                            if (e.key === "Escape") setEditingSafetyCode(null);
                          }}
                          style={{ ...inputStyle, width: 50, padding: "2px 4px", fontSize: 11, display: "inline-block" }}
                        />
                      ) : (
                        <strong onClick={() => startEditSafety(i)} style={{ borderBottom: "1px dashed #5E86A3", cursor: "pointer" }}>
                          {i.safety} {i.unit}
                        </strong>
                      )}
                    </span>
                  </div>

                                    <div style={{ fontFamily: "IBM Plex Mono", fontSize: 15, fontWeight: 700, color: st === "danger" ? "#EF5350" : st === "warn" ? "#F5A623" : "#35D08C" }}>
                    {editingStockCode === i.code ? (
                      <input
                        type="number"
                        min="0"
                        autoFocus
                        value={editingStockValue}
                        onChange={(e) => setEditingStockValue(e.target.value)}
                        onBlur={() => commitEditStock(i.code)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitEditStock(i.code);
                          if (e.key === "Escape") setEditingStockCode(null);
                        }}
                        style={{ ...inputStyle, width: 70, padding: "2px 4px", fontSize: 13, display: "inline-block" }}
                      />
                    ) : (
                      <>
                        <span onClick={() => startEditStock(i)} style={{ cursor: "pointer", borderBottom: "1px dashed #5E86A3" }}>
                          {i.stock}
                        </span>
                        <StockEditBadge rec={recentStockEdits[i.code]} />
                      </>
                    )}{" "}
                                        {editingUnitCode === i.code ? (
                      <input
                        type="text"
                        autoFocus
                        value={editingUnitValue}
                        onChange={(e) => setEditingUnitValue(e.target.value)}
                        onBlur={() => commitEditUnit(i.code)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitEditUnit(i.code);
                          if (e.key === "Escape") setEditingUnitCode(null);
                        }}
                        style={{ ...inputStyle, width: 48, padding: "2px 4px", fontSize: 12, display: "inline-block" }}
                      />
                    ) : (
                      <span
                        onClick={() => startEditUnit(i)}
                        style={{ fontSize: 11, fontWeight: 400, color: "#7F97AC", borderBottom: "1px dashed #5E86A3", cursor: "pointer" }}
                      >
                        {i.unit || "-"}
                      </span>
                    )}
                  </div>
                </div>
              </Card>
            );
          })
        )}
      </div>
            {displayedItems.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginTop: 8, flexShrink: 0 }}>
          <div style={{ fontSize: 11.5, color: "#7F97AC", fontFamily: "'IBM Plex Mono', monospace" }}>
            전체 {displayedItems.length.toLocaleString()}개 중 {(masterPageStart + 1).toLocaleString()}–{Math.min(masterPageStart + masterPageSize, displayedItems.length).toLocaleString()}번
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", justifyContent: "center" }}>
            <button
              type="button"
              onClick={() => goMasterPage(safeMasterPage - 1)}
              disabled={safeMasterPage <= 1}
              style={{ padding: "4px 10px", borderRadius: 7, fontSize: 12, border: "1px solid #274460", background: "#0B1C2C", color: safeMasterPage <= 1 ? "#395268" : "#9FB4C7", cursor: safeMasterPage <= 1 ? "default" : "pointer" }}
            >이전</button>

            {masterPageNumbers.map((p) =>
              typeof p === "string" ? (
                <span key={p} style={{ color: "#5E86A3", padding: "0 2px" }}>…</span>
              ) : (
                <button
                  key={p}
                  type="button"
                  onClick={() => goMasterPage(p)}
                  style={{
                    minWidth: 30, padding: "4px 6px", borderRadius: 7, fontWeight: 700, fontSize: 12,
                    fontFamily: "'IBM Plex Mono', monospace", cursor: "pointer",
                    border: p === safeMasterPage ? "1px solid #38BDF8" : "1px solid #274460",
                    background: p === safeMasterPage ? "#38BDF822" : "#0B1C2C",
                    color: p === safeMasterPage ? "#38BDF8" : "#9FB4C7",
                  }}
                >{p}</button>
              )
            )}

            <button
              type="button"
              onClick={() => goMasterPage(safeMasterPage + 1)}
              disabled={safeMasterPage >= masterTotalPages}
              style={{ padding: "4px 10px", borderRadius: 7, fontSize: 12, border: "1px solid #274460", background: "#0B1C2C", color: safeMasterPage >= masterTotalPages ? "#395268" : "#9FB4C7", cursor: safeMasterPage >= masterTotalPages ? "default" : "pointer" }}
            >다음</button>
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "#7F97AC" }}>
            페이지당
            <select
              value={masterPageSize}
              onChange={(e) => setMasterPageSize(Number(e.target.value))}
              style={{ ...inputStyle, width: 78, padding: "3px 6px", fontSize: 12 }}
            >
              {[20, 30, 50, 100, 200].map((n) => <option key={n} value={n}>{n}개</option>)}
            </select>
          </label>
        </div>
      )}

      {/* 긴급 요청 상세 정보 모달 */}
      {selectedUrgent && (
        <div
          onClick={() => setSelectedUrgent(null)}
          className="app-modal-overlay"
          style={{
            position: "fixed", inset: 0, background: "rgba(6,14,22,0.82)",
            display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: 20
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%", maxWidth: 440, background: "#0F2233", border: "1px solid #EF5350AA",
              borderRadius: 14, padding: 22, color: "#E7EEF5", boxShadow: "0 12px 32px rgba(0,0,0,0.6)"
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#FF6B6B", fontWeight: 700, fontSize: 16 }}>
                <AlertTriangle size={20} />
                긴급 자재 발주 상세 정보
              </div>
              <button
                onClick={() => setSelectedUrgent(null)}
                style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4 }}
              >
                <X size={20} />
              </button>
            </div>

            <div style={{ background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 10, padding: 14, marginBottom: 16 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#38BDF8", marginBottom: 6 }}>
                {selectedUrgent.item_name}
              </div>
              
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8, background: "#152C42", padding: "6px 10px", borderRadius: 6 }}>
                <span style={{ fontSize: 12, color: "#9FB4C7", fontFamily: "IBM Plex Mono" }}>
                  코드: <strong style={{ color: "#FFF" }}>{selectedUrgent.item_code}</strong>
                </span>
                <button
                  onClick={() => copyCodeToClipboard(selectedUrgent.item_code)}
                  style={{
                    display: "flex", alignItems: "center", gap: 4, background: "#274460", border: "none",
                    color: copied ? "#35D08C" : "#C9DAE8", padding: "4px 8px", borderRadius: 4, fontSize: 11, cursor: "pointer"
                  }}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? "복사됨" : "코드 복사"}
                </button>
              </div>

              {currentUrgentMasterItem ? (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 12, color: "#9FB4C7" }}>
                  <div>규격: {currentUrgentMasterItem.spec || "-"}</div>
                  <div>거래처: {currentUrgentMasterItem.manufacturer || "-"}</div>
                  <div>현재고: <strong style={{ color: "#EF5350" }}>{currentUrgentMasterItem.stock} {currentUrgentMasterItem.unit}</strong></div>
                  <div>안전재고: {currentUrgentMasterItem.safety} {currentUrgentMasterItem.unit}</div>
                </div>
              ) : (
                <div style={{ fontSize: 11.5, color: "#5E86A3" }}>※ 자재 마스터에 등록된 기본 상세 정보를 불러올 수 없습니다.</div>
              )}
            </div>

            <div style={{ fontSize: 12.5, display: "flex", flexDirection: "column", gap: 6, color: "#C9DAE8", marginBottom: 18 }}>
              <div><strong>요청자:</strong> {selectedUrgent.requester}</div>
              {selectedUrgent.ship_no && <div><strong>호선:</strong> {selectedUrgent.ship_no}</div>}
              {selectedUrgent.project && <div><strong>프로젝트:</strong> {selectedUrgent.project}</div>}
              <div><strong>요청시각:</strong> {selectedUrgent.created_at ? new Date(selectedUrgent.created_at).toLocaleString() : "-"}</div>
              {selectedUrgent.note && <div><strong>메모:</strong> {selectedUrgent.note}</div>}
            </div>

                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Btn
                variant="subtle"
                style={{ flex: 1, fontSize: 13 }}
                onClick={async () => {
                  const baseItem = currentUrgentMasterItem || { code: selectedUrgent.item_code, name: selectedUrgent.item_name, stock: 0, unit: "EA" };
                  const targetItem = {
                    ...baseItem,
                    requestId: selectedUrgent.id,
                    requester: selectedUrgent.requester,
                    shipNo: selectedUrgent.ship_no,
                    project: selectedUrgent.project,
                    note: selectedUrgent.note,
                    requestedAt: selectedUrgent.created_at,
                  };
                  addToCart(targetItem);
                  await resolveUrgentRequest(selectedUrgent.id);
                  notify(`[${targetItem.name}] 자재를 발주 장바구니에 담고 긴급요청 목록에서 제거했습니다.`, "ok");
                  setSelectedUrgent(null);
                }}
              >
                <ShoppingCart size={15} /> 발주 보관함 담기
              </Btn>
              <Btn
                style={{ flex: 1, background: "#35D08C", border: "1px solid #35D08C", color: "#0A1622", fontSize: 13 }}
                onClick={async () => {
                  await resolveUrgentRequest(selectedUrgent.id);
                  notify("긴급요청 처리가 완료되었습니다.", "ok");
                  setSelectedUrgent(null);
                }}
              >
                <CheckCircle2 size={15} /> 처리완료 완료
              </Btn>
            </div>
          </div>
        </div>
      )}

            {/* 발주 보관함 모달 */}
      {showCartModal && (
        <div
          onClick={() => setShowCartModal(false)}
          className="app-modal-overlay"
          style={{
            position: "fixed", inset: 0, background: "rgba(6,14,22,0.82)",
            display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: 20
          }}
        >
                    <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%", maxWidth: 580, background: "#0F2233", border: "1px solid #38BDF8AA",
              borderRadius: 14, padding: 22, color: "#E7EEF5", boxShadow: "0 12px 32px rgba(0,0,0,0.6)"
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#38BDF8", fontWeight: 700, fontSize: 16 }}>
                <ShoppingCart size={20} />
                한번에 몰아서 발주하기 (보관함)
              </div>
              <button onClick={() => setShowCartModal(false)} style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4 }}>
                <X size={20} />
              </button>
            </div>

            {cartItems.length === 0 ? (
              <EmptyState icon={ShoppingCart} text="장바구니에 담긴 자재가 없습니다." color="#5E86A3" />
            ) : (
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#9FB4C7", cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={cartItems.length > 0 && cartSelectedCodes.length === cartItems.length}
                      onChange={toggleCartSelectAll}
                    />
                    전체선택
                  </label>
                  <span style={{ fontSize: 11, color: "#5E86A3" }}>
                    {cartSelectedCodes.length}개 선택됨 · 항목 클릭 시 상세보기
                  </span>
                </div>

                <div style={{ maxHeight: 300, overflowY: "auto", display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
                  {cartItems.map((cItem) => (
                    <div
                      key={cItem.code}
                      onClick={() => setCartDetailItem(cItem)}
                      style={{
                        display: "flex", justifyContent: "space-between", alignItems: "center",
                        background: "#0B1C2C", padding: "10px 12px", borderRadius: 8,
                        border: `1px solid ${cartSelectedCodes.includes(cItem.code) ? "#38BDF8" : "#1F3B54"}`,
                        cursor: "pointer",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                        <input
                          type="checkbox"
                          checked={cartSelectedCodes.includes(cItem.code)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => { e.stopPropagation(); toggleCartSelect(cItem.code); }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, color: "#38BDF8", fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {cItem.name}
                          </div>
                          <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>
                            {cItem.code}{cItem.shipNo ? ` · ${cItem.shipNo}` : ""}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                        <button
                          onClick={(e) => { e.stopPropagation(); copyCodeToClipboard(cItem.code); }}
                          style={{ background: "#16324A", border: "1px solid #274460", color: "#C9DAE8", padding: "4px 8px", borderRadius: 4, fontSize: 11, cursor: "pointer", display: "flex", alignItems: "center", gap: 4 }}
                        >
                          <Copy size={12} /> 복사
                        </button>
                        <button
                          onClick={(e) => { e.stopPropagation(); removeFromCart(cItem.code); }}
                          style={{ background: "none", border: "none", color: "#EF5350", cursor: "pointer" }}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                                 <div style={{ display: "flex", gap: 6 }}>
                  <Btn
                    variant="subtle"
                    onClick={exportCartCSV}
                    disabled={cartSelectedCodes.length === 0}
                    style={{
                      flex: 1, fontSize: 11.5, padding: "10px 6px", whiteSpace: "nowrap",
                      opacity: cartSelectedCodes.length === 0 ? 0.5 : 1,
                    }}
                  >
                    <Download size={13} /> 다운로드{cartSelectedCodes.length ? ` (${cartSelectedCodes.length})` : ""}
                  </Btn>
                  <Btn
                    onClick={completeSelectedCartItems}
                    disabled={cartSelectedCodes.length === 0}
                    style={{
                      flex: 1, fontSize: 11.5, padding: "10px 6px", whiteSpace: "nowrap",
                      background: cartSelectedCodes.length ? "#35D08C" : "#1F3B54",
                      border: `1px solid ${cartSelectedCodes.length ? "#35D08C" : "#1F3B54"}`,
                      color: cartSelectedCodes.length ? "#0A1622" : "#5E86A3",
                    }}
                  >
                    <CheckCircle2 size={13} /> 완료처리{cartSelectedCodes.length ? ` (${cartSelectedCodes.length})` : ""}
                  </Btn>
                  <Btn
                    variant="danger"
                    onClick={deleteSelectedCartItems}
                    disabled={cartSelectedCodes.length === 0}
                    style={{
                      flex: 1, fontSize: 11.5, padding: "10px 6px", whiteSpace: "nowrap",
                      opacity: cartSelectedCodes.length === 0 ? 0.5 : 1,
                    }}
                  >
                    <Trash2 size={13} /> 삭제{cartSelectedCodes.length ? ` (${cartSelectedCodes.length})` : ""}
                  </Btn>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {/* 보관함 항목 상세보기 모달 */}
      {cartDetailItem && (
        <div
          onClick={() => setCartDetailItem(null)}
          className="app-modal-overlay"
          style={{
            position: "fixed", inset: 0, background: "rgba(6,14,22,0.85)",
            display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1200, padding: 20
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%", maxWidth: 420, background: "#0F2233", border: "1px solid #38BDF8AA",
              borderRadius: 14, padding: 22, color: "#E7EEF5", boxShadow: "0 12px 32px rgba(0,0,0,0.6)"
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#38BDF8", fontWeight: 700, fontSize: 16 }}>
                <ShoppingCart size={20} /> 보관함 항목 상세
              </div>
              <button onClick={() => setCartDetailItem(null)} style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4 }}>
                <X size={20} />
              </button>
            </div>

            <div style={{ background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 10, padding: 14, marginBottom: 16 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#38BDF8", marginBottom: 6 }}>{cartDetailItem.name}</div>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8, background: "#152C42", padding: "6px 10px", borderRadius: 6 }}>
                <span style={{ fontSize: 12, color: "#9FB4C7", fontFamily: "IBM Plex Mono" }}>
                  코드: <strong style={{ color: "#FFF" }}>{cartDetailItem.code}</strong>
                </span>
                <button
                  onClick={() => copyCodeToClipboard(cartDetailItem.code)}
                  style={{ display: "flex", alignItems: "center", gap: 4, background: "#274460", border: "none", color: copied ? "#35D08C" : "#C9DAE8", padding: "4px 8px", borderRadius: 4, fontSize: 11, cursor: "pointer" }}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? "복사됨" : "코드 복사"}
                </button>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 12, color: "#9FB4C7" }}>
                <div>현재고: <strong style={{ color: "#E7EEF5" }}>{cartDetailItem.stock ?? "-"} {cartDetailItem.unit || ""}</strong></div>
                <div>요청자: {cartDetailItem.requester || "-"}</div>
                <div>호선: {cartDetailItem.shipNo || "-"}</div>
                <div>프로젝트: {cartDetailItem.project || "-"}</div>
              </div>

              {cartDetailItem.note && (
                <div style={{ marginTop: 10, fontSize: 12, color: "#C9DAE8" }}>
                  <strong>메모/요청수량:</strong> {cartDetailItem.note}
                </div>
              )}
              {cartDetailItem.requestedAt && (
                <div style={{ marginTop: 6, fontSize: 11, color: "#5E86A3" }}>
                  요청시각: {new Date(cartDetailItem.requestedAt).toLocaleString()}
                </div>
              )}
            </div>

            <div style={{ display: "flex", gap: 8 }}>
              <Btn
                style={{ flex: 1, background: "#35D08C", border: "1px solid #35D08C", color: "#0A1622", fontSize: 13 }}
                onClick={async () => {
                  if (cartDetailItem.requestId) {
                    try { await resolveUrgentRequest(cartDetailItem.requestId); } catch (e) { /* 이미 처리된 경우 무시 */ }
                  }
                  removeFromCart(cartDetailItem.code);
                  notify(`[${cartDetailItem.name}] 발주 처리가 완료되었습니다.`, "ok");
                  setCartDetailItem(null);
                }}
              >
                <CheckCircle2 size={15} /> 완료처리
              </Btn>
              <Btn
                variant="danger"
                style={{ flex: 1, fontSize: 13 }}
                onClick={() => { removeFromCart(cartDetailItem.code); setCartDetailItem(null); }}
              >
                <Trash2 size={15} /> 삭제
              </Btn>
            </div>
          </div>
        </div>
      )}
            {zoomedImage && (
        <div
          onClick={() => setZoomedImage(null)}
          className="app-modal-overlay"
          style={{
            position: "fixed", inset: 0, zIndex: 2000, background: "rgba(0,0,0,0.86)",
            display: "flex", alignItems: "center", justifyContent: "center", padding: 20, cursor: "zoom-out",
          }}
        >
          <img
            src={zoomedImage}
            alt="확대 사진"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: "94vw", maxHeight: "90vh", objectFit: "contain", borderRadius: 10, boxShadow: "0 10px 40px rgba(0,0,0,0.65)", cursor: "default" }}
          />
          <button
            type="button"
            onClick={() => setZoomedImage(null)}
            aria-label="확대 사진 닫기"
            style={{ position: "fixed", top: 18, right: 18, width: 42, height: 42, borderRadius: 999, border: "1px solid #5E86A3", background: "#0F2233", color: "#E7EEF5", fontSize: 24, cursor: "pointer" }}
          >
            ×
          </button>
        </div>
      )}
            {qrLabelModalOpen && (
        <QrLabelSizeModal
          count={selectedQrCodes.length}
          busy={qrExporting}
          onClose={() => setQrLabelModalOpen(false)}
          onConfirm={exportQRLabelsExcel}
        />
      )}
            {/* 엑셀 저장 팝업 (전체 저장 / 선택 저장) */}
      {saveModalOpen && (
        <div
          className="app-modal-overlay"
          onClick={() => setSaveModalOpen(false)}
          style={{
            position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)",
            display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%", maxWidth: 380, background: "#0F2233",
              border: "1px solid #38BDF866", borderRadius: 14, padding: 20,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#7DD3FC", fontWeight: 700, fontSize: 15 }}>
                <Download size={18} /> 엑셀 저장
              </div>
              <button
                type="button"
                onClick={() => setSaveModalOpen(false)}
                aria-label="닫기"
                style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4, display: "flex" }}
              >
                <X size={20} />
              </button>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <button
                type="button"
                onClick={() => { setSaveModalOpen(false); exportCSV(); }}
                style={{
                  textAlign: "left", padding: "14px 16px", borderRadius: 10, cursor: "pointer",
                  border: "1px solid #274460", background: "#0B1C2C", color: "#E7EEF5",
                }}
              >
                <div style={{ fontSize: 14, fontWeight: 700, color: "#7DD3FC" }}>전체 저장</div>
                <div style={{ fontSize: 11.5, color: "#7F97AC", marginTop: 4, lineHeight: 1.5 }}>
                  자재 전체 {items.length.toLocaleString()}개를 저장합니다 (CSV 파일)
                </div>
              </button>

              <button
                type="button"
                onClick={() => { setSaveModalOpen(false); exportSelectedExcel(); }}
                disabled={selectedQrCodes.length === 0}
                style={{
                  textAlign: "left", padding: "14px 16px", borderRadius: 10,
                  cursor: selectedQrCodes.length === 0 ? "not-allowed" : "pointer",
                  border: `1px solid ${selectedQrCodes.length === 0 ? "#1F3B54" : "#35D08C88"}`,
                  background: selectedQrCodes.length === 0 ? "#0B1C2C" : "#35D08C14",
                  color: "#E7EEF5", opacity: selectedQrCodes.length === 0 ? 0.55 : 1,
                }}
              >
                <div style={{ fontSize: 14, fontWeight: 700, color: selectedQrCodes.length === 0 ? "#7F97AC" : "#35D08C" }}>
                  선택 저장{selectedQrCodes.length ? ` (${selectedQrCodes.length}개)` : ""}
                </div>
                <div style={{ fontSize: 11.5, color: "#7F97AC", marginTop: 4, lineHeight: 1.5 }}>
                  {selectedQrCodes.length === 0
                    ? "선택된 품목이 없습니다. 표에서 체크박스로 먼저 선택해 주세요."
                    : "체크한 품목만 엑셀 파일(.xlsx)로 저장합니다"}
                </div>
              </button>
            </div>

            <div style={{ marginTop: 14 }}>
              <Btn variant="ghost" onClick={() => setSaveModalOpen(false)} style={{ width: "100%", padding: "10px" }}>
                닫기
              </Btn>
            </div>
          </div>
        </div>
      )}
      {rowMenu && (() => {
        const it = items.find((x) => x.code === rowMenu.code);
        if (!it) return null;
        return (
          <>
            <div
              onMouseDown={() => setRowMenu(null)}
              onContextMenu={(e) => { e.preventDefault(); setRowMenu(null); }}
              style={{ position: "fixed", inset: 0, zIndex: 2600 }}
            />
            <div
              style={{
                position: "fixed", zIndex: 2700, minWidth: 220, padding: "4px 0", borderRadius: 10,
                left: Math.max(8, Math.min(rowMenu.x, window.innerWidth - 240)),
                top: Math.max(8, Math.min(rowMenu.y, window.innerHeight - 120)),
                background: "#0F2233", border: "1px solid #38BDF888", boxShadow: "0 14px 36px rgba(0,0,0,0.55)",
                fontFamily: "Pretendard, 'Noto Sans KR', 'Malgun Gothic', sans-serif",
              }}
            >
              <div style={{ padding: "7px 14px 8px", fontSize: 12, fontWeight: 800, color: "#7DD3FC", borderBottom: "1px solid #1F3B54", maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {it.name}
              </div>
              <button
                type="button"
                onClick={() => { setRowMenu(null); toggleBlocked(it); }}
                style={{
                  display: "block", width: "100%", textAlign: "left", padding: "10px 14px", background: "none", border: "none",
                  cursor: "pointer", fontSize: 13, fontWeight: 700, whiteSpace: "nowrap",
                  color: it.blocked ? "#35D08C" : "#FF8A80",
                }}
              >
                {it.blocked ? "✅ 사용금지 해제" : "🚫 사용금지 설정"}
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setRowMenu(null); setStockLogOpen({ search: it.code }); }}
                style={{
                  display: "block", width: "100%", textAlign: "left", padding: "10px 14px", background: "none", border: "none",
                  cursor: "pointer", fontSize: 13, fontWeight: 700, whiteSpace: "nowrap", color: "#7DD3FC",
                }}
              >
                📝 이 자재 현재고 수정기록
              </button>
            </div>
          </>
        );
      })()}
            {stockLogOpen && (
        <StockEditLogModal initialSearch={stockLogOpen.search} onClose={() => setStockLogOpen(null)} />
      )}
      {qrModalItem && window.innerWidth > 768 && (
        <div className="app-modal-overlay" style={{
          position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.75)",
          display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 20,
        }}>
          <div style={{ background: "#0F2233", border: "1px solid #274460", borderRadius: 12, padding: 22, textAlign: "center", maxWidth: 280, width: "100%" }}>
            <h3 style={{ margin: "0 0 6px 0", fontSize: 15, color: "#E7EEF5" }}>{qrModalItem.name}</h3>
            <div style={{ fontSize: 11.5, color: "#7F97AC", marginBottom: 14, fontFamily: "IBM Plex Mono" }}>{qrModalItem.code}</div>
            
            <div style={{ background: "#FFF", padding: 12, borderRadius: 8, display: "inline-block" }}>
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(qrModalItem.code)}`}
                alt="QR Code"
                style={{ width: 160, height: 160, display: "block" }}
              />
            </div>

            <div style={{ marginTop: 18 }}>
              <Btn onClick={() => setQrModalItem(null)} variant="ghost" style={{ padding: "8px 16px", fontSize: 13 }}>닫기</Btn>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------- 원자재 거래명세서 입고 ---------------- */
function RawMaterialInboundView({ items, saveItems, txs, saveTxs, notify, supabase, reloadItems, reloadTxs, initialShip = "", onOpenReturn }) {
  const [rawTab, setRawTab] = useState("invoice");
  return (
    <div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
        <Btn onClick={() => setRawTab("invoice")} variant={rawTab === "invoice" ? "primary" : "ghost"}>📄 거래명세서 입고</Btn>
        <Btn onClick={() => setRawTab("manual")} variant={rawTab === "manual" ? "primary" : "ghost"}>✍️ 수동입고</Btn>
        <Btn onClick={() => setRawTab("manage")} variant={rawTab === "manage" ? "primary" : "ghost"}>🏗️ 호선별 관리</Btn>
      </div>
      {rawTab === "manage" ? (
        <RawMaterialShipManageView items={items} saveItems={saveItems} txs={txs} saveTxs={saveTxs} notify={notify} supabase={supabase} reloadItems={reloadItems} reloadTxs={reloadTxs} initialShip={initialShip} onOpenReturn={onOpenReturn} />
      ) : (
        <InboundView items={items} saveItems={saveItems} txs={txs} saveTxs={saveTxs} notify={notify} supabase={supabase} reloadItems={reloadItems} reloadTxs={reloadTxs} materialType="raw" rawMode={rawTab} />
      )}
    </div>
  );
}

/* ---------------- 입고 등록 ---------------- */
function InboundView({ items, saveItems, txs, saveTxs, notify, supabase, reloadItems, reloadTxs, materialType = "sub", rawMode = "all" }) {
  const [selectedCode, setSelectedCode] = useState("");
  const [qty, setQty] = useState(1);
  const [person, setPerson] = useState("");
  const [manualShip, setManualShip] = useState("");

  const [useCamera, setUseCamera] = useState(false);
  // 부자재 수동입고 전용 자재 QR 카메라 (원자재에는 표시/실행하지 않음)
  const [manualItemCamera, setManualItemCamera] = useState(false);
  const [invoiceQRInput, setInvoiceQRInput] = useState("");
  const [invoiceCardOpen, setInvoiceCardOpen] = useState(false); // 거래명세서 카드 접기/펼치기 (기본: 접힘)
  const [invoiceData, setInvoiceData] = useState(null);
  // 거래명세서 사진 OCR 상태: 기존 QR 스캔과 별도로 동작
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrText, setOcrText] = useState("");
  const [ocrPreview, setOcrPreview] = useState("");
 const { stats: ocrUsage, addUsage: addOcrUsageToSupabase } = useOcrUsageStats();
  const ocrFileRef = useRef(null);
  const [invoicePerson, setInvoicePerson] = useState("");
  const [invoiceShip, setInvoiceShip] = useState("");
  const [loading, setLoading] = useState(false);

  const [quickRegItem, setQuickRegItem] = useState(null);
  const [manualNewOpen, setManualNewOpen] = useState(false);
  const [manualNewCode, setManualNewCode] = useState("1-");
  const [manualNewName, setManualNewName] = useState("");
  const [manualNewSpec, setManualNewSpec] = useState("");
  const [manualNewUnit, setManualNewUnit] = useState("EA");
  const [quickName, setQuickName] = useState("");
  const [quickSpec, setQuickSpec] = useState("");
  const [quickUnit, setQuickUnit] = useState("EA");

  const [itemSearchText, setItemSearchText] = useState("");
  const [itemDropdownOpen, setItemDropdownOpen] = useState(false);
  const itemInputWrapRef = useRef(null);

  const materialLabel = materialType === "raw" ? "원자재" : "부자재";
  const materialPrefix = materialType === "raw" ? "1-" : "2-";
  const materialItems = useMemo(() => (items || []).filter((i) => getMaterialType(i.code) === materialType), [items, materialType]);
  const materialItemsRef = useRef([]);
  materialItemsRef.current = materialItems;

  const filteredItemsForInbound = useMemo(() => {
    const list = materialItems;
    if (!itemSearchText.trim()) return list.slice(0, 30);
    const q = itemSearchText.toLowerCase().trim();
    return list.filter((i) => 
      String(i.name).toLowerCase().includes(q) || 
      String(i.code).toLowerCase().includes(q) ||
      String(i.spec || "").toLowerCase().includes(q)
    ).slice(0, 30);
  }, [materialItems, itemSearchText]);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (itemInputWrapRef.current && !itemInputWrapRef.current.contains(e.target)) {
        setItemDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  // 부자재 수동입고에서만 자재 QR/바코드 카메라 사용
  useEffect(() => {
    if (materialType !== "sub" || !manualItemCamera) return undefined;

    let scanner = null;
    let cancelled = false;
    let handled = false;
    let lastErrAt = 0;

    const normalize = (v) => String(v || "").replace(/[\r\n\t]+/g, "").trim().toLowerCase();
    const alnum = (v) => normalize(v).replace(/[^a-z0-9]/g, "");

    const start = async () => {
      try {
        if (!window.Html5Qrcode) {
          const script = document.createElement("script");
          script.src = "https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js";
          script.async = true;
          document.body.appendChild(script);
          await new Promise((resolve, reject) => { script.onload = resolve; script.onerror = reject; });
        }
        if (cancelled) return;

        scanner = new window.Html5Qrcode("inbound-item-reader");
        await scanner.start(
          { facingMode: "environment" },
          { fps: 10, qrbox: { width: 220, height: 220 } },
          (decodedText) => {
            if (handled) return;
            const list = materialItemsRef.current || [];
            const scanned = normalize(decodedText);
            const hit =
              list.find((i) => normalize(i.code) === scanned) ||
              list.find((i) => alnum(i.code) && alnum(i.code) === alnum(decodedText));

            if (hit) {
              handled = true;
              setSelectedCode(hit.code);
              setItemSearchText(`[${hit.code}] ${hit.name}`);
              setItemDropdownOpen(false);
              notify(`자재 선택됨: ${hit.name}`, "ok");
              setManualItemCamera(false); // 카메라 정리는 아래 cleanup에서 처리
            } else if (Date.now() - lastErrAt > 2000) {
              lastErrAt = Date.now();
              notify(`등록되지 않은 부자재 코드입니다: ${String(decodedText).trim()}`, "err");
            }
          },
          () => {}
        );

        // 시작 도중에 닫힌 경우 바로 정리
        if (cancelled) {
          try { await scanner.stop(); scanner.clear(); } catch {}
        }
      } catch (err) {
        console.error("자재 카메라 오류:", err);
        notify(`자재 카메라를 실행할 수 없습니다: ${err?.message || err}`, "err");
        setManualItemCamera(false);
      }
    };

    start();

    return () => {
      cancelled = true;
      const s = scanner;
      if (s) {
        Promise.resolve()
          .then(() => s.stop())
          .catch(() => {})
          .then(() => { try { s.clear(); } catch {} });
      }
    };
  }, [manualItemCamera, materialType]);

  const selectedItem = materialItems.find((i) => i.code === selectedCode);

  const recentInTxs = useMemo(() => {
    const parseAt = (t) => {
      const d = new Date(String(t.at || "").replace(" ", "T"));
      return Number.isNaN(d.getTime()) ? 0 : d.getTime();
    };
    return (txs || [])
      .filter((t) => t.type === "in" && getMaterialType(t.itemCode) === materialType)
      .sort((a, b) => parseAt(b) - parseAt(a))
      .slice(0, 15);
  }, [txs]);

  const TX_PAGE_SIZE = 5;
  const [txPage, setTxPage] = useState(1);
  const [selectedTxIds, setSelectedTxIds] = useState([]);

  // 최근 입고 이력 접기/펼치기 (선택한 상태를 이 기기에 기억)
  const [historyOpen, setHistoryOpen] = useState(() => {
    try { return localStorage.getItem("panel:inboundHistoryOpen") !== "0"; } catch { return true; }
  });
  const toggleHistory = () => {
    setHistoryOpen((prev) => {
      const next = !prev;
      try { localStorage.setItem("panel:inboundHistoryOpen", next ? "1" : "0"); } catch {}
      return next;
    });
  };

  const totalTxPages = Math.max(1, Math.ceil(recentInTxs.length / TX_PAGE_SIZE));

  useEffect(() => {
    if (txPage > totalTxPages) setTxPage(totalTxPages);
  }, [totalTxPages, txPage]);

  const pagedInTxs = useMemo(
    () => recentInTxs.slice((txPage - 1) * TX_PAGE_SIZE, txPage * TX_PAGE_SIZE),
    [recentInTxs, txPage]
  );

  const isAllTxChecked = recentInTxs.length > 0 && selectedTxIds.length === recentInTxs.length;

  const toggleTxCheck = (id) => {
    setSelectedTxIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAllTxCheck = (e) => {
    setSelectedTxIds(e.target.checked ? recentInTxs.map((t) => t.id) : []);
  };

  const bulkDeleteSelectedTxs = async () => {
    if (selectedTxIds.length === 0) return;
    const targets = recentInTxs.filter((t) => selectedTxIds.includes(t.id));
    if (targets.length === 0) return;
    if (!window.confirm(`선택한 ${targets.length}건의 입고 기록만 삭제할까요?\n자재마스터, QR, 자재코드, 현재고는 변경되지 않습니다.`)) return;

    const targetIds = targets.map((t) => t.id);
    try {
      if (supabase) {
        const { error } = await supabase.from("transactions").delete().in("id", targetIds);
        if (error) throw error;
        await reloadTxs?.();
      } else {
        await saveTxs?.((txs || []).filter((t) => !targetIds.includes(t.id)));
      }
      notify(`선택한 ${targets.length}건의 입고 기록이 삭제되었습니다.`, "ok");
      setSelectedTxIds([]);
    } catch (err) {
      console.error("입고 기록 삭제 오류:", err);
      notify(`입고 기록 삭제 실패: ${err?.message || err}`, "err");
    }
  };

  useEffect(() => {
    let html5QrCode = null;
    if (useCamera) {
      const startScanner = async () => {
        try {
          if (!window.Html5Qrcode) {
            const script = document.createElement("script");
            script.src = "https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js";
            script.async = true;
            document.body.appendChild(script);
            await new Promise((resolve) => (script.onload = resolve));
          }

          html5QrCode = new window.Html5Qrcode("inbound-qr-reader");
          await html5QrCode.start(
            { facingMode: "environment" },
            { fps: 10, qrbox: { width: 220, height: 220 } },
            (decodedText) => {
              fetchInvoiceData(decodedText);
              setUseCamera(false);
            },
            () => {}
          );
        } catch (err) {
          console.error("카메라 접근 에러:", err);
          if (notify) notify("카메라를 켤 수 없습니다. 권한을 확인해주세요.", "err");
          setUseCamera(false);
        }
      };
      startScanner();
    }

    return () => {
      if (html5QrCode && html5QrCode.isScanning) {
        html5QrCode.stop().then(() => html5QrCode.clear()).catch(console.error);
      }
    };
  }, [useCamera, materialType]);


  // 거래명세서 사진 OCR → 자재코드/수량을 현재 자재마스터와 매칭
  const loadTesseract = async () => {
    if (window.Tesseract) return window.Tesseract;
    const existing = document.querySelector('script[data-mro-tesseract="1"]');
    if (existing) {
      await new Promise((resolve, reject) => {
        existing.addEventListener("load", resolve, { once: true });
        existing.addEventListener("error", reject, { once: true });
        if (window.Tesseract) resolve();
      });
      return window.Tesseract;
    }
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
    script.async = true;
    script.dataset.mroTesseract = "1";
    document.body.appendChild(script);
    await new Promise((resolve, reject) => { script.onload = resolve; script.onerror = reject; });
    return window.Tesseract;
  };

const runInvoiceOcr = async (file) => {
  if (!file || ocrLoading) return;

  const previewUrl = URL.createObjectURL(file);
  setOcrPreview(previewUrl);
  setOcrLoading(true);
  setOcrText("");

  const addOcrUsage = (success) => {
  addOcrUsageToSupabase(success);
};

  const parseNumber = (raw) => {
    if (raw === null || raw === undefined) return null;
    const cleaned = String(raw).trim().replace(/[,\s]/g, "");
    if (!cleaned) return null;
    const match = cleaned.match(/-?\d+(?:\.\d+)?/);
    if (!match) return null;
    const num = Number(match[0]);
    return Number.isFinite(num) ? num : null;
  };

  try {
    const imageData = await new Promise((resolve, reject) => {
  const img = new Image();
  const reader = new FileReader();
  reader.onload = () => {
    img.onload = () => {
      try {
        // 멀리서 찍어도 표 안 작은 글자가 뭉개지지 않도록 상한을 크게 올림
        const MAX_SIZE = 2600;
        let width = img.naturalWidth;
        let height = img.naturalHeight;
        const scale = Math.min(1, MAX_SIZE / Math.max(width, height));
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);

        // 흐릿하게 찍힌 글자의 인식률을 올리기 위한 대비 보정
        try {
          const clampByte = (v) => Math.max(0, Math.min(255, v));
          const imgDataObj = ctx.getImageData(0, 0, width, height);
          const px = imgDataObj.data;
          const contrast = 35;
          const factor = (259 * (contrast + 255)) / (255 * (259 - contrast));
          for (let i = 0; i < px.length; i += 4) {
            px[i] = clampByte(factor * (px[i] - 128) + 128);
            px[i + 1] = clampByte(factor * (px[i + 1] - 128) + 128);
            px[i + 2] = clampByte(factor * (px[i + 2] - 128) + 128);
          }
          ctx.putImageData(imgDataObj, 0, 0);
        } catch (e) {
          console.warn("대비 보정 실패, 원본으로 진행:", e);
        }

        // 화질 저하를 줄이기 위해 JPEG 품질도 올림
        resolve(canvas.toDataURL("image/jpeg", 0.92));
      } catch (error) {
        reject(error);
      }
    };
    img.onerror = () => reject(new Error("이미지를 처리하지 못했습니다."));
    img.src = reader.result;
  };
  reader.onerror = () => reject(new Error("이미지 파일을 읽지 못했습니다."));
  reader.readAsDataURL(file);
});

    const response = await fetch("/api/vision", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: imageData }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result?.error || "Google Vision OCR 요청 실패");

    const rawText = String(result?.text || "");
    if (!rawText.trim()) throw new Error("사진에서 텍스트를 인식하지 못했습니다.");
    setOcrText(rawText);

    /* ===== 자재마스터 코드 정규화 ===== */
    const normalizeCode = (value) =>
      String(value || "")
        .toUpperCase()
        .replace(/[‐-‒–—―]/g, "-")
        .replace(/\s+/g, "")
        .replace(/[^A-Z0-9_-]/g, "");
    const flatCode = (value) => normalizeCode(value).replace(/[-_]/g, "");

    const masterList = [];
    materialItems.forEach((item) => {
      const code = normalizeCode(item?.code);
      const flat = flatCode(code);
      if (!code || flat.length < 6) return; // 너무 짧은 코드는 오탐 방지를 위해 제외
      masterList.push({ code, flat, item });
    });
    if (masterList.length === 0) {
      throw new Error("비교할 자재마스터 코드가 없습니다. 자재마스터를 먼저 등록해 주세요.");
    }

    /* ===== Vision 좌표 → 행(줄) 단위 재구성 ===== */
    const getVertices = (box) => {
      const vertices = box?.vertices || [];
      if (!vertices.length) return null;
      const xs = vertices.map((v) => Number(v?.x || 0));
      const ys = vertices.map((v) => Number(v?.y || 0));
      const left = Math.min(...xs);
      const right = Math.max(...xs);
      const top = Math.min(...ys);
      const bottom = Math.max(...ys);
      return {
        left, right, top, bottom,
        x: (left + right) / 2,
        y: (top + bottom) / 2,
        width: Math.max(1, right - left),
        height: Math.max(1, bottom - top),
      };
    };

    const visionWords = [];
    const pages = result?.raw?.responses?.[0]?.fullTextAnnotation?.pages || [];
    pages.forEach((page) => {
      (page.blocks || []).forEach((block) => {
        (block.paragraphs || []).forEach((paragraph) => {
          (paragraph.words || []).forEach((word) => {
            const text = (word.symbols || []).map((s) => s.text || "").join("");
            const box = getVertices(word.boundingBox);
            if (text && box) visionWords.push({ text, ...box });
          });
        });
      });
    });

    const hasLayout = visionWords.length > 0;
    const layoutLines = [];
    if (hasLayout) {
      [...visionWords]
        .sort((a, b) => a.y - b.y || a.x - b.x)
        .forEach((word) => {
          const tolerance = Math.max(12, word.height * 0.9);
          let target = layoutLines.find(
            (line) => Math.abs(line.y - word.y) <= Math.max(tolerance, line.avgHeight * 0.9)
          );
          if (!target) {
            target = { words: [], y: word.y, avgHeight: word.height };
            layoutLines.push(target);
          }
          target.words.push(word);
          target.y = target.words.reduce((s, w) => s + w.y, 0) / target.words.length;
          target.avgHeight = target.words.reduce((s, w) => s + w.height, 0) / target.words.length;
        });
      layoutLines.sort((a, b) => a.y - b.y);
      layoutLines.forEach((line, idx) => {
        line.index = idx;
        line.words.sort((a, b) => a.x - b.x);
        line.text = line.words.map((w) => w.text).join(" ");
        line.flat = line.text.replace(/\s+/g, "").toUpperCase();
        line.left = Math.min(...line.words.map((w) => w.left));
        line.right = Math.max(...line.words.map((w) => w.right));
      });
    }

    console.log(
      "=== OCR 줄 단위 인식 ===",
      layoutLines.map((l) => l.text)
    );

    /* ===== "수량" 관련 헤더 위치 탐지 (실패해도 안전하게 폴백되므로 유지) ===== */
    const findHeaderColumn = (keywords) => {
      for (const keyword of keywords) {
        for (const line of layoutLines) {
          for (let i = 0; i < line.words.length; i++) {
            let combined = "";
            let left = line.words[i].left;
            let right = line.words[i].right;
            for (let j = i; j < line.words.length && combined.length < keyword.length + 4; j++) {
              combined += line.words[j].text.replace(/\s+/g, "");
              right = line.words[j].right;
              if (combined.includes(keyword)) {
                return { left, right, center: (left + right) / 2, y: line.y };
              }
            }
          }
        }
      }
      return null;
    };

    const qtyHeader = hasLayout ? findHeaderColumn(["수량"]) : null;
    const priceHeader = hasLayout ? findHeaderColumn(["단가"]) : null;
    const contractHeader = hasLayout ? findHeaderColumn(["계약번호", "(PO)"]) : null;

    const avgColGap =
      priceHeader && qtyHeader
        ? Math.max(60, Math.abs(priceHeader.center - qtyHeader.center))
        : contractHeader && qtyHeader
        ? Math.max(60, Math.abs(qtyHeader.center - contractHeader.center))
        : 150;

    const qtyColLeft = !qtyHeader
      ? null
      : contractHeader && contractHeader.center < qtyHeader.center
      ? (contractHeader.right + qtyHeader.left) / 2
      : qtyHeader.left - avgColGap * 0.6;

    const qtyColRight = !qtyHeader
      ? null
      : priceHeader && priceHeader.center > qtyHeader.center
      ? (qtyHeader.right + priceHeader.left) / 2
      : qtyHeader.right + avgColGap * 0.6;

    const detected = new Map();

    /* ===== 1단계: 같은 줄 안에서 코드가 순서대로 온전히 읽힌 경우 ===== */
    if (hasLayout) {
      layoutLines.forEach((line) => {
        masterList.forEach((m) => {
          if (detected.has(m.code)) return;
          if (line.flat.includes(m.flat)) {
            detected.set(m.code, {
              code: m.code,
              item: m.item,
              y: line.y,
              yMin: line.y - line.avgHeight,
              yMax: line.y + line.avgHeight,
              source: "line-match",
            });
          }
        });
      });
    } else {
      rawText.split("\n").forEach((text, idx) => {
        const flat = text.replace(/\s+/g, "").toUpperCase();
        masterList.forEach((m) => {
          if (detected.has(m.code)) return;
          if (flat.includes(m.flat)) {
            detected.set(m.code, { code: m.code, item: m.item, y: idx, yMin: idx, yMax: idx, source: "line-match" });
          }
        });
      });
    }

    /* ===== 2단계: 줄 순서가 정상인 경우 - 인접한 몇 줄에서 순서대로
       정확히 이어붙는 조합을 찾음 (여전히 안전한 방식) ===== */
    if (hasLayout) {
      const LOOKAHEAD = 5;
      const tryOrderedWrappedMatch = (m) => {
        for (let i = 0; i < layoutLines.length; i++) {
          const line1 = layoutLines[i];
          for (const w1 of line1.words) {
            const f1 = w1.text.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
            if (!f1 || f1.length < 3 || f1.length >= m.flat.length || !m.flat.startsWith(f1)) continue;

            const jEnd = Math.min(layoutLines.length, i + 1 + LOOKAHEAD);
            for (let j = i + 1; j < jEnd; j++) {
              const line2 = layoutLines[j];
              for (const w2 of line2.words) {
                const f2 = w2.text.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
                if (!f2) continue;
                const twoLine = f1 + f2;
                if (twoLine === m.flat) {
                  return { y: (line1.y + line2.y) / 2, yMin: line1.y - line1.avgHeight, yMax: line2.y + line2.avgHeight };
                }
                if (twoLine.length < m.flat.length && m.flat.startsWith(twoLine)) {
                  const kEnd = Math.min(layoutLines.length, j + 1 + LOOKAHEAD);
                  for (let k = j + 1; k < kEnd; k++) {
                    const line3 = layoutLines[k];
                    for (const w3 of line3.words) {
                      const f3 = w3.text.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
                      if (!f3) continue;
                      if (twoLine + f3 === m.flat) {
                        return { y: (line1.y + line3.y) / 2, yMin: line1.y - line1.avgHeight, yMax: line3.y + line3.avgHeight };
                      }
                    }
                  }
                }
              }
            }
          }
        }
        return null;
      };

      masterList.forEach((m) => {
        if (detected.has(m.code)) return;
        const hit = tryOrderedWrappedMatch(m);
        if (hit) detected.set(m.code, { code: m.code, item: m.item, ...hit, source: "wrapped-match" });
      });
    }

    /* ===== 3단계(최후의 수단): 줄 순서가 뒤섞인 드문 경우 - 순서 무관
       재조합. 안전장치 두 가지:
       (a) 재조합에 쓰인 조각 중 최소 하나는 길이 4자 이상이어야 함
       (b) 같은 조각 묶음에서 (이미 확정 여부와 무관하게) 자재마스터
           전체 기준으로 두 개 이상의 코드가 동시에 만들어질 수 있으면
           이 창에서는 아무 것도 새로 확정하지 않음 ===== */
    if (hasLayout) {
      const buildCodePath = (tokens, target) => {
        const n = tokens.length;
        const used = new Array(n).fill(false);
        let foundPath = null;
        const dfs = (built, path) => {
          if (built === target) {
            foundPath = path;
            return true;
          }
          if (built.length >= target.length) return false;
          for (let i = 0; i < n; i++) {
            if (used[i]) continue;
            const next = built + tokens[i];
            if (target.startsWith(next)) {
              used[i] = true;
              if (dfs(next, [...path, tokens[i]])) return true;
              used[i] = false;
            }
          }
          return false;
        };
        dfs("", []);
        return foundPath; // null 또는 사용된 조각 문자열 배열
      };

      const WINDOW = 2; // 창을 좁게 유지해 서로 다른 행의 숫자가 섞여 애매해지는 것을 최소화

      for (let i = 0; i < layoutLines.length; i++) {
        const windowLines = layoutLines.slice(i, i + WINDOW);
        if (!windowLines.length) break;

        const pool = [];
        windowLines.forEach((line) => {
          line.words.forEach((w) => {
            const f = w.text.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
            if (f) pool.push(f);
          });
        });
        const poolTotalLen = pool.reduce((s, t) => s + t.length, 0);

        // 자재마스터 전체를 기준으로 이 창에서 만들 수 있는 코드를 모두 센다
        // (이미 다른 곳에서 확정됐는지는 여기서 고려하지 않음 - 애매함을
        //  숨기지 않기 위함)
        const candidates = [];
        masterList.forEach((m) => {
          if (poolTotalLen < m.flat.length) return;
          const path = buildCodePath(pool, m.flat);
          if (path) {
            candidates.push(m);
          }
        });

        if (candidates.length === 1) {
          const m = candidates[0];
          if (!detected.has(m.code)) {
            const firstLine = windowLines[0];
            const lastLine = windowLines[windowLines.length - 1];
            detected.set(m.code, {
              code: m.code,
              item: m.item,
              y: (firstLine.y + lastLine.y) / 2,
              yMin: firstLine.y - firstLine.avgHeight,
              yMax: lastLine.y + lastLine.avgHeight,
              source: "pool-match",
            });
          }
        }
        // candidates.length > 1 이면 이 창에서는 아무 것도 확정하지 않음(애매함)
      }
    }

    if (detected.size === 0) {
      addOcrUsage(false);
      notify(
        "OCR 텍스트는 읽었지만 자재마스터와 일치하는 코드를 찾지 못했습니다. 사진을 더 밝고 정면으로, 표가 크게 보이도록 다시 촬영해 주세요.",
        "err"
      );
      return;
    }

    /* ===== 행별 수량 판독 =====
       "수량" 헤더와 같은 x열(계약번호~단가 사이)에 있는 숫자 조각들을
       위→아래 순서로 모아 이어붙인 뒤 하나의 숫자로 변환합니다.
       헤더를 못 찾으면 억지로 추측하지 않고 "확인필요"로 안전하게 빠집니다. */
    const findQtyForRow = (row) => {
      if (!hasLayout) return { qty: 1, confident: false };

      const rowTolerance = Math.max(30, (row.yMax - row.yMin) / 2 + 24);
      const nearbyLines = layoutLines.filter((line) => {
        const lineTop = line.y - line.avgHeight / 2;
        const lineBottom = line.y + line.avgHeight / 2;
        return lineBottom >= row.yMin - rowTolerance && lineTop <= row.yMax + rowTolerance;
      });

      if (qtyHeader && qtyColLeft !== null && qtyColRight !== null) {
        const wordsInCol = [];
        nearbyLines.forEach((line) => {
          line.words.forEach((word) => {
            if (word.x >= qtyColLeft && word.x <= qtyColRight) wordsInCol.push(word);
          });
        });
        if (wordsInCol.length > 0) {
          wordsInCol.sort((a, b) => a.y - b.y || a.x - b.x);
          const combined = wordsInCol.map((w) => w.text).join("");
          const val = parseNumber(combined);
          if (val !== null && val > 0) return { qty: val, confident: true };
        }
      }

      if (!qtyHeader) {
        for (const line of nearbyLines) {
          const unitMatch = line.text.match(/(\d[\d,]*)\s*(?:EA|PCS?|SET|BAG|ROLL|BOX|KG)\b/i);
          if (unitMatch) {
            const val = parseNumber(unitMatch[1]);
            if (val !== null) return { qty: val, confident: false };
          }
        }
      }

      return { qty: 1, confident: false };
    };

    const resultList = [];
    detected.forEach((row) => {
      const { qty, confident } = findQtyForRow(row);
      resultList.push({
        code: row.item.code,
        masterItem: row.item,
        docQty: qty,
        inputQty: qty,
        checked: true,
        unregistered: false,
        ocrConfident: confident,
        ocrSource: row.source,
      });
    });
    resultList.sort((a, b) => a.code.localeCompare(b.code));

    console.log("=== OCR 인식 결과 ===", resultList);
    addOcrUsage(true);

    setInvoiceData({
      key_code: `OCR-${new Date().toISOString().slice(0, 10)}`,
      supplier: "Google Vision OCR · 표 열(수량) 좌표 기반 분석",
      list: resultList,
      ocr: true,
    });

    const unsureCount = resultList.filter((r) => !r.ocrConfident).length;
    notify(
      `OCR 완료: 자재마스터 일치 ${resultList.length}개 품목${unsureCount ? ` · 수량 미확인 ${unsureCount}건은 1로 채워졌어요, 확인해 주세요` : ""}`,
      unsureCount ? "info" : "ok"
    );
  } catch (err) {
    console.error("Google Vision OCR 오류:", err);
    addOcrUsage(false);
    notify(`OCR 오류: ${err?.message || err}`, "err");
  } finally {
    setOcrLoading(false);
  }
};


  const fetchInvoiceData = async (rawVal) => {
    if (!rawVal) return;
    let keyCode = rawVal.trim();

const patterns = [
  /KEY_CODE\s*[:=]\s*([A-Za-z0-9_-]+)/i,
  /["']?KEY_CODE["']?\s*[:=]\s*["']?([A-Za-z0-9_-]+)/i,
  /\b(\d{4,})\b/
];

for (const r of patterns) {
  const m = rawVal.match(r);
  if (m && m[1]) {
    keyCode = m[1];
    break;
  }
}

keyCode = String(keyCode)
  .replace(/[^0-9A-Za-z_-]/g, "")
  .trim();
    

    setLoading(true);
    notify(`명세서 코드 [${keyCode}] 데이터 조회 중...`, "info");

    try {
      if (!supabase) {
        notify("Supabase가 연동되어 있지 않습니다.", "err");
        setLoading(false);
        return;
      }

      const { data, error } = await supabase
        .from("invoices")
        .select("*")
        .eq("key_code", keyCode)
        .single();

      if (error || !data) {
        notify(`[KEY_CODE: ${keyCode}]에 해당하는 거래명세서를 찾을 수 없습니다.`, "err");
        setInvoiceData(null);
      } else {
        const parsedList = (data.items || [])
          .filter((invItem) => getMaterialType(invItem.code) === materialType)
          .map((invItem) => {
          const masterItem = materialItems.find((i) => i.code === invItem.code);
          const defaultQty = Number(invItem.qty) || 0;
          return {
            code: invItem.code,
            masterItem: masterItem || null,
            docQty: defaultQty,
            inputQty: defaultQty,
            checked: true,
          };
        });

        if (parsedList.length === 0) {
          setInvoiceData(null);
          notify(`명세서 [${keyCode}]에 ${materialLabel}(코드 ${materialPrefix}) 항목이 없습니다.`, "info");
          return;
        }

        setInvoiceData({
          key_code: data.key_code,
          supplier: data.supplier || "미지정 거래처",
          list: parsedList,
        });
        notify(`${materialLabel} 명세서 [${keyCode}] 불러오기 완료 (${parsedList.length}건)`, "ok");
      }
    } catch (err) {
      console.error(err);
      notify("거래명세서 조회 중 오류가 발생했습니다.", "err");
    } finally {
      setLoading(false);
      setInvoiceQRInput("");
    }
  };

  const handleInvoiceQRScan = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      fetchInvoiceData(e.target.value);
    }
  };

  const toggleItemCheck = (idx) => {
    if (!invoiceData) return;
    const nextList = [...invoiceData.list];
    nextList[idx].checked = !nextList[idx].checked;
    setInvoiceData({ ...invoiceData, list: nextList });
  };

  const toggleAllCheck = (e) => {
    if (!invoiceData) return;
    const isAll = e.target.checked;
    const nextList = invoiceData.list.map((item) => ({ ...item, checked: isAll }));
    setInvoiceData({ ...invoiceData, list: nextList });
  };

  const handleQtyChange = (idx, value) => {
    if (!invoiceData) return;
    const nextList = [...invoiceData.list];
    nextList[idx].inputQty = Number(value) || 0;
    setInvoiceData({ ...invoiceData, list: nextList });
  };

  const handleOpenQuickReg = (code) => {
    setQuickRegItem(code);
    setQuickName("");
    setQuickSpec("");
    setQuickUnit("EA");
  };

  const handleSaveQuickReg = async () => {
    if (!quickName.trim()) {
      notify("품명을 입력해주세요.", "err");
      return;
    }

    if (getMaterialType(quickRegItem) !== materialType) {
      notify(`${materialLabel} 전용 화면에는 코드 ${materialPrefix} 자재만 등록할 수 있습니다.`, "err");
      return;
    }

    const newItem = {
      code: quickRegItem,
      name: quickName.trim(),
      spec: quickSpec.trim(),
      unit: quickUnit,
      stock: 0,
      safety: 0,
      location: "",
      manufacturer: invoiceData?.supplier || "",
      category: "",
      image_url: "",
      deleted: false,
    };

    const nextItems = [...items, newItem];
    await saveItems(nextItems);

    if (invoiceData) {
      const updatedList = invoiceData.list.map((inv) => {
        if (inv.code === quickRegItem) {
          return { ...inv, masterItem: newItem };
        }
        return inv;
      });
      setInvoiceData({ ...invoiceData, list: updatedList });
    }

    notify(`[${newItem.name}] 자재가 마스터에 바로 등록되었습니다!`, "ok");
    setQuickRegItem(null);
  };

  const handleSelectedInbound = async () => {
    if (!invoiceData) return;
    const targetList = invoiceData.list.filter((i) => i.checked);

    if (targetList.length === 0) {
      notify("입고 처리할 품목을 1개 이상 선택해 주세요.", "err");
      return;
    }

    if (!invoicePerson.trim()) {
      notify("수령자 이름을 입력해 주세요.", "err");
      return;
    }
    if (materialType === "raw" && !invoiceShip.trim()) {
      notify("원자재 입고 호선을 입력해 주세요.", "err");
      return;
    }

    const updatedItems = [...items];
    const newTxs = [];
    let updateCount = 0;

    targetList.forEach(({ code, masterItem, inputQty }) => {
      if (masterItem && inputQty > 0) {
        const idx = updatedItems.findIndex((i) => i.code === code);
        if (idx !== -1) {
          updatedItems[idx] = {
            ...updatedItems[idx],
            stock: (Number(updatedItems[idx].stock) || 0) + inputQty,
          };
          updateCount++;

          newTxs.push({
            id: uid("IN"),
            type: "in",
            itemCode: masterItem.code,
            itemName: masterItem.name,
            spec: masterItem.spec || "",
            unit: masterItem.unit,
            qty: inputQty,
            worker: invoicePerson,
            shipNo: materialType === "raw" ? (invoiceShip.trim() || "미지정") : undefined,
            at: nowStr(),
            deleted: false,
          });
        }
      }
    });

    if (updateCount === 0) {
      notify("선택된 자재 중 마스터에 등록된 자재가 없거나 수량이 0입니다.", "err");
      return;
    }

    if (supabase) {
      const inboundOps = targetList
        .filter(({ masterItem, inputQty }) => masterItem && inputQty > 0)
        .map(({ masterItem, inputQty }, opIndex) => ({
          code: masterItem.code,
          delta: Number(inputQty),
          tx: newTxs[opIndex],
        }));
      await applyStockTransactionsAtomic(inboundOps);
      await reloadItems();
      await reloadTxs();
    } else {
      await saveItems(updatedItems);
      if (saveTxs) await saveTxs([...(txs || []), ...newTxs]);
    }

    notify(`선택한 ${updateCount}개 품목 입고 처리 완료!`, "ok");
    setInvoiceData(null);
    setInvoicePerson("");
    setInvoiceShip("");
  };

  const handleBatchInbound = async () => {
    if (!invoiceData || !invoiceData.list || invoiceData.list.length === 0) {
      notify("입고할 명세서 항목이 없습니다.", "err");
      return;
    }

    if (!invoicePerson.trim()) {
      notify("수령자 이름을 입력해 주세요.", "err");
      return;
    }
    if (materialType === "raw" && !invoiceShip.trim()) {
      notify("원자재 입고 호선을 입력해 주세요.", "err");
      return;
    }

    const updatedItems = [...items];
    const newTxs = [];
    let updateCount = 0;

    invoiceData.list.forEach(({ code, masterItem, inputQty }) => {
      if (masterItem && inputQty > 0) {
        const idx = updatedItems.findIndex((i) => i.code === code);
        if (idx !== -1) {
          updatedItems[idx] = {
            ...updatedItems[idx],
            stock: (Number(updatedItems[idx].stock) || 0) + inputQty,
          };
          updateCount++;

          newTxs.push({
            id: uid("IN"),
            type: "in",
            itemCode: masterItem.code,
            itemName: masterItem.name,
            spec: masterItem.spec || "",
            unit: masterItem.unit,
            qty: inputQty,
            worker: invoicePerson,
            shipNo: materialType === "raw" ? (invoiceShip.trim() || "미지정") : undefined,
            at: nowStr(),
            deleted: false,
          });
        }
      }
    });

    if (updateCount === 0) {
      notify("마스터에 등록된 자재가 없습니다.", "err");
      return;
    }

    if (supabase) {
      const inboundOps = invoiceData.list
        .filter(({ masterItem, inputQty }) => masterItem && inputQty > 0)
        .map(({ masterItem, inputQty }, opIndex) => ({
          code: masterItem.code,
          delta: Number(inputQty),
          tx: newTxs[opIndex],
        }));
      await applyStockTransactionsAtomic(inboundOps);
      await reloadItems();
      await reloadTxs();
    } else {
      await saveItems(updatedItems);
      if (saveTxs) await saveTxs([...(txs || []), ...newTxs]);
    }

    notify(`명세서 [${invoiceData.key_code}] 전체 ${updateCount}건 일괄 입고 완료!`, "ok");
    setInvoiceData(null);
    setInvoicePerson("");
    setInvoiceShip("");
  };

  const handleSaveManualNewItem = async () => {
    const code = String(manualNewCode || "").trim();
    const name = String(manualNewName || "").trim();
    if (materialType !== "raw") return;
    if (!code || !name) { notify("자재코드와 품명을 입력하세요.", "err"); return; }
    if (getMaterialType(code) !== "raw") { notify("원자재 신규등록은 1-로 시작하는 코드만 가능합니다.", "err"); return; }
    if ((items || []).some((i) => String(i.code).trim() === code)) { notify("이미 등록된 자재코드입니다.", "err"); return; }
    const newItem = { code, name, spec: String(manualNewSpec || "").trim(), unit: manualNewUnit || "EA", stock: 0, safety: 0, location: "", manufacturer: "", category: "원자재", image_url: "", deleted: false };
    await saveItems([...(items || []), newItem]);
    setSelectedCode(code);
    setItemSearchText(`[${code}] ${name}`);
    setManualNewOpen(false);
    setManualNewCode("1-"); setManualNewName(""); setManualNewSpec(""); setManualNewUnit("EA");
    notify(`[${name}] 원자재 신규등록 완료. 수량과 호선을 입력해 바로 입고하세요.`, "ok");
  };

  const handleSingleInbound = async () => {
    if (!selectedItem) {
      notify("자재를 선택하세요.", "err");
      return;
    }
    const inputQty = Number(qty);
    if (!inputQty || inputQty <= 0) {
      notify("올바른 수량을 입력하세요.", "err");
      return;
    }
    if (!person.trim()) {
      notify("수령자 이름을 입력하세요.", "err");
      return;
    }
    if (materialType === "raw" && !manualShip.trim()) {
      notify("호선을 선택하거나 입력하세요.", "err");
      return;
    }
    const confirmMsg =
      `다음 내용으로 입고하시겠습니까?\n\n` +
      `자재: ${selectedItem.name}\n` +
      `코드: ${selectedItem.code}\n` +
      `수량: ${inputQty}${selectedItem.unit}\n` +
      (materialType === "raw" ? `호선: ${manualShip.trim()}\n` : "") +
      `수령자: ${person.trim()}\n\n` +
      `현재고 ${selectedItem.stock}${selectedItem.unit} → 입고 후 ${(Number(selectedItem.stock) || 0) + inputQty}${selectedItem.unit}`;
    if (!window.confirm(confirmMsg)) return;

    const nextItems = items.map((i) =>
      i.code === selectedItem.code ? { ...i, stock: (Number(i.stock) || 0) + inputQty } : i
    );

    const tx = {
      id: uid("IN"),
      type: "in",
      itemCode: selectedItem.code,
      itemName: selectedItem.name,
      spec: selectedItem.spec || "",
      unit: selectedItem.unit,
      qty: inputQty,
      worker: person,
      shipNo: materialType === "raw" ? manualShip.trim() : undefined,
      at: nowStr(),
      deleted: false,
    };

    if (supabase) {
      await applyStockTransactionsAtomic([{ code: selectedItem.code, delta: inputQty, tx }]);
      await reloadItems();
      await reloadTxs();
    } else {
      await saveItems(nextItems);
      if (saveTxs) await saveTxs([...(txs || []), tx]);
    }

    notify(`[${selectedItem.name}] ${inputQty}${selectedItem.unit} 입고 완료!`, "ok");
    setQty(1);
    setSelectedCode("");
    setItemSearchText("");
    setPerson("");
    setManualShip("");
  };

    const cancelInTx = async (targetTx) => {
    const cleanCode = (c) => String(c).replace(/[\r\n]+/g, "").trim();
    const curItem = items.find((i) => cleanCode(i.code) === cleanCode(targetTx.itemCode));
    const curStock = Number(curItem?.stock) || 0;

    if (curStock < Number(targetTx.qty)) {
      notify(
        `현재고(${curStock}${targetTx.unit})가 입고수량(${targetTx.qty}${targetTx.unit})보다 적어 철회할 수 없습니다. 이미 출고된 자재가 있는지 확인해주세요.`,
        "err"
      );
      return;
    }

    if (!window.confirm(
      `[${targetTx.itemName}] ${targetTx.qty}${targetTx.unit} 입고를 철회하시겠습니까?\n\n` +
      `재고가 ${curStock}${targetTx.unit} → ${curStock - Number(targetTx.qty)}${targetTx.unit} 로 차감되고,\n` +
      `해당 입고 기록은 삭제됩니다.`
    )) {
      return;
    }

    try {
      const nextItems = items.map((i) =>
        cleanCode(i.code) === cleanCode(targetTx.itemCode)
          ? { ...i, stock: Math.max(0, Number(i.stock) - Number(targetTx.qty)) }
          : i
      );
      const nextTxs = (txs || []).filter((t) => t.id !== targetTx.id);

      if (supabase) {
        await applyStockTransactionsAtomic([{ code: targetTx.itemCode, delta: -Number(targetTx.qty), txDeleteId: targetTx.id }]);
        await reloadItems();
        await reloadTxs();
      } else {
        await saveItems(nextItems);
        if (saveTxs) await saveTxs(nextTxs);
      }
      setSelectedTxIds((prev) => prev.filter((id) => id !== targetTx.id));
      notify(`입고가 철회되어 재고 ${targetTx.qty}${targetTx.unit}가 차감되었습니다.`, "info");
    } catch (e) {
      console.error("입고 철회 오류:", e);
      notify(`입고 철회 실패: ${e?.message || e}`, "err");
    }
  };

  const isAllChecked = invoiceData?.list.every((i) => i.checked);

  return (
    <div>
      <Header title={`${materialLabel} 입고 등록`} subtitle={`코드 ${materialPrefix} ${materialLabel} 전용 · 거래명세서 QR 스캔 (선택/일괄 입고) 및 개별 자재 입고 처리`} />

      {rawMode !== "manual" && (
      <Card neon="#38bdf8" style={{ padding: 16, marginBottom: 20, border: "2px solid #38bdf8", background: "#0b172a" }}>
        <button
          type="button"
          onClick={() => setInvoiceCardOpen((s) => !s)}
          style={{
            display: "flex", alignItems: "center", gap: 10, width: "100%",
            background: "none", border: "none", padding: 0, cursor: "pointer",
            fontSize: "1.05rem", fontWeight: 600, color: "#38bdf8",
            marginBottom: invoiceCardOpen || invoiceData ? 12 : 0,
          }}
        >
          <QrCode size={22} />
          <span>{materialLabel} 거래명세서 QR 스캔</span>
          <span style={{ marginLeft: "auto", fontSize: 11, color: "#5E86A3", fontFamily: "'IBM Plex Mono', monospace" }}>
            {invoiceCardOpen ? "▲ 접기" : "▼ 펼치기"}
          </span>
        </button>

        {(invoiceCardOpen || invoiceData) && (<>
        {(!useCamera ? (
          <button
            onClick={() => setUseCamera(true)}
            style={{
              width: "100%", padding: "12px", background: "#0284c7", color: "#fff", border: "none",
              borderRadius: 8, fontWeight: "bold", fontSize: 14, cursor: "pointer", display: "flex",
              alignItems: "center", justifyContent: "center", gap: 8, marginBottom: 12
            }}
          >
            <Camera size={18} /> 📹 카메라로 QR 스캔하기
          </button>
        ) : (
          <div style={{ textAlign: "center", marginBottom: 12 }}>
            <div id="inbound-qr-reader" style={{ width: "100%", maxWidth: 320, margin: "0 auto", background: "#000", borderRadius: 8, overflow: "hidden" }} />
            <button
              onClick={() => setUseCamera(false)}
              style={{ marginTop: 10, padding: "8px 16px", background: "#EF4444", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer", fontWeight: "bold" }}
            >
              📷 카메라 끄기
            </button>
          </div>
) )}

        <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => ocrFileRef.current?.click()}
            disabled={ocrLoading || loading}
            style={{ flex: 1, minWidth: 180, padding: "12px", background: "#1d4ed8", color: "#fff", border: "none", borderRadius: 8, fontWeight: "bold", cursor: ocrLoading ? "wait" : "pointer" }}
          >
            📄 {ocrLoading ? "사진 OCR 인식 중..." : "거래명세서 사진 OCR"}
          </button>
          <input
            ref={ocrFileRef}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: "none" }}
            onChange={(e) => { const file = e.target.files?.[0]; if (file) runInvoiceOcr(file); e.target.value = ""; }}
          />
        </div>
        <div
  style={{
    marginBottom: 12,
    padding: "10px 12px",
    borderRadius: 8,
    background: "#0b1329",
    border: "1px solid #1e293b",
  }}
>
  <div
    style={{
      fontSize: 11.5,
      color: "#94a3b8",
      marginBottom: 7,
    }}
  >
    Google Vision OCR 사용량
  </div>

  <div
    style={{
      display: "flex",
      gap: 12,
      flexWrap: "wrap",
      fontSize: 12,
    }}
  >
    <span>
      오늘{" "}
      <b style={{ color: "#38bdf8" }}>
        {ocrUsage.today}
      </b>
    </span>

    <span>
      이번 달{" "}
      <b style={{ color: "#a78bfa" }}>
        {ocrUsage.month}
      </b>
    </span>

    <span>
      전체{" "}
      <b style={{ color: "#22c55e" }}>
        {ocrUsage.total}
      </b>
    </span>

    <span>
      성공{" "}
      <b style={{ color: "#22c55e" }}>
        {ocrUsage.success}
      </b>
    </span>

    <span>
      실패{" "}
      <b style={{ color: "#ef4444" }}>
        {ocrUsage.failed}
      </b>
    </span>
  </div>
</div>
        {ocrPreview && (
          <details
            open={ocrLoading ? false : undefined}
            style={{ marginBottom: 12, fontSize: 11.5, color: "#94a3b8", pointerEvents: ocrLoading ? "none" : "auto", opacity: ocrLoading ? 0.65 : 1 }}
          >
            <summary style={{ cursor: "pointer" }}>OCR 촬영 이미지 / 인식 결과 보기</summary>
            <img src={ocrPreview} alt="거래명세서 OCR" style={{ width: "100%", maxHeight: 260, objectFit: "contain", marginTop: 8, borderRadius: 8, background: "#fff" }} />
            {ocrText && <pre style={{ whiteSpace: "pre-wrap", maxHeight: 160, overflow: "auto", marginTop: 8, padding: 8, background: "#020617", borderRadius: 6 }}>{ocrText}</pre>}
          </details>
        )}

        <input
          type="text"
          value={invoiceQRInput}
          onChange={(e) => setInvoiceQRInput(e.target.value)}
          onKeyDown={handleInvoiceQRScan}
          placeholder="스캐너 스캔 또는 QR 키코드 입력 (예: 17035)..."
          disabled={loading}
          style={{
            width: "100%", height: 44, fontSize: "0.95rem", padding: "0 14px",
            border: "1px solid #0284c7", borderRadius: 8, backgroundColor: "#030712",
            color: "#ffffff", outline: "none", fontFamily: "'IBM Plex Mono', monospace",
          }}
          autoComplete="off"
        />

        {invoiceData && (
          <div style={{ marginTop: 16, background: "#0f172a", padding: 12, borderRadius: 8, border: "1px solid #1e293b" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, flexWrap: "wrap", gap: 6 }}>
              <div>
                <span style={{ fontSize: 14, fontWeight: "bold", color: "#f59e0b" }}>
                  명세서 KEY: {invoiceData.key_code}
                </span>
                <span style={{ display: "block", fontSize: 11.5, color: "#94a3b8", marginTop: 2 }}>
                  공급자: {invoiceData.supplier}
                </span>
              </div>
              <Btn onClick={() => setInvoiceData(null)} variant="ghost" style={{ fontSize: 11, padding: "4px 8px" }}>
                닫기 / 취소
              </Btn>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "#0b1329", padding: "8px 12px", borderRadius: 6, marginBottom: 10, fontSize: 12, border: "1px solid #1e293b" }}>
              <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", color: "#38bdf8", fontWeight: 600 }}>
                <input type="checkbox" checked={isAllChecked} onChange={toggleAllCheck} style={{ width: 16, height: 16 }} />
                전체 선택
              </label>
              <span style={{ color: "#94a3b8" }}>
                총 <b>{invoiceData.list.length}</b>개 품목
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 360, overflowY: "auto", marginBottom: 14 }}>
              {invoiceData.list.map(({ code, masterItem, docQty, inputQty, checked, ocrConfident }, idx) => {
                return (
                  <div 
                    key={idx} 
                    style={{ 
                      background: "#0b1329", 
                      border: `1px solid ${checked ? "#38bdf855" : "#1e293b"}`, 
                      borderRadius: 8, 
                      padding: "10px 12px", 
                      opacity: checked ? 1 : 0.5,
                      transition: "all 0.2s"
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                      <input 
                        type="checkbox" 
                        checked={checked} 
                        onChange={() => toggleItemCheck(idx)} 
                        style={{ width: 18, height: 18, marginTop: 3, cursor: "pointer" }} 
                      />
                      
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontFamily: "IBM Plex Mono", fontSize: 12, color: "#38bdf8", fontWeight: "bold" }}>
                          {code}
                        </div>
                        <div style={{ fontSize: 13.5, fontWeight: 600, color: "#E7EEF5", marginTop: 2, wordBreak: "break-all" }}>
                          {masterItem ? masterItem.name : <span style={{ color: "#ef4444" }}>미등록 자재</span>}
                        </div>
                        {masterItem?.spec && (
                          <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 1 }}>
                            {masterItem.spec}
                          </div>
                        )}
                      </div>

                      <div style={{ textAlign: "right", flexShrink: 0 }}>
                        <div style={{ fontSize: 11, color: ocrConfident === false ? "#f59e0b" : "#94a3b8" }}>
   명세: {docQty} EA{ocrConfident === false ? " ⚠︎ 확인필요" : ""}
 </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 4 }}>
                          <span style={{ fontSize: 11, color: "#38bdf8" }}>실입고:</span>
                          <input
                            type="number"
                            min="0"
                            value={inputQty}
                            disabled={!checked}
                            onChange={(e) => handleQtyChange(idx, e.target.value)}
                            style={{
                              ...inputStyle,
                              width: 58,
                              height: 30,
                              padding: "2px 4px",
                              fontSize: 12,
                              textAlign: "center",
                              borderColor: checked ? "#38bdf8" : "#334155",
                            }}
                          />
                        </div>
                      </div>
                    </div>

                    {!masterItem && (
                      <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px dashed #1e293b", display: "flex", justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          onClick={() => handleOpenQuickReg(code)}
                          style={{
                            background: "#f59e0b", color: "#000", border: "none",
                            borderRadius: 4, padding: "4px 10px", fontSize: 11, fontWeight: "bold",
                            cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4
                          }}
                        >
                          <Plus size={12} /> 마스터 등록 바로가기
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between", borderTop: "1px solid #1e293b", paddingTop: 12 }}>
              {materialType === "raw" && (
                <input
                  type="text"
                  value={invoiceShip}
                  onChange={(e) => setInvoiceShip(e.target.value)}
                  placeholder="호선 입력 * 예: 3527"
                  style={{ ...inputStyle, width: "100%", maxWidth: 160, padding: "8px 12px" }}
                />
              )}
              <input
                type="text"
                value={invoicePerson}
                onChange={(e) => setInvoicePerson(e.target.value)}
                placeholder="수령자 이름 입력 *"
                style={{ ...inputStyle, width: "100%", maxWidth: 160, padding: "8px 12px" }}
              />

              <div style={{ display: "flex", gap: 8, flex: 1, minWidth: 180 }}>
                <Btn onClick={handleSelectedInbound} style={{ flex: 1, backgroundColor: "#0284c7", color: "#ffffff", fontWeight: "bold", padding: "10px 8px", fontSize: 12.5, justifyContent: "center" }}>
                  선택 입고
                </Btn>
                <Btn onClick={handleBatchInbound} style={{ flex: 1, backgroundColor: "#f59e0b", color: "#000000", fontWeight: "bold", padding: "10px 8px", fontSize: 12.5, justifyContent: "center" }}>
                  전체 일괄
                </Btn>
              </div>
            </div>
          </div>
        )}
        </>)}
      </Card>
      )}

      {rawMode !== "invoice" && manualNewOpen && materialType === "raw" && (
        <div className="app-modal-overlay" style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.8)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:1100, padding:16 }}>
          <div style={{ background:"#0F2233", border:"1px solid #38bdf8", borderRadius:12, padding:20, maxWidth:420, width:"100%" }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}><h3 style={{ margin:0, fontSize:16, color:"#38bdf8" }}>신규 원자재 등록 후 입고</h3><X size={18} color="#7F97AC" style={{ cursor:"pointer" }} onClick={() => setManualNewOpen(false)} /></div>
            <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
              <Field label="자재코드 * (1- 시작)"><input style={inputStyle} value={manualNewCode} onChange={(e)=>setManualNewCode(e.target.value)} placeholder="예: 1-CG-M20" /></Field>
              <Field label="품명 *"><input style={inputStyle} value={manualNewName} onChange={(e)=>setManualNewName(e.target.value)} placeholder="품명 입력" /></Field>
              <Field label="규격/사양"><input style={inputStyle} value={manualNewSpec} onChange={(e)=>setManualNewSpec(e.target.value)} placeholder="규격 입력" /></Field>
              <Field label="단위"><Select value={manualNewUnit} onChange={(e)=>setManualNewUnit(e.target.value)} options={["EA","m","kg","roll","set"]} /></Field>
              <div style={{ display:"flex", gap:8, marginTop:8 }}><Btn variant="ghost" onClick={()=>setManualNewOpen(false)} style={{ flex:1 }}>취소</Btn><Btn onClick={handleSaveManualNewItem} style={{ flex:1 }}>신규등록 후 선택</Btn></div>
            </div>
          </div>
        </div>
      )}

      {rawMode !== "invoice" && quickRegItem && (
        <div className="app-modal-overlay" style={{
          position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.8)",
          display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16,
        }}>
          <div style={{ background: "#0F2233", border: "1px solid #38bdf8", borderRadius: 12, padding: 20, maxWidth: 360, width: "100%" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 16, color: "#38bdf8" }}>⚡ 원클릭 자재 마스터 등록</h3>
              <X size={18} color="#7F97AC" style={{ cursor: "pointer" }} onClick={() => setQuickRegItem(null)} />
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <Field label="자재코드 (자동 입력)">
                <input style={{ ...inputStyle, opacity: 0.7 }} value={quickRegItem} readOnly />
              </Field>
              <Field label="품명 *">
                <input style={inputStyle} value={quickName} onChange={(e) => setQuickName(e.target.value)} placeholder="예: 케이블 타이" autoFocus />
              </Field>
              <Field label="규격/사양">
                <input style={inputStyle} value={quickSpec} onChange={(e) => setQuickSpec(e.target.value)} placeholder="예: 300mm Black" />
              </Field>
              <Field label="단위">
                <Select value={quickUnit} onChange={(e) => setQuickUnit(e.target.value)} options={["EA", "m", "kg", "roll", "set"]} />
              </Field>

              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <Btn variant="ghost" onClick={() => setQuickRegItem(null)} style={{ flex: 1, padding: "10px" }}>취소</Btn>
                <Btn onClick={handleSaveQuickReg} style={{ flex: 1, padding: "10px" }}>등록 완료</Btn>
              </div>
            </div>
          </div>
        </div>
      )}

      {rawMode !== "invoice" && (
        <>
      <Card neon="#35D08C" style={{padding: 22 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
          <h3 style={{ margin: 0, color: "#94a3b8", fontSize: 14 }}>{materialLabel} 개별 자재 수동 입고</h3>
          {materialType === "raw" && <Btn onClick={() => setManualNewOpen(true)} style={{ whiteSpace: "nowrap" }}><Plus size={16} /> 신규 원자재 등록</Btn>}
        </div>
        
        <div className="inbound-grid-container">
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {materialType === "sub" && (
              <div style={{ marginBottom: 10 }}>
                {!manualItemCamera ? (
                  <Btn type="button" onClick={() => setManualItemCamera(true)} style={{ width: "100%", justifyContent: "center" }}>
                    <Camera size={18} /> 자재 카메라 QR 인식
                  </Btn>
                ) : (
                  <div style={{ background: "#0B1C2C", border: "1px solid #274460", borderRadius: 10, padding: 10, textAlign: "center" }}>
                    <div id="inbound-item-reader" style={{ width: "100%", maxWidth: 320, margin: "0 auto", background: "#000", borderRadius: 8, overflow: "hidden" }} />
                    <Btn type="button" onClick={() => setManualItemCamera(false)} variant="ghost" style={{ width: "100%", marginTop: 10, justifyContent: "center" }}>카메라 끄기</Btn>
                  </div>
                )}
              </div>
            )}
            <Field label="자재 검색 및 선택">

              <div ref={itemInputWrapRef} style={{ position: "relative" }}>
                <input
                  type="text"
                  style={{ ...inputStyle, paddingRight: itemSearchText ? 34 : inputStyle.paddingRight }}
                  value={itemSearchText}
                  onChange={(e) => {
                    setItemSearchText(e.target.value);
                    setSelectedCode("");
                    setItemDropdownOpen(true);
                  }}
                  onFocus={() => setItemDropdownOpen(true)}
                  placeholder="자재명 또는 코드를 입력/선택하세요"
                  autoComplete="off"
                />
                {itemSearchText && (
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setItemSearchText("");
                      setSelectedCode("");
                      setItemDropdownOpen(false);
                    }}
                    aria-label="선택 지우기"
                    style={{
                      position: "absolute", top: "50%", right: 10, transform: "translateY(-50%)",
                      background: "none", border: "none", cursor: "pointer", padding: 4,
                      display: "flex", alignItems: "center", justifyContent: "center",
                      color: "#7F97AC",
                    }}
                  >
                    <X size={16} />
                  </button>
                )}
                {itemDropdownOpen && filteredItemsForInbound.length > 0 && (
                  <div style={{
                    position: "absolute", top: "100%", left: 0, right: 0, zIndex: 100,
                    background: "#0F2233", border: "1px solid #274460", borderRadius: 8,
                    marginTop: 4, boxShadow: "0 8px 24px rgba(0,0,0,0.5)", maxHeight: 220, overflowY: "auto",
                  }}>
                    {filteredItemsForInbound.map((i) => (
                      <div
                        key={i.code}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setSelectedCode(i.code);
                          setItemSearchText(`[${i.code}] ${i.name}`);
                          setItemDropdownOpen(false);
                        }}
                        style={{
                          padding: "10px 12px", borderBottom: "1px solid #16293C", cursor: "pointer",
                          fontSize: 13, color: "#E7EEF5", background: selectedCode === i.code ? "#1E3A5F" : "transparent"
                        }}
                      >
                        <div style={{ fontWeight: 600, color: "#38BDF8" }}>{i.name}</div>
                        <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>{i.code} {i.spec ? `| ${i.spec}` : ""}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Field>

            {selectedItem && (
              <div style={{ fontSize: 11.5, color: "#64748b" }}>
                규격: {selectedItem.spec || "-"} | 업체: {selectedItem.manufacturer || "-"} | 위치: {selectedItem.location || "-"}
                {selectedItem.blocked && <b style={{ color: "#EF5350", marginLeft: 8 }}>🚫 사용금지 품목 — 입고할 수 없습니다</b>}
              </div>
            )}

            {materialType === "raw" && (
              <Field label="호선 *">
                <input
                  type="text"
                  value={manualShip}
                  onChange={(e) => setManualShip(e.target.value)}
                  placeholder="예: 3527"
                  style={inputStyle}
                />
              </Field>
            )}

            <Field label="입고 수량">
              <input
                type="number"
                min="1"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                style={inputStyle}
              />
            </Field>

            <Field label="수령자">
              <input
                type="text"
                value={person}
                onChange={(e) => setPerson(e.target.value)}
                placeholder="이름 입력"
                style={inputStyle}
              />
            </Field>

            {selectedItem && (
              <div style={{ display: "flex", justifyContent: "space-between", padding: "10px 0", borderTop: "1px solid #1e293b", fontWeight: "bold", fontSize: 13 }}>
                <span>현재고 → 입고 후</span>
                <span style={{ color: "#10b981" }}>
                  {selectedItem.stock}EA → {(Number(selectedItem.stock) || 0) + (Number(qty) || 0)}EA
                </span>
              </div>
            )}

            <div style={{ marginTop: 4 }}>
              <Btn onClick={handleSingleInbound} style={{ width: "100%", height: 44, fontSize: 14, justifyContent: "center" }}>
                ↓ 입고 확정
              </Btn>
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: "#0B1C2C", border: "1px solid #274460", borderRadius: 10, padding: 16, height: "100%", minHeight: 200 }}>
            <span style={{ fontSize: 11.5, color: "#5E86A3", marginBottom: 10, fontFamily: "IBM Plex Mono", fontWeight: "bold" }}>자재 사진</span>
            {selectedItem && selectedItem.image_url ? (
              <img 
                src={selectedItem.image_url} 
                alt={selectedItem.name} 
                style={{ width: "100%", maxWidth: 160, height: 160, borderRadius: 8, objectFit: "cover", border: "1px solid #38BDF8" }} 
              />
            ) : (
              <div style={{ width: "100%", maxWidth: 160, height: 160, borderRadius: 8, background: "#0F2233", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", padding: 10, border: "1px dashed #274460" }}>
                <ImageIcon size={30} color="#5E86A3" style={{ marginBottom: 6 }} />
                <span style={{ fontSize: 11, color: "#7F97AC" }}>{selectedItem ? "사진 없음" : "자재 선택 시 표시"}</span>
              </div>
            )}
          </div>
        </div>
      </Card>

      <Card neon="#35D08C" style={{ padding: 16, marginTop: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <button
            type="button"
            onClick={toggleHistory}
            style={{
              display: "flex", alignItems: "center", gap: 10,
              background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left",
            }}
          >
            <SectionLabel>최근 등록된 입고 이력 ({recentInTxs.length}건)</SectionLabel>
            <span style={{ fontSize: 11, color: "#5E86A3", fontFamily: "'IBM Plex Mono', monospace", marginBottom: 12, flexShrink: 0 }}>
              {historyOpen ? "▲ 접기" : "▼ 펼치기"}
            </span>
          </button>
          {historyOpen && recentInTxs.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#7F97AC", cursor: "pointer" }}>
                <input type="checkbox" checked={isAllTxChecked} onChange={toggleAllTxCheck} />
                전체선택
              </label>
              <button
                onClick={bulkDeleteSelectedTxs}
                disabled={selectedTxIds.length === 0}
                style={{
                  background: selectedTxIds.length === 0 ? "#1a2632" : "#3A1C1C",
                  border: `1px solid ${selectedTxIds.length === 0 ? "#274460" : "#EF5350"}`,
                  color: selectedTxIds.length === 0 ? "#5E86A3" : "#EF5350",
                  padding: "5px 12px", borderRadius: 6,
                  cursor: selectedTxIds.length === 0 ? "not-allowed" : "pointer",
                  fontSize: 12, fontWeight: 600,
                }}
              >
                선택삭제 {selectedTxIds.length > 0 ? `(${selectedTxIds.length})` : ""}
              </button>
            </div>
          )}
        </div>

        {!historyOpen ? null : recentInTxs.length === 0 ? (
          <EmptyState icon={ScanLine} text="최근 등록된 입고 내역이 없습니다." color="#5E86A3" />
        ) : (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10 }}>
              {pagedInTxs.map((t) => (
                <div
                  key={t.id}
                  style={{
                    background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8,
                    padding: "9px 10px", display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={selectedTxIds.includes(t.id)}
                    onChange={() => toggleTxCheck(t.id)}
                    style={{ flexShrink: 0, marginTop: 3 }}
                  />
                  <div style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
                    <div style={{
                      display: "flex", alignItems: "center", gap: 6, minWidth: 0,
                      flexWrap: "wrap", lineHeight: 1.35,
                    }}>
                      <span style={{ fontWeight: 700, color: "#35D08C", fontSize: 12.5, overflowWrap: "anywhere" }}>
                        {t.itemName}
                      </span>
                      <span style={{
                        color: "#9FB4C7", fontFamily: "IBM Plex Mono", fontSize: 10.5,
                        overflowWrap: "anywhere",
                      }}>
                        [{t.itemCode || "-"}]
                      </span>
                    </div>
                    <div style={{
                      display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap",
                      marginTop: 3, lineHeight: 1.35, fontSize: 11.5, color: "#C7D4DF",
                    }}>
                      <span style={{ overflowWrap: "anywhere" }}>규격: {t.spec || items.find((i) => String(i.code) === String(t.itemCode))?.spec || "-"}</span>
                      <span style={{ color: "#FBBF24", fontFamily: "IBM Plex Mono", fontWeight: 700 }}>
                        · {t.qty} {t.unit}
                      </span>
                    </div>
                    <div style={{
                      marginTop: 3, color: "#5E86A3", fontFamily: "IBM Plex Mono", fontSize: 10,
                      lineHeight: 1.35, overflowWrap: "anywhere",
                    }}>
                      {t.at} · 담당자: {t.worker || "-"}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => cancelInTx(t)}
                    style={{
                      background: "#3A1C1C", border: "1px solid #EF5350", color: "#EF5350",
                      padding: "5px 11px", borderRadius: 6, cursor: "pointer",
                      fontSize: 11.5, fontWeight: 600, flexShrink: 0, marginLeft: "auto",
                    }}
                  >
                    철회
                  </button>
                </div>
              ))}
            </div>

            {totalTxPages > 1 && (
              <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 12, marginTop: 14 }}>
                <button
                  onClick={() => setTxPage((p) => Math.max(1, p - 1))}
                  disabled={txPage <= 1}
                  style={{
                    background: "none", border: "1px solid #274460", color: txPage <= 1 ? "#3E5871" : "#E7EEF5",
                    borderRadius: 6, padding: "4px 10px", cursor: txPage <= 1 ? "not-allowed" : "pointer", fontSize: 12,
                  }}
                >
                  이전
                </button>
                <span style={{ fontSize: 12, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>
                  {txPage} / {totalTxPages}
                </span>
                <button
                  onClick={() => setTxPage((p) => Math.min(totalTxPages, p + 1))}
                  disabled={txPage >= totalTxPages}
                  style={{
                    background: "none", border: "1px solid #274460", color: txPage >= totalTxPages ? "#3E5871" : "#E7EEF5",
                    borderRadius: 6, padding: "4px 10px", cursor: txPage >= totalTxPages ? "not-allowed" : "pointer", fontSize: 12,
                  }}
                >
                  다음
                </button>
              </div>
            )}
          </>
        )}
      </Card>
        </>
      )}
    </div>
  );
}
/* ---------------- 휴지통: 자재 / 출고이력 탭 ---------------- */
function TrashView({ items, saveItems, notify, reloadTxs }) {
  const [trashTab, setTrashTab] = useState("items");
  const tabBtn = (id, label) => (
    <button
      key={id}
      onClick={() => setTrashTab(id)}
      style={{
        padding: "8px 16px", borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: "pointer",
        fontFamily: "'IBM Plex Mono', monospace",
        border: trashTab === id ? "1px solid #EF5350" : "1px solid #1F3B54",
        background: trashTab === id ? "#EF53501f" : "#0B1C2C",
        color: trashTab === id ? "#EF5350" : "#7F97AC",
      }}
    >
      {label}
    </button>
  );
  return (
    <div>
      <div style={{ display: "flex", gap: 8, padding: "20px 20px 0" }}>
        {tabBtn("items", "🗑 삭제된 자재")}
        {tabBtn("outTx", "📦 출고이력 (7일 경과)")}
      </div>
      {trashTab === "items"
        ? <ItemTrashPanel items={items} saveItems={saveItems} notify={notify} />
        : <OutTxTrashPanel notify={notify} reloadTxs={reloadTxs} />}
    </div>
  );
}

function OutTxTrashPanel({ notify, reloadTxs }) {
  const [rows, setRows] = useState([]);
  const [selected, setSelected] = useState([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!supabase) return;
    setLoading(true);
    const { data, error } = await supabase
      .from("transactions")
      .select("*")
      .eq("type", "out")
      .eq("deleted", true)
      .order("at", { ascending: false });
    if (error) {
      console.error(error);
      notify("출고이력 휴지통 조회 실패", "err");
    } else {
      setRows(data || []);
    }
    setSelected([]);
    setLoading(false);
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const allChecked = rows.length > 0 && selected.length === rows.length;
  const toggle = (id) => setSelected((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const toggleAll = () => setSelected(allChecked ? [] : rows.map((r) => r.id));

  const restoreSelected = async () => {
    if (!selected.length) { notify("복원할 이력을 선택해주세요.", "err"); return; }
    if (!window.confirm(`선택한 ${selected.length}건을 출고이력으로 복원할까요?\n복원된 이력은 다시 자동 이동되지 않습니다.`)) return;
    try {
      const targets = rows.filter((r) => selected.includes(r.id));
      await Promise.all(targets.map(async (r) => {
        const base = String(r.reason || "").trim();
        const reason = base.includes(OUT_KEEP_MARKER) ? base : `${base}${base ? " | " : ""}${OUT_KEEP_MARKER}`;
        const { error } = await supabase.from("transactions").update({ deleted: false, reason }).eq("id", r.id);
        if (error) throw error;
      }));
      notify(`${targets.length}건이 복원되었습니다.`, "ok");
      await load();
      if (reloadTxs) await reloadTxs();
    } catch (e) {
      console.error(e);
      notify(`복원 실패: ${e?.message || e}`, "err");
    }
  };

  const deleteSelectedForever = async () => {
    if (!selected.length) { notify("영구삭제할 이력을 선택해주세요.", "err"); return; }
    if (!window.confirm(
      `선택한 ${selected.length}건을 영구삭제할까요?\n\n※ 되돌릴 수 없으며 누적 출고 집계에서도 제외됩니다.\n(재고 수량은 변경되지 않습니다.)`
    )) return;
    try {
      const { error } = await supabase.from("transactions").delete().in("id", selected);
      if (error) throw error;
      notify(`${selected.length}건이 영구삭제되었습니다.`, "ok");
      await load();
    } catch (e) {
      console.error(e);
      notify(`영구삭제 실패: ${e?.message || e}`, "err");
    }
  };

  return (
    <div style={{ padding: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 6 }}>
        <h2 style={{ margin: 0 }}>📦 출고이력 휴지통</h2>
        {rows.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 12.5, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>{selected.length}건 선택됨</span>
            <Btn onClick={restoreSelected} variant="subtle" disabled={!selected.length}>선택 복원</Btn>
            <Btn onClick={deleteSelectedForever} variant="danger" disabled={!selected.length}>
              <Trash2 size={15} />선택 영구삭제
            </Btn>
          </div>
        )}
      </div>
      <div style={{ fontSize: 12, color: "#7F97AC", marginBottom: 14, fontFamily: "IBM Plex Mono" }}>
        출고 후 {OUT_TRASH_DAYS}일이 지난 이력이 자동으로 이곳에 보관됩니다. 복원 또는 영구삭제를 선택하세요.
      </div>

      {loading ? (
        <div style={{ opacity: 0.6 }}>불러오는 중...</div>
      ) : rows.length === 0 ? (
        <div style={{ opacity: 0.6 }}>휴지통이 비어 있습니다.</div>
      ) : (
        <div className="mobile-scroll-table">
          <table>
            <thead>
              <tr>
                <th style={{ width: 36 }}><input type="checkbox" checked={allChecked} onChange={toggleAll} /></th>
                <th>출고일</th><th>자재명</th><th>코드</th><th>수량</th><th>호선</th><th>프로젝트</th><th>불출자</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><input type="checkbox" checked={selected.includes(r.id)} onChange={() => toggle(r.id)} /></td>
                  <td style={{ fontFamily: "IBM Plex Mono", fontSize: 12 }}>{r.at}</td>
                  <td style={{ fontWeight: 600 }}>{r.itemName}</td>
                  <td style={{ fontFamily: "IBM Plex Mono", fontSize: 12, color: "#9FB4C7" }}>{r.itemCode}</td>
                  <td style={{ fontFamily: "IBM Plex Mono", fontWeight: 700, color: "#F5A623" }}>{r.qty} {r.unit}</td>
                  <td>{r.shipNo || "-"}</td>
                  <td>{r.project || "-"}</td>
                  <td>{r.worker || "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
   function ItemTrashPanel({ items, saveItems, notify }) {
  const [trashItems, setTrashItems] = useState([]);
  const [selectedCodes, setSelectedCodes] = useState([]);

  useEffect(() => {
    loadTrash();
  }, []);

  async function loadTrash() {
    if (!supabase) return;

    const { data } = await supabase
      .from("items")
      .select("*")
      .eq("deleted", true)
      .order("deleted_at", { ascending: false });

    setTrashItems(data || []);
    setSelectedCodes([]);
  }

  const toggleSelect = (code) => {
    setSelectedCodes((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  };

  const toggleSelectAll = () => {
    setSelectedCodes((prev) =>
      prev.length === trashItems.length ? [] : trashItems.map((i) => i.code)
    );
  };

  const restoreItem = async (code) => {
    const { error } = await supabase
      .from("items")
      .update({ deleted: false, deleted_at: null })
      .eq("code", code);

    if (error) {
      notify("복원 실패", "err");
      return;
    }

    notify("복원되었습니다.", "ok");
    loadTrash();

    const { data } = await supabase
      .from("items")
      .select("*")
      .eq("deleted", false);

    saveItems(data || []);
  };

  const deleteForever = async (code) => {
    if (!window.confirm("영구 삭제하시겠습니까?")) return;

    const { data: deletedRows, error } = await supabase
      .from("items")
      .delete()
      .eq("code", code)
      .select();

    if (error) {
      console.error("영구삭제 오류:", error);
      notify(`삭제 실패: ${error.message}`, "err");
      return;
    }
    if (!deletedRows || deletedRows.length === 0) {
      notify("삭제되지 않았습니다. Supabase 삭제 권한(RLS)을 확인해주세요.", "err");
      return;
    }

    notify("영구삭제 완료", "ok");
    loadTrash();

    const { data } = await supabase
      .from("items")
      .select("*")
      .eq("deleted", false);

    saveItems(data || []);
  };

  /* ---------- 선택 복원 ---------- */
  const restoreSelected = async () => {
    if (selectedCodes.length === 0) {
      notify("복원할 자재를 먼저 선택해주세요.", "err");
      return;
    }
    if (!window.confirm(`선택한 ${selectedCodes.length}개 자재를 복원하시겠습니까?`)) return;

    const { error } = await supabase
      .from("items")
      .update({ deleted: false, deleted_at: null })
      .in("code", selectedCodes);

    if (error) {
      notify("선택 복원 실패", "err");
      return;
    }

    notify(`${selectedCodes.length}개 자재가 복원되었습니다.`, "ok");
    loadTrash();

    const { data } = await supabase
      .from("items")
      .select("*")
      .eq("deleted", false);

    saveItems(data || []);
  };

  /* ---------- 선택 삭제 (영구삭제) ---------- */
  const deleteSelectedForever = async () => {
    if (selectedCodes.length === 0) {
      notify("영구삭제할 자재를 먼저 선택해주세요.", "err");
      return;
    }
    if (!window.confirm(`선택한 ${selectedCodes.length}개 자재를 영구삭제하시겠습니까?\n이 작업은 되돌릴 수 없습니다.`)) return;

     const { data: deletedRows, error } = await supabase
      .from("items")
      .delete()
      .in("code", selectedCodes)
      .select();

    if (error) {
      console.error("선택 영구삭제 오류:", error);
      notify(`선택 영구삭제 실패: ${error.message}`, "err");
      return;
    }
    if (!deletedRows || deletedRows.length === 0) {
      notify("삭제되지 않았습니다. Supabase 삭제 권한(RLS)을 확인해주세요.", "err");
      return;
    }

    notify(`${selectedCodes.length}개 자재가 영구삭제되었습니다.`, "ok");
    loadTrash();

    const { data } = await supabase
      .from("items")
      .select("*")
      .eq("deleted", false);

    saveItems(data || []);
  };

  return (
    <div style={{ padding: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
        <h2 style={{ margin: 0 }}>🗑 삭제 복원</h2>
        {trashItems.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 12.5, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>
              {selectedCodes.length}개 선택됨
            </span>
            <Btn
              onClick={restoreSelected}
              variant="subtle"
              disabled={selectedCodes.length === 0}
            >
              선택 복원
            </Btn>
            <Btn
              onClick={deleteSelectedForever}
              variant="danger"
              disabled={selectedCodes.length === 0}
            >
              <Trash2 size={15} />선택 영구삭제
            </Btn>
          </div>
        )}
      </div>

      {trashItems.length === 0 ? (
        <div style={{ opacity: 0.6 }}>휴지통이 비어 있습니다.</div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 36 }}>
                <input
                  type="checkbox"
                  checked={trashItems.length > 0 && selectedCodes.length === trashItems.length}
                  onChange={toggleSelectAll}
                  title="전체 선택"
                />
              </th>
              <th>코드</th>
              <th>품명</th>
              <th>삭제일</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {trashItems.map(item => (
              <tr key={item.code}>
                <td>
                  <input
                    type="checkbox"
                    checked={selectedCodes.includes(item.code)}
                    onChange={() => toggleSelect(item.code)}
                  />
                </td>
                <td>{item.code}</td>
                <td>{item.name}</td>
                <td>
                  {item.deleted_at ? new Date(item.deleted_at).toLocaleString() : ""}
                </td>
                <td>
                  <Btn onClick={() => restoreItem(item.code)}>복원</Btn>
                  <Btn variant="danger" onClick={() => deleteForever(item.code)} style={{ marginLeft: 8 }}>영구삭제</Btn>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
/* ---------------- 호선 불출 관리 (관리자 전용) ---------------- */
// 미구분(예전 기록)은 추가건으로 처리
const getIssueKind = (t) => (getOutKind(t) === "정발주" ? "정발주" : "추가건");
function ShipSearchSelect({ value, onChange, options, width = 200 }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value || "");
  const [typing, setTyping] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => { setDraft(value || ""); setTyping(false); }, [value]);

  useEffect(() => {
    const handleOutside = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
        setTyping(false);
        setDraft(value || "");
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [value]);

  const filtered = useMemo(() => {
    const q = typing ? draft.toLowerCase().trim() : "";
    return (options || []).filter((o) => !q || String(o).toLowerCase().includes(q));
  }, [options, draft, typing]);

  const pick = (o) => { onChange(o); setDraft(o); setTyping(false); setOpen(false); };

  return (
    <div ref={wrapRef} style={{ position: "relative", width }}>
      <input
        style={{ ...inputStyle, paddingRight: 28 }}
        value={draft}
        placeholder="호선 검색 / 선택"
        onFocus={(e) => { setOpen(true); e.target.select(); }}
        onChange={(e) => { setDraft(e.target.value); setTyping(true); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && filtered.length >= 1) { e.preventDefault(); pick(filtered[0]); }
        }}
        autoComplete="off"
      />
      <span style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", pointerEvents: "none", color: "#7F97AC", fontSize: 10 }}>▼</span>
      {open && (
        <div style={{
          position: "absolute", top: "100%", left: 0, right: 0, zIndex: 100,
          background: "#0F2233", border: "1px solid #274460", borderRadius: 8,
          marginTop: 4, boxShadow: "0 8px 24px rgba(0,0,0,0.5)", maxHeight: 260, overflowY: "auto",
        }}>
          {filtered.length > 0 ? filtered.map((o) => (
            <div
              key={o}
              onMouseDown={(e) => { e.preventDefault(); pick(o); }}
              style={{
                padding: "10px 12px", cursor: "pointer", fontSize: 13, color: "#E7EEF5",
                borderBottom: "1px solid #16293C", background: o === value ? "#1E3A5F" : "transparent",
              }}
            >
              {o}
            </div>
          )) : (
            <div style={{ padding: "10px 12px", fontSize: 12, color: "#5E86A3" }}>일치하는 호선이 없습니다.</div>
          )}
        </div>
      )}
    </div>
  );
}
/* ---------------- 호선 불출관리: 작은 불출 팝업 ---------------- */
function ShipIssueQuickOutModal({
  target, items, ship, defaultProject, projectOptions, workerOptions,
  notify, reloadItems, reloadTxs, onClose, onDone,
}) {
  const master = (items || []).find(
    (i) => String(i.code).trim().toUpperCase() === String(target.code).trim().toUpperCase()
  );
  const { history, addToHistory } = useOutLocalHistory();
  const [project, setProject] = useState(defaultProject || "");
  const [qty, setQty] = useState("");
  const [worker, setWorker] = useState(history.worker[0] || "");
  const [submitting, setSubmitting] = useState(false);

  const projectList = (projectOptions || []).filter((p) => p !== "전체");
  const remain = target.order === null ? null : target.order - target.plan - target.extra;

  if (!master) return null;

  const submit = async (outKind) => {
    if (submitting) return;
    const qtyNum = Number(qty);
    if (!qtyNum || qtyNum <= 0) { notify("불출 수량을 입력해주세요.", "err"); return; }
    if (qtyNum > Number(master.stock)) { notify("현재고보다 많은 수량은 출고할 수 없습니다.", "err"); return; }
    if (!String(project).trim()) { notify("프로젝트를 선택해주세요.", "err"); return; }
    if (!String(worker).trim()) { notify("불출자를 선택해주세요.", "err"); return; }

    const msg =
      `다음 내용으로 출고하시겠습니까?\n\n` +
      `구분: ${outKind}\n자재: ${master.name}\n수량: ${qtyNum}${master.unit}\n` +
      `호선: ${ship}\n프로젝트: ${project}\n불출자: ${worker}`;
    if (!window.confirm(msg)) return;

    setSubmitting(true);
    try {
      const tx = {
        id: uid("OUT"),
        type: "out",
        itemCode: master.code,
        itemName: master.name,
        unit: master.unit,
        qty: qtyNum,
        shipNo: ship,
        project: project,
        worker: worker,
        reason: `${OUT_KIND_MARKER}${outKind}`,
        at: nowStr(),
        deleted: false,
      };
      await applyStockTransactionsAtomic([{ code: master.code, delta: -qtyNum, tx }]);
      try {
        await reloadItems?.();
        await reloadTxs?.();
      } catch (e) {
        console.error("출고 후 새로고침 실패:", e);
      }
      rememberMyOutTxId(tx.id);
      addToHistory("worker", worker);
      addToHistory("project", project);
      addToHistory("ship", ship);
      notify(`${master.name} ${qtyNum}${master.unit} ${outKind} 출고 완료 · 잔여 ${Number(master.stock) - qtyNum}${master.unit}`, "ok");
      onDone?.();
    } catch (e) {
      console.error(e);
      notify(`출고 실패: ${e?.message || e}`, "err");
    } finally {
      setSubmitting(false);
    }
  };

  const ready = !submitting && Number(qty) > 0 && !!String(project).trim() && !!String(worker).trim();

  return (
    <div
      onClick={onClose}
      className="app-modal-overlay"
      style={{
        position: "fixed", inset: 0, background: "rgba(6,14,22,0.72)",
        display: "flex", alignItems: "center", justifyContent: "center", zIndex: 400, padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%", maxWidth: 400, background: "#0F2233",
          border: "1px solid #F5A62355", borderRadius: 14, padding: 20,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#F5A623", fontWeight: 700, fontSize: 15 }}>
            <ArrowUpFromLine size={18} /> 불출 · {ship}
          </div>
          <button type="button" onClick={onClose} style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4 }}>
            <X size={18} />
          </button>
        </div>

        <div style={{ background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8, padding: "10px 12px", marginBottom: 14 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: "#38BDF8", wordBreak: "break-word" }}>{master.name}</div>
          <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 2, wordBreak: "break-all" }}>
            {master.code}{master.spec ? ` · ${master.spec}` : ""}
          </div>
          <div style={{ display: "flex", gap: 14, marginTop: 8, fontSize: 12, fontFamily: "IBM Plex Mono", flexWrap: "wrap" }}>
            <span style={{ color: "#9FB4C7" }}>현재고 <b style={{ color: Number(master.stock) > 0 ? "#35D08C" : "#EF5350" }}>{master.stock} {master.unit}</b></span>
            {remain !== null && (
              <span style={{ color: "#9FB4C7" }}>
                정발주 지급가능 <b style={{ color: remain < 0 ? "#EF5350" : "#A78BFA" }}>{remain} {master.unit}</b>
              </span>
            )}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
          <Field label="프로젝트">
            <StrictAutocompleteInput value={project} onChange={setProject} options={projectList} placeholder="프로젝트 검색 후 선택" />
          </Field>
          <Field label={`불출수량 (${master.unit})`}>
            <input
              style={{ ...inputStyle, fontWeight: "bold", color: "#F5A623" }}
              type="number" min="1" max={master.stock} value={qty} autoFocus
              onChange={(e) => setQty(e.target.value)} placeholder="수량 입력"
            />
          </Field>
          <Field label="불출자">
            <StrictAutocompleteInput value={worker} onChange={setWorker} options={workerOptions || []} placeholder="불출자 검색 후 선택" />
          </Field>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <Btn
            onClick={() => submit("정발주")}
            disabled={!ready}
            style={{ flex: 1, background: ready ? "#F5A623" : "#1F3B54", color: ready ? "#0A1622" : "#5E86A3", fontWeight: "bold" }}
          >
            {submitting ? "처리 중..." : "정발주 출고"}
          </Btn>
          <Btn
            onClick={() => submit("추가건")}
            disabled={!ready}
            style={{ flex: 1, background: ready ? "#38BDF8" : "#1F3B54", border: `1px solid ${ready ? "#38BDF8" : "#1F3B54"}`, color: ready ? "#0A1622" : "#5E86A3", fontWeight: "bold" }}
          >
            {submitting ? "처리 중..." : "추가건 출고"}
          </Btn>
        </div>
      </div>
    </div>
  );
}
/* ---------------- 호선 불출관리: 작은 반납 팝업 ---------------- */
function ShipIssueQuickReturnModal({
  target, items, ship, defaultProject, projectOptions, workerOptions,
  notify, reloadItems, reloadTxs, onClose, onDone,
}) {
  const master = (items || []).find(
    (i) => String(i.code).trim().toUpperCase() === String(target.code).trim().toUpperCase()
  );
  const { history, addToHistory } = useOutLocalHistory();
  const [project, setProject] = useState(defaultProject || "");
  const [qty, setQty] = useState("");
  const [worker, setWorker] = useState(history.worker[0] || "");
  const [reason, setReason] = useState(RETURN_REASONS[0]);
  const [submitting, setSubmitting] = useState(false);

  const projectList = (projectOptions || []).filter((p) => p !== "전체");
  const maxQty = Number(target.total) || 0; // 현재까지 순불출 수량

  if (!master) return null;

  const ready = !submitting && Number(qty) > 0 && !!String(worker).trim() && !!String(project).trim();

  const submit = async () => {
    if (submitting) return;
    const qtyNum = Number(qty);
    if (!qtyNum || qtyNum <= 0) { notify("반납 수량을 입력해주세요.", "err"); return; }
    if (qtyNum > maxQty) { notify(`불출된 수량(${maxQty}${master.unit})보다 많이 반납할 수 없습니다.`, "err"); return; }
    if (!String(project).trim()) { notify("프로젝트를 선택해주세요.", "err"); return; }
    if (!String(worker).trim()) { notify("반납자를 선택해주세요.", "err"); return; }

    const msg =
      `다음 내용으로 반납하시겠습니까?\n\n` +
      `자재: ${master.name}\n수량: ${qtyNum}${master.unit}\n` +
      `호선: ${ship}\n프로젝트: ${project || "-"}\n사유: ${reason}\n반납자: ${worker}`;
    if (!window.confirm(msg)) return;

    setSubmitting(true);
    try {
      const tx = {
        id: uid("RET"),
        type: "return",
        itemCode: master.code,
        itemName: master.name,
        unit: master.unit,
        qty: qtyNum,
        shipNo: ship,
        project: project || "",
        reason,
        worker: String(worker).trim(),
        note: "",
        linkedOutTxId: null,
        at: nowStr(),
        deleted: false,
      };
      await applyStockTransactionsAtomic([{ code: master.code, delta: qtyNum, tx }]);
      try {
        await reloadItems?.();
        await reloadTxs?.();
      } catch (e) {
        console.error("반납 후 새로고침 실패:", e);
      }
      addToHistory("worker", worker);
      addToHistory("project", project);
      addToHistory("ship", ship);
      notify(`${master.name} ${qtyNum}${master.unit} 반납 완료 · 재고 반영`, "ok");
      onDone?.();
    } catch (e) {
      console.error(e);
      notify(`반납 실패: ${e?.message || e}`, "err");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="app-modal-overlay"
      style={{
        position: "fixed", inset: 0, background: "rgba(6,14,22,0.72)",
        display: "flex", alignItems: "center", justifyContent: "center", zIndex: 400, padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ width: "100%", maxWidth: 400, background: "#0F2233", border: "1px solid #22D3EE55", borderRadius: 14, padding: 20 }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#22D3EE", fontWeight: 700, fontSize: 15 }}>
            <RotateCcw size={18} /> 반납 · {ship}
          </div>
          <button type="button" onClick={onClose} style={{ background: "none", border: "none", color: "#7F97AC", cursor: "pointer", padding: 4 }}>
            <X size={18} />
          </button>
        </div>

        <div style={{ background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8, padding: "10px 12px", marginBottom: 14 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: "#38BDF8", wordBreak: "break-word" }}>{master.name}</div>
          <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 2, wordBreak: "break-all" }}>
            {master.code}{master.spec ? ` · ${master.spec}` : ""}
          </div>
          <div style={{ display: "flex", gap: 14, marginTop: 8, fontSize: 12, fontFamily: "IBM Plex Mono", flexWrap: "wrap" }}>
            <span style={{ color: "#9FB4C7" }}>현재고 <b style={{ color: "#35D08C" }}>{master.stock} {master.unit}</b></span>
            <span style={{ color: "#9FB4C7" }}>반납 가능 <b style={{ color: "#22D3EE" }}>{maxQty} {master.unit}</b></span>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
          <Field label="프로젝트">
            <StrictAutocompleteInput value={project} onChange={setProject} options={projectList} placeholder="프로젝트 검색 후 선택" />
          </Field>
          <div className="out-field-grid">
            <Field label={`반납수량 (${master.unit})`}>
              <input
                style={{ ...inputStyle, fontWeight: "bold", color: "#22D3EE" }}
                type="number" min="1" max={maxQty} value={qty} autoFocus
                onChange={(e) => setQty(e.target.value)} placeholder="수량 입력"
              />
            </Field>
            <Field label="반납 사유">
              <Select value={reason} onChange={(e) => setReason(e.target.value)} options={RETURN_REASONS} />
            </Field>
          </div>
          <Field label="반납자">
            <StrictAutocompleteInput value={worker} onChange={setWorker} options={workerOptions || []} placeholder="반납자 검색 후 선택" />
          </Field>
        </div>

        <Btn
          onClick={submit}
          disabled={!ready}
          style={{
            width: "100%", fontWeight: "bold",
            background: ready ? "#22D3EE" : "#1F3B54",
            border: `1px solid ${ready ? "#22D3EE" : "#1F3B54"}`,
            color: ready ? "#0A1622" : "#5E86A3",
          }}
        >
          <RotateCcw size={16} />{submitting ? "처리 중..." : "반납 확정"}
        </Btn>
      </div>
    </div>
  );
}
function ShipIssueAdminView({
  txs = [],
  loadCumulativeOutTxs,
  items = [],
  notify,
  shipOptions = [],
  projectList = [],
  workerOptions = [],
  reloadItems,
  reloadTxs,
  onOpenOut,
  onOpenReturn,
}) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [ship, setShip] = useState("");
  const [kindFilter, setKindFilter] = useState("all"); // all | 정발주 | 추가건 | 미구분 | 미불출 | 목록외
  const [project, setProject] = useState("전체");
  const [search, setSearch] = useState("");
  const [openCode, setOpenCode] = useState(null);
  const [adminMap, setAdminMap] = useState({});
  const [noteDrafts, setNoteDrafts] = useState({});
  const [recvDrafts, setRecvDrafts] = useState({});
  const [cntDrafts, setCntDrafts] = useState({});
  const [cntOpen, setCntOpen] = useState({});
  const [unregFilter, setUnregFilter] = useState("all");
  // 미등록 자재 별도 관리창 기본: 접힘
  const [unregisteredOpen, setUnregisteredOpen] = useState(false);
  const planFileRef = useRef(null);
  const [issueTarget, setIssueTarget] = useState(null);
  const [returnTarget, setReturnTarget] = useState(null);
  

  // 폴링으로 함수 주소가 계속 바뀌어도 반복 조회되지 않도록 ref 사용
  const loadRef = useRef(loadCumulativeOutTxs);
  loadRef.current = loadCumulativeOutTxs;

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const data = await loadRef.current(); // 휴지통으로 간 7일 경과 기록 포함, 원복건 제외
      setRows(Array.isArray(data) ? data : []);
      if (supabase) {
        const { data: adm, error } = await supabase
  .from("ship_issue_admin")
  .select("key, value")
  .not("key", "like", "pnl:%")
  .not("key", "like", "prog:%")
  .not("key", "like", "progfolder:%")
  .not("key", "like", "stockedit:%")
  .not("key", "like", "order:%");
        if (error) {
          console.warn("ship_issue_admin 조회 실패:", error);
        } else {
          const m = {};
          (adm || []).forEach((r) => { m[r.key] = r.value; });
          setAdminMap(m);
        }
      }
    } catch (e) {
      console.error(e);
      notify("호선 불출 기록을 불러오지 못했습니다.", "err");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => { loadAll(); }, [loadAll]);

  // 출고 기록 + 반납 기록을 합친 목록
  const combinedRows = useMemo(() => {
    const ids = new Set(rows.map((t) => t.id));
    const returns = (txs || []).filter(
      (t) => t.type === "return" && t.deleted !== true && !ids.has(t.id)
    );
    return [...rows, ...returns];
  }, [rows, txs]);

  const saveAdmin = async (key, value) => {
    setAdminMap((p) => {
      const n = { ...p };
      if (value) n[key] = value; else delete n[key];
      return n;
    });
    if (!supabase) return;
    try {
      if (value) {
        const { error } = await supabase
          .from("ship_issue_admin")
          .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
        if (error) throw error;
      } else {
        const { error } = await supabase.from("ship_issue_admin").delete().eq("key", key);
        if (error) throw error;
      }
    } catch (e) {
      console.error(e);
      notify("저장 실패: ship_issue_admin 테이블을 확인해주세요.", "err");
    }
  };

  // 호선 목록: 불출설정에 등록된 호선 + 불출 기록이 있는 호선 + 발주목록을 올린 호선
  const ships = useMemo(() => {
    const set = new Set();
    const add = (v) => {
      const s = String(v || "").trim();
      if (s && s !== "미입력" && s !== "소모자재") set.add(s);
    };
    (shipOptions || []).forEach(add);
    combinedRows.forEach((t) => add(t.shipNo));
    Object.keys(adminMap).forEach((k) => { if (k.startsWith("plan:")) add(k.slice(5).split("::")[0]); });
    return Array.from(set).sort((a, b) => b.localeCompare(a, "ko", { numeric: true }));
  }, [combinedRows, adminMap, shipOptions]);

  // 처음엔 호선을 비워 둠 (선택한 호선이 목록에서 사라졌을 때만 비움)
  useEffect(() => {
    if (!ship || ships.includes(ship)) return;
    setShip("");
  }, [ships, ship]);

  const shipAllTxs = useMemo(
    () => (ship ? combinedRows.filter((t) => String(t.shipNo || "").trim() === ship) : []),
    [combinedRows, ship]
  );

  // 프로젝트 목록: 불출설정 등록 프로젝트 + 이 호선에서 불출된 프로젝트 + 발주목록을 올린 프로젝트
  const projectOptions = useMemo(() => {
    const set = new Set();
    const add = (v) => {
      const p = String(v || "").trim();
      if (p && p !== "미입력") set.add(p);
    };
    (projectList || []).forEach(add);
    shipAllTxs.forEach((t) => add(t.project));
    const prefix = `plan:${ship}::`;
    Object.keys(adminMap).forEach((k) => { if (k.startsWith(prefix)) add(k.slice(prefix.length)); });
    return ["전체", ...Array.from(set).sort((a, b) => a.localeCompare(b, "ko"))];
  }, [shipAllTxs, projectList, adminMap, ship]);

  useEffect(() => {
    if (!projectOptions.includes(project)) setProject("전체");
  }, [projectOptions, project]);

  const shipTxs = useMemo(
    () => (project === "전체"
      ? shipAllTxs
      : shipAllTxs.filter((t) => String(t.project || "").trim() === project)),
    [shipAllTxs, project]
  );

  /* ---------- 발주목록 (엑셀로 불러와 호선별로 저장) ---------- */
  // 발주목록 저장 위치: 프로젝트를 고르면 '호선+프로젝트', 전체면 '호선 단위'
  const planKey = project === "전체" ? `plan:${ship}` : `plan:${ship}::${project}`;
  const planLabel = project === "전체" ? ship : `${ship} / ${project}`;

  const plan = useMemo(() => {
    const parsePlan = (v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };

    if (project !== "전체") return parsePlan(adminMap[`plan:${ship}::${project}`]);

    // 전체: 호선 단위로 올린 목록이 있으면 그것을, 없으면 프로젝트별 목록을 합산해서 표시
    const whole = parsePlan(adminMap[`plan:${ship}`]);
    if (whole) return whole;

    const prefix = `plan:${ship}::`;
    const merged = {};
    let at = "";
    let count = 0;
    Object.keys(adminMap).forEach((k) => {
      if (!k.startsWith(prefix)) return;
      const p = parsePlan(adminMap[k]);
      if (!p) return;
      count += 1;
      if (String(p.at || "") > at) at = String(p.at || "");
      (p.items || []).forEach((it) => {
        const key = String(it.code || "").trim().toUpperCase();
        if (!merged[key]) merged[key] = { ...it, qty: 0 };
        merged[key].qty += Number(it.qty) || 0;
      });
    });
    return count ? { items: Object.values(merged), at, file: `프로젝트별 ${count}개 합산` } : null;
  }, [adminMap, ship, project]);
  const planItems = plan?.items || [];
    // 지금까지 불러온 발주목록 전체 (최근에 불러온 순서)
  const savedPlans = useMemo(() => {
    const list = [];
    Object.keys(adminMap).forEach((k) => {
      if (!k.startsWith("plan:")) return;
      const body = k.slice(5);
      const idx = body.indexOf("::");
      const s = idx >= 0 ? body.slice(0, idx) : body;
      const p = idx >= 0 ? body.slice(idx + 2) : "전체";
      let count = 0;
      let at = "";
      try {
        const v = JSON.parse(adminMap[k]);
        count = (v.items || []).length;
        at = String(v.at || "");
      } catch { /* 깨진 데이터는 건너뜀 */ }
      if (count > 0) list.push({ key: k, ship: s, project: p, count, at });
    });
    return list.sort((a, b) => b.at.localeCompare(a.at));
  }, [adminMap]);

  const goToPlan = (sp) => {
    setShip(sp.ship);
    setProject(sp.project);
    setOpenCode(null);
    setKindFilter("all");
    setSearch("");
  };

  useEffect(() => {
    if (!planItems.length && (kindFilter === "미불출" || kindFilter === "목록외")) setKindFilter("all");
  }, [planItems.length, kindFilter]);

  const importPlanFile = (e) => {
    const input = e.target;
    const file = input.files && input.files[0];
    if (!file) return;
    if (!ship) { notify("먼저 호선을 선택해주세요.", "err"); input.value = ""; return; }
    if (!window.XLSX) {
      notify("엑셀 처리 기능을 불러오지 못했습니다. 새로고침 후 다시 시도해주세요.", "err");
      input.value = "";
      return;
    }

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const wb = window.XLSX.read(new Uint8Array(evt.target.result), { type: "array" });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const data = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false, blankrows: false });

        const norm = (v) => String(v ?? "").replace(/[\s\u00A0\/\-_]/g, "").toLowerCase();
        const alias = {
          code: ["품목코드", "자재코드", "코드", "code"],
          name: ["품명", "품목명", "품명목", "자재명", "name"],
          spec: ["규격", "규격/사양", "사양", "spec"],
          qty: ["수량", "발주수량", "qty"],
        };

        // 위쪽 10줄 안에서 헤더 줄 찾기
        let headerIdx = -1;
        let col = {};
        for (let r = 0; r < Math.min(data.length, 10); r++) {
          const c = {};
          (data[r] || []).forEach((h, i) => {
            const n = norm(h);
            Object.keys(alias).forEach((f) => {
              if (c[f] === undefined && alias[f].map(norm).includes(n)) c[f] = i;
            });
          });
          if (c.code !== undefined && c.qty !== undefined) { headerIdx = r; col = c; break; }
        }
        if (headerIdx < 0) {
          notify("헤더를 찾지 못했습니다. '품목 코드'와 '수량' 열이 필요합니다.", "err");
          return;
        }

        const merged = {};
        data.slice(headerIdx + 1).forEach((row) => {
          const code = String(row[col.code] ?? "").trim();
          if (!code) return;
          const qty = Number(String(row[col.qty] ?? "").replace(/,/g, "")) || 0;
          const key = code.toUpperCase();
          if (!merged[key]) {
            merged[key] = {
              code,
              name: col.name !== undefined ? String(row[col.name] ?? "").trim() : "",
              spec: col.spec !== undefined ? String(row[col.spec] ?? "").trim() : "",
              qty: 0,
            };
          }
          merged[key].qty += qty; // 같은 코드가 여러 줄이면 수량 합산
        });

        const itemsArr = Object.values(merged);
        if (itemsArr.length === 0) {
          notify("엑셀에서 발주 자재를 찾지 못했습니다.", "err");
          return;
        }
        if (planItems.length > 0 && !window.confirm(
          `[${ship}] 기존 발주목록(${planItems.length}종)을 지우고\n새 파일(${itemsArr.length}종)로 교체할까요?`
        )) return;

        saveAdmin(planKey, JSON.stringify({ items: itemsArr, at: nowStr(), file: file.name }));
        notify(
          `[${planLabel}] 발주목록 ${itemsArr.length}종을 불러왔습니다.`, "ok"
        );
      } catch (err) {
        console.error("발주목록 불러오기 오류:", err);
        notify("엑셀 파일을 처리하는 중 오류가 발생했습니다.", "err");
      } finally {
        input.value = "";
      }
    };
    reader.readAsArrayBuffer(file);
  };

    const clearPlan = () => {
    if (!window.confirm(`[${planLabel}] 발주목록을 삭제할까요?\n(불출 기록과 사유 메모는 그대로 남습니다)`)) return;
    saveAdmin(planKey, "");
    notify("발주목록이 삭제되었습니다.", "info");
  };

  /* ---------- 자재별 집계 (발주목록 + 불출 기록 합치기) ---------- */
    const masterCodeSet = useMemo(
    () => new Set((items || []).map((i) => String(i.code || "").trim().toUpperCase())),
    [items]
  );
  const isUnregistered = (code) => !masterCodeSet.has(String(code || "").trim().toUpperCase());
  const allRows = useMemo(() => {
    const normCode = (c) => String(c || "").trim().toUpperCase();
    const map = {};
    const planMap = {};
    planItems.forEach((p) => { planMap[normCode(p.code)] = p; });

    // 발주목록 자재는 아직 불출 전이어도 0으로 미리 표시
    planItems.forEach((p) => {
      map[normCode(p.code)] = {
        code: p.code, name: p.name || p.code, spec: p.spec || "", unit: "EA",
        order: Number(p.qty) || 0, hasPlan: true,
        plan: 0, extra: 0, returned: 0, etc: 0, total: 0, lastAt: "", txs: [],
      };
    });

    shipTxs.forEach((t) => {
  const k = normCode(t.itemCode);

  if (!map[k]) {
    const pp = planMap[k];

    map[k] = {
      code: t.itemCode,
      name: t.itemName,
      spec: pp?.spec || "",
      unit: t.unit || "EA",
      order: pp ? (Number(pp.qty) || 0) : null,
      hasPlan: !!pp,
      plan: 0,
      extra: 0,
      returned: 0,
      etc: 0,
      total: 0,
      lastAt: "",
      txs: [],
    };
  }

  const m = map[k];

  if (t.unit) m.unit = t.unit;
  if ((!m.name || m.name === m.code) && t.itemName) {
    m.name = t.itemName;
  }

  const q = Number(t.qty) || 0;

  // 출고만 정발주/추가건으로 집계
  if (t.type === "out") {
    const kind = getIssueKind(t);

    if (kind === "정발주") {
      m.plan += q;
    } else {
      m.extra += q;
    }

    m.total += q;
  }

  // 반납은 실제 불출 합계에서 차감
  if (t.type === "return") {
    m.returned += q;
    m.total = Math.max(0, m.total - q);
  }

  if (String(t.at) > m.lastAt) {
    m.lastAt = String(t.at);
  }

  // 상세 이력에는 출고 + 반납 모두 유지
  m.txs.push(t);
});

    return Object.values(map).map((m) => ({
      ...m,
      txs: [...m.txs].sort((a, b) => String(b.at).localeCompare(String(a.at))),
    }));
  }, [planItems, shipTxs, project]);

  // 자재마스터에 등록된 자재만 (전체/정발주/추가건 목록에 사용)
  const registeredRows = useMemo(
    () => allRows.filter((m) => !isUnregistered(m.code)),
    [allRows, masterCodeSet]
  );

  // 미등록 자재만 (아래 별도 칸에 사용)
  const unregisteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows
      .filter((m) => isUnregistered(m.code))
      .filter((m) => !q || [m.name, m.code, m.spec].some((v) => String(v || "").toLowerCase().includes(q)))
      .sort((a, b) => String(a.code).localeCompare(String(b.code)));
  }, [allRows, search, masterCodeSet]);

  const planSummary = useMemo(() => ({
    notIssued: registeredRows.filter((m) => m.hasPlan && m.total === 0).length,
    outOfList: planItems.length > 0 ? registeredRows.filter((m) => !m.hasPlan).length : 0,
    unregistered: allRows.filter((m) => isUnregistered(m.code)).length,
  }), [registeredRows, allRows, planItems.length, masterCodeSet]);

  // 미등록 자재가 하나도 없으면 '미등록' 필터를 자동으로 '전체'로 되돌립니다
  useEffect(() => {
    if (kindFilter === "미등록" && planSummary.unregistered === 0) setKindFilter("all");
  }, [kindFilter, planSummary.unregistered]);

  // 입고수량 수기 저장 (호선 + 프로젝트별로 따로 저장)
  const recvKeyOf = (code) => `recv:${ship}${project === "전체" ? "" : `::${project}`}:${code}`;
    /* ---- 미등록 자재 수량 카운트 (추가할 때마다 1줄씩 저장) ---- */
  const cntPrefixOf = (code) => `cnt:${ship}${project === "전체" ? "" : `::${project}`}:${code}:`;

  const cntEntriesOf = (code) => {
    const prefix = cntPrefixOf(code);
    const list = [];
    Object.keys(adminMap).forEach((k) => {
      if (!k.startsWith(prefix)) return;
      try {
        const v = JSON.parse(adminMap[k]);
        list.push({ key: k, qty: Number(v.qty) || 0, at: String(v.at || "") });
      } catch { /* 깨진 기록은 건너뜀 */ }
    });
    return list.sort((a, b) => b.at.localeCompare(a.at)); // 최근 추가가 위로
  };

  const addCount = (code) => {
    const raw = String(cntDrafts[code] ?? "").trim();
    const q = Number(raw);
    if (!raw || Number.isNaN(q) || q <= 0) {
      notify("추가할 수량을 1 이상의 숫자로 입력해주세요.", "err");
      return;
    }
    saveAdmin(`${cntPrefixOf(code)}${uid("CNT")}`, JSON.stringify({ qty: q, at: nowStr() }));
    setCntDrafts((p) => ({ ...p, [code]: "" }));
    setCntOpen((p) => ({ ...p, [code]: true }));
    notify(`${q} 추가했습니다.`, "ok");
  };

  const removeCount = (entry) => {
    if (!window.confirm(`${entry.at} 에 추가한 ${entry.qty} 기록을 삭제할까요?`)) return;
    saveAdmin(entry.key, "");
    notify("기록이 삭제되었습니다.", "info");
  };
  
  /* ---- 미등록 자재 필터 (불출 미완료 / 완료 / 초과 / 미체크) ---- */
  const unregStatusOf = (m) => {
    const saved = adminMap[recvKeyOf(m.code)];
    const hasRecv = saved !== undefined && saved !== "";
    const entries = cntEntriesOf(m.code);
    if (!hasRecv && entries.length === 0) return "none"; // 미검수
    const total = (hasRecv ? Number(saved) || 0 : 0) + entries.reduce((s, e) => s + e.qty, 0);
    const order = m.order === null ? 0 : m.order;
    if (total > order) return "over";   // 초과
    if (total === order) return "done"; // 검수 완료
    return "remain";                    // 검수 중 (부족)
  };

  const unregCounts = { all: unregisteredRows.length, remain: 0, done: 0, over: 0, none: 0 };
  unregisteredRows.forEach((m) => { unregCounts[unregStatusOf(m)] += 1; });

  const unregShown = unregFilter === "all"
    ? unregisteredRows
    : unregisteredRows.filter((m) => unregStatusOf(m) === unregFilter);
  const commitRecv = (code) => {
    if (!Object.prototype.hasOwnProperty.call(recvDrafts, code)) return;
    const raw = String(recvDrafts[code]).trim();
    if (raw !== "" && (Number.isNaN(Number(raw)) || Number(raw) < 0)) {
      notify("입고수량은 0 이상의 숫자로 입력해주세요.", "err");
      return;
    }
    const key = recvKeyOf(code);
    const next = raw === "" ? "" : String(Number(raw));
    setRecvDrafts((p) => { const n = { ...p }; delete n[code]; return n; });
    if (next !== (adminMap[key] || "")) saveAdmin(key, next);
  };

   const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return registeredRows
      .filter((m) => {
        if (q && !(
          String(m.name).toLowerCase().includes(q) ||
          String(m.code).toLowerCase().includes(q) ||
          String(m.spec).toLowerCase().includes(q)
        )) return false;
        if (kindFilter === "정발주") return m.plan > 0;
        if (kindFilter === "추가건") return m.extra > 0;
        if (kindFilter === "미구분") return m.etc > 0;
        if (kindFilter === "미불출") return m.hasPlan && m.total === 0;
        if (kindFilter === "목록외") return planItems.length > 0 && !m.hasPlan;
        return true;
      })
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }, [registeredRows, search, kindFilter, planItems.length]);
  const stats = useMemo(() => {
  let plan = 0;
  let extra = 0;

  // 반납은 불출 건수에 포함하지 않음
  const issueTxs = shipTxs.filter((t) => t.type === "out");

  issueTxs.forEach((t) => {
    if (isUnregistered(t.itemCode)) return;

    const k = getIssueKind(t);

    if (k === "정발주") {
      plan += 1;
    } else if (k === "추가건") {
      extra += 1;
    }
  });

  const total = issueTxs.filter(
    (t) => !isUnregistered(t.itemCode)
  ).length;

  return {
    total,
    plan,
    extra,
    ratio: total ? Math.round((extra / total) * 100) : 0,
  };
}, [shipTxs, masterCodeSet]);

  const checkedCount = useMemo(
    () => list.filter((m) => adminMap[`check:${ship}:${m.code}`]).length,
    [list, adminMap, ship]
  );

  const toggleCheck = (code) => {
    const key = `check:${ship}:${code}`;
    saveAdmin(key, adminMap[key] ? "" : "1");
  };

  const commitNote = (txId) => {
    const key = `note:${txId}`;
    if (!Object.prototype.hasOwnProperty.call(noteDrafts, txId)) return;
    const next = String(noteDrafts[txId] || "").trim();
    const prev = adminMap[key] || "";
    setNoteDrafts((p) => { const n = { ...p }; delete n[txId]; return n; });
    if (next !== prev) saveAdmin(key, next);
  };

  // 정발주 지급가능 = 발주수량 - 추가건 - 이미 불출한 정발주 (선택한 호선/프로젝트 기준)
  // 정발주 지급가능 = 발주수량 - 실제 순불출량
// 반납된 수량은 실제 순불출량에서 이미 차감되어 자동 반영됨
const remainOf = (m) => (
  m.order === null ? null : m.order - m.total
);

  const exportCSV = () => {
    if (!list.length) { notify("다운로드할 내용이 없습니다.", "err"); return; }
    const head = ["호선", "자재코드", "자재명", "규격", "단위", "발주수량", "정발주", "추가건", "반납", "순불출(반납차감)", "정발주 지급가능", "마지막불출", "정리확인", "추가건 사유", "반납 내역"];
    const lines = list.map((m) => {
      const notes = m.txs
        .filter((t) => t.type !== "return" && getIssueKind(t) !== "정발주")
        .map((t) => adminMap[`note:${t.id}`])
        .filter(Boolean)
        .join(" / ");
      const remain = remainOf(m);
      // 마지막 불출일은 출고 기록 기준 (반납 날짜는 제외)
      const lastOut = (m.txs.find((t) => t.type === "out") || {}).at || "";
      // 반납 내역: 날짜 · 수량 · 반납자 · 사유
      const returnDetail = m.txs
        .filter((t) => t.type === "return")
        .map((t) => `${String(t.at || "").replace("T", " ").slice(0, 16)} ${t.qty}${t.unit || ""} ${t.worker || ""}${t.reason ? ` (${t.reason})` : ""}`.trim())
        .join(" / ");
      return [ship, m.code, m.name, m.spec, m.unit, m.order === null ? "" : m.order,
        m.plan, m.extra, m.returned || 0, m.total, remain === null ? "" : remain, lastOut,
        adminMap[`check:${ship}:${m.code}`] ? "완료" : "", notes, returnDetail]
        .map((v) => `"${csvSafe(v).replace(/"/g, '""')}"`)
        .join(",");
    });
    const blob = new Blob(["\uFEFF" + head.join(",") + "\n" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `MRO_호선불출_${ship}${project !== "전체" ? `_${project.replace(/[\\/:*?"<>|]/g, "_")}` : ""}_${nowStr().split(" ")[0]}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    notify(`[${ship}] 불출 집계가 다운로드되었습니다.`, "ok");
  };

  const chip = (id, label, color) => {
    const on = kindFilter === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => {
  setKindFilter(id);

  if (id === "미등록") {
    setUnregisteredOpen(true);
  } else {
    setUnregisteredOpen(false);
  }
}}
        style={{
          height: 32, padding: "0 14px", borderRadius: 8, fontSize: 12.5, fontWeight: 700, cursor: "pointer",
          fontFamily: "'IBM Plex Mono', monospace", whiteSpace: "nowrap",
          border: `1px solid ${on ? color : "#1F3B54"}`,
          background: on ? `${color}1f` : "#0B1C2C",
          color: on ? color : "#7F97AC",
        }}
      >
        {label}
      </button>
    );
  };

  // 선택한 프로젝트(예: LGSP)에 쓰인 부자재만 모아 '필요수량 작성 양식' 엑셀 만들기
  const exportNeedForm = () => {
    if (project === "전체") {
      notify("프로젝트를 먼저 선택해주세요. (예: LGSP)", "err");
      return;
    }
    if (!window.XLSX) {
      notify("엑셀 기능을 불러오지 못했습니다. 새로고침 후 다시 시도해주세요.", "err");
      return;
    }

    const norm = (c) => String(c || "").trim().toUpperCase();
    const masterMap = {};
    (items || []).forEach((i) => { masterMap[norm(i.code)] = i; });

    const map = {};
    combinedRows.forEach((t) => {
      if (String(t.project || "").trim() !== project) return;
      if (getMaterialType(t.itemCode) !== "sub") return; // 부자재(코드 2-)만
      const k = norm(t.itemCode);
      if (!masterMap[k]) return; // 자재마스터에 없는 자재 제외
      if (!map[k]) map[k] = { code: masterMap[k].code, used: 0, hasOut: false, ships: new Set(), lastAt: "" };
      const q = Number(t.qty) || 0;
      if (t.type === "return") {
        map[k].used -= q;
      } else if (t.type === "out") {
        map[k].used += q;
        map[k].hasOut = true;
        const s = String(t.shipNo || "").trim();
        if (s) map[k].ships.add(s);
        if (String(t.at || "") > map[k].lastAt) map[k].lastAt = String(t.at || "");
      }
    });

    const list = Object.values(map)
      .filter((m) => m.hasOut)
      .sort((a, b) => b.used - a.used);

    if (list.length === 0) {
      notify(`[${project}] 프로젝트에 사용된 부자재 기록이 없습니다.`, "err");
      return;
    }

    const usedHeader = `${project} 누적 사용량`;
    const data = list.map((m, idx) => {
      const it = masterMap[norm(m.code)];
      return {
        "No": idx + 1,
        "자재코드": it.code,
        "품명": it.name,
        "규격": it.spec || "",
        "단위": it.unit || "EA",
        "현재고": Number(it.stock) || 0,
        [usedHeader]: Math.max(0, m.used),
        "사용 호선 수": m.ships.size,
        "마지막 불출일": String(m.lastAt).replace("T", " ").slice(0, 10),
        "필요수량(작성)": "",
        "비고": "",
      };
    });

    const ws = window.XLSX.utils.json_to_sheet(data);
    ws["!cols"] = [
      { wch: 5 }, { wch: 26 }, { wch: 34 }, { wch: 34 }, { wch: 7 }, { wch: 9 },
      { wch: 16 }, { wch: 11 }, { wch: 13 }, { wch: 16 }, { wch: 24 },
    ];
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, `${project} 필요수량`);
    window.XLSX.writeFile(wb, `MRO_${project.replace(/[\\/:*?"<>|]/g, "_")}_부자재_필요수량양식_${nowStr().split(" ")[0]}.xlsx`);
    notify(`[${project}] 부자재 ${list.length}종 양식을 다운로드했습니다.`, "ok");
  };

  const kindColor = (k) => (k === "정발주" ? "#F5A623" : k === "추가건" ? "#38BDF8" : k === "반납" ? "#22D3EE" : "#5E86A3");

  // 잘못 등록한 불출 원복 (재고 복구 + 집계에서 제외)
  const cancelOut = async (t, netTotal) => {
    const qtyNum = Number(t.qty) || 0;
    // 반납 기록이 있어 이 불출을 취소하면 순불출이 마이너스가 되는 경우 막기 (재고 이중 증가 방지)
    if (netTotal !== undefined && netTotal - qtyNum < 0) {
      notify("이 자재는 반납 기록이 있어 지금 불출취소를 하면 재고가 맞지 않습니다. 먼저 해당 반납을 '반납취소' 해주세요.", "err");
      return;
    }
    if (!window.confirm(
      `[${t.itemName}] ${qtyNum}${t.unit} 불출을 취소하시겠습니까?\n\n` +
      `재고가 ${qtyNum}${t.unit} 복구되고,\n` +
      `이 불출 건은 호선 불출 집계에서 제외됩니다.`
    )) return;

    try {
      const marker = `MRO_REVERSED_OUT:${String(t.id)}`;
      const base = String(t.reason || "").trim();
      const nextReason = base.includes(marker) ? base : `${base}${base ? " | " : ""}${marker}`;

      await applyStockTransactionsAtomic([
        { code: t.itemCode, delta: qtyNum, txUpdate: { ...t, reason: nextReason } },
      ]);
      try {
        await reloadItems?.();
        await reloadTxs?.();
      } catch (e) {
        console.error("원복 후 새로고침 실패:", e);
      }
      notify(`불출이 취소되어 재고 ${qtyNum}${t.unit}가 복구되었습니다.`, "info");
      loadAll();
    } catch (e) {
      console.error("불출 원복 오류:", e);
      notify(`불출 취소 실패: ${e?.message || e}`, "err");
    }
  };

  // 잘못 등록한 반납 취소 (재고에서 다시 차감 + 반납 기록 삭제)
  const cancelReturn = async (t) => {
    const master = (items || []).find(
      (i) => String(i.code).trim().toUpperCase() === String(t.itemCode).trim().toUpperCase()
    );
    const curStock = Number(master?.stock) || 0;
    const qtyNum = Number(t.qty) || 0;

    if (curStock < qtyNum) {
      notify(`현재고(${curStock}${t.unit})가 반납수량(${qtyNum}${t.unit})보다 적어 취소할 수 없습니다.`, "err");
      return;
    }
    if (!window.confirm(
      `[${t.itemName}] ${qtyNum}${t.unit} 반납을 취소하시겠습니까?\n\n` +
      `재고가 ${curStock}${t.unit} → ${curStock - qtyNum}${t.unit} 로 다시 차감되고,\n` +
      `이 반납 기록은 삭제됩니다.`
    )) return;

    try {
      await applyStockTransactionsAtomic([{ code: t.itemCode, delta: -qtyNum, txDeleteId: t.id }]);
      try {
        await reloadItems?.();
        await reloadTxs?.();
      } catch (e) {
        console.error("반납취소 후 새로고침 실패:", e);
      }
      notify(`반납이 취소되어 재고 ${qtyNum}${t.unit}가 다시 차감되었습니다.`, "info");
      loadAll();
    } catch (e) {
      console.error("반납 취소 오류:", e);
      notify(`반납 취소 실패: ${e?.message || e}`, "err");
    }
  };

  return (
    <div>
      <Header title="호선 불출 관리" subtitle="호선별 발주목록 대비 정발주·추가건 불출을 집계하고, 추가건 사유와 정리 여부를 관리합니다 (관리자용)" />
      <style>{`
        .si-cards-view { display: none; }
        .si-plan-select { display: none; }
        .si-chip-grid { display: none; }
        @media (max-width: 768px) {
          .si-stats { display: none !important; }
          .si-chips-pc { display: none !important; }
          .si-plan-select { display: block; width: 100%; }
          .si-chip-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; width: 100%; }
        }
        @media (min-width: 769px) {
          .si-pick-row { display: contents; }
        }
        @media (max-width: 768px) {
          .si-table-card { display: none !important; }
          .si-pc-only { display: none !important; }
          .si-cards-view { display: flex; flex-direction: column; gap: 10px; }
          .si-pick-row { display: flex; gap: 8px; width: 100%; }
          .si-pick-row > * { flex: 1 1 0; min-width: 0; width: 100% !important; }
          .si-search { flex: 1 1 100% !important; min-width: 0 !important; }
          .si-stats { grid-template-columns: 1fr 1fr !important; gap: 8px !important; }
          .si-stats > div { padding: 10px 12px !important; }
        }
      `}</style>
      {returnTarget && (
        <ShipIssueQuickReturnModal
          target={returnTarget}
          items={items}
          ship={ship}
          defaultProject={project === "전체" ? "" : project}
          projectOptions={projectOptions}
          workerOptions={workerOptions}
          notify={notify}
          reloadItems={reloadItems}
          reloadTxs={reloadTxs}
          onClose={() => setReturnTarget(null)}
          onDone={() => { setReturnTarget(null); loadAll(); }}
        />
      )}

      <datalist id="issue-reasons">
        <option value="파손" />
        <option value="설계변경" />
        <option value="수량 착오" />
        <option value="공정 추가" />
        <option value="분실" />
      </datalist>

      <input
        ref={planFileRef}
        type="file"
        accept=".xlsx,.xls,.csv"
        style={{ display: "none" }}
        onChange={importPlanFile}
      />
      
      {issueTarget && (
        <ShipIssueQuickOutModal
          target={issueTarget}
          items={items}
          ship={ship}
          defaultProject={project === "전체" ? "" : project}
          projectOptions={projectOptions}
          workerOptions={workerOptions}
          notify={notify}
          reloadItems={reloadItems}
          reloadTxs={reloadTxs}
          onClose={() => setIssueTarget(null)}
          onDone={() => { setIssueTarget(null); loadAll(); }}
        />
      )}

      <Card style={{ padding: 16, marginBottom: 14 }}>
        <div className="si-controls" style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <div className="si-pick-row">
          <ShipSearchSelect
            value={ship}
            onChange={(v) => { setShip(v); setProject("전체"); setOpenCode(null); setKindFilter("all"); }}
            options={ships}
          />
          <select
            value={project}
            onChange={(e) => { setProject(e.target.value); setOpenCode(null); setKindFilter("all"); }}
            aria-label="프로젝트 선택"
            style={{ ...inputStyle, width: 160 }}
          >
            {projectOptions.map((p) => (
              <option key={p} value={p}>{p === "전체" ? "프로젝트 전체" : p}</option>
            ))}
          </select>
         </div>
          {project !== "전체" && planItems.length === 0 && (
            <span style={{ fontSize: 11, color: "#F5A623", fontFamily: "'IBM Plex Mono', monospace" }}>
              이 프로젝트의 발주목록을 불러오면 지급가능 수량이 계산됩니다
            </span>
          )}
          {savedPlans.length > 0 && (
            <select
              className="si-plan-select"
              aria-label="발주목록 바로가기"
              value={savedPlans.find((sp) => sp.ship === ship && sp.project === project)?.key || ""}
              onChange={(e) => {
                const sp = savedPlans.find((x) => x.key === e.target.value);
                if (sp) goToPlan(sp);
              }}
              style={{ ...inputStyle }}
            >
              <option value="">📋 발주목록 바로가기 ({savedPlans.length})</option>
              {savedPlans.map((sp) => (
                <option key={sp.key} value={sp.key}>
                  {sp.ship} / {sp.project === "전체" ? "호선 전체" : sp.project} · {sp.count}종
                </option>
              ))}
            </select>
          )}
          <div className="si-chips-pc" style={{ display: "contents" }}>
          {chip("all", "전체", "#38BDF8")}
          {chip("정발주", "정발주", "#F5A623")}
          {chip("추가건", "추가건", "#38BDF8")}          
          {planItems.length > 0 && chip("미불출", `미불출 (${planSummary.notIssued})`, "#A78BFA")}
          {planItems.length > 0 && chip("목록외", `목록외 (${planSummary.outOfList})`, "#EF5350")}
          {planSummary.unregistered > 0 && chip("미등록", `미등록 (${planSummary.unregistered})`, "#F472B6")}
          </div>

          {/* 모바일 전용: 카드형 필터 (요약 겸용) */}
          <div className="si-chip-grid">
            {[
              { id: "all", label: "전체", value: stats.total, unit: "건", color: "#5EC8FF" },
              { id: "정발주", label: "정발주", value: stats.plan, unit: "건", color: "#F5A623" },
              { id: "추가건", label: "추가건", value: stats.extra, unit: "건", color: "#38BDF8" },
              ...(planItems.length > 0 ? [
                { id: "미불출", label: "미불출", value: planSummary.notIssued, unit: "종", color: "#A78BFA" },
                { id: "목록외", label: "목록외", value: planSummary.outOfList, unit: "종", color: "#EF5350" },
              ] : []),
              ...(planSummary.unregistered > 0 ? [
                { id: "미등록", label: "미등록", value: planSummary.unregistered, unit: "종", color: "#F472B6" },
              ] : []),
            ].map((c) => {
              const on = kindFilter === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setKindFilter(c.id);
                    setUnregisteredOpen(c.id === "미등록");
                  }}
                  style={{
                    padding: "9px 6px", borderRadius: 10, cursor: "pointer", textAlign: "center", minWidth: 0,
                    border: `1px solid ${on ? c.color : "#1F3B54"}`,
                    background: on ? `${c.color}22` : "#0B1C2C",
                    boxShadow: on ? `0 0 12px -6px ${c.color}` : "none",
                  }}
                >
                  <div style={{ fontSize: 10.5, color: on ? c.color : "#7F97AC", fontWeight: 700 }}>{c.label}</div>
                  <div style={{ fontSize: 19, fontWeight: 800, color: on ? c.color : "#E7EEF5", fontFamily: "IBM Plex Mono", marginTop: 2, lineHeight: 1.1 }}>
                    {c.value}
                    <span style={{ fontSize: 10.5, fontWeight: 600, marginLeft: 2, color: "#7F97AC" }}>{c.unit}</span>
                  </div>
                </button>
              );
            })}
          </div>

          <input
            style={{ ...inputStyle, flex: 1, minWidth: 180, height: 38, padding: "4px 12px", fontSize: 13 }}
                       className="si-search"
            placeholder="자재명, 코드, 규격 검색"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="si-pc-only" style={{ display: "contents" }}>
            <Btn variant="subtle" onClick={loadAll} style={{ padding: "9px 14px" }}>↻ 새로고침</Btn>
            <Btn variant="subtle" onClick={exportCSV} style={{ padding: "9px 14px" }}><Download size={14} />엑셀 다운로드</Btn>
            <Btn
              variant="subtle"
              onClick={exportNeedForm}
              disabled={project === "전체"}
              title={project === "전체" ? "프로젝트를 먼저 선택하세요" : `${project} 부자재 필요수량 양식 다운로드`}
              style={{ padding: "9px 14px" }}
            >
              <Download size={14} />{project === "전체" ? "필요수량 양식" : `${project} 필요수량 양식`}
            </Btn>
          </div>
        </div>
        {savedPlans.length > 0 && (
          <div className="si-pc-only" style={{
            display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap",
            marginTop: 12, maxHeight: 96, overflowY: "auto",
          }}>
            <span style={{ fontSize: 11.5, color: "#5E86A3", fontFamily: "'IBM Plex Mono', monospace", flexShrink: 0 }}>
              불러온 발주목록 바로가기
            </span>
            {savedPlans.map((sp) => {
              const active = sp.ship === ship && sp.project === project;
              return (
                <button
                  key={sp.key}
                  type="button"
                  onClick={() => goToPlan(sp)}
                  title={`${sp.at} 불러옴`}
                  style={{
                    display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 10px",
                    borderRadius: 999, cursor: "pointer", fontSize: 11.5, fontWeight: 700, whiteSpace: "nowrap",
                    fontFamily: "'IBM Plex Mono', monospace",
                    border: `1px solid ${active ? "#A78BFA" : "#315775"}`,
                    background: active ? "#A78BFA22" : "transparent",
                    color: active ? "#A78BFA" : "#38BDF8",
                  }}
                >
                  {sp.ship} / {sp.project === "전체" ? "호선 전체" : sp.project}
                  <span style={{ fontSize: 10, fontWeight: 600, color: active ? "#A78BFA" : "#7F97AC" }}>{sp.count}종</span>
                </button>
              );
            })}
          </div>
        )}
        {/* 발주목록 안내 줄 */}
        <div className="si-pc-only" style={{
          display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 12,
          padding: "8px 12px", background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8,
        }}>
          <span style={{ fontSize: 12.5, fontWeight: 700, color: "#A78BFA", fontFamily: "'IBM Plex Mono', monospace" }}>📋 발주목록</span>
          {planItems.length > 0 ? (
            <span style={{ fontSize: 12, color: "#9FB4C7" }}>
              {planItems.length}종 · 미불출 {planSummary.notIssued}종 · 목록외 {planSummary.outOfList}종
              <span style={{ color: "#5E86A3" }}> · {plan?.at} · {plan?.file}</span>
            </span>
          ) : (
            <span style={{ fontSize: 12, color: "#5E86A3" }}>
              [{planLabel || "호선 미선택"}]에 등록된 발주목록이 없습니다. 엑셀(품목 코드 · 품명 · 규격 · 수량)을 불러오세요.
            </span>
          )}
          <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
            <Btn
              variant="subtle"
              onClick={() => planFileRef.current?.click()}
              disabled={!ship}
              style={{ padding: "6px 12px", fontSize: 12 }}
            >
              <Upload size={13} />{adminMap[planKey] ? "발주목록 교체" : (project === "전체" ? "호선 전체 발주목록 불러오기" : `${project} 발주목록 불러오기`)}
            </Btn>
            {adminMap[planKey] && (
              <Btn variant="danger" onClick={clearPlan} style={{ padding: "6px 12px", fontSize: 12 }}>
                <Trash2 size={13} />목록 삭제
              </Btn>
            )}
          </div>
        </div>
      </Card>

      <div className="si-stats" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12, marginBottom: 14 }}>
        <StatCard label="총 불출 건수" value={stats.total} unit="건" icon={ArrowUpFromLine} color="#5EC8FF" />
        <StatCard label="정발주" value={stats.plan} unit="건" icon={Package} color="#F5A623" />
        <StatCard label="추가건" value={stats.extra} unit={`건 (${stats.ratio}%)`} icon={AlertTriangle} color={stats.ratio >= 30 ? "#EF5350" : "#38BDF8"} />
        <StatCard label="정리 확인" value={checkedCount} unit={`/ ${list.length}종`} icon={CheckCircle2} color="#35D08C" />
      </div>

      <Card className={!loading && list.length > 0 ? "si-table-card" : ""} style={{ padding: 8, display: kindFilter === "미등록" ? "none" : undefined }}>
        {loading ? (
          <div style={{ padding: 30, textAlign: "center", color: "#5E86A3", fontFamily: "IBM Plex Mono" }}>불러오는 중...</div>
        ) : list.length === 0 ? (
          <EmptyState icon={ScanLine} text={ship ? "조건에 해당하는 자재가 없습니다. (필터가 '전체'인지 확인해보세요)" : "위에서 호선을 선택하거나, '불러온 발주목록 바로가기'를 눌러주세요."} color="#5E86A3" />
        ) : (
          <div style={{ maxHeight: window.innerWidth <= 768 ? "none" : "calc(100vh - 440px)", minHeight: 240, overflow: "auto" }}>
            <table>
              <thead style={{ position: "sticky", top: 0, background: "#0F2233", zIndex: 1 }}>
                <tr style={{ color: "#5E86A3", fontFamily: "IBM Plex Mono", fontSize: 11.5 }}>
                  <th style={{ width: 54, textAlign: "center" }}>확인</th>
                  <th>자재</th>
                  <th style={{ textAlign: "right" }}>발주수량</th>
                  <th style={{ textAlign: "right" }}>정발주</th>
                  <th style={{ textAlign: "right" }}>추가건</th>
                  <th style={{ textAlign: "right" }}>합계</th>
                  <th style={{ textAlign: "right" }} title="발주수량 − 추가건 − 이미 불출한 정발주 (선택한 호선/프로젝트 기준)">정발주 지급가능</th>
                  <th>마지막 불출</th>
                  <th style={{ width: 70, textAlign: "center" }}>불출</th>
                </tr>
              </thead>
              <tbody>
                {list.map((m) => {
                  const isOpen = openCode === m.code;
                  const checked = !!adminMap[`check:${ship}:${m.code}`];
                  const heavy = m.total > 0 && m.extra / m.total >= 0.3;
                  const remain = remainOf(m);
                  const tot = { plan: m.plan, extra: m.extra };
                  const outOfList = planItems.length > 0 && !m.hasPlan;
                  return (
                    <React.Fragment key={m.code}>
                      <tr
                        onClick={() => setOpenCode(isOpen ? null : m.code)}
                        style={{ cursor: "pointer", opacity: checked ? 0.6 : 1 }}
                      >
                        <td style={{ textAlign: "center" }} onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={checked} onChange={() => toggleCheck(m.code)} />
                        </td>
                        <td>
                          <div style={{ fontWeight: 600, color: "#38BDF8" }}>
                            {isOpen ? "▾ " : "▸ "}{m.name}
                            {isUnregistered(m.code) && (
  <span style={{ marginLeft: 8, fontSize: 10, padding: "1px 6px", borderRadius: 6, color: "#F472B6", background: "#F472B61f", fontFamily: "IBM Plex Mono" }}>미등록</span>
)}
                            {outOfList && (
                              <span style={{ marginLeft: 8, fontSize: 10, padding: "1px 6px", borderRadius: 6, color: "#EF5350", background: "#EF53501f", fontFamily: "IBM Plex Mono" }}>목록외</span>
                            )}
                          </div>
                          <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>
                            {m.code}{m.spec ? ` · ${m.spec}` : ""}
                          </div>
                        </td>
                        <td style={{ textAlign: "right", fontFamily: "IBM Plex Mono", fontWeight: 700, color: "#E7EEF5" }}>
                          {m.order === null ? <span style={{ color: "#3E5975" }}>-</span> : `${m.order} ${m.unit}`}
                        </td>
                        <td style={{ textAlign: "right", fontFamily: "IBM Plex Mono", color: "#F5A623", fontWeight: 700 }}>{m.plan} {m.unit}</td>
                        <td style={{ textAlign: "right", fontFamily: "IBM Plex Mono", fontWeight: 700, color: heavy ? "#EF5350" : "#38BDF8" }}>
                          {m.extra} {m.unit}{heavy ? " ⚠" : ""}
                        </td>                       
                        <td style={{ textAlign: "right", fontFamily: "IBM Plex Mono", fontWeight: 700 }}>
                          {m.total} {m.unit}
                          {m.returned > 0 && (
                            <div style={{ fontSize: 10, fontWeight: 600, color: "#22D3EE", marginTop: 1 }}>
                              반납 {m.returned} {m.unit}
                            </div>
                          )}
                        </td>
                        <td style={{ textAlign: "right", fontFamily: "IBM Plex Mono", fontWeight: 700 }}>
                          {remain === null ? (
                            <span style={{ color: "#3E5975" }}>-</span>
                          ) : (
                            <>
                              {remain === 0 ? (
                                <span style={{ color: "#35D08C" }}>✓ 완료</span>
                              ) : remain < 0 ? (
                                <span style={{ color: "#EF5350" }}>초과 {Math.abs(remain)} {m.unit}</span>
                              ) : (
                                <span style={{ color: "#A78BFA" }}>{remain} {m.unit}</span>
                              )}
                              <div style={{ fontSize: 9.5, fontWeight: 400, color: "#5E86A3", marginTop: 1 }}>
                                발주 {m.order} − 불출 {m.plan + m.extra} + 반납 {m.returned || 0}
                              </div>
                            </>
                          )}
                        </td>
                        <td style={{ fontFamily: "IBM Plex Mono", fontSize: 12, color: "#9FB4C7" }}>{m.lastAt || "-"}</td>
                        <td
  style={{ textAlign: "center" }}
  onClick={(e) => e.stopPropagation()}
>
  <div
    style={{
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
    }}
  >
    {/* 기존 불출 버튼 */}
    <div
  style={{
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    flexWrap: "wrap",
  }}
>
  {/* 기존 불출 버튼 */}
  <button
    type="button"
    disabled={isUnregistered(m.code)}
    title={
      isUnregistered(m.code)
        ? "자재마스터에 없는 자재는 불출할 수 없습니다"
        : "불출 창 열기"
    }
    onClick={() => setIssueTarget(m)}
    style={{
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      gap: 4,
      padding: "5px 10px",
      borderRadius: 7,
      fontSize: 11.5,
      fontWeight: 700,
      fontFamily: "'IBM Plex Mono', monospace",
      border: "1px solid #F5A62388",
      background: "#F5A62318",
      color: "#F5A623",
      cursor: isUnregistered(m.code) ? "not-allowed" : "pointer",
      opacity: isUnregistered(m.code) ? 0.4 : 1,
    }}
  >
    <ArrowUpFromLine size={13} />
    불출
  </button>

  {/* 반납 버튼 */}
  <button
    type="button"
    disabled={isUnregistered(m.code)}
    title={
      isUnregistered(m.code)
        ? "자재마스터에 없는 자재는 반납할 수 없습니다"
        : "반납 창 열기"
    }
    onClick={() => {
      setReturnTarget(m);
    }}
    style={{
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      gap: 4,
      padding: "5px 10px",
      borderRadius: 7,
      fontSize: 11.5,
      fontWeight: 700,
      fontFamily: "'IBM Plex Mono', monospace",
      border: "1px solid #22D3EE88",
      background: "#22D3EE18",
      color: "#22D3EE",
      cursor: isUnregistered(m.code) ? "not-allowed" : "pointer",
      opacity: isUnregistered(m.code) ? 0.4 : 1,
    }}
  >
    <RotateCcw size={13} />
    반납
  </button>
</div>
</div>
</td>
                      </tr>

                      {isOpen && (
                        <tr>
                          <td colSpan={9} style={{ background: "#0B1C2C", padding: 12 }}>
                            {m.txs.length === 0 ? (
                              <div style={{ fontSize: 12, color: "#5E86A3" }}>아직 불출 기록이 없습니다.</div>
                            ) : (
                              <table>
                                <thead>
                                  <tr style={{ color: "#5E86A3", fontSize: 11 }}>
                                    <th>일시</th><th>구분</th><th style={{ textAlign: "right" }}>수량</th>
                                    <th>프로젝트</th><th>불출자</th><th style={{ minWidth: 260 }}>사유 메모 (정발주 외)</th><th style={{ width: 110, textAlign: "right" }}>처리</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {m.txs.map((t) => {
                                    const k = t.type === "return" ? "반납" : getIssueKind(t);
                                    const key = `note:${t.id}`;
                                    const value = Object.prototype.hasOwnProperty.call(noteDrafts, t.id)
                                      ? noteDrafts[t.id]
                                      : (adminMap[key] || "");
                                    return (
                                      <tr key={t.id}>
                                        <td style={{ fontFamily: "IBM Plex Mono", fontSize: 11.5, color: "#7F97AC" }}>
                                          {t.at}{t.deleted ? " (기록보관)" : ""}
                                        </td>
                                        <td style={{ fontWeight: 700, color: kindColor(k) }}>{k}</td>
                                        <td style={{ textAlign: "right", fontFamily: "IBM Plex Mono", fontWeight: 700 }}>{t.qty} {t.unit}</td>
                                        <td>{t.project || "-"}</td>
                                        <td>{t.worker || "-"}</td>
                                        <td>
                                          {k === "정발주" || k === "반납" ? (
                                            <span style={{ color: "#3E5975" }}>-</span>
                                          ) : (
                                            <input
                                              list="issue-reasons"
                                              style={{ ...inputStyle, height: 30, padding: "3px 8px", fontSize: 12.5 }}
                                              placeholder="사유 입력 (예: 파손, 설계변경)"
                                              value={value}
                                              onChange={(e) => setNoteDrafts((p) => ({ ...p, [t.id]: e.target.value }))}
                                              onBlur={() => commitNote(t.id)}
                                              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                                            />
                                          )}
                                        </td>
                                        <td style={{ textAlign: "right" }}>
                                          <button
                                            type="button"
                                            onClick={() => (k === "반납" ? cancelReturn(t) : cancelOut(t, m.total))}
                                            style={{
                                              background: "#3A1C1C", border: "1px solid #EF5350", color: "#EF5350",
                                              padding: "4px 10px", borderRadius: 6, cursor: "pointer",
                                              fontSize: 11.5, fontWeight: 700, whiteSpace: "nowrap",
                                            }}
                                          >
                                            {k === "반납" ? "반납취소" : "불출취소"}
                                          </button>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      
      {/* 모바일 전용: 자재별 카드 */}
      {!loading && list.length > 0 && (
        <div className="si-cards-view" style={kindFilter === "미등록" ? { display: "none" } : undefined}>
          {list.map((m) => {
            const isOpen = openCode === m.code;
            const checked = !!adminMap[`check:${ship}:${m.code}`];
            const heavy = m.total > 0 && m.extra / m.total >= 0.3;
            const remain = remainOf(m);
            const outOfList = planItems.length > 0 && !m.hasPlan;
            const lastText = m.lastAt ? String(m.lastAt).replace("T", " ").slice(0, 16) : "불출 기록 없음";
            const remainColor = remain === null ? "#3E5975" : remain === 0 ? "#35D08C" : remain < 0 ? "#EF5350" : "#A78BFA";
            const remainText = remain === null
              ? "-"
              : remain === 0
                ? "✓ 완료"
                : remain < 0
                  ? `초과 ${Math.abs(remain)} ${m.unit}`
                  : `${remain} ${m.unit}`;

            return (
              <div
                key={m.code}
                style={{
                  background: "var(--bg-card-grad)",
                  border: `1px solid ${remain !== null && remain < 0 ? "#EF535066" : "#1F3B54"}`,
                  borderRadius: 12, padding: 12, opacity: checked ? 0.6 : 1,
                }}
              >
                {/* 머리: 확인 체크 + 자재명 */}
                <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
  <input
    type="checkbox"
    checked={checked}
    onChange={() => toggleCheck(m.code)}
    style={{ marginTop: 3, width: 18, height: 18, flexShrink: 0 }}
  />

  <div
    style={{ flex: 1, minWidth: 0 }}
    onClick={() => setOpenCode(isOpen ? null : m.code)}
  >
    <div
      style={{
        fontWeight: 700,
        fontSize: 14,
        color: "#38BDF8",
        lineHeight: 1.35,
        wordBreak: "break-word",
      }}
    >
      {m.name}
{isUnregistered(m.code) && (
  <span style={{ marginLeft: 8, fontSize: 10, padding: "1px 6px", borderRadius: 6, color: "#F472B6", background: "#F472B61f", fontFamily: "IBM Plex Mono" }}>미등록</span>
)}
      {outOfList && (
        <span
          style={{
            marginLeft: 6,
            fontSize: 10,
            padding: "1px 6px",
            borderRadius: 6,
            color: "#EF5350",
            background: "#EF53501f",
            fontFamily: "IBM Plex Mono",
          }}
        >
          목록외
        </span>
      )}
    </div>

    <div
      style={{
        fontSize: 10.5,
        color: "#7F97AC",
        fontFamily: "IBM Plex Mono",
        marginTop: 2,
        wordBreak: "break-all",
      }}
    >
      {m.code}{m.spec ? ` · ${m.spec}` : ""}
    </div>
  </div>

  {/* 반납 바로가기 (불출 버튼 오른쪽) */}
<button
  type="button"
  title="반납 입력"
  aria-label="반납 입력"
  onClick={(e) => {
    e.stopPropagation();
    if (!isUnregistered(m.code)) setReturnTarget(m);
    else notify("자재마스터에 없는 자재는 반납할 수 없습니다.", "err");
  }}
  style={{
    order: 1,
    flexShrink: 0,
    width: 34,
    height: 34,
    padding: 0,
    borderRadius: 9,
    border: "1px solid #22D3EE88",
    background: "#22D3EE18",
    color: "#22D3EE",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
  }}
>
  <RotateCcw size={17} />
</button>

  {/* 불출정보 바로가기 */}
<button
  type="button"
  title="불출정보 입력"
  aria-label="불출정보 입력"
  onClick={(e) => {
    e.stopPropagation();
    if (!isUnregistered(m.code)) setIssueTarget(m);
    else notify("자재마스터에 없는 자재는 불출할 수 없습니다.", "err");
  }}
  style={{
    flexShrink: 0,
    width: 34,
    height: 34,
    padding: 0,
    borderRadius: 9,
    border: "1px solid #F5A62388",
    background: "#F5A62318",
    color: "#F5A623",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
  }}
>
  <ArrowUpFromLine size={17} />
</button>
</div>

                {/* 발주 / 추가건 / 정발주 */}
                <div
                  onClick={() => setOpenCode(isOpen ? null : m.code)}
                  style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, marginTop: 10 }}
                >
                  {[
                    { label: "발주", value: m.order === null ? "-" : `${m.order} ${m.unit}`, color: "#E7EEF5" },
                    { label: "추가건", value: `${m.extra} ${m.unit}${heavy ? " ⚠" : ""}`, color: heavy ? "#EF5350" : "#38BDF8" },
                    { label: "정발주", value: `${m.plan} ${m.unit}`, color: "#F5A623" },
                  ].map((s) => (
                    <div
                      key={s.label}
                      style={{ background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8, padding: "6px 8px", textAlign: "center", minWidth: 0 }}
                    >
                      <div style={{ fontSize: 10, color: "#5E86A3" }}>{s.label}</div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: s.color, fontFamily: "IBM Plex Mono", wordBreak: "break-all" }}>{s.value}</div>
                    </div>
                  ))}
                </div>

                {/* 정발주 지급가능 */}
                <div
                  onClick={() => setOpenCode(isOpen ? null : m.code)}
                  style={{ marginTop: 8, padding: "8px 10px", background: "#0B1C2C", border: `1px solid ${remainColor}55`, borderRadius: 8 }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                    <span style={{ fontSize: 11.5, color: "#9FB4C7" }}>정발주 지급가능</span>
                    <span style={{ fontSize: 17, fontWeight: 800, color: remainColor, fontFamily: "IBM Plex Mono" }}>{remainText}</span>
                  </div>
                  {remain !== null && (
                    <div style={{ fontSize: 10, color: "#5E86A3", marginTop: 3, fontFamily: "IBM Plex Mono" }}>
                      발주 {m.order} − 불출 {m.plan + m.extra} + 반납 {m.returned || 0}
                    </div>
                  )}
                </div>

                {/* 마지막 불출 + 펼치기 */}
                <button
                  type="button"
                  onClick={() => setOpenCode(isOpen ? null : m.code)}
                  style={{
                    width: "100%", marginTop: 8, padding: 0, background: "none", border: "none", cursor: "pointer",
                    display: "flex", justifyContent: "space-between", color: "#7F97AC", fontSize: 11,
                    fontFamily: "'IBM Plex Mono', monospace",
                  }}
                >
                  <span>마지막 불출 {lastText}</span>
                  <span>{isOpen ? "▲ 접기" : `▼ 상세 ${m.txs.length}건`}</span>
                </button>

                {/* 불출 상세 + 사유 입력 */}
                {isOpen && (
                  <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6, borderTop: "1px solid #1A3146", paddingTop: 8 }}>
                    {m.txs.length === 0 ? (
                      <div style={{ fontSize: 12, color: "#5E86A3" }}>아직 불출 기록이 없습니다.</div>
                    ) : (
                      m.txs.map((t) => {
                        const k = t.type === "return" ? "반납" : getIssueKind(t);
                        const key = `note:${t.id}`;
                        const value = Object.prototype.hasOwnProperty.call(noteDrafts, t.id)
                          ? noteDrafts[t.id]
                          : (adminMap[key] || "");
                        return (
                          <div key={t.id} style={{ background: "#0B1C2C", border: "1px solid #1F3B54", borderRadius: 8, padding: "8px 10px" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                              <span style={{ fontSize: 11.5, fontWeight: 700, color: kindColor(k) }}>{k}</span>
                              <span style={{ fontFamily: "IBM Plex Mono", fontWeight: 800, fontSize: 14, color: kindColor(k) }}>
                                {k === "반납" ? "-" : ""}{t.qty} {t.unit}
                              </span>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 8, marginTop: 5 }}>
                              <div style={{ fontSize: 10.5, color: "#7F97AC", lineHeight: 1.6, minWidth: 0 }}>
                                <div>{String(t.at).replace("T", " ").slice(0, 16)}{t.deleted ? " (기록보관)" : ""}</div>
                                <div style={{ color: "#9FB4C7" }}>{t.project || "-"} · {t.worker || "-"}</div>
                              </div>
                              <button
                                type="button"
                                onClick={() => (k === "반납" ? cancelReturn(t) : cancelOut(t, m.total))}
                                style={{
                                  flexShrink: 0, background: "#3A1C1C", border: "1px solid #EF5350", color: "#EF5350",
                                  padding: "5px 12px", borderRadius: 7, cursor: "pointer",
                                  fontSize: 11.5, fontWeight: 700, whiteSpace: "nowrap",
                                }}
                              >
                                {k === "반납" ? "반납취소" : "불출취소"}
                              </button>
                            </div>

                            {k !== "정발주" && k !== "반납" && (
                              <input
                                list="issue-reasons"
                                style={{ ...inputStyle, height: 36, marginTop: 6, padding: "4px 10px", fontSize: 15 }}
                                placeholder="사유 입력 (예: 파손, 설계변경)"
                                value={value}
                                onChange={(e) => setNoteDrafts((p) => ({ ...p, [t.id]: e.target.value }))}
                                onBlur={() => commitNote(t.id)}
                                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                              />
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      
      {/* 미등록 자재: 기본 접힘 / 상단 미등록 바로가기 클릭 시 펼침 */}
{!loading && unregisteredRows.length > 0 && (
  <Card
    neon="#F472B6"
    style={{
      padding: 14,
      marginTop: 14,
    }}
  >
    {/* 미등록 자재 제목 */}
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
      }}
    >
      <div
        style={{
          fontSize: 14,
          fontWeight: 800,
          color: "#F472B6",
        }}
      >
        미등록 자재 별도 관리 ({unregisteredRows.length}종)
      </div>

      <span
        style={{
          fontSize: 11,
          color: "#5E86A3",
          fontFamily: "'IBM Plex Mono', monospace",
        }}
      >
        {unregisteredOpen ? "▲ 펼쳐짐" : "▼ 바로가기에서 펼침"}
      </span>
    </div>

    {/* 실제 미등록 자재 내용 */}
    {unregisteredOpen && (
      <>      
          <div style={{ fontSize: 11.5, color: "#7F97AC", marginBottom: 12, lineHeight: 1.5 }}>
            자재마스터에 없는 코드입니다. 입고된 수량을 추가하며, 발주 수량과 비교해 검수 상태(부족 · 완료 · 초과)를 보여줍니다.
            (선택한 호선/프로젝트별로 따로 저장됩니다)
          </div>

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
            {[
              { id: "all", label: "전체", color: "#38BDF8" },
              { id: "none", label: "미검수", color: "#7F97AC" },
              { id: "remain", label: "검수 중(부족)", color: "#A78BFA" },
              { id: "done", label: "검수 완료", color: "#35D08C" },
              { id: "over", label: "초과", color: "#EF5350" },
            ].map((f) => {
              const on = unregFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setUnregFilter(f.id)}
                  style={{
                    height: 30, padding: "0 12px", borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: "pointer",
                    fontFamily: "'IBM Plex Mono', monospace", whiteSpace: "nowrap",
                    border: `1px solid ${on ? f.color : "#1F3B54"}`,
                    background: on ? `${f.color}22` : "#0B1C2C",
                    color: on ? f.color : "#7F97AC",
                  }}
                >
                  {f.label} ({unregCounts[f.id]})
                </button>
              );
            })}
          </div>

          {unregShown.length === 0 && (
            <div style={{ padding: "18px 10px", textAlign: "center", fontSize: 12.5, color: "#5E86A3" }}>
              해당하는 자재가 없습니다.
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {unregShown.map((m) => {
              const saved = adminMap[recvKeyOf(m.code)];
              const hasRecv = saved !== undefined && saved !== "";
              const cntEntries = cntEntriesOf(m.code);
              const cntSum = cntEntries.reduce((s, e) => s + e.qty, 0);
              const recvTotal = (hasRecv ? Number(saved) || 0 : 0) + cntSum;
              const hasAny = hasRecv || cntEntries.length > 0;
              const left = hasAny ? (m.order === null ? 0 : m.order) - recvTotal : null;
              const leftColor = left === null ? "#3E5975" : left < 0 ? "#EF5350" : left === 0 ? "#35D08C" : "#A78BFA";
              const inputValue = Object.prototype.hasOwnProperty.call(recvDrafts, m.code)
                ? recvDrafts[m.code]
                : (hasRecv ? saved : "");

              return (
                <div
                  key={m.code}
                  style={{ background: "#0B1C2C", border: "1px solid #F472B655", borderRadius: 10, padding: "10px 12px" }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                    <div style={{ flex: "1 1 200px", minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 13.5, color: "#38BDF8", wordBreak: "break-word" }}>
                        {m.name}
                        <span style={{ marginLeft: 8, fontSize: 10, padding: "1px 6px", borderRadius: 6, color: "#F472B6", background: "#F472B61f", fontFamily: "IBM Plex Mono" }}>미등록</span>
                      </div>
                      <div style={{ fontSize: 10.5, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 2, wordBreak: "break-all" }}>
                        {m.code}{m.spec ? ` · ${m.spec}` : ""}
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                      <div style={{ textAlign: "center", minWidth: 56 }}>
                        <div style={{ fontSize: 10, color: "#5E86A3" }}>발주</div>
                        <div style={{ fontSize: 13, fontWeight: 700, fontFamily: "IBM Plex Mono", color: "#E7EEF5" }}>
                          {m.order === null ? "-" : `${m.order}`}
                        </div>
                      </div>
                      <div style={{ textAlign: "center", minWidth: 56 }}>
                        <div style={{ fontSize: 10, color: "#5E86A3" }}>불출 합계</div>
                        <div style={{ fontSize: 13, fontWeight: 700, fontFamily: "IBM Plex Mono", color: "#F5A623" }}>
                          {m.total}
                        </div>
                      </div>
                      <div style={{ textAlign: "center" }}>
                        <div style={{ fontSize: 10, color: "#F472B6", fontWeight: 700 }}>수량 체크 (추가)</div>
                        <div style={{ display: "flex", gap: 4 }}>
                          <input
                            type="number"
                            min="1"
                            inputMode="decimal"
                            placeholder="+ 수량"
                            value={cntDrafts[m.code] ?? ""}
                            onChange={(e) => setCntDrafts((p) => ({ ...p, [m.code]: e.target.value }))}
                            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCount(m.code); } }}
                            style={{ ...inputStyle, width: 84, height: 34, padding: "4px 8px", fontSize: 14, textAlign: "center", borderColor: "#F472B666" }}
                          />
                          <button
                            type="button"
                            onClick={() => addCount(m.code)}
                            style={{
                              height: 34, padding: "0 12px", borderRadius: 8, cursor: "pointer", fontSize: 12.5, fontWeight: 800,
                              border: "1px solid #F472B6", background: "#F472B633", color: "#F9A8D4", whiteSpace: "nowrap",
                            }}
                          >
                            + 추가
                          </button>
                        </div>
                      </div>
                      <div style={{ textAlign: "center", minWidth: 60 }}>
                        <div style={{ fontSize: 10, color: "#5E86A3" }}>체크 합계</div>
                        <div style={{ fontSize: 15, fontWeight: 800, fontFamily: "IBM Plex Mono", color: "#F472B6" }}>
                          {hasAny ? recvTotal : "-"}
                        </div>
                      </div>
                      <div style={{ textAlign: "center", minWidth: 70 }}>
                        <div style={{ fontSize: 10, color: "#5E86A3" }}>부족 수량</div>
                        <div style={{ fontSize: 15, fontWeight: 800, fontFamily: "IBM Plex Mono", color: leftColor }}>
                          {left === null ? "-" : left < 0 ? `초과 ${Math.abs(left)}` : left}
                        </div>
                      </div>
                    </div>
                  </div>
                  <div style={{ fontSize: 10, color: "#5E86A3", marginTop: 6, fontFamily: "IBM Plex Mono" }}>
                    정발주 {m.plan} · 추가건 {m.extra}{m.lastAt ? ` · 마지막 불출 ${String(m.lastAt).slice(0, 16)}` : ""}
                  </div>

                  {(cntEntries.length > 0 || hasRecv) && (
                    <div style={{ marginTop: 8 }}>
                      <button
                        type="button"
                        onClick={() => setCntOpen((p) => ({ ...p, [m.code]: !p[m.code] }))}
                        style={{
                          width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center",
                          padding: "6px 10px", borderRadius: 8, cursor: "pointer", fontSize: 11.5, fontWeight: 700,
                          border: "1px solid #F472B655", background: "#F472B614", color: "#F9A8D4",
                        }}
                      >
                        <span>수량 체크 이력 {cntEntries.length + (hasRecv ? 1 : 0)}건</span>
                        <span>{cntOpen[m.code] ? "▲ 접기" : "▼ 펼치기"}</span>
                      </button>

                      {cntOpen[m.code] && (
                        <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                          {cntEntries.map((e) => (
                            <div
                              key={e.key}
                              style={{
                                display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
                                padding: "6px 10px", borderRadius: 8, background: "#0F2233", border: "1px solid #1F3B54",
                              }}
                            >
                              <span style={{ fontSize: 11.5, color: "#9FB4C7", fontFamily: "IBM Plex Mono" }}>{e.at}</span>
                              <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                <b style={{ fontSize: 13, color: "#F472B6", fontFamily: "IBM Plex Mono" }}>+ {e.qty}</b>
                                <button
                                  type="button"
                                  onClick={() => removeCount(e)}
                                  title="이 기록 삭제"
                                  style={{ background: "none", border: "none", color: "#EF5350", cursor: "pointer", padding: 2, display: "flex" }}
                                >
                                  <Trash2 size={14} />
                                </button>
                              </span>
                            </div>
                          ))}

                          {hasRecv && (
                            <div
                              style={{
                                display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
                                padding: "6px 10px", borderRadius: 8, background: "#0F2233", border: "1px dashed #274460",
                              }}
                            >
                              <span style={{ fontSize: 11.5, color: "#7F97AC" }}>이전에 직접 입력한 수량</span>
                              <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                <b style={{ fontSize: 13, color: "#F472B6", fontFamily: "IBM Plex Mono" }}>{Number(saved) || 0}</b>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!window.confirm("이전에 직접 입력한 수량을 삭제할까요?")) return;
                                    saveAdmin(recvKeyOf(m.code), "");
                                  }}
                                  title="삭제"
                                  style={{ background: "none", border: "none", color: "#EF5350", cursor: "pointer", padding: 2, display: "flex" }}
                                >
                                  <Trash2 size={14} />
                                </button>
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>)}
   </Card>
    )}
    </div>
  );
}
/* ---------------- 장기 미사용 자재 관리 ---------------- */
function computeLastActivityMap(txs) {
  const map = {};
  (txs || []).forEach((t) => {
    if (t.deleted) return;
    if (t.type !== "in" && t.type !== "out" && t.type !== "return") return;
    const code = String(t.itemCode || "").trim();
    if (!code) return;
    const d = new Date(String(t.at || "").replace(" ", "T"));
    if (Number.isNaN(d.getTime())) return;
    const time = d.getTime();
    if (!map[code] || time > map[code].time) {
      map[code] = { time, at: t.at, type: t.type };
    }
  });
  return map;
}

const STALE_REVIEWED_KEY = "panel:staleReviewedCodes";

function StaleItemsView({ items, txs, notify }) {
  const [thresholdDays, setThresholdDays] = useState(90);
  const [materialFilter, setMaterialFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [includeReviewed, setIncludeReviewed] = useState(false);
  const [reviewedCodes, setReviewedCodes] = useState(() => {
    try { return JSON.parse(localStorage.getItem(STALE_REVIEWED_KEY) || "[]"); } catch { return []; }
  });

  const lastActivity = useMemo(() => computeLastActivityMap(txs), [txs]);

  const rows = useMemo(() => {
    const now = Date.now();
    return items.map((item) => {
      const code = String(item.code).trim();
      const rec = lastActivity[code];
      const days = rec ? Math.floor((now - rec.time) / 86400000) : null; // null = 이력 자체가 없음
      return { item, lastAt: rec?.at || null, lastType: rec?.type || null, days };
    });
  }, [items, lastActivity]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .filter(({ item, days }) => {
        if (materialFilter !== "all" && getMaterialType(item.code) !== materialFilter) return false;
        if (q && !(String(item.name).toLowerCase().includes(q) || String(item.code).toLowerCase().includes(q))) return false;
        if (!includeReviewed && reviewedCodes.includes(item.code)) return false;
        const effectiveDays = days === null ? Infinity : days;
        return effectiveDays >= thresholdDays;
      })
      .sort((a, b) => {
        const da = a.days === null ? Infinity : a.days;
        const db = b.days === null ? Infinity : b.days;
        return db - da; // 오래된 것부터
      });
  }, [rows, materialFilter, search, thresholdDays, includeReviewed, reviewedCodes]);

  const totalNeverMoved = useMemo(() => rows.filter((r) => r.days === null).length, [rows]);

  const toggleReviewed = (code) => {
    setReviewedCodes((prev) => {
      const next = prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code];
      try { localStorage.setItem(STALE_REVIEWED_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  };

  const exportCSV = () => {
    if (filteredRows.length === 0) { notify?.("다운로드할 항목이 없습니다.", "err"); return; }
    const headers = ["코드,품명,규격,구분,현재고,안전재고,마지막거래유형,마지막거래일,미사용일수\n"];
    const csvRows = filteredRows.map(({ item, lastAt, lastType, days }) => {
      const typeLabel = lastType === "in" ? "입고" : lastType === "out" ? "출고" : lastType === "return" ? "반납" : "-";
      return `"${csvSafe(item.code)}","${csvSafe(item.name)}","${csvSafe(item.spec)}","${MATERIAL_TYPE_META[getMaterialType(item.code)].label}",${item.stock},${item.safety},"${typeLabel}","${lastAt || "이력없음"}",${days === null ? "이력없음" : days}\n`;
    });
    const blob = new Blob(["\uFEFF" + headers + csvRows.join("")], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `MRO_장기미사용자재_${nowStr().split(" ")[0]}.csv`;
    link.click();
    notify?.("장기 미사용 자재 목록이 다운로드되었습니다.", "ok");
  };

  const filterChip = (id, label) => (
    <button
      key={id}
      onClick={() => setMaterialFilter(id)}
      style={{
        padding: "6px 12px", borderRadius: 6, fontSize: 12, fontWeight: "bold",
        border: materialFilter === id ? "1px solid #A78BFA" : "1px solid #1F3B54",
        background: materialFilter === id ? "#A78BFA1f" : "#0B1C2C",
        color: materialFilter === id ? "#A78BFA" : "#7F97AC",
        cursor: "pointer", whiteSpace: "nowrap",
      }}
    >
      {label}
    </button>
  );

  return (
        <div className="fixed-frame">
      <Header title="장기 미사용 자재" subtitle="설정한 기간 동안 입출고 이력이 없는 자재를 모아 확인하고 관리합니다" />

      <Card style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-end", marginBottom: 12 }}>
          <Field label="기준 미사용일 이상">
            <Select
              value={String(thresholdDays)}
              onChange={(e) => setThresholdDays(Number(e.target.value))}
              options={["30", "60", "90", "180", "365"]}
              style={{ width: 100 }}
            />
          </Field>
          <div style={{ flex: 1, minWidth: 180 }}>
            <Field label="검색">
              <input
                style={inputStyle}
                placeholder="자재명 또는 코드 검색"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </Field>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "#9FB4C7", paddingBottom: 8, cursor: "pointer" }}>
            <input type="checkbox" checked={includeReviewed} onChange={(e) => setIncludeReviewed(e.target.checked)} />
            검토완료 항목도 표시
          </label>
          <Btn variant="subtle" onClick={exportCSV} style={{ marginLeft: "auto" }}>
            <Download size={15} />엑셀 다운로드
          </Btn>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {filterChip("all", "전체")}
          {filterChip("raw", "원자재")}
          {filterChip("sub", "부자재")}
          {filterChip("consumable", "소모자재")}
        </div>
      </Card>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12, marginBottom: 16 }}>
        <StatCard label={`${thresholdDays}일 이상 미사용`} value={filteredRows.length} unit="종" icon={ScanLine} color="#A78BFA" />
        <StatCard label="입출고 이력 전혀 없음" value={totalNeverMoved} unit="종" icon={AlertTriangle} color="#F5A623" />
      </div>

      <Card className="fixed-scroll" style={{ padding: "0 8px 8px" }}>
        {filteredRows.length === 0 ? (
          <EmptyState icon={CheckCircle2} text="조건에 해당하는 장기 미사용 자재가 없습니다." color="#35D08C" />
        ) : (
          <div className="mobile-scroll-table">
            <table>
              <thead style={{ position: "sticky", top: 0, background: "#0F2233" }}>
                <tr style={{ color: "#5E86A3", fontFamily: "IBM Plex Mono", fontSize: 11.5, textTransform: "uppercase" }}>
                  <th>구분</th><th>코드</th><th>품명 / 규격</th><th>현재고</th><th>안전재고</th>
                  <th>마지막 거래</th><th>미사용일수</th><th>검토</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map(({ item, lastAt, lastType, days }) => {
                  const mType = getMaterialType(item.code);
                  const reviewed = reviewedCodes.includes(item.code);
                  const typeLabel = lastType === "in" ? "입고" : lastType === "out" ? "출고" : lastType === "return" ? "반납" : "-";
                  return (
                    <tr key={item.code} style={{ opacity: reviewed ? 0.55 : 1 }}>
                      <td>
                        <span style={{
                          display: "inline-block", padding: "2px 8px", borderRadius: 10, fontSize: 10.5, fontWeight: 700,
                          color: MATERIAL_TYPE_META[mType].color, background: `${MATERIAL_TYPE_META[mType].color}1f`,
                          fontFamily: "'IBM Plex Mono', monospace", whiteSpace: "nowrap",
                        }}>
                          {MATERIAL_TYPE_META[mType].label}
                        </span>
                      </td>
                      <td style={{ fontFamily: "IBM Plex Mono", color: "#9FB4C7" }}>{item.code}</td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{item.name}</div>
                        {item.spec && <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>{item.spec}</div>}
                      </td>
                      <td style={{ fontFamily: "IBM Plex Mono" }}>{item.stock} {item.unit}</td>
                      <td style={{ fontFamily: "IBM Plex Mono", color: "#7F97AC" }}>{item.safety} {item.unit}</td>
                      <td style={{ fontSize: 11.5, color: "#9FB4C7" }}>
                        {lastAt ? `${typeLabel} · ${lastAt}` : "이력없음"}
                      </td>
                      <td style={{ fontFamily: "IBM Plex Mono", fontWeight: 700, color: days === null ? "#EF5350" : days >= 180 ? "#EF5350" : "#F5A623" }}>
                        {days === null ? "-" : `${days}일`}
                      </td>
                      <td>
                        <button
                          onClick={() => toggleReviewed(item.code)}
                          style={{
                            padding: "5px 10px", borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: "pointer",
                            border: reviewed ? "1px solid #35D08C" : "1px solid #274460",
                            background: reviewed ? "#35D08C1f" : "#0B1C2C",
                            color: reviewed ? "#35D08C" : "#9FB4C7",
                          }}
                        >
                          {reviewed ? "검토완료" : "검토표시"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
function OptionListEditor({ title, description, category, options, saveCategory, notify, placeholder, collapsible = false, defaultExpanded = false }) {
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState(!collapsible || defaultExpanded);

  // 목록 순서 변경용
  const [dragIndex, setDragIndex] = useState(null);

  const addMultiple = async (rawText) => {
    const parts = rawText
      .split(/[\n\r,\t]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (parts.length === 0) return;

    const uniqueParts = Array.from(new Set(parts));
    const newOnes = uniqueParts.filter((p) => !options.includes(p));
    const skipped = uniqueParts.length - newOnes.length;

    if (newOnes.length === 0) {
      notify("모두 이미 등록된 항목입니다.", "err");
      return;
    }

    setSaving(true);
    await saveCategory(category, [...options, ...newOnes]);
    setSaving(false);
    setDraft("");

    if (newOnes.length === 1) {
      notify(`[${newOnes[0]}] 항목이 추가되었습니다.`, "ok");
    } else {
      notify(
        `${newOnes.length}개 항목이 추가되었습니다.${
          skipped > 0 ? ` (중복 ${skipped}개 제외)` : ""
        }`,
        "ok"
      );
    }
  };

  const addOption = () => addMultiple(draft);

  const handlePaste = (e) => {
    const text = e.clipboardData.getData("text");

    if (/[\n\r,\t]/.test(text)) {
      e.preventDefault();
      addMultiple(text);
    }
  };

  const removeOption = async (val) => {
    if (!window.confirm(`[${val}] 항목을 목록에서 삭제하시겠습니까?`)) return;

    setSaving(true);
    await saveCategory(category, options.filter((o) => o !== val));
    setSaving(false);

    notify(`[${val}] 항목이 삭제되었습니다.`, "info");
  };

  // -------------------------------
  // 목록 드래그 순서 변경
  // -------------------------------
  const handleDragStart = (index) => {
    if (saving) return;
    setDragIndex(index);
  };

  const handleDragOver = (e) => {
    e.preventDefault();
  };

  const handleDrop = async (dropIndex) => {
    if (dragIndex === null || dragIndex === dropIndex || saving) {
      setDragIndex(null);
      return;
    }

    const next = [...options];
    const [movedItem] = next.splice(dragIndex, 1);
    next.splice(dropIndex, 0, movedItem);

    setDragIndex(null);

    setSaving(true);

    try {
      // 변경된 순서를 그대로 저장
      await saveCategory(category, next);

      notify(`[${movedItem}] 목록 순서가 변경되었습니다.`, "ok");
    } catch (err) {
      console.error("목록 순서 저장 오류:", err);
      notify("목록 순서 저장에 실패했습니다.", "err");
    } finally {
      setSaving(false);
    }
  };

  const handleDragEnd = () => {
    setDragIndex(null);
  };

  return (
    <Card style={{ padding: 20 }}>
      {collapsible ? (
        <button
          type="button"
          onClick={() => setExpanded((s) => !s)}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            width: "100%",
            background: "none",
            border: "none",
            padding: 0,
            cursor: "pointer",
            marginBottom: 12,
          }}
        >
          <SectionLabel>{title} ({options.length}개)</SectionLabel>

          <span
            style={{
              fontSize: 11,
              color: "#5E86A3",
              fontFamily: "'IBM Plex Mono', monospace",
              flexShrink: 0,
              marginLeft: 8,
            }}
          >
            {expanded ? "▲ 접기" : "▼ 펼치기"}
          </span>
        </button>
      ) : (
        <SectionLabel>{title}</SectionLabel>
      )}

      {description && (
        <div
          style={{
            fontSize: 12,
            color: "#7F97AC",
            marginTop: -6,
            marginBottom: 14,
            fontFamily: "IBM Plex Mono",
          }}
        >
          {description}
        </div>
      )}

      <div style={{ display: "flex", gap: 8, marginBottom: 6 }}>
        <input
          style={{ ...inputStyle, flex: 1 }}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addOption()}
          onPaste={handlePaste}
          placeholder={placeholder}
        />

        <Btn
          onClick={addOption}
          variant="subtle"
          disabled={saving}
        >
          <Plus size={16} />
          추가
        </Btn>
      </div>

      <div
        style={{
          fontSize: 11,
          color: "#5E86A3",
          marginBottom: 10,
          fontFamily: "IBM Plex Mono",
        }}
      >
        여러 개를 한 번에 추가하려면 줄바꿈 또는 쉼표(,)로 구분된 목록을 이 칸에 붙여넣으세요.
      </div>

      {/* 순서 변경 안내 */}
      {(!collapsible || expanded) && options.length > 1 && (
        <div
          style={{
            fontSize: 11,
            color: "#38BDF8",
            background: "#38BDF80D",
            border: "1px solid #38BDF822",
            borderRadius: 7,
            padding: "8px 10px",
            marginBottom: 12,
            fontFamily: "IBM Plex Mono",
          }}
        >
          ↕ 목록을 마우스로 드래그해서 원하는 순서로 이동할 수 있습니다.
        </div>
      )}

      {(!collapsible || expanded) && (
        options.length === 0 ? (
          <EmptyState
            icon={Package}
            text="등록된 항목이 없습니다."
            color="#5E86A3"
          />
        ) : (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              maxHeight: collapsible ? 320 : "none",
              overflowY: collapsible ? "auto" : "visible",
              paddingRight: collapsible ? 4 : 0,
            }}
          >
            {options.map((opt, index) => (
              <div
                key={opt}

                draggable={!saving}

                onDragStart={() => handleDragStart(index)}
                onDragOver={handleDragOver}
                onDrop={() => handleDrop(index)}
                onDragEnd={handleDragEnd}

                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "7px 10px 7px 9px",

                  background:
                    dragIndex === index
                      ? "#17344A"
                      : "#0B1C2C",

                  border:
                    dragIndex === index
                      ? "1px solid #38BDF8"
                      : "1px solid #274460",

                  borderRadius: 20,
                  fontSize: 13,
                  color: "#E7EEF5",
                  fontFamily: "IBM Plex Mono",

                  cursor: saving ? "default" : "grab",

                  opacity:
                    dragIndex !== null && dragIndex !== index
                      ? 0.85
                      : 1,

                  boxShadow:
                    dragIndex === index
                      ? "0 0 10px #38BDF822"
                      : "none",

                  transition: "all .12s",
                  userSelect: "none",
                }}
              >
                {/* 드래그 핸들 */}
                <span
                  style={{
                    color: "#5E86A3",
                    fontSize: 14,
                    cursor: saving ? "default" : "grab",
                    lineHeight: 1,
                  }}
                  title="드래그해서 순서 변경"
                >
                  ⋮⋮
                </span>

                <span>{opt}</span>

                <button
                  type="button"
                  onClick={() => removeOption(opt)}
                  disabled={saving}
                  style={{
                    background: "none",
                    border: "none",
                    color: "#EF5350",
                    cursor: saving ? "not-allowed" : "pointer",
                    padding: 0,
                    display: "flex",
                    alignItems: "center",
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>
        )
      )}
    </Card>
  );
}

function SidebarMenuManager({ hiddenNavIds, toggleHiddenNav, notify }) {
  const manageable = NAV.filter((n) => n.id !== "settings");
  const shownCount = manageable.filter((n) => !hiddenNavIds.includes(n.id)).length;

  return (
    <Card style={{ padding: 18 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 4 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14.5, fontWeight: 800, color: "var(--text-primary)" }}>
          <span style={{ width: 3, height: 16, borderRadius: 2, background: "#3B82F6", display: "inline-block" }} />
          PC 사이드바 메뉴 관리
        </div>
        <span style={{
          fontSize: 11.5, fontWeight: 700, padding: "3px 10px", borderRadius: 999,
          color: "#35D08C", background: "#35D08C1a", border: "1px solid #35D08C55",
          fontFamily: "'IBM Plex Mono', monospace",
        }}>
          표시 {shownCount} / 전체 {manageable.length}
        </span>
      </div>
      <div style={{ fontSize: 12, color: "#7F97AC", marginBottom: 14, lineHeight: 1.5 }}>
        사용하지 않는 메뉴는 꺼두면 PC 좌측 사이드바에서 숨겨집니다. 모바일 하단 탭에는 영향이 없고, 모든 기기에 공통 적용됩니다.
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", gap: 8 }}>
        {manageable.map((n) => {
          const hidden = hiddenNavIds.includes(n.id);
          const Icon = n.icon;
          const toggle = () => {
            toggleHiddenNav(n.id);
            notify?.(hidden ? `[${n.label}] 메뉴가 다시 표시됩니다.` : `[${n.label}] 메뉴를 숨겼습니다.`, "info");
          };
          return (
            <div
              key={n.id}
              role="switch"
              aria-checked={!hidden}
              tabIndex={0}
              onClick={toggle}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } }}
              style={{
                display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 10,
                cursor: "pointer", userSelect: "none", minWidth: 0,
                border: `1px solid ${hidden ? "#274460" : "#35D08C55"}`,
                background: hidden ? "#0B1C2C" : "#35D08C0f",
                transition: "background .15s, border-color .15s",
              }}
            >
              <span style={{
                width: 30, height: 30, borderRadius: 8, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
                background: hidden ? "#16324A" : "#38BDF81f",
              }}>
                <Icon size={15} color={hidden ? "#5E86A3" : "#38BDF8"} />
              </span>

              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{
                  display: "block", fontSize: 13, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                  color: hidden ? "#5E86A3" : "#E7EEF5",
                }}>
                  {n.label}
                </span>
                {(n.locked || n.pcOnly) && (
                  <span style={{ display: "block", fontSize: 10, color: "#5E86A3", marginTop: 1 }}>
                    {n.locked ? "🔒 준비중" : "PC 전용"}
                  </span>
                )}
              </span>

              <span style={{
                position: "relative", width: 38, height: 22, borderRadius: 999, flexShrink: 0,
                border: `1px solid ${hidden ? "#274460" : "#35D08C"}`,
                background: hidden ? "#0F2233" : "#35D08C33",
                transition: "background .15s, border-color .15s",
              }}>
                <span style={{
                  position: "absolute", top: 2, left: hidden ? 2 : 18, width: 16, height: 16, borderRadius: "50%",
                  background: hidden ? "#5E86A3" : "#35D08C", transition: "left .15s",
                }} />
              </span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function OutFormSettingsView({ settings, saveCategory, notify, hiddenNavIds, toggleHiddenNav }) {
  const [listTab, setListTab] = useState("ships");

  const tabs = [
    { id: "ships", label: "호선", title: "호선 목록", placeholder: "예: H-2024",
      desc: "직접 입력도 가능하지만, 등록해두면 검색 추천 목록으로 표시됩니다." },
    { id: "projects", label: "프로젝트", title: "프로젝트 목록", placeholder: "예: MSBD/LVSB",
      desc: "직접 입력도 가능하지만, 등록해두면 검색 추천 목록으로 표시됩니다." },
    { id: "processes", label: "공정구분", title: "공정구분 목록", placeholder: "예: 배전반 결선", desc: "" },
    { id: "workers", label: "불출자", title: "불출자 목록", placeholder: "예: 울산에이원", desc: "" },
  ];
  const cur = tabs.find((t) => t.id === listTab) || tabs[0];

  return (
    <div>
      <Header title="불출 설정 관리" subtitle="사이드바 메뉴와 출고(스캔) 화면의 호선 · 프로젝트 · 공정구분 · 불출자 목록을 관리합니다 (PC 전용 · 전 기기 자동 동기화)" />

      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <SidebarMenuManager hiddenNavIds={hiddenNavIds} toggleHiddenNav={toggleHiddenNav} notify={notify} />

        <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 4 }}>
          <span style={{ fontSize: 13, fontWeight: 800, color: "var(--text-secondary)" }}>📋 출고 화면 목록 관리</span>
          <span style={{ flex: 1, height: 1, background: "var(--border-card)" }} />
        </div>

        {/* 탭 */}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {tabs.map((t) => {
            const on = listTab === t.id;
            const count = (settings[t.id] || []).length;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setListTab(t.id)}
                style={{
                  display: "inline-flex", alignItems: "center", gap: 8, padding: "9px 18px", borderRadius: 10,
                  cursor: "pointer", fontSize: 13.5, fontWeight: 800,
                  border: `1px solid ${on ? "#3B82F6" : "#274460"}`,
                  background: on ? "#3B82F626" : "#0B1C2C",
                  color: on ? "#93C5FD" : "#9FB4C7",
                  boxShadow: on ? "0 0 0 1px #3B82F6" : "none",
                }}
              >
                {t.label}
                <span style={{
                  minWidth: 24, padding: "1px 8px", borderRadius: 999, fontSize: 11, fontWeight: 800, textAlign: "center",
                  fontFamily: "'IBM Plex Mono', monospace",
                  color: on ? "#DBEAFE" : "#7F97AC", background: on ? "#3B82F6" : "#16324A",
                }}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* 선택한 목록 하나만 넓게 */}
        <OptionListEditor
          key={cur.id}
          title={cur.title}
          description={cur.desc}
          category={cur.id}
          options={settings[cur.id] || []}
          saveCategory={saveCategory}
          notify={notify}
          placeholder={cur.placeholder}
          collapsible={cur.id === "ships"}
          defaultExpanded
        />
      </div>
    </div>
  );
}
/* ---------------- 자재 차용 ---------------- */
function readBorrowMeta(t) {
  const m = String(t?.reason || "").match(/MRO_BORROW_META:([^\s|]+)/);
  if (!m) return {};
  try { return JSON.parse(decodeURIComponent(m[1])); } catch { return {}; }
}

function BorrowView({ items, saveItems, txs, saveTxs, notify, outFormSettings, reloadItems, reloadTxs }) {
  const shipOptions = outFormSettings?.ships || [];
  const workerOptions = outFormSettings?.workers || [];

  // 차용 등록 입력값
  const [itemSearch, setItemSearch] = useState("");
  const [picked, setPicked] = useState(null);
  const [qty, setQty] = useState("");
  const [borrower, setBorrower] = useState("");
  const [ship, setShip] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // 현황 목록
  const [statusFilter, setStatusFilter] = useState("open"); // open | done | all
  const [listSearch, setListSearch] = useState("");

  // QR 카메라
  const [cameraOn, setCameraOn] = useState(false);
  const itemsRef = useRef([]);
  itemsRef.current = items || [];

  // 반납 팝업
  const [returnTarget, setReturnTarget] = useState(null);
  const [returnQty, setReturnQty] = useState("");
  const [returnBusy, setReturnBusy] = useState(false);
  // 카메라가 켜지면 QR을 읽어서 자재를 자동 선택
  useEffect(() => {
    if (!cameraOn) return undefined;

    let scanner = null;
    let cancelled = false;
    let handled = false;
    let lastErrAt = 0;

    const normalize = (v) => String(v || "").replace(/[\r\n\t]+/g, "").trim().toLowerCase();
    const alnum = (v) => normalize(v).replace(/[^a-z0-9]/g, "");

    const start = async () => {
      try {
        if (!window.Html5Qrcode) {
          const script = document.createElement("script");
          script.src = "https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js";
          script.async = true;
          document.body.appendChild(script);
          await new Promise((resolve, reject) => { script.onload = resolve; script.onerror = reject; });
        }
        if (cancelled) return;

        scanner = new window.Html5Qrcode("borrow-qr-reader");
        await scanner.start(
          { facingMode: "environment" },
          {
            fps: 15,
            qrbox: (w, h) => {
              const size = Math.max(220, Math.min(340, Math.floor(Math.min(w, h) * 0.75)));
              return { width: size, height: size };
            },
          },
          (decodedText) => {
            if (handled) return;
            const list = itemsRef.current;
            const scanned = normalize(decodedText);
            const hit =
              list.find((i) => normalize(i.code) === scanned) ||
              list.find((i) => alnum(i.code) && alnum(i.code) === alnum(decodedText)) ||
              list.find((i) => String(i.item_no || "").trim().toLowerCase() === scanned);

            if (hit) {
              handled = true;
              setPicked(hit);
              setItemSearch("");
              notify(`자재 선택됨: ${hit.name}`, "ok");
              setCameraOn(false); // 카메라 정리는 아래 cleanup에서 처리
            } else if (Date.now() - lastErrAt > 2000) {
              lastErrAt = Date.now();
              notify(`등록되지 않은 자재 코드입니다: ${String(decodedText).trim()}`, "err");
            }
          },
          () => {}
        );

        if (cancelled) {
          try { await scanner.stop(); scanner.clear(); } catch {}
        }
      } catch (err) {
        console.error("차용 카메라 오류:", err);
        notify("카메라를 켤 수 없습니다. 권한을 확인해주세요.", "err");
        setCameraOn(false);
      }
    };

    start();

    return () => {
      cancelled = true;
      const s = scanner;
      if (s) {
        Promise.resolve()
          .then(() => s.stop())
          .catch(() => {})
          .then(() => { try { s.clear(); } catch {} });
      }
    };
  }, [cameraOn]);
  const searchResults = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    if (!q || picked) return [];
    return (items || [])
      .filter((i) => [i.name, i.code, i.spec, i.item_no].some((v) => String(v || "").toLowerCase().includes(q)))
      .slice(0, 20);
  }, [items, itemSearch, picked]);

  // 차용건별 반납 누적 수량
  const returnedMap = useMemo(() => {
    const map = {};
    (txs || []).forEach((t) => {
      if (t.type !== "borrow_return" || t.deleted === true) return;
      const src = readBorrowMeta(t).sourceBorrowTxId;
      if (src) map[src] = (map[src] || 0) + (Number(t.qty) || 0);
    });
    return map;
  }, [txs]);

  const borrowList = useMemo(() => {
    return (txs || [])
      .filter((t) => t.type === "borrow" && t.deleted !== true)
      .map((t) => {
        const meta = readBorrowMeta(t);
        const returned = returnedMap[t.id] || 0;
        return { ...t, meta, returned, remain: Math.max(0, (Number(t.qty) || 0) - returned) };
      })
      .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
  }, [txs, returnedMap]);

  const openCount = useMemo(() => borrowList.filter((b) => b.remain > 0).length, [borrowList]);

  const filteredList = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return borrowList.filter((b) => {
      if (statusFilter === "open" && b.remain <= 0) return false;
      if (statusFilter === "done" && b.remain > 0) return false;
      if (!q) return true;
      return [b.itemName, b.itemCode, b.worker, b.shipNo].some((v) => String(v || "").toLowerCase().includes(q));
    });
  }, [borrowList, statusFilter, listSearch]);

  const todayStr = nowStr().slice(0, 10);

  const resetForm = () => {
    setItemSearch(""); setPicked(null); setQty(""); setBorrower(""); setShip(""); setDueDate(""); setNote("");
  };

  /* ---------- 차용 등록 ---------- */
  const submit = async () => {
    if (submitting) return;
    const qtyNum = Number(qty);
    if (!picked) { notify("차용할 자재를 선택해주세요.", "err"); return; }
    if (!qtyNum || qtyNum <= 0) { notify("차용 수량을 입력해주세요.", "err"); return; }
    if (qtyNum > Number(picked.stock)) { notify("현재고보다 많은 수량은 차용할 수 없습니다.", "err"); return; }
    if (!borrower.trim()) { notify("차용자를 입력해주세요.", "err"); return; }

    const msg =
      `다음 내용으로 차용 등록하시겠습니까?\n\n` +
      `자재: ${picked.name}\n수량: ${qtyNum}${picked.unit}\n차용자: ${borrower.trim()}\n` +
      `반납예정일: ${dueDate || "-"}\n\n재고에서 ${qtyNum}${picked.unit}가 차감됩니다.`;
    if (!window.confirm(msg)) return;

    setSubmitting(true);
    try {
      const meta = { note: note.trim(), dueDate: dueDate || "" };
      const tx = {
        id: uid("BOR"),
        type: "borrow",
        itemCode: picked.code,
        itemName: picked.name,
        unit: picked.unit,
        qty: qtyNum,
        shipNo: "",
        project: "",
        worker: borrower.trim(),
        reason: `MRO_BORROW_META:${encodeURIComponent(JSON.stringify(meta))}`,
        at: nowStr(),
        deleted: false,
      };

      if (supabase) {
        await applyStockTransactionsAtomic([{ code: picked.code, delta: -qtyNum, tx }]);
        try { await reloadItems?.(); await reloadTxs?.(); } catch (e) { console.error(e); }
      } else {
        const nextItems = items.map((i) =>
          String(i.code).trim() === String(picked.code).trim() ? { ...i, stock: (Number(i.stock) || 0) - qtyNum } : i
        );
        await saveItems(nextItems);
        await saveTxs([...(txs || []), tx]);
      }
      notify(`${picked.name} ${qtyNum}${picked.unit} 차용 등록 완료`, "ok");
      resetForm();
    } catch (e) {
      console.error(e);
      notify(`차용 등록 실패: ${e?.message || e}`, "err");
    } finally {
      setSubmitting(false);
    }
  };

  /* ---------- 반납 ---------- */
  const openReturn = (b) => {
    setReturnTarget(b);
    setReturnQty(String(b.remain));
  };

  const submitReturn = async () => {
    const b = returnTarget;
    if (!b || returnBusy) return;
    const q = Number(returnQty);
    if (!q || q <= 0 || q > b.remain) {
      notify(`반납 수량은 1 이상 ${b.remain}${b.unit} 이하로 입력해주세요.`, "err");
      return;
    }
    if (!window.confirm(`${b.itemName} ${q}${b.unit}를 반납 처리할까요?\n재고가 ${q}${b.unit} 증가합니다.`)) return;

    setReturnBusy(true);
    try {
      const tx = {
        id: uid("BRET"),
        type: "borrow_return",
        itemCode: b.itemCode,
        itemName: b.itemName,
        unit: b.unit,
        qty: q,
        shipNo: b.shipNo || "",
        project: "",
        worker: b.worker || "",
        reason: `MRO_BORROW_META:${encodeURIComponent(JSON.stringify({ sourceBorrowTxId: b.id }))}`,
        at: nowStr(),
        deleted: false,
      };

      if (supabase) {
        await applyStockTransactionsAtomic([{ code: b.itemCode, delta: q, tx }]);
        try { await reloadItems?.(); await reloadTxs?.(); } catch (e) { console.error(e); }
      } else {
        const nextItems = items.map((i) =>
          String(i.code).trim() === String(b.itemCode).trim() ? { ...i, stock: (Number(i.stock) || 0) + q } : i
        );
        await saveItems(nextItems);
        await saveTxs([...(txs || []), tx]);
      }
      notify(`${b.itemName} ${q}${b.unit} 반납 완료 · 재고 반영`, "ok");
      setReturnTarget(null);
    } catch (e) {
      console.error(e);
      notify(`반납 실패: ${e?.message || e}`, "err");
    } finally {
      setReturnBusy(false);
    }
  };

  const chip = (id, label, color) => {
    const on = statusFilter === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => setStatusFilter(id)}
        style={{
          height: 32, padding: "0 14px", borderRadius: 8, fontSize: 12.5, fontWeight: 700, cursor: "pointer",
          fontFamily: "'IBM Plex Mono', monospace", whiteSpace: "nowrap",
          border: `1px solid ${on ? color : "#1F3B54"}`,
          background: on ? `${color}1f` : "#0B1C2C",
          color: on ? color : "#7F97AC",
        }}
      >
        {label}
      </button>
    );
  };

  return (
    <div>
      <Header title="자재 차용" subtitle="재고에서 잠시 빌려가고, 반납하면 재고로 되돌립니다" />

      {/* 1. 차용 등록 */}
      <Card neon="#FB7185" style={{ padding: 18, marginBottom: 16 }}>
        <SectionLabel>1. 차용 등록</SectionLabel>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div>
            <div style={{ fontSize: 13, color: "var(--text-tertiary)", fontWeight: 600, marginBottom: 6 }}>
              자재 검색 (품명 · 코드 · 규격)
            </div>
            {picked ? (
              <div style={{
                display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
                background: "#0B1C2C", border: "1px solid #FB718588", borderRadius: 8, padding: "10px 12px",
              }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 14, color: "#38BDF8", wordBreak: "break-word" }}>{picked.name}</div>
                  <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 2, wordBreak: "break-all" }}>
                    {picked.code}{picked.spec ? ` · ${picked.spec}` : ""}
                  </div>
                  <div style={{ fontSize: 12, marginTop: 4, color: "#9FB4C7" }}>
                    현재고 <b style={{ color: Number(picked.stock) > 0 ? "#35D08C" : "#EF5350" }}>{picked.stock} {picked.unit}</b>
                  </div>
                </div>
                <Btn variant="ghost" onClick={() => { setPicked(null); setItemSearch(""); }} style={{ padding: "7px 12px", fontSize: 12, flexShrink: 0 }}>
                  변경
                </Btn>
              </div>
            ) : (
              <div style={{ position: "relative" }}>
                {!cameraOn ? (
                  <Btn
                    type="button"
                    onClick={() => setCameraOn(true)}
                    style={{ width: "100%", marginBottom: 10, background: "#FB7185", border: "1px solid #FB7185", color: "#0A1622" }}
                  >
                    <Camera size={18} /> QR 카메라로 자재 인식
                  </Btn>
                ) : (
                  <div style={{ background: "#0B1C2C", border: "1px solid #274460", borderRadius: 10, padding: 10, textAlign: "center", marginBottom: 10 }}>
                    <div id="borrow-qr-reader" style={{ width: "100%", maxWidth: 340, minHeight: 280, margin: "0 auto", background: "#000", borderRadius: 8, overflow: "hidden" }} />
                    <div style={{ fontSize: 11.5, color: "#5E86A3", marginTop: 8 }}>
                      자재 QR을 사각 박스 안에 맞춰주세요.
                    </div>
                    <Btn type="button" onClick={() => setCameraOn(false)} variant="ghost" style={{ width: "100%", marginTop: 10 }}>
                      카메라 끄기
                    </Btn>
                  </div>
                )}
                <input
                  style={inputStyle}
                  value={itemSearch}
                  onChange={(e) => setItemSearch(e.target.value)}
                  placeholder="또는 자재명 · 코드를 직접 입력하세요"
                  autoComplete="off"
                />
                {searchResults.length > 0 && (
                  <div style={{
                    marginTop: 6, background: "#0F2233", border: "1px solid #274460", borderRadius: 8,
                    maxHeight: 260, overflowY: "auto",
                  }}>
                    {searchResults.map((i) => (
                      <div
                        key={i.code}
                        onClick={() => { setPicked(i); setItemSearch(""); }}
                        style={{ padding: "10px 12px", cursor: "pointer", borderBottom: "1px solid #16293C" }}
                      >
                        <div style={{ fontWeight: 600, color: "#38BDF8", fontSize: 13 }}>{i.name}</div>
                        <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono" }}>
                          {i.code}{i.spec ? ` | ${i.spec}` : ""} · 재고 {i.stock}{i.unit}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="out-field-grid">
            <Field label={`차용 수량${picked ? ` (${picked.unit})` : ""}`}>
              <input
                style={{ ...inputStyle, fontWeight: "bold", color: "#FB7185" }}
                type="number" min="1" value={qty}
                onChange={(e) => setQty(e.target.value)} placeholder="수량 입력"
              />
            </Field>
            <Field label="차용자">
              <AutocompleteInput value={borrower} onChange={setBorrower} options={workerOptions} placeholder="이름 입력 또는 선택" />
            </Field>
          </div>

          <Field label="반납 예정일 (선택)">
            <input style={inputStyle} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>

          <Field label="메모 (선택)">
            <input style={inputStyle} value={note} onChange={(e) => setNote(e.target.value)} placeholder="예: 시험용으로 임시 사용" />
          </Field>

          <Btn
            onClick={submit}
            disabled={submitting || !picked || !(Number(qty) > 0) || !borrower.trim()}
            style={{ width: "100%", background: "#FB7185", border: "1px solid #FB7185", color: "#0A1622", fontWeight: "bold", fontSize: 15 }}
          >
            <Repeat size={17} />{submitting ? "처리 중..." : "차용 확정"}
          </Btn>
        </div>
      </Card>

      {/* 2. 차용 현황 */}
      <Card neon="#FB7185" style={{ padding: 16 }}>
        <SectionLabel>2. 차용 현황</SectionLabel>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
          {chip("open", `차용중 (${openCount})`, "#FB7185")}
          {chip("done", "반납완료", "#35D08C")}
          {chip("all", "전체", "#38BDF8")}
          <input
            style={{ ...inputStyle, flex: 1, minWidth: 160, height: 34, padding: "4px 12px", fontSize: 13 }}
            placeholder="자재명, 코드, 차용자 검색"
            value={listSearch}
            onChange={(e) => setListSearch(e.target.value)}
          />
        </div>

        {filteredList.length === 0 ? (
          <EmptyState icon={Repeat} text="해당하는 차용 내역이 없습니다." color="#5E86A3" />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {filteredList.map((b) => {
              const done = b.remain <= 0;
              const overdue = !done && b.meta.dueDate && b.meta.dueDate < todayStr;
              return (
                <div
                  key={b.id}
                  style={{
                    background: "#0B1C2C", borderRadius: 10, padding: "10px 12px",
                    border: `1px solid ${overdue ? "#EF535088" : "#1F3B54"}`, opacity: done ? 0.65 : 1,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 14, color: "#38BDF8", wordBreak: "break-word" }}>{b.itemName}</div>
                      <div style={{ fontSize: 10.5, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginTop: 2, wordBreak: "break-all" }}>{b.itemCode}</div>
                    </div>
                    <span style={{
                      alignSelf: "flex-start", flexShrink: 0, fontSize: 10.5, fontWeight: 700, padding: "2px 8px", borderRadius: 10,
                      fontFamily: "'IBM Plex Mono', monospace",
                      color: done ? "#35D08C" : overdue ? "#EF5350" : "#FB7185",
                      background: done ? "#35D08C1f" : overdue ? "#EF53501f" : "#FB71851f",
                    }}>
                      {done ? "반납완료" : overdue ? "기한초과" : "차용중"}
                    </span>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, marginTop: 8 }}>
                    {[
                      { label: "차용", value: `${b.qty} ${b.unit}`, color: "#E7EEF5" },
                      { label: "반납", value: `${b.returned} ${b.unit}`, color: "#35D08C" },
                      { label: "미반납", value: `${b.remain} ${b.unit}`, color: b.remain > 0 ? "#FB7185" : "#5E86A3" },
                    ].map((s) => (
                      <div key={s.label} style={{ background: "#0F2233", border: "1px solid #1F3B54", borderRadius: 8, padding: "5px 8px", textAlign: "center" }}>
                        <div style={{ fontSize: 10, color: "#5E86A3" }}>{s.label}</div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: s.color, fontFamily: "IBM Plex Mono" }}>{s.value}</div>
                      </div>
                    ))}
                  </div>

                  <div style={{ fontSize: 11, color: "#9FB4C7", marginTop: 8, lineHeight: 1.6 }}>
                    차용자 {b.worker || "-"}<br />
                    차용일 {String(b.at || "").slice(0, 16)}
                    {b.meta.dueDate ? ` · 반납예정 ${b.meta.dueDate}` : ""}
                    {b.meta.note ? <><br />메모: {b.meta.note}</> : null}
                  </div>

                  {!done && (
                    <Btn
                      onClick={() => openReturn(b)}
                      style={{ width: "100%", marginTop: 10, padding: "9px 12px", fontSize: 13, background: "#35D08C", border: "1px solid #35D08C", color: "#0A1622" }}
                    >
                      <RotateCcw size={15} />반납 처리
                    </Btn>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* 반납 팝업 */}
      {returnTarget && (
        <div
          onClick={() => setReturnTarget(null)}
          className="app-modal-overlay"
          style={{
            position: "fixed", inset: 0, background: "rgba(6,14,22,0.78)",
            display: "flex", alignItems: "center", justifyContent: "center", zIndex: 400, padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 380, background: "#0F2233", border: "1px solid #35D08C55", borderRadius: 14, padding: 20 }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, color: "#35D08C", fontWeight: 700, fontSize: 15 }}>
              <RotateCcw size={18} /> 차용 반납
            </div>
            <div style={{ fontSize: 13.5, color: "#C9DAE8", marginBottom: 4 }}>{returnTarget.itemName}</div>
            <div style={{ fontSize: 11, color: "#7F97AC", fontFamily: "IBM Plex Mono", marginBottom: 14 }}>
              차용자 {returnTarget.worker || "-"} · 미반납 {returnTarget.remain}{returnTarget.unit}
            </div>
            <Field label={`반납 수량 (${returnTarget.unit})`}>
              <input
                style={{ ...inputStyle, fontWeight: "bold", color: "#35D08C" }}
                type="number" min="1" max={returnTarget.remain} value={returnQty} autoFocus
                onChange={(e) => setReturnQty(e.target.value)}
              />
            </Field>
            <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
              <Btn variant="ghost" style={{ flex: 1 }} onClick={() => setReturnTarget(null)}>취소</Btn>
              <Btn
                style={{ flex: 2, background: "#35D08C", border: "1px solid #35D08C", color: "#0A1622" }}
                onClick={submitReturn}
                disabled={returnBusy}
              >
                {returnBusy ? "처리 중..." : "반납 확정"}
              </Btn>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
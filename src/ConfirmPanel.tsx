import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { bitable, workspace, type IConfig } from "@lark-base-open/js-sdk";
import {
  MANUAL_FIELDS, REQUIRED_STATES, cellToText, buildChangeList, buildUpdatePayload, countStates,
  fieldByName, missingManualFields, optionList, recordToForm, validateForm, verifyClass,
  type ConfirmForm, type FieldMetaLike, type ManualFieldName, type RowLike,
} from "./confirmLogic";

type CheckItem = { name: string; ok: boolean | null; detail: string };

function errMsg(e: any): string {
  if (!e) return "unknown error";
  if (typeof e === "string") return e;
  const code = e.code ?? e.errorCode ?? e.name ?? "";
  const msg = e.message ?? e.msg ?? (e.error && (e.error.message || e.error)) ?? "";
  const s = typeof msg === "string" ? msg : JSON.stringify(msg);
  return (code ? "[" + code + "] " : "") + (s || String(e));
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getBitableApp(baseToken: string) {
  for (let i = 0; i < 30; i++) {
    try {
      await workspace.getBitableReady?.(baseToken);
    } catch {
      // ignore
    }
    const app = await workspace.getBitable(baseToken);
    if (app) return app;
    await sleep(150);
  }
  return null;
}

function normalizeFields(metas: any[]): FieldMetaLike[] {
  return (metas || []).map((m: any) => ({
    id: String(m.id ?? m.fieldId ?? m.field_id ?? ""),
    name: String(m.name ?? m.fieldName ?? m.field_name ?? ""),
    type: Number(m.type ?? m.fieldType ?? 0),
    property: m.property,
  }));
}

async function readAllRecords(table: any, maxRecords = 2000): Promise<{ total: number; records: RowLike[] }> {
  const out: RowLike[] = [];
  let pageToken: number | undefined = undefined;
  let total = 0;
  for (let guard = 0; guard < 100; guard++) {
    const res: any = await table.getRecordsByPage({ pageSize: 200, ...(pageToken !== undefined ? { pageToken } : {}) });
    total = Number(res?.total ?? total);
    const recs: RowLike[] = res?.records || [];
    out.push(...recs);
    if (!res?.hasMore || out.length >= maxRecords || recs.length === 0) break;
    pageToken = res?.pageToken;
    if (pageToken === undefined) break;
  }
  return { total, records: out.slice(0, maxRecords) };
}

const TABS = ["全部", "待处理", "已确认", "已执行", "部分执行", "未执行", "已取消", "有差异"];
const STATE_CLS: Record<string, string> = {
  待处理: "st-pending", 已确认: "st-confirm", 已执行: "st-done", 部分执行: "st-partial", 未执行: "st-skip", 已取消: "st-skip",
};

export default function ConfirmPanel() {
  const [config, setConfig] = useState<IConfig | null>(null);
  const [baseToken, setBaseToken] = useState("");
  const [tableId, setTableId] = useState("");
  const [tableName, setTableName] = useState("");
  const [fields, setFields] = useState<FieldMetaLike[]>([]);
  const [records, setRecords] = useState<RowLike[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [toast, setToast] = useState("");
  const [tab, setTab] = useState("全部");
  const [batch, setBatch] = useState("全部");
  const [autoRefresh, setAutoRefresh] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ConfirmForm | null>(null);
  const [origForm, setOrigForm] = useState<ConfirmForm | null>(null);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [formWarnings, setFormWarnings] = useState<string[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [changes, setChanges] = useState<{ name: ManualFieldName; from: string; to: string }[]>([]);
  const [saving, setSaving] = useState(false);

  const [showDiag, setShowDiag] = useState(false);
  const [diag, setDiag] = useState<CheckItem[]>([]);

  const tableRef = useRef<any>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const runDiag = useCallback(async (app: any, tid: string) => {
    const items: CheckItem[] = [];
    try {
      items.push({ name: "workspace.getBitable", ok: true, detail: "成功" });
      const editable = await app.base.isEditable();
      const baseEdit = await app.base.getPermission({ entity: "Base", type: "editable" });
      const tableVisible = await app.base.getPermission({ entity: "Table", param: { tableId: tid }, type: "visible" });
      const tableEdit = await app.base.getPermission({ entity: "Table", param: { tableId: tid }, type: "editable" });
      items.push({ name: "权限（当前用户）", ok: null, detail: "isEditable=" + editable + "；Base.editable=" + baseEdit + "；Table.visible=" + tableVisible + "；Table.editable=" + tableEdit });
      const t0 = performance.now();
      const other = await app.base.getTableById("tblMw38iHeKeSOEH");
      const page = await other.getRecordsByPage({ pageSize: 5 });
      items.push({ name: "多表读取（实时库存查询）", ok: true, detail: "total=" + page.total + "，首页 " + (page.records?.length || 0) + " 条，" + Math.round(performance.now() - t0) + "ms" });
    } catch (e) {
      items.push({ name: "诊断", ok: false, detail: errMsg(e) });
    }
    setDiag(items);
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const cfg = await bitable.dashboard.getConfig();
      setConfig(cfg);
      const dc = cfg?.dataConditions?.[0];
      const bt = String(dc?.baseToken || "");
      const tid = String(dc?.tableId || "");
      setBaseToken(bt);
      setTableId(tid);
      if (!bt || !tid) {
        setErr("配置缺少 baseToken / tableId，请在插件配置中重新选择《决策与执行跟踪》");
        return;
      }
      const app = await getBitableApp(bt);
      if (!app) {
        setErr("workspace.getBitable 返回 null：当前无可访问的多维表格上下文");
        return;
      }
      const table = await app.base.getTableById(tid);
      tableRef.current = table;
      const nm = await table.getName().catch(() => "");
      tableNameScoped = String(nm || tid);
      setTableName(tableNameScoped);
      const metas = normalizeFields(await table.getFieldMetaList());
      setFields(metas);
      const { records: recs } = await readAllRecords(table, 2000);
      setRecords(recs);
      if (showDiag) await runDiag(app, tid);
      try { await bitable.dashboard.setRendered(); } catch { /* ignore */ }
    } catch (e) {
      setErr("读取失败：" + errMsg(e));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [runDiag, showDiag]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => { loadData(); }, 60000);
    return () => clearInterval(timer);
  }, [autoRefresh, loadData]);

  const missing = useMemo(() => missingManualFields(fields), [fields]);
  const stateMeta = useMemo(() => fieldByName(fields, "执行状态"), [fields]);
  const reasonMeta = useMemo(() => fieldByName(fields, "调整原因"), [fields]);
  const stateOptions = useMemo(() => {
    const opts = optionList(stateMeta).map((o) => o.name);
    return opts.length > 0 ? opts : REQUIRED_STATES;
  }, [stateMeta]);
  const reasonOptions = useMemo(() => optionList(reasonMeta).map((o) => o.name), [reasonMeta]);

  const batches = useMemo(() => {
    const meta = fieldByName(fields, "批次号");
    const set = new Set<string>();
    for (const r of records) {
      const b = meta ? cellToText(r.fields[meta.id], meta.type).trim() : "";
      if (b) set.add(b);
    }
    return Array.from(set).sort().reverse();
  }, [records, fields]);

  const counts = useMemo(() => countStates(records, fields), [records, fields]);
  const diffCount = useMemo(() => {
    const vm = fieldByName(fields, "验证结果");
    return records.filter((r) => vm && verifyClass(cellToText(r.fields[vm.id], vm.type)) === "warn").length;
  }, [records, fields]);

  const shown = useMemo(() => {
    const bm = fieldByName(fields, "批次号");
    const sm = fieldByName(fields, "执行状态");
    const vm = fieldByName(fields, "验证结果");
    const tm = fieldByName(fields, "类型");
    const mm = fieldByName(fields, "MSKU");
    const list = records.filter((r) => {
      const b = bm ? cellToText(r.fields[bm.id], bm.type).trim() : "";
      const s = sm ? cellToText(r.fields[sm.id], sm.type).trim() : "";
      const v = vm ? cellToText(r.fields[vm.id], vm.type) : "";
      if (batch !== "全部" && b !== batch) return false;
      if (tab === "有差异") return verifyClass(v) === "warn";
      if (tab !== "全部" && s !== tab) return false;
      return true;
    });
    const typeRank = (r: RowLike) => {
      const t = tm ? cellToText(r.fields[tm.id], tm.type) : "";
      return t.includes("采购") || t.includes("下单") ? 0 : 1;
    };
    return list.slice().sort((a, b) => {
      const d = typeRank(a) - typeRank(b);
      if (d !== 0) return d;
      const ma = mm ? cellToText(a.fields[mm.id], mm.type) : "";
      const mb = mm ? cellToText(b.fields[mm.id], mm.type) : "";
      return ma.localeCompare(mb);
    });
  }, [records, fields, batch, tab]);

  // 当前正在编辑的记录（自动刷新后行可能变化，以 recordId 重新取）
  const editingRow = useMemo(() => records.find((r) => r.recordId === editingId) || null, [records, editingId]);

  const openEdit = (row: RowLike) => {
    if (missing.length > 0) {
      setToast("表中缺少必要字段：" + missing.join("、") + "，无法在面板中保存");
      return;
    }
    const f = recordToForm(row, fields);
    setOrigForm(f);
    setForm({ ...f });
    setEditingId(row.recordId);
    setFormErrors([]);
    setFormWarnings([]);
    setConfirmOpen(false);
    setToast("");
  };

  const closeEdit = () => {
    if (saving) return;
    setEditingId(null);
    setForm(null);
    setOrigForm(null);
    setConfirmOpen(false);
    setFormErrors([]);
    setFormWarnings([]);
  };

  const setField = (name: ManualFieldName, value: string) => {
    setForm((prev) => (prev ? { ...prev, [name]: value } : prev));
  };

  const onSaveClick = () => {
    if (!form || !origForm) return;
    const v = validateForm(form, { states: stateOptions, reasons: reasonOptions });
    setFormErrors(v.errors);
    setFormWarnings(v.warnings);
    if (v.errors.length > 0) return;
    const ch = buildChangeList(origForm, form);
    if (ch.length === 0) {
      setFormErrors(["没有修改任何字段"]);
      return;
    }
    const built = buildUpdatePayload(origForm, form, fields);
    if (!built.ok) {
      setFormErrors(built.errors);
      return;
    }
    setChanges(ch);
    setConfirmOpen(true);
  };

  const onConfirmSave = async () => {
    if (!form || !origForm || !editingId) return;
    const built = buildUpdatePayload(origForm, form, fields);
    if (!built.ok) {
      setFormErrors(built.errors);
      setConfirmOpen(false);
      return;
    }
    if (Object.keys(built.payload).length === 0) {
      setFormErrors(["没有需要保存的变更"]);
      setConfirmOpen(false);
      return;
    }
    setSaving(true);
    setFormErrors([]);
    try {
      const table = tableRef.current;
      if (!table) throw new Error("表格上下文已失效，请关闭后重新打开");
      // 仅按 recordId 写回 7 个人工字段白名单内的变更字段；不触碰任何系统字段/验证结果。
      await table.setRecords([{ recordId: editingId, fields: built.payload }]);
      // 乐观更新本地行，避免保存后界面仍显示旧值；稍后延迟重读获取服务端/工作流最新状态
      const localPatch: Record<string, any> = {};
      for (const name of built.changedNames) {
        const meta = fieldByName(fields, name);
        if (meta && Object.prototype.hasOwnProperty.call(built.payload, meta.id)) localPatch[meta.id] = built.payload[meta.id];
      }
      setRecords((prev) => prev.map((r) => (r.recordId === editingId ? { ...r, fields: { ...r.fields, ...localPatch } } : r)));
      const msg = "已保存：" + built.changedNames.join("、") + "（工作流将把回读状态置为「待回读」，本机脚本回读 ERP 后回填验证结果）";
      setConfirmOpen(false);
      setEditingId(null);
      setForm(null);
      setOrigForm(null);
      setToast(msg);
      await sleep(700);
      await loadData();
    } catch (e) {
      setConfirmOpen(false);
      setFormErrors(["保存失败：" + errMsg(e) + "（你的输入仍保留在表单中，可重试或取消）"]);
    } finally {
      setSaving(false);
    }
  };

  const val = (r: RowLike, name: string): string => {
    const meta = fieldByName(fields, name);
    if (!meta) return "—";
    const t = cellToText(r.fields[meta.id], meta.type).trim();
    return t || "—";
  };
  const rawVal = (r: RowLike, name: string): string => {
    const meta = fieldByName(fields, name);
    return meta ? cellToText(r.fields[meta.id], meta.type).trim() : "";
  };

  if (err) {
    return (
      <div className="content">
        <div className="card">
          <h2>LT-US 人工确认</h2>
          <div className="badge err" style={{ marginBottom: 8 }}>{err}</div>
          <div className="row">
            <button onClick={loadData}>重试</button>
            {config && <span className="note">配置：{JSON.stringify(config.dataConditions)}</span>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <div className="header">
        <h1>LT-US 人工确认</h1>
        <span className="badge" title={baseToken}>{tableName || "读取中…"} <span className="mono">{tableId}</span></span>
        <span className="badge">共 {records.length} 条</span>
        <span className="badge">有差异 {diffCount}</span>
        <button onClick={loadData} disabled={loading}>{loading ? "刷新中…" : "刷新"}</button>
        <label className="chk"><input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />60 秒自动刷新</label>
        <button onClick={() => setShowDiag((v) => !v)}>{showDiag ? "隐藏诊断" : "诊断"}</button>
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
      {missing.length > 0 && (
        <div className="banner err">当前绑定的表缺少人工确认字段：{missing.join("、")}。请检查插件绑定的数据表是否为《决策与执行跟踪》。</div>
      )}
      <div className="content">
        {showDiag && (
          <div className="card">
            <h2>诊断信息（只读）</h2>
            <div className="scroll-x">
              <table>
                <tbody>
                  {diag.map((c, i) => (
                    <tr key={i}><td style={{ width: 180 }}>{c.name}</td><td className={c.ok === true ? "result-ok" : c.ok === false ? "result-err" : ""}>{c.ok === true ? "通过" : c.ok === false ? "失败" : "信息"}</td><td>{c.detail}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="card">
          <div className="row" style={{ marginTop: 0 }}>
            <span className="muted">批次：</span>
            <select value={batch} onChange={(e) => setBatch(e.target.value)}>
              <option value="全部">全部（{batches.length}）</option>
              {batches.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
            <span className="muted" style={{ marginLeft: 8 }}>操作说明：点击每行「填写 / 修改」在表单中只写 7 个人工字段；保存后工作流置「回读状态=待回读」，本机脚本回读 ERP 后回填「验证结果」。已确认=已确认执行但尚未执行（ERP 尚未建单）；ERP 已有单据请选「已执行/部分执行」并填单号。</span>
          </div>
          <div className="tabs">
            {TABS.map((t) => {
              const n = t === "全部" ? records.length : t === "有差异" ? diffCount : (counts[t] || 0);
              return (
                <button key={t} className={"tab" + (tab === t ? " active" : "")} onClick={() => setTab(t)}>{t} ({n})</button>
              );
            })}
          </div>
        </div>

        {shown.length === 0 && <div className="card note">当前筛选下没有记录。</div>}
        {shown.map((r) => {
          const state = rawVal(r, "执行状态") || "待处理";
          const verifyText = rawVal(r, "验证结果");
          const vc = verifyClass(verifyText);
          return (
            <div className="rec" key={r.recordId} data-record-id={r.recordId}>
              <div className="rec-head">
                <span className="tag">{val(r, "类型")}</span>
                <b className="mono">{val(r, "MSKU")}</b>
                <span className="rec-name">{val(r, "商品名称")}</span>
                <span className={"state " + (STATE_CLS[state] || "")}>{state}</span>
              </div>
              <div className="rec-grid">
                <div><label>批次号</label><span>{val(r, "批次号")}</span></div>
                <div><label>原始建议量</label><span>{val(r, "原始建议量")}</span></div>
                <div><label>最新建议量</label><span>{val(r, "最新建议量")}</span></div>
                <div><label>人工确认量</label><span className={rawVal(r, "人工确认量") ? "hl" : ""}>{val(r, "人工确认量")}</span></div>
                <div><label>实际执行量</label><span className={rawVal(r, "实际执行量") ? "hl" : ""}>{val(r, "实际执行量")}</span></div>
                <div><label>实际采购单号/发货单号</label><span>{val(r, "实际采购单号/发货单号")}</span></div>
                <div><label>实际执行日期</label><span>{rawVal(r, "实际执行日期") ? rawVal(r, "实际执行日期").slice(0, 10) : "—"}</span></div>
                <div><label>调整原因</label><span>{val(r, "调整原因")}</span></div>
                <div><label>人工备注</label><span>{val(r, "人工备注")}</span></div>
                <div><label>回读状态</label><span>{val(r, "回读状态")}</span></div>
                <div><label>验证时间</label><span>{val(r, "验证时间")}</span></div>
              </div>
              <div className={"verify " + vc}>
                <b>{vc === "pending" ? "验证结果（待回读）" : "验证结果"}</b>
                <span>{verifyText || "尚未回读（保存人工字段后由本机脚本回读 ERP 回填）"}</span>
              </div>
              <div className="rec-actions">
                <button className="primary" onClick={() => openEdit(r)} disabled={missing.length > 0}>填写 / 修改人工确认</button>
              </div>
            </div>
          );
        })}
      </div>

      {form && origForm && editingRow && (
        <div className="modal-mask" role="dialog" aria-modal="true">
          <div className="modal">
            <div className="modal-head">
              <h3>人工确认 · {val(editingRow, "类型")} {val(editingRow, "MSKU")}</h3>
              <button className="icon-btn" onClick={closeEdit} disabled={saving} aria-label="关闭">×</button>
            </div>
            <div className="modal-sub">{val(editingRow, "商品名称")} ｜ 原始建议量 {val(editingRow, "原始建议量")} ｜ 最新建议量 {val(editingRow, "最新建议量")}</div>

            {confirmOpen ? (
              <div>
                <div className="confirm-box">
                  <b>确认保存以下修改？</b>
                  <table>
                    <thead><tr><th>字段</th><th>旧值</th><th>新值</th></tr></thead>
                    <tbody>
                      {changes.map((c) => (
                        <tr key={c.name}><td>{c.name}</td><td>{c.from}</td><td className="hl">{c.to}</td></tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="note">保存后，工作流会把「回读状态」置为「待回读」；本机脚本只读回读 ERP 后写回「验证结果」「验证时间」。不会改写系统字段或 ERP。</div>
                </div>
                <div className="modal-foot">
                  <button onClick={() => setConfirmOpen(false)} disabled={saving}>返回修改</button>
                  <button className="primary" onClick={onConfirmSave} disabled={saving}>{saving ? "保存中…" : "确认保存"}</button>
                </div>
              </div>
            ) : (
              <div>
                <div className="form-grid">
                  <div className="field">
                    <label>执行状态 *</label>
                    <select value={form.执行状态} onChange={(e) => setField("执行状态", e.target.value)}>
                      <option value="">请选择</option>
                      {stateOptions.map((o) => <option key={o} value={o}>{o}</option>)}
                    </select>
                    <span className="hint">已确认=已确认执行但尚未执行（ERP 尚未建单）；已执行=ERP 已完成；部分执行=部分完成；未执行/已取消=不执行</span>
                  </div>
                  <div className="field">
                    <label>人工确认量（件）</label>
                    <input type="number" min={0} step="any" inputMode="decimal" value={form.人工确认量} onChange={(e) => setField("人工确认量", e.target.value)} placeholder="如 100" />
                    <span className="hint">执行状态为已确认/已执行/部分执行时必填且 &gt; 0</span>
                  </div>
                  <div className="field">
                    <label>实际执行量（件）</label>
                    <input type="number" min={0} step="any" inputMode="decimal" value={form.实际执行量} onChange={(e) => setField("实际执行量", e.target.value)} placeholder="ERP 实际下单/发货件数，无则留空" />
                  </div>
                  <div className="field">
                    <label>实际采购单号/发货单号</label>
                    <input type="text" value={form["实际采购单号/发货单号"]} onChange={(e) => setField("实际采购单号/发货单号", e.target.value)} placeholder="PO 单号或发货单号，多个用逗号/空格分隔" />
                  </div>
                  <div className="field">
                    <label>实际执行日期</label>
                    <input type="date" value={form.实际执行日期} onChange={(e) => setField("实际执行日期", e.target.value)} />
                    <span className="hint">实际下单 / 实际发出日期（当日 08:00 后新执行会先标「⏳ 待新快照」，次日自动复核）</span>
                  </div>
                  <div className="field">
                    <label>调整原因</label>
                    <select value={form.调整原因} onChange={(e) => setField("调整原因", e.target.value)}>
                      <option value="">（不选）</option>
                      {reasonOptions.map((o) => <option key={o} value={o}>{o}</option>)}
                    </select>
                  </div>
                  <div className="field" style={{ gridColumn: "1 / -1" }}>
                    <label>人工备注</label>
                    <textarea rows={2} value={form.人工备注} onChange={(e) => setField("人工备注", e.target.value)} placeholder="与建议不一致的原因、部分执行说明等" />
                  </div>
                </div>
                {formWarnings.length > 0 && (
                  <div className="banner warn"><b>提示：</b>{formWarnings.join("；")}</div>
                )}
                {formErrors.length > 0 && (
                  <div className="banner err"><b>校验未通过：</b>{formErrors.join("；")}</div>
                )}
                <div className="modal-foot">
                  <button onClick={closeEdit} disabled={saving}>取消</button>
                  <button className="primary" onClick={onSaveClick} disabled={saving}>保存并确认</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

let tableNameScoped = "";

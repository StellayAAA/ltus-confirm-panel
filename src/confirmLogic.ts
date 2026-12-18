/**
 * 人工确认面板的纯逻辑（不依赖飞书 SDK，便于单测）。
 * 唯一允许写回的字段白名单 = 7 个人工字段；系统字段/验证结果等一律不可写。
 */

export type ManualFieldName =
  | "执行状态"
  | "人工确认量"
  | "实际执行量"
  | "实际采购单号/发货单号"
  | "实际执行日期"
  | "调整原因"
  | "人工备注";

export type FieldKind = "select" | "number" | "text" | "date";

export const MANUAL_FIELDS: { name: ManualFieldName; kind: FieldKind }[] = [
  { name: "执行状态", kind: "select" },
  { name: "人工确认量", kind: "number" },
  { name: "实际执行量", kind: "number" },
  { name: "实际采购单号/发货单号", kind: "text" },
  { name: "实际执行日期", kind: "date" },
  { name: "调整原因", kind: "select" },
  { name: "人工备注", kind: "text" },
];

/** 禁止写入的已知系统/流程字段（额外保护；真正写回只会从 MANUAL_FIELDS 取值）。 */
export const PROTECTED_FIELDS = [
  "批次号", "类型", "站点", "品牌", "商品名称", "SKU", "MSKU",
  "原始建议量", "最新建议量", "生成日期",
  "验证结果", "回读状态", "验证时间",
];

export const REQUIRED_STATES = ["待处理", "已确认", "已执行", "部分执行", "未执行", "已取消"];
export const STATES_NEED_CONFIRM_QTY = ["已确认", "已执行", "部分执行"];

export interface FieldMetaLike {
  id: string;
  name: string;
  type: number;
  property?: any;
}

export interface RowLike {
  recordId: string;
  fields: Record<string, any>;
}

export interface ConfirmForm {
  执行状态: string;
  人工确认量: string;
  实际执行量: string;
  "实际采购单号/发货单号": string;
  实际执行日期: string;
  调整原因: string;
  人工备注: string;
}

export function cellToText(v: any, type?: number): string {
  if (v === null || v === undefined) return "";
  if (type === 5 && typeof v === "number") {
    try {
      return new Date(v).toLocaleString("zh-CN", { hour12: false });
    } catch {
      return String(v);
    }
  }
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
  if (typeof v === "boolean") return v ? "✓" : "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((x) => cellToText(x, type)).join("");
  if (typeof v === "object") {
    if ("text" in v) return String((v as any).text ?? "");
    if ("name" in v) return String((v as any).name ?? "");
    if ("value" in v) return cellToText((v as any).value, type);
    return JSON.stringify(v).slice(0, 160);
  }
  return String(v);
}

export function optionList(meta?: FieldMetaLike): { id: string; name: string }[] {
  const opts = (meta && meta.property && meta.property.options) || [];
  return opts.map((o: any) => ({ id: String(o.id ?? ""), name: String(o.name ?? o.text ?? "") })).filter((o: { name: string }) => o.name);
}

export function fieldByName(fields: FieldMetaLike[], name: string): FieldMetaLike | undefined {
  return fields.find((f) => f.name === name);
}

export function missingManualFields(fields: FieldMetaLike[]): string[] {
  return MANUAL_FIELDS.filter((f) => !fieldByName(fields, f.name)).map((f) => f.name);
}

export function dateInputToMs(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "").trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(y, mo - 1, d, 0, 0, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt.getTime();
}

export function msToDateInput(v: any): string {
  if (v === null || v === undefined || v === "") return "";
  const n = typeof v === "number" ? v : Date.parse(String(v));
  if (!Number.isFinite(n)) return "";
  const d = new Date(n);
  const pad = (x: number) => String(x).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

export function recordToForm(row: RowLike, fields: FieldMetaLike[]): ConfirmForm {
  const get = (name: string) => {
    const meta = fieldByName(fields, name);
    if (!meta) return "";
    return row.fields[meta.id];
  };
  return {
    执行状态: cellToText(get("执行状态"), fieldByName(fields, "执行状态")?.type).trim(),
    人工确认量: cellToText(get("人工确认量"), 2).trim(),
    实际执行量: cellToText(get("实际执行量"), 2).trim(),
    "实际采购单号/发货单号": cellToText(get("实际采购单号/发货单号"), 1).trim(),
    实际执行日期: msToDateInput(get("实际执行日期")),
    调整原因: cellToText(get("调整原因"), fieldByName(fields, "调整原因")?.type).trim(),
    人工备注: cellToText(get("人工备注"), 1).trim(),
  };
}

export function validateForm(
  form: ConfirmForm,
  opts: { states: string[]; reasons: string[] }
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const state = (form.执行状态 || "").trim();
  if (!state) errors.push("请选择执行状态");
  else if (opts.states.length > 0 && !opts.states.includes(state)) errors.push("执行状态不在允许的选项内：" + state);

  const numCheck = (label: string, raw: string): number | null => {
    const s = (raw || "").trim();
    if (s === "") return null;
    if (!/^\d+(\.\d+)?$/.test(s)) {
      errors.push(label + " 必须是非负数字");
      return null;
    }
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) {
      errors.push(label + " 必须是非负数字");
      return null;
    }
    return n;
  };
  const confirmed = numCheck("人工确认量", form.人工确认量);
  const actual = numCheck("实际执行量", form.实际执行量);
  if (STATES_NEED_CONFIRM_QTY.includes(state) && (confirmed === null || confirmed <= 0)) {
    errors.push("执行状态为「" + state + "」时，人工确认量必须大于 0");
  }
  if (state === "已执行" && actual === null) warnings.push("执行状态为已执行，但未填写实际执行量（将按 ERP 证据量计入）");
  if (state === "已执行" && !(form.实际执行日期 || "").trim()) warnings.push("执行状态为已执行，但未填写实际执行日期");

  const dateRaw = (form.实际执行日期 || "").trim();
  if (dateRaw && dateInputToMs(dateRaw) === null) errors.push("实际执行日期格式应为 YYYY-MM-DD");

  const reason = (form.调整原因 || "").trim();
  if (reason && opts.reasons.length > 0 && !opts.reasons.includes(reason)) errors.push("调整原因不在允许的选项内：" + reason);

  if ((form["实际采购单号/发货单号"] || "").trim().length > 300) errors.push("实际采购单号/发货单号过长（最多 300 字符）");
  if ((form.人工备注 || "").trim().length > 1000) errors.push("人工备注过长（最多 1000 字符）");
  if (state === "未执行" || state === "已取消") {
    if (confirmed !== null && confirmed > 0) warnings.push("状态为「" + state + "」，但人工确认量 > 0，请确认是否填写有误");
  }
  return { errors, warnings };
}

function normNumberStr(s: string): string {
  const t = (s || "").trim();
  if (t === "") return "";
  const n = Number(t);
  return Number.isFinite(n) ? String(n) : t;
}

function sameValue(name: ManualFieldName, a: string, b: string): boolean {
  if (name === "人工确认量" || name === "实际执行量") return normNumberStr(a) === normNumberStr(b);
  return (a || "").trim() === (b || "").trim();
}

export function buildChangeList(orig: ConfirmForm, next: ConfirmForm): { name: ManualFieldName; from: string; to: string }[] {
  const out: { name: ManualFieldName; from: string; to: string }[] = [];
  for (const f of MANUAL_FIELDS) {
    const a = orig[f.name] || "";
    const b = next[f.name] || "";
    if (!sameValue(f.name, a, b)) out.push({ name: f.name, from: a.trim() === "" ? "—" : a.trim(), to: b.trim() === "" ? "—" : b.trim() });
  }
  return out;
}

export interface BuildPayloadResult {
  ok: boolean;
  errors: string[];
  payload: Record<string, any>; // fieldId -> cell value
  changedNames: string[];
}

/** 只从 7 个人工字段白名单构建 setRecords 载荷；空值写 null（清空）。 */
export function buildUpdatePayload(
  orig: ConfirmForm,
  next: ConfirmForm,
  fields: FieldMetaLike[]
): BuildPayloadResult {
  const errors: string[] = [];
  const payload: Record<string, any> = {};
  const changedNames: string[] = [];
  const protectedIds = new Set(fields.filter((f) => PROTECTED_FIELDS.includes(f.name)).map((f) => f.id));

  for (const f of MANUAL_FIELDS) {
    if (sameValue(f.name, orig[f.name] || "", next[f.name] || "")) continue;
    const meta = fieldByName(fields, f.name);
    if (!meta) { errors.push("表中缺少字段：" + f.name); continue; }
    if (protectedIds.has(meta.id)) { errors.push("拒绝写入受保护字段：" + f.name); continue; }
    const raw = (next[f.name] || "").trim();
    let value: any;
    if (f.kind === "select") {
      if (raw === "") value = null;
      else {
        const opt = optionList(meta).find((o) => o.name === raw);
        if (!opt) { errors.push("字段「" + f.name + "」找不到选项：" + raw); continue; }
        value = { id: opt.id, text: opt.name };
      }
    } else if (f.kind === "number") {
      if (raw === "") value = null;
      else {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) { errors.push("字段「" + f.name + "」不是合法非负数字"); continue; }
        value = n;
      }
    } else if (f.kind === "date") {
      if (raw === "") value = null;
      else {
        const ms = dateInputToMs(raw);
        if (ms === null) { errors.push("字段「" + f.name + "」日期不合法"); continue; }
        value = ms;
      }
    } else {
      value = raw === "" ? null : raw;
    }
    payload[meta.id] = value;
    changedNames.push(f.name);
  }
  // 最终安全断言：载荷 key 必须全部来自人工字段白名单字段 id
  const allowedIds = new Set(MANUAL_FIELDS.map((f) => fieldByName(fields, f.name)?.id).filter(Boolean) as string[]);
  for (const key of Object.keys(payload)) {
    if (!allowedIds.has(key) || protectedIds.has(key)) errors.push("载荷包含非白名单字段 id：" + key);
  }
  return { ok: errors.length === 0, errors, payload, changedNames };
}

export function verifyClass(text: string): "pending" | "ok" | "warn" | "other" {
  const t = (text || "").trim();
  if (!t) return "pending";
  if (t.startsWith("✅")) return "ok";
  if (t.startsWith("⚠")) return "warn";
  return "other";
}

export function countStates(records: RowLike[], fields: FieldMetaLike[]): Record<string, number> {
  const meta = fieldByName(fields, "执行状态");
  const out: Record<string, number> = {};
  for (const r of records) {
    const s = meta ? cellToText(r.fields[meta.id], meta.type).trim() : "";
    const key = s || "未填";
    out[key] = (out[key] || 0) + 1;
  }
  return out;
}

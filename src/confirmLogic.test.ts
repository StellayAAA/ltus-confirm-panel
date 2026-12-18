import { describe, expect, it } from "vitest";
import {
  buildChangeList, buildUpdatePayload, cellToText, countStates, dateInputToMs, msToDateInput,
  missingManualFields, optionList, recordToForm, validateForm, verifyClass,
  type ConfirmForm, type FieldMetaLike, type RowLike,
} from "./confirmLogic";

const FIELDS: FieldMetaLike[] = [
  { id: "f_batch", name: "批次号", type: 1 },
  { id: "f_type", name: "类型", type: 3, property: { options: [{ id: "o1", name: "采购下单" }, { id: "o2", name: "出货" }] } },
  { id: "f_msku", name: "MSKU", type: 1 },
  { id: "f_name", name: "商品名称", type: 1 },
  { id: "f_orig", name: "原始建议量", type: 2 },
  { id: "f_latest", name: "最新建议量", type: 2 },
  { id: "f_gen", name: "生成日期", type: 5 },
  { id: "f_state", name: "执行状态", type: 3, property: { options: [{ id: "os1", name: "待处理" }, { id: "os2", name: "已确认" }, { id: "os3", name: "已执行" }, { id: "os4", name: "部分执行" }, { id: "os5", name: "未执行" }, { id: "os6", name: "已取消" }] } },
  { id: "f_conf", name: "人工确认量", type: 2 },
  { id: "f_actual", name: "实际执行量", type: 2 },
  { id: "f_doc", name: "实际采购单号/发货单号", type: 1 },
  { id: "f_date", name: "实际执行日期", type: 5 },
  { id: "f_reason", name: "调整原因", type: 3, property: { options: [{ id: "or1", name: "交期变化" }, { id: "or2", name: "人工经验" }] } },
  { id: "f_note", name: "人工备注", type: 1 },
  { id: "f_verify", name: "验证结果", type: 1 },
  { id: "f_flag", name: "回读状态", type: 3, property: { options: [{ id: "of1", name: "待回读" }, { id: "of2", name: "已回读" }] } },
  { id: "f_time", name: "验证时间", type: 5 },
  { id: "f_fp", name: "回读指纹", type: 1 },
];

const STATES = ["待处理", "已确认", "已执行", "部分执行", "未执行", "已取消"];
const REASONS = ["交期变化", "人工经验"];

function emptyForm(over: Partial<ConfirmForm> = {}): ConfirmForm {
  return { 执行状态: "", 人工确认量: "", 实际执行量: "", "实际采购单号/发货单号": "", 实际执行日期: "", 调整原因: "", 人工备注: "", ...over };
}

function baseRow(): RowLike {
  return {
    recordId: "rec1",
    fields: {
      f_batch: "20261217", f_type: [{ id: "o1", text: "采购下单" }], f_msku: "A-6045V-09US", f_name: "毛毡6044水灰",
      f_orig: 43.4, f_latest: 100, f_gen: 1797560000000,
      f_state: [{ id: "os1", text: "待处理" }], f_conf: null, f_actual: null, f_doc: null,
      f_date: null, f_reason: null, f_note: null, f_verify: null, f_flag: null, f_time: null,
    },
  };
}

describe("confirmLogic", () => {
  it("optionList 解析单选选项", () => {
    const m = FIELDS.find((f) => f.name === "执行状态");
    expect(optionList(m).map((o) => o.name)).toEqual(STATES);
  });

  it("missingManualFields 检测缺失字段", () => {
    expect(missingManualFields(FIELDS)).toEqual([]);
    expect(missingManualFields(FIELDS.filter((f) => f.name !== "人工备注"))).toEqual(["人工备注"]);
  });

  it("日期转换", () => {
    const ms = dateInputToMs("2026-12-18");
    expect(ms).not.toBeNull();
    expect(msToDateInput(ms)).toBe("2026-12-18");
    expect(dateInputToMs("2026-02-30")).toBeNull();
    expect(dateInputToMs("2026/12/18")).toBeNull();
    expect(msToDateInput(null)).toBe("");
  });

  it("recordToForm 读取现有值", () => {
    const row = baseRow();
    row.fields.f_note = "旧备注";
    row.fields.f_conf = 100;
    row.fields.f_state = [{ id: "os2", text: "已确认" }];
    const f = recordToForm(row, FIELDS);
    expect(f.执行状态).toBe("已确认");
    expect(f.人工确认量).toBe("100");
    expect(f.人工备注).toBe("旧备注");
    expect(f.实际执行日期).toBe("");
  });

  it("validateForm 拦截非法输入", () => {
    let v = validateForm(emptyForm(), { states: STATES, reasons: REASONS });
    expect(v.errors).toContain("请选择执行状态");
    v = validateForm(emptyForm({ 执行状态: "已确认" }), { states: STATES, reasons: REASONS });
    expect(v.errors.join("")).toContain("人工确认量必须大于 0");
    v = validateForm(emptyForm({ 执行状态: "已确认", 人工确认量: "abc" }), { states: STATES, reasons: REASONS });
    expect(v.errors.join("")).toContain("必须是非负数字");
    v = validateForm(emptyForm({ 执行状态: "已确认", 人工确认量: "-5" }), { states: STATES, reasons: REASONS });
    expect(v.errors.length).toBeGreaterThan(0);
    v = validateForm(emptyForm({ 执行状态: "已确认", 人工确认量: "10", 实际执行日期: "2026-13-01", 调整原因: "不存在" }), { states: STATES, reasons: REASONS });
    expect(v.errors.join("")).toContain("实际执行日期格式");
    expect(v.errors.join("")).toContain("调整原因不在允许的选项内");
    v = validateForm(emptyForm({ 执行状态: "已执行", 人工确认量: "100", 实际执行量: "100" }), { states: STATES, reasons: REASONS });
    expect(v.errors).toEqual([]);
    expect(v.warnings.join("")).toContain("未填写实际执行日期");
    v = validateForm(emptyForm({ 执行状态: "已确认", 人工确认量: "10", 调整原因: "交期变化" }), { states: STATES, reasons: REASONS });
    expect(v.errors).toEqual([]);
  });

  it("buildChangeList 只列变更字段", () => {
    const orig = emptyForm({ 执行状态: "待处理" });
    const next = emptyForm({ 执行状态: "已确认", 人工确认量: "100", 人工备注: " 说明 " });
    const ch = buildChangeList(orig, next);
    expect(ch.map((c) => c.name)).toEqual(["执行状态", "人工确认量", "人工备注"]);
    expect(ch.find((c) => c.name === "人工备注")!.to).toBe("说明");
    expect(buildChangeList(orig, { ...orig })).toEqual([]);
  });

  it("buildUpdatePayload 只写 7 个人工字段白名单并正确编码", () => {
    const orig = recordToForm(baseRow(), FIELDS);
    const next: ConfirmForm = {
      ...orig, 执行状态: "已确认", 人工确认量: "100", 实际执行量: "100", "实际采购单号/发货单号": " PO1,PO2 ",
      实际执行日期: "2026-12-18", 调整原因: "交期变化", 人工备注: "  已与运营确认  ",
    };
    const res = buildUpdatePayload(orig, next, FIELDS);
    expect(res.ok).toBe(true);
    expect(res.changedNames).toEqual(["执行状态", "人工确认量", "实际执行量", "实际采购单号/发货单号", "实际执行日期", "调整原因", "人工备注"]);
    expect(res.payload.f_state).toEqual({ id: "os2", text: "已确认" });
    expect(res.payload.f_conf).toBe(100);
    expect(res.payload.f_actual).toBe(100);
    expect(res.payload.f_doc).toBe("PO1,PO2");
    expect(res.payload.f_date).toBe(dateInputToMs("2026-12-18"));
    expect(res.payload.f_reason).toEqual({ id: "or1", text: "交期变化" });
    expect(res.payload.f_note).toBe("已与运营确认");
    // 系统字段/验证结果绝不出现在载荷中
    for (const bad of ["f_batch", "f_type", "f_msku", "f_name", "f_orig", "f_latest", "f_gen", "f_verify", "f_flag", "f_time", "f_fp"]) {
      expect(res.payload).not.toHaveProperty(bad);
    }
  });

  it("buildUpdatePayload 清空字段写 null、找不到选项报错、无修改为空载荷", () => {
    const row = baseRow();
    row.fields.f_note = "旧";
    row.fields.f_conf = 50;
    const orig = recordToForm(row, FIELDS);
    const cleared = buildUpdatePayload(orig, { ...orig, 人工备注: "", 人工确认量: "" }, FIELDS);
    expect(cleared.ok).toBe(true);
    expect(cleared.payload.f_note).toBeNull();
    expect(cleared.payload.f_conf).toBeNull();
    const bad = buildUpdatePayload(orig, { ...orig, 执行状态: "不存在的状态" }, FIELDS);
    expect(bad.ok).toBe(false);
    expect(bad.errors.join("")).toContain("找不到选项");
    const none = buildUpdatePayload(orig, { ...orig }, FIELDS);
    expect(none.ok).toBe(true);
    expect(none.payload).toEqual({});
  });

  it("verifyClass 与 countStates", () => {
    expect(verifyClass("")).toBe("pending");
    expect(verifyClass("✅ 已回读｜x")).toBe("ok");
    expect(verifyClass("⚠️ 需核对｜x")).toBe("warn");
    expect(verifyClass("⏳ 待新快照")).toBe("other");
    const rows = [baseRow(), { ...baseRow(), recordId: "rec2", fields: { ...baseRow().fields, f_state: [{ id: "os3", text: "已执行" }] } }];
    expect(countStates(rows, FIELDS)).toEqual({ 待处理: 1, 已执行: 1 });
  });
});

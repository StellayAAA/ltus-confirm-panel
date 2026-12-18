import { useCallback, useEffect, useState } from "react";
import {
  bitable, workspace, DashboardState, SourceType, type IConfig, type IDataCondition,
} from "@lark-base-open/js-sdk";
import ConfirmPanel from "./ConfirmPanel";

type BaseInfo = { name: string; token: string; url?: string };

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

const TARGET_TABLE_HINT = "决策与执行跟踪";

function ConfigPanel() {
  const [config, setConfig] = useState<IConfig | null>(null);
  const [query, setQuery] = useState("");
  const [bases, setBases] = useState<BaseInfo[]>([]);
  const [baseToken, setBaseToken] = useState("");
  const [tables, setTables] = useState<{ id: string; name: string }[]>([]);
  const [tableId, setTableId] = useState("");
  const [status, setStatus] = useState("");
  const [preview, setPreview] = useState("");

  const loadBases = useCallback(async (q: string) => {
    try {
      const res: any = await workspace.getBaseList({ query: q });
      const list: BaseInfo[] = (res?.base_list || []).map((b: any) => ({
        name: String(b.name ?? ""),
        token: String(b.token ?? b.baseToken ?? ""),
        url: b.url,
      }));
      setBases(list);
    } catch (e) {
      setStatus("读取多维表格列表失败：" + errMsg(e));
    }
  }, []);

  useEffect(() => {
    (async () => {
      let cfg: IConfig | null = null;
      try {
        cfg = await bitable.dashboard.getConfig();
      } catch {
        cfg = null;
      }
      setConfig(cfg);
      const dc0 = cfg?.dataConditions?.[0];
      if (dc0?.baseToken) setBaseToken(dc0.baseToken);
      if (dc0?.tableId) setTableId(dc0.tableId);
      await loadBases("");
    })();
  }, [loadBases]);

  useEffect(() => {
    if (!baseToken) {
      setTables([]);
      return;
    }
    (async () => {
      try {
        const app = await getBitableApp(baseToken);
        if (!app) {
          setStatus("getBitable 返回 null（可能尚未授权读取该多维表格）");
          setTables([]);
          return;
        }
        const metas: any[] = await app.base.getTableMetaList();
        const list = metas.map((m: any) => ({ id: String(m.id), name: String(m.name) }));
        setTables(list);
        if (!tableId) {
          const hit = list.find((t) => t.name.includes(TARGET_TABLE_HINT));
          if (hit) setTableId(hit.id);
        }
      } catch (e) {
        setStatus("读取数据表列表失败：" + errMsg(e));
        setTables([]);
      }
    })();
  }, [baseToken]);

  useEffect(() => {
    if (!baseToken || !tableId) {
      setPreview("");
      return;
    }
    (async () => {
      const cond: IDataCondition = { baseToken, tableId, dataRange: { type: SourceType.ALL } };
      try {
        const data: any = await bitable.dashboard.getPreviewData(cond);
        setPreview("预览数据行数：" + (Array.isArray(data) ? data.length : 0));
      } catch (e) {
        setPreview("预览接口不可用（创建态属正常）：" + errMsg(e));
      }
    })();
  }, [baseToken, tableId]);

  const save = async () => {
    if (!baseToken || !tableId) {
      setStatus("请先选择多维表格和数据表");
      return;
    }
    const chosen = tables.find((t) => t.id === tableId);
    if (chosen && !chosen.name.includes(TARGET_TABLE_HINT)) {
      const ok = window.confirm("当前选择的表是「" + chosen.name + "」，不是《决策与执行跟踪》。人工确认面板需要绑定《决策与执行跟踪》，仍要保存吗？");
      if (!ok) return;
    }
    setStatus("保存中…");
    try {
      const cond: IDataCondition = { baseToken, tableId, dataRange: { type: SourceType.ALL } };
      const ok = await bitable.dashboard.saveConfig({ dataConditions: [cond], customConfig: { mode: "confirm-panel" } });
      setStatus(ok ? "已保存配置" : "saveConfig 返回 false");
      try { await bitable.dashboard.setRendered(); } catch { /* ignore */ }
    } catch (e) {
      setStatus("保存失败：" + errMsg(e));
    }
  };

  return (
    <div className="config">
      <div className="preview">
        <h2 style={{ marginTop: 0, fontSize: 14 }}>LT-US 人工确认面板（配置）</h2>
        <p className="note">
          当前状态：{String(bitable.dashboard.state)}。请选择多维表格《LT-US 需求预测结果》与数据表《决策与执行跟踪》。展示态只写 7 个人工确认字段，系统字段/验证结果只读。
        </p>
        <div className="kv">
          <div className="k">已选多维表格</div>
          <div className="mono">{bases.find((b) => b.token === baseToken)?.name || baseToken || "—"}</div>
          <div className="k">已选数据表</div>
          <div>{tables.find((t) => t.id === tableId)?.name || "—"} <span className="mono muted">{tableId}</span></div>
          <div className="k">预览</div>
          <div>{preview || "—"}</div>
          <div className="k">配置信息</div>
          <div className="mono">{config ? JSON.stringify(config.dataConditions) : "（创建态尚无已保存配置）"}</div>
        </div>
      </div>
      <div className="settings">
        <h3 style={{ marginTop: 0, fontSize: 14 }}>插件配置</h3>
        <div className="field">
          <label>搜索多维表格</label>
          <div className="row" style={{ margin: 0 }}>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="输入名称关键词" />
            <button onClick={() => loadBases(query)}>搜索</button>
          </div>
        </div>
        <div className="field">
          <label>多维表格（{bases.length}）</label>
          <select value={baseToken} onChange={(e) => { setBaseToken(e.target.value); setTableId(""); setStatus(""); }}>
            <option value="">请选择</option>
            {bases.map((b) => <option key={b.token} value={b.token}>{b.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label>数据表（{tables.length}）</label>
          <select value={tableId} onChange={(e) => setTableId(e.target.value)}>
            <option value="">请选择</option>
            {tables.map((t) => <option key={t.id} value={t.id}>{t.name}（{t.id}）</option>)}
          </select>
        </div>
        <p className="note">绑定《决策与执行跟踪》后，展示态按批次展示人工确认与回读验证结果。</p>
        <button className="primary" onClick={save} disabled={!baseToken || !tableId}>保存配置</button>
        <div className="note" style={{ marginTop: 8 }}>{status}</div>
      </div>
    </div>
  );
}

export default function App() {
  const state = bitable.dashboard.state;
  if (state === DashboardState.View || state === DashboardState.FullScreen) {
    return <ConfirmPanel />;
  }
  return <ConfigPanel />;
}

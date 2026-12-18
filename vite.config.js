import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 飞书应用插件要求：纯前端静态项目必须写 base: './'，否则部署失败。
// Phase 0 加固：开发服务器仅监听回环地址 127.0.0.1，不启用跨域，不包含任何数据上报/写回接口。
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5178, strictPort: true },
});

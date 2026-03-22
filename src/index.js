import { config as loadEnv } from "dotenv";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

loadEnv();

const REQUEST_TIMEOUT_MS = Number.isFinite(Number(process.env.AUTODATA_REQUEST_TIMEOUT_MS))
  ? Number(process.env.AUTODATA_REQUEST_TIMEOUT_MS)
  : 15000;
const AUTODATA_BASE_URL = (process.env.AUTODATA_BASE_URL || "").trim().replace(/\/$/, "");
const AUTODATA_ACCESS_TOKEN = (process.env.AUTODATA_ACCESS_TOKEN || "").trim();

/** 最大允许查询天数（约半年） */
const MAX_DAYS = 184;

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式须为 yyyy-MM-dd");

function parseUtcDate(s) {
  return new Date(s + "T00:00:00Z");
}

function daysBetween(start, end) {
  return Math.round((parseUtcDate(end) - parseUtcDate(start)) / 86400000);
}

const dailyInputSchema = z
  .object({
    remark: z.string().min(1, "remark 不能为空"),
    merchantCodeDisplayName: z.string().min(1, "merchantCodeDisplayName 不能为空"),
    startDt: dateSchema,
    endDt: dateSchema,
    onlyDailyTask: z.boolean().optional().default(true),
  })
  .refine((d) => parseUtcDate(d.startDt) <= parseUtcDate(d.endDt), {
    message: "startDt 不得晚于 endDt",
  })
  .refine((d) => daysBetween(d.startDt, d.endDt) <= MAX_DAYS, {
    message: `查询范围不得超过 ${MAX_DAYS} 天（约半年）`,
  });

const monthInputSchema = z.object({
  remark: z.string().min(1, "remark 不能为空"),
  merchantCodeDisplayName: z.string().min(1, "merchantCodeDisplayName 不能为空"),
  year: z.number().int().min(2000).max(9999),
  month: z.number().int().min(1).max(12),
});

function toYmd(year, month, day) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function getMonthDateRange(year, month) {
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    startDt: toYmd(year, month, 1),
    endDt: toYmd(year, month, days),
  };
}

function getApiConfigOrThrow() {
  const baseUrl = AUTODATA_BASE_URL;
  const accessToken = AUTODATA_ACCESS_TOKEN;

  if (!baseUrl || !accessToken) {
    throw new Error(
      "AutoData 配置缺失：请在环境变量中设置 AUTODATA_BASE_URL 和 AUTODATA_ACCESS_TOKEN。"
    );
  }

  return { baseUrl, accessToken };
}

function getFetchErrorDetail(err) {
  if (err?.name === "AbortError") {
    return `请求超时（>${REQUEST_TIMEOUT_MS}ms）`;
  }

  const causeMessage = err?.cause?.message || "";
  const code = err?.cause?.code || err?.code || "";
  const pieces = [err?.message, causeMessage, code].filter(Boolean);
  return pieces.length ? pieces.join(" | ") : "未知网络错误";
}

async function fetchOrThrow(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } catch (err) {
    const detail = getFetchErrorDetail(err);
    throw new Error(
      `请求 AutoData 接口失败: ${url}\n详情: ${detail}\n请检查环境变量 AUTODATA_BASE_URL/AUTODATA_ACCESS_TOKEN、网络连通性与证书。`
    );
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveMerchantCode(displayName) {
  const { baseUrl, accessToken } = getApiConfigOrThrow();
  const url = `${baseUrl}/configs/merchant-code-mappings`;
  const resp = await fetchOrThrow(url, {
    method: "GET",
    headers: { "X-Access-Token": accessToken },
  });

  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`获取商户映射失败 HTTP ${resp.status}: ${text}`);
  }

  const list = JSON.parse(text);
  const match = list.find((item) => item.merchantCodeDisplayName === displayName);
  if (!match) {
    const names = list.map((i) => i.merchantCodeDisplayName).join("、");
    throw new Error(`找不到商户显示名称 \"${displayName}\"，可用值：${names || "（暂无数据）"}`);
  }

  return match.merchantCode;
}

function localizeRecord(record) {
  const FIELD_LABELS = {
    totalExposurePv: "曝光量 PV 总数",
    totalExposureIp: "曝光量 IP 总数",
    totalExposureUv: "曝光量 UV 总数",
    totalClickPv: "点击量 PV 总数",
    totalClickIp: "点击量 IP 总数",
    totalClickUv: "点击量 UV 总数",
  };

  const out = { ...record };
  for (const [key, label] of Object.entries(FIELD_LABELS)) {
    if (key in out) {
      out[label] = out[key];
      delete out[key];
    }
  }
  return out;
}

function localizeResult(data) {
  if (Array.isArray(data)) {
    return data.map(localizeRecord);
  }
  if (data && typeof data === "object") {
    return localizeRecord(data);
  }
  return data;
}

async function fetchReportTasks(params) {
  const { baseUrl, accessToken } = getApiConfigOrThrow();
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    qs.set(k, String(v));
  }

  const url = `${baseUrl}/report-tasks?${qs.toString()}`;
  const resp = await fetchOrThrow(url, {
    method: "GET",
    headers: { "X-Access-Token": accessToken },
  });

  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}: ${text}`);
  }

  try {
    return localizeResult(JSON.parse(text));
  } catch {
    return text;
  }
}

function createMcpServer() {
  const server = new Server(
    { name: "autodata-mcp-stdio", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "daily-report-tasks",
        description:
          "查询指定日期范围内的报表任务记录。" +
          "onlyDailyTask=true 时每天只返回最新一条数据（默认），=false 时返回当天全部记录。" +
          "最大查询范围为 184 天（约半年）。" +
          "传入商户显示名称（merchantCodeDisplayName），系统自动转换为内部商户编码。",
        inputSchema: {
          type: "object",
          properties: {
            remark: {
              type: "string",
              description: "必填。Remark 过滤条件（精确匹配）",
            },
            merchantCodeDisplayName: {
              type: "string",
              description: "必填。商户显示名称（精确匹配），系统自动转换为内部商户编码",
            },
            startDt: {
              type: "string",
              description: "必填。开始日期，格式 yyyy-MM-dd",
            },
            endDt: {
              type: "string",
              description: "必填。结束日期，格式 yyyy-MM-dd。不得早于 startDt，与 startDt 相差不得超过 184 天",
            },
            onlyDailyTask: {
              type: "boolean",
              description: "可选。true（默认）：每天只返回 RunAt 最大的一条记录；false：返回该天全部记录",
            },
          },
          required: ["remark", "merchantCodeDisplayName", "startDt", "endDt"],
        },
      },
      {
        name: "month-report-task",
        description:
          "查询指定年月每天最新一条的报表任务记录（固定 onlyDailyTask=true）。" +
          "自动将年月转换为该月首末日期后调用接口。" +
          "传入商户显示名称（merchantCodeDisplayName），系统自动转换为内部商户编码。",
        inputSchema: {
          type: "object",
          properties: {
            remark: {
              type: "string",
              description: "必填。Remark 过滤条件（精确匹配）",
            },
            merchantCodeDisplayName: {
              type: "string",
              description: "必填。商户显示名称（精确匹配），系统自动转换为内部商户编码",
            },
            year: {
              type: "number",
              description: "必填。年份，范围 2000~9999",
            },
            month: {
              type: "number",
              description: "必填。月份，范围 1~12",
            },
          },
          required: ["remark", "merchantCodeDisplayName", "year", "month"],
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;

    if (name === "daily-report-tasks") {
      const args = dailyInputSchema.parse(rawArgs ?? {});
      const merchantCode = await resolveMerchantCode(args.merchantCodeDisplayName);

      const result = await fetchReportTasks({
        remark: args.remark,
        merchantCode,
        startDt: args.startDt,
        endDt: args.endDt,
        onlyDailyTask: args.onlyDailyTask,
      });

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }

    if (name === "month-report-task") {
      const args = monthInputSchema.parse(rawArgs ?? {});
      const merchantCode = await resolveMerchantCode(args.merchantCodeDisplayName);
      const { startDt, endDt } = getMonthDateRange(args.year, args.month);

      const result = await fetchReportTasks({
        remark: args.remark,
        merchantCode,
        startDt,
        endDt,
        onlyDailyTask: true,
      });

      const payload = { query: { ...args, merchantCode, startDt, endDt }, data: result };

      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      };
    }

    throw new Error(`未知工具：${name}`);
  });

  return server;
}

async function main() {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("AutoData MCP (STDIO) started");
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error("Failed to start AutoData MCP (STDIO):", message);
  process.exit(1);
});

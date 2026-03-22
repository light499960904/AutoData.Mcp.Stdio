# AutoData MCP (STDIO)

这个 MCP Server 是 STDIO 形态，保留原有 AutoData 查询工具能力，适合接入支持 STDIO MCP 的客户端（如 OpenClaw）。

## 工具列表

### daily-report-tasks

按日期范围查询报表任务记录。最大查询范围为 184 天（约半年）。

参数：
- remark (string, required): Remark 过滤条件（精确匹配）
- merchantCodeDisplayName (string, required): 商户显示名称（精确匹配），系统自动转换为内部商户编码
- startDt (string, required): 开始日期，格式 yyyy-MM-dd
- endDt (string, required): 结束日期，格式 yyyy-MM-dd。不得早于 startDt，范围不超过 184 天
- onlyDailyTask (boolean, optional): true（默认）每天只返回最新一条，false 返回当天全部记录

### month-report-task

按年月查询每天最新一条报表任务记录（固定 onlyDailyTask=true），自动将年月转换为当月首末日期。

参数：
- remark (string, required): Remark 过滤条件（精确匹配）
- merchantCodeDisplayName (string, required): 商户显示名称（精确匹配），系统自动转换为内部商户编码
- year (number, required): 年份，范围 2000~9999
- month (number, required): 月份，范围 1~12

## 环境变量

- AUTODATA_BASE_URL (required): AutoData API 基础地址
- AUTODATA_ACCESS_TOKEN (required): AutoData API 访问令牌
- AUTODATA_REQUEST_TIMEOUT_MS (optional): 请求超时毫秒，默认 15000

## 快速开始

1. 安装依赖

```bash
npm install
```

2. 复制环境变量模板

```bash
cp .env.example .env
```

3. 编辑 .env，填入 AUTODATA_BASE_URL/AUTODATA_ACCESS_TOKEN

4. 启动 STDIO MCP

```bash
npm start
```

## OpenClaw MCP 配置示例

Linux（推荐使用绝对路径）：

```json
{
  "mcpServers": {
    "autodata": {
      "command": "node",
      "args": [
        "/opt/autodata-mcp/src/index.js"
      ],
      "env": {
        "AUTODATA_BASE_URL": "https://autodata.example.com",
        "AUTODATA_ACCESS_TOKEN": "your-token",
        "AUTODATA_REQUEST_TIMEOUT_MS": "15000"
      }
    }
  }
}
```

补充说明：
- `args` 需要填写运行环境中的真实脚本路径（即 OpenClaw 所在机器上的路径）。
- Linux 下建议使用绝对路径，避免工作目录变化导致找不到 `src/index.js`。

说明：这是 STDIO MCP，不再提供 HTTP 路由和 health 检查接口。

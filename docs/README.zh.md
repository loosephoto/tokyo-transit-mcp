🌐 **Language / 言語 / 语言**: [日本語](../README.md) | [English](README.en.md) | [中文](#chinese)

---

<a id="chinese"></a>
# 🚃 Tokyo Transit MCP Server

**整合 ODPT API + 日本气象厅 API 的东京圈综合交通信息 MCP 服务器**

铁路、单轨铁路、AGT、有轨电车、水上巴士、轮渡、公交与共享单车——**东京圈的全部出行方式可通过一个 MCP 服务器跨方式查询**。结合天气与运行状况，生成日语、英语、中文的**留意提示**（供 LLM 使用，非直接输出的成文）。

**随着 Hermes Agent 正式发布，tokyo-transit-mcp 也已成为正式发布版本。**

> **先试试看**：路线搜索可以问“从东京站到涩谷怎么走”；结合天气和运行信息的建议可以问“结合今天的天气和运行状况，从浅草到东京站怎么走？”。
> 路线搜索使用内置图数据，即使没有 `ODPT_API_KEY` 也可以试用。实时运行信息、时刻表、票价等 ODPT 数据需要设置密钥。

---

## ✨ 特性

本服务器不仅提供简单的路线搜索，更整合了气象数据与各类公共交通开放数据（ODPT / GBFS / GTFS），提供实时运行信息与供 LLM 使用的留意提示。主要特性如下：

### 🚉 整合所有公共交通工具

**共覆盖141条线路/1,646站**（路线搜索由无需 API 密钥的内置图执行）：

| 类别 | 支持的运营商（线路） |
|:---|:---|
| 🚃 铁路 | **JR东日本**：山手线、京滨东北线、中央线快速、中央总武线各站停车、总武线各站停车、总武线快速、埼京线、京叶线、武藏野线（含大崎支线）、常磐线快速、常磐线各站停车、南武线、南武支线、东海道线、横须贺线、湘南新宿线、横滨线、青梅线、五日市线、鹤见线（本线・海芝浦支线・大川支线）、相模线、八高线、川越线、高崎线、宇都宫线、成田线<br>**东京地铁**：银座线、丸之内线（含支线）、日比谷线、东西线、千代田线、半藏门线、有乐町线、副都心线、南北线<br>**都营地铁**：浅草线、三田线、新宿线、大江户线<br>**私铁・第三部门**：小田急（小田原线・多摩线・江之岛线）、京王（本线・高尾线・相模原线・动物园线・井之头线）、西武（池袋线・新宿线・拜岛线・秩父线・狭山线・有乐町线・多摩湖线・西武园线・多摩川线・国分寺线・丰岛线）、东武（东上线・伊势崎线・日光线・越生线・大师线・龟户线・野田线・宇都宫线）、京急（本线・机场线・大师线・逗子线・久里浜线）、京成（本线・押上线・东成田线・金町线・千叶线・千原线・成田机场线）、**秩父铁道（秩父本线）**、**关东铁道（常总线・龙崎线）**、京成松户线（原新京成线）、东急（东横线・田园都市线・目黑线・新横滨线・大井町线・池上线・多摩川线）、相铁（本线・泉野线・新横滨线）、北总铁道、埼玉高速铁道、东叶高速铁道、芝山铁道、筑波快线、临海线、港未来线、箱根登山线、富士急行线、江之岛电铁<br>**横滨市营地铁**：蓝线、绿线 |
| 🚌 公交 | 都营/西武/横滨市营公交（ODPT 并行获取）+ JR巴士关东及东京 41 个自治体的社区公交（GTFS-JP 单独数据源）+ **千叶/埼玉/神奈川8家地方公交**（千叶花巴士・埼玉市营・东武巴士（埼玉）・西武观光巴士（秩父）・江之电巴士・千叶中央巴士・丸建翼交通・川越观光汽车）。支持公交站查询、换乘搜索、**公交⇔电车⇔公交跨方式换乘**及无障碍公交显示 |
| 🚡 AGT | 百合海鸥号（Yurikamome）、日暮里-舍人线、埼玉新都市交通（新交通系统）、西武山口线（御伽线） |
| 🚝 单轨铁路 | 东京单轨电车、多摩单轨电车、湘南单轨电车、千叶都市单轨电车、**迪士尼度假区线（舞浜度假区线・4站环线）** |
| 🚋 有轨电车 | 都电荒川线（东京樱花路面电车）、东急世田谷线 |
| 🚢 轮渡 | 东海汽船（伊豆群岛、小笠原航线）。ODPT GTFS 不可用时回退至内置港口列表（19 港） |
| 🚤 水上巴士 | 东京观光汽船（浅草〜台场〜丰洲） |
| ✈️ 航班 | 羽田 (HND) / 成田 (NRT) 的到达/出发航班（AviationStack）。未配置密钥时仅显示机场接驳路线（优雅降级） |
| 🚲 共享单车 | Docomo 共享单车 + HELLOCYCLING（GBFS API，双网络约16,500个站点） |

### 📝 更新历史

各版本的变更内容发布在 **[GitHub Releases](https://github.com/loosephoto/tokyo-transit-mcp/releases)**（最新：[v2.70.0](https://github.com/loosephoto/tokyo-transit-mcp/releases/tag/v2.70.0)）。README 不再重复维护更新历史（面向 LLM 的摘要见 `SKILL.md`，详细更新记录见 `CHANGELOG.md`）。

### 📌 给 LLM 的留意提示（`ai_transit_advice`）

根据天气与运行状况，在 `ai_transit_advice` 中生成**留意提示**（中文/日文以 `【留意】` 开头，英文以 `[Note]` 开头），供模型在回答中融合表达，而不是直接照搬的成文。该提示也会作为独立区块出现在 Markdown 正文中。

- **☀ 晴天** — 对出行无影响
- **☔ 雨天** — 站内及楼梯湿滑，提醒预留换乘时间
- **🌡 高温** — 中暑警戒与补水提醒
- **❄ 降雪** — 结冰、延误和可能停运，建议预留充足时间
- **🚨 紧急情况** — 停运或检测到灾害时提供避难所链接

### 🛡 安全性与容错

- **断路器** — 连续 3 次失败后冷却 60 秒（逐步延长）
- **统一缓存管理** — 最多降低 80% API 负载（最长缓存 24 小时）
- **降级模式** — API 故障时保持部分功能运行
- **恶劣天气・重大灾害安全逻辑** — 台风、积水/暴雨、火灾、海啸及特别警报时抑制促进出行的辅助信息（周边巴士站、公共机构搜索、外部换乘链接、共享单车等）；自行车替代在直线距离超过 5 公里及高温时也不提示
- **LLM 友好 JSON** — 以便 AI 理解当前状况、是否可重试和下一步选择的结构化数据输出所有错误

- **Markdown ＋ JSON 双输出** — 响应正文为可直接阅读的 Markdown（表格・列表・链接），机器可用的完整 JSON 保留在第二块与 `structuredContent` 中（`TOKYO_TRANSIT_TEXT_FORMAT=json|markdown|both`，默认 both）

> [!WARNING]
> **按交通方式区分的地震安全处理**
>
> 地震时不会将常规路线或水路航线显示为可用，安全优先。对铁路、有轨电车、公交、AGT 和单轨电车，系统假定正在进行安全检查而暂停运行，并提示远离高空坠物、架空电线和站台边缘，等待工作人员和当地政府指示。对轮渡和水上巴士，系统提示停止登船和水路出行；登船前应远离岸边、码头和水面，前往指定避难场所或高处。乘船中请勿自行下船或进入水中，应遵从船长和船员指示。
>
> 当地面交通受地震影响时，`ground_emergency_shelters` 旨在从国土地理院的自治体 GeoJSON 中提取最多5个**适用于地震的指定紧急避难场所候选**（名称、地址、共通ID、坐标和距离，按距出发站直线距离排序）。候选地点与地图链接并不代表已确认的最近安全目的地、开放状态或安全避难路线；请始终遵从当地政府、气象厅和现场工作人员的指示。无法获取候选时（超出覆盖范围或上游获取失败）会返回 `data_available: false` 以及 `reason` 和说明原因的 `note`。`-test 地震` 模拟不进行外部获取，而是返回**模拟（mock）候选**，并标明 `mock: true`、`reason: "simulation_mock"` 和 `mock_data: ["ground_emergency_shelters"]`，正文也会显示模拟候选标题和提示。降雪和一般运行故障不显示避难场所搜索；考虑到冰雪路面跌倒风险，降雪/结冰时也不显示共享单车替代方案。

### 💬 自然语言轻松搜索

车站名、公交站名、港口名均支持**部分匹配、表记差异及旧名自动解析**，无需精确输入即可直观搜索。只需直接传入日语、英语或中文的自然表达，例如「从晴空塔到电信中心」「Odaiba 到 Toyosu」「到东京国际展览中心的巴士」即可。

**搜索示例**:
```
从晴空塔到电信中心的路线
Shibuya to Odaiba route
查询从浅草到台场的路线
东京国际展览中心附近的巴士站
从东京前往大岛的渡轮
```

> ⚠️ **注意**: 本服务器通过 MCP 客户端（Claude Desktop / Hermes 等）上的 LLM 模型显示回答。因模型不同，搜索结果与留意提示的**显示可能存在细微差异（措辞不同、是否省略提示等）**。搜索引擎自身的 JSON 输出与模型无关且保持一致，但最终表述取决于所使用的模型。

### 🌐 多语言支持

自动识别输入语言，并**将整个响应本地化为该语言**——不仅是留意提示，路线中的站名、线路名、天气文本和错误消息也会以用户的语言返回。

| 输入 | 响应语言 |
|:---|:---|
| `お台場→羽田空港` | 日语 |
| `Odaiba -> Haneda` | 英语 |
| `台场到羽田机场` | 中文 |

包含符号（箭头、斜杠、括号）的英语输入，以及包含简体字或中文功能词（到・从・前往・出发 等）的输入均可准确识别。

### 🔧 测试模式 (-test)

在 `search_route` 中加入 `-test <故障类型>` 即可模拟 20 多种交通中断或灾害场景。详见「[故障模拟](#zh-test)」一节。

---

## 🧭 本 README 的阅读顺序

- **初次使用**：能做什么・不能做什么 → 安装与设置 → 在对话中提问。
- **想选择工具**：可用工具（15 种）速查表及详细说明。
- **无法正常工作或结果异常**：输出解读 → 常见问题 → 错误处理。
- **想调整设置**：必需的环境变量。API 密钥只放在仓库根目录的 `.env` 中。
- **开发与数据维护**：验证与开发者信息 → CLAUDE.md / `.claude/rules/`。

## 🎯 能做什么・不能做什么

本服务器通过 **MCP（为 AI 提供外部工具的机制）** 运行。由负责对话的 AI 根据需要调用工具，而不是由您直接输入命令。

| 想要做的事 | 可以做的事 | 注意事项 |
|---|---|---|
| 查询东京圈路线 | 横跨铁路、地铁、私铁、单轨、AGT、有轨电车以及巴士、轮渡、水上巴士的路线搜索，并附带结合天气与运行信息的提示 | 路线、所需时间和票价仅供参考，受提供方数据和时刻表延迟或缺失影响 |
| 解析站名和地名 | 从部分匹配、旧称、简称、多语言和假名输入解析车站、公交站、港口和地标 | 有多个候选时不会自动猜测，而是列出候选供您选择 |
| 天气、运行信息、共享单车 | 气象厅、ODPT、GBFS 数据以及面向 LLM 的留意提示（日/英/中） | API 故障时只会降级提供部分数据。安全判断请确认官方信息 |
| 查询票价和时刻表 | 两站之间的票价搜索、车站时刻表搜索 | 票价仅限部分运营商。时刻表依赖 ODPT 提供的数据 |
| 查询航班时刻 | 羽田、成田的出发/到达时刻和机场交通路线 | 仅在设置 `FLIGHT_API_KEY` 时提供航班时刻；未设置时只显示机场交通路线 |
| 测试故障时的行为 | 在 `search_route` 中加上 `-test <故障类型>`，可在不调用外部 API 的情况下模拟故障 | 仅供测试，并非真实运行信息 |
| 从自己的应用使用 | 通过 MCP 客户端（Claude Desktop、Claude Code、Hermes 等）以 stdio 连接 | 服务器本身不进行对话，由客户端的 LLM 组织回答 |

---

## 📦 安装与设置

请依次完成克隆代码库、安装依赖项，并将配置添加到您的 MCP 客户端（如 Claude Desktop 或 Hermes）。

```bash
# 克隆代码库
git clone https://github.com/loosephoto/tokyo-transit-mcp.git
cd tokyo-transit-mcp

# 安装依赖
npm install

# 设置 ODPT API 密钥（可从 https://developer.odpt.org/ 获取）
echo 'ODPT_API_KEY=your_api_key_here' > .env
# 仅在需要航班时刻时设置（AviationStack API 密钥・可选: https://aviationstack.com/）
echo 'FLIGHT_API_KEY=your_flight_api_key_here' >> .env
```

### MCP 客户端配置示例（Claude Desktop / Hermes 等）

API 密钥**仅**保存于仓库根目录的 `.env` 中，不要写入 MCP 客户端配置文件。服务器会以 `src/config.mjs` 的位置为基准读取 `.env`，不依赖 MCP 客户端的工作目录。

```json
{
  "mcpServers": {
    "tokyo-transit": {
      "command": "node",
      "args": ["/path/to/tokyo-transit-mcp/src/index.mjs"]
    }
  }
}
```

请在 `/path/to/tokyo-transit-mcp/.env` 中设置：

```dotenv
ODPT_API_KEY=your_api_key_here
FLIGHT_API_KEY=your_flight_api_key_here
```

`.env` 包含密钥，请勿分享或提交到版本库。

---

## 🛠 可用工具

本 MCP 服务器共提供 **15 个工具**。概览请参考速查表，详细说明请参考各小节。

| # | 工具 | 功能 | 主要参数 |
|:--|:--|:--|:--|
| 1 | `search_route` | 换乘路线搜索（含天气与供 LLM 的留意提示） | `from`, `to` |
| 2 | `get_station_info` | 车站信息（线路与运营商） | `station_name` |
| 3 | `get_weather` | 天气与气温（高温时提示中暑注意） | `area_name` |
| 4 | `search_fare` | 两站之间的票价查询 | `from`, `to` |
| 5 | `get_timetable` | 车站时刻表查询 | `station_name`, `railway` |
| 6 | `search_bus` | 公交站/线路查询、换乘、跨方式换乘 | `busstop_name` / `from`+`to` |
| 7 | `search_flight` | 航班时刻与机场接驳路线 | `airport`, `destination` |
| 8 | `list_transit_operators` | 交通运营商列表（支持类型筛选） | `language`, `type_filter` |
| 9 | `get_operator_routes` | 按运营商列出路线与车站 | `operator_name` |
| 10 | `list_ferry_ports` | 轮渡/水上巴士港口列表 | `language` |
| 11 | `search_ferry` | 港口间航线与时刻表查询 | `from_port`, `to_port` |
| 12 | `list_community_buses` | 东京都社区公交一览（41 个自治体） | `language` |
| 13 | `get_running_status` | 按运营商查询实时运行状况 | `operator`, `language` |
| 14 | `find_nearby_stops` | 按坐标查询最近的车站/公交站/共享单车/水上巴士 | `lat`, `lon` |
| 15 | `find_nearby_shelters` | 按车站/地标或坐标离线查询指定紧急避难场所（8 类灾害）与指定避难所（一般/福利），法定区分（9 都县・2026-11-14 快照） | `location` / `lat`, `lon` |

### 1. `search_route` — 换乘路线搜索（核心功能）

**功能**: 查询出发站至到达站的路线，自动获取天气与运行状态并附带供 LLM 使用的留意提示。整个响应（站名、线路名、天气、错误消息）将按输入语言（日/英/中）自动本地化。

```
search_route(from: "渋谷", to: "新宿")
```

**参数**:
- `from` (string) — 出发车站名称
- `to` (string) — 到达车站名称
- `language` (string, 可选) — 强制指定响应语言 `ja` / `en` / `zh`。省略时根据站名自动判定；若按用户的查询语言指定，可确保以该语言响应（例：用户用英语提问但站名为日语时，传入 `language: "en"` 即可获得英语回复）
- `user_location` (object, 可选) — 用户当前位置 `{ lat: number, lon: number }`。指定时，运行中断期间的共享自行车指引以当前位置为基准（未指定时以出发站为基准）

> [!TIP]
> **也可用设施和地标名称搜索**
>
> 在 `from` / `to` 中填写景点、主题乐园、神社寺院、公园或美术馆名称，系统会先转换为最近车站再搜索路线。支持英语、中文的设施名、公园名和常用别名。

| 分类 | 示例 |
|:---|:---|
| 主题乐园与景点 | 东京迪士尼乐园、三丽鸥彩虹乐园、六本木之丘、皇居、滨离宫 |
| 神社寺院与历史 | 明治神宫、浅草寺、神田明神、成田山新胜寺、歌舞伎座 |
| 公园与庭园 | 舍人公园、代代木公园、小石川后乐园、清澄庭园、昭和纪念公园 |
| 美术馆与文化设施 | 森美术馆、国立新美术馆、teamLab、东京国立博物馆、日本科学未来馆 |

**输入示例**:
```text
search_route(from: "东京", to: "三丽鸥彩虹乐园", language: "zh")
search_route(from: "Tokyo", to: "Mori Art Museum", language: "en")
search_route(from: "涩谷", to: "代代木公园", language: "zh")
search_route(from: "Shibuya", to: "Yoyogi Park", language: "en")
```

> [!NOTE]
> 若到达站周边有文化或艺术设施，`destination_cultural_facilities` 会显示其名称、分类和步行参考时间。可能包括美术馆、博物馆、剧场、传统艺能、神社寺院、科学馆和水族馆。

**响应示例**:
```json
{
  "status": "SUCCESS",
  "from": "渋谷",
  "to": "新宿",
  "weather_text": "东京地区: 晴",
  "direct_search_url": "https://transit.yahoo.co.jp/...",
  "ai_transit_advice": "【留意】天气晴朗，对出行无影响。",
  "community_bus_access": [{ "station": "涩谷", "buses": [{ "bus": "哈奇公巴士", "stop": "涩谷站东口" }] }],
  "gov_facility_search_support": { "...": "..." },
  "station_bus_stops": { "...": "..." },
  "fare_available": true
}
```

> 停运、恶劣天气时的显示及替代路线字段（`full_suspended_lines` / `partially_suspended_lines` / `alternative_route` / `auxiliary_info_suppressed` 等）请参阅「运行信息与故障时的显示」一节。

**测试模式**（故障模拟详见下文）:
```
search_route(from: "东京 -test 人身事故", to: "新宿")
search_route(from: "新宿 -test 台风", to: "涩谷")
search_route(from: "Tokyo -test typhoon", to: "Shinjuku")
```

### 2. `get_station_info` — 获取车站信息

获取指定车站的基本信息（途经线路、运营商等）。

```
get_station_info(station_name: "渋谷", operator: "tokyometro")
```

### 3. `get_weather` — 获取天气信息

从气象厅 API 获取天气与气温。高温时显示中暑注意。

```
get_weather(area_name: "東京")
```

### 4. `search_fare` — 票价查询

从 ODPT 数据查询两站之间的票价（东京地下铁、都营、横滨市营地铁、筑波快线、临海线、百合海鸥号、多摩单轨电车）。

> [!NOTE]
> 仅有上述运营商向 ODPT 提供票价数据。**无法计算票价**的线路包括 JR东日本、JR东海、小田急、京王、西武、东武、京急、京成、相铁、东急、港区未来线、箱根登山、北总、埼玉高速、东叶高速、芝山铁道、东京单轨电车等，以及跨运营商的全程票价。此时将返回 `fallback_url`（雅虎路线情报）。

```
search_fare(from: "渋谷", to: "新宿")
```
```json
{
  "fares": [{ "operator": "TokyoMetro", "ticket": 200, "ic": 198 }]
}
```

### 5. `get_timetable` — 时刻表查询

从 ODPT 数据查询指定车站的时刻表。

```
get_timetable(station_name: "渋谷", railway: "山手線")
```

### 6. `search_bus` — 公交路线与换乘查询

> [!TIP]
> 可搜索都营、西武、横滨市营公交以及东京 41 个自治体的社区公交。利用 ODPT 的站点顺序数据，也支持公交⇔电车⇔公交的跨方式路线。

| 可进行的操作 | 参数 | 说明 |
|:---|:---|:---|
| 查找公交站和线路 | `busstop_name` | 也可输入巴士名称或自治体名称 |
| 查找换乘 | `from` + `to` | 支持跨线路、跨运营商换乘 |
| 优先某种交通方式 | `vehicle` | `bus` / `train` / `community_bus` / `ferry` / `any` |
| 查看无障碍信息 | 自动显示 | 显示无台阶巴士信息及自治体指引 |

```text
search_bus(busstop_name: "涩谷站前")
search_bus(from: "涩谷站前", to: "新桥站前")
search_bus(from: "浅草", to: "上野", vehicle: "bus")
```

> [!NOTE]
> ODPT 发生故障时，公交站搜索会降级使用内置的社区公交/JR 巴士数据。综合换乘需要站点顺序数据，故障时可能无法返回路线。JR 巴士关东仅支持公交站搜索。

### 开发与回归验证

代码变更后，请运行语法检查和多语言回归探针。`npm test` 不仅检查主要结果，也会检查 `weather_text`、`nearby_suggestions`、车站名和线路名等辅助显示字段。

```bash
npm run build        # node --check src/index.mjs
npm test             # 35 个日文/英文/中文回归用例
npm run test:bus     # 公交换乘实时 API 探针，可能因 API 状况耗时较长
npm run test:vehicle # 乘车工具优先的确定性 mock 回归
```

可以使用 `npm test` 的退出码作为 CI 质量门槛。实时公交换乘探针超时，应与确定性 mock 回归分开判断。

### 7. `search_flight` — 机场航班时刻与到达信息

> [!TIP]
> 可同时查看羽田/成田的到达或出发航班，以及前往目的地的铁路接驳。机场名称可使用日语、英语、中文或 IATA 代码。

| 可进行的操作 | 参数 | 说明 |
|:---|:---|:---|
| 查询到达/出发航班 | `airport` + `direction` | 羽田 / 成田 / HND / NRT 等 |
| 查询特定航班 | `flight_number` | 例如：`NH001` |
| 查询到达后的接驳 | `destination` | 推荐从到达航站楼出发的铁路路线 |
| 查看主要车站接驳 | 省略 `destination` | 到达查询自动返回 `access_routes` |

```text
search_flight(airport: "羽田机场", direction: "arrival")
search_flight(airport: "成田机场", direction: "arrival", destination: "东京站")
search_flight(flight_number: "NH001", direction: "arrival")
```

> [!NOTE]
> 航班时刻需要 [AviationStack](https://aviationstack.com/) API（`FLIGHT_API_KEY`）。免费套餐仅支持当日数据，且不支持 `flight_date`。ODPT 实时数据仅覆盖 ANA(NH) 与 JAL(JL) 的当日航班，因此指定其他日期或未支持的航空公司时，不会把当日航班作为该条件的结果返回（会说明无法获取的原因）。未配置密钥时仍可显示机场接驳路线。

### 8. `list_transit_operators` — 交通运营商列表

列出全部运营商（铁路、AGT、单轨、有轨电车、轮渡），支持类型筛选。

```
list_transit_operators(language: "zh", type_filter: "all")
```

### 9. `get_operator_routes` — 按运营商列出路线

列出指定运营商的全线路与车站。

```
get_operator_routes(operator_name: "yurikamome")
```

### 10. `list_ferry_ports` — 轮渡/水上巴士港口列表

列出东海汽船（伊豆群岛航线）与东京观光汽船（水上巴士）的全部港口。

```
list_ferry_ports(language: "zh")
```

### 11. `search_ferry` — 轮渡/水上巴士航线搜索

查询港口之间的航线与时刻表。返回结果前会检查**气象厅的海啸警报/注意报**；当出发港或到达港所属的海啸预报区有有效警报时，系统不返回航线或时刻表，而切换为水路安全指引。

> [!WARNING]
> **海啸警报/注意报期间的水上交通安全**
>
> 请停止乘坐轮渡、水上巴士和水路出行。登船前请远离岸边、码头和水面，并遵从当地政府指示前往高处或海啸对应的指定紧急避难场所。乘船中请勿自行下船或进入水中，应遵从船长和船员的指示。
>
> 返回的 `tsunami_emergency_shelter` 包含从国土地理院自治体 GeoJSON 中提取的**海啸对应指定紧急避难场所候选**，按距离排序，并返回名称、地址、共通ID、坐标和距离。请始终通过当地政府的官方信息确认适合的避难场所、开放状态和避难路线。

正常情况下，响应会包含 `maritime_safety_status`，其中提供气象厅海啸信息的检查时间和官方来源链接。

```text
search_ferry(from_port: "东京", to_port: "大岛")
search_ferry(from_port: "浅草", to_port: "滨离宫")
```

### 12. `list_community_buses` — 东京都社区公交一览

按自治体列出东京巴士协会「东京巴士指南WEB」收录的 **41 条社区公交**（ちぃばす、哈奇公巴士、ムーバ斯、すぎ丸、はな巴士 等）。每条均附带官方网址，时刻表与路线详情请在链接中确认。支持日语、英语、中文。

```
list_community_buses(language: "ja")   # ja / en / zh
```

### 13. `get_running_status` — 实时运行状况

查询指定运营商或全部运营商的官方实时运行状况。无法直接获取实时数据时，会附带官网链接并优雅降级。

```text
get_running_status(operator: "tokyometro", language: "zh")
get_running_status(operator: "all", language: "zh")
```

- `operator`（字符串，可选）— 运营商键，例如 `jreast`、`tokyometro`、`toei`、`keikyu`。省略或使用 `all` 时查询全部运营商。
- `language`（字符串，可选）— 响应语言：`ja`、`en` 或 `zh`。

响应包含各运营商的 `available`、官网 `url`、更新时间，以及按线路列出的 `status`、`status_text` 和 `detail`。

### 14. `find_nearby_stops` — 最近车站/公交站查询

根据纬度/经度（例如手机的 GPS 定位），按距离顺序返回最近的车站、公交站、共享单车停靠点和水上巴士/轮渡乘船处，并附带步行时间估算。每项包含名称、距离、步行时间、途经线路（车站）、运营商与线路数（公交站）、可借车辆数（共享单车）以及 Google 地图链接。半径内没有结果时会自动扩大搜索范围（1km → 2km → 5km）并明确说明。即使 ODPT 故障，车站也会使用内建坐标数据正常应答（公交站/共享单车/乘船处则明确提示"当前无法获取"）。输入的坐标不会被保存或记录。

```text
find_nearby_stops(lat: 35.731, lon: 139.8148)                       # 车站＋公交站（默认）
find_nearby_stops(lat: 35.731, lon: 139.8148, type: "busstop")      # 仅公交站
find_nearby_stops(lat: 35.731, lon: 139.8148, type: "station", language: "zh")
```

- `lat` / `lon`（数字，必填）— 纬度 / 经度。
- `type`（字符串，可选）— `station` / `busstop` / `bike` / `ferry` / `all`（默认 `all`＝全部。`ferry` 同时包含水上巴士与轮渡港口）。
- `radius_m`（数字，可选）— 搜索半径（米・默认 1000）。
- `limit`（数字，可选）— 每类结果的上限（默认 5）。
- `language`（字符串，可选）— 响应语言 `ja` / `en` / `zh`（仅输入坐标时默认日语，用中文回答时请务必指定）。

公交站覆盖都营、西武、横滨市营公交三家运营商；共享单车覆盖 docomo共享单车与 HELLO CYCLING（仅显示可租借的停靠点）；水上巴士/轮渡覆盖东京游览船（浅草、滨离宫、日出码头、台场、丰洲、竹芝）与东海汽船的乘船处。未覆盖的种类会明确注明。

### 15. `find_nearby_shelters` — 周边指定紧急避难场所与指定避难所查询

根据车站名/地标名或经纬度坐标，检索离线收录的国土地理院 9 都县（茨城・栃木・群马・埼玉・千叶・东京・神奈川・山梨・静冈，`2026-11-14` 获取）数据，按法定区分分别返回**指定紧急避难场所**（《灾害对策基本法》第49条之4，紧急避险保命・8 类灾害标志）和**指定避难所**（第49条之7，灾后一定期间暂住・一般/福利区分）。完全离线运行，不在输出或地图链接中暴露输入坐标。

> **数据来源及国土地理院使用注意事项（1–4）**
>
> 来源：日本国土地理院“指定紧急避难场所・指定避难所数据”（市町村登记・2026年11月14日获取），经 [Japan Open Data Lab](https://huggingface.co/datasets/japan-opendata/japan-evacuation-shelters-gsi) 加工整理。
>
> 1. 本数据依据《灾害对策基本法》第49条之4及第49条之7由各市町村长指定并登记。数据可能并非最新或存在未收录情况，请务必向当地市町村核实最新及详细状况。
> 2. 请理解“指定紧急避难场所”（紧急避险保命，按灾害类型分别指定）与“指定避难所”（受灾者一定期间暂住的设施）的区别。
> 3. 国土地理院原始数据会不定期更新（本离线快照为 `2026-11-14` 获取时的数据）。
> 4. 向第三方提供基于本数据的信息时，请确保准确传达上述 1 至 3 项注意事项。
>
> 数据重建：`npm run evacuation:build`（SHA-256 校验，仅使用 `devDependencies` 中的 `hyparquet` / `hyparquet-compressors`，不增加运行时依赖）。



---

<a id="zh-test"></a>
## 💬 在对话中提问

不需要记住参数。先用自然语言说明目的即可；如果没有正确理解，再补充工具名称。

**路线搜索**

```text
从浅草到东京站怎么走？请结合天气考虑。
```

**天气与运行信息**

```text
今天东京的天气如何，是否会影响电车运行？
```

**包含巴士、轮渡的搜索**

```text
从东京国际展示场到台场，坐巴士和电车怎么走？
```

**用日语或英语提问**

```text
浅草から東京駅までの経路を教えて
Find a route from Haneda Airport to Narita Airport.
```

用英语或中文提问时，请明确指定 `language` 为 `"en"` 或 `"zh"`，这样回答语言会更稳定。

## 📊 输出解读

回答由 **便于人阅读的 Markdown** 和 **面向程序的 JSON** 两部分组成。JSON 位于第二个内容块和 `structuredContent` 中（`TOKYO_TRANSIT_TEXT_FORMAT=json|markdown|both`，默认为 `both`）。

| 字段 | 解读方式 |
|---|---|
| `status` | `SUCCESS`（成功）、`NO_DATA`（无匹配结果，并非错误）、`ERROR`（失败）、`CANCELLED`（已取消）、`EMERGENCY_MODE_ACTIVE`（地震等紧急模式）、`TEST_MODE`（`-test` 模拟执行） |
| `error_type` | 失败类型（例如 `INVALID_INPUT`、`API_TIMEOUT`、`CIRCUIT_BREAKER_OPEN`、`NETWORK_ERROR`、`RATE_LIMIT_BUDGET_EXCEEDED`、`STATION_NOT_FOUND`、`AMBIGUOUS_STATION`、`AMBIGUOUS_BUS_STOP`、`AMBIGUOUS_LINE`、`NO_ROUTE`） |
| `retryable` / `suggestions` / `fallback_url` | 是否可以重试、后续建议、备用外部搜索链接 |
| `ai_transit_advice` | 根据天气和运行信息生成的 **面向 LLM 的留意提示**（ja/zh 以 `【留意】` 开头，en 以 `[Note]` 开头），不是面向用户的完整回答 |
| `candidates` 等 | 车站或公交站不明确时返回的候选。按显示的名称原样重新输入即可选择 |
| `full_suspended_lines`、`partially_suspended_lines`、`alternative_route` 等 | 全线/部分停运区分、重大灾害时的抑制、替代路线（含步行）见「运行信息与故障时的显示」 |

当 `status` 为 `ERROR` 时，请查看正文中的 `suggestions`，或稍等片刻后重试。

## 🔧 常见问题

| 症状 | 检查与处理 |
|---|---|
| MCP 客户端中没有出现工具 | 确认 Node.js 为 20.3 或更高版本（`node:sqlite` 持久缓存与 GTFS 索引在 Node.js 22.13+ 上自动启用）。`mcp.json` 的 `args` 请使用 `src/index.mjs` 的**绝对路径**，修改设置后重启客户端 |
| 出现 `ODPT_API_KEY is not set` 警告 | 在仓库根目录的 `.env` 中写入 `ODPT_API_KEY=...`（不是 MCP 客户端的设置文件） |
| 无法获取天气或运行信息 | 可能是气象厅、ODPT 的临时故障或速率限制。稍等后重试，并检查 `error_type` 和 `retryable` |
| 出现 `429` 或 `API_TIMEOUT` | 会自动重试并启用熔断器。请避免连续频繁调用，稍等后再试 |
| 站名无法解析或出现候选 | 出现候选时，请按显示的名称原样重新输入（例如回答语言中的 `両国（JR総武線）` 等）。也可以尝试去掉“站”等写法变化 |
| 用英语或中文提问却返回日语 | 在工具的 `language` 中明确指定 `"en"` 或 `"zh"` |
| 没有显示航班时刻 | 未设置 `FLIGHT_API_KEY`。此时只显示机场交通路线 |
| 没有显示票价 | 票价搜索仅支持部分运营商（东京地铁、都营、横滨市营、TX、临海、百合海鸥、多摩单轨） |
| `npm test` 失败 | `npm test` 包含在线探测，可能因 429 等临时失败。请单独重新运行以区分原因（见验证与开发者信息） |

## 🚧 不要期待的事

| 容易有的期待 | 实际限制 |
|---|---|
| 运行信息和路线始终最新、准确 | 取决于 ODPT、气象厅等提供方的更新情况和故障。出行前请同时确认官方信息 |
| 任何路线和票价都能搜索 | 票价仅限部分运营商。路线也仅限数据中收录的线路和车站 |
| 预约、支付、实际执行行程 | 仅提供搜索，不能预约、购买或结算 |
| 地震或恶劣天气时仍给出通常指引 | 地震时切换为安全优先的指引，并抑制自行车引导等。避难地点请以官方信息和现场指示为准 |
| 随时都能获取航班时刻 | 仅在设置 `FLIGHT_API_KEY` 时可用。ODPT 的实时航班信息不包含运行日期，无法指定其他日期 |
| 模型每次显示的文字都相同 | 最终文字由 MCP 客户端的 LLM 生成，表述可能略有差异 |

---

## 🚦 运行信息与故障时的显示

运行中断、故障、恶劣天气时，以安全优先的方式显示不可用路线及促进出行的辅助信息（`-test` 模拟也使用相同标准）。

### 全线停运与部分区间停运的区分（#146）

- 正文仅对全线停运显示「⛔ 停运线路：<线路名>」，部分区间停运显示「⛔ 部分区间停运线路：<线路名>（<区间>）」。仅折返运行时不作为全线停运显示（ja/en/zh）。
- 结构化输出在 `suspended_lines`（为兼容保留的全部受阻线路）之外，返回 `full_suspended_lines`（全线停运）和 `partially_suspended_lines`（部分区间・折返），区间信息在 `suspended_sections` / `turnback_operations` 中。

### 重大灾害时的辅助信息抑制（#148）

- 台风、积水/暴雨、火灾、海啸（地震使用专用安全响应）以及气象厅特别警报时，与地震时同一标准，抑制促进出行的辅助信息（社区公交接驳、车站周边巴士站、公共机构搜索、外部换乘搜索（Yahoo!乘换案内）链接、文化设施、到达地共享单车和共享单车替代），并返回 `auxiliary_info_suppressed`（`reason: "severe_disaster"`, `note`）。

### 共享单车替代的适否（#148）

- 出发站与到达站直线距离超过 5 公里时不提示，并返回 `cycling_alternative_suppressed`（`reason: "distance_too_far"`, `straight_line_distance_km`, `note`）。
- 提示时在 `cycling_alternative` 中附带 `straight_line_distance_km`、`estimated_cycling_minutes` 和 `caution`（路况、天气、体力）。高温（中暑风险）时抑制。

### 没有可用替代路线时的显示（#149・v2.65.0）

因停运或故障找不到可运行路线时（`route_operational: false`），为兼容保留 `routes`，但会附加 `routes_are_reference_only: true`，正文显示「⚠️ 参考路线（包含停运区间，当前不可用）」，而不是通常的「路线：…」标题。

- 出发站与到达站直线距离在 1.5 公里以内时，通过 `alternative_route`（`available: true`, `type: "walk"`, `straight_line_distance_m`, `walk_minutes`, `directions_url`, `caution`）提示步行替代，并在正文靠前位置显示距离、所需时间和注意事项。
- 超过 1.5 公里时返回 `alternative_route: { available: false, reason: "walking_distance_too_far", note }`；重大灾害或特别警报时为 `reason: "severe_disaster_suppression"`（不提示步行替代）；坐标不明等为 `reason: "no_operational_route"`。正文会说明当前没有可用路线。

---

## 🚨 故障模拟（-test 模式）

为了在开发和验证过程中模拟恶劣天气或交通中断，可使用测试模式。在 `search_route` 中指定 `-test <故障类型>` 即可触发模拟响应，不调用外部 API（ODPT、气象厅、GBFS、国土地理院）。支持中文、英文、日文多语言关键字。

**示例**:
```
查询从浅草到涩谷的路线 -test 台风
查询从浅草到涩谷的路线 -test 地震
Check route from Asakusa to Shibuya -test typhoon
```

| 中文 | English | 日文 | 模拟内容 |
|:---|:---|:---|---|
| `台风` / `颱風` | `typhoon` | `台風` | 台风接近、特别警报、暂停运营 |
| `地震` | `earthquake` | `地震` | 地震导致临时暂停运营 |
| `积水` / `淹水` / `浸水` | `flood` | `浸水` | 车站周边积水、暂停运营 |
| `人身事故` / `人员伤亡` | `accident` | `人身事故` | 人身事故导致暂停运营 |
| `火灾` / `火災` | `fire` | `火災` | 火灾导致暂停运营 |
| `车辆故障` / `車輛故障` | `vehicle_failure` | `車両故障` | 车辆故障导致暂停运营 |
| `晚点` / `延误` | `delay` / `train_delay` | `遅延` / `車両遅延` | 车辆延误导致时刻表混乱（运营仍在继续） |
| `停电` / `停電` | `power_outage` / `blackout` | `停電` | 停电导致列车停运 |
| `信号故障` / `信號故障` | `signal_failure` | `信号故障` | 信号故障导致暂停运营 |
| `酷暑` / `高温` | `heatwave` | `猛暑` | 酷暑预警 |
| `中暑` | `heatstroke` | `熱中症` | 防暑降温预警 |
| `降雪` / `积雪` | `snow` | `降雪` | 积雪导致晚点及车站防滑提醒 |
| `暴雨` / `豪雨` | `heavy_rain` | `豪雨` | 大雨导致视线不良及积水预警 |
| `倒木` / `树木倒伏` | `fallen_tree` | `倒木` | 因强风倒木・暂停运行 |
| `暂停运行` / `停运` | `service_suspension` | `運転見合わせ` / `運休` | 列车暂停运行 |
| `恢复运行` / `恢复运营` | `service_resumed` | `再開` / `復旧` | 已恢复运行（可能仍有残余晚点） |
| `脱轨` / `脱轨事故` | `derailment` | `脱線事故` / `脱線` | 列车脱轨事故导致暂停运营・折返运行 |

### 指定事故线路与区间（脱轨等）

在 `-test` 后写成 `故障类型@线路名:起点站-终点站`（中间不留空格的单个词）即可指定事故线路和区间。

| 写法 | 行为 |
|:---|:---|
| `脱轨` | 未指定线路和区间：不计算替代路线，原因显示在正文和 `simulated_incident.assumption` 中 |
| 带线路简称的写法（例：`銀座線で脱線事故`） | 解析线路简称（銀座線 → 东京地铁银座线）。区间未指定，因此假设全线停运并明确说明 |
| `脱轨@银座线:银座-赤坂见附` | 停运指定区间（银座〜赤坂见附），其余区间（浅草〜银座 / 赤坂见附〜涩谷）假设折返运行 |

- 线路名支持正式名称、简称（`銀座線`、`山手線`）以及英中文显示名（`Ginza` 等）。匹配到多条时会返回候选。
- 区间分隔符可使用 `-`、`〜`、`~`、`から`，英文站名（`Ginza~Akasaka-mitsuke`）也可使用。
- 事故地点以机器可读形式返回在 `simulated_incident`（`line`、`section`、`section_specified`、`assumption`）中。
- 延误、中暑、恢复运行等假设运营继续的类型不反映停运，返回正常路线。
- 正文开头会显示模拟声明（ja/en/zh）。
- `suspended_lines` 为兼容而保留，包含全部受阻线路（全线＋部分）。全线停运用 `full_suspended_lines`、部分区间停运・折返用 `partially_suspended_lines` 区分。

### 模拟执行的处理（#148）

- **不调用外部 API**：`-test` 不调用 ODPT、气象厅、GBFS、国土地理院，返回 `simulated_incident.external_api_called: false`（地震格式为 `external_api_called: false`）。不获取避难场所候选，而是返回标明 `mock: true`、`reason: "simulation_mock"`、`mock_data: ["ground_emergency_shelters"]` 的模拟（mock）候选（候选名带 `【模拟】`，正文显示模拟候选标题和提示）。
- **正文开头的模拟声明**：所有格式（包括地震）开头显示「🧪 【模拟】这是 -test 模拟结果，并非实际运行信息。」（ja/en/zh）。
- **严重度 `severity_level`**：结构化输出附带严重度，便于客户端分层次呈现。

| severity_level | 示例 | 行为 |
|:---|:---|:---|
| `emergency` | 台风、积水/暴雨、火灾、海啸、地震 | 抑制路线指引或促进出行的辅助信息，优先避难与安全指引 |
| `suspension` | 人身事故、脱轨事故、车辆故障、停电、信号故障、降雪、倒木、暂停运行 | `EMERGENCY_MODE_ACTIVE`，提示替代路线、折返运行和接驳运输 |
| `advisory` | 晚点、酷暑、中暑、恢复运行、登机口/行李延误、公交拥堵、渡轮停航 | `TEST_MODE`，假设运行继续，返回正常路线与【留意】 |
| `unsupported` | 未支持的障碍类型 | 不反映影响，说明未支持并返回正常路线 |

- **未知与复合类型**：未支持类型设置 `unsupported_failure_type: true`（`severity_level: "unsupported"`），不生成无依据的停运文，返回正常路线。台风+积水等复合指定在 `simulated_failure_types` 中列出，并同时附上两者的留意。
- 重大灾害时的辅助信息抑制与共享单车替代的适否见上方「运行信息与故障时的显示」一节（live 的恶劣天气与特别警报时使用相同标准）。
- **留意备忘的处理**：`ai_transit_advice` 是面向 LLM 的【留意】备忘，原样放在正文中。客户端改写时不要丢失安全内容（避难、停运、接驳运输等）。

---

## 🛡 错误处理

网络故障或外部 API 超时时，所有错误均统一输出为结构化 JSON 格式，方便 LLM 快速进行降级处理或说明原因。

```json
{
  "status": "ERROR",
  "error_type": "NETWORK_ERROR",
  "error_code": 502,
  "retryable": false,
  "suggestions": ["请直接访问 Yahoo! 路线情报进行搜索。"],
  "fallback_url": "https://transit.yahoo.co.jp/..."
}
```

| 错误类型 | 对应 HTTP 状态 | 可重试 |
|:---|---|:---:|
| `API_TIMEOUT` | 408 | ✅ |
| `CIRCUIT_BREAKER_OPEN` | 503 | ✅ |
| `NETWORK_ERROR` | 502 | ❌ |
| `PARSE_ERROR` | 422 | ❌ |
| `INVALID_INPUT` | 400 | ❌ |
| `AMBIGUOUS_STATION` / `AMBIGUOUS_BUS_STOP` / `AMBIGUOUS_LINE` | 300 | ❌ |
| `STATION_NOT_FOUND` | 404 | ❌ |
| `NO_ROUTE` | 404 | ❌ |
| `DATA_UNAVAILABLE` | 503 | ✅ |
| `API_AUTH_ERROR` | 502 | ❌ |
| `API_SERVER_ERROR` | 502 | ✅ |
| `UNKNOWN_ERROR` | 500 | ❌ |

---

## 🔄 系统架构

MCP 客户端的请求通过 stdio 传递给服务器，服务器安全高效地整合 ODPT、气象厅、GBFS 及 GTFS 等接口。

```
┌─────────────────────────────────────────┐
│           MCP Client                    │
│  (Claude Desktop / Hermes / etc.)      │
└──────────────────┬──────────────────────┘
                   │ stdio
┌──────────────────▼──────────────────────┐
│       Tokyo Transit MCP Server         │
│────────────────────────────────────────┤
│  search_route   get_weather            │
│  search_fare    get_timetable          │
│  search_bus     search_flight          │
│  get_station_info  get_operator_routes │
│  list_transit_operators  list_ferry_ports │
│  search_ferry   list_community_buses   │
│  get_running_status   find_nearby_stops │
│  find_nearby_shelters                  │
│────────────────────────────────────────┤
│  🛡 Circuit Breaker  📦 Cache Layer   │
│  🌐 Multilingual       🚲 GBFS Client │
└───┬────────┬────────┬────────┬─────────┘
    │        │        │        │
    ▼        ▼        ▼        ▼
 ODPT      JMA     GBFS     GTFS
  API      API     API     (Ferry)
```

---

## 📊 缓存策略

根据数据更新频率设置合理的 TTL（生存时间），以减少不必要的 API 请求，提高响应速度。

| 数据 | TTL | 原因 |
|:---|---:|:---|
| 天气信息 | 10分钟 | 匹配日本气象厅更新频率 |
| 公交信息 | 10分钟 | 实际数据相对静态 |
| 共享单车 | 30秒 | 实时车辆可用性 |
| 时刻表 | 1小时 | 静态运行计划 |
| 票价 | 24小时 | 极少变动 |
| 轮渡 GTFS | 1小时 | 静态运行计划（ODPT GTFS 不可用时回退至内置港口列表） |

---

## 🔐 必需的环境变量

与 ODPT（公共交通开放数据中心）集成需要设置以下环境变量。

| 变量 | 必需 | 说明 |
|:---|---:|:---|
| `ODPT_API_KEY` | ✅ | 必需（可从 [ODPT](https://developer.odpt.org/) 获取） |
| `FLIGHT_API_KEY` | ⚪ | 航班时刻获取用（[AviationStack](https://aviationstack.com/)）。未配置时仅显示机场接驳路线（优雅降级） |
| `TOKYO_TRANSIT_TEXT_FORMAT` | ⚪ | 响应正文格式：`both`（默认，Markdown＋JSON）/ `markdown`（更精简）/ `json`（沿用旧行为） |
| `TOKYO_TRANSIT_SQLITE_CACHE` | ⚪ | 设为 `off` 可禁用 node:sqlite 持久缓存（L2）与 GTFS 索引（Node.js 22.13+ 默认自动启用；禁用时沿用内存＋`.cache/gtfs` 缓存） |
| `TOKYO_TRANSIT_CACHE_DB` | ⚪ | L2 持久缓存的 SQLite 文件路径（默认: `.cache/transit-cache.sqlite`） |
| `TOKYO_TRANSIT_GTFS_DB` | ⚪ | GTFS 索引的 SQLite 文件路径（默认: `.cache/gtfs-index.sqlite`） |

---

## 💾 数据保存与外部发送

- **API 密钥只放在 `.env`**：`ODPT_API_KEY` 和可选的 `FLIGHT_API_KEY` 保存在仓库根目录的 `.env` 中，不写入 MCP 客户端设置或代码。`.env` 已被 `.gitignore` 排除。
- **本地缓存**：下载的 GTFS zip 会缓存在 `.cache/gtfs/` 中，最长 1 小时（已被 `.gitignore` 排除）。过期的缓存文件会在启动时和每次写入缓存时自动删除。在 Node.js 22.13+ 上，准静态数据（票价、时刻表、公交站、避难场所、天气等）的响应缓存与 GTFS 索引保存在 `.cache/transit-cache.sqlite`（最大 64MB）和 `.cache/gtfs-index.sqlite`，过期后仍保留最长 7 天作为通信故障时的后备（`TOKYO_TRANSIT_SQLITE_CACHE=off` 可禁用）。共享单车、航班、海啸等实时数据以及用户坐标不会保存。服务器不保存对话内容或用户输入历史（查询过的站名可能作为缓存键保留）。
- **外部发送**：请求发送到 ODPT API、气象厅 API、GBFS（Docomo Bike Share / Hello Cycling）、GTFS 提供方，以及设置 `FLIGHT_API_KEY` 时的 AviationStack。仅发送查询所需的信息（搜索词、站名、日期等）和 API 密钥。
- **`-test` 模式**：不调用外部 API，而是在本地返回模拟故障。

## 🤖 让 AI 自动使用

仅注册服务器并不能保证 AI 每轮都会自动选择它。想稳定使用时，请在对话中指定工具名称（例如 `mcp__tokyo_transit__search_route`），或在 Hermes 的 `SOUL.md` 这类每次都会读取的说明文件中写入规则（例如“东京圈的路线、运行信息、车站信息使用 `mcp__tokyo_transit__` 工具”）。

从 KANBAN 工作进程使用时，请在**该工作进程的配置文件（profile）**中注册 MCP 服务器（每个配置文件的 `mcp_servers` 相互独立）。

---

## 🏗 项目结构

本项目的目录结构及主要文件：

```
tokyo-transit-mcp/
├── src/
│   ├── index.mjs                 # 服务器启动・工具注册・导出名重新导出
│   ├── config.mjs                # 共享状态（envConfig / cache / CircuitBreaker / API常量）
│   ├── data/                     # 线路・车站・巴士・轮渡・地标・多语言词典数据
│   │   ├── station-names.mjs             # 合并再导出 + RAILWAY/STATION_DISPLAY/LINE_DISPLAY
│   │   ├── station-names-*.mjs           # STATION_NAME_MAP 的域分节
│   │   ├── expected-railway-counts.mjs   # 各线路期望车站数（check-railway-integrity 引用）
│   │   ├── prefecture-bounds.json        # 都道府县边界框（延迟加载）
│   │   ├── railway-lines.mjs
│   │   ├── landmarks.mjs
│   │   ├── ferry-ports.mjs
│   │   ├── bus-routes.mjs
│   │   └── misc.mjs
│   ├── lib/                      # 纯函数工具（lang / csv / geo / time / heap / jp-holidays / kana / kana-romaji / common / sqlite-store / gtfs-sqlite 等）
│   ├── advice/                   # 留意提示・天气・地震安全（transit-advice / weather / earthquake）
│   └── handlers/                 # 各工具实现（search-route / route-graph / route-format / bus / bus-fetch / bus-graph / nearby / nearby-format / ferry / fare / timetable / flight / station-info / running-status）
├── tests/                        # 确定性离线回归测试（通过 run-offline-tests.mjs 并行执行）
├── docs/                         # 多语言文档（README.en.md / README.zh.md / bus-en-todo.csv）
├── .claude/                      # Claude Code 并行作业支持
│   ├── agents/                   # 分域子代理
│   └── rules/                    # 所有权・并行worktree・验证门槛・编码规范
├── scripts/                      # 语法检查・并行测试运行器・数据完整性检查・在线探针
│   ├── check-syntax.mjs          # src/ 下全部 .mjs 文件的语法检查
│   ├── run-offline-tests.mjs     # tests/*.test.mjs 并行执行器
│   ├── probe-all-lang.mjs        # 多语言在线探针（npm run test:probe）
│   ├── README.md                 # scripts 目录说明与 archive 策略
│   └── archive/                  # 历史/一次性调查脚本归档
├── package.json
├── package-lock.json
├── README.md                     # 日语文档（主文件）
├── CHANGELOG.md                  # 详细更新记录（从 SKILL.md 拆分）
├── CLAUDE.md                     # Claude Code 项目指南
├── SKILL.md                      # 项目技能定义
├── mcp.json                      # MCP 客户端配置示例
├── .env.example                  # 环境变量示例
└── .env                          # API 密钥
```

依赖方向为 `handlers → advice/data/lib → config` 单向（v2.39.0 单体拆分・议题#75）。

---

## 🧪 验证与开发者信息

修改后请按以下顺序确认（详细内容见 `CLAUDE.md` 和 `.claude/rules/testing.md`）。

```bash
npm run build                                   # src/ 语法检查（scripts/check-syntax.mjs）
npm test                                        # 并行执行 tests/*.test.mjs（scripts/run-offline-tests.mjs）
npm run test:probe                              # 多语言在线探针（需要 ODPT 密钥和网络）
node scripts/check-railway-integrity.mjs        # 线路车站数与期望值的一致性
node scripts/check-line-geometry.mjs            # 车站顺序的几何检查
node scripts/check-ghost-transfer.mjs           # 同名不同站导致的幽灵换乘检查
node scripts/audit-same-name-stations.mjs       # 同名车站审计
node scripts/test-bus-routes-expansion.mjs      # 公交线路扩展数据一致性检查
```

- CI（`.github/workflows/ci.yml`）仅运行不访问外部 API 的离线测试和数据检查。
- `npm test` 仅并行执行确定性离线测试。如需在线 API 探测请使用 `npm run test:probe`（可能因提供方的 429 或临时故障而失败）。
- 更新记录放在 GitHub Releases 与 `CHANGELOG.md`，不写入 README（面向 LLM 的摘要见 `SKILL.md`）。

---

## 🐛 问题反馈与功能建议

请通过 [GitHub Issues](https://github.com/loosephoto/tokyo-transit-mcp/issues) 提交问题报告和功能建议。

### 🔍 质量与审计状态

- 全部 15 个 MCP 工具已提供 `annotations`（`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`）（[Issue #103](https://github.com/loosephoto/tokyo-transit-mcp/issues/103) 已解决；`list_transit_operators` / `list_community_buses` / `find_nearby_shelters` 为 `openWorldHint: false`）。
- MIT `LICENSE` 与 `tests/` 下的离线自动化测试已完成（[Issue #109](https://github.com/loosephoto/tokyo-transit-mcp/issues/109)）。
- 当前依赖版本为 SDK `1.32.3`、Axios `1.23.0`、Zod `4.6.7`。`npm audit` 报告0项漏洞（截至 2026-12-23），但仍需单独进行 OSV 复审。

## ⚠️ 许可证

MIT License

---

## 🙏 致谢

- [公共交通开放数据中心 (ODPT)](https://www.odpt.org/)
- [日本气象厅 API](https://www.jma.go.jp/jma/index.html)
- [Docomo Bike Share GBFS](https://docomo-cycle.jp/)
- [HELLOCYCLING（OpenStreet）GBFS](https://www.hellocycling.jp/)
- [国土地理院 指定紧急避难场所・指定避难所数据](https://hinanmap.gsi.go.jp/hinanjocp/hinanbasho/koukaidate.html)（加工数据集：[japan-opendata/japan-evacuation-shelters-gsi](https://huggingface.co/datasets/japan-opendata/japan-evacuation-shelters-gsi)，2026-11-14 获取，CC BY 4.0 / 兼容国土地理院内容使用条款）

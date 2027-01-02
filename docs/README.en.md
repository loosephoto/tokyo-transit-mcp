🌐 **Language / 言語 / 语言**: [日本語](../README.md) | [English](#english) | [中文](README.zh.md)

---

<a id="english"></a>
# 🚃 Tokyo Transit MCP Server

**Integrated Tokyo Metropolitan Area Public Transit Information MCP Server powered by ODPT API + Japan Meteorological Agency API**

Search across every mode of transport in the Tokyo area — trains, monorails, AGT, trams, water buses, ferries, buses, and bike-sharing — through a single MCP server. A concise note for the LLM (not user-facing prose) is generated from weather and operational status in Japanese, English, and Chinese.

**With the official release of Hermes Agent, tokyo-transit-mcp is now an officially released version as well.**

> **First steps**: ask "How do I get from Tokyo Station to Shibuya?" for route search, or "Given today's weather and service status, how should I get from Asakusa to Tokyo Station?" for weather- and disruption-aware advice.
> Route search runs on the embedded graph, so it works even without `ODPT_API_KEY`. Real-time service status, timetables, fares and similar ODPT data require the key.

---

## ✨ Features

Beyond simple route search, this server integrates weather data and public transit open data (ODPT / GBFS / GTFS) to deliver real-time transit advice. Key features:

### 🚉 Integrated Transit Agencies

**Covers 141 lines / 1,646 stations** (route search runs on the built-in graph without an API key):

| Type | Supported Operators (Lines) |
|:---|:---|
| 🚃 Railways | **JR East**: Yamanote, Keihin-Tohoku, Chuo (Rapid), Chuo-Sobu (Local), Sobu (Local), Sobu (Rapid), Saikyo, Keiyo, Musashino (incl. Osaki Branch), Joban (Rapid), Joban (Local), Nambu, Nambu Branch, Tokaido, Yokosuka, Shonan-Shinjuku, Yokohama, Ome, Itsukaichi, Tsurumi (Main / Umishibaura Branch / Okawa Branch), Sagami, Hachiko, Kawagoe, Takasaki, Utsunomiya, Narita<br>**Tokyo Metro**: Ginza, Marunouchi (incl. branch), Hibiya, Tozai, Chiyoda, Hanzomon, Yurakucho, Fukutoshin, Namboku<br>**Toei Subway**: Asakusa, Mita, Shinjuku, Oedo<br>**Private / third-sector**: Odakyu (Odawara, Tama, Enoshima), Keio (Main, Takao, Sagamihara, Dobutsuen, Inokashira), Seibu (Ikebukuro, Shinjuku, Haijima, Chichibu, Sayama, Yurakucho, Tamako, Seibuen, Tamagawa, Kokubunji, Toshima), Tobu (Tojo, Isesaki, Nikko, Ogose, Daishi, Kameido, Noda, Utsunomiya), Keikyu (Main, Airport, Daishi, Zushi, Kurihama), Keisei (Main, Oshiage, Higashi-Narita, Kanamachi, Chiba, Chihara, Narita Sky Access), **Chichibu Railway (Chichibu Main Line)**, **Kanto Railway (Joso, Ryugasaki)**, Keisei Matsudo Line (formerly Shin-Keisei), Tokyu (Toyoko, Den-en-toshi, Meguro, Shin-Yokohama, Oimachi, Ikegami, Tamagawa), Sotetsu (Main, Izumino, Shin-Yokohama), Hokuso, Saitama Rapid, Toyo Rapid, Shibayama, Tsukuba Express, Rinkai, Minatomirai, Hakone Tozan, Fujikyu, Enoshima Electric Railway<br>**Yokohama Municipal Subway**: Blue Line, Green Line |
| 🚌 Buses | Toei / Seibu / Yokohama City Bus (parallel ODPT merge) + JR Bus Kanto & 41 Tokyo community buses & **8 local bus operators in Chiba/Saitama/Kanagawa** (Chiba Flower Bus, Saitama City Bus, Tobu Bus (Saitama), Seibu Kanko Bus (Chichibu), Enoden Bus, Chiba Chuo Bus, Maruken Tsubasa Kotsu, Kawagoe Kanko Bus) (individual GTFS-JP feeds). Stop search, transfer search, **bus⇔train⇔bus cross-modal transfers**, and non-step bus display supported |
| 🚡 AGT | Yurikamome, Nippori-Toneri Liner, Saitama New Urban Transit (New Shuttle), Seibu Yamaguchi Line (Otogi Line) |
| 🚝 Monorails | Tokyo Monorail, Tama Monorail, Shonan Monorail, Chiba Urban Monorail, **Disney Resort Line (Maihama Resort Line, 4-station loop)** |
| 🚋 Trams | Toden Arakawa Line (Tokyo Sakura Tram), Tokyu Setagaya Line |
| 🚢 Ferries | Tokai Kisen (Izu Islands & Ogasawara routes). Falls back to the built-in port list (19 ports) when ODPT GTFS is unavailable |
| 🚤 Water Buses | Tokyo Cruise (Asakusa - Odaiba - Toyosu) |
| ✈️ Flights | Haneda (HND) / Narita (NRT) arrivals & departures (AviationStack). Without a key, airport access routes are shown only (graceful degradation) |
| 🚲 Bike Sharing | Docomo Bike Share + HELLOCYCLING (GBFS API, 2 networks, ~16,500 ports) |

### 📝 Update History

Release notes are published in **[GitHub Releases](https://github.com/loosephoto/tokyo-transit-mcp/releases)** (latest: [v2.70.4](https://github.com/loosephoto/tokyo-transit-mcp/releases/tag/v2.70.4)). This README does not duplicate the history (an LLM-facing summary lives in `SKILL.md`, and the detailed changelog is in `CHANGELOG.md`).

### 📌 Notes for the LLM (`ai_transit_advice`)

Generates a concise **note** in `ai_transit_advice` for the model to weave into its answer (`[Note]` in English, `【留意】` in Japanese/Chinese). It is not user-facing prose to paste verbatim. The same note also appears as its own block in the Markdown body.

- **☀ Sunny** — no impact on travel
- **☔ Rainy** — slippery floors/stairs and extra transfer time
- **🌡 High Temperature** — heatstroke alert and hydration reminder
- **❄ Snow** — icy surfaces, delays, possible suspensions; allow extra time
- **🚨 Emergency** — shelter/evacuation links on suspensions or disasters

### 🛡 Safety & Fault Tolerance

- **Circuit Breaker** — 3 consecutive failures → 60s cooldown (gradually extended)
- **Unified Cache Management** — reduces API load by up to 80% (up to 24h caching)
- **Degraded Mode** — keeps partial operation during API disruptions
- **Severe weather & disaster safety logic** — suppresses travel-promoting supporting information (nearby bus stops, public-facility search, external transit links, bike share, etc.) during typhoons, flooding/heavy rain, fire, tsunamis and special warnings; bike alternatives are also hidden over 5 km and in extreme heat
- **LLM-Friendly JSON** — errors are emitted as structured data so AI can interpret context, retryability, and next options

- **Markdown + JSON output** — the response body is human/LLM-readable Markdown (tables, bullets, links), while the complete machine-readable JSON stays in the second content block and `structuredContent` (`TOKYO_TRANSIT_TEXT_FORMAT=json|markdown|both`, default both)

> [!WARNING]
> **Earthquake safety by transport mode**
>
> During an earthquake, normal routes and water routes are not presented as available; safety takes priority. For rail, tram, bus, AGT, and monorail, the guidance assumes a safety suspension and tells users to stay clear of falling objects, overhead wires, and platform edges while awaiting staff and local-authority instructions. For ferries and water buses, it tells users not to board or continue water travel; before boarding, move away from shorelines, piers, and the water toward designated shelters or higher ground. On board, do not disembark or enter the water on your own; follow the captain and crew instructions.
>
> For an earthquake affecting ground transport, `ground_emergency_shelters` is designed to return up to five **earthquake-designated emergency-shelter candidates** extracted from GSI municipality GeoJSON (names, addresses, common IDs, coordinates and distance, ordered by straight-line distance from the origin station). Candidates and map links do not establish the nearest safe destination, opening status, or a safe evacuation route; always follow local-authority, JMA, and on-site instructions. When candidates cannot be retrieved (location not covered or upstream fetch failure), it returns `data_available: false` with `reason` and a `note` explaining why. In the `-test earthquake` simulation no external fetch is performed; **mock shelter candidates** are returned clearly marked with `mock: true`, `reason: "simulation_mock"` and `mock_data: ["ground_emergency_shelters"]`, and the body shows a mock-candidate heading and caution. Snowfall and ordinary service disruptions do not show shelter search; bike-share alternatives are also hidden during snow/ice conditions because of fall risk.

### 💬 Easy Search in Natural Language

Station, bus stop, and port names are **automatically resolved by partial match, notation variance, and legacy names**, so exact input is not required. Simply pass natural expressions in Japanese, English, or Chinese — e.g. "route from Skytree to Telecom Center", "Odaiba to Toyosu", or "bus to Tokyo Big Sight".

**Search examples**:
```
route from Skytree to Telecom Center
Shibuya to Odaiba route
查询从浅草到台场的路线
bus stop near Tokyo Big Sight
ferry to Oshima from Tokyo
```

> ⚠️ **Note**: This server displays responses through an LLM model on the MCP client (Claude Desktop / Hermes, etc.). Depending on the model, **minor display variance (differences in wording, whether the note is omitted, etc.) may occur** for the search results and the note. The search engine's own JSON output is model-independent and consistent, but the final phrasing depends on the model in use.

### 🌐 Multi-Language Support

The full response — AI advice, station and line names, weather text, and errors — is localized in Japanese, English, or Chinese to match the user's question.

| User's language | Recommended `language` value | Response language |
|:---|:---|:---|
| Japanese | `ja` or omit | Japanese |
| English | `en` | English |
| Chinese | `zh` | Chinese |

The language is normally inferred from the question. When Japanese station names are used in an English or Chinese request, pass `language: "en"` or `language: "zh"` to ensure the intended response language.

### 🔧 Test Mode (-test)

Adding `-test <disruption_type>` to `search_route` simulates 20+ types of transport disruptions. See the "[Disruption Simulation](#en-test)" section for details.

---

## 🧭 How to read this README

- **New here**: What it can / cannot do → Setup → Asking in conversation.
- **Choosing a tool**: the 15-tool quick reference and the details below it.
- **Something is broken or results look odd**: Reading the output → Troubleshooting → Error handling.
- **Adjusting settings**: Required environment variables. API keys go only in `.env` at the repository root.
- **Development / data work**: Developer verification → CLAUDE.md and `.claude/rules/`.

## 🎯 What it can and cannot do

This server uses **MCP (a way to give an AI external tools)**. The AI handling the conversation calls the tools as needed; you do not run commands directly.

| What you want | What it can do | Caveats |
|---|---|---|
| Look up routes in Greater Tokyo | Route search across railways, subways, private lines, monorails, AGT, trams, buses, ferries and water buses, with a weather/service-aware note for the LLM | Routes, durations and fares are reference information. They depend on provider data and timetable delays or gaps |
| Resolve station and place names | Resolve stations, bus stops, ports and landmarks from partial names, old names, abbreviations, other languages and kana input | When several candidates match, it does not guess silently; it lists candidates for you to choose |
| Weather, service status, bike sharing | Japan Meteorological Agency (JMA), ODPT and GBFS data plus a concise LLM-oriented note in Japanese, English or Chinese | On API failures it degrades to partial data. Check official sources for safety decisions |
| Fares and timetables | Fare search between two stations and station timetable lookup | Fare coverage is limited to certain operators. Timetables depend on ODPT data |
| Flight times | Haneda/Narita departures and arrivals plus airport access routes | Flight times require `FLIGHT_API_KEY`; without it only airport access routes are shown |
| Test failure behaviour | `search_route` with `-test <disruption>` simulates disruption locally without calling external APIs | Simulation only; not real service information |
| Use from your own app | Connect from an MCP client (Claude Desktop, Claude Code, Hermes, etc.) over stdio | The server does not chat by itself; the client's LLM writes the answer |

---

## 📦 Setup

Clone the repository, install dependencies, then add the configuration to your MCP client (Claude Desktop / Hermes, etc.).

```bash
# Clone the repository
git clone https://github.com/loosephoto/tokyo-transit-mcp.git
cd tokyo-transit-mcp

# Install dependencies
npm install

# Set your ODPT API key (Get one from https://developer.odpt.org/)
echo 'ODPT_API_KEY=your_api_key_here' > .env
# Only if using flight times: set AviationStack API key (optional: https://aviationstack.com/)
echo 'FLIGHT_API_KEY=your_flight_api_key_here' >> .env
```

### MCP Client Configuration Example (Claude Desktop / Hermes, etc.)

Keep API keys **only** in the repository-root `.env`; do not put them in the MCP client's configuration file. The server resolves `.env` relative to `src/config.mjs`, so it does not depend on the MCP client's working directory.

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

Set the keys in `/path/to/tokyo-transit-mcp/.env`:

```dotenv
ODPT_API_KEY=your_api_key_here
FLIGHT_API_KEY=your_flight_api_key_here
```

Do not share or commit `.env`; it contains secrets.

---

## 🛠 Available Tools

This MCP server provides **15 tools**. See the quick-reference table for an overview and the sections below for details.

| # | Tool | Function | Main params |
|:--|:--|:--|:--|
| 1 | `search_route` | Route search (with weather & AI advice) | `from`, `to` |
| 2 | `get_station_info` | Station info (lines & operators) | `station_name` |
| 3 | `get_weather` | Weather & temperature (heatstroke alert when hot) | `area_name` |
| 4 | `search_fare` | Fare between two stations | `from`, `to` |
| 5 | `get_timetable` | Timetable for a station | `station_name`, `railway` |
| 6 | `search_bus` | Bus stop/route search, transfers, cross-modal | `busstop_name` / `from`+`to` |
| 7 | `search_flight` | Flight times & airport access routes | `airport`, `destination` |
| 8 | `list_transit_operators` | Operator list (with type filter) | `language`, `type_filter` |
| 9 | `get_operator_routes` | Routes & stations by operator | `operator_name` |
| 10 | `list_ferry_ports` | Ferry / water bus ports list | `language` |
| 11 | `search_ferry` | Ferry / water bus route search | `from_port`, `to_port` |
| 12 | `list_community_buses` | Tokyo community buses (41 municipalities) | `language` |
| 13 | `get_running_status` | Real-time service status by operator | `operator`, `language` |
| 14 | `find_nearby_stops` | Nearest stations / bus / bike share / water bus by coordinates | `lat`, `lon` |
| 15 | `find_nearby_shelters` | Offline search for Designated Emergency Evacuation Sites (8 hazards) & Designated Shelters (general/welfare), legally separated (9 prefectures, `2026-11-14` snapshot) | `location` / `lat`, `lon` |

### 1. `search_route` — Route Search (Main Feature)

**Function**: Searches a route from departure to arrival station, automatically fetches weather and transit status, and adds AI advice. The entire response (station/line names, weather, errors) is auto-localized to the input language (ja/en/zh).

```
search_route(from: "Shibuya", to: "Shinjuku")
```

**Parameters**:
- `from` (string) — Departure station name
- `to` (string) — Arrival station name
- `language` (string, optional) — Force response language `ja` / `en` / `zh`. When omitted, the language is auto-detected from the station names; pass the user's query language to guarantee the response language (e.g. pass `language: "en"` when the user asked in English even if the station names are Japanese)
- `user_location` (object, optional) — User's current location `{ lat: number, lon: number }`. When provided, bike-share guidance during service suspensions is based on the current location (otherwise on the departure station)

> [!TIP]
> **Search with attraction and landmark names**
>
> Use attraction, theme park, shrine, temple, park, or museum names in `from` / `to`; they are converted to the nearest station before route search. English and Chinese facility names, park names, and common aliases are supported.

| Category | Examples |
|:---|:---|
| Theme parks & attractions | Tokyo Disneyland, Sanrio Puroland, Roppongi Hills, Imperial Palace, Hama-rikyu |
| Shrines, temples & history | Meiji Shrine, Sensoji, Kanda Myojin, Naritasan Shinshoji, Kabukiza |
| Parks & gardens | Toneri Park, Yoyogi Park, Koishikawa Korakuen, Kiyosumi Gardens, Showa Kinen Park |
| Museums & cultural venues | Mori Art Museum, The National Art Center, teamLab, Tokyo National Museum, Miraikan |

**Examples**:
```text
search_route(from: "Tokyo", to: "Sanrio Puroland", language: "en")
search_route(from: "Tokyo", to: "Mori Art Museum", language: "en")
search_route(from: "东京", to: "三丽鸥彩虹乐园", language: "zh")
search_route(from: "Shibuya", to: "Yoyogi Park", language: "en")
search_route(from: "涩谷", to: "代代木公园", language: "zh")
```

> [!NOTE]
> When cultural or arts facilities are available around the arrival station, `destination_cultural_facilities` contains their names, categories, and walking estimates. It may include museums, theatres, traditional performing arts, shrines/temples, science museums, and aquariums.

**Response Example**:
```json
{
  "status": "SUCCESS",
  "from": "Shibuya",
  "to": "Shinjuku",
  "weather_text": "Tokyo Area: Sunny",
  "direct_search_url": "https://transit.yahoo.co.jp/...",
  "ai_transit_advice": "[Note] Clear weather; no impact on travel.",
  "community_bus_access": [{ "station": "Shibuya", "buses": [{ "bus": "Hachiko Bus", "stop": "Shibuya Stn East Exit" }] }],
  "gov_facility_search_support": { "...": "..." },
  "station_bus_stops": { "...": "..." },
  "fare_available": true
}
```

> For fields shown during suspensions and severe weather (such as `full_suspended_lines`, `partially_suspended_lines`, `alternative_route` and `auxiliary_info_suppressed`), see the "Service Disruptions and Safety Display" section.

**Test Mode** (see the Disruption Simulation section below for details):
```
search_route(from: "Tokyo -test typhoon", to: "Shinjuku")
search_route(from: "Shinjuku -test earthquake", to: "Shibuya")
search_route(from: "东京 -test 台风", to: "新宿")
```

### 2. `get_station_info` — Station Info

Gets basic station information (serving lines, operators, etc.).

```
get_station_info(station_name: "Shibuya", operator: "tokyometro")
```

### 3. `get_weather` — Weather Info

Fetches weather and temperature from the JMA API. Displays a heatstroke caution when hot.

```
get_weather(area_name: "Tokyo")
```

### 4. `search_fare` — Fare Search

Searches fares between two stations from ODPT data (Tokyo Metro, Toei, Yokohama Municipal Subway, Tsukuba Express, Rinkai Line, Yurikamome, Tama Monorail).

> [!NOTE]
> Only the operators above provide fare data to ODPT. Fares **cannot be computed** for JR East, JR Central, Odakyu, Keio, Seibu, Tobu, Keikyu, Keisei, Sotetsu, Tokyu, Minatomirai Line, Hakone Tozan, Hokuso, Saitama Railway, Toyo Rapid, Shibayama Railway, Tokyo Monorail, etc., nor for through-fares across multiple operators. In such cases a `fallback_url` (Yahoo! Transit) is returned.

```
search_fare(from: "Shibuya", to: "Shinjuku")
```
```json
{
  "fares": [{ "operator": "TokyoMetro", "ticket": 200, "ic": 198 }]
}
```

### 5. `get_timetable` — Timetable Search

Searches the timetable of a station from ODPT data.

```
get_timetable(station_name: "Shibuya", railway: "Yamanote Line")
```

### 6. `search_bus` — Bus Route & Transfer Search

> [!TIP]
> Search Toei, Seibu, Yokohama City, and community buses across 41 Tokyo municipalities. ODPT stop-order data also enables bus⇔train⇔bus cross-modal routes.

| What you can do | Parameter | Notes |
|:---|:---|:---|
| Find stops and routes | `busstop_name` | Bus and municipality names are accepted |
| Find transfers | `from` + `to` | Supports transfers across routes and operators |
| Prefer a mode | `vehicle` | `bus` / `train` / `community_bus` / `ferry` / `any` |
| Check accessibility | Automatic | Shows non-step bus information and municipal guidance |

```text
search_bus(busstop_name: "Shibuya Station")
search_bus(from: "Shibuya Station", to: "Shimbashi Station")
search_bus(from: "Asakusa", to: "Ueno", vehicle: "bus")
```

> [!NOTE]
> Stop search falls back to built-in community-bus/JR Bus data during ODPT outages. Integrated transfer search needs stop-order data and may not return a route during an ODPT outage. JR Bus Kanto supports stop search only.

### Development & regression checks

After code changes, run the syntax check and multilingual regression probes. `npm test` checks not only the main results but also auxiliary fields such as `weather_text`, `nearby_suggestions`, station names, and line names.

```bash
npm run build        # node --check src/index.mjs
npm test             # 35 Japanese / English / Chinese regression cases
npm run test:bus     # live bus-transfer probe; may take a long time depending on the API
npm run test:vehicle # deterministic vehicle-preference mock regression
```

Use the exit code of `npm test` as the CI quality gate. A timeout in the live bus-transfer probe should be evaluated separately from the deterministic mock regressions.

### 7. `search_flight` — Airport Flight Times & Arrival Display

> [!TIP]
> Check Haneda/Narita arrivals or departures together with rail access to a destination. Airport names can be given in Japanese, English, Chinese, or as IATA codes.

| What you can do | Parameter | Notes |
|:---|:---|:---|
| Look up arrivals/departures | `airport` + `direction` | Haneda / Narita / HND / NRT, etc. |
| Look up a specific flight | `flight_number` | Example: `NH001` |
| Find post-arrival access | `destination` | Suggests rail access from the arrival terminal |
| See major-station access | Omit `destination` | Arrival searches auto-return `access_routes` |

```text
search_flight(airport: "Haneda Airport", direction: "arrival")
search_flight(airport: "Narita Airport", direction: "arrival", destination: "Tokyo Station")
search_flight(flight_number: "NH001", direction: "arrival")
```

> [!NOTE]
> Flight times require the [AviationStack](https://aviationstack.com/) API (`FLIGHT_API_KEY`). The free plan supports current-day data only and does not support `flight_date`. ODPT realtime data covers ANA (NH) and JAL (JL) for the current day only, so a non-today `flight_date` or an unsupported airline never returns current-day flights as that result (the response states why). Airport access routes remain available without a key.

### 8. `list_transit_operators` — Transit Operators List

Lists all operators (rail, AGT, monorail, tram, ferry) with a type filter.

```
list_transit_operators(language: "en", type_filter: "all")
```

### 9. `get_operator_routes` — Routes by Operator

Lists all routes and stations of a given operator.

```
get_operator_routes(operator_name: "yurikamome")
```

### 10. `list_ferry_ports` — Ferry / Water Bus Ports List

Lists all ports of Tokai Kisen (Izu Islands routes) and Tokyo Cruise (water buses).

```
list_ferry_ports(language: "en")
```

### 11. `search_ferry` — Ferry / Water Bus Route Search

Searches routes and timetables between ports. Before returning them, it checks **JMA tsunami warnings/advisories**. When an active warning applies to the tsunami forecast area of either port, it stops route/timetable guidance and switches to water-travel safety guidance.

> [!WARNING]
> **Water-transport safety during a tsunami warning/advisory**
>
> Do not board a ferry or water bus, and stop water travel. Before boarding, move away from shorelines, piers, and the water; follow local-authority instructions to higher ground or a tsunami-designated emergency shelter. On board, do not disembark or enter the water on your own; follow the captain and crew instructions.
>
> The returned `tsunami_emergency_shelter` contains **tsunami-designated emergency-shelter candidates** extracted from GSI municipality GeoJSON, ordered by distance. It includes names, addresses, common IDs, coordinates, and distance. Always verify the appropriate shelter, opening status, and evacuation route through official local-authority information.

During normal conditions, the response includes `maritime_safety_status` with the JMA tsunami-information check time and official source link.

```text
search_ferry(from_port: "Tokyo", to_port: "Oshima")
search_ferry(from_port: "Asakusa", to_port: "Hama-rikyu")
```

### 12. `list_community_buses` — Tokyo Community Buses

Lists **41 community buses across Tokyo wards/cities** published by the Tokyo Bus Association, including Chii-bus, Hachiko Bus, Mu-Bus, Sugimaru, and Hanabus. Each entry comes with the official municipal website URL for timetables and routes. Available in Japanese, English, and Chinese.

```
list_community_buses(language: "ja")   # ja / en / zh
```

### 13. `get_running_status` — Real-time Service Status

Retrieves official service status for a specified operator or all operators. If live data cannot be retrieved, the response falls back gracefully with the official page link.

```text
get_running_status(operator: "tokyometro", language: "en")
get_running_status(operator: "all", language: "en")
```

- `operator` (string, optional) — Operator key such as `jreast`, `tokyometro`, `toei`, or `keikyu`. Omit it or use `all` to query all operators.
- `language` (string, optional) — Response language: `ja`, `en`, or `zh`.

The response includes each operators `available` flag, official `url`, update time, and line-level `status`, `status_text`, and `detail`.

### 14. `find_nearby_stops` — Nearest Stations & Bus Stops

Given latitude/longitude (e.g. from a phone's GPS), returns the nearest stations, bus stops, bike share ports, and water bus / ferry piers in distance order with walking-time estimates. Each item includes the name, distance, walking time, serving lines (stations), operator and route count (bus stops), rentable bike count (bike share), and a Google Maps link. If nothing is found within the radius, the search expands automatically (1 km → 2 km → 5 km) and says so. Even during an ODPT outage, stations are answered from the built-in coordinate dictionary (bus stops / bike share / piers report "currently unavailable"). Input coordinates are never stored or logged.

```text
find_nearby_stops(lat: 35.731, lon: 139.8148)                       # stations + bus stops (default)
find_nearby_stops(lat: 35.731, lon: 139.8148, type: "busstop")      # bus stops only
find_nearby_stops(lat: 35.731, lon: 139.8148, type: "station", language: "en")
```

- `lat` / `lon` (number, required) — Latitude / longitude.
- `type` (string, optional) — `station` / `busstop` / `bike` / `ferry` / `all` (default `all` = everything; `ferry` covers both water bus piers and ferry terminals).
- `radius_m` (number, optional) — Search radius in meters (default 1000).
- `limit` (number, optional) — Max results per type (default 5).
- `language` (string, optional) — Response language `ja` / `en` / `zh`. Coordinates alone resolve to Japanese, so specify it when answering in English or Chinese.

Bus stops cover Toei, Seibu, and Yokohama City Bus; bike share covers docomo bike share and HELLO CYCLING (rentable ports only); water bus / ferry covers Tokyo Cruise (Asakusa, Hamarikyu, Hinode Pier, Odaiba, Toyosu, Takeshiba) and Tokai Kisen piers. Uncovered kinds are noted as such.

### 15. `find_nearby_shelters` — Nearby Evacuation Sites & Designated Shelters

Given a station/landmark name or coordinates, searches the offline GSI snapshot covering 9 prefectures (Ibaraki, Tochigi, Gunma, Saitama, Chiba, Tokyo, Kanagawa, Yamanashi, Shizuoka; retrieved `2026-11-14`) and returns **Designated Emergency Evacuation Sites** (Basic Act on Disaster Management Art. 49-4; immediate life-saving evacuation, 8 hazard flags) and **Designated Shelters** (Art. 49-7; temporary stay, general/welfare) in legally distinct sections, ordered by straight-line distance. Runs completely offline and never exposes input coordinates in outputs or map links.

> **Source Attribution & GSI Official Notices (1–4)**
>
> Source: Geospatial Information Authority of Japan (GSI) "Designated Emergency Evacuation Sites and Designated Shelters Data" (municipal registrations, retrieved `2026-11-14`), processed via [Japan Open Data Lab](https://huggingface.co/datasets/japan-opendata/japan-evacuation-shelters-gsi).
>
> 1. Registered by municipal mayors under Articles 49-4 and 49-7 of the Basic Act on Disaster Management. Records may be outdated or incomplete; always confirm the latest official status with the relevant municipality.
> 2. Understand the distinction between Designated Emergency Evacuation Sites (immediate life-saving evacuation, designated per hazard type) and Designated Shelters (facilities for temporary stay after a disaster).
> 3. Upstream GSI data is updated continuously (this offline snapshot reflects `2026-11-14`).
> 4. When sharing derived information with third parties, ensure notices 1–3 above are accurately conveyed.
>
> Rebuild offline data: `npm run evacuation:build` (SHA-256 verified using `devDependencies`: `hyparquet` / `hyparquet-compressors`; zero added runtime dependencies).



---

<a id="en-test"></a>
## 💬 Asking in conversation

You do not need to memorise arguments. Start by asking in plain language; if the request is not understood, mention the tool name.

**Route search**

```text
How do I get from Asakusa to Tokyo Station, taking the weather into account?
```

**Weather and service status**

```text
What is the weather in Tokyo today, and could it affect train operations?
```

**Bus and ferry searches**

```text
How do I get from Tokyo Big Sight to Odaiba by bus and train?
```

**Asking in Japanese or Chinese**

```text
浅草から東京駅までの経路を教えて
查询从浅草寺到东京晴空塔的路线
```

When you ask in English or Chinese, explicitly set `language` to `"en"` or `"zh"` for stable response language.

## 📊 Reading the output

Responses have two parts: **human-readable Markdown** and **machine-oriented JSON**. The JSON appears in the second content block and in `structuredContent` (`TOKYO_TRANSIT_TEXT_FORMAT=json|markdown|both`, default `both`).

| Field | How to read it |
|---|---|
| `status` | `SUCCESS` (ok), `NO_DATA` (no match; not an error), `ERROR` (failed), `CANCELLED` (cancelled), `EMERGENCY_MODE_ACTIVE` (emergency mode such as an earthquake), `TEST_MODE` (`-test` simulation) |
| `error_type` | Kind of failure (examples: `INVALID_INPUT`, `API_TIMEOUT`, `CIRCUIT_BREAKER_OPEN`, `NETWORK_ERROR`, `RATE_LIMIT_BUDGET_EXCEEDED`, `STATION_NOT_FOUND`, `AMBIGUOUS_STATION`, `AMBIGUOUS_BUS_STOP`, `AMBIGUOUS_LINE`, `NO_ROUTE`) |
| `retryable` / `suggestions` / `fallback_url` | Whether retrying may help, suggested next steps, and a fallback external search link |
| `ai_transit_advice` | The **LLM-oriented note** derived from weather and service status (starts with `【留意】` in ja/zh and `[Note]` in en). It is not a finished user-facing answer |
| `candidates` and similar fields | When a station or bus stop is ambiguous, the returned candidates. Re-enter the displayed label as-is to choose one |
| `full_suspended_lines` / `partially_suspended_lines` / `alternative_route`, etc. | Full vs. section-limited suspensions, severe-disaster suppression and alternative routes (including walking) are described in "Service Disruptions and Safety Display" |

When `status` is `ERROR`, check `suggestions` in the body or wait a little and retry.

## 🔧 Troubleshooting

| Symptom | Check and fix |
|---|---|
| Tools do not appear in the MCP client | Check Node.js is 20.3 or newer (`node:sqlite` persistent cache and GTFS index are auto-enabled on Node.js 22.13+). Use an **absolute path** to `src/index.mjs` in `mcp.json`, and restart the client after changing settings |
| Warning `ODPT_API_KEY is not set` appears | Put `ODPT_API_KEY=...` in `.env` at the repository root (not in the MCP client settings file) |
| Weather or service status is unavailable | Possibly a temporary JMA/ODPT failure or rate limit. Wait and retry, and check `error_type` and `retryable` |
| You see `429` or `API_TIMEOUT` | Automatic retries and the circuit breaker are active. Avoid rapid repeated calls; wait and retry |
| A station name is not resolved or candidates appear | If candidates are shown, re-enter the displayed label as-is (for example `Ryogoku (JR Sobu Line)` in the response's language). Try variations such as dropping "Station" |
| An English or Chinese question returns Japanese | Set the tool's `language` to `"en"` or `"zh"` explicitly |
| No flight times appear | `FLIGHT_API_KEY` is not set. Only airport access routes are shown |
| No fare appears | Fare search covers only certain operators (Tokyo Metro, Toei, Yokohama Municipal, TX, Rinkai, Yurikamome, Tama Monorail) |
| `npm test` fails | `npm test` includes live probes, which can fail temporarily due to 429s etc. Re-run the failing test individually to isolate it (see Developer verification) |

## 🚧 What not to expect

| Common expectation | Actual constraint |
|---|---|
| Service status and routes are always current and accurate | Depends on update timing and failures at ODPT, JMA and other providers. Check official sources before travelling |
| Every route and fare is searchable | Fares cover only some operators. Routes cover the lines and stations included in the data |
| Booking, payment or actually executing a journey | Search only; no reservations, purchases or fare settlement |
| Normal guidance during earthquakes or severe weather | During earthquakes guidance switches to safety-first mode and suppresses bike recommendations etc. Confirm evacuation destinations with official information and on-site instructions |
| Flight times are always available | Only with `FLIGHT_API_KEY`. ODPT real-time flight data has no operating date, so other dates cannot be specified |
| The model's wording is always identical | The MCP client's LLM writes the final prose, so phrasing may vary |

---

## 🚦 Service Disruptions and Safety Display

During disruptions, severe weather and disasters, unusable routes and travel-promoting supporting information are presented safety-first (the same rules apply to `-test` simulations).

### Full-line vs. section-limited suspensions (#146)

- The body prints "⛔ Suspended lines: <line>" only for full-line suspensions, and "⛔ Partially suspended lines (section-limited): <line> (<section>)" for section-limited suspensions. Lines with turn-back operation only are not shown as fully suspended (ja/en/zh).
- Structured output keeps `suspended_lines` (all disrupted lines, for compatibility) and adds `full_suspended_lines` and `partially_suspended_lines`. Section details are in `suspended_sections` / `turnback_operations`.

### Supporting-information suppression in severe disasters (#148)

- During typhoons, flooding/heavy rain, fire, tsunami (earthquakes use the dedicated safety response) and JMA special warnings, the same basis as the earthquake response suppresses travel-promoting supporting information (community bus access, station bus stops, public-facility search, external transit search (Yahoo! Transit) links, cultural facilities, destination bike share and bike-share alternatives), and returns `auxiliary_info_suppressed` (`reason: "severe_disaster"`, `note`).

### Bike-share alternative suitability (#148)

- Not offered when the straight-line distance between origin and destination exceeds 5 km; `cycling_alternative_suppressed` is returned (`reason: "distance_too_far"`, `straight_line_distance_km`, `note`).
- When offered, `cycling_alternative` includes `straight_line_distance_km`, `estimated_cycling_minutes` and `caution` (traffic, weather, fitness). Suppressed in extreme heat (heatstroke risk).

### When no usable route is available (#149, v2.65.0)

If no operational route can be found because of suspensions or disruptions (`route_operational: false`), `routes` is kept for compatibility but marked with `routes_are_reference_only: true`, and the body shows "⚠️ Reference route (includes suspended sections; currently not usable)" instead of the normal "Route: ..." heading.

- If the origin and destination stations are within 1.5 km straight-line, a walking alternative is offered in `alternative_route` (`available: true`, `type: "walk"`, `straight_line_distance_m`, `walk_minutes`, `directions_url`, `caution`) and shown near the top of the body with distance, estimated time and a caution.
- Otherwise `alternative_route: { available: false, reason, note }` is returned: `reason: "walking_distance_too_far"` over 1.5 km, `reason: "severe_disaster_suppression"` during a severe disaster or special warning (walking alternative withheld), and `reason: "no_operational_route"` when coordinates are unavailable. The body states that no usable route is currently available.

---

## 🚨 Disruption Simulation (-test mode)

To test system behavior under severe weather or transit disruptions during development, a test mode is provided. Appending `-test <disruption_type>` to `search_route` triggers simulated responses without calling external APIs (ODPT, JMA, GBFS, GSI). Supports multilingual keywords (English, Japanese, Chinese).

**Example**:
```
Check route from Asakusa to Shibuya -test typhoon
Check route from Asakusa to Shibuya -test earthquake
查询从浅草到涩谷的路线 -test 台风
```

| English | Japanese | Chinese | Simulation Details |
|:---|:---|:---|---|
| `typhoon` | `台風` | `台风` / `颱風` | Typhoon approaching, emergency warning, service suspended |
| `earthquake` | `地震` | `地震` | Earthquake service suspension |
| `flood` | `浸水` | `积水` / `淹水` / `浸水` | Station area flooding, service suspended |
| `accident` | `人身事故` | `人身事故` / `人员伤亡` | Personal accident delay / service suspended |
| `fire` | `火災` | `火灾` / `火災` | Fire incident service suspended |
| `vehicle_failure` | `車両故障` | `车辆故障` / `車輛故障` | Train vehicle failure, service suspended |
| `delay` / `train_delay` | `遅延` / `車両遅延` | `晚点` / `延误` | Train/vehicle delay, service continues with disrupted timetable |
| `blackout` / `power_outage` | `停電` | `停电` / `停電` | Power outage train stoppage |
| `signal_failure` | `信号故障` | `信号故障` / `信號故障` | Signal failure service suspended |
| `heatwave` / `extreme_heat` | `猛暑` | `酷暑` / `高温` | Extreme heat / heatstroke warning |
| `heatstroke` | `熱中症` | `中暑` | Heatstroke alert |
| `snow` / `snowfall` | `降雪` | `降雪` / `积雪` | Snowfall delays & slippery platform warnings |
| `heavy_rain` | `豪雨` | `暴雨` / `豪雨` | Heavy rain / flood advisory |
| `fallen_tree` | `倒木` | `倒木` / `树木倒伏` | Service suspended due to fallen trees from strong winds |
| `service_suspension` | `運転見合わせ` / `運休` | `暂停运行` / `停运` | Train service suspension |
| `resumed` / `service_resumed` | `再開` / `復旧` | `恢复运行` / `恢复运营` | Services resumed (residual delays may remain) |
| `derailment` | `脱線事故` / `脱線` | `脱轨` / `脱轨事故` | Train derailment service suspension / turn-back operation |

### Specifying the incident line and section (derailment, etc.)

Append `@<line>:<from>-<to>` to the disruption type (one token without spaces), e.g. `-test derailment@Ginza:Ginza~Akasaka-mitsuke`.

| Input | Behavior |
|:---|:---|
| `derailment` | Line and section unspecified: no alternative route is calculated, and the reason is shown in the body and `simulated_incident.assumption` |
| `derailment` with a line shorthand (e.g. `銀座線で脱線事故`) | Resolves the line shorthand (銀座線 → Tokyo Metro Ginza Line). The section is unspecified, so the whole line is assumed suspended and stated explicitly |
| `脱線事故@銀座線:銀座-赤坂見附` | Suspends the given section (Ginza–Akasaka-mitsuke) and assumes turn-back operation on the remaining sections (Asakusa–Ginza / Akasaka-mitsuke–Shibuya) |

- Line names accept official names, shorthands (`銀座線`, `山手線`) and English/Chinese display names (`Ginza`). Ambiguous hints return candidates.
- Section separators: `-`, `〜`, `~`, `から`. English station names work too (`Ginza~Akasaka-mitsuke`).
- The incident location is returned machine-readably in `simulated_incident` (`line`, `section`, `section_specified`, `assumption`).
- Disruption types that assume service continues (delay, heatstroke, resumed, etc.) return the normal route without applying a suspension.
- The body begins with a simulation notice (ja/en/zh).
- `suspended_lines` is kept for compatibility and lists all disrupted lines (full and partial). Use `full_suspended_lines` and `partially_suspended_lines` to distinguish full-line suspensions from section-limited suspensions and turn-back operations.

### Simulation behavior (#148)

- **No external API calls**: `-test` does not call ODPT, JMA, GBFS or GSI, and returns `simulated_incident.external_api_called: false` (earthquake format: `external_api_called: false`). Shelter candidates are not fetched; mock candidates are returned with `mock: true`, `reason: "simulation_mock"` and `mock_data: ["ground_emergency_shelters"]` (names include `[Mock]`, with a mock heading and caution in the body).
- **Simulation notice at the top**: every format (including earthquake) starts with "🧪 [Simulation] This is a -test simulation result. It is not real service information." (ja/en/zh).
- **Severity `severity_level`**: included in the structured output so clients can adapt how they present each level.

| severity_level | Examples | Behavior |
|:---|:---|:---|
| `emergency` | typhoon, flood/heavy rain, fire, tsunami, earthquake | Suppresses route guidance or travel-promoting supporting information; prioritizes evacuation/safety guidance |
| `suspension` | accident, derailment, vehicle failure, power outage, signal failure, snow, fallen tree, service suspension | `EMERGENCY_MODE_ACTIVE`; shows alternative routes, turn-back operations and substitute transport |
| `advisory` | delay, extreme heat, heatstroke, resumed, gate/baggage delay, bus congestion, ferry cancellation | `TEST_MODE`; service assumed to continue, normal route plus [Note] |
| `unsupported` | unknown disruption type | No service impact applied; states it is unsupported and returns the normal route |

- **Unknown and composite types**: unsupported types set `unsupported_failure_type: true` (`severity_level: "unsupported"`) and return the normal route without fabricated suspension text. Composite input such as typhoon + flood lists both in `simulated_failure_types` and includes both notes.
- Supporting-information suppression in severe disasters and bike-share suitability are described in the "Service Disruptions and Safety Display" section above (the same basis applies to live severe weather and special warnings).
- **Advice memo handling**: `ai_transit_advice` is an LLM-facing `[Note]` memo placed verbatim in the body. If a client rephrases it, keep the safety content (evacuation, suspensions, substitute transport, etc.).

---

## 🛡 Error Handling

All errors are returned in a unified JSON format so that LLMs can quickly and appropriately fall back or explain the reason.

```json
{
  "status": "ERROR",
  "error_type": "NETWORK_ERROR",
  "error_code": 502,
  "retryable": false,
  "suggestions": ["Please search directly on Yahoo! Transit."],
  "fallback_url": "https://transit.yahoo.co.jp/..."
}
```

| Error Type | Equivalent HTTP | Retryable |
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

## 🔄 System Architecture

Architecture overview showing context requests from MCP clients routed to open APIs (ODPT/JMA/GBFS/GTFS) safely and efficiently.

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

## 📊 Caching Strategy

Appropriate TTLs (Time To Live) are configured according to data update frequencies to reduce unnecessary API calls and ensure high performance.

| Data | TTL | Reason |
|:---|---:|:---|
| Weather Info | 10 mins | Based on JMA update frequency |
| Bus Info | 10 mins | Static real data |
| Bike Share | 30 secs | Real-time availability |
| Timetables | 1 hour | Static schedule data |
| Fares | 24 hours | Rarely changes |
| Ferry GTFS | 1 hour | Static schedule data (falls back to the built-in port list when ODPT GTFS is unavailable) |

---

## 🔐 Required Environment Variables

Integrating with ODPT (Open Data Center for Public Transportation) requires the following environment variables.

| Variable | Required | Description |
|:---|---:|:---|
| `ODPT_API_KEY` | ✅ | Required (obtained from [ODPT](https://developer.odpt.org/)) |
| `FLIGHT_API_KEY` | ⚪ | For flight times ([AviationStack](https://aviationstack.com/)). Without it, only airport access routes are shown (graceful degradation) |
| `TOKYO_TRANSIT_TEXT_FORMAT` | ⚪ | Response body format: `both` (default, Markdown + JSON) / `markdown` (slimmer) / `json` (previous behavior) |
| `TOKYO_TRANSIT_SQLITE_CACHE` | ⚪ | Set to `off` to disable the node:sqlite persistent cache (L2) and GTFS index (enabled automatically on Node.js 22.13+; when disabled, the previous in-memory + `.cache/gtfs` cache is used) |
| `TOKYO_TRANSIT_CACHE_DB` | ⚪ | SQLite file path for the L2 persistent cache (default: `.cache/transit-cache.sqlite`) |
| `TOKYO_TRANSIT_GTFS_DB` | ⚪ | SQLite file path for the GTFS index (default: `.cache/gtfs-index.sqlite`) |

---

## 💾 Data storage and external requests

- **API keys only in `.env`**: `ODPT_API_KEY` and the optional `FLIGHT_API_KEY` are stored in `.env` at the repository root, not in MCP client settings or code. `.env` is ignored by `.gitignore`.
- **Local cache**: Downloaded GTFS zip files are cached in `.cache/gtfs/` for up to one hour (ignored by `.gitignore`). Expired cache files are removed automatically at startup and on each cache write. On Node.js 22.13+, response caches for semi-static data (fares, timetables, bus stops, evacuation sites, weather, etc.) and the GTFS index are stored in `.cache/transit-cache.sqlite` (max 64 MB) and `.cache/gtfs-index.sqlite`, and are kept for up to 7 days after expiry as an outage fallback (`TOKYO_TRANSIT_SQLITE_CACHE=off` disables this). Realtime data (bike share, flights, tsunami alerts) and user coordinates are never stored. The server does not store conversation content or user input history (station names you look up may remain as cache keys).
- **External requests**: Requests go to the ODPT API, the Japan Meteorological Agency API, GBFS (Docomo Bike Share / Hello Cycling), GTFS providers, and — when `FLIGHT_API_KEY` is set — AviationStack. Only the information needed for the query (search terms, station names, dates, etc.) and the API key are sent.
- **`-test` mode**: Returns simulated disruptions locally without calling external APIs.

## 🤖 Making the AI use it automatically

Registering the server does not guarantee that the AI will pick it on every turn. To make it reliable, mention the tool name in conversation (e.g. `mcp__tokyo_transit__search_route`), or put a rule in an always-read instruction file such as Hermes' `SOUL.md` (e.g. "Use `mcp__tokyo_transit__` tools for routes, service status and station information in Greater Tokyo").

For KANBAN workers, register the MCP server in the **worker's profile** (each profile has its own `mcp_servers`).

---

## 🏗 Project Structure

Directory layout and key files of this project.

```
tokyo-transit-mcp/
├── src/
│   ├── index.mjs                 # Server bootstrap, tool registration, re-exports
│   ├── config.mjs                # Shared state (envConfig / cache / CircuitBreaker / API constants)
│   ├── data/                     # Lines/stations/buses/ferries/landmarks/multilingual dictionaries
│   │   ├── station-names.mjs             # Merge re-export + RAILWAY/STATION_DISPLAY/LINE_DISPLAY
│   │   ├── station-names-*.mjs           # Domain sections of STATION_NAME_MAP
│   │   ├── expected-railway-counts.mjs   # Expected station counts per line (used by check-railway-integrity)
│   │   ├── prefecture-bounds.json        # Prefecture bounding boxes (lazy-loaded)
│   │   ├── railway-lines.mjs
│   │   ├── landmarks.mjs
│   │   ├── ferry-ports.mjs
│   │   ├── bus-routes.mjs
│   │   └── misc.mjs
│   ├── lib/                      # Pure utilities (lang / csv / geo / time / heap / jp-holidays / kana / kana-romaji / common / sqlite-store / gtfs-sqlite, etc.)
│   ├── advice/                   # AI advice / weather / earthquake safety (transit-advice / weather / earthquake)
│   └── handlers/                 # Tool implementations (search-route / route-graph / route-format / bus / bus-fetch / bus-graph / nearby / nearby-format / ferry / fare / timetable / flight / station-info / running-status)
├── tests/                        # Deterministic offline regression tests (run in parallel via run-offline-tests.mjs)
├── docs/                         # Multilingual documentation (README.en.md / README.zh.md / bus-en-todo.csv)
├── .claude/                      # Claude Code parallel-work support
│   ├── agents/                   # Domain subagents
│   └── rules/                    # Ownership / parallel worktree / verification gate / coding conventions
├── scripts/                      # Syntax check, parallel test runner, data gates, live probes
│   ├── check-syntax.mjs          # Syntax check for all .mjs files under src/
│   ├── run-offline-tests.mjs     # Parallel runner for tests/*.test.mjs
│   ├── probe-all-lang.mjs        # Live API multilingual probe (npm run test:probe)
│   ├── README.md                 # Scripts overview and archive policy
│   └── archive/                  # Historical / one-off investigation scripts
├── package.json
├── package-lock.json
├── README.md                     # Japanese documentation (main)
├── CHANGELOG.md                  # Detailed changelog (split from SKILL.md)
├── CLAUDE.md                     # Claude Code project guide
├── SKILL.md                      # Project skill definition
├── mcp.json                      # MCP client configuration example
├── .env.example                  # Environment variables sample
└── .env                          # API Keys
```

Dependency direction is one-way: `handlers → advice/data/lib → config` (v2.39.0 monolith split, issue #75).

---

## 🧪 Developer verification

After changes, run these checks (see `CLAUDE.md` and `.claude/rules/testing.md` for details).

```bash
npm run build                                   # syntax check under src/ (scripts/check-syntax.mjs)
npm test                                        # run tests/*.test.mjs in parallel (scripts/run-offline-tests.mjs)
npm run test:probe                              # live API multilingual probe (needs ODPT key and network)
node scripts/check-railway-integrity.mjs        # railway station counts vs expectations
node scripts/check-line-geometry.mjs            # station-order geometry checks
node scripts/check-ghost-transfer.mjs           # phantom transfers between same-name stations
node scripts/audit-same-name-stations.mjs       # same-name station audit
node scripts/test-bus-routes-expansion.mjs      # bus route expansion data check
```

- CI (`.github/workflows/ci.yml`) runs only offline tests and data checks that do not call external APIs.
- `npm test` runs only deterministic offline tests in parallel. Use `npm run test:probe` for live API checks (provider 429s or temporary outages may occur).
- Release notes live on GitHub Releases and `CHANGELOG.md`, not in this README (the LLM-oriented summary is in `SKILL.md`).

---

## 🐛 Bug Reports and Feature Requests

Please report bugs and feature requests through the [GitHub Issues tracker](https://github.com/loosephoto/tokyo-transit-mcp/issues).

### 🔍 Quality and Audit Status

- MCP tool `annotations` (`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`) are now provided on all 15 tools ([Issue #103](https://github.com/loosephoto/tokyo-transit-mcp/issues/103) resolved; `list_transit_operators`, `list_community_buses`, and `find_nearby_shelters` set `openWorldHint: false`).
- The MIT `LICENSE` and automated offline tests under `tests/` are complete ([Issue #109](https://github.com/loosephoto/tokyo-transit-mcp/issues/109)).
- Current dependencies are SDK `1.32.3`, Axios `1.23.0` and Zod `4.6.7`. `npm audit` reports zero vulnerabilities (as of 2026-12-23); an OSV rescan remains required.

## ⚠️ License

MIT License

---

## 🙏 Acknowledgments

- [Open Data Center for Public Transportation (ODPT)](https://www.odpt.org/)
- [Japan Meteorological Agency (JMA) API](https://www.jma.go.jp/jma/index.html)
- [Docomo Bike Share GBFS](https://docomo-cycle.jp/)
- [HELLOCYCLING (OpenStreet) GBFS](https://www.hellocycling.jp/)
- [GSI Designated Emergency Evacuation Sites & Shelters](https://hinanmap.gsi.go.jp/hinanjocp/hinanbasho/koukaidate.html) (packaged dataset: [japan-opendata/japan-evacuation-shelters-gsi](https://huggingface.co/datasets/japan-opendata/japan-evacuation-shelters-gsi), retrieved `2026-11-14`, CC BY 4.0 / GSI Terms compatible)

const VRAIN_API_BASE = "https://kttv-open.vrain.vn";
const WINDY_URL = "https://api.windy.com/api/point-forecast/v2";

const WINDY_STATIONS = [
  { code: "NMAV", name: "NM A Vương", lat: 15.779525, lon: 107.682545 },
  { code: "MR01", name: "Đập tràn", lat: 15.799722, lon: 107.61667 },
  { code: "MR02", name: "Tr.Tiểu học & TH b.trú Dang", lat: 15.828689, lon: 107.559727 },
  { code: "MR03", name: "UBND xã Tây Giang", lat: 15.885485, lon: 107.49253 },
  { code: "MR04", name: "Đồn biên phòng A Nông", lat: 15.961613, lon: 107.46756 },
  { code: "MR05", name: "Kiểm lâm A Tép", lat: 15.995892, lon: 107.510803 },
  { code: "MR06", name: "UBND xã A Vương", lat: 15.928032, lon: 107.532143 },
  { code: "MR07", name: "Tr.Tiểu học b.trú A Vương", lat: 15.943821, lon: 107.566262 },
  { code: "MR08", name: "Tr.Tiểu học A Rooih", lat: 15.867412, lon: 107.61396 },
];

function pad(n) {
  return String(n).padStart(2, "0");
}

function formatTimeVN(d) {
  const vn = new Date(d.getTime() + 7 * 60 * 60 * 1000);

  const y = vn.getUTCFullYear();
  const m = pad(vn.getUTCMonth() + 1);
  const day = pad(vn.getUTCDate());
  const h = pad(vn.getUTCHours());
  const min = pad(vn.getUTCMinutes());

  return `${y}-${m}-${day} ${h}:${min}:00`;
}

function levelRain(v) {
  const x = Number(v || 0);

  if (x <= 0) return "Không mưa";
  if (x < 10) return "Mưa nhỏ";
  if (x < 25) return "Mưa vừa";
  if (x < 50) return "Mưa to";
  return "Mưa rất to";
}

function keepSmallNumber(v) {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(3));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jsonOk(res, payload, cache = "s-maxage=300, stale-while-revalidate=600") {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", cache);
  return res.status(200).json(payload);
}

function jsonError(res, err, source = "rain") {
  res.setHeader("Access-Control-Allow-Origin", "*");
  return res.status(500).json({
    ok: false,
    source,
    error: err?.message || String(err),
  });
}

function getSourceFromRequest(req) {
  const q = String(req.query.source || req.query.mode || "").toLowerCase();

  if (q) return q;

  const url = String(req.url || "").toLowerCase();

  if (url.includes("/api/rain-30m")) return "vrain-30m";
  if (url.includes("/api/rain-avc")) return "avc";
  if (url.includes("/api/windy-rain")) return "windy";

  return "vrain-1h";
}

/* =========================
   VRAIN
========================= */

async function callVrain(path) {
  const apiKey = process.env.VRAIN_API_KEY;

  if (!apiKey) {
    throw new Error("Missing VRAIN_API_KEY");
  }

  const res = await fetch(`${VRAIN_API_BASE}${path}`, {
    headers: {
      Accept: "application/json",
      "x-api-key": apiKey,
      Authorization: `Bearer ${apiKey}`,
    },
  });

  const text = await res.text();

  if (!res.ok) {
    throw new Error(`Vrain API ${res.status}: ${text}`);
  }

  return JSON.parse(text);
}

async function fetchVrain1h() {
  const end = new Date();
  const start = new Date(end.getTime() - 60 * 60 * 1000);

  const [stations, stats] = await Promise.all([
    callVrain("/v1/stations"),
    callVrain(
      `/v1/stations/stats?start_time=${encodeURIComponent(
        formatTimeVN(start)
      )}&end_time=${encodeURIComponent(formatTimeVN(end))}&format=10m`
    ),
  ]);

  const statRows = stats?.Data || stats?.data || [];

  return stations.map((s) => {
    const row = statRows.find(
      (x) =>
        x.station_id === s.code ||
        x.station_id === s.uuid ||
        x.station_id === String(s.code)
    );

    const values = row?.value || [];
    const rain = values.reduce((sum, v) => sum + Number(v.depth || 0), 0);
    const last = values[values.length - 1];

    return {
      level: levelRain(rain),
      sumDepth: keepSmallNumber(rain),
      to: last?.time_point || "",
      station: {
        id: s.uuid,
        uuid: s.uuid,
        code: s.code,
        name: s.name,
        address: s.address,
        area: s.area,
        cityName: s.city,
        lat: s.latitude,
        lng: s.longitude,
        location: s.area,
      },
    };
  });
}

async function fetchVrain30m(hours = 23) {
  const requestedHours = Number(hours || 23);
  const safeHours = Math.min(Math.max(requestedHours, 0.5), 23.5);

  const end = new Date();
  const start = new Date(end.getTime() - safeHours * 60 * 60 * 1000);

  const [stations, stats] = await Promise.all([
    callVrain("/v1/stations"),
    callVrain(
      `/v1/stations/stats?start_time=${encodeURIComponent(
        formatTimeVN(start)
      )}&end_time=${encodeURIComponent(formatTimeVN(end))}&format=10m`
    ),
  ]);

  const statRows = stats?.Data || stats?.data || [];

  return stations.map((s) => {
    const row = statRows.find(
      (x) =>
        x.station_id === s.code ||
        x.station_id === s.uuid ||
        x.station_id === String(s.code)
    );

    const values = row?.value || [];

    const by30m = [];

    for (let i = 0; i < values.length; i += 3) {
      const group = values.slice(i, i + 3);

      const rain30m = group.reduce(
        (sum, v) => sum + Number(v.depth || 0),
        0
      );

      if (group.length) {
        by30m.push({
          time_point: group[group.length - 1].time_point,
          rain_30m: Number(rain30m.toFixed(2)),
        });
      }
    }

    return {
      station: {
        id: s.uuid,
        code: s.code,
        name: s.name,
        lat: s.latitude,
        lng: s.longitude,
        location: s.area,
        address: s.address,
      },
      data: by30m,
    };
  });
}

/* =========================
   WINDY
========================= */

function sumUntil(ts = [], values = [], hours = 24) {
  if (!Array.isArray(ts) || !Array.isArray(values) || !ts.length || !values.length) {
    return 0;
  }

  const first = Number(ts[0]);
  const limit = first + hours * 60 * 60 * 1000;

  return values.reduce((sum, v, i) => {
    const t = Number(ts[i]);

    if (Number.isFinite(t) && t <= limit) {
      return sum + Number(v || 0);
    }

    return sum;
  }, 0);
}

async function getWindyPointRain(station, model = "gfs") {
  const key = process.env.WINDY_POINT_API_KEY;

  if (!key) {
    throw new Error("Missing WINDY_POINT_API_KEY");
  }

  const response = await fetch(WINDY_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      lat: station.lat,
      lon: station.lon,
      model,
      parameters: ["precip"],
      levels: ["surface"],
      key,
    }),
  });

  const text = await response.text();

  if (!response.ok) {
    throw new Error(`Windy API ${response.status}: ${text}`);
  }

  const data = JSON.parse(text);

  const precip =
    data["precip-surface"] ||
    data["past3hprecip-surface"] ||
    data.precip ||
    [];

  const rain24h = keepSmallNumber(sumUntil(data.ts, precip, 24));
  const rain48h = keepSmallNumber(sumUntil(data.ts, precip, 48));
  const rain72h = keepSmallNumber(sumUntil(data.ts, precip, 72));

  return {
    code: station.code,
    name: station.name,
    lat: station.lat,
    lon: station.lon,
    model,
    source: "Windy",
    rain24h,
    rain48h,
    rain72h,
    level24h: levelRain(rain24h),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchWindy(model = "gfs") {
  const rows = [];

  for (const station of WINDY_STATIONS) {
    rows.push(await getWindyPointRain(station, model));
    await sleep(250);
  }

  return {
    ok: true,
    source: "windy",
    model,
    stations: rows,
  };
}

/* =========================
   AVC KTTV nội bộ
========================= */

async function fetchAvcRain() {
  const USER = process.env.AVC_KTTV_USER;
  const PASS = process.env.AVC_KTTV_PASS;

  if (!USER || !PASS) {
    throw new Error("Missing AVC_KTTV_USER or AVC_KTTV_PASS");
  }

  const loginPage = await fetch("http://kttv.avuong.com:84/Login.aspx");
  const html = await loginPage.text();

  const viewState = html.match(/id="__VIEWSTATE" value="(.*?)"/)?.[1];
  const eventValidation = html.match(/id="__EVENTVALIDATION" value="(.*?)"/)?.[1];
  const viewStateGen = html.match(/id="__VIEWSTATEGENERATOR" value="(.*?)"/)?.[1];

  if (!viewState) {
    throw new Error("Không lấy được VIEWSTATE");
  }

  const cookie = loginPage.headers.get("set-cookie");

  const loginRes = await fetch("http://kttv.avuong.com:84/Login.aspx", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookie || "",
    },
    body: new URLSearchParams({
      __VIEWSTATE: viewState,
      __EVENTVALIDATION: eventValidation || "",
      __VIEWSTATEGENERATOR: viewStateGen || "",
      "ctl00$ContentPlaceHolder1$txtUserName": USER,
      "ctl00$ContentPlaceHolder1$txtPassword": PASS,
      "ctl00$ContentPlaceHolder1$btnLogin": "Đăng nhập",
    }),
  });

  const cookie2 = loginRes.headers.get("set-cookie") || cookie || "";

  const dataRes = await fetch("http://kttv.avuong.com:84/TramDoMua.aspx", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookie2,
    },
    body: new URLSearchParams({
      __EVENTTARGET: "RefreshData",
    }),
  });

  const dataHtml = await dataRes.text();

  const stations = [];
  const regex = /AV\d+_[^<]+[\s\S]*?(\d+(\.\d+)?)\s*mm/g;
  let match;

  while ((match = regex.exec(dataHtml)) !== null) {
    stations.push({
      name: match[0].split(" ")[0],
      rain: parseFloat(match[1]),
    });
  }

  return {
    ok: true,
    source: "avc",
    stations,
  };
}

/* =========================
   VRAIN CÔNG KHAI (data.vrain.vn) – tổng mưa trong ngày của mọi trạm một tỉnh/thành
   Dùng cho tab "Bản đồ mưa" của pctt.avuonghydro.com. Không cần khóa API.
   /api/rain?source=vrain-public&city=32   (32 = Đà Nẵng)
========================= */

const VRAIN_PUBLIC_BASE = "https://data.vrain.vn/public";
let vrainPublicCache = { at: 0, city: null, stations: null, lastModified: null };

async function fetchVrainPublic(cityParam) {
  const city = String(cityParam || "32").replace(/\D/g, "") || "32";
  if (vrainPublicCache.stations && vrainPublicCache.city === city && Date.now() - vrainPublicCache.at < 120000) {
    return vrainPublicCache;
  }
  const r = await fetch(`${VRAIN_PUBLIC_BASE}/current/${city}.json`, {
    headers: { Accept: "application/json", "User-Agent": "AVC-Hydro-Monitor/1.0 (+https://pctt.avuonghydro.com)" },
  });
  if (!r.ok) throw new Error(`VRAIN public ${r.status}`);
  const raw = await r.json();
  const stations = (Array.isArray(raw) ? raw : [])
    .map((x) => {
      const st = x.station || {};
      return {
        uuid: st.uuid || "",
        name: st.name || "",
        address: st.address || "",
        area: (st.area && st.area.name) || "",
        areaType: (st.area && st.area.type) || "",
        lat: Number(st.lat),
        lng: Number(st.lng),
        mm: keepSmallNumber(x.sumDepth),
        level: x.level || levelRain(x.sumDepth),
        color: x.color || null,
      };
    })
    .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng));
  const lm = r.headers.get("last-modified");
  vrainPublicCache = { at: Date.now(), city, stations, lastModified: lm ? new Date(lm).toISOString() : null };
  return vrainPublicCache;
}

/* =========================
   DỰ BÁO MƯA ECMWF (Open-Meteo) tại đúng vị trí các trạm VRAIN
   /api/rain?source=ecmwf-map&city=32
   Trả tổng mưa 24/48/72 giờ tới và mưa từng giờ (72 giờ) cho mỗi điểm.
========================= */

const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";
let ecmwfMapCache = { at: 0, city: null, data: null };

// Điểm dự báo bổ sung cho các xã miền núi phía tây chưa có trạm VRAIN
// (toạ độ từ ranh giới xã OpenStreetMap, sau sắp xếp đơn vị hành chính 2025)
const EXTRA_POINTS = [
  { uuid: "x01", name: "Trung tâm xã Đông Giang", area: "Đông Giang", areaType: "xã", lat: 15.9301, lng: 107.6633, extra: true },
  { uuid: "x02", name: "Trung tâm xã Sông Kôn", area: "Sông Kôn", areaType: "xã", lat: 15.9772, lng: 107.7883, extra: true },
  { uuid: "x03", name: "Trung tâm xã Sông Vàng", area: "Sông Vàng", areaType: "xã", lat: 15.9877, lng: 107.9004, extra: true },
  { uuid: "x04", name: "Trung tâm xã Thạnh Mỹ", area: "Thạnh Mỹ", areaType: "xã", lat: 15.7558, lng: 107.7696, extra: true },
  { uuid: "x05", name: "Trung tâm xã Bến Giằng", area: "Bến Giằng", areaType: "xã", lat: 15.667, lng: 107.7051, extra: true },
  { uuid: "x06", name: "Trung tâm xã La Êê", area: "La Êê", areaType: "xã", lat: 15.6596, lng: 107.348, extra: true },
  { uuid: "x07", name: "Trung tâm xã La Dêê", area: "La Dêê", areaType: "xã", lat: 15.5535, lng: 107.45, extra: true },
  { uuid: "x08", name: "Trung tâm xã Khâm Đức", area: "Khâm Đức", areaType: "xã", lat: 15.5009, lng: 107.7693, extra: true },
  { uuid: "x09", name: "Trung tâm xã Trà Đốc", area: "Trà Đốc", areaType: "xã", lat: 15.3523, lng: 108.0626, extra: true },
  { uuid: "x10", name: "Trung tâm xã Trà Tập", area: "Trà Tập", areaType: "xã", lat: 15.1404, lng: 108.054, extra: true },
  { uuid: "x11", name: "Trung tâm xã Trà Linh", area: "Trà Linh", areaType: "xã", lat: 15.0235, lng: 108.0573, extra: true },
  { uuid: "x12", name: "Trung tâm xã Trà Tân", area: "Trà Tân", areaType: "xã", lat: 15.2565, lng: 108.1986, extra: true },
  { uuid: "x13", name: "Trung tâm xã Thạnh Bình", area: "Thạnh Bình", areaType: "xã", lat: 15.4395, lng: 108.3208, extra: true },
  { uuid: "x14", name: "Đắc Pring (phía nam)", area: "Đắc Pring", areaType: "xã", lat: 15.4, lng: 107.56, extra: true },
  { uuid: "x15", name: "Bến Giằng (phía đông)", area: "Bến Giằng", areaType: "xã", lat: 15.64, lng: 107.86, extra: true },
  { uuid: "x16", name: "Tây Giang (phía tây nam)", area: "Tây Giang", areaType: "xã", lat: 15.79, lng: 107.41, extra: true },
  { uuid: "x17", name: "Avương (phía đông bắc)", area: "Avương", areaType: "xã", lat: 16.06, lng: 107.62, extra: true },
  { uuid: "x18", name: "Hải Vân (phía tây)", area: "Hải Vân", areaType: "phường", lat: 16.15, lng: 107.86, extra: true },
  { uuid: "x19", name: "Hùng Sơn (phía đông bắc)", area: "Hùng Sơn", areaType: "xã", lat: 15.88, lng: 107.35, extra: true },
  { uuid: "x20", name: "Đắc Pring (phía đông nam)", area: "Đắc Pring", areaType: "xã", lat: 15.46, lng: 107.65, extra: true },
  { uuid: "x21", name: "Trà Leng (phía tây nam)", area: "Trà Leng", areaType: "xã", lat: 15.19, lng: 107.95, extra: true },
  { uuid: "x22", name: "Bến Giằng (phía tây bắc)", area: "Bến Giằng", areaType: "xã", lat: 15.73, lng: 107.59, extra: true },
  { uuid: "x23", name: "Phước Năng (phía tây nam)", area: "Phước Năng", areaType: "xã", lat: 15.34, lng: 107.68, extra: true },
  { uuid: "x24", name: "Phước Chánh (phía nam)", area: "Phước Chánh", areaType: "xã", lat: 15.22, lng: 107.8, extra: true },
  { uuid: "x25", name: "Quế Phước (phía nam)", area: "Quế Phước", areaType: "xã", lat: 15.58, lng: 107.95, extra: true },
  { uuid: "x26", name: "Thượng Đức (phía nam)", area: "Thượng Đức", areaType: "xã", lat: 15.76, lng: 107.89, extra: true },
  { uuid: "x27", name: "Đắc Pring (phía đông bắc)", area: "Đắc Pring", areaType: "xã", lat: 15.55, lng: 107.68, extra: true },
  { uuid: "x28", name: "Phước Hiệp (phía nam)", area: "Phước Hiệp", areaType: "xã", lat: 15.37, lng: 107.95, extra: true },
  { uuid: "x29", name: "Hải Vân (phía tây nam)", area: "Hải Vân", areaType: "phường", lat: 16.06, lng: 107.83, extra: true },
  { uuid: "x30", name: "Trà Đốc (phía đông)", area: "Trà Đốc", areaType: "xã", lat: 15.34, lng: 108.16, extra: true },
  { uuid: "x31", name: "Nam Trà My (phía tây bắc)", area: "Nam Trà My", areaType: "xã", lat: 15.22, lng: 108.1, extra: true },
  { uuid: "x32", name: "Đắc Pring (phía tây)", area: "Đắc Pring", areaType: "xã", lat: 15.49, lng: 107.53, extra: true },
  { uuid: "x33", name: "Quế Phước (phía tây nam)", area: "Quế Phước", areaType: "xã", lat: 15.55, lng: 107.86, extra: true },
  { uuid: "x34", name: "Trà Linh (phía tây bắc)", area: "Trà Linh", areaType: "xã", lat: 15.07, lng: 107.98, extra: true },
  { uuid: "x35", name: "Phước Trà (phía đông nam)", area: "Phước Trà", areaType: "xã", lat: 15.46, lng: 108.07, extra: true },
  { uuid: "x36", name: "Bến Giằng (phía đông nam)", area: "Bến Giằng", areaType: "xã", lat: 15.61, lng: 107.77, extra: true },
  { uuid: "x37", name: "Nam Giang (phía bắc)", area: "Nam Giang", areaType: "xã", lat: 15.76, lng: 107.5, extra: true },
  { uuid: "x38", name: "Bến Giằng (phía tây)", area: "Bến Giằng", areaType: "xã", lat: 15.64, lng: 107.62, extra: true },
  { uuid: "x39", name: "Trà Linh (phía đông nam)", area: "Trà Linh", areaType: "xã", lat: 14.98, lng: 108.13, extra: true },
  { uuid: "x40", name: "Trà Vân (phía nam)", area: "Trà Vân", areaType: "xã", lat: 15.04, lng: 108.22, extra: true }
];

let lastStationList = null;

function toLocalHour(ms) {
  const d = new Date(ms + 7 * 3600000);
  return d.toISOString().slice(0, 13) + ":00:00+07:00";
}

function summarize(p, startMs, next) {
  const sum = (n) => Math.round(next.slice(0, n).reduce((a, b) => a + (Number(b) || 0), 0) * 10) / 10;
  let pk = -1;
  let pv = 0;
  next.forEach((v, k) => {
    if ((Number(v) || 0) > pv) { pv = Number(v); pk = k; }
  });
  const out = {
    uuid: p.uuid, name: p.name, area: p.area, areaType: p.areaType || "", lat: p.lat, lng: p.lng,
    h24: sum(24), h48: sum(48), h72: sum(72),
    peak: pk >= 0 ? { time: toLocalHour(startMs + pk * 3600000), mm: pv } : null,
    hourly: next,
  };
  if (p.extra) out.extra = true;
  return out;
}

// Nguồn 1: Open-Meteo (ECMWF IFS 9 km, dự phòng 0,25°)
async function ecmwfOpenMeteo(pts) {
  const lat = pts.map((p) => p.lat.toFixed(4)).join(",");
  const lon = pts.map((p) => p.lng.toFixed(4)).join(",");
  const build = (m) =>
    `${OPEN_METEO_URL}?latitude=${lat}&longitude=${lon}&hourly=precipitation&models=${m}&forecast_days=4&timeformat=unixtime`;
  let model = "ecmwf_ifs";
  let label = "ECMWF IFS HRES 9 km";
  let r = await fetch(build(model));
  if (!r.ok && r.status !== 429) {
    model = "ecmwf_ifs025";
    label = "ECMWF IFS 0,25° (~25 km)";
    r = await fetch(build(model));
  }
  if (!r.ok) throw new Error(`Open-Meteo ${r.status}: ${(await r.text()).slice(0, 160)}`);
  const arr = await r.json();
  const list = Array.isArray(arr) ? arr : [arr];
  const now = Date.now();
  let startMs = null;
  const points = pts.map((p, i) => {
    const h = (list[i] && list[i].hourly) || {};
    const times = (h.time || []).map((t) => t * 1000);
    const vals = h.precipitation || [];
    let st = times.findIndex((t) => t > now);
    if (st < 0) st = times.length;
    if (startMs == null && times[st]) startMs = times[st];
    const next = vals.slice(st, st + 72).map((v) => (v == null ? null : Math.round(Number(v) * 10) / 10));
    return summarize(p, times[st] || startMs || now, next);
  });
  return { points, startMs, label, model, provider: "Open-Meteo (CC BY 4.0)" };
}

// Nguồn 2 (dự phòng khi Open-Meteo hết lượt/lỗi): MET Norway Locationforecast (ECMWF IFS)
async function ecmwfMetNorway(pts) {
  const now = Date.now();
  const startMs = Math.ceil(now / 3600000) * 3600000;
  const one = async (p) => {
    const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${p.lat.toFixed(4)}&lon=${p.lng.toFixed(4)}`;
    const r = await fetch(url, { headers: { "User-Agent": "AVC-Hydro-Monitor/1.0 pctt.avuonghydro.com avchochua@gmail.com" } });
    if (!r.ok) throw new Error(`MET Norway ${r.status}`);
    const j = await r.json();
    const hours = new Map();
    ((j.properties && j.properties.timeseries) || []).forEach((ts) => {
      const t = Date.parse(ts.time);
      const d = ts.data || {};
      if (d.next_1_hours && d.next_1_hours.details) {
        hours.set(t, Number(d.next_1_hours.details.precipitation_amount) || 0);
      } else if (d.next_6_hours && d.next_6_hours.details) {
        const v = (Number(d.next_6_hours.details.precipitation_amount) || 0) / 6;
        for (let k = 0; k < 6; k++) if (!hours.has(t + k * 3600000)) hours.set(t + k * 3600000, v);
      }
    });
    const next = [];
    for (let k = 0; k < 72; k++) {
      const v = hours.get(startMs + k * 3600000);
      next.push(v == null ? null : Math.round(v * 10) / 10);
    }
    return summarize(p, startMs, next);
  };
  const points = new Array(pts.length);
  let idx = 0;
  let fails = 0;
  const worker = async () => {
    while (idx < pts.length) {
      const i = idx++;
      try { points[i] = await one(pts[i]); } catch (e) { fails++; points[i] = null; }
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  const ok = points.filter(Boolean);
  if (!ok.length) throw new Error(`MET Norway lỗi toàn bộ (${fails} điểm)`);
  return { points: ok, startMs, label: "ECMWF IFS 9 km (qua MET Norway)", model: "met-norway", provider: "MET Norway (CC BY 4.0)" };
}

async function fetchEcmwfMap(cityParam) {
  const city = String(cityParam || "32").replace(/\D/g, "") || "32";
  if (ecmwfMapCache.data && ecmwfMapCache.city === city && Date.now() - ecmwfMapCache.at < 60 * 60000) {
    return ecmwfMapCache.data;
  }
  let stations = [];
  try {
    const vp = await fetchVrainPublic(city);
    stations = vp.stations || [];
    if (stations.length) lastStationList = stations;
  } catch (e) {
    stations = lastStationList || [];
  }
  const pts = stations.map((p) => ({ uuid: p.uuid, name: p.name, area: p.area, areaType: p.areaType, lat: p.lat, lng: p.lng }))
    .concat(city === "32" ? EXTRA_POINTS : []);
  if (!pts.length) throw new Error("Không có danh sách điểm để lấy dự báo");
  let result;
  const errors = [];
  try {
    result = await ecmwfOpenMeteo(pts);
  } catch (e) {
    errors.push(String(e.message || e));
    try {
      result = await ecmwfMetNorway(pts);
    } catch (e2) {
      errors.push(String(e2.message || e2));
      if (ecmwfMapCache.data && ecmwfMapCache.city === city) return Object.assign({}, ecmwfMapCache.data, { stale: true, errors });
      throw new Error(errors.join(" | "));
    }
  }
  const data = {
    ok: true,
    source: "ecmwf-map",
    model: result.label,
    modelCode: result.model,
    provider: result.provider,
    city,
    startTime: result.startMs ? toLocalHour(result.startMs) : null,
    fetchedAt: new Date().toISOString(),
    count: result.points.length,
    extraCount: result.points.filter((p) => p.extra).length,
    fallbackReason: errors.length ? errors[0] : undefined,
    points: result.points,
  };
  ecmwfMapCache = { at: Date.now(), city, data };
  return data;
}

/* =========================
   API ENTRY
========================= */

export default async function handler(req, res) {
  const source = getSourceFromRequest(req);

  try {
    if (req.method !== "GET") {
      return res.status(405).json({
        ok: false,
        error: "Method not allowed",
      });
    }

    if (source === "vrain-1h" || source === "1h" || source === "rain") {
      const output = await fetchVrain1h();
      return jsonOk(res, output, "s-maxage=300, stale-while-revalidate=600");
    }

    if (source === "vrain-30m" || source === "30m") {
      const output = await fetchVrain30m(req.query.hours || 23);
      return jsonOk(res, output, "s-maxage=300, stale-while-revalidate=600");
    }

    if (source === "windy") {
      const model = String(req.query.model || "gfs").toLowerCase();
      const output = await fetchWindy(model);
      return jsonOk(res, output, "s-maxage=3600, stale-while-revalidate=7200");
    }

    if (source === "avc") {
      const output = await fetchAvcRain();
      return jsonOk(res, output, "s-maxage=300, stale-while-revalidate=600");
    }

    if (source === "vrain-public" || source === "public") {
      const vp = await fetchVrainPublic(req.query.city);
      return jsonOk(
        res,
        {
          ok: true,
          source: "vrain-public",
          city: vp.city,
          attribution: "VRAIN – Hệ thống đo mưa chuyên dùng (vrain.vn)",
          lastModified: vp.lastModified,
          fetchedAt: new Date(vp.at).toISOString(),
          count: vp.stations.length,
          stations: vp.stations,
        },
        "s-maxage=300, stale-while-revalidate=600"
      );
    }

    if (source === "ecmwf-map" || source === "ecmwf") {
      const output = await fetchEcmwfMap(req.query.city);
      return jsonOk(res, output, "s-maxage=3600, stale-while-revalidate=7200");
    }

    if (source === "all") {
      const model = String(req.query.model || "gfs").toLowerCase();
      const hours = req.query.hours || 23;

      const results = await Promise.allSettled([
        fetchVrain1h(),
        fetchVrain30m(hours),
        fetchWindy(model),
        fetchAvcRain(),
      ]);

      const [vrain1h, vrain30m, windy, avc] = results;

      return jsonOk(
        res,
        {
          ok: true,
          source: "all",
          updatedAt: new Date().toISOString(),
          vrain1h:
            vrain1h.status === "fulfilled"
              ? { ok: true, data: vrain1h.value }
              : { ok: false, error: vrain1h.reason?.message || String(vrain1h.reason) },
          vrain30m:
            vrain30m.status === "fulfilled"
              ? { ok: true, data: vrain30m.value }
              : { ok: false, error: vrain30m.reason?.message || String(vrain30m.reason) },
          windy:
            windy.status === "fulfilled"
              ? { ok: true, data: windy.value }
              : { ok: false, error: windy.reason?.message || String(windy.reason) },
          avc:
            avc.status === "fulfilled"
              ? { ok: true, data: avc.value }
              : { ok: false, error: avc.reason?.message || String(avc.reason) },
        },
        "s-maxage=300, stale-while-revalidate=600"
      );
    }

    return res.status(400).json({
      ok: false,
      error: "source không hợp lệ",
      source,
      supported_sources: ["vrain-1h", "vrain-30m", "windy", "avc", "vrain-public", "ecmwf-map", "all"],
      legacy_urls: [
        "/api/rain",
        "/api/rain-30m",
        "/api/rain-avc",
        "/api/windy-rain",
      ],
    });
  } catch (err) {
    return jsonError(res, err, source);
  }
}

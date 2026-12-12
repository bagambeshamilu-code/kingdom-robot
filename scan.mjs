import fs from "node:fs";
import path from "node:path";

const topic = process.env.NTFY_TOPIC;
const tdKey = process.env.TWELVE_DATA_API_KEY || "";
const stateFile = path.resolve("./alert-state.json");

if (!topic) {
  console.error("Missing NTFY_TOPIC environment variable.");
  process.exit(1);
}

const universe = [
  { symbol: "BTCUSDT", name: "Bitcoin", asset: "Crypto", provider: "binance", yahoo: "BTC-USD", td: "BTC/USD" },
  { symbol: "ETHUSDT", name: "Ethereum", asset: "Crypto", provider: "binance", yahoo: "ETH-USD", td: "ETH/USD" },
  { symbol: "SOLUSDT", name: "Solana", asset: "Crypto", provider: "binance", yahoo: "SOL-USD", td: "SOL/USD" },
  { symbol: "XRPUSDT", name: "XRP", asset: "Crypto", provider: "binance", yahoo: "XRP-USD", td: "XRP/USD" },
  { symbol: "XAUUSD", name: "Gold", asset: "Metals", provider: "yahoo", yahoo: "GC=F", td: "XAU/USD" },
  { symbol: "XAGUSD", name: "Silver", asset: "Metals", provider: "yahoo", yahoo: "SI=F", td: "XAG/USD" },
  { symbol: "XPTUSD", name: "Platinum", asset: "Metals", provider: "yahoo", yahoo: "PL=F", td: "XPT/USD" },
  { symbol: "HG", name: "Copper", asset: "Metals", provider: "yahoo", yahoo: "HG=F", td: "Copper" },
  { symbol: "US30", name: "Dow Jones proxy", asset: "Indices", provider: "yahoo", yahoo: "YM=F", td: "" },
  { symbol: "US100", name: "Nasdaq 100 proxy", asset: "Indices", provider: "yahoo", yahoo: "NQ=F", td: "" },
  { symbol: "US500", name: "S&P 500 proxy", asset: "Indices", provider: "yahoo", yahoo: "ES=F", td: "" },
  { symbol: "US2000", name: "Russell 2000 proxy", asset: "Indices", provider: "yahoo", yahoo: "RTY=F", td: "" },
  { symbol: "VIX", name: "Volatility index", asset: "Macro", provider: "yahoo", yahoo: "^VIX", td: "" },
  { symbol: "DXY", name: "US Dollar Index proxy", asset: "Macro", provider: "yahoo", yahoo: "DX-Y.NYB", td: "" },
  { symbol: "US10Y", name: "US 10Y yield proxy", asset: "Macro", provider: "yahoo", yahoo: "^TNX", td: "" },
  { symbol: "EURUSD", name: "Euro / US Dollar", asset: "Forex", provider: "yahoo", yahoo: "EURUSD=X", td: "EUR/USD" },
  { symbol: "GBPUSD", name: "Pound / US Dollar", asset: "Forex", provider: "yahoo", yahoo: "GBPUSD=X", td: "GBP/USD" },
  { symbol: "USDJPY", name: "US Dollar / Yen", asset: "Forex", provider: "yahoo", yahoo: "JPY=X", td: "USD/JPY" },
  { symbol: "AUDUSD", name: "Australian / US Dollar", asset: "Forex", provider: "yahoo", yahoo: "AUDUSD=X", td: "AUD/USD" },
  { symbol: "USDCAD", name: "US Dollar / Canadian", asset: "Forex", provider: "yahoo", yahoo: "CAD=X", td: "USD/CAD" },
  { symbol: "USDCHF", name: "US Dollar / Swiss Franc", asset: "Forex", provider: "yahoo", yahoo: "CHF=X", td: "USD/CHF" },
  { symbol: "USOIL", name: "WTI crude proxy", asset: "Energy", provider: "yahoo", yahoo: "CL=F", td: "" },
  { symbol: "UKOIL", name: "Brent crude proxy", asset: "Energy", provider: "yahoo", yahoo: "BZ=F", td: "" },
  { symbol: "NATGAS", name: "Natural gas proxy", asset: "Energy", provider: "yahoo", yahoo: "NG=F", td: "" },
];

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch {
    return {};
  }
}

function saveState(state) {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", "utf8");
}

async function fetchJson(url, timeout = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      cache: "no-store",
      headers: { "User-Agent": "KINGDOM-ROBOT-Scanner/1.0" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function getBinance(sym) {
  const [ticker, kl] = await Promise.all([
    fetchJson(`https://api.binance.com/api/v3/ticker/24hr?symbol=${sym}`),
    fetchJson(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=1h&limit=220`),
  ]);
  return {
    price: +ticker.lastPrice,
    change: +ticker.priceChangePercent,
    bars: kl.map((k) => ({
      time: k[0] / 1000,
      open: +k[1],
      high: +k[2],
      low: +k[3],
      close: +k[4],
      volume: +k[5],
    })),
    source: "Binance Spot",
    status: "LIVE",
    stamp: Date.now(),
  };
}

async function getYahoo(item) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.yahoo)}?range=1mo&interval=1h`;
  const j = await fetchJson(url);
  const r = j.chart?.result?.[0];
  if (!r) throw new Error(j.chart?.error?.description || "No Yahoo result");
  const q = r.indicators.quote[0];
  const bars = r.timestamp
    .map((t, i) => ({
      time: t,
      open: q.open[i],
      high: q.high[i],
      low: q.low[i],
      close: q.close[i],
      volume: q.volume?.[i] || 0,
    }))
    .filter((x) => [x.open, x.high, x.low, x.close].every(Number.isFinite));
  if (bars.length < 60) throw new Error("Insufficient bars");
  const meta = r.meta;
  const price = meta.regularMarketPrice ?? bars.at(-1).close;
  const prev = meta.chartPreviousClose ?? bars[0].open;
  return {
    price,
    change: prev ? (price / prev - 1) * 100 : NaN,
    bars,
    source: "Yahoo public chart · proxy",
    status: "DELAYED",
    stamp: bars.at(-1).time * 1000,
  };
}

async function getTwelve(item) {
  if (!tdKey || !item.td) throw new Error("Twelve Data key/symbol unavailable");
  const j = await fetchJson(
    `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(item.td)}&interval=1h&outputsize=200&apikey=${encodeURIComponent(tdKey)}`
  );
  if (j.status === "error" || !j.values) throw new Error(j.message || "Twelve Data unavailable");
  const bars = j.values
    .slice()
    .reverse()
    .map((v) => ({
      time: Math.floor(new Date(v.datetime + "Z").getTime() / 1000),
      open: +v.open,
      high: +v.high,
      low: +v.low,
      close: +v.close,
      volume: +(v.volume || 0),
    }))
    .filter((x) => [x.open, x.high, x.low, x.close].every(Number.isFinite));
  if (bars.length < 60) throw new Error("Insufficient bars");
  return {
    price: bars.at(-1).close,
    change: (bars.at(-1).close / bars[0].open - 1) * 100,
    bars,
    source: "Twelve Data",
    status: "LIVE",
    stamp: bars.at(-1).time * 1000,
  };
}

async function loadMarket(item) {
  const errors = [];
  if (item.provider === "binance") {
    try {
      return { ...item, ...(await getBinance(item.symbol)) };
    } catch (e) {
      errors.push("Binance: " + e.message);
    }
  }
  if (tdKey && item.td) {
    try {
      return { ...item, ...(await getTwelve(item)) };
    } catch (e) {
      errors.push("Twelve Data: " + e.message);
    }
  }
  if (item.yahoo) {
    try {
      return { ...item, ...(await getYahoo(item)) };
    } catch (e) {
      errors.push("Yahoo: " + e.message);
    }
  }
  return { ...item, price: NaN, change: NaN, bars: [], source: "Unavailable", status: "OFFLINE", stamp: 0, error: errors.join(" | ") };
}

function ema(a, p) {
  const k = 2 / (p + 1);
  let v = a[0];
  return a.map((x, i) => (v = i === 0 ? x : x * k + v * (1 - k)));
}

function rsi(a, p = 14) {
  if (a.length < p + 1) return NaN;
  let g = 0, l = 0;
  for (let i = a.length - p; i < a.length; i++) {
    const d = a[i] - a[i - 1];
    if (d > 0) g += d;
    else l -= d;
  }
  return l === 0 ? 100 : 100 - 100 / (1 + g / l);
}

function atr(b, p = 14) {
  if (b.length < p + 1) return NaN;
  const tr = [];
  for (let i = 1; i < b.length; i++) {
    tr.push(Math.max(b[i].high - b[i].low, Math.abs(b[i].high - b[i - 1].close), Math.abs(b[i].low - b[i - 1].close)));
  }
  return tr.slice(-p).reduce((x, y) => x + y, 0) / p;
}

function adxApprox(b, p = 14) {
  if (b.length < p + 2) return NaN;
  let plus = 0, minus = 0;
  for (let i = b.length - p; i < b.length; i++) {
    const u = b[i].high - b[i - 1].high;
    const d = b[i - 1].low - b[i].low;
    if (u > d && u > 0) plus += u;
    if (d > u && d > 0) minus += d;
  }
  return (100 * Math.abs(plus - minus)) / (plus + minus || 1);
}

function analyze(m) {
  const b = m.bars || [];
  const c = b.map((x) => x.close);
  if (b.length < 60) return { ...m, quality: false };
  const e20 = ema(c, 20);
  const e50 = ema(c, 50);
  const rr = rsi(c);
  const aa = atr(b);
  const adx = adxApprox(b);
  const last = b.at(-1);
  const prev = b.at(-2);
  const atrPct = (aa / last.close) * 100;
  const bullish = last.close > e20.at(-1) && e20.at(-1) > e50.at(-1);
  const bearish = last.close < e20.at(-1) && e20.at(-1) < e50.at(-1);
  const recent = b.slice(-20, -1);
  const high = Math.max(...recent.map((x) => x.high));
  const low = Math.min(...recent.map((x) => x.low));
  const displacement = Math.abs(last.close - prev.close) > aa * 0.65;
  const bosUp = last.close > high;
  const bosDn = last.close < low;
  const direction = bullish && rr > 48 && rr < 72 && bosUp ? "BUY" : bearish && rr < 52 && rr > 28 && bosDn ? "SELL" : "WAIT";

  let score = 0;
  score += bullish || bearish ? 25 : 0;
  score += adx >= 20 ? 15 : 0;
  score += displacement ? 15 : 0;
  score += bosUp || bosDn ? 20 : 0;
  score += direction !== "WAIT" ? 10 : 0;
  score += rr > 35 && rr < 65 ? 10 : 0;
  score += atrPct > 0.03 && atrPct < 3 ? 5 : 0;

  const age = Date.now() - m.stamp;
  const fresh = m.status === "LIVE" ? age < 15 * 60 * 1000 : age < 90 * 60 * 1000;
  const quality = fresh && m.status !== "OFFLINE" && b.length >= 100 && Number.isFinite(aa) && aa > 0;
  const rrModel = 2;

  return { ...m, rsi: rr, atrPct, direction, score, quality, rrModel };
}

async function sendAlert(title, message, priority = "4", tags = "chart_with_upwards_trend") {
  const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
    method: "POST",
    body: message,
    headers: {
      Title: title,
      Priority: priority,
      Tags: tags,
    },
  });
  if (!res.ok) {
    throw new Error(`ntfy failed (${res.status}): ${await res.text()}`);
  }
}

async function run() {
  const state = loadState();
  const isTest = process.env.TEST_ALERT === "true";
  let stateChanged = false;
  let sentCount = 0;

  for (const item of universe) {
    try {
      const raw = await loadMarket(item);
      const m = analyze(raw);

      if (isTest) {
        await sendAlert(
          `KR Test · ${m.symbol}`,
          `${m.name} (${m.asset}) | Feed: ${m.status} (${m.source}) | Score: ${m.score}/100 | Dir: ${m.direction}`
        );
        sentCount += 1;
        continue;
      }

      const qualified = m.quality && m.direction !== "WAIT" && m.score >= 90 && m.rrModel >= 1.8;
      if (!qualified) {
        if (state[m.symbol]) {
          delete state[m.symbol];
          stateChanged = true;
        }
        continue;
      }

      const lastBarTime = m.bars.at(-1)?.time || 0;
      const alertKey = `${m.direction}:${lastBarTime}`;
      if (state[m.symbol] === alertKey) {
        console.log(`Already alerted for ${m.symbol} (${alertKey})`);
        continue;
      }

      const decimals = m.price < 10 ? 5 : 2;
      const msg = [
        `${m.name} (${m.symbol}) · ${m.asset}`,
        `Signal: ${m.direction} | Score: ${m.score}/100`,
        `Price: ${Number(m.price).toFixed(decimals)} | RSI: ${Number(m.rsi).toFixed(1)} | ATR%: ${Number(m.atrPct).toFixed(2)}%`,
        `Feed: ${m.status} (${m.source})`,
      ].join("\n");

      await sendAlert(
        `KINGDOM ROBOT A+ · ${m.symbol} ${m.direction}`,
        msg,
        "4",
        m.direction === "BUY" ? "chart_with_upwards_trend" : "chart_with_downwards_trend"
      );

      state[m.symbol] = alertKey;
      stateChanged = true;
      sentCount += 1;
      console.log(`Sent A+ alert for ${m.symbol}: ${alertKey}`);
    } catch (err) {
      console.error(`Error scanning ${item.symbol}:`, err.message);
    }
  }

  if (stateChanged) {
    saveState(state);
  }

  console.log(`Scan complete across ${universe.length} markets. Alerts sent: ${sentCount}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

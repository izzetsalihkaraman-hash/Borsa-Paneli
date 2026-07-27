if (typeof delay === 'undefined') {
    var delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
}
const CRYPTO_ASSETS = [
  { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
  { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  { id: 'solana', symbol: 'SOL', name: 'Solana' },
  { id: 'binancecoin', symbol: 'BNB', name: 'BNB' },
  { id: 'ripple', symbol: 'XRP', name: 'XRP' },
  { id: 'cardano', symbol: 'ADA', name: 'Cardano' },
  { id: 'dogecoin', symbol: 'DOGE', name: 'Dogecoin' },
  { id: 'avalanche-2', symbol: 'AVAX', name: 'Avalanche' },
];

const STOCK_ASSETS = [
  { id: 'TSLA', symbol: 'TSLA', name: 'Tesla', logo: 'https://logo.clearbit.com/tesla.com' },
  { id: 'AAPL', symbol: 'AAPL', name: 'Apple', logo: 'https://logo.clearbit.com/apple.com' },
];

const REFRESH_INTERVAL = 60_000;
const LIQUIDITY_THRESHOLD = 0.005; // %0.5 yakınlık
const TARGET_STORAGE_KEY = 'borsa-target-prices';
const DISCORD_WEBHOOK_KEY = 'borsa-discord-webhook';

const KILL_ZONES = {
  london: { start: 2 * 60, end: 5 * 60, label: 'London Kill Zone Aktif', className: 'killzone--london' },
  newYork: { start: 7 * 60, end: 10 * 60, label: 'New York Kill Zone Aktif', className: 'killzone--new-york' },
};

// Spam engellemek için son bildirim zamanları
const lastNotified = {};
let isSoundEnabled = true;

// ============================================================
// DOM referansları
// ============================================================

const dashboard = document.getElementById('dashboard');
const lastUpdateEl = document.getElementById('lastUpdate');
const statusDot = document.getElementById('statusDot');
const errorAlert = document.getElementById('errorAlert');
const refreshBtn = document.getElementById('refreshBtn');
const killZoneEl = document.getElementById('killZone');
const killZoneLabel = document.getElementById('killZoneLabel');
const killZoneTime = document.getElementById('killZoneTime');
const discordWebhookInput = document.getElementById('discordWebhookInput');
const saveWebhookBtn = document.getElementById('saveWebhookBtn');
const soundToggleBtn = document.getElementById('soundToggleBtn');

let lastAssets = [];

// ============================================================
// Ses Sistemi (Web Audio API)
// ============================================================

function playAlertSound() {
  if (!isSoundEnabled) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime); // A5 tonu
    osc.frequency.exponentialRampToValueAtTime(440, ctx.currentTime + 0.3);

    gain.gain.setValueAtTime(0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch (e) {
    console.warn('Ses çalınamadı:', e);
  }
}

// ============================================================
// Discord Webhook Bildirim Fonksiyonu
// ============================================================

async function sendDiscordNotification(asset, targetPrice) {
  const webhookUrl = localStorage.getItem(DISCORD_WEBHOOK_KEY);
  if (!webhookUrl) return;

  const now = Date.now();
  if (lastNotified[asset.symbol] && now - lastNotified[asset.symbol] < 300_000) {
    return;
  }

  lastNotified[asset.symbol] = now;

  const activeZone = getActiveKillZone();
  const zoneText = activeZone ? activeZone.label : 'Kill Zone Dışı';

  const embed = {
    title: `🚨 Likidite / Hedef Fiyat Uyarısı: ${asset.symbol}`,
    color: 16507684, // Amber rengi
    fields: [
      { name: 'Varlık', value: asset.name, inline: true },
      { name: 'Anlık Fiyat', value: formatPrice(asset.price, asset.type), inline: true },
      { name: 'Hedef Fiyat', value: formatPrice(targetPrice, asset.type), inline: true },
      { name: '24s High', value: formatPrice(asset.high24h, asset.type), inline: true },
      { name: '24s Low', value: formatPrice(asset.low24h, asset.type), inline: true },
      { name: 'Durum', value: zoneText, inline: true }
    ],
    footer: { text: 'Borsa Takip Paneli • ICT Alert' },
    timestamp: new Date().toISOString()
  };

  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ embeds: [embed] })
    });
  } catch (err) {
    console.error('Discord Webhook gönderim hatası:', err);
  }
}

// ============================================================
// API Fonksiyonları
// ============================================================

// Ana veri çekme fonksiyonundaki fetch isteğini bu mantıkla güncelle:
async function fetchCryptoData() {
    try {
        // İsteği hem taze tutmak hem kısıtlamaya takılmamak için header ekliyoruz
        const response = await fetch('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=bitcoin,ethereum,solana&order=market_cap_desc&per_page=10&page=1&sparkline=true&price_change_percentage=24h', {
            method: 'GET',
            headers: {
                'Accept': 'application/json'
            }
        });

        if (response.status === 429) {
            console.warn("CoinGecko API limiti doldu, lütfen 1-2 dakika bekleyin.");
            return;
        }

        if (!response.ok) throw new Error(`HTTP Hata: ${response.status}`);

        const data = await response.json();
        return data;

    } catch (error) {
        console.error("Veri yükleme hatası:", error);
    }
}

function buildStockSparkline(prevClose, low, high, currentPrice, pointCount = 24) {
  if (!prevClose || !currentPrice) return [];
  const isUp = currentPrice >= prevClose;
  const keyPoints = isUp ? [prevClose, low, high, currentPrice] : [prevClose, high, low, currentPrice];
  const sparkline = [];
  const segments = keyPoints.length - 1;
  const pointsPerSegment = Math.floor(pointCount / segments);

  for (let s = 0; s < segments; s++) {
    const start = keyPoints[s];
    const end = keyPoints[s + 1];
    const count = s === segments - 1 ? pointCount - sparkline.length : pointsPerSegment;
    for (let i = 0; i < count; i++) {
      const t = count > 1 ? i / (count - 1) : 0;
      sparkline.push(start + (end - start) * t);
    }
  }
  return sparkline.slice(0, pointCount);
}

async function fetchStockData() {
  const url = 'https://terminalfeed.io/api/stocks';
  const response = await fetch(url);
  if (!response.ok) throw new Error(`TerminalFeed hatası: ${response.status}`);

  const json = await response.json();
  const stockMap = Object.fromEntries((json.data ?? []).map((item) => [item.symbol, item]));

  return STOCK_ASSETS.map(({ symbol, name, logo }) => {
    const item = stockMap[symbol];
    if (!item) throw new Error(`${symbol} verisi bulunamadı`);

    return {
      symbol,
      name,
      price: item.price,
      high24h: item.high ?? item.price,
      low24h: item.low ?? item.price,
      change24h: item.change_percent ?? 0,
      logo,
      sparkline: buildStockSparkline(item.prev_close, item.low, item.high, item.price),
      type: 'stock',
    };
  });
}

async function fetchAllAssets() {
  const [cryptoData, stockData] = await Promise.all([fetchCryptoData(), fetchStockData()]);
  const cryptoMap = Object.fromEntries(cryptoData.map((c) => [c.symbol, c]));
  const stockMap = Object.fromEntries(stockData.map((s) => [s.symbol, s]));

  return [
    ...CRYPTO_ASSETS.map((a) => cryptoMap[a.symbol]).filter(Boolean),
    ...STOCK_ASSETS.map((a) => stockMap[a.symbol]).filter(Boolean),
  ];
}

// ============================================================
// LocalStorage & Ayarlar
// ============================================================

function loadTargetPrices() {
  try {
    const raw = localStorage.getItem(TARGET_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveTargetPrice(symbol, price) {
  const targets = loadTargetPrices();
  targets[symbol] = price;
  localStorage.setItem(TARGET_STORAGE_KEY, JSON.stringify(targets));
}

function enrichWithTargetPrices(assets) {
  const targets = loadTargetPrices();
  return assets.map((asset) => ({
    ...asset,
    targetPrice: targets[asset.symbol] ?? null,
  }));
}

saveWebhookBtn?.addEventListener('click', () => {
    const val = discordWebhookInput?.value.trim();
    localStorage.setItem(DISCORD_WEBHOOK_KEY, val || '');
    alert(val ? 'Discord Webhook adresi kaydedildi!' : 'Webhook adresi temizlendi.');
});

soundToggleBtn?.addEventListener('click', () => {
    isSoundEnabled = !isSoundEnabled;
    soundToggleBtn.textContent = isSoundEnabled ? '🔊' : '🔇';
});

// ============================================================
// Yardımcı Fonksiyonlar
// ============================================================

function formatPrice(price, type) {
  if (price == null || isNaN(price)) return '—';
  if (type === 'crypto' && price < 1) {
    return '$' + price.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 });
  }
  return '$' + price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatChange(change) {
  if (change == null || isNaN(change)) return '0.00%';
  const sign = change >= 0 ? '+' : '';
  return `${sign}${change.toFixed(2)}%`;
}

function buildSparklinePaths(prices, width, height) {
  if (!prices || prices.length < 2) return null;
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const range = max - min || 1;
  const padding = 2;

  const points = prices.map((price, i) => {
    const x = (i / (prices.length - 1)) * width;
    const y = padding + (1 - (price - min) / range) * (height - padding * 2);
    return [x, y];
  });

  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const fillPath = `${linePath} L${width},${height} L0,${height} Z`;

  return { linePath, fillPath };
}

function formatUpdateTime(date) {
  return date.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function getEstDateParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = Object.fromEntries(
    formatter.formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value])
  );

  return {
    hours: parseInt(parts.hour, 10),
    minutes: parseInt(parts.minute, 10),
    seconds: parseInt(parts.second, 10),
    formatted: `${parts.hour}:${parts.minute}:${parts.second}`,
  };
}

function getActiveKillZone(date = new Date()) {
  const { hours, minutes } = getEstDateParts(date);
  const totalMinutes = hours * 60 + minutes;

  if (totalMinutes >= KILL_ZONES.london.start && totalMinutes < KILL_ZONES.london.end) {
    return KILL_ZONES.london;
  }
  if (totalMinutes >= KILL_ZONES.newYork.start && totalMinutes < KILL_ZONES.newYork.end) {
    return KILL_ZONES.newYork;
  }
  return null;
}

function updateKillZone() {
  const est = getEstDateParts();
  const activeZone = getActiveKillZone();

  if (killZoneTime) killZoneTime.textContent = `EST ${est.formatted}`;
  
  if (killZoneEl) {
    killZoneEl.classList.remove('killzone--inactive', 'killzone--london', 'killzone--new-york');

    if (activeZone) {
      killZoneEl.classList.add(activeZone.className);
      if (killZoneLabel) killZoneLabel.textContent = activeZone.label;
    } else {
      killZoneEl.classList.add('killzone--inactive');
      if (killZoneLabel) killZoneLabel.textContent = 'Kill Zone Dışı';
    }
  }
}

function isNearLiquidityTarget(price, targetPrice) {
  if (price == null || targetPrice == null || targetPrice === 0) return false;
  return Math.abs(price - targetPrice) / targetPrice <= LIQUIDITY_THRESHOLD;
}

// ============================================================
// UI Render Fonksiyonları
// ============================================================

function renderSkeletons(count = 10) {
  if (!dashboard) return;
  dashboard.innerHTML = Array.from({ length: count }, () => `
    <article class="card card--skeleton" aria-hidden="true">
      <div class="card__header">
        <div class="skeleton skeleton--icon"></div>
        <div class="card__info">
          <div class="skeleton skeleton--text-sm"></div>
          <div class="skeleton skeleton--text-xs"></div>
        </div>
      </div>
      <div class="card__price-row">
        <div class="skeleton skeleton--price"></div>
        <div class="skeleton skeleton--change"></div>
      </div>
      <div class="skeleton skeleton--chart"></div>
      <div class="skeleton skeleton--target"></div>
    </article>
  `).join('');
}

function createCardHTML(asset) {
  const isPositive = asset.change24h >= 0;
  const changeClass = isPositive ? 'positive' : 'negative';
  const sparklineClass = isPositive ? 'positive' : 'negative';

  const paths = buildSparklinePaths(asset.sparkline, 260, 48);
  const sparklineSVG = paths
    ? `
      <svg class="card__sparkline" viewBox="0 0 260 48" preserveAspectRatio="none" aria-hidden="true">
        <path class="card__sparkline-fill card__sparkline-fill--${sparklineClass}" d="${paths.fillPath}"/>
        <path class="card__sparkline-line card__sparkline-line--${sparklineClass}" d="${paths.linePath}"/>
      </svg>
    `
    : `<div class="skeleton skeleton--chart" aria-hidden="true"></div>`;

  const iconHTML = asset.logo
    ? `<img class="card__icon" src="${asset.logo}" alt="${asset.name} logosu" loading="lazy"
         onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'card__icon card__icon--fallback',textContent:'${asset.symbol.slice(0, 2)}'}))">`
    : `<div class="card__icon card__icon--fallback">${asset.symbol.slice(0, 2)}</div>`;

  const liquidityAlert = isNearLiquidityTarget(asset.price, asset.targetPrice);

  if (liquidityAlert) {
    playAlertSound();
    sendDiscordNotification(asset, asset.targetPrice);
  }

  const cardClasses = ['card', liquidityAlert ? 'card--liquidity-alert' : ''].filter(Boolean).join(' ');
  const targetDisplay = asset.targetPrice != null
    ? `<p class="card__target-label">Hedef: ${formatPrice(asset.targetPrice, asset.type)}</p>`
    : '';

  return `
    <article class="${cardClasses}" data-symbol="${asset.symbol}"${liquidityAlert ? ' title="Likidite hedefine yakın"' : ''}>
      <div class="card__header">
        ${iconHTML}
        <div class="card__info">
          <h2 class="card__name">${asset.name}</h2>
          <span class="card__symbol">${asset.symbol}</span>
        </div>
      </div>
      <div class="card__price-row">
        <span class="card__price">${formatPrice(asset.price, asset.type)}</span>
        <span class="card__change card__change--${changeClass}">${formatChange(asset.change24h)}</span>
      </div>
      <div class="card__hl-row">
        <div class="card__hl-item">H: <span>${formatPrice(asset.high24h, asset.type)}</span></div>
        <div class="card__hl-item">L: <span>${formatPrice(asset.low24h, asset.type)}</span></div>
      </div>
      ${sparklineSVG}
      <div class="card__target">
        ${targetDisplay}
        <div class="card__target-form">
          <input
            class="card__target-input"
            type="number"
            inputmode="decimal"
            step="any"
            min="0"
            placeholder="Hedef fiyat ($)"
            value="${asset.targetPrice != null ? asset.targetPrice : ''}"
            aria-label="${asset.symbol} hedef fiyat"
          >
          <button class="btn-set-target" type="button" data-symbol="${asset.symbol}">Ayarla</button>
        </div>
      </div>
    </article>
  `;
}

function renderDashboard(assets) {
  if (dashboard) dashboard.innerHTML = assets.map(createCardHTML).join('');
}

function handleSetTarget(symbol) {
  if (!dashboard) return;
  const card = dashboard.querySelector(`.card[data-symbol="${symbol}"]`);
  if (!card) return;

  const input = card.querySelector('.card__target-input');
  const price = parseFloat(input?.value);

  if (!input || input.value.trim() === '' || isNaN(price) || price <= 0) {
    input?.classList.add('card__target-input--error');
    setTimeout(() => input?.classList.remove('card__target-input--error'), 600);
    return;
  }

  saveTargetPrice(symbol, price);

  const assetIndex = lastAssets.findIndex((a) => a.symbol === symbol);
  if (assetIndex !== -1) {
    lastAssets[assetIndex] = { ...lastAssets[assetIndex], targetPrice: price };
    card.outerHTML = createCardHTML(lastAssets[assetIndex]);
  }
}

function showError(message) {
  if (!errorAlert) return;
  if (message) {
    errorAlert.textContent = message;
    errorAlert.classList.remove('alert--hidden');
  } else {
    errorAlert.classList.add('alert--hidden');
  }
}

// ============================================================
// Başlatma ve Döngü
// ============================================================

let isLoading = false;

async function loadData() {
  if (isLoading) return;
  isLoading = true;

  refreshBtn?.classList.add('btn-refresh--spinning');
  showError(null);

  try {
    const assets = await fetchAllAssets();
    if (assets.length === 0) throw new Error('Hiçbir varlık verisi alınamadı.');

    lastAssets = enrichWithTargetPrices(assets);
    renderDashboard(lastAssets);
    // loadData fonksiyonunun içinde renderDashboard(lastAssets); satırından hemen sonraya ekleyin:
// GRAFİKLERİ TETİKLEYEN KOD:
    // GRAFİKLERİ TETİKLEYEN KOD:
    setTimeout(async () => {
        const btc = lastAssets.find(a => a.symbol === 'BTC');
        const eth = lastAssets.find(a => a.symbol === 'ETH');
        const sol = lastAssets.find(a => a.symbol === 'SOL');

        // Sırayla ve bekleyerek çizdiriyoruz (CoinGecko 429 hatasını aşmak için)
        if (btc) {
            await createCardChart('chart-btc', btc.change24h >= 0, 'bitcoin', 7);
        }
        
        await delay(3000); // 1.5 saniye bekle
        
        if (eth) {
            await createCardChart('chart-eth', eth.change24h >= 0, 'ethereum', 7);
        }
        
        await delay(3000); // 1.5 saniye bekle
        
        if (sol) {
            await createCardChart('chart-sol', sol.change24h >= 0, 'solana', 7);
        }
    }, 100);
    if (lastUpdateEl) lastUpdateEl.textContent = `Son güncelleme: ${formatUpdateTime(new Date())}`;
    statusDot?.classList.add('status-dot--live');
  } catch (err) {
    console.error('Veri yükleme hatası:', err);
    showError(`Veriler yüklenirken bir hata oluştu: ${err.message}`);
    if (dashboard && !dashboard.querySelector('.card:not(.card--skeleton)')) {
      renderSkeletons();
    }
  } finally {
    isLoading = false;
    refreshBtn?.classList.remove('btn-refresh--spinning');
  }
}

// Kayıtlı Discord Webhook Adresini Yükle
const savedWebhook = localStorage.getItem(DISCORD_WEBHOOK_KEY);
if (savedWebhook && discordWebhookInput) {
    discordWebhookInput.value = savedWebhook;
}

dashboard?.addEventListener('click', (e) => {
  const btn = e.target.closest('.btn-set-target');
  if (btn) handleSetTarget(btn.dataset.symbol);
});

dashboard?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('.card__target-input')) {
        const symbol = e.target.closest('.card')?.dataset.symbol;
        if (symbol) handleSetTarget(symbol);
    }
});

updateKillZone();
setInterval(updateKillZone, 1000);

renderSkeletons(CRYPTO_ASSETS.length + STOCK_ASSETS.length);
loadData();
setInterval(loadData, REFRESH_INTERVAL);

// ============================================================
// TradingView Lightweight Charts Çizim Fonksiyonu
// ============================================================

function createCardHTML(asset) {
  const isPositive = asset.change24h >= 0;
  const changeClass = isPositive ? 'positive' : 'negative';

  const iconHTML = asset.logo
    ? `<img class="card__icon" src="${asset.logo}" alt="${asset.name} logosu" loading="lazy"
         onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'card__icon card__icon--fallback',textContent:'${asset.symbol.slice(0, 2)}'}))">`
    : `<div class="card__icon card__icon--fallback">${asset.symbol.slice(0, 2)}</div>`;

  const liquidityAlert = isNearLiquidityTarget(asset.price, asset.targetPrice);

  if (liquidityAlert) {
    playAlertSound();
    sendDiscordNotification(asset, asset.targetPrice);
  }

  const cardClasses = ['card', liquidityAlert ? 'card--liquidity-alert' : ''].filter(Boolean).join(' ');
  const targetDisplay = asset.targetPrice != null
    ? `<p class="card__target-label">Hedef: ${formatPrice(asset.targetPrice, asset.type)}</p>`
    : '';

  // Grafik kapsayıcı ID'si otomatik oluşturuluyor (örn: chart-btc, chart-eth)
  const chartContainerId = `chart-${asset.symbol.toLowerCase()}`;

  return `
    <article class="${cardClasses}" data-symbol="${asset.symbol}"${liquidityAlert ? ' title="Likidite hedefine yakın"' : ''}>
      <div class="card__header">
        ${iconHTML}
        <div class="card__info">
          <h2 class="card__name">${asset.name}</h2>
          <span class="card__symbol">${asset.symbol}</span>
        </div>
      </div>
      <div class="card__price-row">
        <span class="card__price">${formatPrice(asset.price, asset.type)}</span>
        <span class="card__change card__change--${changeClass}">${formatChange(asset.change24h)}</span>
      </div>
      <div class="card__hl-row">
        <div class="card__hl-item">H: <span>${formatPrice(asset.high24h, asset.type)}</span></div>
        <div class="card__hl-item">L: <span>${formatPrice(asset.low24h, asset.type)}</span></div>
      </div>
      
      <!-- TradingView Grafiğinin Çizileceği Alan -->
      <div class="chart-container" id="${chartContainerId}"></div>

      <div class="card__target">
        ${targetDisplay}
        <div class="card__target-form">
          <input
            class="card__target-input"
            type="number"
            inputmode="decimal"
            step="any"
            min="0"
            placeholder="Hedef fiyat ($)"
            value="${asset.targetPrice != null ? asset.targetPrice : ''}"
            aria-label="${asset.symbol} hedef fiyat"
          >
          <button class="btn-set-target" type="button" data-symbol="${asset.symbol}">Ayarla</button>
        </div>
      </div>
    </article>
  `;
}
async function createCardChart(containerId, isPositive, coinId, days = 7) {
    const container = document.getElementById(containerId);
    if (!container) return;

    container.innerHTML = '';

    const lineColor = isPositive ? '#22c55e' : '#ef4444';
    const topColor = isPositive ? 'rgba(34, 197, 94, 0.25)' : 'rgba(239, 68, 68, 0.25)';
    const bottomColor = isPositive ? 'rgba(34, 197, 94, 0.0)' : 'rgba(239, 68, 68, 0.0)';

    const containerWidth = container.clientWidth || 300;
    const containerHeight = container.clientHeight || 140;

    const chart = LightweightCharts.createChart(container, {
        width: containerWidth,
        height: containerHeight,
        layout: {
            background: { type: 'solid', color: 'transparent' },
            textColor: '#64748b',
        },
        grid: {
            vertLines: { visible: false },
            horzLines: { color: '#1e293b' },
        },
        timeScale: { visible: false },
        rightPriceScale: { borderVisible: false },
        handleScroll: false, 
        handleScale: false,  
        crosshair: {
            vertLine: { color: '#334155', style: 1 },
            horzLine: { color: '#334155', style: 1 }
        }
    });

    const areaSeries = chart.addSeries(LightweightCharts.AreaSeries, {
        lineColor: lineColor,
        topColor: topColor,
        bottomColor: bottomColor,
        lineWidth: 2,
    });

    let chartData = [];

    try {
        const response = await fetch(`https://api.coingecko.com/api/v3/coins/${coinId}/market_chart?vs_currency=usd&days=${days}`);
        
        if (response.ok) {
            const data = await response.json();
            chartData = data.prices.map(item => ({
                time: Math.floor(item[0] / 1000), 
                value: item[1]
            }));
            
            chartData.sort((a, b) => a.time - b.time);
        }
    } catch (error) {
        console.warn(`${coinId} için grafik verisi çekilirken sorun oluştu, yedek veri kullanılıyor.`);
    }

    if (chartData.length === 0) {
        chartData = [
            { time: 1721000000, value: 63800 },
            { time: 1721086400, value: 64200 },
            { time: 1721172800, value: 63900 },
            { time: 1721259200, value: 65100 },
            { time: 1721345600, value: 64800 },
            { time: 1721432000, value: 65900 },
            { time: 1721518400, value: 66208 }
        ];
    }

    areaSeries.setData(chartData);
    chart.timeScale().fitContent();

    window.addEventListener('resize', () => {
        if (container.clientWidth > 0) {
            chart.applyOptions({ width: container.clientWidth });
            chart.timeScale().fitContent();
        }
    });
}
// Duvar Kağıdı Değiştirme İşlemi
function changeWallpaper(type) {
    const body = document.body;
    
    if (type === 'default') {
        body.style.backgroundImage = 'none';
        body.style.background = 'radial-gradient(circle at top center, #1a1a24 0%, #0d0d12 100%)';
    } 
    else if (type === 'abstract') {
        // Lüks ve koyu tonlarda soyut bir arka plan
        body.style.background = 'url("https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?q=80&w=2000&auto=format&fit=crop") center/cover no-repeat fixed';
    } 
    else if (type === 'synthwave') {
        // Retrowave / Synth tarzı koyu mor-mavi arka plan
        body.style.background = 'url("https://images.unsplash.com/photo-1557672172-298e090bd0f1?q=80&w=2000&auto=format&fit=crop") center/cover no-repeat fixed';
    }
}
// Bildirim (Toast) Gösterme İşlemi
function showToast(message) {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = 'toast';
    
    // Bildirim içeriği ve mavi nokta tasarımı
    toast.innerHTML = `
        <div style="background: #3b82f6; border-radius: 50%; width: 8px; height: 8px;"></div>
        <span>${message}</span>
    `;
    
    container.appendChild(toast);

    // Ekranın içine kayarak girmesi için küçük bir gecikme
    setTimeout(() => {
        toast.classList.add('show');
    }, 10);

    // 3 saniye sonra bildirimi kaldır
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 300); // Animasyon bitince elementi DOM'dan sil
    }, 3000);
}

// "Ayarla" Butonlarına Tıklama Özelliği Ekleme
document.addEventListener('DOMContentLoaded', () => {
    // Sayfadaki tüm butonları bul
    const buttons = document.querySelectorAll('button'); 
    
    buttons.forEach(button => {
        // Sadece üzerinde "Ayarla" yazan butonları seç
        if(button.innerText === 'Ayarla') {
            button.addEventListener('click', (e) => {
                // Butonun yanındaki input (metin kutusu) elemanını bul
                const input = e.target.previousElementSibling; 
                
                if (input && input.value) {
                    showToast(`Hedef fiyat $${input.value} olarak kaydedildi.`);
                    input.value = ''; // İşlemden sonra kutuyu temizle
                } else {
                    showToast('Lütfen geçerli bir hedef fiyat girin.');
                }
            });
        }
    });
});


function changeTimeframe(coinId, days, element) {
    // 1. Butonların aktiflik durumunu güncelle
    const parent = element.parentElement;
    parent.querySelectorAll('.tf-btn').forEach(btn => btn.classList.remove('active'));
    element.classList.add('active');

    // 2. Gelen coinId'yi (örn: 'bitcoin') HTML ID'sine ('chart-btc') dönüştür
    let symbol = '';
    if (coinId === 'bitcoin') symbol = 'btc';
    else if (coinId === 'ethereum') symbol = 'eth';
    else if (coinId === 'solana') symbol = 'sol';
    
    const containerId = `chart-${symbol}`;
    
    // 3. Mevcut rengi (yeşil/kırmızı) korumak için sistemdeki son veriden durumu kontrol et
    const asset = lastAssets.find(a => a.symbol.toLowerCase() === symbol);
    const isPositive = asset ? asset.change24h >= 0 : true;

    // 4. Grafiği doğrudan doğru parametrelerle yeniden çiz (Fetch işlemi sadece orada yapılacak)
    createCardChart(containerId, isPositive, coinId, days);
}
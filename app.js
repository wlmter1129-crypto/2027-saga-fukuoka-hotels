(() => {
  const DATA = window.HOTEL_GUIDE_DATA;
  const CHECKLIST_KEY = 'saga_fukuoka_final_checklist_v1';

  function createEmptyChecklistItems() {
    const out = {};
    DATA.checklist.forEach((item) => {
      out[item.id] = { checked: false, ts: 0 };
    });
    return out;
  }

  function loadChecklistStore() {
    const fallback = {
      items: createEmptyChecklistItems(),
      gasUrl: '',
      publicSiteUrl: '',
      lastCloudSyncAt: 0
    };
    try {
      const raw = localStorage.getItem(CHECKLIST_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      // 相容舊版純陣列格式 ['chk-1', ...]
      if (Array.isArray(parsed)) {
        const now = Date.now();
        parsed.forEach((id) => {
          if (typeof id === 'string') {
            fallback.items[id] = { checked: true, ts: now };
          }
        });
        return fallback;
      }
      if (parsed && typeof parsed === 'object') {
        const items = createEmptyChecklistItems();
        const rawItems = parsed.items || {};
        Object.keys(rawItems).forEach((id) => {
          const entry = rawItems[id];
          if (entry && typeof entry === 'object') {
            items[id] = {
              checked: Boolean(entry.checked),
              ts: Number(entry.ts) || 0
            };
          }
        });
        return {
          items,
          gasUrl: typeof parsed.gasUrl === 'string' ? parsed.gasUrl : '',
          publicSiteUrl: typeof parsed.publicSiteUrl === 'string' ? parsed.publicSiteUrl : '',
          lastCloudSyncAt: Number(parsed.lastCloudSyncAt) || 0
        };
      }
      return fallback;
    } catch {
      return fallback;
    }
  }

  const storedChecklist = loadChecklistStore();

  const state = {
    activeStage: 'all',
    viewMode: 'cards', // 'cards' | 'table'
    currency: 'JPY',
    mapProvider: 'gsi', // 'gsi' | 'esri' | 'gmap'
    showBudget: true,
    showLandmarks: true,
    collapseAllDetails: false,
    focusedHotelId: 'hotel-saga',
    checklistItems: storedChecklist.items,
    gasUrl: storedChecklist.gasUrl,
    publicSiteUrl: storedChecklist.publicSiteUrl,
    lastCloudSyncAt: storedChecklist.lastCloudSyncAt
  };

  let map = null;
  let tileLayer = null;
  let markersLayer = null;
  let linesLayer = null;
  let markerByHotelId = {};
  let tileErrorCount = 0;

  let syncInFlight = false;
  let pendingPush = false;
  let pushTimer = null;
  let cloudStatusState = 'off'; // 'off' | 'ok' | 'busy' | 'err'
  let cloudErrorMsg = '';

  function saveChecklistStore() {
    try {
      localStorage.setItem(
        CHECKLIST_KEY,
        JSON.stringify({
          items: state.checklistItems,
          gasUrl: state.gasUrl,
          publicSiteUrl: state.publicSiteUrl,
          lastCloudSyncAt: state.lastCloudSyncAt
        })
      );
    } catch {
      // 忽略私密瀏覽限制
    }
  }

  function isItemChecked(id) {
    return Boolean(state.checklistItems[id] && state.checklistItems[id].checked);
  }

  function getCheckedCount() {
    return DATA.checklist.filter((item) => isItemChecked(item.id)).length;
  }

  function updateChecklistDockBadge() {
    const btn = document.getElementById('openChecklistModalBtn');
    if (!btn) return;
    btn.textContent = `✅ 行前與入住注意事項檢核表（${getCheckedCount()}/${DATA.checklist.length}）`;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNum(n) {
    return Number(n).toLocaleString('zh-TW');
  }

  function jpyToTwd(jpy) {
    return Math.round(jpy * DATA.exchangeRate);
  }

  function formatDualPrice(jpyVal) {
    const jpy = Math.round(jpyVal);
    const twd = jpyToTwd(jpy);
    if (state.currency === 'JPY') {
      return {
        main: `¥${formatNum(jpy)}`,
        sub: `約 NT$${formatNum(twd)}`
      };
    }
    return {
      main: `NT$${formatNum(twd)}`,
      sub: `¥${formatNum(jpy)}`
    };
  }

  function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatDist(km) {
    if (km < 1) return `${Math.round(km * 1000)} m`;
    return `${km.toFixed(2)} km`;
  }

  function getHotelById(id) {
    return DATA.hotels.find((h) => h.id === id);
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      el.hidden = true;
    }, 3600);
  }

  async function copyTextRobustly(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // 嘗試備援
      }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) return true;
    } catch {
      // 忽略
    }
    return false;
  }

  function formatVerifiedText(dateStr, prefix) {
    const clean = typeof dateStr === 'string' ? dateStr.trim() : '';
    const label = prefix ? `${prefix}：` : '';
    return clean ? `${label}最後核對 ${clean}` : `${label}尚未標示（出發前再確認）`;
  }

  function renderVerifiedPillHtml(dateStr, label, { compact = false } = {}) {
    const clean = typeof dateStr === 'string' ? dateStr.trim() : '';
    const text = clean
      ? `${label}：${compact ? clean : `最後核對 ${clean}`}`
      : `${label}：${compact ? '尚未標示（出發前確認）' : '尚未標示（出發前再確認）'}`;
    return `<span class="verified-date-pill ${clean ? 'is-verified' : ''}">🗓 ${escapeHtml(text)}</span>`;
  }

  function renderVerifiedMeta() {
    const pill = document.getElementById('exchangeRateVerifiedPill');
    if (!pill) return;
    const exDate = DATA.dataVerified && DATA.dataVerified.exchangeRate;
    const clean = typeof exDate === 'string' ? exDate.trim() : '';
    pill.classList.toggle('is-verified', Boolean(clean));
    pill.textContent = `🗓 ${formatVerifiedText(exDate, '匯率核對')}`;
  }

  // ==================== Stage Mini SVG Illustrations ====================
  const STAGE_MINI_SVGS = {
    all: `
      <path d="M5 24C12 10 28 10 35 24" stroke="#3E3A39" stroke-width="1.7" stroke-linecap="round"/>
      <rect x="8" y="13" width="12" height="9" rx="2.5" fill="#B9DAA5" stroke="#3E3A39" stroke-width="1.7"/>
      <circle cx="11" cy="23" r="2" fill="#FFFFFF" stroke="#3E3A39" stroke-width="1.7"/>
      <circle cx="17" cy="23" r="2" fill="#FFFFFF" stroke="#3E3A39" stroke-width="1.7"/>
      <circle cx="29" cy="11" r="4" fill="#F6D27A" stroke="#3E3A39" stroke-width="1.7"/>
    `,
    saga: `
      <ellipse cx="20" cy="12" rx="8" ry="9" fill="#F6D27A" stroke="#3E3A39" stroke-width="1.7"/>
      <path d="M16 4C18 9 18 15 16 20M24 4C22 9 22 15 24 20" stroke="#F2A497" stroke-width="1.7"/>
      <path d="M17 21L18 24H22L23 21" stroke="#3E3A39" stroke-width="1.7"/>
      <rect x="16.5" y="24" width="7" height="4" rx="1" fill="#A8D3E6" stroke="#3E3A39" stroke-width="1.7"/>
    `,
    ureshino: `
      <path d="M14 11C13 8 16 6 15 3M20 11C19 8 22 6 21 3M26 11C25 8 28 6 27 3" stroke="#F2A497" stroke-width="1.7" stroke-linecap="round"/>
      <path d="M8 18C8 24 13 27 20 27C27 27 32 24 32 18H8Z" fill="#A8D3E6" stroke="#3E3A39" stroke-width="1.7" stroke-linejoin="round"/>
      <path d="M10 18H30" stroke="#3E3A39" stroke-width="1.7" stroke-linecap="round"/>
    `,
    karatsu: `
      <path d="M10 26V16H6L14 9L22 16H18V26H10Z" fill="#FFFFFF" stroke="#3E3A39" stroke-width="1.7" stroke-linejoin="round"/>
      <path d="M7 19H21" stroke="#3E3A39" stroke-width="1.7" stroke-linecap="round"/>
      <path d="M29 26V19M29 12L24 19H34L29 12Z" fill="#B9DAA5" stroke="#3E3A39" stroke-width="1.7" stroke-linejoin="round"/>
      <path d="M4 26H36" stroke="#3E3A39" stroke-width="1.7" stroke-linecap="round"/>
    `,
    fukuoka: `
      <path d="M8 25V16C8 10 13 7 20 7C27 7 32 10 32 16V25" fill="#A8D3E6" stroke="#3E3A39" stroke-width="1.7"/>
      <path d="M13 25V17H27V25" fill="#FFFFFF" stroke="#3E3A39" stroke-width="1.7"/>
      <circle cx="20" cy="13" r="2.2" fill="#F6D27A" stroke="#3E3A39" stroke-width="1.5"/>
      <path d="M5 25H35" stroke="#3E3A39" stroke-width="1.7" stroke-linecap="round"/>
    `
  };

  function updateStageMiniIllust(stageId, animate = true) {
    const svg = document.getElementById('stageMiniSvg');
    const mover = document.getElementById('stageMover');
    const tab = document.querySelector(`.stage-tab[data-stage="${stageId}"]`);
    const track = document.querySelector('.stage-illust-track');
    if (!svg || !mover || !tab || !track) return;

    svg.innerHTML = STAGE_MINI_SVGS[stageId] || STAGE_MINI_SVGS.all;
    const trackRect = track.getBoundingClientRect();
    const tabRect = tab.getBoundingClientRect();
    if (trackRect.width > 0) {
      const targetX = tabRect.left - trackRect.left + tabRect.width / 2 - 20;
      mover.style.transform = `translateX(${Math.max(0, targetX)}px)`;
      if (animate) {
        mover.classList.remove('hopping');
        void mover.offsetWidth;
        mover.classList.add('hopping');
      }
    }
  }

  // ==================== Header & Highlights ====================
  function renderHighlightsStrip() {
    const container = document.getElementById('alertsContainer');
    container.innerHTML = DATA.highlightsStrip
      .map(
        (a) => `
        <article class="alert-box alert-${a.type}">
          <strong>${escapeHtml(a.title)}</strong>
          <p>${escapeHtml(a.body)}</p>
        </article>
      `
      )
      .join('');
  }

  function renderBudgetSummary() {
    const grandTotalJpy = DATA.hotels.reduce((sum, h) => sum + h.totalJpy, 0);
    const perPersonJpy = Math.round(grandTotalJpy / DATA.guests);
    const headerEl = document.getElementById('headerTotalCost');
    const dockEl = document.getElementById('dockTotalPreview');
    const eyeBtn = document.getElementById('toggleBudgetBtn');

    if (!state.showBudget) {
      headerEl.textContent = '已隱藏（點眼睛顯示）';
      dockEl.textContent = '已隱藏';
      eyeBtn.setAttribute('aria-pressed', 'false');
      return;
    }

    eyeBtn.setAttribute('aria-pressed', 'true');
    const totalFmt = formatDualPrice(grandTotalJpy);
    const perFmt = formatDualPrice(perPersonJpy);
    headerEl.textContent = `${totalFmt.main}（每人 ${perFmt.main}）`;
    dockEl.textContent = `${totalFmt.main}（${totalFmt.sub}）`;
  }

  // ==================== Map Engine ====================
  const TILE_PROVIDERS = {
    gsi: {
      url: 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png',
      options: {
        attribution: '&copy; 国土地理院（地理院タイル）',
        minZoom: 5,
        maxZoom: 18,
        maxNativeZoom: 17
      }
    },
    esri: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      options: {
        attribution: 'Tiles &copy; Esri',
        maxZoom: 18,
        maxNativeZoom: 18
      }
    }
  };

  function syncProviderButtons() {
    document.querySelectorAll('.provider-btn').forEach((btn) => {
      const active = btn.dataset.provider === state.mapProvider;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function updateGoogleEmbedUrl() {
    const frame = document.getElementById('gmapEmbedFrame');
    if (!frame) return;
    const hotel = getHotelById(state.focusedHotelId) || DATA.hotels[0];
    frame.src = `https://maps.google.com/maps?q=${encodeURIComponent(`${hotel.lat},${hotel.lng}`)}&z=15&output=embed`;
  }

  function applyTileProvider(providerKey) {
    const mapEl = document.getElementById('map');
    const gmapWrap = document.getElementById('gmapEmbedWrap');
    const gmapFrame = document.getElementById('gmapEmbedFrame');

    if (providerKey === 'gmap') {
      mapEl.hidden = true;
      gmapWrap.hidden = false;
      updateGoogleEmbedUrl();
      return;
    }

    mapEl.hidden = false;
    gmapWrap.hidden = true;
    if (gmapFrame && gmapFrame.getAttribute('src')) {
      gmapFrame.removeAttribute('src');
    }

    if (!map) return;
    if (tileLayer) map.removeLayer(tileLayer);
    tileErrorCount = 0;

    const cfg = TILE_PROVIDERS[providerKey] || TILE_PROVIDERS.gsi;
    tileLayer = L.tileLayer(cfg.url, cfg.options);
    tileLayer.on('tileerror', () => {
      tileErrorCount += 1;
      if (providerKey === 'gsi' && tileErrorCount >= 4) {
        state.mapProvider = 'esri';
        syncProviderButtons();
        applyTileProvider('esri');
        showToast('地理院圖磚連線異常，已自動切換為 Esri 街道圖');
      }
    });
    tileLayer.addTo(map);
    setTimeout(() => map.invalidateSize(), 60);
  }

  function initMap() {
    const mapContainer = document.getElementById('map');
    if (typeof window.L === 'undefined') {
      mapContainer.innerHTML = `<div style="padding:20px;text-align:center;">無法載入地圖元件，可點擊各飯店「📍 開啟 Google 地圖」檢視位置。</div>`;
      return;
    }

    map = L.map(mapContainer, { zoomControl: true, scrollWheelZoom: true }).setView([33.36, 130.22], 9);
    linesLayer = L.layerGroup().addTo(map);
    markersLayer = L.layerGroup().addTo(map);

    applyTileProvider(state.mapProvider);
    renderMapMarkers();
    zoomMapToStage(state.activeStage);
  }

  function renderMapMarkers() {
    if (!map || !markersLayer) return;
    markersLayer.clearLayers();
    linesLayer.clearLayers();
    markerByHotelId = {};

    const hotelsToShow =
      state.activeStage === 'all'
        ? DATA.hotels
        : DATA.hotels.filter((h) => h.stageId === state.activeStage);

    if (state.showLandmarks) {
      const lms =
        state.activeStage === 'all'
          ? DATA.landmarks
          : DATA.landmarks.filter((l) => l.stageId === state.activeStage);

      lms.forEach((lm) => {
        let cls = 'pin-station';
        let emoji = '🚉';
        if (lm.type === 'venue') {
          cls = 'pin-venue';
          emoji = '🎤';
        } else if (lm.type === 'food') {
          cls = 'pin-spot';
          emoji = '🍽️';
        } else if (lm.type === 'spot') {
          cls = 'pin-spot';
          emoji = '📸';
        }

        const icon = L.divIcon({
          className: 'custom-map-pin',
          html: `<div class="pin-bubble ${cls}">${emoji} ${escapeHtml(lm.name.split('（')[0])}</div>`,
          iconSize: null,
          iconAnchor: [45, 14]
        });
        L.marker([lm.lat, lm.lng], { icon })
          .bindPopup(`<strong>${escapeHtml(lm.name)}</strong><br/>${escapeHtml(lm.note)}`)
          .addTo(markersLayer);
      });
    }

    hotelsToShow.forEach((h) => {
      const isFocused = state.focusedHotelId === h.id;
      const dual = formatDualPrice(h.totalJpy);
      const icon = L.divIcon({
        className: 'custom-map-pin',
        html: `<div class="pin-bubble ${isFocused ? 'pin-focused' : 'pin-hotel'}">🏨 ${escapeHtml(h.shortName || h.nameEn.split(' ')[0])} · ${escapeHtml(dual.main)}</div>`,
        iconSize: null,
        iconAnchor: [62, 16]
      });
      const marker = L.marker([h.lat, h.lng], { icon, zIndexOffset: isFocused ? 500 : 200 });
      const gmapUrl = `https://www.google.com/maps/search/?api=1&query=${h.lat},${h.lng}`;
      marker.bindPopup(`
        <div style="min-width:215px;font-family:var(--font-main);">
          <strong>${escapeHtml(h.nameJp)}</strong><br/>
          <small>${escapeHtml(h.orderBadge)}</small><br/>
          <span>合計 ${escapeHtml(dual.main)}（${escapeHtml(dual.sub)}）</span><br/>
          <small>${escapeHtml(h.address)}</small><br/>
          <div style="margin-top:6px;display:flex;gap:8px;flex-wrap:wrap;">
            <a href="${escapeHtml(gmapUrl)}" target="_blank" rel="noopener noreferrer">Google 地圖</a>
            <a href="${escapeHtml(h.ikyuUrl)}" target="_blank" rel="noopener noreferrer">一休頁面</a>
          </div>
        </div>
      `);
      marker.on('click', () => {
        setFocusedHotel(h.id, { panMap: false, scrollCard: true });
      });
      marker.addTo(markersLayer);
      markerByHotelId[h.id] = marker;
    });

    const focused = getHotelById(state.focusedHotelId);
    if (focused && (state.activeStage === 'all' || focused.stageId === state.activeStage)) {
      const stageLms = DATA.landmarks.filter((l) => l.stageId === focused.stageId);
      stageLms.forEach((lm) => {
        L.polyline(
          [
            [focused.lat, focused.lng],
            [lm.lat, lm.lng]
          ],
          {
            color: lm.type === 'venue' ? '#A33C32' : lm.type === 'station' ? '#4678C5' : '#8C5D00',
            weight: 2.2,
            dashArray: '6, 6',
            opacity: 0.72
          }
        ).addTo(linesLayer);
      });
    }
  }

  function zoomMapToStage(stageId) {
    document.querySelectorAll('.region-zoom-btn').forEach((btn) => {
      const active = btn.dataset.stage === stageId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if (!map || state.mapProvider === 'gmap') return;

    if (stageId === 'all') {
      const allPts = DATA.hotels.map((h) => [h.lat, h.lng]);
      map.fitBounds(L.latLngBounds(allPts), {
        paddingTopLeft: [46, 40],
        paddingBottomRight: [92, 40]
      });
      return;
    }

    const pts = [
      ...DATA.hotels.filter((h) => h.stageId === stageId).map((h) => [h.lat, h.lng]),
      ...DATA.landmarks.filter((l) => l.stageId === stageId).map((l) => [l.lat, l.lng])
    ];
    if (pts.length > 0) {
      map.fitBounds(L.latLngBounds(pts), {
        paddingTopLeft: [48, 42],
        paddingBottomRight: [92, 42],
        maxZoom: 15
      });
    }
  }

  function renderRouteDetailPanel() {
    const hotel = getHotelById(state.focusedHotelId) || DATA.hotels[0];
    const body = document.getElementById('routeDetailBody');
    const stageLandmarks = DATA.landmarks
      .filter((l) => l.stageId === hotel.stageId)
      .map((lm) => ({
        ...lm,
        km: haversineKm(hotel.lat, hotel.lng, lm.lat, lm.lng)
      }))
      .sort((a, b) => a.km - b.km);

    const gmapUrl = `https://www.google.com/maps/search/?api=1&query=${hotel.lat},${hotel.lng}`;

    body.innerHTML = `
      <div class="route-focus-title">
        <strong>${escapeHtml(hotel.nameJp)}（${escapeHtml(hotel.orderBadge)}）</strong>
        <a class="btn-ext-link" href="${escapeHtml(gmapUrl)}" target="_blank" rel="noopener noreferrer">📍 開啟 Google 地圖</a>
      </div>
      <p style="margin:0 0 8px;color:var(--ink-muted);font-size:0.79rem;">
        地址：${escapeHtml(hotel.address)} ｜ 電話：${escapeHtml(hotel.phone)}
      </p>
      <div class="distance-pills">
        ${stageLandmarks
          .slice(0, 6)
          .map(
            (lm) => `
          <div class="dist-pill">
            <small>直線距離至 ${escapeHtml(lm.name.split('（')[0])}</small>
            <strong>約 ${formatDist(lm.km)}</strong>
          </div>
        `
          )
          .join('')}
      </div>
      <ul class="transit-list">
        ${hotel.itineraryArrival
          .map(
            (item) => `<li><strong>${escapeHtml(item.when)}：</strong>${escapeHtml(item.route)}</li>`
          )
          .join('')}
      </ul>
    `;
  }

  function setFocusedHotel(hotelId, { panMap = true, scrollCard = false } = {}) {
    state.focusedHotelId = hotelId;
    renderRouteDetailPanel();
    renderMapMarkers();

    if (state.mapProvider === 'gmap') {
      updateGoogleEmbedUrl();
    } else {
      const hotel = getHotelById(hotelId);
      if (hotel && map && panMap) {
        map.setView([hotel.lat, hotel.lng], 15, { animate: true });
        const m = markerByHotelId[hotelId];
        if (m) m.openPopup();
      }
    }

    document.querySelectorAll('.hotel-card').forEach((card) => {
      card.classList.toggle('is-focused', card.dataset.hotelId === hotelId);
    });

    if (scrollCard) {
      const el = document.querySelector(`.hotel-card[data-hotel-id="${hotelId}"]`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  // ==================== Hotel Cards & Comparison Table ====================
  function renderDetailAccordion({ tone = 'washi', fullSpan = false, open = true, titleHtml, contentHtml }) {
    return `
      <details class="detail-card detail-accordion tone-${tone} ${fullSpan ? 'full-span' : ''}" ${open ? 'open' : ''}>
        <summary class="detail-summary">
          <span class="detail-summary-title">${titleHtml}</span>
          <span class="detail-chevron" aria-hidden="true">▾</span>
        </summary>
        <div class="detail-accordion-body">
          ${contentHtml}
        </div>
      </details>
    `;
  }

  function renderHotelCard(hotel) {
    const isFocused = state.focusedHotelId === hotel.id;
    const totalFmt = formatDualPrice(hotel.totalJpy);
    const perPersonFmt = formatDualPrice(Math.round(hotel.totalJpy / DATA.guests));
    const perNightFmt = formatDualPrice(Math.round(hotel.totalJpy / hotel.nights));
    const gmapUrl = `https://www.google.com/maps/search/?api=1&query=${hotel.lat},${hotel.lng}`;
    const v = hotel.verifiedDates || {};
    const openDetails = !state.collapseAllDetails;

    const ratingBadge = hotel.rating
      ? `<span class="rating-badge">一休 ★ ${hotel.rating.toFixed(2)}（${hotel.reviewCount}則）</span>`
      : `<span class="rating-badge">一休 ${hotel.reviewCount} 則點評</span>`;

    // 若無飯店特色體驗或加購服務則整塊不渲染
    const hasSpecial = hotel.specialExperiences && hotel.specialExperiences.length > 0;

    return `
      <article class="hotel-card stage-${hotel.stageId} ${isFocused ? 'is-focused' : ''}" data-hotel-id="${hotel.id}">
        <div class="hotel-top-row">
          <div class="hotel-photo-box">
            <img
              src="${escapeHtml(hotel.photoUrl)}"
              alt="${escapeHtml(hotel.nameEn)}"
              loading="lazy"
              referrerpolicy="no-referrer"
              onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"
            />
            <div class="photo-fallback" style="display:none;">
              <span>🏨</span>
              <strong>${escapeHtml(hotel.nameJp)}</strong>
            </div>
            <span class="platform-tag">一休.com</span>
          </div>

          <div>
            <div class="badge-row">
              <span class="order-badge">${escapeHtml(hotel.orderBadge)}</span>
              <span class="meal-badge ${hotel.meals.included ? 'yes' : 'no'}">🍽️ ${escapeHtml(hotel.meals.badge)}</span>
              ${ratingBadge}
            </div>
            <h3 class="hotel-title">${escapeHtml(hotel.nameJp)}（${escapeHtml(hotel.nameEn)}）</h3>
            <p class="hotel-subtitle">
              ${escapeHtml(hotel.type)} ｜ ${escapeHtml(hotel.address)} ｜ TEL：${escapeHtml(hotel.phone)}
            </p>
            <div class="hotel-plan-box">
              <strong>方案：</strong>${escapeHtml(hotel.planName)}<br/>
              <strong>房型：</strong>${escapeHtml(hotel.roomName)}（${escapeHtml(hotel.bedConfig)}）
            </div>
            <div class="hotel-verify-strip" aria-label="資料最後核對狀態">
              ${renderVerifiedPillHtml(v.price, '房價', { compact: true })}
              ${renderVerifiedPillHtml(v.cancellation, '取消期限', { compact: true })}
              ${renderVerifiedPillHtml(v.hoursAndRules, '營業時間／規定', { compact: true })}
              ${renderVerifiedPillHtml(v.facilities, '設施／停車', { compact: true })}
            </div>
          </div>
        </div>

        <!-- 價格：合計金額與每人分攤 -->
        <div class="price-grid">
          <div class="price-box">
            <small>合計金額（${hotel.nights} 晚・2 人總計）</small>
            <strong>${escapeHtml(totalFmt.main)}</strong>
            <span class="sub-curr">${escapeHtml(totalFmt.sub)}</span>
          </div>
          <div class="price-box">
            <small>每人分攤（${hotel.nights} 晚・÷2）</small>
            <strong>${escapeHtml(perPersonFmt.main)}</strong>
            <span class="sub-curr">${escapeHtml(perPersonFmt.sub)}</span>
          </div>
          <div class="price-box">
            <small>平均每晚房價（2 人合計）</small>
            <strong>${escapeHtml(perNightFmt.main)}</strong>
            <span class="sub-curr">${escapeHtml(perNightFmt.sub)}</span>
          </div>
        </div>
        <p class="price-note-line">
          💰 ${escapeHtml(hotel.priceNote)} ${renderVerifiedPillHtml(v.price, '房價核對')}
          ${hotel.urlNote ? `<br/>ℹ️ ${escapeHtml(hotel.urlNote)}` : ''}
        </p>

        <!-- 詳細資訊網格（支援個別收合與全部展開／收合） -->
        <div class="info-sections-grid">
          ${renderDetailAccordion({
            tone: 'aqua',
            open: openDetails,
            titleHtml: '🚆 鄰近大眾交通工具（JR／地鐵／巴士）',
            contentHtml: `
              <ul class="detail-list">
                ${hotel.nearbyTransit.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}
              </ul>
            `
          })}

          ${renderDetailAccordion({
            tone: 'green',
            open: openDetails,
            titleHtml: '🧭 依當時行程如何抵達與離開',
            contentHtml: `
              <ul class="detail-list">
                ${hotel.itineraryArrival
                  .map(
                    (a) => `<li><strong>${escapeHtml(a.when)}：</strong>${escapeHtml(a.route)}</li>`
                  )
                  .join('')}
              </ul>
            `
          })}

          ${renderDetailAccordion({
            tone: 'yellow',
            fullSpan: true,
            open: openDetails,
            titleHtml: `
              🕒 入住／退房時間與報到・取消・護照規定
              <span class="time-pill pill-in">入住：${escapeHtml(hotel.checkInTime)}</span>
              <span class="time-pill pill-out">退房：${escapeHtml(hotel.checkOutTime)}</span>
              <span class="time-pill">免費取消：${escapeHtml(hotel.cancellation)}</span>
            `,
            contentHtml: `
              <div class="section-verify-row">
                ${renderVerifiedPillHtml(v.hoursAndRules, '入住／退房與營業時間核對')}
                ${renderVerifiedPillHtml(v.cancellation, '取消期限核對')}
              </div>
              <ul class="detail-list">
                ${hotel.checkInRules.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}
                <li><strong>🛂 護照／證件照片規定：</strong>${escapeHtml(hotel.passportRule)}</li>
              </ul>
            `
          })}

          ${renderDetailAccordion({
            tone: 'washi',
            open: openDetails,
            titleHtml: '🚗 停車資訊（館內或周邊停車場）',
            contentHtml: `
              <p><strong>${escapeHtml(hotel.parkingInfo.summary)}</strong></p>
              <ul class="detail-list">
                ${hotel.parkingInfo.details.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}
              </ul>
            `
          })}

          ${renderDetailAccordion({
            tone: 'washi',
            open: openDetails,
            titleHtml: '🚲 自行車租借資訊',
            contentHtml: `
              <p><strong>飯店提供：</strong>${escapeHtml(hotel.bikeRental.hotel)}</p>
              <ul class="detail-list">
                ${hotel.bikeRental.city.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}
              </ul>
            `
          })}

          ${renderDetailAccordion({
            tone: 'washi',
            fullSpan: true,
            open: openDetails,
            titleHtml: '🍜 附近美食與景點距離',
            contentHtml: `
              <div class="food-spot-list">
                ${hotel.nearbyFoodAndSpots
                  .map(
                    (f) => `
                  <div class="food-spot-item">
                    <span class="spot-tag">${escapeHtml(f.type)}</span>
                    <strong>${escapeHtml(f.name)}</strong>
                    <span class="spot-dist">${escapeHtml(f.dist)}</span>
                    <span style="color:var(--ink-muted);">— ${escapeHtml(f.desc)}</span>
                  </div>
                `
                  )
                  .join('')}
              </div>
            `
          })}

          ${renderDetailAccordion({
            tone: 'washi',
            fullSpan: true,
            open: openDetails,
            titleHtml: '🛋️ 飯店設施＆備品注意事項',
            contentHtml: `
              <div class="section-verify-row">
                ${renderVerifiedPillHtml(v.facilities, '設施／備品與開放時段核對')}
              </div>
              <p><strong>公共與網路設施：</strong>${escapeHtml(hotel.facilities.summary)}</p>
              <p><strong>客房內配備：</strong>${escapeHtml(hotel.facilities.inRoom)}</p>
              <ul class="detail-list">
                ${hotel.facilities.amenityNotes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}
              </ul>
            `
          })}

          ${
            hasSpecial
              ? renderDetailAccordion({
                  tone: 'aqua',
                  open: openDetails,
                  titleHtml: '✨ 飯店特色體驗與加購服務',
                  contentHtml: `
                    <ul class="detail-list">
                      ${hotel.specialExperiences.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}
                    </ul>
                  `
                })
              : ''
          }

          ${renderDetailAccordion({
            tone: 'coral',
            fullSpan: !hasSpecial,
            open: openDetails,
            titleHtml: '🍽️ 餐點說明＆🧾 額外費用／稅金',
            contentHtml: `
              <div class="section-verify-row">
                ${renderVerifiedPillHtml(v.hoursAndRules, '餐點供餐時段核對')}
              </div>
              <p><strong>餐點方案（${escapeHtml(hotel.meals.badge)}）：</strong>${escapeHtml(hotel.meals.details)}</p>
              <ul class="detail-list">
                ${hotel.extraFeesAndTaxes.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}
              </ul>
            `
          })}
        </div>

        <div class="hotel-card-actions">
          <button type="button" class="btn-map-focus" data-action="focus-map" data-hotel="${hotel.id}">
            🗺️ 在地圖聚焦此飯店
          </button>
          <a class="btn-ext-link" href="${escapeHtml(gmapUrl)}" target="_blank" rel="noopener noreferrer">
            📍 開啟 Google 地圖
          </a>
          <a class="btn-ext-link" href="${escapeHtml(hotel.ikyuUrl)}" target="_blank" rel="noopener noreferrer">
            ↗ 開啟一休原預訂頁
          </a>
        </div>
      </article>
    `;
  }

  function renderCompareTable(hotels) {
    const rows = [
      {
        label: '入住日期／晚數',
        render: (h) => `<strong>${escapeHtml(h.orderBadge)}</strong>`
      },
      {
        label: '合計／每人分攤',
        render: (h) => {
          const t = formatDualPrice(h.totalJpy);
          const p = formatDualPrice(Math.round(h.totalJpy / DATA.guests));
          return `<strong>${escapeHtml(t.main)}</strong>（${escapeHtml(t.sub)}）<br><small>每人 ${escapeHtml(p.main)}</small>`;
        }
      },
      {
        label: '資料核對日期',
        render: (h) => {
          const v = h.verifiedDates || {};
          return [
            renderVerifiedPillHtml(v.price, '房價', { compact: true }),
            renderVerifiedPillHtml(v.cancellation, '取消期限', { compact: true }),
            renderVerifiedPillHtml(v.hoursAndRules, '營業時間', { compact: true }),
            renderVerifiedPillHtml(v.facilities, '設施／停車', { compact: true })
          ].join('<br>');
        }
      },
      {
        label: '鄰近大眾交通',
        render: (h) => h.nearbyTransit.map((t) => `• ${escapeHtml(t)}`).join('<br>')
      },
      {
        label: 'IN／OUT 與規定',
        render: (h) => `<strong>IN ${escapeHtml(h.checkInTime)} ／ OUT ${escapeHtml(h.checkOutTime)}</strong><br><small>${escapeHtml(h.checkInRules[0])}</small><br><small>取消：${escapeHtml(h.cancellation)}</small>`
      },
      {
        label: '護照規定',
        render: (h) => `<small>${escapeHtml(h.passportRule)}</small>`
      },
      {
        label: '自行車租借',
        render: (h) => `<small>${escapeHtml(h.bikeRental.hotel)}</small>`
      },
      {
        label: '停車資訊',
        render: (h) => `<small>${escapeHtml(h.parkingInfo.summary)}<br>${escapeHtml(h.parkingInfo.details[0] || '')}</small>`
      },
      {
        label: '餐點與稅金',
        render: (h) => `<strong>${escapeHtml(h.meals.badge)}</strong><br><small>${escapeHtml(h.extraFeesAndTaxes[0])}</small>`
      },
      {
        label: '備品／設施提醒',
        render: (h) => `<small>${escapeHtml(h.facilities.amenityNotes[0] || h.facilities.summary)}</small>`
      }
    ];

    return `
      <div class="compare-group">
        <div class="compare-scroll">
          <table class="compare-table">
            <thead>
              <tr>
                <th>對照項目</th>
                ${hotels
                  .map(
                    (h) => `
                  <th>
                    <strong>${escapeHtml(h.nameJp)}</strong><br/>
                    <small>${escapeHtml(h.orderBadge)}</small><br/>
                    <a href="${escapeHtml(h.ikyuUrl)}" target="_blank" rel="noopener noreferrer">↗ 一休頁面</a>
                  </th>
                `
                  )
                  .join('')}
              </tr>
            </thead>
            <tbody>
              ${rows
                .map(
                  (r) => `
                <tr>
                  <td>${r.label}</td>
                  ${hotels.map((h) => `<td>${r.render(h)}</td>`).join('')}
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function syncDetailsToggleBtn() {
    const btn = document.getElementById('toggleAllDetailsBtn');
    if (!btn) return;
    btn.hidden = state.viewMode === 'table';
    btn.setAttribute('aria-pressed', String(state.collapseAllDetails));
    btn.textContent = state.collapseAllDetails ? '▾ 展開各段明細' : '▴ 收合各段明細';
  }

  function renderHotels() {
    const container = document.getElementById('listingsContainer');
    const list =
      state.activeStage === 'all'
        ? DATA.hotels
        : DATA.hotels.filter((h) => h.stageId === state.activeStage);

    syncDetailsToggleBtn();
    if (state.viewMode === 'table') {
      container.innerHTML = renderCompareTable(list);
      return;
    }

    container.innerHTML = list.map(renderHotelCard).join('');
  }

  // ==================== Google Sheets Checklist Cloud Sync ====================
  function isValidGasUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const trimmed = url.trim();
    return (
      /^https:\/\/script\.google\.com\/(?:a\/macros\/[^/]+\/)?macros\/s\/[A-Za-z0-9_-]+\/exec(\?.*)?$/i.test(trimmed) ||
      /^https:\/\/script\.google\.com\/a\/macros\/[^/]+\/s\/[A-Za-z0-9_-]+\/exec(\?.*)?$/i.test(trimmed) ||
      /^http:\/\/(127\.0\.0\.1|localhost):\d+(\/.*)?$/i.test(trimmed)
    );
  }

  function isLocalOnlyUrl(urlStr) {
    return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(urlStr) || /^file:/i.test(urlStr);
  }

  function buildCloudShareLink() {
    if (!state.gasUrl) return '';
    let base = '';
    const custom = (state.publicSiteUrl || '').trim();
    if (/^https?:\/\/.+/i.test(custom)) {
      base = custom;
    } else if (/^https?:/i.test(window.location.protocol)) {
      base = window.location.origin + window.location.pathname;
    } else {
      base = window.location.href.split('?')[0].split('#')[0];
    }

    let u;
    try {
      u = new URL(base);
    } catch {
      return '';
    }
    u.search = '';
    u.hash = '';

    const m = state.gasUrl.trim().match(/^https:\/\/script\.google\.com\/macros\/s\/([A-Za-z0-9_-]+)\/exec(\?.*)?$/i);
    if (m && m[1]) {
      u.searchParams.set('sid', m[1]);
    } else {
      u.searchParams.set('sync', state.gasUrl.trim());
    }
    return u.toString();
  }

  function updateSharePreviewUi() {
    const shareBox = document.getElementById('shareSectionBox');
    const publicInput = document.getElementById('publicSiteUrlInput');
    const previewInput = document.getElementById('shareUrlPreview');
    const localWarn = document.getElementById('shareLocalWarning');

    if (publicInput && document.activeElement !== publicInput) {
      publicInput.value = state.publicSiteUrl || '';
    }

    if (!state.gasUrl) {
      if (shareBox) shareBox.hidden = true;
      return;
    }

    if (shareBox) shareBox.hidden = false;
    const shareUrl = buildCloudShareLink();
    if (previewInput) previewInput.value = shareUrl;
    if (localWarn) localWarn.hidden = !isLocalOnlyUrl(shareUrl);
  }

  function formatSyncTimeLabel(ts) {
    if (!ts) return '';
    return new Date(ts).toLocaleTimeString('zh-TW', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
  }

  function updateCloudStatusUi() {
    const statusBtn = document.getElementById('cloudSyncStatusBtn');
    const refreshBtn = document.getElementById('cloudSyncNowBtn');
    const modalStatus = document.getElementById('cloudModalStatus');
    const disconnectBtn = document.getElementById('disconnectGasBtn');
    const modalShareBtn = document.getElementById('modalShareLinkBtn');
    const urlInput = document.getElementById('gasUrlInput');

    if (urlInput && document.activeElement !== urlInput) {
      urlInput.value = state.gasUrl || '';
    }

    if (!state.gasUrl) {
      cloudStatusState = 'off';
      if (statusBtn) {
        statusBtn.className = 'cloud-status-btn sync-off';
        statusBtn.textContent = '☁️ 檢核同步：未設定';
      }
      if (refreshBtn) refreshBtn.hidden = true;
      if (disconnectBtn) disconnectBtn.hidden = true;
      if (modalShareBtn) modalShareBtn.hidden = true;
      if (modalStatus) modalStatus.textContent = '目前狀態：尚未設定（僅存於此裝置瀏覽器本機）';
      updateSharePreviewUi();
      return;
    }

    if (refreshBtn) refreshBtn.hidden = false;
    if (disconnectBtn) disconnectBtn.hidden = false;
    if (modalShareBtn) modalShareBtn.hidden = false;

    const timeLabel = formatSyncTimeLabel(state.lastCloudSyncAt);

    if (cloudStatusState === 'busy') {
      if (statusBtn) {
        statusBtn.className = 'cloud-status-btn sync-busy';
        statusBtn.textContent = '☁️ 檢核同步中…';
      }
      if (modalStatus) modalStatus.textContent = '目前狀態：正在與 Google 試算表同步檢核表…';
    } else if (cloudStatusState === 'err') {
      if (statusBtn) {
        statusBtn.className = 'cloud-status-btn sync-err';
        statusBtn.textContent = '⚠️ 檢核同步失敗';
      }
      if (modalStatus) {
        modalStatus.textContent = `同步失敗：${cloudErrorMsg || '請確認網址與部署權限設為「所有人」'}（勾選已暫存本機）`;
      }
    } else {
      cloudStatusState = 'ok';
      if (statusBtn) {
        statusBtn.className = 'cloud-status-btn sync-ok';
        statusBtn.textContent = timeLabel ? `☁️ 檢核已同步 ${timeLabel}` : '☁️ 檢核雲端已連線';
      }
      if (modalStatus) {
        modalStatus.textContent = `目前狀態：已連線 Google 試算表${timeLabel ? `（最後同步：${timeLabel}）` : ''}`;
      }
    }
    updateSharePreviewUi();

    const checklistModal = document.getElementById('checklistModal');
    if (checklistModal && !checklistModal.hidden) {
      renderChecklistModal();
    }
  }

  function buildCloudPayload() {
    return {
      action: 'sync',
      catalog: DATA.checklist.map((item) => ({ id: item.id, text: item.text })),
      items: state.checklistItems
    };
  }

  function mergeCloudItems(remoteItems) {
    if (!remoteItems || typeof remoteItems !== 'object') return false;
    let changed = false;
    const allIds = new Set([
      ...DATA.checklist.map((item) => item.id),
      ...Object.keys(remoteItems)
    ]);
    allIds.forEach((id) => {
      const r = remoteItems[id];
      if (!r || typeof r !== 'object') return;
      const cur = state.checklistItems[id] || { checked: false, ts: 0 };
      const rTs = Number(r.ts) || 0;
      const curTs = Number(cur.ts) || 0;
      if (rTs > curTs) {
        state.checklistItems[id] = {
          checked: Boolean(r.checked),
          ts: rTs
        };
        changed = true;
      }
    });
    return changed;
  }

  function hasLocalNewerOrMissingRemote(remoteItems) {
    if (!remoteItems || typeof remoteItems !== 'object') return true;
    const missingCatalog = DATA.checklist.some((item) => !remoteItems[item.id]);
    if (missingCatalog) return true;
    return Object.keys(state.checklistItems).some((id) => {
      const curTs = Number(state.checklistItems[id] && state.checklistItems[id].ts) || 0;
      const rTs = Number(remoteItems[id] && remoteItems[id].ts) || 0;
      return curTs > rTs;
    });
  }

  async function syncChecklistWithCloud({ push = false, silent = true } = {}) {
    if (!state.gasUrl) return;
    if (syncInFlight) {
      if (push) pendingPush = true;
      return;
    }

    syncInFlight = true;
    const shouldPush = push || pendingPush;
    pendingPush = false;
    cloudStatusState = 'busy';
    updateCloudStatusUi();

    try {
      let resp;
      if (shouldPush) {
        resp = await fetch(state.gasUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(buildCloudPayload())
        });
      } else {
        const sep = state.gasUrl.includes('?') ? '&' : '?';
        resp = await fetch(`${state.gasUrl}${sep}action=get&t=${Date.now()}`, {
          method: 'GET'
        });
      }

      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }

      const data = await resp.json();
      if (!data || !data.ok) {
        throw new Error((data && data.error) || '回傳格式錯誤');
      }

      mergeCloudItems(data.items);
      state.lastCloudSyncAt = Date.now();
      saveChecklistStore();
      updateChecklistDockBadge();

      if (!shouldPush && hasLocalNewerOrMissingRemote(data.items)) {
        syncInFlight = false;
        await syncChecklistWithCloud({ push: true, silent });
        return;
      }

      cloudStatusState = 'ok';
      cloudErrorMsg = '';
      updateCloudStatusUi();
      if (!silent) showToast('檢核表已與 Google 試算表完成雙向同步！');
    } catch (err) {
      cloudStatusState = 'err';
      cloudErrorMsg = err && err.message ? err.message : '網路錯誤';
      updateCloudStatusUi();
      if (!silent) showToast(`檢核表同步失敗：${cloudErrorMsg}`);
    } finally {
      syncInFlight = false;
      if (pendingPush) {
        syncChecklistWithCloud({ push: true, silent: true });
      }
    }
  }

  function scheduleChecklistPush(delayMs = 150) {
    if (!state.gasUrl) return;
    pendingPush = true;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      syncChecklistWithCloud({ push: true, silent: true });
    }, delayMs);
  }

  function initCloudSyncFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const sidParam = params.get('sid');
      const syncParam = params.get('sync');

      let resolvedUrl = '';
      if (sidParam && /^[A-Za-z0-9_-]+$/.test(sidParam.trim())) {
        resolvedUrl = `https://script.google.com/macros/s/${sidParam.trim()}/exec`;
      } else if (syncParam && isValidGasUrl(syncParam)) {
        resolvedUrl = syncParam.trim();
      }

      if (resolvedUrl && state.gasUrl !== resolvedUrl) {
        state.gasUrl = resolvedUrl;
        saveChecklistStore();
        showToast('已自動套用分享網址中的檢核表雲端同步設定！');
      }
    } catch {
      // 忽略網址解析錯誤
    }
  }

  // ==================== Modals & LINE Summary ====================
  function renderBudgetModal() {
    const grandTotalJpy = DATA.hotels.reduce((s, h) => s + h.totalJpy, 0);
    const perPersonJpy = Math.round(grandTotalJpy / DATA.guests);
    const totalFmt = formatDualPrice(grandTotalJpy);
    const perFmt = formatDualPrice(perPersonJpy);
    const exDate = DATA.dataVerified && DATA.dataVerified.exchangeRate;

    document.getElementById('budgetModalBody').innerHTML = `
      <p style="margin:0 0 10px;font-size:0.82rem;color:var(--ink-muted);">
        參考匯率：1 JPY = ${escapeHtml(String(DATA.exchangeRate))} TWD ｜ ${renderVerifiedPillHtml(exDate, '匯率核對')}
      </p>
      ${DATA.hotels
        .map((h) => {
          const t = formatDualPrice(h.totalJpy);
          const p = formatDualPrice(Math.round(h.totalJpy / DATA.guests));
          const v = h.verifiedDates || {};
          return `
            <div class="summary-row">
              <div>
                <strong>${escapeHtml(h.orderBadge)}｜${escapeHtml(h.nameJp)}</strong>
                <div style="font-size:0.8rem;color:var(--ink-muted);">
                  ${escapeHtml(h.meals.badge)} ｜ ${escapeHtml(h.extraFeesAndTaxes[0])}
                </div>
                <div style="margin-top:4px;">
                  ${renderVerifiedPillHtml(v.price, '房價核對', { compact: true })}
                </div>
              </div>
              <div style="text-align:right;flex-shrink:0;">
                <strong>${escapeHtml(t.main)}</strong>
                <div style="font-size:0.76rem;color:var(--ink-muted);">每人 ${escapeHtml(p.main)}</div>
              </div>
            </div>
          `;
        })
        .join('')}

      <div class="summary-total-card">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
          <div>
            <strong>6 晚飯店總計（2 位成人）</strong>
            <div style="font-size:0.84rem;">每人分攤：<strong>${escapeHtml(perFmt.main)}</strong>（${escapeHtml(perFmt.sub)}）</div>
          </div>
          <div style="text-align:right;">
            <strong style="font-size:1.2rem;">${escapeHtml(totalFmt.main)}</strong>
            <div style="font-size:0.82rem;">${escapeHtml(totalFmt.sub)}</div>
          </div>
        </div>
        <p style="margin:8px 0 0;font-size:0.8rem;">
          🧾 <strong>另須於現地／自選支付之項目</strong>：嬉野華翠苑入湯稅 ¥250/人（共 ¥500）；若於唐津加購早餐 ¥1,200/人、半價電動車 ¥500–¥1,000、福岡加購早餐 ¥2,000/人及投幣洗衣費（福岡房價已含住宿稅 ¥800）。
        </p>
      </div>
    `;
  }

  function renderChecklistBannerHtml() {
    if (!state.gasUrl) {
      return `
        <div class="checklist-sync-banner">
          <span>💾 目前僅存於此瀏覽器本機（尚未連接雲端）</span>
          <div class="checklist-sync-actions">
            <button type="button" class="btn-mini" data-action="open-cloud-sync">☁️ 開啟雲端即時同步</button>
          </div>
        </div>
      `;
    }

    const timeLabel = formatSyncTimeLabel(state.lastCloudSyncAt);
    let bannerClass = 'is-online';
    let labelText = `☁️ 已連線 Google 試算表${timeLabel ? `（${escapeHtml(timeLabel)}）` : ''}｜每 10 秒自動同步`;
    if (cloudStatusState === 'busy') {
      bannerClass = '';
      labelText = '☁️ 正在與 Google 試算表同步…';
    } else if (cloudStatusState === 'err') {
      bannerClass = 'is-err';
      labelText = `⚠️ 同步暫時失敗：${escapeHtml(cloudErrorMsg || '請檢查網路或部署權限')}（已暫存本機）`;
    }

    return `
      <div class="checklist-sync-banner ${bannerClass}">
        <span>${labelText}</span>
        <div class="checklist-sync-actions">
          <button type="button" class="btn-mini" data-action="sync-now">↻ 立即同步</button>
          <button type="button" class="btn-mini" data-action="open-cloud-sync">⚙️ 設定／分享</button>
        </div>
      </div>
    `;
  }

  function renderChecklistModal() {
    const bodyEl = document.getElementById('checklistModalBody');
    const activeEl = document.activeElement;
    const focusChkId =
      activeEl && bodyEl.contains(activeEl) && activeEl.dataset ? activeEl.dataset.chkId : null;
    const focusAction =
      activeEl && bodyEl.contains(activeEl) && activeEl.dataset ? activeEl.dataset.action : null;

    const doneCount = getCheckedCount();
    const totalCount = DATA.checklist.length;
    bodyEl.innerHTML = `
      ${renderChecklistBannerHtml()}
      <p style="margin:0 0 10px;font-size:0.84rem;color:var(--ink-muted);">
        已完成 ${doneCount} / ${totalCount} 項（${state.gasUrl ? '勾選將立即上傳並與旅伴同步' : '勾選狀態暫存於此裝置瀏覽器本機'}）
      </p>
      ${DATA.checklist
        .map((item) => {
          const checked = isItemChecked(item.id);
          return `
            <label class="checklist-item ${checked ? 'is-done' : ''}">
              <input type="checkbox" data-chk-id="${item.id}" ${checked ? 'checked' : ''} />
              <span>${escapeHtml(item.text)}</span>
            </label>
          `;
        })
        .join('')}
    `;

    if (focusChkId) {
      const restored = bodyEl.querySelector(`input[data-chk-id="${focusChkId}"]`);
      if (restored) restored.focus();
    } else if (focusAction) {
      const restored = bodyEl.querySelector(`button[data-action="${focusAction}"]`);
      if (restored) restored.focus();
    }
  }

  function buildLineSummaryText() {
    const grandTotalJpy = DATA.hotels.reduce((s, h) => s + h.totalJpy, 0);
    const lines = [
      '【佐賀 × 福岡 7天6夜 最終飯店資訊總覽】',
      `日期：${DATA.dateRange}（2 位成人｜參考匯率 ${DATA.exchangeRate}）`,
      ''
    ];
    DATA.hotels.forEach((h) => {
      lines.push(`■ ${h.orderBadge}：${h.nameJp}（${h.nameEn}）`);
      lines.push(`  地址：${h.address}｜電話：${h.phone}`);
      lines.push(`  金額：¥${formatNum(h.totalJpy)}（每人 ¥${formatNum(Math.round(h.totalJpy / 2))}，約 NT$${formatNum(jpyToTwd(h.totalJpy))}）`);
      lines.push(`  入住／退房：IN ${h.checkInTime} ／ OUT ${h.checkOutTime}`);
      lines.push(`  抵達重點：${h.itineraryArrival[0].route}`);
      lines.push(`  停車／餐點：${h.parkingInfo.summary}｜${h.meals.badge}`);
      lines.push(`  連結：${h.ikyuUrl}`);
      lines.push('');
    });
    lines.push(
      `💰 6 晚合計：¥${formatNum(grandTotalJpy)}（約 NT$${formatNum(jpyToTwd(grandTotalJpy))}）｜每人約 ¥${formatNum(Math.round(grandTotalJpy / 2))}（NT$${formatNum(jpyToTwd(Math.round(grandTotalJpy / 2)))}）`
    );
    lines.push('🧾 現地額外稅金：嬉野華翠苑入湯稅 ¥250/人（共 ¥500）；福岡西鉄 Croom 房價已含住宿稅 ¥200/人/晚。');
    return lines.join('\n');
  }

  // ==================== Event Bindings ====================
  function bindEvents() {
    document.getElementById('currencyToggleBtn').addEventListener('click', (e) => {
      state.currency = state.currency === 'JPY' ? 'TWD' : 'JPY';
      e.currentTarget.innerHTML = `幣別：<strong>${state.currency} 為主</strong>`;
      renderBudgetSummary();
      renderHotels();
      renderMapMarkers();
    });

    document.getElementById('toggleBudgetBtn').addEventListener('click', () => {
      state.showBudget = !state.showBudget;
      renderBudgetSummary();
    });

    document.getElementById('toggleLandmarksBtn').addEventListener('click', (e) => {
      state.showLandmarks = !state.showLandmarks;
      e.currentTarget.classList.toggle('active', state.showLandmarks);
      e.currentTarget.setAttribute('aria-pressed', String(state.showLandmarks));
      renderMapMarkers();
    });

    document.getElementById('fitAllBtn').addEventListener('click', () => {
      zoomMapToStage('all');
    });

    document.querySelectorAll('.region-zoom-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        zoomMapToStage(btn.dataset.stage);
      });
    });

    document.querySelectorAll('.provider-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.mapProvider = btn.dataset.provider;
        syncProviderButtons();
        applyTileProvider(state.mapProvider);
        if (state.mapProvider !== 'gmap') zoomMapToStage(state.activeStage);
      });
    });

    document.getElementById('routeToggleBtn').addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const body = document.getElementById('routeDetailBody');
      const expanded = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!expanded));
      body.hidden = expanded;
    });

    const stageTabs = Array.from(document.querySelectorAll('.stage-tab'));
    const listingsPanel = document.getElementById('listingsContainer');

    function activateStageTab(nextStage, { focusTab = false } = {}) {
      state.activeStage = nextStage;
      let activeTabEl = null;

      stageTabs.forEach((t) => {
        const active = t.dataset.stage === nextStage;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', String(active));
        t.setAttribute('tabindex', active ? '0' : '-1');
        if (active) activeTabEl = t;
      });

      if (activeTabEl) {
        if (listingsPanel && activeTabEl.id) {
          listingsPanel.setAttribute('aria-labelledby', activeTabEl.id);
        }
        activeTabEl.classList.remove('bouncing');
        void activeTabEl.offsetWidth;
        activeTabEl.classList.add('bouncing');
        if (focusTab) activeTabEl.focus();
      }

      updateStageMiniIllust(nextStage, true);
      if (nextStage !== 'all') {
        const match = DATA.hotels.find((h) => h.stageId === nextStage);
        if (match) state.focusedHotelId = match.id;
      }
      renderHotels();
      renderRouteDetailPanel();
      renderMapMarkers();
      zoomMapToStage(nextStage);
      if (state.mapProvider === 'gmap') updateGoogleEmbedUrl();
    }

    stageTabs.forEach((tab, idx) => {
      tab.addEventListener('click', () => {
        activateStageTab(tab.dataset.stage);
      });

      tab.addEventListener('keydown', (e) => {
        let targetIdx = -1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          targetIdx = (idx + 1) % stageTabs.length;
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          targetIdx = (idx - 1 + stageTabs.length) % stageTabs.length;
        } else if (e.key === 'Home') {
          targetIdx = 0;
        } else if (e.key === 'End') {
          targetIdx = stageTabs.length - 1;
        }
        if (targetIdx === -1) return;
        e.preventDefault();
        activateStageTab(stageTabs[targetIdx].dataset.stage, { focusTab: true });
      });
    });

    document.querySelectorAll('.view-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.viewMode = btn.dataset.view;
        document.querySelectorAll('.view-btn').forEach((b) => {
          const active = b.dataset.view === state.viewMode;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        renderHotels();
      });
    });

    const toggleAllDetailsBtn = document.getElementById('toggleAllDetailsBtn');
    if (toggleAllDetailsBtn) {
      toggleAllDetailsBtn.addEventListener('click', () => {
        state.collapseAllDetails = !state.collapseAllDetails;
        const container = document.getElementById('listingsContainer');
        container.querySelectorAll('details.detail-accordion').forEach((el) => {
          el.open = !state.collapseAllDetails;
        });
        syncDetailsToggleBtn();
      });
    }

    document.getElementById('listingsContainer').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action="focus-map"]');
      if (!btn) return;
      setFocusedHotel(btn.dataset.hotel, { panMap: true, scrollCard: false });
      if (window.innerWidth <= 1060) {
        document.getElementById('mappanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });

    // Dock & Modals (含完整焦點管理與 Escape 關閉)
    const dockToggle = document.getElementById('dockToggleBtn');
    const dockMenu = document.getElementById('dockMenu');
    let activeModalEl = null;
    let lastFocusedBeforeModal = null;

    dockToggle.addEventListener('click', () => {
      const open = dockMenu.hidden;
      dockMenu.hidden = !open;
      dockToggle.setAttribute('aria-expanded', String(open));
    });

    function getFocusableElements(container) {
      if (!container) return [];
      const selector =
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
      return Array.from(container.querySelectorAll(selector)).filter(
        (el) => !el.closest('[hidden]') && el.getClientRects().length > 0
      );
    }

    function syncModalBodyState() {
      const anyOpen = ['budgetModal', 'checklistModal', 'cloudSyncModal'].some((id) => {
        const el = document.getElementById(id);
        return el && !el.hidden;
      });
      document.body.classList.toggle('modal-open', anyOpen);
    }

    function openModalElement(modalEl, triggerEl) {
      if (!modalEl) return;
      const candidateTrigger = triggerEl || document.activeElement;
      if (!activeModalEl) {
        lastFocusedBeforeModal =
          candidateTrigger && !dockMenu.contains(candidateTrigger) ? candidateTrigger : dockToggle;
      }

      ['budgetModal', 'checklistModal', 'cloudSyncModal'].forEach((id) => {
        const other = document.getElementById(id);
        if (other && other !== modalEl) other.hidden = true;
      });

      modalEl.hidden = false;
      activeModalEl = modalEl;
      syncModalBodyState();
      dockMenu.hidden = true;
      dockToggle.setAttribute('aria-expanded', 'false');

      requestAnimationFrame(() => {
        if (activeModalEl !== modalEl || modalEl.hidden) return;
        if (modalEl.contains(document.activeElement) && document.activeElement !== modalEl) return;
        const card = modalEl.querySelector('.modal-card');
        if (card) {
          card.focus();
        } else {
          const focusables = getFocusableElements(modalEl);
          if (focusables.length > 0) focusables[0].focus();
        }
      });
    }

    function closeModalElement(modalEl, { restoreFocus = true } = {}) {
      if (!modalEl) return;
      const wasActive = activeModalEl === modalEl;
      modalEl.hidden = true;
      if (wasActive) activeModalEl = null;
      syncModalBodyState();

      if (restoreFocus && wasActive) {
        const target = lastFocusedBeforeModal;
        lastFocusedBeforeModal = null;
        if (
          target &&
          document.body.contains(target) &&
          !target.closest('[hidden]') &&
          target.getClientRects().length > 0
        ) {
          target.focus();
        } else {
          dockToggle.focus();
        }
      }
    }

    function openBudgetModal(e) {
      renderBudgetModal();
      openModalElement(document.getElementById('budgetModal'), e && e.currentTarget);
    }

    function closeBudgetModal() {
      closeModalElement(document.getElementById('budgetModal'));
    }

    function openChecklistModal(e) {
      renderChecklistModal();
      openModalElement(document.getElementById('checklistModal'), e && e.currentTarget);
      if (state.gasUrl) {
        syncChecklistWithCloud({ push: false, silent: true });
      }
    }

    function closeChecklistModal() {
      closeModalElement(document.getElementById('checklistModal'));
    }

    const cloudModal = document.getElementById('cloudSyncModal');
    function openCloudModal(e) {
      updateCloudStatusUi();
      openModalElement(cloudModal, e && e.currentTarget);
    }

    function closeCloudModal() {
      closeModalElement(cloudModal);
    }

    document.addEventListener('keydown', (e) => {
      if (activeModalEl && !activeModalEl.hidden) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeModalElement(activeModalEl);
          return;
        }
        if (e.key === 'Tab') {
          const focusables = getFocusableElements(activeModalEl);
          if (focusables.length === 0) {
            e.preventDefault();
            return;
          }
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement;
          const card = activeModalEl.querySelector('.modal-card');

          if (!activeModalEl.contains(active)) {
            e.preventDefault();
            first.focus();
            return;
          }
          if (e.shiftKey) {
            if (active === first || active === card) {
              e.preventDefault();
              last.focus();
            }
          } else if (active === last) {
            e.preventDefault();
            first.focus();
          }
        }
        return;
      }

      if (e.key === 'Escape' && !dockMenu.hidden) {
        e.preventDefault();
        dockMenu.hidden = true;
        dockToggle.setAttribute('aria-expanded', 'false');
        dockToggle.focus();
      }
    });

    document.getElementById('quickBudgetBtn').addEventListener('click', openBudgetModal);
    document.getElementById('openBudgetModalBtn').addEventListener('click', openBudgetModal);
    document.getElementById('closeBudgetModalBtn').addEventListener('click', closeBudgetModal);
    document.getElementById('closeBudgetModalBtn2').addEventListener('click', closeBudgetModal);
    document.getElementById('budgetModal').addEventListener('click', (e) => {
      if (e.target.id === 'budgetModal') closeBudgetModal();
    });

    document.getElementById('openChecklistModalBtn').addEventListener('click', openChecklistModal);
    document.getElementById('closeChecklistModalBtn').addEventListener('click', closeChecklistModal);
    document.getElementById('closeChecklistModalBtn2').addEventListener('click', closeChecklistModal);
    document.getElementById('checklistModal').addEventListener('click', (e) => {
      if (e.target.id === 'checklistModal') closeChecklistModal();
    });

    document.getElementById('checklistModalBody').addEventListener('change', (e) => {
      const cb = e.target.closest('input[data-chk-id]');
      if (!cb) return;
      const id = cb.dataset.chkId;
      state.checklistItems[id] = {
        checked: Boolean(cb.checked),
        ts: Date.now()
      };
      saveChecklistStore();
      updateChecklistDockBadge();
      renderChecklistModal();
      scheduleChecklistPush(150);
    });

    document.getElementById('checklistModalBody').addEventListener('click', (e) => {
      const actionBtn = e.target.closest('button[data-action]');
      if (!actionBtn) return;
      if (actionBtn.dataset.action === 'open-cloud-sync') {
        openCloudModal();
      } else if (actionBtn.dataset.action === 'sync-now') {
        syncChecklistWithCloud({ push: false, silent: false });
      }
    });

    document.getElementById('resetChecklistBtn').addEventListener('click', () => {
      const now = Date.now();
      DATA.checklist.forEach((item) => {
        state.checklistItems[item.id] = { checked: false, ts: now };
      });
      Object.keys(state.checklistItems).forEach((id) => {
        state.checklistItems[id] = { checked: false, ts: now };
      });
      saveChecklistStore();
      updateChecklistDockBadge();
      renderChecklistModal();
      scheduleChecklistPush(100);
      showToast('已清除所有檢核勾選');
    });

    document.getElementById('cloudSyncStatusBtn').addEventListener('click', openCloudModal);
    document.getElementById('openCloudModalBtn').addEventListener('click', openCloudModal);
    document.getElementById('closeCloudModalBtn').addEventListener('click', closeCloudModal);
    cloudModal.addEventListener('click', (e) => {
      if (e.target.id === 'cloudSyncModal') closeCloudModal();
    });

    document.getElementById('cloudSyncNowBtn').addEventListener('click', () => {
      syncChecklistWithCloud({ push: false, silent: false });
    });

    document.getElementById('copyGasCodeBtn').addEventListener('click', async () => {
      try {
        const res = await fetch('./Code.gs');
        if (!res.ok) throw new Error('讀取 Code.gs 失敗');
        const code = await res.text();
        const copied = await copyTextRobustly(code);
        if (copied) {
          showToast('已複製 Apps Script 程式碼（Code.gs）！請貼入試算表編輯器');
          return;
        }
      } catch {
        // 交由下方提示
      }
      showToast('請直接開啟資料夾內的 Code.gs 複製全部內容');
    });

    document.getElementById('saveGasUrlBtn').addEventListener('click', async () => {
      const raw = document.getElementById('gasUrlInput').value.trim();
      if (!isValidGasUrl(raw)) {
        showToast('請貼入有效的 Google Apps Script /exec 網頁應用程式網址');
        return;
      }
      state.gasUrl = raw;
      saveChecklistStore();
      updateCloudStatusUi();
      await syncChecklistWithCloud({ push: true, silent: false });
    });

    document.getElementById('disconnectGasBtn').addEventListener('click', () => {
      if (!confirm('確定要中斷 Google 試算表同步？（本機勾選紀錄仍會保留）')) return;
      state.gasUrl = '';
      state.lastCloudSyncAt = 0;
      cloudStatusState = 'off';
      cloudErrorMsg = '';
      saveChecklistStore();
      updateCloudStatusUi();
      showToast('已中斷雲端連線，改回純本機儲存');
    });

    document.getElementById('publicSiteUrlInput').addEventListener('input', (e) => {
      state.publicSiteUrl = e.target.value.trim();
      saveChecklistStore();
      updateSharePreviewUi();
    });

    async function copyCloudShareUrl() {
      if (!state.gasUrl) {
        showToast('請先設定並儲存 Google 試算表網址，再複製分享連結');
        openCloudModal();
        return;
      }
      const shareUrl = buildCloudShareLink();
      if (!shareUrl) {
        showToast('網站對外網址格式不正確，請確認是否為 http:// 或 https:// 開頭');
        return;
      }
      updateSharePreviewUi();
      const copied = await copyTextRobustly(shareUrl);
      if (copied) {
        if (isLocalOnlyUrl(shareUrl)) {
          showToast('⚠️ 已複製本機網址（127.0.0.1）；請先部署並填入對外網址才能給旅伴開！');
        } else {
          showToast('已複製含檢核表雲端同步設定的分享網址！直接貼給 LINE 旅伴即可');
        }
      } else {
        openCloudModal();
        const preview = document.getElementById('shareUrlPreview');
        if (preview) {
          preview.focus();
          preview.select();
        }
        showToast('請直接從下方預覽框複製分享網址（Ctrl+C）');
      }
      dockMenu.hidden = true;
      dockToggle.setAttribute('aria-expanded', 'false');
    }

    document.getElementById('copyCloudShareBtn').addEventListener('click', copyCloudShareUrl);
    document.getElementById('modalShareLinkBtn').addEventListener('click', copyCloudShareUrl);
    document.getElementById('copyPreviewUrlBtn').addEventListener('click', copyCloudShareUrl);

    // 10 秒前景自動輪詢與切換回分頁時即時同步
    setInterval(() => {
      if (state.gasUrl && !document.hidden && navigator.onLine !== false) {
        syncChecklistWithCloud({ push: false, silent: true });
      }
    }, 10000);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.gasUrl) {
        syncChecklistWithCloud({ push: false, silent: true });
      }
    });

    async function copyLineSummary() {
      const txt = buildLineSummaryText();
      const ok = await copyTextRobustly(txt);
      if (ok) {
        showToast('已複製 LINE 最終飯店懶人包到剪貼簿！');
      } else {
        prompt('請手動複製以下飯店懶人包：', txt);
      }
      dockMenu.hidden = true;
      dockToggle.setAttribute('aria-expanded', 'false');
    }

    document.getElementById('copyLineSummaryBtn').addEventListener('click', copyLineSummary);
    document.getElementById('modalCopyLineBtn').addEventListener('click', copyLineSummary);

    window.addEventListener('resize', () => {
      updateStageMiniIllust(state.activeStage, false);
    });
  }

  // ==================== Boot ====================
  initCloudSyncFromUrl();
  updateCloudStatusUi();
  updateChecklistDockBadge();
  renderVerifiedMeta();
  renderHighlightsStrip();
  renderBudgetSummary();
  renderHotels();
  renderRouteDetailPanel();
  initMap();
  bindEvents();
  requestAnimationFrame(() => updateStageMiniIllust(state.activeStage, false));
  if (state.gasUrl) {
    syncChecklistWithCloud({ push: false, silent: true });
  }
})();

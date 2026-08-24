/* ==========================================================================
   EcoWaste Uganda — Shared client runtime
   Single source of truth for API base URL, KCCA zone data, waste category
   pricing, currency formatting, auth/session helpers, and the toast system.
   Loaded by every page before its own page script.
   ========================================================================== */

const ECOWASTE = (() => {

  // ---- API base: same origin in production, localhost while developing ----
  const API_BASE = (() => {
    const isLocalFile = window.location.protocol === 'file:';
    const isLocalhost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
    if (isLocalFile || isLocalhost) return 'http://localhost:5000/api';
    return `${window.location.origin}/api`;
  })();

  const SOCKET_URL = API_BASE.replace(/\/api\/?$/, '');

  // ---- KCCA Divisions (Kampala Capital City Authority zoning) ----
  const ZONES = {
    'Kampala Central': { color: '#e8a83c', center: [0.3136, 32.5811], var: '--zone-central' },
    'Nakawa':           { color: '#3e6b8a', center: [0.3350, 32.6206], var: '--zone-nakawa' },
    'Kawempe':          { color: '#3f7d45', center: [0.3679, 32.5825], var: '--zone-kawempe' },
    'Makindye':         { color: '#c1440e', center: [0.2854, 32.5950], var: '--zone-makindye' },
    'Rubaga':           { color: '#6b4c7a', center: [0.3050, 32.5500], var: '--zone-rubaga' },
  };
  const ZONE_NAMES = Object.keys(ZONES);

  // ---- Waste categories, priced in UGX, tuned to Kampala collection needs ----
  // "incentive" categories PAY the resident (buy-back) instead of charging.
  const WASTE_CATEGORIES = {
    'General Household Waste': {
      icon: '🗑️', priceUGX: 15000, unit: 'per pickup (up to 20kg)', extraPerKg: 500,
      desc: 'Mixed non-recyclable household refuse, collected weekly on your zone schedule.',
      requiresPermit: false, kind: 'charge'
    },
    'Organic / Market Waste': {
      icon: '🍌', priceUGX: 10000, unit: 'per pickup (up to 30kg)', extraPerKg: 250,
      desc: 'Market offcuts, peels, garden waste — routed to composting partners, not landfill.',
      requiresPermit: false, kind: 'charge'
    },
    'PET Plastics & Recyclables': {
      icon: '♻️', priceUGX: 200, unit: 'paid to you per kg (min 5kg)', extraPerKg: 0,
      desc: 'Clean PET bottles, HDPE and cardboard. We pay a buy-back rate via Mobile Money.',
      requiresPermit: false, kind: 'incentive'
    },
    'E-Waste / Hazardous': {
      icon: '☣️', priceUGX: 45000, unit: 'per pickup', extraPerKg: 1500,
      desc: 'Batteries, electronics, chemicals — handled under NEMA hazardous-waste permit.',
      requiresPermit: true, kind: 'charge'
    },
    'Bulky & Construction Debris': {
      icon: '🧱', priceUGX: 60000, unit: 'per truckload', extraPerKg: 0,
      desc: 'Renovation debris, furniture, large bulky items requiring a flatbed truck.',
      requiresPermit: false, kind: 'charge'
    }
  };

  function formatUGX(amount) {
    const n = Math.round(Number(amount) || 0);
    return 'UGX ' + n.toLocaleString('en-UG');
  }

  function zoneColor(zoneName) { return (ZONES[zoneName] || {}).color || '#8a7d6c'; }

  function zoneChipHTML(zoneName) {
    if (!zoneName) return `<span class="zone-chip muted">No zone</span>`;
    return `<span class="zone-chip"><span class="zone-swatch" style="background:${zoneColor(zoneName)}"></span>${zoneName}</span>`;
  }

  function statusBadgeHTML(status) {
    return `<span class="badge badge-${(status || 'Pending').replace(/\s+/g, '')}">${status || 'Pending'}</span>`;
  }

  // ---- Session / auth ----
  function getToken() { return localStorage.getItem('ew_token'); }
  function getUser() {
    try { return JSON.parse(localStorage.getItem('ew_user')); } catch (e) { return null; }
  }
  function setSession(token, user) {
    localStorage.setItem('ew_token', token);
    localStorage.setItem('ew_user', JSON.stringify(user));
  }
  function clearSession() { localStorage.removeItem('ew_token'); localStorage.removeItem('ew_user'); }

  function requireAuth(allowedRoles) {
    const user = getUser(); const token = getToken();
    if (!token || !user) { window.location.href = 'login.html'; return null; }
    if (allowedRoles && !allowedRoles.includes(user.role)) {
      window.location.href = user.role === 'admin' ? 'admin.html' : user.role === 'driver' ? 'driver.html' : 'home.html';
      return null;
    }
    return user;
  }

  async function api(path, options = {}) {
    const token = getToken();
    const headers = Object.assign(
      { 'Content-Type': 'application/json' },
      token ? { Authorization: `Bearer ${token}` } : {},
      options.headers || {}
    );
    const res = await fetch(`${API_BASE}${path}`, Object.assign({}, options, { headers }));
    let data = null;
    try { data = await res.json(); } catch (e) { /* no body */ }
    if (!res.ok) {
      const err = new Error((data && data.message) || `Request failed (${res.status})`);
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  }

  // ---- Toast system ----
  function ensureToastStack() {
    let stack = document.getElementById('toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toast-stack';
      document.body.appendChild(stack);
    }
    return stack;
  }
  function toast(message, kind = 'info', ms = 3800) {
    const stack = ensureToastStack();
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    const icon = kind === 'ok' ? '✅' : kind === 'err' ? '⚠️' : 'ℹ️';
    el.innerHTML = `<span>${icon}</span><span>${message}</span>`;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .3s ease, transform .3s ease';
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      setTimeout(() => el.remove(), 300);
    }, ms);
  }

  // ---- Mobile money phone-number network detection (MTN vs Airtel UG) ----
  const MTN_PREFIXES = ['77', '78', '76', '39'];
  const AIRTEL_PREFIXES = ['70', '75', '74', '20'];
  function detectMomoNetwork(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    const local = digits.startsWith('256') ? digits.slice(3) : digits.replace(/^0/, '');
    const prefix = local.slice(0, 2);
    if (MTN_PREFIXES.includes(prefix)) return 'MTN Mobile Money';
    if (AIRTEL_PREFIXES.includes(prefix)) return 'Airtel Money';
    return null;
  }
  function normalizeUgPhone(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.startsWith('256')) return `+${digits}`;
    if (digits.startsWith('0')) return `+256${digits.slice(1)}`;
    if (digits.length === 9) return `+256${digits}`;
    return `+${digits}`;
  }

  // ---- Ambient hex-tile background (signature motif), canvas-based ----
  function mountHexBackground(canvasId, opts = {}) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const colors = opts.colors || ['#c1440e', '#e8a83c', '#3f7d45', '#3e6b8a', '#6b4c7a'];
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let w, h, tiles = [];
    const size = opts.size || 46;

    function hexPoints(cx, cy, r) {
      const pts = [];
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 180) * (60 * i - 30);
        pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
      return pts;
    }

    function build() {
      w = canvas.width = canvas.offsetWidth * devicePixelRatio;
      h = canvas.height = canvas.offsetHeight * devicePixelRatio;
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      tiles = [];
      const rw = canvas.offsetWidth, rh = canvas.offsetHeight;
      const vertSpacing = size * 1.5;
      const horizSpacing = Math.sqrt(3) * size;
      let row = 0;
      for (let y = -size; y < rh + size; y += vertSpacing) {
        const offsetX = (row % 2 === 0) ? 0 : horizSpacing / 2;
        for (let x = -size; x < rw + size; x += horizSpacing) {
          if (Math.random() < 0.55) {
            tiles.push({
              x: x + offsetX, y,
              color: colors[Math.floor(Math.random() * colors.length)],
              baseOpacity: 0.02 + Math.random() * 0.05,
              phase: Math.random() * Math.PI * 2,
              speed: 0.2 + Math.random() * 0.3
            });
          }
        }
        row++;
      }
    }

    let t = 0;
    function draw() {
      ctx.clearRect(0, 0, canvas.offsetWidth, canvas.offsetHeight);
      tiles.forEach(tile => {
        const opacity = tile.baseOpacity + Math.sin(t * tile.speed + tile.phase) * 0.03;
        ctx.beginPath();
        const pts = hexPoints(tile.x, tile.y, size * 0.94);
        ctx.moveTo(pts[0][0], pts[0][1]);
        pts.slice(1).forEach(p => ctx.lineTo(p[0], p[1]));
        ctx.closePath();
        ctx.strokeStyle = tile.color;
        ctx.globalAlpha = Math.max(0, opacity) * 2.2;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.globalAlpha = Math.max(0, opacity);
        ctx.fillStyle = tile.color;
        ctx.fill();
      });
      ctx.globalAlpha = 1;
      t += 0.012;
      if (!reduceMotion) requestAnimationFrame(draw);
    }

    build();
    draw();
    window.addEventListener('resize', () => { build(); if (reduceMotion) draw(); });
  }

  return {
    API_BASE, SOCKET_URL, ZONES, ZONE_NAMES, WASTE_CATEGORIES,
    formatUGX, zoneColor, zoneChipHTML, statusBadgeHTML,
    getToken, getUser, setSession, clearSession, requireAuth, api,
    toast, detectMomoNetwork, normalizeUgPhone, mountHexBackground
  };
})();

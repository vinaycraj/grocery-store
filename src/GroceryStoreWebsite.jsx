import { useState, useEffect, useRef, useMemo } from "react";
import {
  Store, ShoppingCart, Package, TrendingUp, Users, LayoutDashboard,
  Plus, Minus, Trash2, Search, LogOut, AlertTriangle, X, Pencil,
  ChevronDown, ChevronRight, KeyRound, Image as ImagePlaceholderIcon, Download, RefreshCw,
  Languages, Lock,
} from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from "recharts";

/* ---------------------------------------------------------------------- */
/*  Helpers                                                                */
/* ---------------------------------------------------------------------- */

const UNITS = ["pcs", "kg", "g", "L", "ml", "pack", "dozen", "box"];
const WEIGHT_UNITS = ["kg", "g"];
const VOLUME_UNITS = ["L", "ml"];
// "Measured" units have a small/big sibling (g<->kg, ml<->L) so quick amounts and
// custom entry can convert between them. Other units (pcs, pack, dozen, box) are
// counted as-is — quick amounts for those are just plain numbers in that unit.
const MEASURED_UNITS = [...WEIGHT_UNITS, ...VOLUME_UNITS];

/** Returns the { small, big } sibling units for a measured base unit, or null. */
function unitPairFor(baseUnit) {
  if (WEIGHT_UNITS.includes(baseUnit)) return { small: "g", big: "kg" };
  if (VOLUME_UNITS.includes(baseUnit)) return { small: "ml", big: "L" };
  return null;
}

function uid() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "id-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function formatMoney(n) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(n || 0);
}

function formatTime(ts) {
  return new Date(ts).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Rounds to 3 decimal places to avoid floating-point drift (e.g. 0.1 + 0.2). */
function round3(n) {
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

/** Formats a quantity for display, trimming floating-point noise and trailing zeros. */
function formatQty(n) {
  const r = round3(n);
  if (Number.isInteger(r)) return String(r);
  return r.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

/** Converts a { value, unit } quick-amount into a quantity expressed in the
 *  product's own base unit, so cart/stock math stays consistent. For measured
 *  units (kg/g, L/ml) this converts between the sibling units; for plain
 *  counted units (pcs, pack, dozen, box) the value is used as-is. */
function toBaseQty(value, presetUnit, baseUnit) {
  const pair = unitPairFor(baseUnit);
  if (!pair) return round3(value);
  const smallAmount = presetUnit === pair.big ? value * 1000 : value;
  const result = baseUnit === pair.big ? smallAmount / 1000 : smallAmount;
  return round3(result);
}

/** Turns a base-unit quantity back into a friendly label \u2014 "250 g" / "1.5 kg" for
 *  measured units, or "6 pcs" for plain counted units. */
function formatWeightLabel(qty, baseUnit) {
  const pair = unitPairFor(baseUnit);
  if (!pair) return `${formatQty(qty)} ${baseUnit}`;
  const smallAmount = baseUnit === pair.big ? qty * 1000 : qty;
  if (smallAmount >= 1000) return `${formatQty(smallAmount / 1000)} ${pair.big}`;
  return `${formatQty(smallAmount)} ${pair.small}`;
}

/** One place to describe a sold/cart item's quantity, whether it's counted or weighed. */
function formatItemQty(qty, unit, isWeight) {
  if (isWeight) return formatWeightLabel(qty, unit || "kg");
  return `${formatQty(qty)} ${unit || ""}`.trim();
}

function describeItem(it) {
  if (it.isWeight) return `${it.name} \u2014 ${formatItemQty(it.qty, it.unit, true)}`;
  return `${it.name} x${formatQty(it.qty)}`;
}

/** Shared range check so Sales and Wastage reports filter the same way. */
function inRangeTs(ts, range, now) {
  const d = new Date(ts);
  if (range === "today") return d.toDateString() === now.toDateString();
  if (range === "week") return (now - d) / 86400000 <= 7;
  if (range === "month") return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  return true;
}

/** Asks Claude to translate a grocery product name into Kannada script. */
async function translateToKannada(englishName) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "claude-sonnet-4-6",
      max_tokens: 60,
      messages: [
        {
          role: "user",
          content:
            "Translate the following grocery product name into Kannada script, the way it would " +
            "commonly be written on a shop shelf label in Karnataka. Reply with ONLY the Kannada " +
            "text \u2014 no romanization, no English, no quotes, no explanation.\n\nProduct name: " +
            englishName,
        },
      ],
    }),
  });
  if (!response.ok) throw new Error("Translation request failed");
  const data = await response.json();
  const textBlock = (data.content || []).find((b) => b.type === "text");
  const result = textBlock ? textBlock.text.trim() : "";
  if (!result) throw new Error("Empty translation");
  return result;
}

/** Reads an image file, downsizes it, and resolves a compressed JPEG data URL
 *  so product photos stay small enough for shared storage. */
function compressImage(file, maxDim = 360, quality = 0.62) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > height && width > maxDim) { height = Math.round((height * maxDim) / width); width = maxDim; }
        else if (height > maxDim) { width = Math.round((width * maxDim) / height); height = maxDim; }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => reject(new Error("Could not read image"));
      img.src = e.target.result;
    };
    reader.onerror = () => reject(new Error("Could not read file"));
    reader.readAsDataURL(file);
  });
}

/* ---------------------------------------------------------------------- */
/*  Styles                                                                 */
/* ---------------------------------------------------------------------- */

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600;9..144,700&family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&family=Noto+Sans+Kannada:wght@400;500;600&display=swap');

.gs-app {
  --gs-bg: #F2F3EC;
  --gs-surface: #FFFFFF;
  --gs-surface-alt: #FBFAF4;
  --gs-ink: #20241F;
  --gs-ink-soft: #61675C;
  --gs-primary: #1F4D3A;
  --gs-primary-dark: #143627;
  --gs-primary-soft: #DCE8DF;
  --gs-accent: #D9A02C;
  --gs-accent-soft: #F5E3B3;
  --gs-danger: #C1442E;
  --gs-danger-soft: #F4D9D2;
  --gs-success: #3F8F5F;
  --gs-success-soft: #DCEEE0;
  --gs-border: #DEDCC9;
  --gs-font-display: 'Fraunces', Georgia, serif;
  --gs-font-body: 'IBM Plex Sans', system-ui, sans-serif;
  --gs-font-mono: 'IBM Plex Mono', 'Courier New', monospace;
  --gs-font-kannada: 'Noto Sans Kannada', 'IBM Plex Sans', sans-serif;

  background: var(--gs-bg);
  color: var(--gs-ink);
  font-family: var(--gs-font-body);
  min-height: 100%;
  width: 100%;
  box-sizing: border-box;
  border-radius: 12px;
  overflow: hidden;
  position: relative;
}
.gs-app *, .gs-app *::before, .gs-app *::after { box-sizing: border-box; }
.gs-app button { font-family: var(--gs-font-body); cursor: pointer; }
.gs-app input, .gs-app select { font-family: var(--gs-font-body); }
.gs-app :focus-visible { outline: 2px solid var(--gs-accent); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  .gs-app * { animation: none !important; transition: none !important; }
}

/* ---------- loading ---------- */
.gs-loading-screen {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  min-height: 480px; gap: 14px; color: var(--gs-ink-soft);
}
.gs-spinner {
  width: 34px; height: 34px; border-radius: 50%;
  border: 3px solid var(--gs-primary-soft); border-top-color: var(--gs-primary);
  animation: gs-spin 0.8s linear infinite;
}
@keyframes gs-spin { to { transform: rotate(360deg); } }

/* ---------- auth ---------- */
.gs-auth-screen {
  min-height: 520px; display: flex; align-items: center; justify-content: center; padding: 32px 16px;
}
.gs-auth-card {
  background: var(--gs-surface); border: 1px solid var(--gs-border); border-radius: 18px;
  padding: 32px 28px; width: 100%; max-width: 440px;
  box-shadow: 0 12px 32px rgba(31,77,58,0.08);
}
.gs-brand {
  display: flex; align-items: center; gap: 8px; color: var(--gs-primary);
  font-family: var(--gs-font-display); font-weight: 600; font-size: 19px; margin-bottom: 18px;
}
.gs-auth-h1 {
  font-family: var(--gs-font-display); font-size: 26px; font-weight: 600; margin: 0 0 6px;
}
.gs-auth-sub { color: var(--gs-ink-soft); font-size: 14px; margin: 0 0 20px; }

.gs-label { display: block; font-size: 12.5px; font-weight: 600; color: var(--gs-ink-soft); margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.03em; }
.gs-input {
  width: 100%; padding: 12px 13px; border-radius: 10px; border: 1.5px solid var(--gs-border);
  background: var(--gs-surface-alt); color: var(--gs-ink); font-size: 15px; margin-bottom: 16px;
}
.gs-input:focus { border-color: var(--gs-primary); background: var(--gs-surface); }

.gs-btn {
  border: none; border-radius: 10px; padding: 12px 18px; font-size: 14.5px; font-weight: 600;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; transition: transform 0.1s ease, opacity 0.15s ease;
}
.gs-btn:active { transform: scale(0.98); }
.gs-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.gs-btn-primary { background: var(--gs-primary); color: #fff; }
.gs-btn-primary:hover:not(:disabled) { background: var(--gs-primary-dark); }
.gs-btn-ghost { background: transparent; color: var(--gs-primary); border: 1.5px solid var(--gs-border); }
.gs-btn-ghost:hover { background: var(--gs-primary-soft); }
.gs-btn-danger { background: var(--gs-danger); color: #fff; }
.gs-btn-block { width: 100%; }

.gs-staff-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 12px; margin-top: 8px; }
.gs-staff-tile {
  background: var(--gs-surface-alt);
  border: 1.5px solid var(--gs-border);
  border-radius: 14px;
  padding: 16px 10px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--gs-ink);
}

.gs-staff-tile:hover {
  border-color: var(--gs-primary);
  background: var(--gs-primary-soft);
}
.gs-staff-avatar {
  width: 42px; height: 42px; border-radius: 50%; background: var(--gs-primary); color: #fff;
  display: flex; align-items: center; justify-content: center; font-family: var(--gs-font-display); font-size: 17px; font-weight: 600;
}
.gs-staff-name { font-weight: 600; font-size: 14px; text-align: center; color: var(--gs-ink);}
.gs-role-tag {
  font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;
  padding: 2px 8px; border-radius: 999px; background: var(--gs-accent-soft); color: #7A5A0E;
}
.gs-role-tag.admin { background: var(--gs-primary-soft); color: var(--gs-primary-dark); }
.gs-topbar .gs-role-tag.admin {
  color: #143627;
  background: #DCE8DF;
}
/* ---------- pin pad ---------- */
.gs-pinpad { display: flex; flex-direction: column; align-items: center; gap: 16px; padding-top: 4px; }
.gs-pinpad-title { font-family: var(--gs-font-display); font-size: 20px; font-weight: 600; }
.gs-pinpad-subtitle { color: var(--gs-ink-soft); font-size: 13.5px; margin-top: -10px; }
.gs-pin-dots { display: flex; gap: 12px; }
.gs-pin-dot { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--gs-border); }
.gs-pin-dot.filled { background: var(--gs-primary); border-color: var(--gs-primary); }
.gs-pin-error .gs-pin-dot { border-color: var(--gs-danger); }
.gs-pinpad-grid { display: grid; grid-template-columns: repeat(3, 64px); gap: 10px; }
.gs-pinpad-key {
  width: 64px; height: 52px; border-radius: 12px; border: 1.5px solid var(--gs-border);
  background: var(--gs-surface-alt); font-size: 18px; font-weight: 600; color: var(--gs-ink);
}
.gs-pinpad-key:hover { background: var(--gs-primary-soft); border-color: var(--gs-primary); }
.gs-pinpad-key-muted { font-size: 12px; color: var(--gs-ink-soft); }

/* ---------- top bar / tabs ---------- */
.gs-topbar {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 14px 20px; background: var(--gs-primary); color: #fff; flex-wrap: wrap;
}
.gs-topbar .gs-brand { color: #fff; margin-bottom: 0; }
.gs-topbar-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.gs-chip-btn {
  display: inline-flex; align-items: center; gap: 5px; background: rgba(255,255,255,0.12);
  color: #fff; border: 1px solid rgba(255,255,255,0.25); border-radius: 999px; padding: 6px 12px; font-size: 13px; font-weight: 500;
}
.gs-chip-btn:hover { background: rgba(255,255,255,0.22); }
.gs-user-pill { display: flex; align-items: center; gap: 6px; font-size: 13.5px; font-weight: 600; background: rgba(255,255,255,0.1); padding: 6px 12px; border-radius: 999px; }
.gs-user-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--gs-accent); }

.gs-tabnav { display: flex; gap: 4px; padding: 10px 16px 0; background: var(--gs-surface); border-bottom: 1px solid var(--gs-border); overflow-x: auto; }
.gs-tab {
  display: flex; align-items: center; gap: 6px; background: transparent; border: none; padding: 10px 14px;
  font-size: 13.5px; font-weight: 600; color: var(--gs-ink-soft); border-bottom: 3px solid transparent; white-space: nowrap;
}
.gs-tab:hover { color: var(--gs-primary); }
.gs-tab.active { color: var(--gs-primary); border-bottom-color: var(--gs-accent); }

/* ---------- page shell ---------- */
.gs-content { background: var(--gs-bg); min-height: 460px; }
.gs-page { padding: 20px; display: flex; flex-direction: column; gap: 18px; }
.gs-page-center { align-items: center; justify-content: center; min-height: 460px; }
.gs-page-title { font-family: var(--gs-font-display); font-size: 20px; font-weight: 600; margin: 0; }

.gs-stat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
.gs-stat-card { background: var(--gs-surface); border: 1px solid var(--gs-border); border-radius: 14px; padding: 16px; display: flex; flex-direction: column; gap: 3px; }
.gs-stat-card-alert { border-color: var(--gs-danger); background: var(--gs-danger-soft); }
.gs-stat-label { font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--gs-ink-soft); }
.gs-stat-value { font-family: var(--gs-font-display); font-size: 25px; font-weight: 600; }
.gs-stat-sub { font-size: 12px; color: var(--gs-ink-soft); }

.gs-panel { background: var(--gs-surface); border: 1px solid var(--gs-border); border-radius: 14px; padding: 18px; }
.gs-panel h2 { font-family: var(--gs-font-display); font-size: 17px; font-weight: 600; margin: 0 0 12px; }
.gs-panel-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; }
.gs-panel-head h2 { margin: 0; }
.gs-empty { color: var(--gs-ink-soft); font-size: 13.5px; padding: 8px 0; }

/* stamp */
.gs-stamp {
  display: inline-flex; align-items: center; font-family: var(--gs-font-mono); font-size: 10.5px; font-weight: 700;
  letter-spacing: 0.06em; padding: 3px 9px; border: 2px solid currentColor; border-radius: 5px;
  transform: rotate(-3deg); text-transform: uppercase;
}
.gs-stamp-primary { color: var(--gs-primary); }
.gs-stamp-danger { color: var(--gs-danger); }
.gs-stamp-success { color: var(--gs-success); }

.gs-lowstock-list { display: flex; flex-direction: column; gap: 2px; margin-bottom: 10px; }
.gs-lowstock-row { display: flex; justify-content: space-between; padding: 9px 0; border-bottom: 1px dashed var(--gs-border); font-size: 14px; }
.gs-lowstock-row:last-child { border-bottom: none; }
.gs-lowstock-name { font-weight: 600; }
.gs-lowstock-qty { color: var(--gs-danger); font-family: var(--gs-font-mono); font-size: 13px; }

/* ---------- toolbar / search ---------- */
.gs-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.gs-search-box { display: flex; align-items: center; gap: 8px; background: var(--gs-surface); border: 1.5px solid var(--gs-border); border-radius: 12px; padding: 12px 14px; color: var(--gs-ink-soft); }
.gs-search-box-inline { flex: 1; min-width: 220px; }
.gs-search-input { border: none; background: transparent; outline: none; flex: 1; font-size: 15px; color: var(--gs-ink); }

/* ---------- sell page ---------- */
.gs-sell-layout { display: grid; grid-template-columns: 1.3fr 1fr; gap: 16px; align-items: start; }
@media (max-width: 760px) { .gs-sell-layout { grid-template-columns: 1fr; } }
.gs-sell-search-col { display: flex; flex-direction: column; gap: 10px; }
.gs-result-list { display: flex; flex-direction: column; gap: 6px; }
.gs-result-row {
  display: flex; align-items: center; justify-content: space-between; background: var(--gs-surface);
  border: 1.5px solid var(--gs-border); border-radius: 12px; padding: 12px 14px; text-align: left;
}
.gs-result-row:hover { border-color: var(--gs-primary); background: var(--gs-primary-soft); }
.gs-result-name { font-weight: 600; font-size: 14.5px; }
.gs-result-sub { font-size: 12px; color: var(--gs-ink-soft); }
.gs-result-price { font-family: var(--gs-font-mono); font-weight: 600; }

.gs-quickgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 10px; }
.gs-quick-tile { background: var(--gs-surface); border: 1.5px solid var(--gs-border); border-radius: 12px; padding: 14px 10px; display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
.gs-quick-tile:hover:not(:disabled) { border-color: var(--gs-primary); background: var(--gs-primary-soft); }
.gs-quick-tile:disabled { opacity: 0.4; }
.gs-quick-name { font-weight: 600; font-size: 13.5px; text-align: left; }
.gs-quick-price { font-family: var(--gs-font-mono); font-size: 13px; color: var(--gs-ink-soft); }

.gs-receipt-card {
  background: var(--gs-surface); border: 1.5px dashed var(--gs-border); border-radius: 14px; padding: 20px;
  font-family: var(--gs-font-mono); display: flex; flex-direction: column; gap: 10px; align-items: center; text-align: center; max-width: 380px; width: 100%;
}
.gs-cart-card { align-items: stretch; text-align: left; }
.gs-cart-title { font-family: var(--gs-font-display); font-size: 17px; font-weight: 600; text-align: left; margin: 0; }
.gs-receipt-total { font-family: var(--gs-font-display); font-size: 32px; margin: 2px 0; }
.gs-receipt-lines { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.gs-receipt-line { display: flex; justify-content: space-between; font-size: 13.5px; border-bottom: 1px dashed var(--gs-border); padding-bottom: 6px; }
.gs-receipt-meta { color: var(--gs-ink-soft); font-size: 12px; }

.gs-cart-row { display: grid; grid-template-columns: 1fr auto auto auto; align-items: center; gap: 8px; padding: 8px 0; border-bottom: 1px dashed var(--gs-border); font-size: 13.5px; }
.gs-cart-row-name { font-weight: 600; }
.gs-cart-row-controls { display: flex; align-items: center; gap: 6px; }
.gs-cart-row-price { font-weight: 600; min-width: 64px; text-align: right; }
.gs-cart-row-remove { background: transparent; border: none; color: var(--gs-ink-soft); padding: 4px; }
.gs-cart-row-remove:hover { color: var(--gs-danger); }
.gs-cart-total-row { display: flex; justify-content: space-between; align-items: baseline; padding-top: 6px; font-weight: 700; }
.gs-cart-total { font-family: var(--gs-font-display); font-size: 22px; }

.gs-stepper-btn { 
  width: 28px; 
  height: 28px; 
  border-radius: 8px; 
  border: 1.5px solid var(--gs-primary); 
  background: var(--gs-primary-soft); 
  display: flex; 
  align-items: center; 
  justify-content: center;
  color: var(--gs-primary-dark);
  font-weight: 700;
}

.gs-stepper-btn:hover { 
  border-color: var(--gs-primary); 
  background: var(--gs-primary); 
  color: #FFFFFF;
}

/* ---------- inventory / staff list ---------- */
.gs-inv-list { display: flex; flex-direction: column; gap: 8px; }
.gs-inv-row { display: flex; align-items: center; gap: 14px; background: var(--gs-surface); border: 1px solid var(--gs-border); border-radius: 12px; padding: 12px 14px; flex-wrap: wrap; }
.gs-inv-main { flex: 1; min-width: 160px; }
.gs-inv-name { font-weight: 600; font-size: 14.5px; display: flex; align-items: center; gap: 8px; }
.gs-inv-sub { font-size: 12px; color: var(--gs-ink-soft); margin-top: 2px; }
.gs-inv-qty { display: flex; align-items: center; gap: 8px; }
.gs-inv-qty-val { font-family: var(--gs-font-mono); font-weight: 600; min-width: 64px; text-align: center; }
.gs-inv-qty-val small { color: var(--gs-ink-soft); font-weight: 400; }
.gs-inv-actions { display: flex; gap: 6px; }
.gs-icon-btn { width: 34px; height: 34px; border-radius: 9px; border: 1.5px solid var(--gs-border); background: var(--gs-surface-alt); display: flex; align-items: center; justify-content: center; color: var(--gs-ink); }
.gs-icon-btn:hover { border-color: var(--gs-primary); color: var(--gs-primary); }
.gs-icon-btn-danger:hover { border-color: var(--gs-danger); color: var(--gs-danger); }

/* ---------- modal ---------- */
.gs-modal-backdrop { position: fixed; inset: 0; background: rgba(20,24,20,0.45); display: flex; align-items: center; justify-content: center; padding: 16px; z-index: 40; }
.gs-modal { background: var(--gs-surface); border-radius: 16px; padding: 22px; width: 100%; max-width: 520px; max-height: 88vh; overflow-y: auto; }
.gs-modal-narrow { max-width: 380px; }
.gs-modal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.gs-modal-head h2 { font-family: var(--gs-font-display); font-size: 19px; margin: 0; }
.gs-modal-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 16px; }
.gs-form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 14px; }
.gs-field { display: flex; flex-direction: column; }
.gs-field-wide { grid-column: 1 / -1; }
@media (max-width: 480px) { .gs-form-grid { grid-template-columns: 1fr; } }

.gs-confirm { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10px; max-width: 360px; }
.gs-confirm p { font-size: 14.5px; margin: 0; }

/* ---------- toast ---------- */
.gs-toast {
  position: absolute; bottom: 18px; left: 50%; transform: translateX(-50%);
  padding: 11px 18px; border-radius: 10px; font-size: 13.5px; font-weight: 600; color: #fff;
  box-shadow: 0 8px 24px rgba(0,0,0,0.18); z-index: 50; max-width: 90%;
}
.gs-toast-info { background: var(--gs-ink); }
.gs-toast-success { background: var(--gs-success); }
.gs-toast-error { background: var(--gs-danger); }

/* ---------- reports ---------- */
.gs-range-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
.gs-range-tab { background: var(--gs-surface); border: 1.5px solid var(--gs-border); border-radius: 999px; padding: 8px 14px; font-size: 13px; font-weight: 600; color: var(--gs-ink-soft); }
.gs-range-tab.active { background: var(--gs-primary); border-color: var(--gs-primary); color: #fff; }

.gs-topsellers { display: flex; flex-direction: column; gap: 2px; }
.gs-topseller-row { display: flex; align-items: center; gap: 12px; padding: 8px 0; border-bottom: 1px dashed var(--gs-border); }
.gs-topseller-row:last-child { border-bottom: none; }
.gs-topseller-rank { font-family: var(--gs-font-display); font-weight: 700; color: var(--gs-accent); width: 20px; }
.gs-topseller-name { flex: 1; font-weight: 600; font-size: 14px; }
.gs-topseller-qty { font-family: var(--gs-font-mono); font-size: 12.5px; color: var(--gs-ink-soft); }

.gs-tx-list { display: flex; flex-direction: column; gap: 6px; }
.gs-tx-row-wrap { border: 1px solid var(--gs-border); border-radius: 10px; overflow: hidden; }
.gs-tx-row { width: 100%; display: flex; align-items: center; gap: 10px; padding: 10px 12px; background: var(--gs-surface); font-size: 13px; }
.gs-tx-time { color: var(--gs-ink-soft); min-width: 92px; text-align: left; }
.gs-tx-staff { font-weight: 600; flex: 1; text-align: left; }
.gs-tx-items { color: var(--gs-ink-soft); }
.gs-tx-total { font-family: var(--gs-font-mono); font-weight: 700; }
.gs-tx-detail { background: var(--gs-surface-alt); padding: 10px 14px; display: flex; flex-direction: column; gap: 4px; }

/* ---------- photos ---------- */
.gs-photo-picker { display: flex; align-items: center; gap: 14px; }
.gs-photo-box {
  width: 84px; height: 84px; border-radius: 14px; border: 1.5px dashed var(--gs-border);
  background: var(--gs-surface-alt); display: flex; align-items: center; justify-content: center;
  overflow: hidden; position: relative; flex-shrink: 0; color: var(--gs-ink-soft); padding: 0;
}
.gs-photo-box:hover { border-color: var(--gs-primary); color: var(--gs-primary); }
.gs-photo-box img { width: 100%; height: 100%; object-fit: cover; }
.gs-photo-remove {
  position: absolute; top: 3px; right: 3px; width: 20px; height: 20px; border-radius: 50%;
  background: rgba(20,24,20,0.65); color: #fff; display: flex; align-items: center; justify-content: center; border: none;
}
.gs-photo-hint { font-size: 12.5px; color: var(--gs-ink-soft); max-width: 220px; }

.gs-inv-thumb {
  width: 44px; height: 44px; border-radius: 10px; overflow: hidden; flex-shrink: 0;
  background: var(--gs-surface-alt); border: 1px solid var(--gs-border);
  display: flex; align-items: center; justify-content: center; color: var(--gs-ink-soft);
}
.gs-inv-thumb img { width: 100%; height: 100%; object-fit: cover; }

.gs-quick-thumb {
  width: 100%; height: 60px; border-radius: 8px; overflow: hidden; background: var(--gs-surface-alt);
  display: flex; align-items: center; justify-content: center; color: var(--gs-ink-soft); margin-bottom: 2px;
}
.gs-quick-thumb img { width: 100%; height: 100%; object-fit: cover; }

.gs-result-thumb {
  width: 40px; height: 40px; border-radius: 9px; overflow: hidden; background: var(--gs-surface-alt);
  border: 1px solid var(--gs-border); display: flex; align-items: center; justify-content: center;
  color: var(--gs-ink-soft); flex-shrink: 0;
}
.gs-result-thumb img { width: 100%; height: 100%; object-fit: cover; }
.gs-result-main { display: flex; align-items: center; gap: 10px; }

/* ---------- kannada name ---------- */
.gs-input-with-action { position: relative; }
.gs-input-with-action .gs-input { padding-right: 42px; font-family: var(--gs-font-kannada); }
.gs-translate-btn {
  position: absolute; right: 6px; top: 50%; transform: translateY(-50%);
  width: 28px; height: 28px; border-radius: 8px; border: none; background: var(--gs-primary-soft);
  color: var(--gs-primary); display: flex; align-items: center; justify-content: center;
}
.gs-translate-btn:hover { background: var(--gs-primary); color: #fff; }
.gs-translate-btn:disabled { opacity: 0.5; }
.gs-translate-spin { animation: gs-spin 0.8s linear infinite; }
.gs-kannada-text { font-family: var(--gs-font-kannada); }
.gs-quick-kannada { font-size: 12px; color: var(--gs-ink-soft); margin-top: -4px; }
.gs-inv-kannada { font-family: var(--gs-font-kannada); color: var(--gs-ink-soft); font-weight: 400; }

/* ---------- weight quick-amounts ---------- */
.gs-chip-removable {
  display: inline-flex; align-items: center; gap: 6px; background: var(--gs-accent-soft); color: #7A5A0E;
  border-radius: 999px; padding: 5px 6px 5px 12px; font-size: 12.5px; font-weight: 600; font-family: var(--gs-font-mono);
}
.gs-chip-removable button {
  background: rgba(0,0,0,0.08); border: none; width: 18px; height: 18px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center; color: inherit;
}
.gs-chip-removable button:hover { background: rgba(0,0,0,0.2); }
.gs-inline-form-row { display: flex; gap: 8px; }
.gs-inline-form-row .gs-input { margin-bottom: 0; }
.gs-price-unit { font-size: 11px; color: var(--gs-ink-soft); font-weight: 500; }
.gs-weight-chip {
  background: var(--gs-primary-soft); color: var(--gs-primary-dark); border: none; border-radius: 10px;
  padding: 12px 8px; font-family: var(--gs-font-mono); font-weight: 700; font-size: 14px; text-align: center;
}
.gs-weight-chip:hover { background: var(--gs-primary); color: #fff; }
.gs-weight-chip-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: 8px; }

.gs-input-locked {
  display: flex; align-items: center; gap: 6px; color: var(--gs-ink-soft);
  background: var(--gs-surface-alt); cursor: not-allowed; font-size: 13.5px;
}

/* TEXT VISIBILITY FIX */
.gs-app .gs-content,
.gs-app .gs-page,
.gs-app .gs-panel,
.gs-app .gs-stat-card,
.gs-app .gs-inv-row,
.gs-app .gs-result-row,
.gs-app .gs-quick-tile,
.gs-app .gs-receipt-card,
.gs-app .gs-cart-card,
.gs-app .gs-tx-row,
.gs-app .gs-tx-detail,
.gs-app .gs-modal {
  color: var(--gs-ink);
}

.gs-app h1,
.gs-app h2,
.gs-app h3,
.gs-app h4,
.gs-app strong,
.gs-app b {
  color: var(--gs-ink);
}

.gs-app .gs-empty,
.gs-app .gs-stat-label,
.gs-app .gs-stat-sub,
.gs-app .gs-result-sub,
.gs-app .gs-quick-price,
.gs-app .gs-receipt-meta,
.gs-app .gs-inv-sub,
.gs-app .gs-price-unit,
.gs-app .gs-tx-time,
.gs-app .gs-tx-items,
.gs-app .gs-topseller-qty,
.gs-app .gs-photo-hint,
.gs-app .gs-quick-kannada,
.gs-app .gs-inv-kannada {
  color: #4B514A;
}

.gs-app input,
.gs-app select,
.gs-app textarea {
  color: var(--gs-ink);
}

.gs-app input::placeholder,
.gs-app textarea::placeholder {
  color: #6B7068;
  opacity: 1;
}

/* Keep dark-background elements white */
.gs-app .gs-topbar,
.gs-app .gs-topbar *,
.gs-app .gs-btn-primary,
.gs-app .gs-btn-danger,
.gs-app .gs-staff-avatar,
.gs-app .gs-toast,
.gs-app .gs-photo-remove {
  color: #FFFFFF;
}
`;

/* ---------------------------------------------------------------------- */
/*  Small shared components                                               */
/* ---------------------------------------------------------------------- */

function Stamp({ text, tone = "primary" }) {
  return <span className={`gs-stamp gs-stamp-${tone}`}>{text}</span>;
}

function ToastView({ toast }) {
  if (!toast) return null;
  return <div className={`gs-toast gs-toast-${toast.tone}`}>{toast.msg}</div>;
}

function ConfirmDialog({ confirm, onCancel }) {
  if (!confirm) return null;
  return (
    <div className="gs-modal-backdrop" onClick={onCancel}>
      <div className="gs-modal gs-confirm" onClick={(e) => e.stopPropagation()}>
        <AlertTriangle size={26} color="var(--gs-danger)" />
        <p>{confirm.message}</p>
        <div className="gs-modal-actions">
          <button className="gs-btn gs-btn-ghost" onClick={onCancel}>Cancel</button>
          <button
            className="gs-btn gs-btn-danger"
            onClick={() => { confirm.onConfirm(); onCancel(); }}
          >
            Yes, continue
          </button>
        </div>
      </div>
    </div>
  );
}

function PinPad({ length = 4, title, subtitle, error, onComplete, onCancel }) {
  const [pin, setPin] = useState("");
  const press = (d) => {
    if (pin.length >= length) return;
    const next = pin + d;
    setPin(next);
    if (next.length === length) onComplete(next);
  };
  const backspace = () => setPin((p) => p.slice(0, -1));
  return (
    <div className="gs-pinpad">
      {title ? <div className="gs-pinpad-title">{title}</div> : null}
      {subtitle ? <div className="gs-pinpad-subtitle">{subtitle}</div> : null}
      <div className={`gs-pin-dots ${error ? "gs-pin-error" : ""}`}>
        {Array.from({ length }).map((_, i) => (
          <span key={i} className={`gs-pin-dot ${i < pin.length ? "filled" : ""}`} />
        ))}
      </div>
      <div className="gs-pinpad-grid">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} className="gs-pinpad-key" onClick={() => press(d)}>{d}</button>
        ))}
        <button className="gs-pinpad-key gs-pinpad-key-muted" onClick={onCancel}>Cancel</button>
        <button className="gs-pinpad-key" onClick={() => press("0")}>0</button>
        <button className="gs-pinpad-key gs-pinpad-key-muted" onClick={backspace}>⌫</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Auth screens                                                          */
/* ---------------------------------------------------------------------- */

function SetupAdmin({ onCreate, showToast }) {
  const [step, setStep] = useState("name");
  const [name, setName] = useState("");
  const [pin1, setPin1] = useState("");
  const [attempt, setAttempt] = useState(0);

  if (step === "name") {
    return (
      <div className="gs-auth-screen">
        <div className="gs-auth-card">
          <div className="gs-brand"><Store size={26} /> <span>Grocery Ledger</span></div>
          <h1 className="gs-auth-h1">Let's set up your shop</h1>
          <p className="gs-auth-sub">First, create the owner account. You can add staff logins afterwards.</p>
          <label className="gs-label">Your name</label>
          <input
            className="gs-input" value={name} autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) setStep("pin1"); }}
            placeholder="e.g. Ramesh"
          />
          <button className="gs-btn gs-btn-primary gs-btn-block" disabled={!name.trim()} onClick={() => setStep("pin1")}>
            Continue
          </button>
        </div>
      </div>
    );
  }

  if (step === "pin1") {
    return (
      <div className="gs-auth-screen">
        <div className="gs-auth-card">
          <div className="gs-brand"><Store size={26} /> <span>Grocery Ledger</span></div>
          <PinPad
            key={attempt}
            title="Create a 4-digit PIN"
            subtitle={`This is how ${name} will log in`}
            onComplete={(p) => { setPin1(p); setStep("pin2"); }}
            onCancel={() => setStep("name")}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="gs-auth-screen">
      <div className="gs-auth-card">
        <div className="gs-brand"><Store size={26} /> <span>Grocery Ledger</span></div>
        <PinPad
          key={"confirm" + attempt}
          title="Confirm your PIN"
          subtitle="Enter it once more"
          onComplete={(p) => {
            if (p === pin1) {
              onCreate(name.trim(), pin1);
            } else {
              showToast("PINs did not match — let's try again", "error");
              setPin1("");
              setAttempt((a) => a + 1);
              setStep("pin1");
            }
          }}
          onCancel={() => { setStep("pin1"); setAttempt((a) => a + 1); }}
        />
      </div>
    </div>
  );
}

function LoginScreen({ staff, onLogin, showToast }) {
  const [selected, setSelected] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const active = staff.filter((s) => s.active !== false);

  if (!selected) {
    return (
      <div className="gs-auth-screen">
        <div className="gs-auth-card">
          <div className="gs-brand"><Store size={26} /> <span>Grocery Ledger</span></div>
          <h1 className="gs-auth-h1">Who's working the counter?</h1>
          <p className="gs-auth-sub">Tap your name to log in.</p>
          <div className="gs-staff-grid">
            {active.map((s) => (
              <button key={s.id} className="gs-staff-tile" onClick={() => setSelected(s)}>
                <span className="gs-staff-avatar">{s.name.trim().charAt(0).toUpperCase()}</span>
                <span className="gs-staff-name">{s.name}</span>
                <span className={`gs-role-tag ${s.role}`}>{s.role}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="gs-auth-screen">
      <div className="gs-auth-card">
        <div className="gs-brand"><Store size={26} /> <span>Grocery Ledger</span></div>
        <PinPad
          key={attempt}
          title={`Hi ${selected.name}`}
          subtitle="Enter your PIN"
          onComplete={(p) => {
            if (p === selected.pin) onLogin(selected);
            else { showToast("Incorrect PIN", "error"); setAttempt((a) => a + 1); }
          }}
          onCancel={() => setSelected(null)}
        />
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Layout                                                                 */
/* ---------------------------------------------------------------------- */

const TABS = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "sell", label: "Sell", icon: ShoppingCart },
  { id: "stock", label: "Stock", icon: RefreshCw },
  { id: "inventory", label: "Inventory", icon: Package },
  { id: "reports", label: "Reports", icon: TrendingUp },
  { id: "staff", label: "Staff", icon: Users, adminOnly: true },
];

function TopBar({ user, onLogout, onChangePin }) {
  return (
    <div className="gs-topbar">
      <div className="gs-brand"><Store size={22} /> <span>Grocery Ledger</span></div>
      <div className="gs-topbar-right">
        <button className="gs-chip-btn" onClick={onChangePin}><KeyRound size={14} /> PIN</button>
        <div className="gs-user-pill"><span className="gs-user-dot" />{user.name} <span className={`gs-role-tag ${user.role}`}>{user.role}</span></div>
        <button className="gs-chip-btn" onClick={onLogout}><LogOut size={14} /> Log out</button>
      </div>
    </div>
  );
}

function TabNav({ active, setActive, isAdmin }) {
  return (
    <div className="gs-tabnav">
      {TABS.filter((t) => !t.adminOnly || isAdmin).map((t) => {
        const Icon = t.icon;
        return (
          <button key={t.id} className={`gs-tab ${active === t.id ? "active" : ""}`} onClick={() => setActive(t.id)}>
            <Icon size={17} /> <span>{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Dashboard                                                              */
/* ---------------------------------------------------------------------- */

function Dashboard({ products, sales, stockLog, setActiveTab }) {
  const today = new Date().toDateString();
  const todaysSales = sales.filter((s) => new Date(s.ts).toDateString() === today);
  const todayRevenue = todaysSales.reduce((sum, s) => sum + s.total, 0);
  const totalValue = products.reduce((sum, p) => sum + p.price * p.qty, 0);
  const lowStock = products.filter((p) => p.qty <= (p.lowStock ?? 5));
  const waste30 = stockLog.filter((l) => l.type === "waste" && Date.now() - l.ts <= 30 * 86400000);
  const wasteValue30 = waste30.reduce((sum, w) => sum + (w.value || 0), 0);

  return (
    <div className="gs-page">
      <div className="gs-stat-grid">
        <div className="gs-stat-card">
          <span className="gs-stat-label">Today's sales</span>
          <span className="gs-stat-value">{formatMoney(todayRevenue)}</span>
          <span className="gs-stat-sub">{todaysSales.length} transaction{todaysSales.length === 1 ? "" : "s"}</span>
        </div>
        <div className="gs-stat-card">
          <span className="gs-stat-label">Products tracked</span>
          <span className="gs-stat-value">{products.length}</span>
          <span className="gs-stat-sub">across your shelves</span>
        </div>
        <div className="gs-stat-card">
          <span className="gs-stat-label">Inventory value</span>
          <span className="gs-stat-value">{formatMoney(totalValue)}</span>
          <span className="gs-stat-sub">at current stock</span>
        </div>
        <div className={`gs-stat-card ${lowStock.length ? "gs-stat-card-alert" : ""}`}>
          <span className="gs-stat-label">Low stock</span>
          <span className="gs-stat-value">{lowStock.length}</span>
          <span className="gs-stat-sub">need reordering</span>
        </div>
        <div className={`gs-stat-card ${wasteValue30 > 0 ? "gs-stat-card-alert" : ""}`}>
          <span className="gs-stat-label">Waste (30 days)</span>
          <span className="gs-stat-value">{formatMoney(wasteValue30)}</span>
          <span className="gs-stat-sub">{waste30.length} entr{waste30.length === 1 ? "y" : "ies"}</span>
        </div>
      </div>

      <div className="gs-panel">
        <div className="gs-panel-head">
          <h2>Reorder soon</h2>
          {lowStock.length > 0 && <Stamp text="Low stock" tone="danger" />}
        </div>
        {lowStock.length === 0 ? (
          <p className="gs-empty">Everything's well stocked. Nothing needs reordering right now.</p>
        ) : (
          <div className="gs-lowstock-list">
            {lowStock.slice(0, 8).map((p) => (
              <div key={p.id} className="gs-lowstock-row">
                <span className="gs-lowstock-name">{p.name}</span>
                <span className="gs-lowstock-qty">{formatQty(p.qty)} {p.unit} left</span>
              </div>
            ))}
          </div>
        )}
        {lowStock.length > 0 && (
          <button className="gs-btn gs-btn-ghost" onClick={() => setActiveTab("inventory")}>
            Go to inventory <ChevronRight size={15} />
          </button>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Weight picker (grams/kg quick-add, used by Sell)                       */
/* ---------------------------------------------------------------------- */

function WeightPickerModal({ product, onAdd, onClose }) {
  const pair = unitPairFor(product.unit);
  const [customValue, setCustomValue] = useState("");
  const [customUnit, setCustomUnit] = useState(pair ? pair.small : product.unit);
  const presets = product.quickAmounts || [];

  const addPreset = (preset) => {
    const qty = toBaseQty(preset.value, preset.unit, product.unit);
    onAdd(product, qty);
    onClose();
  };

  const addCustom = () => {
    const v = Number(customValue);
    if (!v || v <= 0) return;
    const qty = toBaseQty(v, pair ? customUnit : product.unit, product.unit);
    onAdd(product, qty);
    onClose();
  };

  return (
    <div className="gs-modal-backdrop" onClick={onClose}>
      <div className="gs-modal gs-modal-narrow" onClick={(e) => e.stopPropagation()}>
        <div className="gs-modal-head">
          <h2>{product.name}</h2>
          <button className="gs-icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <p className="gs-empty" style={{ marginTop: -8 }}>
          {formatQty(product.qty)} {product.unit} in stock · {formatMoney(product.price)}/{product.unit}
        </p>

        {presets.length > 0 && (
          <>
            <label className="gs-label">Quick amounts</label>
            <div className="gs-weight-chip-grid" style={{ marginBottom: 16 }}>
              {presets.map((pr, i) => (
                <button key={i} className="gs-weight-chip" onClick={() => addPreset(pr)}>{pr.value} {pr.unit}</button>
              ))}
            </div>
          </>
        )}

        <label className="gs-label">Custom amount</label>
        <div className="gs-inline-form-row" style={{ marginBottom: 14 }}>
          <input
            className="gs-input" type="number" min="0" autoFocus={presets.length === 0}
            value={customValue} onChange={(e) => setCustomValue(e.target.value)}
            placeholder="Amount" onKeyDown={(e) => { if (e.key === "Enter") addCustom(); }}
          />
          {pair ? (
            <select className="gs-input" style={{ maxWidth: 100 }} value={customUnit} onChange={(e) => setCustomUnit(e.target.value)}>
              <option value={pair.small}>{pair.small === "g" ? "grams" : "ml"}</option>
              <option value={pair.big}>{pair.big}</option>
            </select>
          ) : (
            <span className="gs-inv-qty-val" style={{ minWidth: "auto", padding: "0 12px" }}>{product.unit}</span>
          )}
        </div>
        <button className="gs-btn gs-btn-primary gs-btn-block" disabled={!customValue} onClick={addCustom}>Add to cart</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Sell                                                                   */
/* ---------------------------------------------------------------------- */

function Sell({ products, onCheckout, showToast }) {
  const [query, setQuery] = useState("");
  const [cart, setCart] = useState([]);
  const [receipt, setReceipt] = useState(null);
  const inputRef = useRef(null);

  useEffect(() => { inputRef.current?.focus(); }, [receipt]);

  const results = useMemo(() => {
    if (!query.trim()) return [];
    const q = query.trim().toLowerCase();
    return products.filter(
      (p) => p.name.toLowerCase().includes(q) || (p.code || "").toLowerCase().includes(q)
    ).slice(0, 8);
  }, [query, products]);

  const [weightPickerProduct, setWeightPickerProduct] = useState(null);

  const addToCartQty = (p, qty) => {
    if (!qty || qty <= 0) return;
    setCart((prev) => {
      const existing = prev.find((c) => c.productId === p.id);
      const nextQty = round3((existing ? existing.qty : 0) + qty);
      if (nextQty > p.qty) { showToast(`Only ${formatQty(p.qty)} ${p.unit} of ${p.name} left`, "error"); return prev; }
      if (existing) {
        return prev.map((c) => (c.productId === p.id ? { ...c, qty: nextQty } : c));
      }
      return [...prev, {
        productId: p.id, name: p.name, code: p.code, price: p.price, unit: p.unit,
        qty: nextQty, available: p.qty, isWeight: MEASURED_UNITS.includes(p.unit),
      }];
    });
    setQuery("");
  };

  const handleTapProduct = (p) => {
    if (p.qty <= 0) { showToast(`${p.name} is out of stock`, "error"); return; }
    const hasPresets = p.quickAmounts && p.quickAmounts.length > 0;
    if (MEASURED_UNITS.includes(p.unit) || hasPresets) {
      setWeightPickerProduct(p);
    } else {
      addToCartQty(p, 1);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key !== "Enter") return;
    const q = query.trim().toLowerCase();
    if (!q) return;
    const exact = products.find((p) => p.code && p.code.toLowerCase() === q);
    if (exact) { handleTapProduct(exact); return; }
    if (results.length === 1) handleTapProduct(results[0]);
  };

  const changeQty = (productId, delta) => {
    setCart((prev) => prev.map((c) => {
      if (c.productId !== productId) return c;
      const next = round3(c.qty + delta);
      if (next <= 0) return c;
      if (next > c.available) { showToast(`Only ${formatQty(c.available)} ${c.unit} left`, "error"); return c; }
      return { ...c, qty: next };
    }));
  };

  const removeFromCart = (productId) => setCart((prev) => prev.filter((c) => c.productId !== productId));
  const total = cart.reduce((sum, c) => sum + c.price * c.qty, 0);

  const handleCheckout = () => {
    if (cart.length === 0) return;
    const sale = onCheckout(cart);
    if (sale) { setReceipt(sale); setCart([]); }
  };

  if (receipt) {
    return (
      <div className="gs-page gs-page-center">
        <div className="gs-receipt-card">
          <Stamp text="Sale complete" tone="success" />
          <h2 className="gs-receipt-total">{formatMoney(receipt.total)}</h2>
          <div className="gs-receipt-lines">
            {receipt.items.map((it, i) => (
              <div key={i} className="gs-receipt-line">
                <span>{describeItem(it)}</span>
                <span>{formatMoney(it.subtotal)}</span>
              </div>
            ))}
          </div>
          <div className="gs-receipt-meta">Sold by {receipt.staffName} · {formatTime(receipt.ts)}</div>
          <button className="gs-btn gs-btn-primary gs-btn-block" onClick={() => setReceipt(null)}>New sale</button>
        </div>
      </div>
    );
  }

  return (
    <div className="gs-page gs-sell-layout">
      <div className="gs-sell-search-col">
        <div className="gs-search-box">
          <Search size={18} />
          <input
            ref={inputRef} className="gs-search-input"
            placeholder="Type a product name or scan a code, then press Enter"
            value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={handleKeyDown}
          />
        </div>
        {query.trim() ? (
          results.length === 0 ? (
            <p className="gs-empty">No matching products.</p>
          ) : (
            <div className="gs-result-list">
              {results.map((p) => (
                <button key={p.id} className="gs-result-row" onClick={() => handleTapProduct(p)}>
                  <div className="gs-result-main">
                    <span className="gs-result-thumb">{p.photo ? <img src={p.photo} alt="" /> : <Package size={16} />}</span>
                    <div>
                      <div className="gs-result-name">{p.name} {p.kannadaName && <span className="gs-kannada-text">· {p.kannadaName}</span>}</div>
                      <div className="gs-result-sub">{p.code || "no code"} · {formatQty(p.qty)} {p.unit} in stock</div>
                    </div>
                  </div>
                  <div className="gs-result-price">
                    {formatMoney(p.price)}
                    {MEASURED_UNITS.includes(p.unit) && <span className="gs-price-unit">/{p.unit}</span>}
                  </div>
                </button>
              ))}
            </div>
          )
        ) : (
          <div className="gs-quickgrid">
            {products.slice(0, 12).map((p) => (
              <button key={p.id} className="gs-quick-tile" disabled={p.qty <= 0} onClick={() => handleTapProduct(p)}>
                <span className="gs-quick-thumb">{p.photo ? <img src={p.photo} alt="" /> : <Package size={20} />}</span>
                <span className="gs-quick-name">{p.name}</span>
                {p.kannadaName && <span className="gs-kannada-text gs-quick-kannada">{p.kannadaName}</span>}
                <span className="gs-quick-price">
                  {formatMoney(p.price)}
                  {MEASURED_UNITS.includes(p.unit) && <span className="gs-price-unit">/{p.unit}</span>}
                </span>
              </button>
            ))}
            {products.length === 0 && <p className="gs-empty">No products yet. Add some in the Inventory tab first.</p>}
          </div>
        )}
      </div>

      <div className="gs-cart-col">
        <div className="gs-receipt-card gs-cart-card">
          <h2 className="gs-cart-title">Current sale</h2>
          {cart.length === 0 ? (
            <p className="gs-empty">Cart is empty. Add products from the left.</p>
          ) : (
            <div className="gs-receipt-lines">
              {cart.map((c) => (
                <div key={c.productId} className="gs-cart-row">
                  <div className="gs-cart-row-name">{c.name}</div>
                  {c.isWeight ? (
                    <div className="gs-cart-row-controls">{formatItemQty(c.qty, c.unit, true)}</div>
                  ) : (
                    <div className="gs-cart-row-controls">
                      <button className="gs-stepper-btn" onClick={() => changeQty(c.productId, -1)}><Minus size={13} /></button>
                      <span>{formatQty(c.qty)}</span>
                      <button className="gs-stepper-btn" onClick={() => changeQty(c.productId, 1)}><Plus size={13} /></button>
                    </div>
                  )}
                  <div className="gs-cart-row-price">{formatMoney(c.price * c.qty)}</div>
                  <button className="gs-cart-row-remove" onClick={() => removeFromCart(c.productId)}><X size={14} /></button>
                </div>
              ))}
            </div>
          )}
          <div className="gs-cart-total-row">
            <span>Total</span>
            <span className="gs-cart-total">{formatMoney(total)}</span>
          </div>
          <button className="gs-btn gs-btn-primary gs-btn-block" disabled={cart.length === 0} onClick={handleCheckout}>
            Complete sale
          </button>
        </div>
      </div>

      {weightPickerProduct && (
        <WeightPickerModal
          product={weightPickerProduct}
          onAdd={(p, qty) => addToCartQty(p, qty)}
          onClose={() => setWeightPickerProduct(null)}
        />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Stock (Refill + Waste)                                                 */
/* ---------------------------------------------------------------------- */

const WASTE_REASONS = ["Expired", "Spoiled", "Damaged", "Other"];

function StockPage({ products, stockLog, onRefill, onWaste, showToast, preselectId, onConsumePreselect }) {
  const [mode, setMode] = useState("refill");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(null);
  const [qty, setQty] = useState("");
  const [note, setNote] = useState("");
  const [newCost, setNewCost] = useState("");
  const [reason, setReason] = useState("Expired");

  const reset = () => { setQty(""); setNote(""); setNewCost(""); setReason("Expired"); };

  const selectProduct = (p) => { setSelected(p); setQuery(""); reset(); };
  const clearSelection = () => { setSelected(null); reset(); };

  useEffect(() => {
    if (!preselectId) return;
    const p = products.find((x) => x.id === preselectId);
    if (p) { setMode("refill"); selectProduct(p); }
    onConsumePreselect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselectId]);

  const results = useMemo(() => {
    if (!query.trim()) return [];
    const q = query.trim().toLowerCase();
    return products.filter(
      (p) => p.name.toLowerCase().includes(q) || (p.code || "").toLowerCase().includes(q)
    ).slice(0, 8);
  }, [query, products]);

  const recent = useMemo(() => [...stockLog].sort((a, b) => b.ts - a.ts).slice(0, 8), [stockLog]);

  const submitRefill = () => {
    const amount = Number(qty);
    if (!amount || amount <= 0) { showToast("Enter a quantity to add", "error"); return; }
    onRefill({
      productId: selected.id, name: selected.name, unit: selected.unit, qty: amount,
      note: note.trim(), newCost: newCost === "" ? null : Number(newCost),
    });
    showToast(`Added ${amount} ${selected.unit} to ${selected.name}`, "success");
    clearSelection();
  };

  const submitWaste = () => {
    const amount = Number(qty);
    if (!amount || amount <= 0) { showToast("Enter a quantity", "error"); return; }
    if (amount > selected.qty) { showToast(`Only ${selected.qty} ${selected.unit} in stock`, "error"); return; }
    onWaste({
      productId: selected.id, name: selected.name, unit: selected.unit, qty: amount,
      reason, note: note.trim(),
    });
    showToast(`Logged ${amount} ${selected.unit} of ${selected.name} as waste`, "info");
    clearSelection();
  };

  return (
    <div className="gs-page">
      <div className="gs-range-tabs">
        <button className={`gs-range-tab ${mode === "refill" ? "active" : ""}`} onClick={() => { setMode("refill"); clearSelection(); }}>
          <Plus size={14} /> Refill stock
        </button>
        <button className={`gs-range-tab ${mode === "waste" ? "active" : ""}`} onClick={() => { setMode("waste"); clearSelection(); }}>
          <Trash2 size={14} /> Log waste
        </button>
      </div>

      {!selected ? (
        <div className="gs-panel">
          <h2>{mode === "refill" ? "Which product are you restocking?" : "Which product was wasted or damaged?"}</h2>
          <div className="gs-search-box">
            <Search size={16} />
            <input
              className="gs-search-input" autoFocus value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name or code"
            />
          </div>
          {query.trim() && (
            results.length === 0 ? (
              <p className="gs-empty">No matching products.</p>
            ) : (
              <div className="gs-result-list" style={{ marginTop: 10 }}>
                {results.map((p) => (
                  <button key={p.id} className="gs-result-row" onClick={() => selectProduct(p)}>
                    <div className="gs-result-main">
                      <span className="gs-result-thumb">{p.photo ? <img src={p.photo} alt="" /> : <Package size={16} />}</span>
                      <div>
                        <div className="gs-result-name">{p.name}</div>
                        <div className="gs-result-sub">{p.qty} {p.unit} currently in stock</div>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )
          )}
        </div>
      ) : (
        <div className="gs-panel">
          <div className="gs-panel-head">
            <h2>{selected.name}</h2>
            <button className="gs-btn gs-btn-ghost" onClick={clearSelection}>Change product</button>
          </div>
          <p className="gs-empty" style={{ marginTop: -8 }}>{selected.qty} {selected.unit} currently in stock</p>

          <div className="gs-field" style={{ marginBottom: 14 }}>
            <label className="gs-label">{mode === "refill" ? "Quantity to add*" : "Quantity wasted*"}</label>
            <input className="gs-input" type="number" min="0" autoFocus value={qty} onChange={(e) => setQty(e.target.value)} placeholder="0" />
          </div>

          {mode === "refill" ? (
            <>
              <div className="gs-field" style={{ marginBottom: 14 }}>
                <label className="gs-label">New cost price (optional)</label>
                <input className="gs-input" type="number" min="0" step="0.01" value={newCost} onChange={(e) => setNewCost(e.target.value)} placeholder="Leave blank to keep current" />
              </div>
              <div className="gs-field" style={{ marginBottom: 14 }}>
                <label className="gs-label">Note (optional)</label>
                <input className="gs-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. supplier name" />
              </div>
              <button className="gs-btn gs-btn-primary gs-btn-block" onClick={submitRefill}>Add to stock</button>
            </>
          ) : (
            <>
              <div className="gs-field" style={{ marginBottom: 14 }}>
                <label className="gs-label">Reason</label>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {WASTE_REASONS.map((r) => (
                    <button key={r} className={`gs-range-tab ${reason === r ? "active" : ""}`} onClick={() => setReason(r)}>{r}</button>
                  ))}
                </div>
              </div>
              <div className="gs-field" style={{ marginBottom: 14 }}>
                <label className="gs-label">Note (optional)</label>
                <input className="gs-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Any extra detail" />
              </div>
              <button className="gs-btn gs-btn-danger gs-btn-block" onClick={submitWaste}>Log waste</button>
            </>
          )}
        </div>
      )}

      <div className="gs-panel">
        <h2>Recent activity</h2>
        {recent.length === 0 ? (
          <p className="gs-empty">Refills and waste you log will show up here.</p>
        ) : (
          <div className="gs-lowstock-list">
            {recent.map((l) => (
              <div key={l.id} className="gs-lowstock-row">
                <span className="gs-lowstock-name">
                  {l.name}
                  {l.type === "waste" && <span style={{ marginLeft: 6 }}><Stamp text={l.reason} tone="danger" /></span>}
                  {l.type === "price_change" && <span style={{ marginLeft: 6 }}><Stamp text="Price changed" tone="primary" /></span>}
                </span>
                {l.type === "price_change" ? (
                  <span className="gs-lowstock-qty" style={{ color: "var(--gs-ink-soft)" }}>
                    {formatMoney(l.oldPrice)} {"\u2192"} {formatMoney(l.newPrice)} · by {l.staffName} · {formatTime(l.ts)}
                  </span>
                ) : (
                  <span className="gs-lowstock-qty" style={{ color: l.type === "refill" ? "var(--gs-success)" : "var(--gs-danger)" }}>
                    {l.type === "refill" ? "+" : "-"}{l.qty} {l.unit} · {formatTime(l.ts)}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Inventory                                                              */
/* ---------------------------------------------------------------------- */

function ProductModal({ product, categories, onClose, onSave, showToast, isAdmin }) {
  const isNew = !product.id;
  const [form, setForm] = useState({
    id: product.id || uid(),
    name: product.name || "",
    code: product.code || "",
    category: product.category || "",
    unit: product.unit || "pcs",
    price: product.price ?? "",
    cost: product.cost ?? "",
    qty: product.qty ?? "",
    lowStock: product.lowStock ?? 5,
  });
  const [photo, setPhoto] = useState(product.photo || null);
  const [compressing, setCompressing] = useState(false);
  const [kannadaName, setKannadaName] = useState(product.kannadaName || "");
  const [kannadaTouched, setKannadaTouched] = useState(!!product.kannadaName);
  const [translating, setTranslating] = useState(false);
  const [quickAmounts, setQuickAmounts] = useState(product.quickAmounts || []);
  const [newAmtValue, setNewAmtValue] = useState("");
  const [newAmtUnit, setNewAmtUnit] = useState(() => unitPairFor(product.unit || "pcs")?.small || product.unit || "pcs");
  const fileInputRef = useRef(null);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const canSave = form.name.trim() && form.price !== "" && form.qty !== "";
  const unitPair = unitPairFor(form.unit);

  // Keep the quick-amount unit selector sensible when the shopkeeper switches
  // the product's base unit (e.g. from kg to pcs).
  useEffect(() => {
    setNewAmtUnit(unitPair ? unitPair.small : form.unit);
  }, [form.unit]); // eslint-disable-line react-hooks/exhaustive-deps

  const addQuickAmount = () => {
    const v = Number(newAmtValue);
    if (!v || v <= 0) return;
    const unit = unitPair ? newAmtUnit : form.unit;
    setQuickAmounts((qs) => [...qs, { value: v, unit }]);
    setNewAmtValue("");
  };
  const removeQuickAmount = (i) => setQuickAmounts((qs) => qs.filter((_, idx) => idx !== i));

  const handlePhotoChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setCompressing(true);
    try {
      const dataUrl = await compressImage(file);
      setPhoto(dataUrl);
    } catch {
      showToast("Could not read that photo. Try a different one.", "error");
    } finally {
      setCompressing(false);
    }
  };

  const runTranslate = async () => {
    if (!form.name.trim()) return;
    setTranslating(true);
    try {
      const result = await translateToKannada(form.name.trim());
      setKannadaName(result);
    } catch {
      showToast("Couldn't auto-translate right now \u2014 you can type it in manually.", "error");
    } finally {
      setTranslating(false);
    }
  };

  // Auto-translate once, when the shopkeeper moves on from the English name
  // and hasn't typed a Kannada name themselves.
  const handleNameBlur = () => {
    if (form.name.trim() && !kannadaName.trim() && !kannadaTouched) runTranslate();
  };

  const submit = () => {
    if (!canSave) return;
    onSave({
      ...form,
      photo,
      kannadaName: kannadaName.trim(),
      quickAmounts,
      name: form.name.trim(),
      code: form.code.trim() || (form.name.trim().slice(0, 3).toUpperCase() + Math.floor(Math.random() * 900 + 100)),
      price: Number(form.price),
      cost: form.cost === "" ? null : Number(form.cost),
      qty: Number(form.qty),
      lowStock: Number(form.lowStock) || 5,
      updatedAt: Date.now(),
    });
  };

  return (
    <div className="gs-modal-backdrop" onClick={onClose}>
      <div className="gs-modal" onClick={(e) => e.stopPropagation()}>
        <div className="gs-modal-head">
          <h2>{isNew ? "Add product" : "Edit product"}</h2>
          <button className="gs-icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="gs-form-grid">
          <div className="gs-field gs-field-wide gs-photo-picker">
            <button type="button" className="gs-photo-box" onClick={() => fileInputRef.current?.click()}>
              {photo ? <img src={photo} alt="" /> : <ImagePlaceholderIcon size={24} />}
              {photo && (
                <span
                  className="gs-photo-remove"
                  onClick={(e) => { e.stopPropagation(); setPhoto(null); }}
                >
                  <X size={12} />
                </span>
              )}
            </button>
            <input ref={fileInputRef} type="file" accept="image/*" style={{ display: "none" }} onChange={handlePhotoChange} />
            <div>
              <div className="gs-label">Photo</div>
              <div className="gs-photo-hint">
                {compressing ? "Processing photo…" : "Tap the box to add a photo from your camera or gallery."}
              </div>
            </div>
          </div>
          <div className="gs-field gs-field-wide">
            <label className="gs-label">Product name*</label>
            <input
              className="gs-input" value={form.name} autoFocus
              onChange={(e) => set("name", e.target.value)}
              onBlur={handleNameBlur}
              placeholder="e.g. Tomato"
            />
          </div>
          <div className="gs-field gs-field-wide">
            <label className="gs-label">Kannada name (optional)</label>
            <div className="gs-input-with-action">
              <input
                className="gs-input"
                value={kannadaName}
                onChange={(e) => { setKannadaName(e.target.value); setKannadaTouched(true); }}
                placeholder="ಉದಾ. ಟೊಮೇಟೊ"
              />
              <button
                type="button" className="gs-translate-btn" title="Auto-translate from the product name"
                disabled={!form.name.trim() || translating} onClick={runTranslate}
              >
                <Languages size={14} className={translating ? "gs-translate-spin" : ""} />
              </button>
            </div>
            <div className="gs-photo-hint">
              {translating ? "Translating\u2026" : "Filled in automatically \u2014 tap the icon to redo it, or type your own."}
            </div>
          </div>
          <div className="gs-field">
            <label className="gs-label">Code / barcode</label>
            <input className="gs-input" value={form.code} onChange={(e) => set("code", e.target.value)} placeholder="Leave blank to auto-generate" />
          </div>
          <div className="gs-field">
            <label className="gs-label">Category</label>
            <input className="gs-input" list="gs-category-list" value={form.category} onChange={(e) => set("category", e.target.value)} placeholder="e.g. Vegetables" />
            <datalist id="gs-category-list">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </div>
          <div className="gs-field">
            <label className="gs-label">Unit</label>
            <select className="gs-input" value={form.unit} onChange={(e) => set("unit", e.target.value)}>
              {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </div>
          <div className="gs-field gs-field-wide">
            <label className="gs-label">Quick sell amounts (optional)</label>
            <div className="gs-photo-hint" style={{ marginBottom: 8 }}>
              Add the amounts this item is usually sold in {"\u2014"} e.g. dal in 250g/500g, jeera in 10g/15g, or eggs in 6s and 12s. They'll show up as one-tap buttons in Sell.
            </div>
            {quickAmounts.length > 0 && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                {quickAmounts.map((qa, i) => (
                  <span key={i} className="gs-chip-removable">
                    {qa.value} {qa.unit}
                    <button type="button" onClick={() => removeQuickAmount(i)}><X size={11} /></button>
                  </span>
                ))}
              </div>
            )}
            <div className="gs-inline-form-row">
              <input
                className="gs-input" type="number" min="0" value={newAmtValue}
                onChange={(e) => setNewAmtValue(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addQuickAmount(); } }}
                placeholder={unitPair ? "e.g. 250" : "e.g. 6"}
              />
              {unitPair ? (
                <select className="gs-input" style={{ maxWidth: 100 }} value={newAmtUnit} onChange={(e) => setNewAmtUnit(e.target.value)}>
                  <option value={unitPair.small}>{unitPair.small === "g" ? "grams" : "ml"}</option>
                  <option value={unitPair.big}>{unitPair.big}</option>
                </select>
              ) : (
                <span className="gs-inv-qty-val" style={{ minWidth: "auto", padding: "0 12px" }}>{form.unit}</span>
              )}
              <button type="button" className="gs-btn gs-btn-ghost" onClick={addQuickAmount}><Plus size={14} /> Add</button>
            </div>
          </div>
          <div className="gs-field">
            <label className="gs-label">Selling price*</label>
            {isNew || isAdmin ? (
              <input className="gs-input" type="number" min="0" step="0.01" value={form.price} onChange={(e) => set("price", e.target.value)} placeholder="0.00" />
            ) : (
              <div className="gs-input gs-input-locked"><Lock size={13} /> Admin only</div>
            )}
          </div>
          <div className="gs-field">
            <label className="gs-label">Cost price</label>
            <input className="gs-input" type="number" min="0" step="0.01" value={form.cost} onChange={(e) => set("cost", e.target.value)} placeholder="optional" />
          </div>
          <div className="gs-field">
            <label className="gs-label">{isNew ? "Opening quantity*" : "Quantity*"}</label>
            <input className="gs-input" type="number" min="0" value={form.qty} onChange={(e) => set("qty", e.target.value)} placeholder="0" />
          </div>
          <div className="gs-field">
            <label className="gs-label">Low stock alert below</label>
            <input className="gs-input" type="number" min="0" value={form.lowStock} onChange={(e) => set("lowStock", e.target.value)} placeholder="5" />
          </div>
        </div>
        <div className="gs-modal-actions">
          <button className="gs-btn gs-btn-ghost" onClick={onClose}>Cancel</button>
          <button className="gs-btn gs-btn-primary" disabled={!canSave} onClick={submit}>{isNew ? "Add product" : "Save changes"}</button>
        </div>
      </div>
    </div>
  );
}

function Inventory({ products, onSave, onDelete, askConfirm, showToast, onQuickRefill, isAdmin }) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(null);
  const categories = useMemo(() => Array.from(new Set(products.map((p) => p.category).filter(Boolean))), [products]);

  const filtered = useMemo(() => {
    if (!query.trim()) return products;
    const q = query.trim().toLowerCase();
    return products.filter(
      (p) => p.name.toLowerCase().includes(q) || (p.code || "").toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q)
    );
  }, [products, query]);

  const adjustQty = (p, delta) => onSave({ ...p, qty: Math.max(0, round3(p.qty + delta)) });

  return (
    <div className="gs-page">
      <div className="gs-toolbar">
        <div className="gs-search-box gs-search-box-inline">
          <Search size={16} />
          <input className="gs-search-input" placeholder="Search products, codes, categories" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <button className="gs-btn gs-btn-primary" onClick={() => setEditing({})}><Plus size={16} /> Add product</button>
      </div>

      {filtered.length === 0 ? (
        <p className="gs-empty">
          {products.length === 0
            ? "Your shelves are empty. Add your first product to start tracking stock."
            : "No products match your search."}
        </p>
      ) : (
        <div className="gs-inv-list">
          {filtered.map((p) => {
            const low = p.qty <= (p.lowStock ?? 5);
            return (
              <div key={p.id} className="gs-inv-row">
                <div className="gs-inv-thumb">
                  {p.photo ? <img src={p.photo} alt="" /> : <Package size={18} />}
                </div>
                <div className="gs-inv-main">
                  <div className="gs-inv-name">
                    {p.name} {p.kannadaName && <span className="gs-inv-kannada">· {p.kannadaName}</span>} {low && <Stamp text="Low" tone="danger" />}
                  </div>
                  <div className="gs-inv-sub">{p.category || "Uncategorized"} · {p.code || "no code"} · {formatMoney(p.price)} / {p.unit}</div>
                </div>
                <div className="gs-inv-qty">
                  <button className="gs-stepper-btn" onClick={() => adjustQty(p, -1)}><Minus size={13} /></button>
                  <span className="gs-inv-qty-val">{formatQty(p.qty)} <small>{p.unit}</small></span>
                  <button className="gs-stepper-btn" onClick={() => adjustQty(p, 1)}><Plus size={13} /></button>
                </div>
                <div className="gs-inv-actions">
                  <button className="gs-icon-btn" title="Refill stock" onClick={() => onQuickRefill(p)}><RefreshCw size={15} /></button>
                  <button className="gs-icon-btn" onClick={() => setEditing(p)}><Pencil size={15} /></button>
                  <button className="gs-icon-btn gs-icon-btn-danger" onClick={() => askConfirm(`Remove ${p.name} from inventory?`, () => onDelete(p.id))}>
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing !== null && (
        <ProductModal
          product={editing}
          categories={categories}
          showToast={showToast}
          isAdmin={isAdmin}
          onClose={() => setEditing(null)}
          onSave={(data) => { onSave(data); setEditing(null); }}
        />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Reports                                                                */
/* ---------------------------------------------------------------------- */

function Reports({ sales, stockLog }) {
  const [range, setRange] = useState("today");
  const [expanded, setExpanded] = useState(null);
  const now = new Date();

  const filtered = useMemo(() => sales.filter((s) => inRangeTs(s.ts, range, now)), [sales, range]);

  const revenue = filtered.reduce((s, x) => s + x.total, 0);

  const chartData = useMemo(() => {
    const map = {};
    filtered.forEach((s) => {
      const key = new Date(s.ts).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
      map[key] = (map[key] || 0) + s.total;
    });
    return Object.entries(map).map(([date, total]) => ({ date, total }));
  }, [filtered]);

  const topProducts = useMemo(() => {
    const map = {};
    filtered.forEach((s) => s.items.forEach((it) => {
      if (!map[it.name]) map[it.name] = { qty: 0, unit: it.unit || "pcs", isWeight: !!it.isWeight };
      map[it.name].qty += it.qty;
    }));
    return Object.entries(map).sort((a, b) => b[1].qty - a[1].qty).slice(0, 5);
  }, [filtered]);

  const wasteInRange = useMemo(
    () => stockLog.filter((l) => l.type === "waste" && inRangeTs(l.ts, range, now)),
    [stockLog, range]
  );
  const wasteValue = wasteInRange.reduce((s, w) => s + (w.value || 0), 0);
  const wasteUnits = wasteInRange.reduce((s, w) => s + w.qty, 0);
  const wasteByReason = useMemo(() => {
    const map = {};
    wasteInRange.forEach((w) => { map[w.reason] = (map[w.reason] || 0) + (w.value || 0); });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [wasteInRange]);

  const exportWasteCsv = () => {
    if (wasteInRange.length === 0) return;
    const header = ["Date", "Time", "Product", "Quantity", "Unit", "Reason", "Value", "Staff", "Note"];
    const rows = wasteInRange.map((w) => {
      const d = new Date(w.ts);
      return [
        d.toLocaleDateString("en-IN"),
        d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
        w.name, w.qty, w.unit, w.reason, (w.value || 0).toFixed(2), w.staffName, w.note || "",
      ];
    });
    const csv = [header, ...rows]
      .map((row) => row.map((field) => `"${String(field).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `waste-report-${range}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const priceChangesInRange = useMemo(
    () => stockLog.filter((l) => l.type === "price_change" && inRangeTs(l.ts, range, now)),
    [stockLog, range]
  );

  const exportRateCsv = () => {
    if (priceChangesInRange.length === 0) return;
    const header = ["Date", "Time", "Product", "Old price", "New price", "Changed by"];
    const rows = priceChangesInRange.map((r) => {
      const d = new Date(r.ts);
      return [
        d.toLocaleDateString("en-IN"),
        d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
        r.name,
        r.oldPrice.toFixed(2),
        r.newPrice.toFixed(2),
        r.staffName,
      ];
    });
    const csv = [header, ...rows]
      .map((row) => row.map((field) => `"${String(field).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rate-changes-${range}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const exportCsv = () => {
    if (filtered.length === 0) return;
    const header = ["Date", "Time", "Staff", "Items", "Total"];
    const rows = filtered.map((s) => {
      const d = new Date(s.ts);
      const itemsText = s.items.map((it) => describeItem(it)).join("; ");
      return [
        d.toLocaleDateString("en-IN"),
        d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
        s.staffName,
        itemsText,
        s.total.toFixed(2),
      ];
    });
    const csv = [header, ...rows]
      .map((row) => row.map((field) => `"${String(field).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sales-report-${range}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="gs-page">
      <div className="gs-toolbar">
        <div className="gs-range-tabs">
          {[["today", "Today"], ["week", "7 days"], ["month", "This month"], ["all", "All time"]].map(([id, label]) => (
            <button key={id} className={`gs-range-tab ${range === id ? "active" : ""}`} onClick={() => setRange(id)}>{label}</button>
          ))}
        </div>
        <button className="gs-btn gs-btn-ghost" disabled={filtered.length === 0} onClick={exportCsv}>
          <Download size={15} /> Export CSV
        </button>
      </div>

      <div className="gs-stat-grid">
        <div className="gs-stat-card">
          <span className="gs-stat-label">Revenue</span>
          <span className="gs-stat-value">{formatMoney(revenue)}</span>
          <span className="gs-stat-sub">{filtered.length} sale{filtered.length === 1 ? "" : "s"}</span>
        </div>
        <div className="gs-stat-card">
          <span className="gs-stat-label">Avg. sale</span>
          <span className="gs-stat-value">{formatMoney(filtered.length ? revenue / filtered.length : 0)}</span>
          <span className="gs-stat-sub">per transaction</span>
        </div>
      </div>

      {chartData.length > 0 && (
        <div className="gs-panel">
          <h2>Revenue over time</h2>
          <div style={{ width: "100%", height: 240 }}>
            <ResponsiveContainer>
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--gs-border)" />
                <XAxis dataKey="date" stroke="var(--gs-ink-soft)" fontSize={12} />
                <YAxis stroke="var(--gs-ink-soft)" fontSize={12} />
                <Tooltip formatter={(v) => formatMoney(v)} contentStyle={{ fontFamily: "var(--gs-font-body)", borderRadius: 8, border: "1px solid var(--gs-border)" }} />
                <Bar dataKey="total" fill="var(--gs-primary)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {topProducts.length > 0 && (
        <div className="gs-panel">
          <h2>Top sellers</h2>
          <div className="gs-topsellers">
            {topProducts.map(([name, info], i) => (
              <div key={name} className="gs-topseller-row">
                <span className="gs-topseller-rank">{i + 1}</span>
                <span className="gs-topseller-name">{name}</span>
                <span className="gs-topseller-qty">{formatItemQty(info.qty, info.unit, info.isWeight)} sold</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="gs-panel">
        <div className="gs-panel-head">
          <h2>Wastage</h2>
          <button className="gs-btn gs-btn-ghost" disabled={wasteInRange.length === 0} onClick={exportWasteCsv}>
            <Download size={14} /> Export CSV
          </button>
        </div>
        {wasteInRange.length === 0 ? (
          <p className="gs-empty">No wastage logged in this range. Log spoiled or damaged stock from the Stock tab.</p>
        ) : (
          <>
            <div className="gs-stat-grid" style={{ marginBottom: 14 }}>
              <div className="gs-stat-card gs-stat-card-alert">
                <span className="gs-stat-label">Value lost</span>
                <span className="gs-stat-value">{formatMoney(wasteValue)}</span>
                <span className="gs-stat-sub">{wasteInRange.length} entr{wasteInRange.length === 1 ? "y" : "ies"}</span>
              </div>
              <div className="gs-stat-card">
                <span className="gs-stat-label">Units wasted</span>
                <span className="gs-stat-value">{wasteUnits}</span>
                <span className="gs-stat-sub">across all products</span>
              </div>
            </div>
            <div className="gs-topsellers" style={{ marginBottom: 14 }}>
              {wasteByReason.map(([reasonName, value]) => (
                <div key={reasonName} className="gs-topseller-row">
                  <span className="gs-topseller-name">{reasonName}</span>
                  <span className="gs-topseller-qty">{formatMoney(value)}</span>
                </div>
              ))}
            </div>
            <div className="gs-tx-list">
              {[...wasteInRange].reverse().slice(0, 25).map((w) => (
                <div key={w.id} className="gs-tx-row-wrap">
                  <div className="gs-tx-row" style={{ cursor: "default" }}>
                    <span className="gs-tx-time">{formatTime(w.ts)}</span>
                    <span className="gs-tx-staff">{w.name}</span>
                    <span className="gs-tx-items">{w.qty} {w.unit} · {w.reason}</span>
                    <span className="gs-tx-total">{formatMoney(w.value || 0)}</span>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="gs-panel">
        <div className="gs-panel-head">
          <h2>Price changes</h2>
          <button className="gs-btn gs-btn-ghost" disabled={priceChangesInRange.length === 0} onClick={exportRateCsv}>
            <Download size={14} /> Export CSV
          </button>
        </div>
        {priceChangesInRange.length === 0 ? (
          <p className="gs-empty">No selling price changes logged in this range.</p>
        ) : (
          <div className="gs-tx-list">
            {[...priceChangesInRange].reverse().slice(0, 25).map((r) => (
              <div key={r.id} className="gs-tx-row-wrap">
                <div className="gs-tx-row" style={{ cursor: "default" }}>
                  <span className="gs-tx-time">{formatTime(r.ts)}</span>
                  <span className="gs-tx-staff">{r.name}</span>
                  <span className="gs-tx-items">by {r.staffName}</span>
                  <span className="gs-tx-total">
                    {formatMoney(r.oldPrice)} {"\u2192"} {formatMoney(r.newPrice)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="gs-panel">
        <h2>Transactions</h2>
        {filtered.length === 0 ? (
          <p className="gs-empty">No sales yet in this range. They'll show up here as soon as a sale is made.</p>
        ) : (
          <div className="gs-tx-list">
            {[...filtered].reverse().map((s) => (
              <div key={s.id} className="gs-tx-row-wrap">
                <button className="gs-tx-row" onClick={() => setExpanded(expanded === s.id ? null : s.id)}>
                  {expanded === s.id ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                  <span className="gs-tx-time">{formatTime(s.ts)}</span>
                  <span className="gs-tx-staff">{s.staffName}</span>
                  <span className="gs-tx-items">{s.items.length} item{s.items.length === 1 ? "" : "s"}</span>
                  <span className="gs-tx-total">{formatMoney(s.total)}</span>
                </button>
                {expanded === s.id && (
                  <div className="gs-tx-detail">
                    {s.items.map((it, i) => (
                      <div key={i} className="gs-receipt-line">
                        <span>{describeItem(it)}</span>
                        <span>{formatMoney(it.subtotal)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  Staff                                                                  */
/* ---------------------------------------------------------------------- */

function StaffModal({ staffMember, onClose, onSave }) {
  const isNew = !staffMember.id;
  const [name, setName] = useState(staffMember.name || "");
  const [role, setRole] = useState(staffMember.role || "staff");
  const [pin, setPin] = useState("");
  const [showPinPad, setShowPinPad] = useState(isNew);

  const canSave = name.trim() && (isNew ? pin.length === 4 : true);

  const submit = () => {
    if (!canSave) return;
    onSave({
      id: staffMember.id || uid(),
      name: name.trim(),
      role,
      pin: pin.length === 4 ? pin : staffMember.pin,
      active: true,
    });
  };

  return (
    <div className="gs-modal-backdrop" onClick={onClose}>
      <div className="gs-modal" onClick={(e) => e.stopPropagation()}>
        <div className="gs-modal-head">
          <h2>{isNew ? "Add staff" : "Edit staff"}</h2>
          <button className="gs-icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="gs-form-grid">
          <div className="gs-field gs-field-wide">
            <label className="gs-label">Name*</label>
            <input className="gs-input" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="gs-field gs-field-wide">
            <label className="gs-label">Role</label>
            <select className="gs-input" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="staff">Staff</option>
              <option value="admin">Admin</option>
            </select>
          </div>
          <div className="gs-field gs-field-wide">
            <label className="gs-label">{isNew ? "4-digit PIN*" : "PIN"}</label>
            {!showPinPad ? (
              <button className="gs-btn gs-btn-ghost" onClick={() => setShowPinPad(true)}><KeyRound size={14} /> Set a new PIN</button>
            ) : (
              <PinPad length={4} onComplete={(p) => setPin(p)} onCancel={() => (isNew ? null : setShowPinPad(false))} />
            )}
            {pin && <div className="gs-empty">New PIN set ✓</div>}
          </div>
        </div>
        <div className="gs-modal-actions">
          <button className="gs-btn gs-btn-ghost" onClick={onClose}>Cancel</button>
          <button className="gs-btn gs-btn-primary" disabled={!canSave} onClick={submit}>Save</button>
        </div>
      </div>
    </div>
  );
}

function StaffPage({ staff, onSave, onDeactivate, askConfirm }) {
  const [editing, setEditing] = useState(null);
  const active = staff.filter((s) => s.active !== false);
  const inactive = staff.filter((s) => s.active === false);

  return (
    <div className="gs-page">
      <div className="gs-toolbar">
        <h2 className="gs-page-title">Staff accounts</h2>
        <button className="gs-btn gs-btn-primary" onClick={() => setEditing({})}><Plus size={16} /> Add staff</button>
      </div>
      <div className="gs-inv-list">
        {active.map((s) => (
          <div key={s.id} className="gs-inv-row">
            <div className="gs-inv-main">
              <div className="gs-inv-name">{s.name} <span className={`gs-role-tag ${s.role}`}>{s.role}</span></div>
              <div className="gs-inv-sub">PIN set · active</div>
            </div>
            <div className="gs-inv-actions">
              <button className="gs-icon-btn" onClick={() => setEditing(s)}><Pencil size={15} /></button>
              <button className="gs-icon-btn gs-icon-btn-danger" onClick={() => askConfirm(`Remove ${s.name}'s access?`, () => onDeactivate(s.id))}>
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        ))}
      </div>
      {inactive.length > 0 && (
        <p className="gs-empty">{inactive.length} removed staff account{inactive.length === 1 ? "" : "s"} (kept for sales history).</p>
      )}
      {editing !== null && (
        <StaffModal staffMember={editing} onClose={() => setEditing(null)} onSave={(d) => { onSave(d); setEditing(null); }} />
      )}
    </div>
  );
}

function ChangePinModal({ user, onClose, onSave, showToast }) {
  const [stage, setStage] = useState("old");
  const [attempt, setAttempt] = useState(0);
  return (
    <div className="gs-modal-backdrop" onClick={onClose}>
      <div className="gs-modal gs-modal-narrow" onClick={(e) => e.stopPropagation()}>
        <div className="gs-modal-head">
          <h2>Change PIN</h2>
          <button className="gs-icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        {stage === "old" ? (
          <PinPad
            key={"old" + attempt}
            title="Enter your current PIN"
            onComplete={(p) => {
              if (p === user.pin) setStage("new");
              else { showToast("Incorrect PIN", "error"); setAttempt((a) => a + 1); }
            }}
            onCancel={onClose}
          />
        ) : (
          <PinPad
            key={"new" + attempt}
            title="Enter a new 4-digit PIN"
            onComplete={(p) => { onSave(p); onClose(); showToast("PIN updated", "success"); }}
            onCancel={onClose}
          />
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/*  App                                                                    */
/* ---------------------------------------------------------------------- */

export default function App() {
  const [loading, setLoading] = useState(true);
  const [staff, setStaff] = useState([]);
  const [products, setProducts] = useState([]);
  const [sales, setSales] = useState([]);
  const [stockLog, setStockLog] = useState([]);
  const [currentUser, setCurrentUser] = useState(null);
  const [activeTab, setActiveTab] = useState("dashboard");
  const [stockPreselectId, setStockPreselectId] = useState(null);
  const [toast, setToast] = useState(null);
  const [confirmState, setConfirmState] = useState(null);
  const [showPinModal, setShowPinModal] = useState(false);
  const toastTimer = useRef(null);

  const showToast = (msg, tone = "info") => {
    setToast({ msg, tone });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  };
  const askConfirm = (message, onConfirm) => setConfirmState({ message, onConfirm });

  const parseVal = (r) => {
    if (r && r.status === "fulfilled" && r.value && typeof r.value.value === "string") {
      try { return JSON.parse(r.value.value); } catch { return []; }
    }
    return [];
  };

  const loadAll = async () => {
    const results = await Promise.allSettled([
      window.storage.get("gs-staff", true),
      window.storage.get("gs-products", true),
      window.storage.get("gs-sales", true),
      window.storage.get("gs-stock-log", true),
    ]);
    setStaff(parseVal(results[0]));
    setProducts(parseVal(results[1]));
    setSales(parseVal(results[2]));
    setStockLog(parseVal(results[3]));
    setLoading(false);
  };

  useEffect(() => { loadAll(); }, []);

  useEffect(() => {
    if (!currentUser) return;
    const iv = setInterval(loadAll, 25000);
    return () => clearInterval(iv);
  }, [currentUser]);

  const persist = async (key, data, setter) => {
    setter(data);
    try {
      const ok = await window.storage.set(key, JSON.stringify(data), true);
      if (!ok) showToast("Could not save changes", "error");
    } catch (e) {
      showToast("Could not save changes. Check your connection.", "error");
    }
  };

  const createAdmin = (name, pin) => {
    const admin = { id: uid(), name, pin, role: "admin", active: true };
    persist("gs-staff", [admin], setStaff);
    setCurrentUser(admin);
  };
  const login = (s) => { setCurrentUser(s); setActiveTab("dashboard"); };
  const logout = () => { setCurrentUser(null); setActiveTab("dashboard"); };
  const saveStaffMember = (s) => {
    const exists = staff.some((x) => x.id === s.id);
    const next = exists ? staff.map((x) => (x.id === s.id ? s : x)) : [...staff, s];
    persist("gs-staff", next, setStaff);
    showToast(exists ? "Staff updated" : "Staff added", "success");
  };
  const deactivateStaff = (id) => {
    const next = staff.map((x) => (x.id === id ? { ...x, active: false } : x));
    persist("gs-staff", next, setStaff);
    showToast("Staff access removed", "info");
  };
  const changeOwnPin = (newPin) => {
    const next = staff.map((x) => (x.id === currentUser.id ? { ...x, pin: newPin } : x));
    persist("gs-staff", next, setStaff);
    setCurrentUser((u) => ({ ...u, pin: newPin }));
  };

  const saveProduct = (p) => {
    const existing = products.find((x) => x.id === p.id);
    const next = existing ? products.map((x) => (x.id === p.id ? p : x)) : [...products, p];
    persist("gs-products", next, setProducts);
    if (existing && existing.price !== p.price) {
      const entry = {
        id: uid(), ts: Date.now(), type: "price_change",
        staffId: currentUser.id, staffName: currentUser.name,
        productId: p.id, name: p.name, oldPrice: existing.price, newPrice: p.price,
      };
      persist("gs-stock-log", [...stockLog, entry], setStockLog);
    }
    showToast(existing ? "Product updated" : "Product added", "success");
  };
  const deleteProduct = (id) => {
    const next = products.filter((x) => x.id !== id);
    persist("gs-products", next, setProducts);
    showToast("Product removed", "info");
  };

  const checkout = (cartItems) => {
    for (const c of cartItems) {
      const prod = products.find((p) => p.id === c.productId);
      if (!prod || prod.qty < c.qty) { showToast(`Not enough stock for ${c.name}`, "error"); return null; }
    }
    const nextProducts = products.map((p) => {
      const c = cartItems.find((ci) => ci.productId === p.id);
      return c ? { ...p, qty: round3(p.qty - c.qty) } : p;
    });
    const sale = {
      id: uid(),
      ts: Date.now(),
      staffId: currentUser.id,
      staffName: currentUser.name,
      items: cartItems.map((c) => ({
        productId: c.productId, name: c.name, qty: c.qty, unit: c.unit, isWeight: !!c.isWeight,
        price: c.price, subtotal: round3(c.price * c.qty),
      })),
      total: round3(cartItems.reduce((s, c) => s + c.price * c.qty, 0)),
    };
    const nextSales = [...sales, sale];
    persist("gs-products", nextProducts, setProducts);
    persist("gs-sales", nextSales, setSales);
    showToast("Sale recorded", "success");
    return sale;
  };

  const refillProduct = ({ productId, name, unit, qty, note, newCost }) => {
    const prod = products.find((p) => p.id === productId);
    if (!prod) return;
    const nextProducts = products.map((p) =>
      p.id === productId
        ? { ...p, qty: round3(p.qty + qty), cost: newCost !== null && newCost !== undefined && !Number.isNaN(newCost) ? newCost : p.cost }
        : p
    );
    const entry = {
      id: uid(), ts: Date.now(), type: "refill",
      staffId: currentUser.id, staffName: currentUser.name,
      productId, name, unit, qty, note: note || "",
    };
    persist("gs-products", nextProducts, setProducts);
    persist("gs-stock-log", [...stockLog, entry], setStockLog);
  };

  const logWaste = ({ productId, name, unit, qty, reason, note }) => {
    const prod = products.find((p) => p.id === productId);
    if (!prod) return;
    const unitValue = prod.cost ?? prod.price ?? 0;
    const nextProducts = products.map((p) => (p.id === productId ? { ...p, qty: Math.max(0, round3(p.qty - qty)) } : p));
    const entry = {
      id: uid(), ts: Date.now(), type: "waste",
      staffId: currentUser.id, staffName: currentUser.name,
      productId, name, unit, qty, reason, note: note || "",
      value: round3(unitValue * qty),
    };
    persist("gs-products", nextProducts, setProducts);
    persist("gs-stock-log", [...stockLog, entry], setStockLog);
  };

  const goToRefill = (product) => { setStockPreselectId(product.id); setActiveTab("stock"); };

  const isAdmin = currentUser?.role === "admin";

  let body;
  if (loading) {
    body = <div className="gs-loading-screen"><div className="gs-spinner" /><p>Opening the ledger…</p></div>;
  } else if (staff.length === 0) {
    body = <SetupAdmin onCreate={createAdmin} showToast={showToast} />;
  } else if (!currentUser) {
    body = <LoginScreen staff={staff} onLogin={login} showToast={showToast} />;
  } else {
    body = (
      <>
        <TopBar user={currentUser} onLogout={logout} onChangePin={() => setShowPinModal(true)} />
        <TabNav active={activeTab} setActive={setActiveTab} isAdmin={isAdmin} />
        <div className="gs-content">
          {activeTab === "dashboard" && <Dashboard products={products} sales={sales} stockLog={stockLog} setActiveTab={setActiveTab} />}
          {activeTab === "sell" && <Sell products={products} onCheckout={checkout} showToast={showToast} />}
          {activeTab === "stock" && (
            <StockPage
              products={products}
              stockLog={stockLog}
              onRefill={refillProduct}
              onWaste={logWaste}
              showToast={showToast}
              preselectId={stockPreselectId}
              onConsumePreselect={() => setStockPreselectId(null)}
            />
          )}
          {activeTab === "inventory" && (
            <Inventory
              products={products}
              onSave={saveProduct}
              onDelete={deleteProduct}
              askConfirm={askConfirm}
              showToast={showToast}
              onQuickRefill={goToRefill}
              isAdmin={isAdmin}
            />
          )}
          {activeTab === "reports" && <Reports sales={sales} stockLog={stockLog} />}
          {activeTab === "staff" && isAdmin && (
            <StaffPage staff={staff} onSave={saveStaffMember} onDeactivate={deactivateStaff} askConfirm={askConfirm} />
          )}
        </div>
        {showPinModal && (
          <ChangePinModal user={currentUser} onClose={() => setShowPinModal(false)} onSave={changeOwnPin} showToast={showToast} />
        )}
      </>
    );
  }

  return (
    <div className="gs-app">
      <style>{CSS}</style>
      {body}
      <ToastView toast={toast} />
      <ConfirmDialog confirm={confirmState} onCancel={() => setConfirmState(null)} />
    </div>
  );
}

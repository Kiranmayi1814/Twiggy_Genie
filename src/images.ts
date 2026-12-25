import fs from 'node:fs';
import path from 'node:path';

export function getBaseDishName(name: string): string {
  return name.replace(/\s*\((Combo|Large|Regular|Special)\)\s*$/i, '').trim();
}

export function slugifyFood(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function getDishImageUrl(dishName: string): string {
  const base = getBaseDishName(dishName);
  const slug = slugifyFood(base);
  const localPath = path.resolve(process.cwd(), 'public', 'images', 'dishes', `${slug}.jpg`);
  if (fs.existsSync(localPath)) {
    return `/images/dishes/${slug}.jpg`;
  }
  return `/api/images/dish?name=${encodeURIComponent(base)}`;
}

export function getRestaurantImageUrl(cuisine: string): string {
  const slug = slugifyFood(cuisine);
  const localPath = path.resolve(process.cwd(), 'public', 'images', 'restaurants', `${slug}.jpg`);
  if (fs.existsSync(localPath)) {
    return `/images/restaurants/${slug}.jpg`;
  }
  return `/api/images/restaurant?cuisine=${encodeURIComponent(cuisine)}`;
}

interface DishVisual {
  bg1: string;
  bg2: string;
  accent: string;
  label: string;
  shape: 'skewers' | 'grilled' | 'idli' | 'puri' | 'dosa' | 'biryani' | 'curry' | 'noodles' | 'dessert' | 'roll' | 'salad' | 'thali';
}

function classifyDishVisual(name: string): DishVisual {
  const n = name.toLowerCase();

  if (n.includes('paneer tikka')) {
    return { bg1: '#fff3e0', bg2: '#ffe0b2', accent: '#e65100', label: 'Paneer Tikka', shape: 'skewers' };
  }
  if (n.includes('grilled chicken')) {
    return { bg1: '#fbe9e7', bg2: '#ffccbc', accent: '#bf360c', label: 'Grilled Chicken', shape: 'grilled' };
  }
  if (n.includes('idli')) {
    return { bg1: '#f3f8ff', bg2: '#e3f2fd', accent: '#1565c0', label: 'Idli Sambar', shape: 'idli' };
  }
  if (n.includes('puri')) {
    return { bg1: '#fffde7', bg2: '#fff9c4', accent: '#f57f17', label: n.includes('pani') ? 'Pani Puri' : 'Bhel Puri', shape: 'puri' };
  }
  if (n.includes('dosa')) {
    return { bg1: '#fff8e1', bg2: '#ffecb3', accent: '#ff8f00', label: 'Masala Dosa', shape: 'dosa' };
  }
  if (n.includes('biryani')) {
    return { bg1: '#fff3e0', bg2: '#ffe0b2', accent: '#d84315', label: 'Biryani', shape: 'biryani' };
  }
  if (n.includes('noodles') || n.includes('fried rice') || n.includes('manchurian')) {
    return { bg1: '#fce4ec', bg2: '#f8bbd0', accent: '#c2185b', label: getBaseDishName(name), shape: 'noodles' };
  }
  if (n.includes('brownie') || n.includes('gulab jamun') || n.includes('rasmalai') || n.includes('custard') || n.includes('chikki')) {
    return { bg1: '#f3e5f5', bg2: '#e1bee7', accent: '#7b1fa2', label: getBaseDishName(name), shape: 'dessert' };
  }
  if (n.includes('roll') || n.includes('vada pav') || n.includes('dabeli') || n.includes('paratha')) {
    return { bg1: '#fff8e1', bg2: '#ffe082', accent: '#ef6c00', label: getBaseDishName(name), shape: 'roll' };
  }
  if (n.includes('salad') || n.includes('chaat') || n.includes('khichdi') || n.includes('upma')) {
    return { bg1: '#e8f5e9', bg2: '#c8e6c9', accent: '#2e7d32', label: getBaseDishName(name), shape: 'salad' };
  }
  if (n.includes('thali')) {
    return { bg1: '#e8f5e9', bg2: '#dcedc8', accent: '#33691e', label: 'Coastal Thali', shape: 'thali' };
  }
  return { bg1: '#fff3e0', bg2: '#ffccbc', accent: '#d84315', label: getBaseDishName(name), shape: 'curry' };
}

function renderDishShape(v: DishVisual): string {
  switch (v.shape) {
    case 'skewers':
      // Paneer Tikka cubes on char-grilled skewers with mint chutney
      return `
        <ellipse cx="160" cy="112" rx="76" ry="50" fill="#ffffff" stroke="#e5e7eb" stroke-width="3"/>
        <line x1="95" y1="95" x2="225" y2="128" stroke="#8d6e63" stroke-width="4" stroke-linecap="round"/>
        <rect x="112" y="84" width="22" height="22" rx="4" fill="#ff9800" stroke="#e65100" stroke-width="2" transform="rotate(14 123 95)"/>
        <rect x="142" y="92" width="22" height="22" rx="4" fill="#fb8c00" stroke="#e65100" stroke-width="2" transform="rotate(14 153 103)"/>
        <rect x="172" y="100" width="22" height="22" rx="4" fill="#ffa726" stroke="#e65100" stroke-width="2" transform="rotate(14 183 111)"/>
        <circle cx="198" cy="116" r="7" fill="#43a047"/>
        <circle cx="115" cy="132" r="14" fill="#66bb6a" stroke="#2e7d32" stroke-width="2"/>
      `;
    case 'grilled':
      // Grilled Chicken with char marks & herb garnish
      return `
        <ellipse cx="160" cy="112" rx="78" ry="52" fill="#ffffff" stroke="#e5e7eb" stroke-width="3"/>
        <path d="M105 112 C105 84, 155 76, 195 94 C215 102, 214 128, 188 134 C150 142, 105 136, 105 112 Z" fill="#d87a4a" stroke="#8d3b15" stroke-width="2.5"/>
        <line x1="125" y1="92" x2="145" y2="128" stroke="#6d2909" stroke-width="3" stroke-linecap="round"/>
        <line x1="148" y1="88" x2="168" y2="128" stroke="#6d2909" stroke-width="3" stroke-linecap="round"/>
        <line x1="171" y1="91" x2="188" y2="124" stroke="#6d2909" stroke-width="3" stroke-linecap="round"/>
        <circle cx="204" cy="96" r="10" fill="#66bb6a"/>
        <circle cx="112" cy="130" r="8" fill="#ef5350"/>
      `;
    case 'idli':
      // Steamed white Idlis + Sambar bowl
      return `
        <ellipse cx="160" cy="114" rx="78" ry="50" fill="#e8f5e9" stroke="#81c784" stroke-width="3"/>
        <ellipse cx="132" cy="100" rx="22" ry="16" fill="#ffffff" stroke="#cfd8dc" stroke-width="2"/>
        <ellipse cx="176" cy="96" rx="22" ry="16" fill="#ffffff" stroke="#cfd8dc" stroke-width="2"/>
        <ellipse cx="145" cy="126" rx="22" ry="16" fill="#ffffff" stroke="#cfd8dc" stroke-width="2"/>
        <circle cx="195" cy="125" r="20" fill="#e65100" stroke="#bf360c" stroke-width="2.5"/>
        <circle cx="195" cy="125" r="14" fill="#ff8f00"/>
      `;
    case 'puri':
      // Crispy golden Puris with mint & tamarind bowls
      return `
        <ellipse cx="160" cy="114" rx="78" ry="50" fill="#ffffff" stroke="#e5e7eb" stroke-width="3"/>
        <circle cx="132" cy="98" r="16" fill="#f9a825" stroke="#e65100" stroke-width="2"/>
        <circle cx="168" cy="94" r="16" fill="#fbc02d" stroke="#e65100" stroke-width="2"/>
        <circle cx="148" cy="124" r="16" fill="#f57f17" stroke="#e65100" stroke-width="2"/>
        <circle cx="185" cy="122" r="16" fill="#fbc02d" stroke="#e65100" stroke-width="2"/>
        <circle cx="132" cy="96" r="6" fill="#43a047"/>
        <circle cx="168" cy="92" r="6" fill="#43a047"/>
      `;
    case 'dosa':
      // Crispy golden cone/roll Masala Dosa + chutneys
      return `
        <ellipse cx="160" cy="116" rx="80" ry="48" fill="#ffffff" stroke="#e5e7eb" stroke-width="3"/>
        <polygon points="95,126 218,86 205,134" fill="#f5b041" stroke="#b9770e" stroke-width="2.5"/>
        <circle cx="122" cy="92" r="12" fill="#fafafa" stroke="#cfd8dc" stroke-width="2"/>
        <circle cx="152" cy="86" r="12" fill="#e65100"/>
      `;
    case 'biryani':
      // Handi pot of layered Biryani with saffron & mint
      return `
        <ellipse cx="160" cy="120" rx="68" ry="40" fill="#8d6e63" stroke="#5d4037" stroke-width="3"/>
        <ellipse cx="160" cy="102" rx="60" ry="26" fill="#ffe082" stroke="#ffb300" stroke-width="2"/>
        <path d="M120 102 Q160 80 200 102" fill="#ff8f00" opacity="0.7"/>
        <circle cx="145" cy="98" r="4" fill="#2e7d32"/>
        <circle cx="172" cy="104" r="4" fill="#d84315"/>
        <circle cx="158" cy="92" r="5" fill="#fff8e1"/>
      `;
    case 'dessert':
      return `
        <ellipse cx="160" cy="118" rx="66" ry="38" fill="#ffffff" stroke="#ce93d8" stroke-width="3"/>
        <circle cx="140" cy="112" r="16" fill="#8d4925" stroke="#5d2906" stroke-width="2"/>
        <circle cx="178" cy="112" r="16" fill="#8d4925" stroke="#5d2906" stroke-width="2"/>
        <circle cx="159" cy="96" r="15" fill="#a0522d" stroke="#5d2906" stroke-width="2"/>
        <circle cx="159" cy="88" r="4" fill="#ffd54f"/>
      `;
    case 'noodles':
      return `
        <path d="M100 104 Q160 165 220 104 Z" fill="#ffffff" stroke="#f06292" stroke-width="3"/>
        <path d="M112 104 Q135 84 160 102 Q185 84 208 104" fill="none" stroke="#ffb74d" stroke-width="5" stroke-linecap="round"/>
        <path d="M118 98 Q145 76 172 98 Q190 82 204 98" fill="none" stroke="#ffa726" stroke-width="4" stroke-linecap="round"/>
        <line x1="175" y1="68" x2="225" y2="96" stroke="#5d4037" stroke-width="3" stroke-linecap="round"/>
        <line x1="184" y1="62" x2="228" y2="88" stroke="#5d4037" stroke-width="3" stroke-linecap="round"/>
      `;
    case 'salad':
      return `
        <ellipse cx="160" cy="114" rx="72" ry="44" fill="#ffffff" stroke="#a5d6a7" stroke-width="3"/>
        <circle cx="138" cy="108" r="18" fill="#66bb6a"/>
        <circle cx="172" cy="104" r="18" fill="#81c784"/>
        <circle cx="156" cy="122" r="16" fill="#4caf50"/>
        <rect x="148" y="98" width="14" height="14" rx="3" fill="#fff9c4" stroke="#fbc02d" stroke-width="1.5"/>
        <circle cx="182" cy="118" r="6" fill="#ef5350"/>
      `;
    default:
      return `
        <ellipse cx="160" cy="116" rx="72" ry="44" fill="#ffffff" stroke="#e5e7eb" stroke-width="3"/>
        <ellipse cx="160" cy="112" rx="52" ry="30" fill="${v.accent}" opacity="0.9"/>
        <rect x="136" y="98" width="16" height="14" rx="3" fill="#fff8e1"/>
        <rect x="162" y="106" width="16" height="14" rx="3" fill="#fff8e1"/>
        <circle cx="156" cy="96" r="5" fill="#66bb6a"/>
      `;
  }
}

export function renderDishSvg(dishName: string): string {
  const v = classifyDishVisual(dishName);
  const safeLabel = v.label.replace(/[<>&"]/g, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="320" height="200">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${v.bg1}"/>
      <stop offset="100%" stop-color="${v.bg2}"/>
    </linearGradient>
  </defs>
  <rect width="320" height="200" rx="16" fill="url(#bg)"/>
  ${renderDishShape(v)}
  <rect x="16" y="160" width="288" height="28" rx="14" fill="rgba(255,255,255,0.88)"/>
  <text x="160" y="179" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="13" font-weight="700" fill="${v.accent}">${safeLabel}</text>
</svg>`;
}

const CUISINE_PALETTE: Record<string, { bg1: string; bg2: string; accent: string }> = {
  'South Indian': { bg1: '#e8f5e9', bg2: '#c8e6c9', accent: '#2e7d32' },
  'North Indian': { bg1: '#fff3e0', bg2: '#ffe0b2', accent: '#e65100' },
  Biryani: { bg1: '#fbe9e7', bg2: '#ffccbc', accent: '#bf360c' },
  Chinese: { bg1: '#fce4ec', bg2: '#f8bbd0', accent: '#c2185b' },
  Desserts: { bg1: '#f3e5f5', bg2: '#e1bee7', accent: '#7b1fa2' },
  Healthy: { bg1: '#e0f2f1', bg2: '#b2dfdb', accent: '#00695c' },
  Seafood: { bg1: '#e3f2fd', bg2: '#bbdefb', accent: '#1565c0' },
  'Street Food': { bg1: '#fffde7', bg2: '#fff59d', accent: '#f57f17' },
};

export function renderRestaurantSvg(cuisine: string): string {
  const pal = CUISINE_PALETTE[cuisine] ?? { bg1: '#fff4eb', bg2: '#fed7aa', accent: '#fc8019' };
  const safeCuisine = cuisine.replace(/[<>&"]/g, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 180" width="400" height="180">
  <defs>
    <linearGradient id="rbg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${pal.bg1}"/>
      <stop offset="100%" stop-color="${pal.bg2}"/>
    </linearGradient>
  </defs>
  <rect width="400" height="180" fill="url(#rbg)"/>
  <circle cx="340" cy="40" r="65" fill="rgba(255,255,255,0.35)"/>
  <circle cx="60" cy="150" r="50" fill="rgba(255,255,255,0.28)"/>
  <rect x="148" y="42" width="104" height="66" rx="14" fill="#ffffff" stroke="${pal.accent}" stroke-width="3"/>
  <path d="M172 62 L172 90 M184 62 L184 90 M172 74 L184 74" stroke="${pal.accent}" stroke-width="3" stroke-linecap="round"/>
  <circle cx="216" cy="76" r="14" fill="none" stroke="${pal.accent}" stroke-width="3"/>
  <rect x="90" y="124" width="220" height="30" rx="15" fill="rgba(255,255,255,0.92)"/>
  <text x="200" y="144" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="14" font-weight="700" fill="${pal.accent}">${safeCuisine} Kitchen</text>
</svg>`;
}

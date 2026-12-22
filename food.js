// Pure helpers, shared by the app and its tests.
export function validBarcode(text) {
  if (!/^(\d{8}|\d{12,14})$/.test(text)) return false;
  const d = [...text].map(Number);
  const check = d.pop();
  const sum = d.reverse().reduce((s, n, i) => s + n * (i % 2 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === check;
}

// Only values Open Food Facts actually has; a gap stays a gap.
export function productSummary(p) {
  const n = p.nutriments || {};
  const pick = (suffix) => [['Calories', 'energy-kcal', 'kcal'], ['Protein', 'proteins', 'g'], ['Carbs', 'carbohydrates', 'g'], ['Fat', 'fat', 'g']]
    .map(([label, key, unit]) => (Number.isFinite(Number(n[key + suffix])) && n[key + suffix] !== '' && n[key + suffix] != null ? `${label}: ${Math.round(Number(n[key + suffix]) * 10) / 10} ${unit}` : `${label}: not listed`));
  const serving = n['energy-kcal_serving'] != null && p.serving_size;
  return {
    name: [p.brands, p.product_name].filter(Boolean).join(' · ') || 'Unnamed product',
    basis: serving ? `Per serving (${p.serving_size})` : 'Per 100 g',
    lines: pick(serving ? '_serving' : '_100g'),
  };
}

export const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function helperUrl(text) {
  try {
    const u = new URL(text.trim());
    return u.protocol === 'https:' && u.hostname.endsWith('.workers.dev') ? u.origin : null;
  } catch { return null; }
}

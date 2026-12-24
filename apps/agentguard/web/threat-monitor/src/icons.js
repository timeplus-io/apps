// The icons of the page, one shape for each part of the rules: a rule, a pattern, an action, a fact. An icon always
// stands beside its word; where the panel is folded, its title says it.
const KNOB = 'M14.5 12.15a2.45 2.45 0 1 1-4.9 0 2.45 2.45 0 0 1 4.9 0Z', HOLE = 'M6.4 5.35a1.05 1.05 0 1 1-2.1 0 1.05 1.05 0 0 1 2.1 0Z';
const SHAPES = {
  panel: ['M2.25 3.25h11.5v9.5H2.25ZM6.25 3.25v9.5'],
  bell: ['M4 6.6a4 4 0 0 1 8 0c0 3.3 1.35 4.4 1.35 4.4H2.65S4 9.9 4 6.6ZM6.7 13.4a1.45 1.45 0 0 0 2.6 0'],
  rule: ['M8 1.75 13.25 3.7v3.9c0 3.1-2.05 5.45-5.25 6.65C4.8 13.05 2.75 10.7 2.75 7.6V3.7Z'],
  pattern: ['M6 3.85a2.1 2.1 0 1 1-4.2 0 2.1 2.1 0 0 1 4.2 0ZM3.9 5.95V9.4a2.75 2.75 0 0 0 2.75 2.75H10', KNOB],
  action: ['M9 1.75 2.9 9.1h4.5l-.7 5.15 6.4-7.35H8.5Z'],
  fact: ['M2.25 3.25a1 1 0 0 1 1-1h4.2a1.5 1.5 0 0 1 1.06.44l4.8 4.8a1.5 1.5 0 0 1 0 2.12l-3.7 3.7a1.5 1.5 0 0 1-2.12 0l-4.8-4.8a1.5 1.5 0 0 1-.44-1.06Z', HOLE],
  plus: ['M8 3v10M3 8h10'], cross: ['M4.5 4.5l7 7M11.5 4.5l-7 7'], chevron: ['M6 3.5 10.5 8 6 12.5'],
};
export const icon = (name, size = 16) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${SHAPES[name][0]}"></path>${SHAPES[name][1] ? `<path d="${SHAPES[name][1]}" fill="currentColor" stroke="none"></path>` : ''}</svg>`;
export const dots = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.4"></circle><circle cx="8" cy="8" r="1.4"></circle><circle cx="13" cy="8" r="1.4"></circle></svg>';
/** The menu behind three dots. `items`: the buttons as HTML. */
export const menu = (says, items, cls = '') => items.filter(Boolean).length ? `<details class="mn${cls}"><summary aria-label="${says}" title="${says}">${dots}</summary><div class="mu">${items.join('')}</div></details>` : '';

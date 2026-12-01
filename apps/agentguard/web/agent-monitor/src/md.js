// A small Markdown renderer for the AI summary: headings, paragraphs, lists, code and emphasis.
// The text comes from a model that read untrusted data, so every character is escaped first and
// only the tags written here come out. Links and images stay text: nothing in a summary is clickable.
import { esc } from './fmt.js';

function inline(text) {
  const code = [];
  let s = esc(text).replace(/`([^`\n]+)`/g, (_, c) => { code.push(c); return '\u0000' + (code.length - 1) + '\u0000'; });
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^\w*])\*([^*\s][^*\n]*)\*(?!\w)/g, '$1<em>$2</em>').replace(/(^|[^\w_])_([^_\s][^_\n]*)_(?!\w)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${code[i]}</code>`);
}

/** Markdown to HTML. A fence left open (the answer is still arriving) renders as code. */
export function md(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').split('\n'), out = [];
  let para = [], list = null; // list: { tag, depth of the open item }
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`</li></${list.tag}>`); list = null; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], fence = /^\s*```/.test(line);
    if (fence) {
      flushPara(); flushList();
      const body = []; for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) body.push(lines[i]);
      out.push(`<pre>${esc(body.join('\n'))}</pre>`); continue;
    }
    if (!line.trim()) { flushPara(); continue; }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (h) { flushPara(); flushList(); out.push(`<h3>${inline(h[2])}</h3>`); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushPara(); flushList(); out.push('<hr>'); continue; }
    const li = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (li) {
      flushPara();
      const tag = li[2] ? 'ul' : 'ol', nested = !!list && li[1].length >= 2;
      if (nested) { out.push(`<br><span class="in">${li[2] ? '•' : li[3] + '.'} ${inline(li[4])}</span>`); continue; } // one level of lists; a nested item is an indented line
      if (list && list.tag !== tag) flushList();
      // a numbered list that a bullet list interrupted goes on from its own number
      if (list) out.push('</li><li>'); else { out.push(`<${tag}${li[3] && li[3] !== '1' ? ` start="${li[3]}"` : ''}><li>`); list = { tag }; }
      out.push(inline(li[4])); continue;
    }
    if (list && /^\s{2,}\S/.test(line)) { out.push(' ' + inline(line.trim())); continue; } // an item that runs on
    flushList(); para.push(line.trim());
  }
  flushPara(); flushList();
  return out.join('');
}

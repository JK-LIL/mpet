/** 在线与离线共用的 SVG 部件加载器。命中掩码由构建阶段生成。 */
const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const URL_REF = /url\(\s*(['"]?)#([^\s)'\"]+)\1\s*\)/g;
let loadSerial = 0;

function svgElement(name) {
  return document.createElementNS(SVG_NS, name);
}

async function readAsset(base, file) {
  const path = `${base.replace(/\/$/, '')}/${file}`;
  const embedded = document.getElementById('mera-assets');
  if (embedded) {
    embedded.assetMap ??= JSON.parse(embedded.textContent);
    if (!Object.hasOwn(embedded.assetMap, path)) throw new Error(`缺少离线资源 ${path}`);
    return embedded.assetMap[path];
  }
  const response = await fetch(path);
  if (!response.ok) throw new Error(`HTTP ${response.status} ${path}`);
  return response.text();
}

function decodeHit(id, metadata) {
  const {bounds, hit} = metadata ?? {};
  if (!bounds || !['x', 'y', 'w', 'h'].every(key => Number.isFinite(bounds[key])) || bounds.w <= 0 || bounds.h <= 0 || !hit) {
    throw new Error(`部件 ${id} 缺少有效命中数据`);
  }
  const {w, h, data} = hit;
  const invalid = () => new Error(`部件 ${id} 的命中编码无效`);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 220 || h > 220) throw invalid();
  if (Array.isArray(data)) {
    if (data.length !== w * h || data.some(value => !Number.isInteger(value) || value < 0 || value > 255)) throw invalid();
    return {bounds, hit: {w, h, data: Uint8Array.from(data)}};
  }
  if (typeof data !== 'string') throw invalid();
  const packed = atob(data);
  const alpha = new Uint8Array(w * h);
  let i = 0;
  for (let y = 0; y < h; y++) {
    if (i >= packed.length) throw invalid();
    const count = packed.charCodeAt(i++);
    if (i + count * 3 > packed.length) throw invalid();
    let lastEnd = 0;
    for (let n = 0; n < count; n++) {
      const x = packed.charCodeAt(i++);
      const length = packed.charCodeAt(i++);
      const value = packed.charCodeAt(i++);
      if (x < lastEnd || length === 0 || x + length > w || (value !== 25 && value !== 32)) throw invalid();
      lastEnd = x + length;
      alpha.fill(value, y * w + x, y * w + lastEnd);
    }
  }
  if (i !== packed.length) throw invalid();
  return {bounds, hit: {w, h, data: alpha}};
}

function href(element) {
  return element.getAttribute('href') ?? element.getAttributeNS(XLINK_NS, 'href');
}

function walk(root, visit) {
  visit(root);
  for (const child of root.querySelectorAll('*')) visit(child);
}

/** 处理绘制属性、style 属性和继承的 gradient href。 */
function mapRefs(root, resolve) {
  walk(root, element => {
    for (const attr of element.attributes) {
      const value = attr.value;
      const next = attr.localName === 'href' && value.startsWith('#')
        ? `#${resolve(value.slice(1))}`
        : value.replace(URL_REF, (_, quote, id) => `url(${quote}#${resolve(id)}${quote})`);
      if (next !== value) attr.value = next;
    }
  });
}

function indexIds(root, index) {
  walk(root, element => {
    if (element.id) index.set(element.id, element);
  });
}

function renameIds(root, rename) {
  const names = new Map();
  walk(root, element => {
    if (!element.id) return;
    const original = element.id;
    const next = rename(original);
    element.setAttribute('data-source-id', element.getAttribute('data-source-id') ?? original);
    names.set(original, next);
    element.id = next;
  });
  mapRefs(root, id => names.get(id) ?? id);
}

function createUseExpander(originals, partId) {
  let instance = 0;
  function expand(root, ancestors = []) {
    if (root.localName !== 'use') {
      for (const child of Array.from(root.children)) expand(child, ancestors);
      return root;
    }
    const ref = href(root);
    const id = ref?.startsWith('#') ? ref.slice(1) : null;
    if (!id || !originals.has(id) || ancestors.includes(id)) throw new Error(`部件 ${partId} 的 use 引用无效（${ref}）`);
    const wrapper = svgElement('g');
    for (const attr of root.attributes) {
      if (!['x', 'y', 'width', 'height', 'href'].includes(attr.localName)) {
        wrapper.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
      }
    }
    const x = root.x.baseVal.value;
    const y = root.y.baseVal.value;
    const translated = x || y ? svgElement('g') : wrapper;
    if (translated !== wrapper) {
      translated.setAttribute('transform', `translate(${x} ${y})`);
      wrapper.append(translated);
    }
    const clone = document.importNode(originals.get(id), true);
    translated.append(clone);
    const expanded = expand(clone, [...ancestors, id]);
    // Each instance owns its IDs and internal references. The outer use transform stays on the wrapper.
    const serial = ++instance;
    renameIds(expanded, name => `use${serial}-${name}`);
    root.replaceWith(wrapper);
    return wrapper;
  }
  return expand;
}

function parseSVG(text) {
  // HTML 解析器进入外层 <svg> 后按 SVG 规则建树；比 XML DOMParser 快约 4 倍，
  // 且部件 SVG 都是受控的离线母版。结构校验仍由调用方执行。
  const template = document.createElement('template');
  template.innerHTML = text;
  const root = template.content.firstElementChild;
  if (root?.namespaceURI === SVG_NS && root.localName === 'svg') return root;
  // 极少数需要严格 XML 语义的输入退回 XML 解析（含格式错误的明确报错）。
  return new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
}

function preparePart(entry, text, metadata, prefix) {
  const root = parseSVG(text);
  if (root.namespaceURI !== SVG_NS || root.localName !== 'svg') throw new Error(`部件 ${entry.id} 的 SVG 无效`);
  const {bounds, hit} = decodeHit(entry.id, metadata);
  // 先把 use 展开所需的原始定义登记好；随后可直接移动解析出的节点，省掉逐节点深拷贝。
  const originals = new Map();
  indexIds(root, originals);
  const expandUses = createUseExpander(originals, entry.id);
  const group = svgElement('g');
  group.setAttribute('data-part', entry.id);
  for (const name of ['stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'fill', 'fill-rule', 'stroke', 'stroke-width', 'color']) {
    if (root.hasAttribute(name)) group.setAttribute(name, root.getAttribute(name));
  }
  const defs = svgElement('defs');
  defs.setAttribute('data-part-defs', entry.id);
  for (const child of Array.from(root.children)) {
    if (child.localName === 'defs') {
      for (const def of Array.from(child.children)) defs.append(def);
    } else if (!['title', 'desc', 'metadata'].includes(child.localName)) {
      group.append(child);
    }
  }
  expandUses(group);

  // 按每个定义的顶层节点保留绘制层引用的传递依赖。
  const defOwners = new Map();
  for (const def of defs.children) walk(def, node => { if (node.id) defOwners.set(node.id, def); });
  const used = new Set();
  const retained = new Set();
  function keep(id) {
    const def = defOwners.get(id);
    if (def && !used.has(def)) {
      used.add(def);
      const expanded = expandUses(def);
      retained.add(expanded);
      mapRefs(expanded, keep);
    }
    return id;
  }
  mapRefs(group, keep);
  for (const def of Array.from(defs.children)) if (!retained.has(def)) def.remove();

  // 在同一棵临时树上重写组和 defs 的互相引用，然后分别挂载。
  const fragment = svgElement('g');
  fragment.append(defs, group);
  renameIds(fragment, id => `${prefix}${id}`);
  return {id: entry.id, kind: entry.kind, group, defs, bounds, hit, offset: {x: bounds.x, y: bounds.y}};
}

/** 按清单层序加载，把部件挂到 <svg id="stage"> 的相机与呼吸层。 */
export async function loadParts(base = 'assets/parts') {
  const stage = document.getElementById('stage');
  if (stage?.namespaceURI !== SVG_NS || stage.localName !== 'svg') throw new Error('找不到 SVG 舞台');
  const serial = ++loadSerial;
  const [manifestText, hitText] = await Promise.all([readAsset(base, 'parts.json'), readAsset(base, 'hit.json')]);
  const manifest = JSON.parse(manifestText);
  const hit = JSON.parse(hitText);
  const parts = await Promise.all(manifest.parts.map(async (entry, index) => {
    const text = await readAsset(base, entry.file);
    return preparePart(entry, text, hit[entry.id], `mera-${serial}-${index}-${entry.id}-`);
  }));

  const camera = svgElement('g');
  camera.setAttribute('data-mera-camera', '');
  const breath = svgElement('g');
  breath.setAttribute('data-mera-breath', '');
  for (const part of parts) {
    camera.append(part.defs);
    breath.append(part.group);
  }
  camera.append(breath);
  stage.querySelector(':scope > [data-mera-camera]')?.remove();
  stage.append(camera);
  return parts;
}
